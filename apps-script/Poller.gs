/**
 * 피클 합동 비서실 — 1분 주기 텔레그램 감시 폴러 (2026-12-18 신설)
 * -------------------------------------------------------------
 * 오피스맵(app.js)의 텔레그램 웹훅은 "로그인한 사장님이 웹에서 글을 쓸 때"만 불린다.
 * 다른 비서들이 서버·API(REST)로 직접 올리는 글(예: @뮤즈, @하선비서, @AX전문가 답장)은
 * PC·브라우저가 꺼져 있으면 알림이 가지 않는다.
 * → 이 함수를 1분마다 시간 기반 트리거로 실행해 rooms/main · rooms/ax 의 새 글을
 *   텔레그램(chat_id 9042698177)으로 보낸다. 이브 크레딧 0, 비용 0.
 *
 * 동작
 *   1) 스크립트 속성 FB_API_KEY · FB_EMAIL · FB_PASSWORD 로 Firebase 로그인해 idToken 발급.
 *      토큰은 CacheService 에 50분 캐시(매분 로그인 호출 X).
 *   2) rooms/main/messages (limitToLast 20), rooms/ax/messages (limitToLast 15) 를 ts 순으로 GET.
 *   3) POLL_LAST_MAIN_TS · POLL_LAST_AX_TS 커서보다 ts 가 큰 새 글만.
 *      · 커서가 없으면(최초 실행) 현재 시각으로 초기화만 하고 아무것도 보내지 않는다(과거 글 폭탄 방지).
 *      · from 이 '@이광호' 인 글은 건너뛴다(사장님이 쓴 글은 app.js 웹훅이 즉시 보냄).
 *      · 발송은 Telegram.gs 의 tgSend_ 를 그대로 쓴다 → 같은 메시지 id 는 CacheService
 *        'tg:'+id 로 10분 1회 제한되므로, 웹훅과 겹쳐도 두 번 울리지 않는다.
 *   4) 처리한 메시지의 최대 ts 로 커서를 갱신. 발송 실패 글이 있으면 거기서 멈추고 다음 실행에 재시도.
 *
 * 2026-12-19 추가 — @제미나이 자동 응답
 *   같은 새 글에 대해 Gemini.gs 의 geminiMaybeReply_() 를 부른다. 텔레그램 발송과 독립이라
 *   사장님 글(@이광호, 텔레그램 제외 대상)의 멘션에도 답한다. 답장은 1회 실행 최대
 *   GEMINI_MAX_PER_RUN(기본 3)건, Gemini 호출이 느려도 폴러는 실패로 멈추지 않고 계속 진행한다.
 *
 * 주의: Utilities.sleep 없음 — 1회 1~2초(제미나이 답장 시 +1~3초).
 * 무료 계정 일일 트리거 실행 한도 90분/일 안에서 1분 주기(하루 약 12~20분)로 충분하다.
 * 비밀번호·토큰은 스크립트 속성에만 있고 코드·로그·응답에 찍지 않는다.
 */

var POLL_DB_URL = 'https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app';
var POLL_EXCLUDE_FROM = ['@이광호'];   /* 사장님 글 제외 (app.js 웹훅이 즉시 전송) */
var POLL_TOKEN_CACHE_KEY = 'fb_id_token';
var POLL_TOKEN_CACHE_SEC = 3000;       /* 50분 (Firebase idToken 수명 60분) */
var POLL_ROOMS = [
  { room: 'main', prop: 'POLL_LAST_MAIN_TS', limit: 20 },
  { room: 'ax',   prop: 'POLL_LAST_AX_TS',   limit: 15 }
];

/* 시간 기반 트리거(1분) 대상 함수 — 절대 throw 하지 않고 결과를 로그·속성에 남긴다. */
function pollOfficeMessages() {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log('[poller] skipped: another run holds the lock');
    return;
  }
  var summary = { at: new Date().toISOString(), sent: 0, skipped: 0, scanned: 0, rooms: {} };
  var geminiBudget = { count: 0 };     /* 이번 실행에서 @제미나이 답장을 시도할 수 있는 횟수 */
  try {
    var now = Date.now();
    /* 최초 실행: 커서만 현재 시각으로 박고 종료 — 지난 글은 보내지 않는다. */
    var missing = [];
    for (var i = 0; i < POLL_ROOMS.length; i++) {
      if (!props.getProperty(POLL_ROOMS[i].prop)) missing.push(POLL_ROOMS[i]);
    }
    if (missing.length) {
      for (var j = 0; j < missing.length; j++) props.setProperty(missing[j].prop, String(now));
      var names = [];
      for (var q = 0; q < missing.length; q++) names.push(missing[q].prop);
      summary.init = names;
      summary.note = 'cursors initialized; nothing sent';
      pollSave_(props, summary);
      Logger.log('[poller] ' + JSON.stringify(summary));
      return;
    }

    var token = pollerToken_(props, false);
    for (var k = 0; k < POLL_ROOMS.length; k++) {
      var spec = POLL_ROOMS[k];
      var last = Number(props.getProperty(spec.prop) || 0);
      var res = pollerGet_(spec.room, spec.limit, token);
      if (res.code === 401 || res.code === 403) {
        /* 캐시된 토큰이 만료됐으면 새로 받아 1회 재시도 */
        token = pollerToken_(props, true);
        res = pollerGet_(spec.room, spec.limit, token);
      }
      if (res.code !== 200) {
        summary.rooms[spec.room] = { http: res.code, error: 'fetch_failed', cursor: last };
        continue;
      }
      var data = (res.body && typeof res.body === 'object') ? res.body : {};
      var ids = Object.keys(data);
      var items = [];
      for (var n = 0; n < ids.length; n++) {
        var m = data[ids[n]];
        if (!m || typeof m !== 'object') continue;
        var ts = Number(m.ts) || 0;
        if (ts > last) items.push({ id: ids[n], m: m, ts: ts });
      }
      items.sort(function (a, b) { return a.ts - b.ts || (a.id < b.id ? -1 : 1); });

      var cursor = last;
      var roomStats = { scanned: ids.length, fresh: items.length, sent: 0, skipped: 0, gemini: { replied: 0, asked: 0, skipped: 0, error: '' } };
      for (var p = 0; p < items.length; p++) {
        var it = items[p];

        /* 1) @제미나이 자동 응답 (텔레그램 제외 대상인 사장님 글에도 답한다) */
        if (typeof geminiMaybeReply_ === 'function') {
          var gem = geminiMaybeReply_(spec.room, it.id, it.m, items, p, geminiBudget);
          if (gem && gem.replied) roomStats.gemini.replied++;
          else if (gem && gem.error) { roomStats.gemini.error = String(gem.error).slice(0, 80); roomStats.gemini.asked++; }
          else if (gem && gem.asked) roomStats.gemini.asked++;
          else roomStats.gemini.skipped++;
        }

        /* 2) 텔레그램 알림 */
        if (POLL_EXCLUDE_FROM.indexOf(String(it.m.from || '').trim()) >= 0) {
          cursor = Math.max(cursor, it.ts);   /* 사장님 글은 보내지 않고 지나간다 */
          continue;
        }
        var r = tgSend_({
          id: it.id,
          room: spec.room,
          from: it.m.from || '',
          name: it.m.name || '',
          text: it.m.text || ''
        });
        if (r && r.ok) {
          if (r.skipped === 'duplicate') roomStats.skipped++; else roomStats.sent++;
          cursor = Math.max(cursor, it.ts);
        } else if (r && r.error === 'empty_text') {
          roomStats.skipped++;                 /* 본문 없는 글(첨부만 등)은 지나간다 */
          cursor = Math.max(cursor, it.ts);
        } else {
          roomStats.error = (r && r.error) || 'send_failed';
          break;                               /* 이 글부터 다음 실행에서 재시도 */
        }
      }
      summary.sent += roomStats.sent;
      summary.skipped += roomStats.skipped;
      summary.scanned += roomStats.scanned;
      summary.rooms[spec.room] = roomStats;
      if (cursor !== last) props.setProperty(spec.prop, String(cursor));
    }
    pollSave_(props, summary);
    Logger.log('[poller] ' + JSON.stringify(summary));
  } catch (e) {
    summary.ok = false;
    summary.error = String((e && e.message) || e);
    try { pollSave_(props, summary); } catch (x) {}
    Logger.log('[poller] error: ' + JSON.stringify(summary));
  } finally {
    try { lock.releaseLock(); } catch (y) {}
  }
}

/* 실행 흔적 — 마지막 실행 시각과 요약(짧게). 편집기 스크립트 속성 화면에서도 보인다. */
function pollSave_(props, summary) {
  try {
    props.setProperty('POLL_LAST_RUN', String(Date.now()));
    props.setProperty('POLL_LAST_SUMMARY', JSON.stringify(summary).slice(0, 450));
  } catch (e) {}
}

/* Firebase Email/Password 로그인 → idToken (50분 캐시). force=true 면 캐시 무시. */
function pollerToken_(props, force) {
  var cache = CacheService.getScriptCache();
  if (!force) {
    try {
      var hit = cache.get(POLL_TOKEN_CACHE_KEY);
      if (hit) return hit;
    } catch (e) {}
  }
  var key = String(props.getProperty('FB_API_KEY') || FIREBASE_API_KEY || '').trim();
  var email = String(props.getProperty('FB_EMAIL') || '').trim();
  var pw = String(props.getProperty('FB_PASSWORD') || '');
  if (!key || !email || !pw) throw new Error('missing script properties: FB_API_KEY / FB_EMAIL / FB_PASSWORD');
  var res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + encodeURIComponent(key),
    {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ email: email, password: pw, returnSecureToken: true }),
      muteHttpExceptions: true
    }
  );
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (e2) {}
  if (code !== 200 || !body || !body.idToken) {
    var why = (body && body.error && body.error.message) || ('http ' + code);
    throw new Error('firebase signIn failed: ' + String(why).slice(0, 80));
  }
  cache.put(POLL_TOKEN_CACHE_KEY, body.idToken, POLL_TOKEN_CACHE_SEC);
  return body.idToken;
}

/* RTDB 최근 메시지 GET — ts 정렬, 마지막 limit 개 */
function pollerGet_(room, limit, token) {
  var url = POLL_DB_URL + '/rooms/' + encodeURIComponent(room) + '/messages.json' +
    '?orderBy=%22ts%22&limitToLast=' + encodeURIComponent(String(limit)) +
    '&auth=' + encodeURIComponent(token);
  var res = UrlFetchApp.fetch(url, { method: 'get', muteHttpExceptions: true });
  var code = res.getResponseCode();
  var body = null;
  try { body = JSON.parse(res.getContentText() || 'null'); } catch (e) {}
  return { code: code, body: body };
}
