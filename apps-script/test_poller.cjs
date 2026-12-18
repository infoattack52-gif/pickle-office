#!/usr/bin/env node
/* Poller.gs 로컬 검증 — Apps Script 런타임을 흉내 내 시나리오별로 확인한다.
   실행: node test_poller.mjs */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const SRC = fs.readFileSync(path.join(__dirname, 'Poller.gs'), 'utf8');

function makeEnv(opt = {}) {
  const props = new Map(Object.entries(opt.props || {}));
  const tokenCache = new Map();
  const logs = [];
  const calls = { signIn: 0, get: [], tg: [] };
  let now = opt.now || 1800000000000;
  const roomBodies = opt.rooms || {};        // { main: {...} | fn(token)=>{code,body} , ax: ... }
  const state = { tokenSeq: 0 };

  class FakeDate extends Date {
    constructor(...a) { super(...(a.length ? a : [now])); }
    static now() { return now; }
  }

  const sandbox = {
    Date: FakeDate,
    JSON, Math, Number, String, Object, Array, encodeURIComponent, console,
    FIREBASE_API_KEY: opt.fallbackKey || 'FALLBACK_KEY',
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (tokenCache.has(k) ? tokenCache.get(k) : null),
        put: (k, v, ttl) => { tokenCache.set(k, v); tokenCache.set(k + ':ttl', ttl); },
      }),
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => !opt.lockedOut, releaseLock: () => {} }),
    },
    Logger: { log: (s) => logs.push(String(s)) },
    UrlFetchApp: {
      fetch: (url, params) => {
        if (url.indexOf('accounts:signInWithPassword') >= 0) {
          calls.signIn++;
          if (opt.signInFail) return { getResponseCode: () => 400, getContentText: () => JSON.stringify({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }) };
          return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ idToken: 'tok' + (++state.tokenSeq) }) };
        }
        const m = url.match(/\/rooms\/([^/]+)\/messages\.json/);
        const room = m ? m[1] : '?';
        calls.get.push({ room, url, token: decodeURIComponent((url.match(/auth=([^&]+)/) || [])[1] || '') });
        const spec = roomBodies[room];
        let r;
        if (typeof spec === 'function') r = spec(calls.get[calls.get.length - 1].token, calls.get.length);
        else if (spec && spec.fail) r = { code: spec.fail, body: {} };
        else r = { code: 200, body: spec === undefined ? null : spec };
        return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body === undefined ? null : r.body) };
      },
    },
    tgSend_: (req) => {
      calls.tg.push(req);
      if (opt.tg) return opt.tg(req);
      return { ok: true, message_id: calls.tg.length };
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  return { sandbox, props, logs, calls, tokenCache, setNow: (v) => { now = v; } };
}

const NOW = 1800000000000;
let pass = 0;
function ok(cond, name) { assert.ok(cond, name); pass++; }

/* 1) 최초 실행: 커서 초기화만 하고 발송 없음 */
{
  const env = makeEnv({ now: NOW, rooms: { main: { old: { from: '@이브', name: '이브', text: '옛 글', ts: NOW - 5000 } }, ax: null } });
  env.sandbox.pollOfficeMessages();
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW), 'init main cursor=now');
  ok(env.props.get('POLL_LAST_AX_TS') === String(NOW), 'init ax cursor=now');
  ok(env.calls.tg.length === 0, 'init sends nothing');
  ok(env.calls.signIn === 0, 'init no sign-in');
  ok(env.calls.get.length === 0, 'init no fetch');
  const s = JSON.parse(env.props.get('POLL_LAST_SUMMARY'));
  ok(Array.isArray(s.init) && s.init.length === 2, 'init log lists cursors');
}

/* 2) 정상 폴링: 새 비서 글만 발송, 사장님 글·과거 글 제외, ts 오름차순, 커서 전진 */
{
  const props = {
    FB_API_KEY: 'k', FB_EMAIL: 'evve@pickle-office.local', FB_PASSWORD: 'pw',
    POLL_LAST_MAIN_TS: String(NOW - 1000), POLL_LAST_AX_TS: String(NOW - 1000),
  };
  const mainMsgs = {
    old1: { from: '@뮤즈', name: '뮤즈', text: '옛 글', ts: NOW - 5000 },
    a2: { from: '@하선비서', name: '하선 비서', text: '두번째', ts: NOW + 200 },
    u1: { from: '@이광호', name: '이광호', text: '사장님 글', ts: NOW + 300 },
    a1: { from: '@뮤즈', name: '뮤즈', text: '첫번째', ts: NOW + 100 },
    u2: { from: '@이광호', name: '이광호', text: '사장님 글2', ts: NOW + 400 },
  };
  const axMsgs = {
    x1: { from: '@AX전문가', name: 'AX전문가', text: 'AX 답장', ts: NOW + 150 },
  };
  const env = makeEnv({ now: NOW + 1000, props, rooms: { main: mainMsgs, ax: axMsgs } });
  env.sandbox.pollOfficeMessages();
  const sent = env.calls.tg.map(c => c.id + ':' + c.room);
  ok(JSON.stringify(sent) === JSON.stringify(['a1:main', 'a2:main', 'x1:ax']), 'only new non-owner messages, asc: ' + sent);
  ok(env.calls.tg[0].text === '첫번째' && env.calls.tg[0].name === '뮤즈' && env.calls.tg[0].from === '@뮤즈', 'payload carried');
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 400), 'main cursor advances past owner msgs');
  ok(env.props.get('POLL_LAST_AX_TS') === String(NOW + 150), 'ax cursor advances');
  ok(env.calls.signIn === 1, 'one sign-in');
  ok(env.tokenCache.get('fb_id_token') === 'tok1' && env.tokenCache.get('fb_id_token:ttl') === 3000, 'token cached 3000s');
  ok(env.calls.get.length === 2 && env.calls.get[0].token === 'tok1', 'auth token passed');
  ok(env.calls.get[0].url.indexOf('limitToLast=20') > 0, 'main limit 20');
  ok(env.calls.get[1].url.indexOf('limitToLast=15') > 0, 'ax limit 15');
  const s = JSON.parse(env.props.get('POLL_LAST_SUMMARY'));
  ok(s.sent === 3 && s.skipped === 0, 'summary sent=3');
  ok(env.props.get('POLL_LAST_RUN') === String(NOW + 1000), 'last run saved');

  /* 2b) 같은 상태로 다시 실행 → 새 글 없음, 로그인 캐시 재사용, 발송 0 */
  env.calls.tg.length = 0;
  env.sandbox.pollOfficeMessages();
  ok(env.calls.tg.length === 0, 'second run sends nothing');
  ok(env.calls.signIn === 1, 'cached token reused (no new sign-in)');
}

/* 3) 중복(skipped duplicate) 카운트 + tgSend_ 실패 시 그 지점에서 멈추고 커서 유지 */
{
  const props = {
    FB_API_KEY: 'k', FB_EMAIL: 'e', FB_PASSWORD: 'p',
    POLL_LAST_MAIN_TS: String(NOW), POLL_LAST_AX_TS: String(NOW),
  };
  const mainMsgs = {
    m1: { from: '@이브', name: '이브', text: '이미 웹훅 감', ts: NOW + 10 },
    m2: { from: '@뮤즈', name: '뮤즈', text: '알림 실패할 글', ts: NOW + 20 },
    m3: { from: '@뮤즈', name: '뮤즈', text: '그 다음 글', ts: NOW + 30 },
  };
  const env = makeEnv({
    now: NOW + 100, props, rooms: { main: mainMsgs, ax: {} },
    tg: (req) => {
      if (req.id === 'm1') return { ok: true, skipped: 'duplicate' };
      if (req.id === 'm2') return { ok: false, error: 'telegram_error', http: 500 };
      return { ok: true };
    }
  });
  env.sandbox.pollOfficeMessages();
  ok(env.calls.tg.map(c => c.id).join(',') === 'm1,m2', 'stops at failed message');
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 10), 'cursor stops at last success');
  const s = JSON.parse(env.props.get('POLL_LAST_SUMMARY'));
  ok(s.skipped === 1 && s.rooms.main.error === 'telegram_error', 'summary notes failure');

  /* 다음 실행: 실패한 m2 부터 재시도 */
  const env2 = makeEnv({
    now: NOW + 200,
    props: { ...props, POLL_LAST_MAIN_TS: String(NOW + 10) },
    rooms: { main: mainMsgs, ax: {} },
  });
  env2.sandbox.pollOfficeMessages();
  ok(env2.calls.tg.map(c => c.id).join(',') === 'm2,m3', 'retries from failed message');
  ok(env2.props.get('POLL_LAST_MAIN_TS') === String(NOW + 30), 'cursor catches up');
}

/* 4) 빈 글(text 없음)은 보내지 않고 커서만 전진 */
{
  const props = { FB_API_KEY: 'k', FB_EMAIL: 'e', FB_PASSWORD: 'p', POLL_LAST_MAIN_TS: String(NOW), POLL_LAST_AX_TS: String(NOW) };
  const mainMsgs = { e1: { from: '@뮤즈', name: '뮤즈', text: '   ', ts: NOW + 5, attachments: [{}] } };
  const env = makeEnv({ now: NOW + 50, props, rooms: { main: mainMsgs, ax: {} }, tg: () => ({ ok: false, error: 'empty_text' }) });
  env.sandbox.pollOfficeMessages();
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 5), 'empty_text cursor advances');
  ok(JSON.parse(env.props.get('POLL_LAST_SUMMARY')).rooms.main.error === undefined, 'empty_text not an error');
}

/* 5) 401 → 토큰 재발급 후 1회 재시도 */
{
  const props = { FB_API_KEY: 'k', FB_EMAIL: 'e', FB_PASSWORD: 'p', POLL_LAST_MAIN_TS: String(NOW), POLL_LAST_AX_TS: String(NOW) };
  let first = true;
  const env = makeEnv({ now: NOW + 10, props, rooms: { main: () => { if (first) { first = false; return { code: 401, body: null }; } return { code: 200, body: { z: { from: '@뮤즈', name: '뮤즈', text: '재시도 성공', ts: NOW + 9 } } }; }, ax: {} } });
  env.sandbox.pollOfficeMessages();
  ok(env.calls.signIn === 2, 're-signin after 401');
  ok(env.calls.tg.length === 1 && env.calls.tg[0].id === 'z', 'retry succeeded');
  ok(env.props.get('POLL_LAST_MAIN_TS') === String(NOW + 9), 'cursor advanced on retry');
}

/* 6) 설정 누락 → throw 하지 않고 오류 로그 */
{
  const props = { POLL_LAST_MAIN_TS: String(NOW), POLL_LAST_AX_TS: String(NOW) };
  const env = makeEnv({ now: NOW + 10, props, rooms: { main: {}, ax: {} }, fallbackKey: '' });
  env.sandbox.pollOfficeMessages();
  const s = JSON.parse(env.props.get('POLL_LAST_SUMMARY'));
  ok(s.ok === false && /missing script properties/.test(s.error), 'missing props reported, not thrown: ' + s.error);
}

/* 7) 잠금 실패 시 조용히 종료 */
{
  const env = makeEnv({ now: NOW, lockedOut: true });
  env.sandbox.pollOfficeMessages();
  ok(env.calls.signIn === 0 && env.calls.get.length === 0, 'locked out: no work');
}

console.log('PASS ' + pass + ' assertions');
