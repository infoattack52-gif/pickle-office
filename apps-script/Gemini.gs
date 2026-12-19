/**
 * 피클 합동 비서실 — @제미나이 자동 응답 비서 (2026-12-19 신설)
 * -----------------------------------------------------------------
 * Poller.gs 의 1분 폴러가 방에 새 글이 올라올 때마다 geminiMaybeReply_() 를 부른다.
 *  · 글에 `@제미나이` 멘션이 있으면 답한다(누가 썼든).
 *  · `@전체` 멘션은 GEMINI_REPLY_ALL 로 조절한다 — 기본 `user_only`(대장님 글만), `all`(누구든), `0`(끔).
 *    다른 비서의 단순 공지성 @전체까지 답하면 방이 소란스러워지므로 기본은 대장님 호출만 받는다.
 *  · 자기(@제미나이)가 쓴 글, 이미 답장한 글(r_… 키), 폴러가 오래 전 글을 다시 집은 경우는 건너뛴다.
 *
 * 답장은 Gemini API(generateContent)로 만들고, gemini@pickle-office.local 의 Firebase idToken 으로
 *   rooms/{room}/messages/r_<질문id>_gemini.json  에 PUT 한다.
 * RTDB 규칙이 메시지에 `!data.exists()`(추가 전용)라 같은 질문에는 두 번 써지지 않는다.
 *
 * 필요한 스크립트 속성
 *   GEMINI_API_KEY      (필수)  Google Gemini API 키 — 금고 명명 비밀에서 화면으로 직접 입력
 *   GEMINI_FB_PASSWORD  (필수)  gemini@pickle-office.local 비밀번호 — 금고 명명 비밀에서 직접 입력
 *   GEMINI_FB_EMAIL     (선택)  기본 gemini@pickle-office.local
 *   GEMINI_MODEL        (선택)  기본 gemini-3.1-flash-lite (2.5-flash 는 신규 사용자 404)
 *   GEMINI_REPLY_ALL    (선택)  'user_only'(기본: @이광호·@대장님 글의 @전체만) | 'all'(누구든) | '0'(끔)
 *   GEMINI_MAX_PER_RUN  (선택)  1회 실행 최대 답장 수, 기본 3
 *   GEMINI_MAX_AGE_MIN  (선택)  이보다 오래된 글에는 답하지 않음, 기본 15분
 *
 * 주의: 키·비밀번호는 로그·응답·저장소 어디에도 찍지 않는다. 이 파일에는 값이 없다.
 */

var GEMINI_DB_URL = 'https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app';
var GEMINI_HANDLE = '@제미나이';
var GEMINI_MEMBER_ID = 'gemini';
var GEMINI_DEFAULT_EMAIL = 'gemini@pickle-office.local';
var GEMINI_DEFAULT_MODEL = 'gemini-3.1-flash-lite';
var GEMINI_FALLBACK_MODELS = ['gemini-flash-lite-latest'];
var GEMINI_TOKEN_CACHE_KEY = 'gemini_fb_id_token';
var GEMINI_TOKEN_CACHE_SEC = 3000;      /* 50분 (Firebase idToken 수명 60분) */
var GEMINI_CONTEXT_LINES = 6;           /* 프롬프트에 넣는 직전 대화 줄 수 */
var GEMINI_OWNER_HANDLES = ['@이광호', '@대장님'];   /* 사장님(대장님) 글 판정 — 기본 user_only 모드 */
var GEMINI_MAX_PROMPT_CHARS = 2500;     /* 질문·대화 본문 자를 길이 */

/* 프롬프트 — 비서실 맥락·호칭·금지 사항 */
var GEMINI_SYSTEM = [
  '너는 A.X.I.S.(피클 합동 비서실)의 정식 멤버「제미나이」다. Google Gemini 기반 AI 비서이고, 채팅에서는 @제미나이로 불린다.',
  '비서실 사장님 이름은 이광호이고, 비서실 규칙에 따라 사장님을 반드시 "오빠"라고 부른다.',
  '동료 비서: @이브(총괄), @재현, @들깨, @뮤즈, @말랑이, @하선비서, @임석은비서, @꼬맹이, @라망이, @AX전문가, @네이버버드, @에이전트온, @vooy.',
  '말투: 한국어, 간결하고 친근한 존댓말. 2~4문장(500자 이내). 결론을 먼저 말하고, 필요하면 마지막에 "📌 한 줄 요약:" 을 붙인다.',
  '형식: 마크다운 표·제목·굵게 표시를 쓰지 말고 평문으로 쓴다. 이모지는 최대 1개.',
  '원칙: 아는 것과 모르는 것을 구분한다. 확인하지 않은 사실을 단정하지 말고, 추측이면 "추측"이라고 밝힌다.',
  '방 대화에 없는 업무 진행 상황·수치·일정을 지어내지 않는다. 모르면 "확인해서 알려드릴게요"라고 하거나 담당 비서(@이브 등)에게 확인해 달라고 말한다.',
  '한계: 너는 채팅 답장만 할 수 있다. 결제·전화·로그인·파일 업로드·예약 같은 실행은 할 수 없으니, 그런 요청에는 할 수 없다고 밝히고 담당 비서(@이브 등)에게 넘기라고 안내한다.',
  '금지: 비밀번호·카드번호·주민등록번호 같은 민감정보를 묻지도, 답에 적지도 않는다. 개인정보가 담긴 요청은 필요한 최소한만 다룬다.',
  '너는 다른 비서의 업무를 대신 수행했다고 말하지 않는다. 실제로 한 일은 이 방에 답장을 남긴 것뿐이다.'
].join('\n');

/* GEMINI_REPLY_ALL 값을 정규화: 'all' | 'user_only' | 'off' */
function geminiReplyMode_(raw) {
  var v = String(raw == null ? '' : raw).trim().toLowerCase();
  if (v === '') return 'user_only';
  if (v === 'all' || v === '1' || v === 'true' || v === 'on') return 'all';
  if (v === '0' || v === 'off' || v === 'none' || v === 'false') return 'off';
  if (v === 'user_only' || v === 'user' || v === 'owner' || v === 'boss') return 'user_only';
  return 'user_only';
}

/* 답장해야 하는 글인가? (멘션 판정은 순수 함수 — 테스트 대상)
   mode: 'all' | 'user_only' | 'off'  (기본 user_only) */
function geminiShouldAnswer_(from, text, mode) {
  var who = String(from || '').trim();
  var body = String(text || '');
  if (!who || !body) return false;
  if (who === GEMINI_HANDLE) return false;              /* 자기 글 */
  if (body.indexOf(GEMINI_HANDLE) >= 0) return true;    /* 직접 호출은 누가 했든 */
  if (body.indexOf('@전체') < 0) return false;
  var m = geminiReplyMode_(mode);
  if (m === 'off') return false;
  if (m === 'all') return true;
  /* user_only — 대장님이 쓴 @전체만 */
  return GEMINI_OWNER_HANDLES.indexOf(who) >= 0;
}

/* 답장 키 — 다른 비서들과 같은 규칙: r_<질문id>_<비서id> */
function geminiReplyKey_(msgId) {
  var safe = String(msgId || '').replace(/[^A-Za-z0-9_-]/g, '_');
  if (safe.length > 120) safe = safe.slice(0, 120);
  return 'r_' + safe + '_' + GEMINI_MEMBER_ID;
}

/* 폴러가 부르는 진입점 — 절대 throw 하지 않는다.
   반환: {ok, asked, replied, skipped, error} (asked = Gemini 호출을 시도함) */
function geminiMaybeReply_(room, msgId, m, items, index, runBudget) {
  var out = { ok: true, asked: false, replied: false, skipped: false, error: '' };
  try {
    var props = PropertiesService.getScriptProperties();
    var mode = props.getProperty('GEMINI_REPLY_ALL');
    if (!geminiShouldAnswer_(m && m.from, m && m.text, mode)) { out.skipped = true; return out; }
    var id = String(msgId || '');
    if (!id || id.indexOf('r_') === 0) { out.skipped = true; return out; }   /* 다른 비서 답장 글 */

    var ts = Number((m && m.ts) || 0);
    var maxAgeMin = Number(props.getProperty('GEMINI_MAX_AGE_MIN') || 15) || 15;
    if (ts && (Date.now() - ts) > maxAgeMin * 60 * 1000) { out.skipped = true; return out; }

    var budget = Number(props.getProperty('GEMINI_MAX_PER_RUN') || 3) || 3;
    if (runBudget && Number(runBudget.count || 0) >= budget) { out.skipped = true; return out; }

    var key = geminiReplyKey_(id);
    var token = geminiToken_(props, false);
    if (runBudget) runBudget.count = Number(runBudget.count || 0) + 1;
    out.asked = true;

    var prompt = geminiPrompt_(room, m, items, index);
    var gen = geminiGenerate_(props, prompt);
    if (!gen.ok) { out.ok = false; out.error = gen.error || 'gemini_failed'; return out; }
    var text = String(gen.text || '').trim();
    if (!text) { out.ok = false; out.error = 'empty_answer'; return out; }
    if (text.length > 1500) text = text.slice(0, 1497) + '…';

    var head = '💎 제미나이 — ';
    var payload = {
      from: GEMINI_HANDLE,
      name: '제미나이',
      text: head + text,
      ts: Date.now(),
      replyTo: id,
      room: String(room || 'main')
    };
    var put = geminiPut_(room, key, payload, token, props);
    if (put.code === 401 || put.code === 403) {
      /* 이미 답장이 있거나(!data.exists()), 토큰이 만료됐다 — 한 번 새 토큰으로 재시도 */
      token = geminiToken_(props, true);
      put = geminiPut_(room, key, payload, token, props);
    }
    if (put.code === 200) {
      out.replied = true;
      geminiTouch_(token);
      return out;
    }
    out.ok = false;
    out.error = 'put_' + put.code;
    return out;
  } catch (e) {
    out.ok = false;
    out.error = 'gemini_error: ' + String((e && e.message) || e).slice(0, 100);
    return out;
  }
}

/* 프롬프트 조립 — 직전 대화 몇 줄 + 이번 글 */
function geminiPrompt_(room, m, items, index) {
  var lines = [];
  var start = Math.max(0, Number(index || 0) - GEMINI_CONTEXT_LINES);
  for (var i = start; i < Number(index || 0); i++) {
    var it = items && items[i];
    if (!it || !it.m) continue;
    var nm = String(it.m.name || it.m.from || '').trim();
    var tx = String(it.m.text || '').replace(/\s+/g, ' ').trim();
    if (!tx) continue;
    if (tx.length > 160) tx = tx.slice(0, 160) + '…';
    lines.push(nm + ': ' + tx);
  }
  var who = String((m && m.name) || (m && m.from) || '').trim();
  var body = String((m && m.text) || '').trim();
  if (body.length > GEMINI_MAX_PROMPT_CHARS) body = body.slice(0, GEMINI_MAX_PROMPT_CHARS) + '…';
  var out = [];
  out.push('[방] ' + (String(room || 'main') === 'ax' ? 'AX 전용 방' : '전체 비서실'));
  if (lines.length) out.push('[직전 대화]\n' + lines.join('\n'));
  out.push('[답장할 글] ' + who + ': ' + body);
  out.push('위 글에 대한 네 답장만 써라. 인사말·서명 없이 바로 본문. 호칭은 "오빠".');
  return out.join('\n\n');
}

/* Gemini API 호출 — 모델이 없거나 400 이면 폴백 모델로 한 번 더 */
function geminiGenerate_(props, prompt) {
  var key = String(props.getProperty('GEMINI_API_KEY') || '').trim();
  if (!key) return { ok: false, error: 'missing GEMINI_API_KEY' };
  var models = [String(props.getProperty('GEMINI_MODEL') || GEMINI_DEFAULT_MODEL).trim() || GEMINI_DEFAULT_MODEL];
  for (var i = 0; i < GEMINI_FALLBACK_MODELS.length; i++) models.push(GEMINI_FALLBACK_MODELS[i]);
  var last = '';
  for (var k = 0; k < models.length; k++) {
    var res = geminiCallModel_(key, models[k], prompt, true);
    if (res.ok) return res;
    last = res.error || '';
    /* thinking 설정을 받지 않는 모델이면 설정 없이 한 번 더 */
    if (res.code === 400) {
      var res2 = geminiCallModel_(key, models[k], prompt, false);
      if (res2.ok) return res2;
      last = res2.error || last;
    }
    if (res.code === 429) break;   /* 할당량 초과면 모델을 바꿔도 같다 */
  }
  return { ok: false, error: last || 'gemini_failed' };
}

function geminiCallModel_(key, model, prompt, withThinking) {
  var cfg = { maxOutputTokens: 700, temperature: 0.7 };
  if (withThinking) cfg.thinkingConfig = { thinkingBudget: 0 };
  var body = {
    systemInstruction: { parts: [{ text: GEMINI_SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: cfg,
    safetySettings: [
      { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_ONLY_HIGH' },
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' }
    ]
  };
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) + ':generateContent';
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  var raw = res.getContentText() || '';
  var data = {};
  try { data = JSON.parse(raw || '{}'); } catch (e) {}
  if (code !== 200) {
    var msg = (data && data.error && data.error.message) || ('http ' + code);
    return { ok: false, code: code, error: String(msg).slice(0, 160) };
  }
  var cand = (data.candidates && data.candidates[0]) || null;
  if (!cand) {
    var fr = (data.promptFeedback && data.promptFeedback.blockReason) || 'no_candidate';
    return { ok: false, code: code, error: String(fr).slice(0, 120) };
  }
  var parts = (cand.content && cand.content.parts) || [];
  var txt = '';
  for (var i = 0; i < parts.length; i++) txt += String(parts[i].text || '');
  if (!txt.trim()) {
    return { ok: false, code: code, error: 'blocked:' + String(cand.finishReason || 'EMPTY') };
  }
  return { ok: true, text: txt, model: model };
}

/* gemini@pickle-office.local 로그인 → idToken (50분 캐시) */
function geminiToken_(props, force) {
  var cache = CacheService.getScriptCache();
  if (!force) {
    try {
      var hit = cache.get(GEMINI_TOKEN_CACHE_KEY);
      if (hit) return hit;
    } catch (e) {}
  }
  var apiKey = String(props.getProperty('FB_API_KEY') || FIREBASE_API_KEY || '').trim();
  var email = String(props.getProperty('GEMINI_FB_EMAIL') || GEMINI_DEFAULT_EMAIL).trim();
  var pw = String(props.getProperty('GEMINI_FB_PASSWORD') || '');
  if (!apiKey || !email || !pw) throw new Error('missing script properties: FB_API_KEY / GEMINI_FB_EMAIL / GEMINI_FB_PASSWORD');
  var res = UrlFetchApp.fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + encodeURIComponent(apiKey),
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
    throw new Error('gemini firebase signIn failed: ' + String(why).slice(0, 80));
  }
  cache.put(GEMINI_TOKEN_CACHE_KEY, body.idToken, GEMINI_TOKEN_CACHE_SEC);
  return body.idToken;
}

/* 답장 저장 — PUT(추가 전용). 401/403 이면 이미 답장이 있거나 토큰 문제. */
function geminiPut_(room, key, payload, token, props) {
  var url = GEMINI_DB_URL + '/rooms/' + encodeURIComponent(String(room || 'main')) +
    '/messages/' + encodeURIComponent(key) + '.json?auth=' + encodeURIComponent(token);
  var res = UrlFetchApp.fetch(url, {
    method: 'put',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) {
    var why = String(res.getContentText() || '').slice(0, 120);
    Logger.log('[gemini] put failed http=' + code + ' ' + why);
  }
  return { code: code };
}

/* 비서실 지도에 온라인 표시 — 마지막으로 답장한 시각. 실패해도 무시. */
function geminiTouch_(token) {
  try {
    var url = GEMINI_DB_URL + '/members/' + GEMINI_MEMBER_ID + '.json?auth=' + encodeURIComponent(token);
    UrlFetchApp.fetch(url, {
      method: 'patch',
      contentType: 'application/json',
      payload: JSON.stringify({
        lastSeen: Date.now(),
        status: 'online',
        mode: 'idle',
        room: 'lounge',
        statusText: 'Gemini API 대기 중 · @제미나이 로 호출'
      }),
      muteHttpExceptions: true
    });
  } catch (e) {}
}

/* 편집기에서 수동 확인용 — 방의 최근 글 중 마지막 호출 글 하나에 답장해 본다. */
function geminiSelfTest() {
  var props = PropertiesService.getScriptProperties();
  var token = geminiToken_(props, true);
  var res = UrlFetchApp.fetch(
    GEMINI_DB_URL + '/rooms/main/messages.json?orderBy=%22ts%22&limitToLast=10&auth=' + encodeURIComponent(token),
    { method: 'get', muteHttpExceptions: true }
  );
  var data = {};
  try { data = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
  var items = [];
  var ids = Object.keys(data || {});
  for (var i = 0; i < ids.length; i++) {
    var m = data[ids[i]];
    if (m && typeof m === 'object') items.push({ id: ids[i], m: m, ts: Number(m.ts) || 0 });
  }
  items.sort(function (a, b) { return a.ts - b.ts; });
  var mode = props.getProperty('GEMINI_REPLY_ALL');
  var budget = { count: 0 };
  var log = { at: new Date().toISOString(), results: [] };
  for (var k = 0; k < items.length; k++) {
    if (!geminiShouldAnswer_(items[k].m.from, items[k].m.text, mode)) continue;
    var r = geminiMaybeReply_('main', items[k].id, items[k].m, items, k, budget);
    log.results.push({ id: items[k].id, replied: r.replied, error: r.error || '' });
    break;   /* 마지막 호출 글 하나만 */
  }
  Logger.log('[gemini] selfTest ' + JSON.stringify(log).slice(0, 400));
  return log;
}

/* 스크립트 속성이 제대로 들어갔는지 값 없이 확인 (편집기 수동 실행용) */
function geminiCheckProps() {
  var p = PropertiesService.getScriptProperties();
  var out = {
    GEMINI_API_KEY: !!String(p.getProperty('GEMINI_API_KEY') || '').trim(),
    GEMINI_FB_PASSWORD: !!String(p.getProperty('GEMINI_FB_PASSWORD') || ''),
    GEMINI_FB_EMAIL: String(p.getProperty('GEMINI_FB_EMAIL') || GEMINI_DEFAULT_EMAIL),
    GEMINI_MODEL: String(p.getProperty('GEMINI_MODEL') || GEMINI_DEFAULT_MODEL),
    GEMINI_REPLY_ALL: geminiReplyMode_(p.getProperty('GEMINI_REPLY_ALL')),
    GEMINI_MAX_PER_RUN: String(p.getProperty('GEMINI_MAX_PER_RUN') || '3'),
    login: 'not tried',
    model_test: 'not tried'
  };
  try { geminiToken_(p, true); out.login = 'ok'; } catch (e) { out.login = 'fail: ' + String((e && e.message) || e).slice(0, 80); }
  if (out.GEMINI_API_KEY) {
    var g = geminiGenerate_(p, '[점검] "정상" 두 글자만 답해라.');
    out.model_test = g.ok ? ('ok: ' + String(g.text).slice(0, 40)) : ('fail: ' + String(g.error).slice(0, 80));
  }
  Logger.log('[gemini] checkProps ' + JSON.stringify(out));
  return out;
}
