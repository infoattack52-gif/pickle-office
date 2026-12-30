// 로컬 크롬을 DevTools 프로토콜로 직접 움직인다(외부 패키지 없음). 화면 좌표·스크린샷 AI 없이 글자로 요소를 찾는다.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function chromePath(cfg) {
  const e = process.env, h = os.homedir();
  const list = [cfg.path, e.AGENTON_CHROME,
    ...(process.platform === 'win32'
      ? [e.PROGRAMFILES, e['PROGRAMFILES(X86)'], e.LOCALAPPDATA].filter(Boolean).flatMap(b => [path.join(b, 'Google/Chrome/Application/chrome.exe'), path.join(b, 'Microsoft/Edge/Application/msedge.exe'), path.join(b, 'Naver/Naver Whale/Application/whale.exe')]).sort((a, b) => /chrome/.test(b) - /chrome/.test(a))
      : process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
        : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'])];
  const hit = list.find(p => p && fs.existsSync(p));
  if (!hit) throw new Error('크롬을 찾지 못했어요. 크롬을 설치하거나 ⚙️ 설정에 실행 파일 경로를 적어 주세요.');
  return hit;
}
function userProfile() {
  const h = os.homedir();
  return process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/User Data')
    : process.platform === 'darwin' ? path.join(h, 'Library/Application Support/Google/Chrome') : path.join(h, '.config/google-chrome');
}

export class Browser {
  constructor(store) { this.store = store; this.ws = null; this.seq = 0; this.wait = new Map(); this.onDialog = async () => false; }
  get profile() { return path.join(this.store.home, 'chrome'); }
  get connected() { return this.ws?.readyState === 1; }

  async connect() {
    if (this.connected) return;
    this.session = this.target = null;
    const mine = this.store.config.browser.mode === 'mine';
    const portFile = path.join(mine ? userProfile() : this.profile, 'DevToolsActivePort');
    const attach = async ms => {
      const [port, ws] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
      await this.open(`ws://127.0.0.1:${+port}${ws.trim()}`, ms);
    };
    if (mine) {
      // 평소 쓰는 크롬: 사용자가 chrome://inspect/#remote-debugging 에서 켜 둔 경우에만 붙는다
      try { await attach(60000); }
      catch { throw new Error('평소 쓰는 크롬에 연결하지 못했어요.\n크롬 주소창에 chrome://inspect/#remote-debugging 을 열어 원격 디버깅을 켜고, 연결 허용 창이 뜨면 허용을 눌러 주세요. (크롬 144 이상)'); }
    } else {
      try { await attach(3000); }
      catch {
        fs.mkdirSync(this.profile, { recursive: true, mode: 0o700 }); fs.rmSync(portFile, { force: true });
        const extra = (process.env.AGENTON_CHROME_ARGS || '').split(' ').filter(Boolean);
        const c = spawn(chromePath(this.store.config.browser), ['--remote-debugging-port=0', `--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check', ...extra, 'about:blank'], { detached: true, stdio: 'ignore' });
        let err; c.on('error', e => { err = e; }); c.unref();
        for (let i = 0; ; i++) {
          await sleep(250);
          if (err) throw new Error(`크롬 실행 실패: ${err.message}`);
          try { await attach(3000); break; } catch { if (i > 80) throw new Error('크롬이 응답하지 않아요. 에이전트온 전용 크롬 창을 모두 닫고 다시 시도해 주세요.'); }
        }
      }
    }
    await this.cmd('Target.setDiscoverTargets', { discover: true }, null);
    if (!mine) { const t = (await this.tabs())[0]; if (t) return this.use(t.targetId); }
    await this.newTab();                                      // 평소 크롬에서는 보던 탭을 건드리지 않고 새 탭에서 일한다
  }
  open(url, ms) {
    return new Promise((ok, no) => {
      const ws = new WebSocket(url); const t = setTimeout(() => { ws.close(); no(new Error('timeout')); }, ms);
      ws.onopen = () => { clearTimeout(t); this.ws = ws; ok(); };
      ws.onerror = () => { clearTimeout(t); no(new Error('connect')); };
      ws.onclose = () => { if (this.ws === ws) this.ws = null; for (const [, w] of this.wait) w.no(new Error('크롬 연결이 끊어졌어요.')); this.wait.clear(); };
      ws.onmessage = e => this.recv(JSON.parse(e.data));
    });
  }
  recv(m) {
    if (m.id) { const w = this.wait.get(m.id); if (!w) return; this.wait.delete(m.id); m.error ? w.no(new Error(m.error.message)) : w.ok(m.result); return; }
    const p = m.params || {};
    if (m.method === 'Target.targetCreated' && p.targetInfo.type === 'page' && p.targetInfo.openerId === this.target) this.popup = p.targetInfo.targetId;
    if (m.method === 'Target.targetDestroyed' && p.targetId === this.target) this.target = this.session = null;
    if (m.sessionId !== this.session) return;
    if (m.method === 'Page.javascriptDialogOpening') this.dialog(p, m.sessionId);
  }
  async dialog(p, sid) {
    let accept = p.type === 'alert' || p.type === 'beforeunload';
    if (!accept) accept = await this.onDialog(p.message).catch(() => false);
    this.cmd('Page.handleJavaScriptDialog', { accept, promptText: p.defaultPrompt }, sid).catch(() => {});
  }
  cmd(method, params = {}, sid = this.session, ms = 30000) {
    if (!this.connected) return Promise.reject(new Error('크롬이 연결되어 있지 않아요.'));
    const id = ++this.seq;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.wait.delete(id); no(new Error(`크롬 응답 없음 (${method})`)); }, ms);
      this.wait.set(id, { ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
      this.ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
    });
  }
  ownUi(url) { return new RegExp(`^https?://(127\\.\\d+\\.\\d+\\.\\d+|localhost|\\[::1?\\]|0\\.0\\.0\\.0):${this.store.config.port}(/|$)`, 'i').test(url); }
  async tabs() { return (await this.cmd('Target.getTargets', {}, null)).targetInfos.filter(t => t.type === 'page' && !this.ownUi(t.url) && !/^(devtools|chrome-extension):/.test(t.url)); }
  async use(targetId) {
    if (this.session) await this.cmd('Target.detachFromTarget', { sessionId: this.session }, null).catch(() => {});
    const { sessionId } = await this.cmd('Target.attachToTarget', { targetId, flatten: true }, null);
    this.session = sessionId; this.target = targetId;
    await this.cmd('Page.enable'); await this.cmd('Runtime.enable');
    await this.cmd('Target.activateTarget', { targetId }, null).catch(() => {});
  }
  async newTab() { const { targetId } = await this.cmd('Target.createTarget', { url: 'about:blank' }, null); await this.use(targetId); }
  async ready() { await this.connect(); if (!this.session) await this.newTab(); }

  /* 페이지 함수 실행. 클릭으로 페이지가 바뀌는 순간의 오류는 다시 시도한다 */
  async run(fn, ...args) {
    await this.ready();
    for (let i = 0; ; i++) {
      try {
        const r = await this.cmd('Runtime.evaluate', { expression: `(()=>{${PAGE}\nreturn (${fn})(...${JSON.stringify(args)})})()`, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || '페이지 오류');
        return r.result.value;
      } catch (e) { if (i < 3 && /context|navigat|Inspected target/i.test(e.message)) { await sleep(400); continue; } throw e; }
    }
  }
  async settle(max = 15000) {
    const end = Date.now() + max; let last = '', same = 0; await sleep(250);
    if (this.popup) { const t = this.popup; this.popup = null; await this.use(t).catch(() => {}); }
    while (Date.now() < end) {
      const s = await this.run(() => document.readyState + '|' + location.href + '|' + document.getElementsByTagName('*').length).catch(() => '');
      if (s && !s.startsWith('loading') && s === last) { if (++same >= 2) return; } else same = 0;
      last = s; await sleep(200);
    }
  }
  async where() { return this.run(() => ({ url: location.href, title: document.title })); }

  async goto(url) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url) || /^[\w.-]+:\d+/.test(url)) url = 'https://' + url;
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error('http·https 주소만 열 수 있어요.');
    if (this.ownUi(u.href)) throw new Error('에이전트온 화면 자체는 조종하지 않아요.');
    await this.ready();
    const r = await this.cmd('Page.navigate', { url: u.href }, this.session, 60000);
    if (r.errorText && r.errorText !== 'net::ERR_ABORTED') throw new Error(`페이지를 열지 못했어요 (${r.errorText}): ${u.href}`);
    await this.settle(); const w = await this.where();
    return `열었어요: ${w.title || w.url}\n${w.url}`;
  }
  async locate(q, kind) {
    for (let i = 0; i < 12; i++) {                      // 늦게 뜨는 화면을 최대 6초 기다린다
      const r = await this.run((q, k) => { const h = AO.find(q, k); if (!h) return null; const p = AO.point(h.el); return { ...p, name: h.name, pw: h.el.type === 'password', type: h.el.type || '', tag: h.el.tagName }; }, q, kind);
      if (r) return r; await sleep(500);
    }
    const near = await this.run(k => AO.items().filter(x => k === 'field' ? x.field : !x.field).slice(0, 12).map(x => x.name), kind);
    throw new Error(`'${q}' ${kind === 'field' ? '입력칸' : '버튼·링크'}을 못 찾았어요.` + (near.length ? ` 화면에 있는 것: ${near.join(' · ')}` : ''));
  }
  async tap(p) {
    const b = { x: p.x, y: p.y, button: 'left', clickCount: 1 };
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await this.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', ...b }, this.session, 660000);
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b }, this.session, 660000);   // 확인창 답을 기다릴 수 있다
  }
  /* ok(p) 가 사람에게 물었으면 true — 그 사이 화면이 바뀌었을 수 있어 다시 찾고, 이름이 달라졌으면 멈춘다 */
  async confirmed(q, kind, ok) {
    let p = await this.locate(q, kind);
    if (ok && await ok(p)) { const name = p.name; p = await this.locate(q, kind); if (p.name !== name) throw new Error('승인하는 사이 화면이 바뀌어 멈췄어요.'); }
    return p;
  }
  async click(q, ok) {
    const p = await this.confirmed(q, 'click', ok); await this.tap(p); await this.settle();
    return `눌렀어요: ${p.name} · 지금 ${(await this.where()).title}`;
  }
  async type(q, text, enter, ok) {
    const p = await this.confirmed(q, 'field', ok);
    if (p.pw) throw new Error('비밀번호는 대신 입력하지 않아요. 크롬 창에서 직접 로그인해 주세요 — 한 번 로그인하면 계속 유지돼요.');
    if (p.tag === 'SELECT') { await this.run((q, v) => AO.select(q, v), q, text); return `골랐어요: ${p.name} → ${text}`; }
    await this.tap(p);
    await this.run(() => { const e = AO.active(); if (e?.select) e.select(); else if (e) { const s = getSelection(), r = document.createRange(); r.selectNodeContents(e); s.removeAllRanges(); s.addRange(r); } });
    if (await this.run(() => AO.active()?.type === 'password')) throw new Error('비밀번호 칸이라 멈췄어요. 직접 입력해 주세요.');
    if (text) await this.cmd('Input.insertText', { text }); else await this.key('Delete');
    if (enter) { await this.key('Enter'); await this.settle(); }
    return `입력했어요: ${p.name} ← ${text.length > 60 ? text.slice(0, 60) + '…' : text}`;
  }
  async key(k) {
    const K = { Enter: [13, '\r'], Tab: [9], Escape: [27], Delete: [46], PageDown: [34], PageUp: [33], ArrowDown: [40], ArrowUp: [38] }[k];
    if (!K) throw new Error(`지원하지 않는 키예요: ${k}`);
    const e = { key: k, code: k, windowsVirtualKeyCode: K[0] };
    await this.cmd('Input.dispatchKeyEvent', { type: K[1] ? 'keyDown' : 'rawKeyDown', ...e, ...(K[1] ? { text: K[1] } : {}) }, this.session, 660000);
    await this.cmd('Input.dispatchKeyEvent', { type: 'keyUp', ...e }, this.session, 660000);
  }
  async press(k) { await this.ready(); await this.key(k); await this.settle(); return `${k} 키를 눌렀어요.`; }
  async scroll(dir) { await this.run(d => { scrollBy(0, innerHeight * 0.85 * (d === 'up' ? -1 : 1)); }, dir); await sleep(500); return '스크롤했어요.'; }
  async back() { await this.run(() => { history.back(); }); await sleep(500); await this.settle(); return `뒤로 갔어요: ${(await this.where()).title}`; }
  async reload() { await this.ready(); await this.cmd('Page.reload'); await sleep(500); await this.settle(); return '새로고침했어요.'; }
  async read() { await this.settle(5000); const r = await this.run(() => AO.text()); return `${r.title}\n${r.url}\n\n${r.text}`; }
  async table(n = 1) {
    const rows = await this.run(n => {
      const t = [...document.querySelectorAll('table')].filter(AO.visible).map(t => [...t.rows].map(r => [...r.cells].map(c => c.innerText.trim()))).filter(r => r.length > 1).sort((a, b) => b.length * b[0].length - a.length * a[0].length);
      return t[n - 1] || null;
    }, n);
    if (!rows) throw new Error('이 페이지에서 표를 못 찾았어요.');
    // =,+,-,@ 로 시작하는 칸은 엑셀이 수식으로 실행할 수 있어 글자로 바꾼다(숫자는 그대로)
    return rows.map(r => r.map(c => { const v = /^[=+\-@]/.test(c) && !/^[+-]?[\d,.]+%?$/.test(c) ? "'" + c : c; return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(',')).join('\r\n');
  }
  async shot() { await this.ready(); return Buffer.from((await this.cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64'); }
  async upload(q, file) {
    await this.ready(); const { root } = await this.cmd('DOM.getDocument');
    const { nodeIds } = await this.cmd('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type=file]' });
    if (!nodeIds.length) throw new Error('이 페이지에서 파일 올리는 칸을 못 찾았어요. 첨부 화면을 먼저 열어 주세요.');
    let id = nodeIds[0];
    if (q && nodeIds.length > 1) { const i = await this.run(q => [...document.querySelectorAll('input[type=file]')].findIndex(e => AO.name(e).includes(q)), q); if (i < 0) throw new Error(`'${q}' 파일 칸을 못 찾았어요.`); id = nodeIds[i]; }
    await this.cmd('DOM.setFileInputFiles', { files: [file], nodeId: id }); await this.settle();
    return `파일을 넣었어요: ${path.basename(file)}`;
  }
  async tabList() { await this.ready(); return (await this.tabs()).map((t, i) => `${i + 1}. ${t.title || t.url}${t.targetId === this.target ? ' ← 지금' : ''}`).join('\n'); }
  async tab(n) { await this.ready(); const t = (await this.tabs())[n - 1]; if (!t) throw new Error(`${n}번 탭이 없어요.`); await this.use(t.targetId); return `${n}번 탭으로 옮겼어요: ${t.title}`; }
  /* AI 에게 줄 아주 짧은 화면 설명 */
  async brief() {
    return this.run(() => { const t = AO.text(); const it = AO.items(); return `${t.title} | ${t.url.slice(0, 150)}\n입력칸: ${it.filter(x => x.field).slice(0, 15).map(x => x.name).join(' | ') || '없음'}\n누를 것: ${[...new Set(it.filter(x => !x.field && x.name.length < 45).map(x => x.name))].slice(0, 45).join(' | ')}\n글: ${t.text.replace(/\s+/g, ' ').slice(0, 900)}`; });
  }
}

/* 페이지 안에서 도는 도우미 — 이름으로 요소 찾기(섀도 DOM·같은 출처 iframe 포함) */
const PAGE = String.raw`
const AO = {
  norm: s => String(s || '').replace(/\s+/g, ' ').trim(),
  visible(e) { const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return false; const s = (e.ownerDocument.defaultView || window).getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; },
  roots() { const out = []; const go = d => { out.push(d); for (const e of d.querySelectorAll('*')) { if (e.shadowRoot) go(e.shadowRoot); else if (e.tagName === 'IFRAME' || e.tagName === 'FRAME') { try { if (e.contentDocument && AO.visible(e)) go(e.contentDocument); } catch {} } } }; go(document); return out; },
  FIELD: 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select,[contenteditable=""],[contenteditable=true],[role=textbox]',
  CLICK: 'a[href],button,input[type=button],input[type=submit],input[type=reset],input[type=image],input[type=checkbox],input[type=radio],[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],label,summary,[onclick]',
  name(e) {
    const by = (e.getAttribute('aria-labelledby') || '').split(' ').map(i => i && e.getRootNode().getElementById?.(i)?.innerText).filter(Boolean).join(' ');
    const field = e.matches(AO.FIELD), lab = e.labels?.[0]?.innerText;
    const c = field ? [e.getAttribute('aria-label'), by, lab, e.placeholder, e.getAttribute('data-placeholder'), e.title, e.name, e.id, e.type]
      : [e.getAttribute('aria-label'), by, e.innerText, /^(checkbox|radio)$/.test(e.type) ? lab : e.value, e.title, e.querySelector?.('img')?.alt, e.alt, e.name];
    return AO.norm(c.find(x => typeof x === 'string' && AO.norm(x)) || '').slice(0, 90);
  },
  items() { const out = []; for (const d of AO.roots()) for (const e of d.querySelectorAll(AO.FIELD + ',' + AO.CLICK)) { if (e.disabled || !AO.visible(e)) continue; const name = AO.name(e); if (name) out.push({ el: e, name, field: e.matches(AO.FIELD) }); } return out; },
  find(q, kind) {
    let nth = 0; q = AO.norm(q).replace(/#(\d+)$/, (_, n) => { nth = n - 1; return ''; });
    const want = q.toLowerCase().replace(/\s/g, ''), list = AO.items().filter(x => kind === 'field' ? x.field : !x.field);
    const sc = x => {
      const e = x.el, all = [x.name, ...(x.field ? [e.placeholder, e.name, e.id, e.title, e.labels?.[0]?.innerText] : [e.innerText, e.title])].filter(Boolean).map(s => String(s).toLowerCase().replace(/\s/g, ''));
      let s = 0; for (const n of all) s = Math.max(s, n === want ? 100 : n.startsWith(want) ? 60 - Math.min(20, n.length - want.length) : n.includes(want) ? 40 - Math.min(20, n.length - want.length) : 0);
      if (!s && x.field && /^검색(어|창)?$/.test(want) && (e.type === 'search' || /^(q|query|keyword|search\w*)$/i.test(e.name) || /search|검색/i.test(all.join()))) s = 30;
      if (!s && x.field && /^(본문|내용|글)$/.test(want) && (e.isContentEditable || e.tagName === 'TEXTAREA')) s = 20;
      return s;
    };
    const hit = list.map(x => ({ ...x, s: sc(x) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
    if (hit.length || kind === 'field') return hit[nth] || null;
    for (const d of AO.roots()) { const t = [...d.querySelectorAll('span,div,li,p,td,h1,h2,h3,h4,strong,b')].filter(e => AO.visible(e) && AO.norm(e.innerText).toLowerCase().replace(/\s/g, '') === want); if (t.length) return { el: t[t.length - 1], name: q }; }
    return null;
  },
  point(e) { e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); const r = e.getClientRects()[0] || e.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2; for (let w = e.ownerDocument.defaultView; w && w !== window && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left + w.frameElement.clientLeft; y += f.top + w.frameElement.clientTop; } return { x, y }; },
  active() { let a = document.activeElement; while (a) { if (a.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; else if (a.contentDocument?.activeElement) a = a.contentDocument.activeElement; else break; } return a; },
  select(q, v) { const e = AO.find(q, 'field').el, o = [...e.options].find(o => AO.norm(o.text) === v) || [...e.options].find(o => o.text.includes(v)); if (!o) throw new Error("'" + v + "' 항목이 없어요"); e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); },
  text() { const m = [...document.querySelectorAll('article,main,[role=main]')].filter(AO.visible).sort((a, b) => b.innerText.length - a.innerText.length)[0]; let t = m && m.innerText.length > 400 ? m.innerText : AO.roots().map(d => d.body?.innerText || '').join('\n'); return { title: document.title, url: location.href, text: t.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 30000) }; },
};`;
