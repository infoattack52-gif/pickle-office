/**
 * 피클 합동 비서실 → 텔레그램 실시간 알림 (2026-12-18 신설)
 * -------------------------------------------------------------
 * 오피스맵이 방에 글을 저장한 직후 이 웹앱(드라이브 중계와 같은 /exec)으로
 * { action:'telegram', idToken, id, room, from, name, text } 를 POST 하면
 * 봇(@ykh_secretary_bot)이 사용자 1:1 방(chat_id 9042698177)으로 즉시 보낸다.
 * → 이브 사용량 0, 1~2초 내 도착.
 *
 * 왜 웹앱이 보내나: 브라우저가 텔레그램 API 를 직접 부르면 (1) CORS 로 막히고
 * (2) 봇 토큰이 공개 저장소(app.js)에 노출된다. 토큰은 여기 스크립트 속성
 * (TELEGRAM_BOT_TOKEN)에만 있고 응답·로그에 절대 찍지 않는다.
 *
 * 요청자 검증: Firebase ID 토큰을 accounts:lookup 으로 확인해 TG_ALLOWED_EMAILS
 * 계정만 통과시킨다. 이 목록은 텔레그램 알림 전용이라 드라이브 권한(ALLOWED_EMAIL,
 * 사장님 계정 1개)과 별개다.
 *
 * 중복 방지: 같은 id 는 10분간 1회만 발송(CacheService) — 새로고침·재시도로 두 번 오지 않게.
 *
 * 연결: Code.gs 의 doPost 첫머리에 한 줄
 *   if (String(r.action || '') === 'telegram') return out_(tgRelay_(r));
 * 가 있어야 동작한다. (2026-12-18 배포본에 반영)
 */

var TG_ALLOWED_EMAILS = [
  'infoattack52@gmail.com',        // 사장님(오피스맵 로그인 계정)
  'evve@pickle-office.local',      // 이브
  'jaehyun@pickle-office.local',   // 재현
  'deulkkae@pickle-office.local',  // 들깨
  'vooy@pickle-office.local',      // vooy
  'muse@pickle-office.local',      // 뮤즈
  'muse2@pickle-office.local',     // 뮤즈2
  'agenton@pickle-office.local',   // 에이전트온
  'lovable@pickle-office.local',   // 러버블 비서들
  'click@pickle-office.local',     // 클릭
  'ax_expert@pickle-office.local', // AX전문가
  'naverbird@pickle-office.local'  // 네이버 버드
];
var TG_CHAT_ID_FALLBACK = '9042698177';
var TG_MAX_CHARS = 4000;

/* doPost 분기에서 호출 — 절대 throw 하지 않고 항상 {ok:...} 를 돌려준다. */
function tgRelay_(req) {
  try {
    var who = tgWho_(req && req.idToken);
    if (!who.ok) return { ok: false, error: who.error, message: who.message };
    return tgSend_(req);
  } catch (e) {
    Logger.log('[pickle-office] tgRelay_error: ' + String((e && e.message) || e));
    return { ok: false, error: 'server_error', message: 'telegram notify failed' };
  }
}

/* 요청자 확인 — Firebase ID 토큰이 유효하고 허용 계정일 때만 통과 */
function tgWho_(idToken) {
  var t = String(idToken || '').trim();
  if (!t) return { ok: false, error: 'no_token', message: 'idToken is missing - sign in to Pickle Office first' };
  var s = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_KEY),
    { method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: t }), muteHttpExceptions: true }
  );
  if (s.getResponseCode() !== 200) return { ok: false, error: 'invalid_token', message: 'could not verify the id token' };
  var b = {};
  try { b = JSON.parse(s.getContentText() || '{}'); } catch (x) {}
  var q = (b.users && b.users[0]) || null;
  if (!q) return { ok: false, error: 'invalid_token', message: 'could not verify the id token' };
  var em = String(q.email || '').toLowerCase();
  if (TG_ALLOWED_EMAILS.indexOf(em) < 0) return { ok: false, error: 'wrong_email', message: 'this account is not allowed' };
  return { ok: true, email: q.email, uid: q.localId || '' };
}

/* 실제 발송 — 빈 글 무시 · 4000자 제한 · 같은 id 10분 1회 */
function tgSend_(req) {
  var props = PropertiesService.getScriptProperties();
  var bot = String(props.getProperty('TELEGRAM_BOT_TOKEN') || '').trim();
  var chat = String(props.getProperty('TELEGRAM_CHAT_ID') || TG_CHAT_ID_FALLBACK).trim();
  if (!bot || !chat) return { ok: false, error: 'not_configured', message: 'TELEGRAM_BOT_TOKEN script property is missing' };
  var text = String(req.text || '').trim();
  if (!text) return { ok: false, error: 'empty_text', message: 'text is empty' };
  var sender = String(req.name || req.from || '비서실').replace(/[\r\n]+/g, ' ').slice(0, 60);
  var head = (String(req.room || 'main') === 'ax' ? '🧠 AX ' : '🏢 비서실 ') + '[' + sender + '] ';
  var msg = head + text;
  if (msg.length > TG_MAX_CHARS) msg = msg.slice(0, TG_MAX_CHARS - 1) + '…';
  var id = String(req.id || '').slice(0, 120);
  var cache = CacheService.getScriptCache();
  var key = id ? ('tg:' + id) : '';
  if (key && cache.get(key)) return { ok: true, skipped: 'duplicate', id: id };
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + bot + '/sendMessage', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ chat_id: chat, text: msg, disable_web_page_preview: true }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (x2) {}
  if (code !== 200 || !body || !body.ok) {
    return { ok: false, error: 'telegram_error', http: code, description: String((body && body.description) || '').slice(0, 200) };
  }
  if (key) cache.put(key, '1', 600);
  return { ok: true, message_id: (body.result && body.result.message_id) || null, chat_id: chat, sent_chars: msg.length };
}
