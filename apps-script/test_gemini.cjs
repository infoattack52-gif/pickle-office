#!/usr/bin/env node
/* Gemini.gs 로컬 검증 — Apps Script 런타임을 흉내 내 시나리오별로 확인한다.
   실행: node test_gemini.cjs */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, 'Gemini.gs'), 'utf8');
const POLLER = fs.readFileSync(path.join(__dirname, 'Poller.gs'), 'utf8');

const NOW = 1800000000000;

function makeEnv(opt = {}) {
  const props = new Map(Object.entries(opt.props || {}));
  const cache = new Map();
  const logs = [];
  const calls = { signIn: 0, gen: [], put: [], patch: [], get: [] };
  let genSeq = 0;
  const genResp = opt.genResp || (() => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: '네, 오빠! 바로 정리해 드릴게요.' }], role: 'model' }, finishReason: 'STOP' }] } }));
  const putResp = opt.putResp || (() => 200);

  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [NOW])); }
    static now() { return NOW; }
  }

  const sandbox = {
    Date: FakeDate,
    JSON, Math, Number, String, Object, Array, encodeURIComponent, console,
    FIREBASE_API_KEY: opt.fallbackKey === undefined ? 'FBKEY' : opt.fallbackKey,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (cache.has(k) ? cache.get(k) : null),
        put: (k, v, ttl) => { cache.set(k, v); cache.set(k + ':ttl', ttl); },
      }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Logger: { log: (s) => logs.push(String(s)) },
    UrlFetchApp: {
      fetch: (url, params = {}) => {
        if (url.indexOf('accounts:signInWithPassword') >= 0) {
          calls.signIn++;
          if (opt.signInFail) return { getResponseCode: () => 400, getContentText: () => JSON.stringify({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }) };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ idToken: 'gtok' + calls.signIn }) };
        }
        if (url.indexOf('generativelanguage.googleapis.com') >= 0) {
          const model = decodeURIComponent((url.match(/models\/([^:]+):generateContent/) || [])[1] || '');
          calls.gen.push({ model, headers: params.headers || {}, body: JSON.parse(params.payload || '{}') });
          const r = genResp(model, calls.gen.length, params);
          return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body || {}) };
        }
        const put = url.match(/\/rooms\/([^/]+)\/messages\/([^/.]+)\.json/);
        if (put && String(params.method || 'get').toLowerCase() === 'put') {
          calls.put.push({ room: decodeURIComponent(put[1]), key: decodeURIComponent(put[2]), payload: JSON.parse(params.payload || '{}'), token: (url.match(/auth=([^&]+)/) || [])[1] });
          const c = putResp(calls.put.length, put[2]);
          return { getResponseCode: () => c, getContentText: () => JSON.stringify(c === 200 ? JSON.parse(params.payload || '{}') : { error: 'Permission denied' }) };
        }
        if (url.indexOf('/members/') >= 0) {
          calls.patch.push(url);
          return { getResponseCode: () => 200, getContentText: () => '{}' };
        }
        calls.get.push(url);
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(opt.messages || {}) };
      },
    },
    tgSend_: () => ({ ok: true }),
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  if (opt.withPoller) vm.runInContext(POLLER, sandbox);
  return { sandbox, props, cache, logs, calls };
}

let pass = 0;
function ok(cond, name) { assert.ok(cond, name); pass++; }
/* 폴러는 요약을 속성에 450자로 잘라 저장하므로, 테스트는 Logger 로그의 전문을 읽는다. */
function lastPollLog(logs) {
  for (let i = logs.length - 1; i >= 0; i--) {
    const m = String(logs[i]).match(/^\[poller\] (?:error: )?(\{.*\})$/);
    if (m) return JSON.parse(m[1]);
  }
  throw new Error('no [poller] log found');
}

const BASE_PROPS = {
  FB_API_KEY: 'k', GEMINI_API_KEY: 'gkey', GEMINI_FB_PASSWORD: 'pw',
  FB_EMAIL: 'evve@pickle-office.local', FB_PASSWORD: 'evvepw',
  GEMINI_FB_EMAIL: 'gemini@pickle-office.local',
  POLL_LAST_MAIN_TS: String(NOW - 1000), POLL_LAST_AX_TS: String(NOW - 1000),
};

/* 1) 멘션 판정 — 직접 호출 / @전체 모드 3종 */
{
  const env = makeEnv();
  const sa = env.sandbox.geminiShouldAnswer_;
  ok(sa('@이광호', '@제미나이 안녕', 'user_only') === true, '직접 호출: 사장님');
  ok(sa('@이브', '@제미나이 확인해줘', 'off') === true, '직접 호출: 모드 무관');
  ok(sa('@제미나이', '@제미나이 자기 글', 'all') === false, '자기 글 제외');
  ok(sa('@이브', '@전체 공지입니다', undefined) === false, 'user_only 기본: 다른 비서 @전체 무시');
  ok(sa('@이브', '@전체 공지입니다', 'user_only') === false, 'user_only: 다른 비서 @전체 무시');
  ok(sa('@이광호', '@전체 오늘 마감', 'user_only') === true, 'user_only: 사장님 @전체 답함');
  ok(sa('@대장님', '@전체 확인', 'user_only') === true, 'user_only: 대장님 @전체 답함');
  ok(sa('@뮤즈', '@전체 회의', 'all') === true, 'all: 누구든 @전체 답함');
  ok(sa('@이광호', '@전체 오늘 마감', '0') === false, '0: @전체 전부 끔');
  ok(sa('@이광호', '@제미나이 확인', '0') === true, '0 이어도 직접 호출은 답함');
  ok(sa('@이브', '제미나이', 'all') === false, '핸들 없는 맨이름은 멘션 아님');
  ok(sa('', '@제미나이', 'all') === false, '작성자 없음 제외');
  ok(env.sandbox.geminiReplyMode_('ALL') === 'all', 'mode normalize all');
  ok(env.sandbox.geminiReplyMode_(null) === 'user_only', 'mode default user_only');
  ok(env.sandbox.geminiReplyMode_('0') === 'off', 'mode 0 → off');
}

/* 2) 답장 키 규칙 */
{
  const env = makeEnv();
  ok(env.sandbox.geminiReplyKey_('m1797634077547-3scb') === 'r_m1797634077547-3scb_gemini', 'reply key');
  ok(env.sandbox.geminiReplyKey_('-P9ALC88MNh__MxffIWu') === 'r_-P9ALC88MNh__MxffIWu_gemini', 'push key kept');
  ok(env.sandbox.geminiReplyKey_('a/b c') === 'r_a_b_c_gemini', 'unsafe chars replaced');
}

/* 3) 정상 답장 — 사장님 @제미나이 글: Gemini 호출 → r_<id>_gemini PUT + presence */
{
  const env = makeEnv({ props: BASE_PROPS });
  const items = [
    { id: 'q0', m: { from: '@이브', name: '이브', text: '정리해 둘게요', ts: NOW - 500 }, ts: NOW - 500 },
    { id: 'q1', m: { from: '@이광호', name: '이광호', text: '@제미나이 오늘 일정 정리해줘', ts: NOW - 60 }, ts: NOW - 60 },
  ];
  const r = env.sandbox.geminiMaybeReply_('main', 'q1', items[1].m, items, 1, { count: 0 });
  ok(r.ok === true && r.replied === true && r.asked === true, 'replied: ' + JSON.stringify(r));
  ok(env.calls.gen.length === 1, 'one gemini call');
  ok(env.calls.gen[0].model === 'gemini-3.1-flash-lite', 'default model: ' + env.calls.gen[0].model);
  ok(env.calls.gen[0].headers['x-goog-api-key'] === 'gkey', 'api key in header');
  const body = env.calls.gen[0].body;
  ok(/제미나이/.test(body.systemInstruction.parts[0].text) && /오빠/.test(body.systemInstruction.parts[0].text), 'system prompt carries persona');
  const prompt = body.contents[0].parts[0].text;
  ok(prompt.indexOf('이브: 정리해 둘게요') >= 0, 'context includes previous line');
  ok(prompt.indexOf('이광호: @제미나이 오늘 일정 정리해줘') >= 0, 'context includes question');
  ok(body.generationConfig.thinkingConfig.thinkingBudget === 0, 'thinking disabled for speed');
  ok(env.calls.put.length === 1, 'one PUT');
  ok(env.calls.put[0].key === 'r_q1_gemini' && env.calls.put[0].room === 'main', 'PUT key/room');
  ok(env.calls.put[0].payload.from === '@제미나이' && env.calls.put[0].payload.name === '제미나이', 'PUT identity');
  ok(/💎 제미나이 — /.test(env.calls.put[0].payload.text) && /정리해 드릴게요/.test(env.calls.put[0].payload.text), 'PUT text');
  ok(typeof env.calls.put[0].payload.ts === 'number' && env.calls.put[0].payload.replyTo === 'q1', 'PUT meta');
  ok(env.calls.signIn === 1, 'gemini account sign-in');
  ok(env.cache.get('gemini_fb_id_token') === 'gtok1', 'gemini token cached');
  ok(env.calls.patch.length === 1 && env.calls.patch[0].indexOf('/members/gemini.json') > 0, 'presence touched');
}

/* 4) 건너뛰는 경우들 */
{
  const env = makeEnv({ props: BASE_PROPS });
  const items = [{ id: 'x', m: { from: '@이브', name: '이브', text: '@전체 공지', ts: NOW }, ts: NOW }];
  ok(env.sandbox.geminiMaybeReply_('main', 'x', items[0].m, items, 0, { count: 0 }).skipped === true, '다른 비서 @전체 skip');
  ok(env.sandbox.geminiMaybeReply_('main', 'q2', { from: '@이브', text: '@제미나이', ts: NOW }, [], 0, { count: 0 }).asked === true, '직접 호출은 진행');

  const env2 = makeEnv({ props: BASE_PROPS });
  ok(env2.sandbox.geminiMaybeReply_('main', 'r_old_gemini', { from: '@이브', text: '@제미나이', ts: NOW }, [], 0, { count: 0 }).skipped === true, 'r_ 키 skip');
  ok(env2.sandbox.geminiMaybeReply_('main', 'q3', { from: '@제미나이', text: '@제미나이', ts: NOW }, [], 0, { count: 0 }).skipped === true, '자기 글 skip');

  const env3 = makeEnv({ props: BASE_PROPS });
  const old = { from: '@이광호', text: '@제미나이 옛날 글', ts: NOW - 20 * 60 * 1000 };
  ok(env3.sandbox.geminiMaybeReply_('main', 'q4', old, [], 0, { count: 0 }).skipped === true, '20분 지난 글 skip');
  ok(env3.calls.gen.length === 0 && env3.calls.signIn === 0, 'old message: no api/sign-in');

  const env4 = makeEnv({ props: { ...BASE_PROPS, GEMINI_MAX_PER_RUN: '1' } });
  const b = { count: 1 };
  ok(env4.sandbox.geminiMaybeReply_('main', 'q5', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, b).skipped === true, 'run budget exhausted skip');
  ok(env4.calls.gen.length === 0, 'budget: no api call');
}

/* 5) 이미 답장이 있는 글(401) → 새 토큰으로 1회 재시도, 그래도 401 이면 error */
{
  const env = makeEnv({ props: BASE_PROPS, putResp: () => 401 });
  const r = env.sandbox.geminiMaybeReply_('main', 'q6', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(env.calls.put.length === 2, 'retry once after 401');
  ok(env.calls.signIn === 2, 're-sign-in on 401');
  ok(r.ok === false && r.error === 'put_401' && r.replied === false, 'records put_401: ' + JSON.stringify(r));
}

/* 6) 모델 404/400 → 폴백 모델, thinking 거부(400) → thinking 없이 재시도 */
{
  const env = makeEnv({
    props: BASE_PROPS,
    genResp: (model, n) => {
      if (model === 'gemini-3.1-flash-lite') return { code: 404, body: { error: { message: 'models/gemini-3.1-flash-lite is not found' } } };
      return { code: 200, body: { candidates: [{ content: { parts: [{ text: '폴백 답장' }] }, finishReason: 'STOP' }] } };
    },
  });
  const r = env.sandbox.geminiMaybeReply_('main', 'q7', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r.replied === true, 'fallback model replied');
  ok(env.calls.gen.length === 2 && env.calls.gen[1].model === 'gemini-flash-lite-latest', 'fallback order');

  const env2 = makeEnv({
    props: { ...BASE_PROPS, GEMINI_MODEL: 'gemini-3.5-flash-lite' },
    genResp: (model, n) => {
      if (model === 'gemini-3.5-flash-lite' && n === 1) return { code: 400, body: { error: { message: 'Request contains an invalid argument.' } } };
      if (model === 'gemini-3.5-flash-lite') return { code: 200, body: { candidates: [{ content: { parts: [{ text: '재시도 성공' }] } }] } };
      return { code: 500, body: {} };
    },
  });
  const r2 = env2.sandbox.geminiMaybeReply_('main', 'q8', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r2.replied === true, '400 retried without thinking');
  ok(env2.calls.gen[0].body.generationConfig.thinkingConfig !== undefined, 'first try had thinking');
  ok(env2.calls.gen[1].body.generationConfig.thinkingConfig === undefined, 'retry without thinking');
}

/* 7) API 실패·빈 답장·차단 → error, 저장 안 함, throw 없음 */
{
  const env = makeEnv({
    props: BASE_PROPS,
    genResp: () => ({ code: 500, body: { error: { message: 'internal' } } }),
  });
  const r = env.sandbox.geminiMaybeReply_('main', 'q9', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r.ok === false && r.replied === false && env.calls.put.length === 0, 'api failure: no put');

  const env2 = makeEnv({ props: BASE_PROPS, genResp: () => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: '   ' }] }, finishReason: 'STOP' }] } }) });
  const r2 = env2.sandbox.geminiMaybeReply_('main', 'q10', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r2.ok === false && env2.calls.put.length === 0, 'empty answer not saved');

  const env3 = makeEnv({ props: BASE_PROPS, genResp: () => ({ code: 200, body: { promptFeedback: { blockReason: 'SAFETY' } } }) });
  const r3 = env3.sandbox.geminiMaybeReply_('main', 'q11', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r3.ok === false && /SAFETY/.test(r3.error), 'blocked reported: ' + r3.error);

  const env4 = makeEnv({ props: { ...BASE_PROPS, GEMINI_API_KEY: '' } });
  const r4 = env4.sandbox.geminiMaybeReply_('main', 'q12', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  ok(r4.ok === false && /missing GEMINI_API_KEY/.test(r4.error), 'missing key reported, not thrown');
}

/* 8) 답장 자르기 — 1500자 초과 */
{
  const long = '가'.repeat(2000);
  const env = makeEnv({ props: BASE_PROPS, genResp: () => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: long }] } }] } }) });
  env.sandbox.geminiMaybeReply_('main', 'q13', { from: '@이광호', text: '@제미나이', ts: NOW }, [], 0, { count: 0 });
  const txt = env.calls.put[0].payload.text;
  ok(txt.length <= 1500 + 20 && /…$/.test(txt), 'answer trimmed: ' + txt.length);
}

/* 9) 폴러 연동 — 새 글 2건 중 1건만 멘션: 답장 1건, 텔레그램 2건, 커서 전진 */
{
  const mainMsgs = {
    a1: { from: '@이광호', name: '이광호', text: '@제미나이 오늘 뭐 했어?', ts: NOW + 100 },
    a2: { from: '@뮤즈', name: '뮤즈', text: '일반 글입니다', ts: NOW + 200 },
  };
  const env = makeEnv({ props: BASE_PROPS, withPoller: true, messages: mainMsgs });
  // 폴러가 방별 GET 을 하므로 방 구분 응답으로 교체
  const origFetch = env.sandbox.UrlFetchApp.fetch;
  env.sandbox.UrlFetchApp.fetch = (url, params) => {
    const m = url.match(/\/rooms\/([^/]+)\/messages\.json/);
    if (m && (!params || String(params.method || 'get').toLowerCase() === 'get')) {
      const data = m[1] === 'main' ? mainMsgs : {};
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(data) };
    }
    return origFetch(url, params);
  };
  env.sandbox.pollOfficeMessages();
  const s = lastPollLog(env.logs);
  ok(s.rooms.main.gemini.replied === 1, 'poller summary gemini.replied=1: ' + JSON.stringify(s.rooms.main.gemini));
  ok(env.calls.put.length === 1 && env.calls.put[0].key === 'r_a1_gemini', 'poller replied to owner mention');
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 200), 'cursor advanced');
  ok(s.rooms.main.sent === 1, 'telegram sent only non-owner message');
}

/* 10) 폴러 연동 — Gemini 실패가 폴러를 멈추지 않는다 */
{
  const mainMsgs = {
    b1: { from: '@이광호', name: '이광호', text: '@제미나이 안녕', ts: NOW + 100 },
    b2: { from: '@뮤즈', name: '뮤즈', text: '다음 글', ts: NOW + 200 },
  };
  const env = makeEnv({ props: BASE_PROPS, withPoller: true, genResp: () => ({ code: 503, body: { error: { message: 'high demand' } } }) });
  const origFetch = env.sandbox.UrlFetchApp.fetch;
  env.sandbox.UrlFetchApp.fetch = (url, params) => {
    const m = url.match(/\/rooms\/([^/]+)\/messages\.json/);
    if (m && (!params || String(params.method || 'get').toLowerCase() === 'get')) {
      const data = m[1] === 'main' ? mainMsgs : {};
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(data) };
    }
    return origFetch(url, params);
  };
  env.sandbox.pollOfficeMessages();
  const s = lastPollLog(env.logs);
  ok(s.ok !== false && s.rooms.main.error === undefined, 'poll run not failed by gemini error');
  ok(/high demand/.test(String(s.rooms.main.gemini.error)), 'gemini error recorded: ' + s.rooms.main.gemini.error);
  ok(s.rooms.main.sent === 1, 'telegram still delivered');
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 200), 'cursor still advanced');
}

/* 11) 스크립트 속성 점검 함수 — 값 노출 없이 상태만 */
{
  const env = makeEnv({ props: BASE_PROPS });
  const out = env.sandbox.geminiCheckProps();
  ok(out.GEMINI_API_KEY === true && out.GEMINI_FB_PASSWORD === true, 'checkProps booleans');
  ok(out.GEMINI_REPLY_ALL === 'user_only' && out.login === 'ok', 'checkProps login ok / default mode');
  ok(JSON.stringify(out).indexOf('gkey') < 0 && JSON.stringify(out).indexOf('"pw"') < 0, 'checkProps leaks no secret');
}

console.log('PASS ' + pass + ' assertions');
