#!/usr/bin/env node
// 에이전트온 — 내 컴퓨터에서만 열리는(127.0.0.1) 비서 프로그램
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store } from './lib/store.mjs';
import { Runner } from './lib/runner.mjs';
import { Office } from './lib/office.mjs';
import { openWithOS } from './lib/files.mjs';

const store = new Store(), runner = new Runner(store), office = new Office(store, runner);
const port = store.config.port, link = `http://127.0.0.1:${port}/?k=${store.config.key}`;
const UI = fileURLToPath(new URL('./ui/index.html', import.meta.url));
const clients = new Set();
fs.mkdirSync(store.config.folders.작업폴더, { recursive: true });

const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(b); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const state = () => {
  const c = store.config;
  return { recipes: store.recipes, schedules: store.schedules, folders: c.folders, browser: c.browser, usage: { ...store.usage, today: store.tokensToday(), limit: c.ai.dailyTokens },
    ai: { provider: c.ai.provider, model: c.ai.model, hasKey: !!c.ai.key, dailyTokens: c.ai.dailyTokens }, office: { on: c.office.on, email: c.office.email, auto: c.office.auto, state: office.state } };
};
const cast = (type, data) => { for (const r of clients) r.write(`data: ${JSON.stringify({ type, data })}\n\n`); };
runner.on('job', j => cast('job', j)); runner.on('state', () => cast('state', state()));

const api = {
  run: b => { if (!String(b.text || '').trim()) throw new Error('지시를 적어 주세요.'); runner.submit(b.text); },
  answer: b => { if (!runner.answer(b.job, b.ask, b.yes === true)) throw new Error('이미 끝난 질문이에요.'); },
  stop: () => { runner.stop(); },
  browser: () => runner.browser.ready(),
  recipe: b => { if (!Object.hasOwn(store.recipes, b.name)) throw new Error('레시피가 없어요.'); if (b.del) { delete store.recipes[b.name]; store.schedules = store.schedules.filter(s => s.recipe !== b.name); store.saveSchedules(); } else store.recipes[b.name].trusted = b.trusted === true; store.saveRecipes(); },
  unschedule: b => { store.schedules = store.schedules.filter(s => s.id !== b.id); store.saveSchedules(); },
  settings: b => {
    const c = store.config;
    if (b.folders) { const f = Object.fromEntries(Object.entries(b.folders).map(([k, v]) => [k.trim(), String(v).trim()]).filter(([k, v]) => k && v)); for (const [k, v] of Object.entries(f)) if (!fs.existsSync(v)) throw new Error(`폴더가 없어요: ${k} = ${v}`); if (!f.작업폴더) throw new Error('작업폴더는 꼭 필요해요.'); c.folders = f; }
    if (['own', 'mine'].includes(b.browserMode) && b.browserMode !== c.browser.mode) { c.browser.mode = b.browserMode; runner.browser.ws?.close(); }
    if (['none', 'ollama', 'gemini'].includes(b.provider)) c.ai.provider = b.provider;
    if (typeof b.model === 'string') c.ai.model = b.model.trim();
    if (b.key) c.ai.key = String(b.key).trim();
    if (+b.dailyTokens >= 0 && b.dailyTokens !== '') c.ai.dailyTokens = +b.dailyTokens;
    if (typeof b.officeAuto === 'boolean') c.office.auto = b.officeAuto;
    store.saveConfig();
  },
  officeLogin: b => office.login(String(b.email).trim(), String(b.password)),
  officeLogout: () => office.logout(),
};

const server = http.createServer(async (req, res) => {
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'" }); res.end(body); };
  try {
    // 다른 웹사이트나 다른 기기가 이 서버를 부르지 못하게 주소·출처·쿠키를 모두 확인한다
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host) || (req.headers.origin && !hosts.some(h => req.headers.origin === `http://${h}`))) return send(403, '{"error":"forbidden"}');
    const u = new URL(req.url, `http://${req.headers.host}`);
    if (u.pathname === '/' && u.searchParams.has('k')) {
      if (!same(u.searchParams.get('k'), store.config.key)) return send(403, '열쇠가 맞지 않아요.', 'text/plain');
      res.writeHead(302, { 'Set-Cookie': `agenton=${store.config.key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`, Location: '/', 'Referrer-Policy': 'no-referrer' }); return res.end();
    }
    if (!same(/(?:^|;\s*)agenton=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] || '', store.config.key)) return send(403, '에이전트온을 start 파일로 열어 주세요.', 'text/plain');
    if (req.method === 'GET' && u.pathname === '/') return send(200, fs.readFileSync(UI), 'text/html');
    if (req.method === 'GET' && u.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ type: 'init', data: { jobs: runner.jobs.slice(-50).map(j => runner.view(j)), state: state() } })}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    const name = u.pathname.replace('/api/', '');
    if (req.method === 'POST' && u.pathname.startsWith('/api/') && Object.hasOwn(api, name)) {
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e6) return send(413, '{"error":"too big"}'); }
      await api[name](JSON.parse(raw || '{}')); if (name !== 'run' && name !== 'answer') cast('state', state());
      return send(200, '{"ok":true}');
    }
    send(404, '{"error":"not found"}');
  } catch (e) { if (!res.headersSent) send(400, JSON.stringify({ error: e.message })); }
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log('이미 켜져 있어요. 화면을 엽니다.'); if (!process.env.AGENTON_NO_OPEN) openWithOS(link); setTimeout(() => process.exit(0), 1000); }
  else { console.error(e.message); process.exit(1); }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`🤖 에이전트온이 켜졌어요. 이 창을 닫으면 꺼져요.\n   화면: ${link}`);
  if (!process.env.AGENTON_NO_OPEN) openWithOS(link);
  if (store.config.office.on) office.start();
  setInterval(() => runner.tick(), 20000); setInterval(() => { for (const r of clients) r.write(': \n\n'); }, 25000);
});
process.on('unhandledRejection', e => console.error('[오류]', e?.message || e));
