// 🧠 AX 전용 방 실시간 웹훅 — 질문 메시지를 읽어 지식 DB(GitHub raw)로 답을 만들어
// rooms/ax/messages/r_<질문id>_ax_expert.json 에 한 번만 저장한다.
// · 지식 DB 는 5분마다 GitHub raw 에서 다시 읽는다(매일 09:30 자동 학습으로 DB 가 늘면 서버 수정 없이 반영).
// · 답변 키가 고정이라 RTDB 규칙(auth != null && !data.exists())이 중복 답변을 막는다.
import { buildAxAnswer, buildAxReplyKey, cleanQuestion } from "./ax-search";
import { hubFetch } from "./hub-auth.server";

type AxMsg = { from?: string; name?: string; text?: string; ts?: number };

const AX_DATA_URL =
  "https://raw.githubusercontent.com/infoattack52-gif/pickle-office/main/ax-data/ax-web-data.json";
const AX_DATA_TTL_MS = 5 * 60_000;   // 지식 DB 재확인 주기
const AX_MAX_AGE_MS = 10 * 60_000;   // 10분 넘은 질문에는 늦게 답하지 않는다
const AX_SENDER = { from: "@AX전문가", name: "AX전문가" };

// 호출자 확인 — 공개된 Firebase 웹 API 키(비밀 아님)로 ID 토큰을 검증한다.
const FIREBASE_API_KEY = "AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0";
const ALLOWED_CALLER_EMAILS = new Set([
  "infoattack52@gmail.com",       // 오피스맵에 로그인하는 사장님 계정
  "evve@pickle-office.local",     // 비서실 계정(백업 도구·검증용)
  "lovable@pickle-office.local",
  "ax_expert@pickle-office.local",
]);

/** 호출자 확인: `Authorization: Bearer <Firebase ID 토큰>`을 Firebase 에서 검증해 허용 계정일 때만 true. */
export async function verifyAxCaller(authorization: string | null | undefined): Promise<boolean> {
  const m = String(authorization || "").match(/^Bearer\s+(.+)$/i);
  const token = m?.[1]?.trim() ?? "";
  if (!token) return false;
  try {
    const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: token }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { users?: Array<{ email?: string }> };
    const user = data.users && data.users[0];
    if (!user || !user.email) return false;
    // 허용 이메일 목록이 정확한 4개뿐이라 emailVerified 조건은 두지 않는다(비서실 계정은 메일 인증 링크를 쓰지 않아 항상 false).
    return ALLOWED_CALLER_EMAILS.has(user.email.toLowerCase());
  } catch {
    return false;
  }
}

let cached: { data: any; at: number } | null = null;
let inflight: Promise<any> | null = null;

/** 테스트 전용: 지식 DB 캐시를 비운다. */
export function resetAxDataCache() {
  cached = null;
  inflight = null;
}

async function fetchAxData(): Promise<any> {
  const res = await fetch(AX_DATA_URL, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`ax data fetch failed (${res.status})`);
  const data = await res.json();
  if (!data || !Array.isArray(data.papers)) throw new Error("ax data invalid");
  const cfg = data.config || (data.config = {});
  cfg._stop = new Set(cfg.stop || []);
  return data;
}

/** GitHub raw 의 지식 DB(ax-web-data.json)를 5분 캐시로 돌려준다. 실패하면 직전 캐시를 쓴다. */
export async function getAxData(): Promise<any | null> {
  if (cached && Date.now() - cached.at < AX_DATA_TTL_MS) return cached.data;
  if (!inflight) {
    inflight = fetchAxData()
      .then((data) => {
        cached = { data, at: Date.now() };
        return data;
      })
      .finally(() => {
        inflight = null;
      });
  }
  try {
    return await inflight;
  } catch (e) {
    console.warn("ax-office-hook: knowledge data unavailable", e);
    return cached ? cached.data : null;
  }
}

export async function handleAxOfficeHook(db: string, id?: string): Promise<Record<string, unknown>> {
  if (!id) return { ok: false, error: "id is required" };

  // 게시된 본문(text)은 믿지 않고, id 로 실제 메시지를 다시 읽어 질문을 얻는다.
  const msgRes = await hubFetch(`${db}/rooms/ax/messages/${encodeURIComponent(id)}.json`);
  if (!msgRes.ok) return { ok: false, error: `message read failed (${msgRes.status})` };
  const msg = (await msgRes.json()) as AxMsg | null;
  if (!msg || !msg.text) return { ok: false, error: "message not found" };
  if ((msg.from || "") === AX_SENDER.from) return { ok: true, skipped: "own message" };
  if (msg.ts && Date.now() - msg.ts > AX_MAX_AGE_MS) return { ok: true, skipped: "too old" };

  const replyKey = buildAxReplyKey(id);
  const existingRes = await hubFetch(`${db}/rooms/ax/messages/${replyKey}.json`);
  if (existingRes.ok) {
    const old = await existingRes.json();
    if (old) return { ok: true, skipped: "already answered" };
  }

  const data = await getAxData();
  if (!data) return { ok: false, error: "knowledge data unavailable" };

  const question = cleanQuestion(msg.text) || msg.text;
  const text = buildAxAnswer(data, question);

  const posted = await hubFetch(`${db}/rooms/ax/messages/${replyKey}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...AX_SENDER, text, ts: Date.now() }),
  });
  // 고정 키가 이미 있으면 RTDB 규칙이 401(permission denied)로 거절한다.
  // 인증 만료도 똑같이 401 이므로, 답장이 실제로 있는지 다시 읽어 확인해야 진짜 오류가 묻히지 않는다.
  if (posted.status === 401 || posted.status === 403 || posted.status === 412) {
    const again = await hubFetch(`${db}/rooms/ax/messages/${replyKey}.json`);
    if (again.ok && (await again.json())) return { ok: true, skipped: "already answered" };
  }
  if (!posted.ok) return { ok: false, error: `reply save failed (${posted.status})` };
  return { ok: true, replied: [AX_SENDER.name], key: replyKey, chars: text.length };
}
