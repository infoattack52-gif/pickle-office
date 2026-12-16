/* AX 전문가 실시간 답변 생성 — 순수 함수(외부 의존성·타입 주석 없음)
   work/ax-expert/scripts/query_knowledge.py 의 BM25(+한글 바이그램·한→영 용어확장) 로직을
   미리 계산된 가중치(ax-web-data.json 의 papers[].weights / cases[].weights) 위에서 그대로 재현한다. */

const WORD_RE = /[a-z0-9][a-z0-9\-.+/]*|[\uAC00-\uD7A3]{2,}/g;
const HANGUL_RE = /^[\uAC00-\uD7A3]+$/;
const STEM_SUFFIXES = ["ational", "ization", "isations", "isation", "ations", "ation", "ments", "ment",
  "ities", "ity", "ings", "ing", "ies", "ed", "es", "s"];
const MAX_TEXT = 18000;

export function stem(t: string): string {
  for (const suf of STEM_SUFFIXES) {
    if (t.length > suf.length + 3 && t.endsWith(suf)) return t.slice(0, -suf.length);
  }
  return t;
}

export function tokenize(text: string, stop: Set<string>): string[] {
  const src = String(text || "").toLowerCase();
  const toks: string[] = [];
  const words = src.match(WORD_RE) || [];
  for (const w of words) {
    if (stop.has(w)) continue;
    if (HANGUL_RE.test(w)) {
      toks.push(w);
      if (w.length >= 3) {
        for (let i = 0; i < w.length - 1; i++) toks.push("b:" + w.slice(i, i + 2));
      }
    } else {
      toks.push(stem(w));
    }
  }
  return toks;
}

export function expandQuery(q: string, cfg: any): string[] {
  const stop: Set<string> = cfg._stop || new Set(cfg.stop || []);
  const toks = tokenize(q, stop);
  const extra: string[] = [];
  const low = String(q || "").toLowerCase();
  const syn = cfg.synonyms || {};
  for (const k of Object.keys(syn)) {
    if (low.includes(k) || toks.includes(k)) {
      for (const v of syn[k] || []) extra.push(...tokenize(v, stop));
    }
  }
  return toks.concat(extra);
}

export function expandCaseQuery(q: string, cfg: any): string[] {
  const toks = expandQuery(q, cfg);
  const stop: Set<string> = cfg._stop || new Set(cfg.stop || []);
  const low = String(q || "").toLowerCase();
  const syn = cfg.caseSynonyms || {};
  for (const k of Object.keys(syn)) {
    if (low.includes(k) || toks.includes(k)) {
      for (const v of syn[k] || []) toks.push(...tokenize(v, stop));
    }
  }
  return toks;
}

function hintedSet(low: string, hints: any): Set<string> {
  const out = new Set<string>();
  for (const d of Object.keys(hints || {})) {
    const words = hints[d] || [];
    if (words.some((w: string) => low.includes(w))) out.add(d);
  }
  return out;
}

function overlapCount(qs: Set<string>, toks: string[]): number {
  const seen = new Set<string>();
  let n = 0;
  for (const t of toks) {
    if (!seen.has(t) && qs.has(t)) { seen.add(t); n++; }
  }
  return n;
}

export function searchPapers(data: any, query: string, limit: number): any[] {
  const cfg = data.config || {};
  const qtoks = expandQuery(query, cfg);
  if (!qtoks.length) return [];
  const uniq: string[] = [];
  const seen = new Set<string>();
  for (const t of qtoks) { if (!seen.has(t)) { seen.add(t); uniq.push(t); } }
  const low = String(query || "").toLowerCase();
  const hinted = hintedSet(low, cfg.domainHints);
  const papers: any[] = data.papers || [];
  const scored: any[] = [];
  for (let i = 0; i < papers.length; i++) {
    const w = papers[i].weights || {};
    let s = 0;
    for (const t of uniq) { const x = w[t]; if (x) s += x; }
    if (s > 0) {
      if (hinted.has(papers[i].domain || "")) s *= 1.15;
      scored.push({ s, i });
    }
  }
  scored.sort((x, y) => {
    const hx = hinted.has(papers[x.i].domain || "") ? 0 : (hinted.size ? 1 : 0);
    const hy = hinted.has(papers[y.i].domain || "") ? 0 : (hinted.size ? 1 : 0);
    return hx - hy || y.s - x.s;
  });
  const out: any[] = [];
  for (const sc of scored) {
    if (out.length >= limit) break;
    const p = papers[sc.i];
    const item: any = { ...p, score: Math.round(sc.s * 1000) / 1000 };
    delete item.weights;
    item.evidence = paperEvidence(p, uniq, cfg, 3);
    out.push(item);
  }
  return out;
}

function splitSentences(text: string): string[] {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return [];
  const parts = t.split(/(?<=[.!?。])\s+/);
  return parts.map((s) => s.trim()).filter((s) => s.length > 25);
}

function paperEvidence(p: any, uniq: string[], cfg: any, limit: number): any[] {
  const stop: Set<string> = cfg._stop || new Set(cfg.stop || []);
  const qs = new Set(uniq);
  const scored: any[] = [];
  for (const pair of (p.evPool || [])) {
    const key = pair[0];
    const text = pair[1];
    const ov = overlapCount(qs, tokenize(text, stop));
    if (ov) scored.push({ score: ov + (key !== "abstract" ? 0.8 : 0), key, text });
  }
  scored.sort((a, b) => b.score - a.score);
  const out: any[] = [];
  const seen = new Set<string>();
  for (const e of scored) {
    if (seen.has(e.text)) continue;
    seen.add(e.text);
    out.push({ field: e.key, text: e.text });
    if (out.length >= limit) break;
  }
  return out;
}

export function searchCases(data: any, query: string, limit: number): any[] {
  const cfg = data.config || {};
  const qtoks = expandCaseQuery(query, cfg);
  if (!qtoks.length) return [];
  const uniq: string[] = [];
  const seen = new Set<string>();
  for (const t of qtoks) { if (!seen.has(t)) { seen.add(t); uniq.push(t); } }
  const low = String(query || "").toLowerCase();
  const hinted = hintedSet(low, cfg.caseCategoryHints);
  const cases: any[] = data.cases || [];
  const scored: any[] = [];
  for (let i = 0; i < cases.length; i++) {
    const w = cases[i].weights || {};
    let s = 0;
    for (const t of uniq) { const x = w[t]; if (x) s += x; }
    if (s <= 0) continue;
    if (hinted.has(cases[i].category || "")) s *= 1.15;
    scored.push({ s, i });
  }
  scored.sort((x, y) => {
    const hx = hinted.has(cases[x.i].category || "") ? 0 : (hinted.size ? 1 : 0);
    const hy = hinted.has(cases[y.i].category || "") ? 0 : (hinted.size ? 1 : 0);
    return hx - hy || y.s - x.s;
  });
  const out: any[] = [];
  for (const sc of scored) {
    if (out.length >= limit) break;
    const c = cases[sc.i];
    const item: any = { ...c, score: Math.round(sc.s * 1000) / 1000 };
    delete item.weights;
    out.push(item);
  }
  return out;
}

export function matchFramework(data: any, question: string): any | null {
  const low = String(question || "").toLowerCase();
  let best: any = null;
  const topics = data.frameworks || {};
  for (const key of Object.keys(topics)) {
    const t = topics[key];
    for (const a of (t.aliases || [])) {
      const al = String(a || "").toLowerCase();
      if (al && low.includes(al) && (!best || al.length > best.len)) best = { len: al.length, topic: t };
    }
  }
  return best ? best.topic : null;
}

export function buildAxReplyKey(msgId: string): string {
  return "r_" + String(msgId).replace(/[^A-Za-z0-9_-]/g, "_") + "_ax_expert";
}

export function cleanQuestion(text: string): string {
  return String(text || "").replace(/@[\uAC00-\uD7A3A-Za-z0-9_]+/g, " ").replace(/\s+/g, " ").trim() || String(text || "").trim();
}

export function buildAxAnswer(data: any, question: string): string {
  const papers = searchPapers(data, question, 3);
  const cases = searchCases(data, question, 2);
  const lines: string[] = [];
  if (!papers.length && !cases.length) {
    return ["🧠 AX전문가 — 문의: " + question, "",
      "지식 DB에서 질문과 맞는 근거 논문·케이스 스터디를 찾지 못했습니다.",
      "질문을 조금 더 구체적으로 쓰거나, 예를 들어 이렇게 물어보세요:",
      "  · AI 거버넌스 원칙과 통제 방법은?",
      "  · AX ROI 측정 지표는 어떻게 설계하나?",
      "  · 중소기업 AX 도입 장벽과 해결책은?",
      "  · 고객 상담 챗봇 자동화의 실제 성과 사례는?",
      "",
      "※ 근거: AX 논문 DB " + ((data.counts && data.counts.papers) || 0) + "편 + 실제 AX 케이스 스터디 " + ((data.counts && data.counts.cases) || 0) + "건."].join("\n");
  }
  lines.push("🧠 AX전문가 — 문의: " + question, "");

  const fw = matchFramework(data, question);
  if (fw) {
    lines.push("[적용 프레임워크] " + fw.title);
    for (const st of ((fw.stages || []).slice(0, 5))) {
      lines.push("  " + st.step + ". " + st.name + " — " + st.question);
    }
    lines.push("");
  }

  if (papers.length) {
    lines.push("[근거 논문 " + papers.length + "편]");
    papers.forEach((r: any, idx: number) => {
      lines.push((idx + 1) + ") " + r.title + " (" + r.year + ") — " + r.venue);
      lines.push("   · 프레임워크: " + (r.framework_name || "-"));
      lines.push("   · 요지: " + r.summary);
      if (r.conditions) lines.push("   · 적용 조건: " + r.conditions);
      const ev = r.evidence || [];
      let quote = "";
      for (const e of ev) { if (e.field === "abstract") { quote = e.text; break; } }
      if (!quote && ev.length) quote = ev[0].text;
      if (quote) lines.push('   · 근거 문장: "' + quote + '"');
      lines.push("   · 출처: DOI " + r.doi + " | " + r.license + " | 인용 " + r.cited_by_count + "회");
      lines.push("");
    });
  }

  if (cases.length) {
    lines.push("[관련 실제 케이스 스터디 " + cases.length + "건]");
    cases.forEach((c: any, idx: number) => {
      lines.push((idx + 1) + ") " + c.title + " (" + c.year + ") — " + c.company + " · " + c.industry + " · " + c.company_size);
      lines.push("   · 분야: " + c.category + " | 문제: " + String(c.problem || "").slice(0, 170));
      lines.push("   · 해결: " + String(c.solution || "").slice(0, 220));
      for (const b of ((c.results_roi || []).slice(0, 2))) {
        lines.push("   · 성과: " + String(b).slice(0, 220));
      }
      if ((c.lessons_risks || []).length) lines.push("   · 교훈·리스크: " + String(c.lessons_risks[0]).slice(0, 220));
      lines.push("   · 출처: " + c.url);
      lines.push("");
    });
  }

  lines.push("※ 근거: 상업 이용 가능 오픈 액세스(CC BY 계열) AX 논문 DB " + ((data.counts && data.counts.papers) || papers.length) +
    "편 + 실제 AX 케이스 스터디 " + ((data.counts && data.counts.cases) || cases.length) +
    "건에서 검색. 인용 시 DOI·라이선스와 케이스 출처 URL을 함께 표기하세요.");
  let text = lines.join("\n");
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT - 30) + "\n…(길이 제한으로 생략)";
  return text;
}
