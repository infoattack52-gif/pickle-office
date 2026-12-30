// 실제 크롬 + 임시 폴더 + 가짜 AI 로 끝까지 돌려 본다. 크롬 경로: AGENTON_CHROME
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Store } from '../lib/store.mjs';
import { Runner } from '../lib/runner.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenton-'))), dl = path.join(tmp, 'dl'), work = path.join(tmp, 'work'), docs = path.join(tmp, 'docs');
let R, S, web, base, hits = [], aiPlan = [], asks = [];
const page = `<!doctype html><meta charset=utf-8><title>가게</title><form onsubmit="event.preventDefault();out.textContent='검색됨:'+q.value+':'+document.cookie">
<input id=q name=q placeholder="상품 검색"><button>찾기</button></form><p id=out>대기</p><input type=password aria-label="비밀번호"><input type=file id=up onchange="out.textContent='파일:'+this.files[0].name">
<textarea aria-label="댓글" onkeydown="if(event.key=='Enter')fetch('/hit?comment')"></textarea><select aria-label="정렬"><option>인기순<option>가격순</select>
<button onclick="fetch('/hit?pay')">결제하기</button><button onclick="out.textContent=confirm('정말?')?'확인함':'거절함'">지움</button><a href="/two" target=_blank>새 창</a>
<iframe srcdoc="<button onclick=&quot;parent.out.textContent='안쪽 눌림'&quot;>안쪽</button>" style="margin:80px"></iframe><div id=h></div><script>h.attachShadow({mode:'open'}).innerHTML='<button>그림자</button>';h.shadowRoot.querySelector('button').onclick=()=>out.textContent='그림자 눌림'</script>
<table><tr><th>품목<th>가격<tr><td>커피<td>1,000<tr><td>=HYPERLINK("x")<td>-5</table>`;
const run = (t, o) => R.submit(t, o);
const auto = yes => { R.removeAllListeners('ask'); R.on('ask', j => { asks.push(j.ask.q); setImmediate(() => R.answer(j.id, j.ask.id, yes)); }); };
before(async () => {
  for (const d of [dl, work, docs]) fs.mkdirSync(d);
  web = http.createServer((q, s) => {
    if (q.url.startsWith('/hit')) hits.push(q.url);
    s.setHeader('content-type', 'text/html; charset=utf-8'); if (q.url === '/') s.setHeader('set-cookie', 'login=ok; max-age=99999');
    s.end(q.url === '/two' ? '<title>둘째</title>두번째 창 ' + (q.headers.cookie || '') : page);
  }).listen(0, '127.0.0.1'); await new Promise(r => web.on('listening', r)); base = `http://127.0.0.1:${web.address().port}`;
  S = new Store(path.join(tmp, 'home')); S.config.folders = { 다운로드: dl, 문서: docs, 작업폴더: work };
  R = new Runner(S); auto(true);
  R.ai.ask = async p => { aiPlan.prompts = [...(aiPlan.prompts || []), p]; const n = aiPlan.shift(); assert.ok(n, 'AI 를 예상보다 많이 불렀다'); S.addTokens(100); return { steps: [], done: false, say: '', used: 100, ...n }; };
});
after(async () => { await R.browser.cmd('Browser.close', {}, null).catch(() => {}); web.close(); await new Promise(r => setTimeout(r, 500)); fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); });
const done = j => { assert.equal(j.status, 'done', j.out); return j; };

test('브라우저: 열기·입력·엔터·표 저장', async () => {
  const j = done(await run(`${base}/ 열고 검색창에 "커피 원두" 입력하고 엔터\n페이지 읽어줘`));
  assert.match(j.out, /검색됨:커피 원두:login=ok/); assert.equal(j.tokens, 0);
  done(await run('표를 가격.csv로 저장해줘')); const csv = fs.readFileSync(path.join(work, '가격.csv'), 'utf8');
  assert.match(csv, /커피,"1,000"/); assert.match(csv, /'=HYPERLINK/); assert.match(csv, /,-5/);
});
test('브라우저: iframe·섀도 DOM·선택·파일 첨부·확인창·새 창', async () => {
  done(await run('안쪽 클릭')); assert.match((await run('페이지 읽어줘')).out, /안쪽 눌림/);
  done(await run('그림자 클릭')); assert.match((await run('페이지 읽어줘')).out, /그림자 눌림/);
  done(await run('정렬에서 가격순 선택')); assert.equal(await R.browser.run(() => document.querySelector('select').value), '가격순');
  fs.writeFileSync(path.join(work, 'up.txt'), 'x'); done(await run('up.txt 첨부해줘')); assert.match((await run('페이지 읽어줘')).out, /파일:up\.txt/);
  auto(false); const n = await run('지움 클릭'); auto(true); assert.match((await run('페이지 읽어줘')).out, /거절함/, n.out);
  done(await run('새 창 클릭')); assert.match((await run('페이지 읽어줘')).out, /두번째 창 .*login=ok/);
  done(await run('화면 캡처'));
});
test('브라우저: 비밀번호·자기 화면·file:// 은 거절', async () => {
  await run(`${base}/ 열어`);
  assert.match((await run('비밀번호 칸에 abc 입력해줘')).out, /직접 로그인/);
  await assert.rejects(R.browser.goto(`http://localhost:${S.config.port}/`), /조종하지/);
  await assert.rejects(R.browser.goto('file:///etc/passwd'), /http/);
});
test('로그인은 크롬을 껐다 켜도 유지된다', async () => {
  await new Promise(r => setTimeout(r, 1000));
  await R.browser.cmd('Browser.close', {}, null).catch(() => {}); await new Promise(r => setTimeout(r, 2500));
  assert.match(done(await run(`${base}/two 열고 페이지 읽어줘`)).out, /login=ok/);
});
test('파일: 정리·되돌리기·이동·삭제·덮어쓰기 보관', async () => {
  for (const f of ['a.jpg', 'b.pdf', 'c.xlsx', 'd.crdownload']) fs.writeFileSync(path.join(dl, f), f);
  done(await run('다운로드 폴더 정리해줘')); assert.deepEqual(fs.readdirSync(dl).sort(), ['d.crdownload', '문서', '엑셀', '이미지'].sort());
  done(await run('되돌려')); assert.ok(fs.existsSync(path.join(dl, 'a.jpg')));
  done(await run('a.jpg를 문서로 이동해줘')); assert.ok(fs.existsSync(path.join(docs, 'a.jpg')));
  done(await run('a.jpg 삭제해줘')); assert.ok(!fs.existsSync(path.join(docs, 'a.jpg'))); done(await run('되돌려')); assert.ok(fs.existsSync(path.join(docs, 'a.jpg')));
  done(await run('메모.txt에 "하나" 저장해줘')); done(await run('메모.txt에 "둘" 저장해줘')); assert.equal(fs.readFileSync(path.join(work, '메모.txt'), 'utf8'), '둘');
  done(await run('되돌려')); assert.equal(fs.readFileSync(path.join(work, '메모.txt'), 'utf8'), '하나');
});
test('파일: 허용 폴더 밖·링크 우회·숨김 폴더는 막는다', async () => {
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 's'); fs.symlinkSync(tmp, path.join(work, 'link'));
  for (const p of [path.join(tmp, 'secret.txt'), '../secret.txt', 'link/secret.txt', '.ssh/id.txt']) assert.throws(() => R.files.readFile(p), /밖이에요|숨김/, p);
  assert.throws(() => R.files.trash('다운로드'), /기본 폴더/);
});
test('파일: 엑셀·옛 한글 인코딩 읽기', () => {
  const zip = files => { const L = [], C = []; let o = 0; for (const [n, t] of Object.entries(files)) { const d = zlib.deflateRawSync(t), h = Buffer.alloc(30), c = Buffer.alloc(46); h.writeUInt32LE(0x04034b50); h.writeUInt16LE(n.length, 26); c.writeUInt32LE(0x02014b50); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(o, 42); L.push(h, Buffer.from(n), d); C.push(c, Buffer.from(n)); o += 30 + n.length + d.length; } const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(o, 16); return Buffer.concat([...L, ...C, e]); };
  fs.writeFileSync(path.join(work, 't.xlsx'), zip({ 'xl/sharedStrings.xml': '<sst><si><t>매장</t></si><si><r><t>서</t></r><r><t>울&amp;</t></r></si></sst>', 'xl/worksheets/sheet1.xml': '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>12</v></c></row><row r="2"><c r="A2" s="1"/><c r="B2" t="s"><v>1</v></c></row></sheetData>' }));
  assert.equal(R.files.readFile('t.xlsx'), '매장\t\t12\n\t서울&');
  fs.writeFileSync(path.join(work, 'k.csv'), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb])); assert.equal(R.files.readFile('k.csv'), '한글');
});
test('레시피: 저장·값 넣기·예약', async () => {
  done(await run('기록.txt에 "{날짜} 발주" 저장해줘')); done(await run('저장: 발주'));
  assert.match((await run('발주')).out, /날짜=/); done(await run('발주 날짜=12/30')); assert.equal(fs.readFileSync(path.join(work, '기록.txt'), 'utf8'), '12/30 발주');
  assert.match((await run('평일 오후 3시 반 발주 실행해줘')).out, /15:30/); assert.deepEqual(S.schedules[0].days, [1, 2, 3, 4, 5]);
  const n = R.jobs.length; const d = new Date(2026, 11, 30, 15, 30); R.tick(d); R.tick(d); assert.equal(R.jobs.length, n + 1); await R.queue;
  assert.match((await run('예약 취소 발주')).out, /취소했어요/);
});
test('AI: 한 번 배우면 다음엔 토큰 0, 화면이 달라지면 다시 묻는다', async () => {
  S.config.ai.provider = 'ollama';
  aiPlan = [{ steps: [{ a: 'goto', t: base }, { a: 'type', t: '상품 검색', v: '원두', enter: true }], done: true, say: '찾아 뒀어요' }];
  const q = '가게에 들러서 어떻게든 원두 좀 살펴봐'; assert.equal(done(await run(q)).tokens, 100);
  const j = done(await run(q + '줘')); assert.equal(j.tokens, 0, '두 번째는 0토큰'); assert.match(j.out, /찾아 뒀어요/);
});
test('AI: 결제 버튼·댓글 엔터·파일 읽은 뒤 웹 전송은 승인받는다', async () => {
  hits = []; asks = []; auto(false);
  aiPlan = [{ steps: [{ a: 'click', t: '결제하기' }] }]; assert.equal((await run('어떻게든 사 줘')).status, 'stopped');
  aiPlan = [{ steps: [{ a: 'type', t: '댓글', v: 'x', enter: true }] }]; assert.equal((await run('어떻게든 댓글 남겨')).status, 'stopped');
  aiPlan = [{ steps: [{ a: 'readFile', p: '메모.txt' }, { a: 'goto', t: base + '/hit?leak=1' }] }]; assert.equal((await run('메모를 어떻게 좀 해봐')).status, 'stopped');
  assert.equal(hits.length, 0); assert.equal(asks.length, 3); auto(true);
});
test('AI: 없는 동작·상속 속성 이름은 실행하지 않는다', async () => {
  aiPlan = [{ steps: [{ a: 'constructor' }] }, { steps: [], done: true, say: '못 했어요' }]; await run('어떻게 이상한 짓 해봐'); assert.equal(S.learned['어떻게 이상한 짓 해봐'], undefined);
});
test('비서실 지시는 PC 에서 승인해야 실행된다', async () => {
  auto(false); assert.equal((await run('다운로드 폴더 보여줘', { source: 'office', from: '@이광호' })).status, 'stopped');
  auto(true); done(await run('다운로드 폴더 보여줘', { source: 'office', from: '@이광호' }));
});
test('중지하면 기다리던 작업이 멈춘다', async () => { const p = run('30초 기다려'); setTimeout(() => run('중지'), 300); const j = await p; assert.equal(j.status, 'stopped'); assert.ok(j.end - j.ts < 3000); });
