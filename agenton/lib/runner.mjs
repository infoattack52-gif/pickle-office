// 지시 하나 = 작업(job) 하나. 규칙 → 저장한 레시피 → 외운 순서 → AI 순으로 풀고, 위험한 단계는 사람에게 묻는다.
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { parse, norm } from './rules.mjs';
import { Files, isExecutable } from './files.mjs';
import { Browser } from './browser.mjs';
import { AI } from './ai.mjs';

const RISKY = /결제|구매|주문|송금|이체|삭제|탈퇴|전송|보내기|발송|발행|게시|등록|제출|승인|동의|확정|공유|올리기|예약|해지|취소|\b(pay|buy|order|delete|remove|send|submit|publish|post|share|confirm|checkout|unsubscribe|tweet|reply)\b/i;
const WEB = ['goto', 'click', 'type', 'press', 'upload'], FILE_READ = ['list', 'find', 'grep', 'readFile'];
const PAGE_READ = ['read', 'table'];
const LABEL = {
  goto: s => `열기 ${s.t}`, click: s => `'${s.t}' 누르기`, type: s => `'${s.t}'에 입력: ${short(s.v)}`, press: s => `${s.t} 키`, scroll: () => '스크롤', back: () => '뒤로', reload: () => '새로고침',
  read: () => '페이지 읽기', table: () => '표 가져오기', shot: () => '화면 캡처', tabs: () => '탭 목록', tab: s => `${s.t}번 탭`, wait: s => `${s.t}초 기다리기`, upload: s => `파일 올리기 ${s.p}`,
  list: s => `${s.p} 목록`, find: s => `'${s.v}' 파일 찾기`, grep: s => `'${s.v}' 내용 찾기`, readFile: s => `${s.p} 읽기`, write: s => `${s.p}에 저장`, append: s => `${s.p}에 추가`,
  move: s => `${s.p} → ${s.v} 이동`, copy: s => `${s.p} → ${s.v} 복사`, rename: s => `${s.p} 이름을 ${s.v}(으)로`, mkdir: s => `폴더 만들기 ${s.p}`, trash: s => `${s.p} 치우기`, organize: s => `${s.p} 정리`, open: s => `${s.p} 열기`,
};
const short = s => { s = String(s ?? ''); return s === '$last' ? '(앞 단계 결과)' : s.length > 80 ? s.slice(0, 80) + '…' : s; };
export const label = s => LABEL[s.a] ? LABEL[s.a](s) : s.a;
class Stop extends Error {}

export const HELP = `이렇게 말해 주세요 (모두 토큰 0)
🌐 네이버 열어 · 구글에서 제주 날씨 검색 · 로그인 클릭 · 검색창에 "커피" 입력하고 엔터 · 페이지 읽어줘 · 화면 캡처 · 표를 가격.csv로 저장
📁 다운로드 폴더 보여줘 · 다운로드 폴더 정리해줘 · 문서에서 보고서 찾아줘 · weekly.xlsx 읽어줘 · a.txt를 문서로 이동 · 되돌려
🔗 이어 쓰기: 네이버에서 환율 검색하고 페이지 읽고 결과를 환율.txt에 저장
📒 저장: 환율 (방금 한 일을 레시피로) · 환율 (이름만 말하면 실행) · 매일 09:00 환율 · 레시피 목록 · 예약 취소 환율
중간에 멈추려면 '중지'`;

export class Runner extends EventEmitter {
  constructor(store) {
    super(); this.store = store; this.files = new Files(store); this.browser = new Browser(store); this.ai = new AI(store);
    this.jobs = []; this.queue = Promise.resolve(); this.current = null; this.lastUndo = [];
    this.browser.onDialog = msg => this.current ? this.approve(this.current, `웹페이지 확인창: ${msg}`).then(() => true, () => false) : Promise.resolve(false);
    this.store.history.forEach(j => this.jobs.push(j));
  }
  push(job) { this.emit('job', this.view(job)); }
  view(j) { const { resolve, reject, ...v } = j; return v; }

  /* source: local(화면) · office(비서실) · schedule(예약) */
  submit(text, { source = 'local', from = '' } = {}) {
    const job = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: String(text).trim().slice(0, 4000), source, from, status: 'queued', log: [], out: '', tokens: 0, ts: Date.now(), ask: null };
    this.jobs.push(job); this.push(job);
    if (source === 'local' && /^(중지|멈춰|그만|stop)$/i.test(job.text)) { job.out = this.stop() ? '멈췄어요.' : '하고 있는 일이 없어요.'; job.status = 'done'; this.push(job); return Promise.resolve(job); }
    return (this.queue = this.queue.then(() => this.go(job)));
  }
  stop() { let hit = false; for (const j of this.jobs) if (['queued', 'running'].includes(j.status)) { j.stop = hit = true; j.reject?.(new Stop('멈췄어요.')); } return hit; }

  async go(job) {
    this.current = job; job.status = 'running'; this.push(job);
    try { if (job.stop) throw new Stop('멈췄어요.'); await this.solve(job); job.status = 'done'; }
    catch (e) { job.status = e instanceof Stop ? 'stopped' : 'error'; job.out = e.message; }
    job.ask = null; this.current = null; job.end = Date.now();
    if (job.undo?.length) this.lastUndo = job.undo;
    delete job.undo;
    if (job.ran) this.store.countRun(job.tokens > 0);
    this.store.history.push({ ...this.view(job), out: job.out.slice(0, 3000), log: job.log.slice(-30) }); this.store.saveHistory();
    if (this.jobs.length > 200) this.jobs.splice(0, 50);
    this.push(job); this.emit('state'); return job;
  }

  async solve(job) {
    const said = job.source === 'office' ? null : this.command(job);
    if (said != null) { job.out = said; return; }
    const S = this.store, m = this.matchRecipe(job.text), key = norm(job.text);
    if (m) { await this.officeGate(job, m.recipe.steps, m.recipe.trusted); return this.play(job, m.recipe.steps, { origin: 'recipe', trusted: m.recipe.trusted }); }
    const plan = parse(job.text);
    if (plan) { await this.officeGate(job, plan); return this.play(job, plan, { origin: 'rule' }); }
    const known = Object.hasOwn(S.learned, key) && S.learned[key];
    if (known && !(known.answer && !this.ai.on)) {
      await this.officeGate(job, known.steps);
      try {
        await this.play(job, known.steps, { origin: 'ai' });
        if (known.answer) { const r = await this.think(job, `할 일: ${job.text}\n필요한 자료는 모두 모았다. steps 없이 done:true 와 say 로 답해라.\n<자료>\n${job.out.slice(0, 6000)}\n</자료>`); job.out = r.say || job.out; }
        else if (known.say) job.out = known.say + (job.out ? `\n\n${job.out}` : '');
        return;
      } catch (e) { if (e instanceof Stop || !this.ai.on) throw e; job.log.push({ t: '외운 순서가 안 맞아 다시 찾아요', ok: false }); delete S.learned[key]; S.saveLearned(); }
    }
    if (!this.ai.on) throw new Error(`아직 규칙으로 못 알아듣는 말이에요. 동작을 나눠서 말하거나 '도움말'을 봐 주세요.\n(⚙️ 설정에서 무료 로컬 AI(올라마)나 제미나이를 켜면 이런 지시도 처리해요)`);
    await this.officeGate(job, null);
    await this.agent(job, key);
  }

  command(job) {
    const t = job.text, S = this.store; let m;
    if (/^(도움말|help|\?|뭐\s*할\s*수\s*있어.*)$/i.test(t)) return HELP;
    if (/^(되돌려|되돌리기|실행\s*취소|undo)(\s*줘)?$/i.test(t)) { if (!this.lastUndo.length) return '되돌릴 파일 작업이 없어요.'; const u = this.lastUndo; this.lastUndo = []; return this.files.undo(u); }
    if ((m = /^(?:저장|레시피\s*저장)\s*[:：]\s*(.+)$/.exec(t)) || (m = /^(?:방금\s*(?:한\s*)?(?:작업|일|거|것)(?:을|를)?)\s*(.+?)(?:으로|로)\s*저장(해\s*줘)?$/.exec(t))) {
      const last = [...this.jobs].reverse().find(j => j.id !== job.id && j.status === 'done' && j.ran?.length && j.source !== 'office');
      if (!last) return '저장할 작업이 없어요. 먼저 작업을 한 번 실행해 주세요.';
      const name = m[1].trim().slice(0, 40); S.recipes[name] = { steps: last.ran, trusted: false, from: last.text, ts: Date.now() }; S.saveRecipes(); this.emit('state');
      return `'${name}' 레시피로 저장했어요 (${last.ran.length}단계). 이제 '${name}'만 말하면 토큰 없이 실행돼요.`;
    }
    if (/^레시피(\s*(목록|보여\s*줘?))?$/.test(t)) return Object.entries(S.recipes).map(([n, r]) => `📒 ${n} — ${r.steps.map(label).join(' → ')}`).join('\n') || '저장한 레시피가 없어요.';
    if ((m = /^예약\s*취소\s*(.+)$/.exec(t))) { const n = S.schedules.length; S.schedules = S.schedules.filter(s => s.recipe !== m[1].trim()); S.saveSchedules(); this.emit('state'); return n === S.schedules.length ? '그 이름의 예약이 없어요.' : '예약을 취소했어요.'; }
    if ((m = /^(매일|평일|주말|매주\s*([일월화수목금토])(?:요일)?)\s*(?:(오전|오후)\s*)?(\d{1,2})(?::(\d{2})|시(?:\s*(\d{1,2})분|\s*(반))?)\s*(?:에|마다)?\s*(.+?)(?:\s*실행)?(?:\s*해\s*줘)?$/.exec(t))) {
      let h = +m[4]; const mi = +(m[5] || m[6] || (m[7] ? 30 : 0)); if (m[3] === '오후' && h < 12) h += 12; if (m[3] === '오전' && h === 12) h = 0;
      if (h > 23 || mi > 59) return '시간을 다시 확인해 주세요.';
      const recipe = m[8].trim(); if (!Object.hasOwn(S.recipes, recipe)) return `'${recipe}' 레시피가 없어요. 먼저 한 번 실행한 뒤 '저장: ${recipe}' 라고 해 주세요.`;
      const days = m[2] ? ['일월화수목금토'.indexOf(m[2])] : m[1] === '평일' ? [1, 2, 3, 4, 5] : m[1] === '주말' ? [0, 6] : [0, 1, 2, 3, 4, 5, 6];
      const time = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
      S.schedules.push({ id: `${Date.now()}`, recipe, time, days, last: '' }); S.saveSchedules(); this.emit('state');
      return `예약했어요: ${m[1]} ${time} '${recipe}' (에이전트온이 켜져 있을 때 실행돼요)`;
    }
    return null;
  }

  /* '환율' · '환율 실행해줘' · '발주 날짜=12/30 수량=3' */
  matchRecipe(text) {
    const R = this.store.recipes, vars = {};
    const base = text.replace(/\s+([^\s=]+)=("[^"]*"|\S+)/g, (_, k, v) => { vars[k] = v.replace(/^"|"$/g, ''); return ''; }).trim();
    const name = [base, base.replace(/\s*(실행|돌려|시작)?\s*(해\s*)?(줘|주세요)?[.!]*$/, '').trim(), base.replace(/^실행\s*[:：]?\s*/, '').trim()].find(n => n && Object.hasOwn(R, n));
    if (!name) return null;
    const need = new Set(); const steps = R[name].steps.map(s => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\{([^{}\s]+)\}/g, (a, x) => vars[x] ?? (need.add(x), a)) : v])));
    if (need.size) throw new Error(`값이 필요해요: ${name} ${[...need].map(n => `${n}=…`).join(' ')}`);
    return { name, recipe: { ...R[name], steps } };
  }

  /* 비서실에서 온 지시는 PC 앞에서 한 번 허락받는다 (보낸 사람 이름은 다른 비서도 흉내 낼 수 있다) */
  async officeGate(job, steps, trusted) {
    if (job.source !== 'office' || trusted || this.store.config.office.auto) return;
    await this.approve(job, `비서실 ${job.from} 지시를 실행할까요?\n${steps ? steps.map((s, i) => `${i + 1}. ${label(s)}`).join('\n') : job.text}`);
  }
  approve(job, question) {
    if (job.stop) return Promise.reject(new Stop('멈췄어요.'));
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => done(reject)(new Stop('10분 동안 답이 없어 멈췄어요.')), 600000);
      const done = f => v => { clearTimeout(t); job.ask = null; job.resolve = job.reject = undefined; this.push(job); f(v); };
      job.resolve = done(resolve); job.reject = done(reject);
      job.ask = { id: Math.random().toString(36).slice(2), q: question }; this.push(job); this.emit('ask', this.view(job));
    });
  }
  answer(jobId, askId, yes) { const j = this.jobs.find(j => j.id === jobId); if (!j?.ask || j.ask.id !== askId) return false; yes ? j.resolve(true) : j.reject(new Stop('승인하지 않아 멈췄어요.')); return true; }

  async play(job, steps, opt) { for (const s of steps) await this.step(job, s, opt); if (!job.out) job.out = '끝냈어요.'; }

  async step(job, raw, { origin, trusted = false }) {
    if (job.stop) throw new Stop('멈췄어요.');
    if (!Object.hasOwn(LABEL, raw.a)) throw new Error(`모르는 동작이에요: ${raw.a}`);
    const s = { ...raw }; for (const k of ['t', 'v', 'p']) if (s[k] === '$last') s[k] = job.last ?? '';
    if (s.v != null) s.v = String(s.v);
    const row = { t: label(raw), ok: null }; job.log.push(row); this.push(job);
    const ask = q => trusted ? null : this.approve(job, q);
    const byAI = origin === 'ai', guarded = byAI || job.source === 'office';
    try {
      if (['trash', 'organize'].includes(s.a)) await ask(`${label(s)} — 진행할까요?\n(되돌릴 수 있어요)`);
      if (s.a === 'write' && fs.existsSync(this.files.resolve(s.p))) await ask(`이미 있는 파일이에요: ${s.p}\n새 내용으로 바꿀까요? (기존 파일은 보관함으로)`);
      if (s.a === 'open' && (isExecutable(s.p) || isExecutable(this.files.resolve(s.p, true)))) await this.approve(job, `프로그램을 실행하는 파일이에요: ${s.p}\n정말 열까요?`);
      if (s.a === 'upload' && !(origin === 'rule' && job.source === 'local')) await ask(`이 페이지에 파일을 올릴까요?\n${s.p} → ${(await this.browser.where()).url}`);
      // AI 가 내 파일을 본 뒤 웹으로 무언가 보내려 하면 묻는다(웹페이지 속 가짜 지시로 인한 유출 방지)
      let asked = false;
      if (byAI && job.sawFiles && WEB.includes(s.a) && s.a !== 'upload') { await ask(`파일을 읽은 뒤 웹 동작이에요. 진행할까요?\n${label(s)}`); asked = true; }
      if (byAI && s.a === 'press' && s.t === 'Enter' && !asked) await ask(`엔터를 누를까요? (전송될 수 있어요)\n${(await this.browser.where()).url}`);
      const ok = async p => {
        if (asked || trusted) return false;
        const danger = s.a === 'click' ? RISKY.test(p.name) && (guarded || !RISKY.test(s.t)) : guarded && s.enter && !/검색|search|^q$|query/i.test(p.name);
        if (danger) { await this.approve(job, s.a === 'click' ? `'${p.name}' 버튼을 누를까요?` : `'${p.name}'에 쓰고 엔터로 보낼까요?\n${short(s.v)}`); return true; }
        return false;
      };
      const out = await this.act(job, s, ok);
      if (FILE_READ.includes(s.a)) job.sawFiles = true;
      row.ok = true; row.out = String(out).slice(0, 200); job.last = String(out);
      job.out = String(out);
      (job.ran ||= []).push(raw); this.push(job);
      if (job.stop) throw new Stop('멈췄어요.'); return out;
    } catch (e) { if (row.ok) throw e; row.ok = false; row.out = e.message.slice(0, 200); this.push(job); throw e; }
  }

  async act(job, s, ok) {
    const F = this.files, B = this.browser, u = r => { (job.undo ||= []).unshift(...r.undo); return r.out; };
    switch (s.a) {
      case 'goto': return B.goto(String(s.t)); case 'click': return B.click(String(s.t), ok); case 'type': return B.type(String(s.t), s.v ?? '', s.enter, ok);
      case 'press': return B.press(s.t); case 'scroll': return B.scroll(s.t); case 'back': return B.back(); case 'reload': return B.reload();
      case 'read': return B.read(); case 'table': return B.table(+s.t || 1); case 'tabs': return B.tabList(); case 'tab': return B.tab(+s.t);
      case 'wait': for (let i = 0; i < Math.min(+s.t || 1, 300) * 2 && !job.stop; i++) await new Promise(r => setTimeout(r, 500)); return `${s.t}초 기다렸어요.`;
      case 'shot': { const d = new Date(), f = F.resolve(`작업폴더/캡처/${d.toISOString().slice(0, 10)}-${d.getTime()}.png`), b = await B.shot(); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); return `화면을 저장했어요: ${f}`; }
      case 'upload': return B.upload(s.t, F.resolve(s.p, true));
      case 'list': return F.list(s.p); case 'find': return F.find(s.v, s.p); case 'grep': return F.grep(s.v, s.p); case 'readFile': return F.readFile(s.p);
      case 'write': return u(F.write(s.p, s.v ?? '')); case 'append': return u(F.write(s.p, s.v ?? '', true));
      case 'move': return u(F.move(s.p, s.v)); case 'copy': return u(F.copy(s.p, s.v)); case 'rename': return u(F.rename(s.p, s.v));
      case 'mkdir': return F.mkdir(s.p); case 'trash': return u(F.trash(s.p)); case 'organize': return u(F.organize(s.p)); case 'open': return F.open(s.p);
    }
  }

  async think(job, prompt) { const r = await this.ai.ask(prompt, Object.keys(this.store.config.folders)); job.tokens += r.used; this.push(job); return r; }

  async agent(job, key) {
    const notes = []; let failed = 0, read = false, wrote = false, web = false;
    for (let turn = 0; turn < 8; turn++) {
      const scene = web && this.browser.connected ? await this.browser.brief().catch(() => '') : '(아직 안 엶)';
      const r = await this.think(job, `할 일: ${job.text}\n한 일:\n${notes.slice(-8).join('\n') || '없음'}\n<자료>\n화면: ${scene}\n</자료>`);
      for (const s of r.steps) {
        try {
          const out = String(await this.step(job, s, { origin: 'ai' }));
          if (WEB.includes(s.a) || PAGE_READ.includes(s.a) || s.a === 'tab') web = true;
          const big = PAGE_READ.includes(s.a) || FILE_READ.includes(s.a);
          if (big) read = true;
          else if (read && ['write', 'append', 'type'].includes(s.a) && s.v !== '$last') wrote = true;
          notes.push(`- ${label(s)} → 성공${big ? `\n<자료>\n${out.slice(0, r.steps.at(-1) === s ? 4000 : 1500)}\n</자료>` : ''}`);
          for (let i = 0; i < notes.length - 2; i++) if (notes[i].length > 500) notes[i] = notes[i].slice(0, 500) + '…\n</자료>';
        } catch (e) { if (e instanceof Stop) throw e; failed++; notes.push(`- ${label(s)} → 실패: ${e.message.slice(0, 250)}`); if (failed > 4) throw e; break; }
      }
      const lastFailed = notes.at(-1)?.includes('→ 실패');
      if (r.done && !(r.steps.length && lastFailed)) {
        // AI 가 읽고 새로 쓴 글이 들어간 순서는 외우지 않는다(다음에 낡은 내용이 다시 나가므로)
        if (job.ran?.length && !wrote && !lastFailed) { this.store.learned[key] = { steps: job.ran, answer: read, say: read ? '' : r.say, ts: Date.now() }; this.store.saveLearned(); }
        job.out = r.say || job.out || '끝냈어요.'; return;
      }
      if (!r.steps.length) throw new Error(r.say || '다음에 할 일을 정하지 못했어요.');
    }
    throw new Error('8번 안에 끝내지 못했어요. 지시를 나눠서 말해 주세요.');
  }

  tick(now = new Date()) {
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, day = now.toDateString();
    for (const s of this.store.schedules) if (s.time === hm && s.days.includes(now.getDay()) && s.last !== day) { s.last = day; this.store.saveSchedules(); this.submit(s.recipe, { source: 'schedule' }); }
  }
}
