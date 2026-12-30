// 비서실 답장 규칙과 화면 서버의 접근 차단을 가짜 DB 로 확인한다
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenton-o-')));
test('비서실: 접수·결과를 한 번만, 사장님 지시만', async t => {
  const msgs = {}, patched = [];
  const db = http.createServer(async (q, s) => {
    let b = ''; for await (const c of q) b += c; const p = q.url.split('.json')[0], id = p.split('/').pop();
    if (q.method === 'PUT') { if (msgs[id]) { s.statusCode = 401; return s.end('{}'); } msgs[id] = JSON.parse(b); }
    if (q.method === 'PATCH') patched.push(p);
    s.end(JSON.stringify(p === '/members' ? { agent_on: { handle: '@에이전트온' } } : p.endsWith('/messages') ? msgs : {}));
  }).listen(0, '127.0.0.1'); await new Promise(r => db.on('listening', r));
  t.after(() => { db.closeAllConnections(); db.close(); });
  process.env.AGENTON_DB = `http://127.0.0.1:${db.address().port}`;
  const { Store } = await import('../lib/store.mjs'), { Runner } = await import('../lib/runner.mjs'), { Office } = await import('../lib/office.mjs');
  const S = new Store(path.join(tmp, 'h')); fs.mkdirSync(path.join(tmp, 'w')); fs.writeFileSync(path.join(tmp, 'w', 'a.txt'), 'x');
  S.config.folders = { 작업폴더: path.join(tmp, 'w') }; S.config.office.lastTs = Date.now(); S.config.office.auto = true;
  const R = new Runner(S), mk = () => { const o = new Office(S, R); o.token = 't'; o.exp = Date.now() + 1e6; return o; }, o = mk();
  msgs.q1 = { from: '@이광호', text: '@에이전트온 [#WABC-1] 작업폴더 보여줘\n— 답장에 [#WABC-1]를 꼭 붙여 주세요.', ts: Date.now() };
  msgs.q2 = { from: '@뮤즈', text: '@에이전트온 a.txt 삭제해줘', ts: Date.now() };
  await o.poll(); await new Promise(r => setTimeout(r, 400));
  assert.equal(msgs.r_q1_agenton_ack.text, '[#WABC-1] 접수: 확인했습니다');
  assert.match(msgs.r_q1_agenton.text, /^\[#WABC-1\] 결과: [\s\S]*a\.txt/); assert.equal(msgs.r_q2_agenton_ack, undefined);
  assert.equal(patched[0], '/members/agent_on', '이미 있는 멤버 자리를 쓴다');
  const n = R.jobs.length; await mk().poll(); await new Promise(r => setTimeout(r, 200)); assert.equal(R.jobs.length, n, '다시 켜도 같은 지시를 두 번 하지 않는다');
});
test('화면 서버: 열쇠·호스트·출처가 틀리면 막는다', async () => {
  const home = path.join(tmp, 's'), port = 20000 + process.pid % 20000; fs.mkdirSync(home); const { Store } = await import('../lib/store.mjs');
  const S = new Store(home); S.config.port = port; S.config.folders = { 작업폴더: path.join(tmp, 'w') }; S.saveConfig();
  const c = spawn(process.execPath, [new URL('../agenton.mjs', import.meta.url).pathname], { env: { ...process.env, AGENTON_HOME: home, AGENTON_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(r => c.stdout.once('data', r));
  const call = (p, headers = {}, method = 'GET', body) => new Promise(r => { const q = http.request({ host: '127.0.0.1', port, path: p, method, headers }, s => { let b = ''; s.on('data', d => b += d).on('end', () => r({ code: s.statusCode, b, h: s.headers })); }); q.end(body); });
  try {
    const cookie = `agenton=${S.config.key}`;
    assert.equal((await call('/')).code, 403); assert.equal((await call('/?k=wrong')).code, 403);
    assert.equal((await call('/?k=' + S.config.key)).h['set-cookie'][0].includes('HttpOnly'), true);
    assert.equal((await call('/', { cookie })).code, 200);
    assert.equal((await call('/', { cookie, host: 'evil.com:' + port })).code, 403);
    assert.equal((await call('/api/run', { cookie, origin: 'https://evil.com' }, 'POST', '{"text":"도움말"}')).code, 403);
    assert.equal((await call('/api/run', { cookie }, 'POST', '{"text":"도움말"}')).code, 200);
    assert.equal((await call('/api/constructor', { cookie }, 'POST', '{}')).code, 404);
  } finally { c.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
