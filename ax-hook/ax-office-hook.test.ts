import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAxAnswer, buildAxReplyKey, cleanQuestion } from "@/lib/ai/ax-search";
import { handleAxOfficeHook, resetAxDataCache, verifyAxCaller } from "@/lib/ai/ax-office-hook.server";

const DB = "https://hub.example";
const DATA_URL_PART = "ax-data/ax-web-data.json";
const AX_PREFIX = "/rooms/ax/messages/";

type Msg = { from: string; name?: string; text?: string; ts: number };

const DATA = {
  schema: "ax-web-data/1",
  counts: { papers: 1, cases: 1, frameworks: 1 },
  config: {
    k1: 1.5,
    b: 0.75,
    stop: ["the", "and"],
    synonyms: { 거버넌스: ["governance"] },
    caseSynonyms: {},
    domainHints: { "거버넌스·리스크": ["거버넌스", "governance"] },
    caseCategoryHints: {},
  },
  papers: [
    {
      id: "ax-001",
      title: "AI governance in practice",
      year: 2024,
      venue: "Journal of AI",
      doi: "10.1/x",
      url: "https://doi.org/10.1/x",
      license: "cc-by",
      cited_by_count: 10,
      domain: "거버넌스·리스크",
      framework_name: "GOV",
      summary: "거버넌스 요약",
      conditions: "적용 조건",
      analysis_source: "curated",
      weights: { ai: 1.5, governance: 2.2, 거버넌스: 1.1, "b:거버": 1.1, "b:버넌": 1.1, "b:넌스": 1.1 },
      evPool: [["framework", "Ethics boards review every AI system before release."]],
    },
  ],
  cases: [
    {
      id: "case-001",
      title: "AI governance case",
      company: "ACME",
      industry: "금융",
      company_size: "대기업",
      region: "국내",
      category: "백오피스·개발·문서 자동화",
      year: 2024,
      url: "https://example.com/case",
      problem: "문제 설명",
      solution: "해결 설명",
      results_roi: ["비용 30% 절감"],
      lessons_risks: ["교훈 한 줄"],
      weights: { ai: 1.2, governance: 1.8 },
    },
  ],
  frameworks: {
    거버넌스: {
      id: "governance",
      title: "AX 거버넌스 프레임워크",
      aliases: ["거버넌스", "governance"],
      purpose: "목적",
      stages: [{ step: 1, name: "원칙 정립", question: "원칙은?" }],
    },
  },
};

let message: Msg | null;
let stored: Map<string, Msg>;
let puts: string[];
let putStatus: number | undefined;
let dataOk: boolean;

beforeEach(() => {
  resetAxDataCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  message = { from: "@이광호", name: "이광호", text: "@AX전문가 AI 거버넌스 원칙은 어떻게 세우나?", ts: Date.now() };
  stored = new Map();
  puts = [];
  putStatus = undefined;
  dataOk = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes(DATA_URL_PART)) {
        return dataOk ? Response.json(DATA) : new Response(null, { status: 503 });
      }
      if (u.endsWith(AX_PREFIX + "msg.json")) return Response.json(message);
      if (u.includes(AX_PREFIX + "r_")) {
        const key = u.slice(u.indexOf(AX_PREFIX) + AX_PREFIX.length, -".json".length);
        if (init?.method !== "PUT") return Response.json(stored.get(key) ?? null);
        if (stored.has(key)) return new Response(null, { status: 401 });
        if (putStatus) return new Response(null, { status: putStatus });
        const body = JSON.parse(String(init.body)) as Msg;
        stored.set(key, body);
        puts.push(key);
        return Response.json(body);
      }
      throw new Error(`Unexpected URL: ${u}`);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AX 전용 방 실시간 웹훅", () => {
  it("makes the reply key deterministic and safe", () => {
    expect(buildAxReplyKey("-Pab/c.d$")).toBe("r_-Pab_c_d__ax_expert");
    expect(buildAxReplyKey("msg")).toBe("r_msg_ax_expert");
  });

  it("strips mentions from the question", () => {
    expect(cleanQuestion("@AX전문가 AI 거버넌스 원칙은?")).toBe("AI 거버넌스 원칙은?");
  });

  it("builds an answer with framework, paper evidence, DOI and case study", () => {
    const text = buildAxAnswer(DATA, "AI 거버넌스 원칙");
    expect(text).toContain("🧠 AX전문가 — 문의: AI 거버넌스 원칙");
    expect(text).toContain("[적용 프레임워크] AX 거버넌스 프레임워크");
    expect(text).toContain("[근거 논문 1편]");
    expect(text).toContain("DOI 10.1/x");
    expect(text).toContain("[관련 실제 케이스 스터디 1건]");
    expect(text).toContain("ACME");
  });

  it("replies once under the fixed key and skips a second call", async () => {
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({
      ok: true,
      replied: ["AX전문가"],
      key: "r_msg_ax_expert",
      chars: expect.any(Number),
    });
    expect(puts).toEqual(["r_msg_ax_expert"]);
    const reply = stored.get("r_msg_ax_expert");
    expect(reply?.from).toBe("@AX전문가");
    expect(reply?.name).toBe("AX전문가");
    expect(reply?.text).toContain("🧠 AX전문가 — 문의: AI 거버넌스 원칙은 어떻게 세우나?");
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: true, skipped: "already answered" });
    expect(puts).toHaveLength(1);
  });

  it("skips its own reply message", async () => {
    message = { from: "@AX전문가", name: "AX전문가", text: "@AX전문가 자기 글", ts: Date.now() };
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: true, skipped: "own message" });
    expect(puts).toHaveLength(0);
  });

  it("skips messages older than 10 minutes", async () => {
    message = { from: "@이광호", name: "이광호", text: "오래된 질문", ts: Date.now() - 11 * 60_000 };
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: true, skipped: "too old" });
    expect(puts).toHaveLength(0);
  });

  it("returns an error when the message does not exist", async () => {
    message = null;
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: false, error: "message not found" });
  });

  it("reports a 401 on save as an error when no reply exists", async () => {
    putStatus = 401;
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: false, error: "reply save failed (401)" });
  });

  it("treats a 401 on save as already answered when another request won the race", async () => {
    const [first, second] = await Promise.all([handleAxOfficeHook(DB, "msg"), handleAxOfficeHook(DB, "msg")]);
    expect([first, second].filter((r) => r.replied)).toHaveLength(1);
    expect([first, second].filter((r) => r.skipped === "already answered")).toHaveLength(1);
    expect(puts).toHaveLength(1);
  });

  it("returns an error when the knowledge data cannot be loaded", async () => {
    dataOk = false;
    expect(await handleAxOfficeHook(DB, "msg")).toEqual({ ok: false, error: "knowledge data unavailable" });
    expect(puts).toHaveLength(0);
  });
});

describe("AX 웹훅 호출자 확인", () => {
  it("accepts an allowed account's Firebase ID token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ users: [{ email: "infoattack52@gmail.com", emailVerified: true }] })),
    );
    expect(await verifyAxCaller("Bearer id-token")).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("accounts:lookup"),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("accepts an allowed office account even when emailVerified is false", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ users: [{ email: "evve@pickle-office.local", emailVerified: false }] })),
    );
    expect(await verifyAxCaller("Bearer id-token")).toBe(true);
  });

  it("rejects a missing, malformed, disallowed or invalid caller", async () => {
    expect(await verifyAxCaller(null)).toBe(false);
    expect(await verifyAxCaller("Basic abc")).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ users: [{ email: "someone@example.com", emailVerified: true }] })),
    );
    expect(await verifyAxCaller("Bearer id-token")).toBe(false);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 400 })));
    expect(await verifyAxCaller("Bearer id-token")).toBe(false);
  });
});
