// 피클 합동 비서실 연결 — '@에이전트온' 지시를 받아 접수·결과·막힘 규칙대로 답한다.
const API_KEY = 'AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0';   // 비서실 웹에 공개된 Firebase 식별자(비밀번호 아님)
const DB = process.env.AGENTON_DB || 'https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app';
const HANDLE = '@에이전트온';

export function readOrder(text) {
  if (!new RegExp(`${HANDLE}(?![가-힣A-Za-z0-9_])`).test(text)) return null;
  const tag = /\[#(W[0-9A-Z]+-\d+)\]/.exec(text)?.[1] || '';
  const body = text.split('\n').filter(l => !/^\s*[—↳]/.test(l)).join('\n').replace(/\[#W[0-9A-Z]+-\d+\]/g, ' ').replace(/^\s*(?:@[가-힣A-Za-z0-9_]+[\s,:]*)+/, '').replace(HANDLE, '').trim();
  return body ? { tag, body } : null;
}

export class Office {
  constructor(store, runner) { this.store = store; this.runner = runner; this.state = 'off'; this.seen = new Set(); this.token = ''; this.exp = 0; }
  get cfg() { return this.store.config.office; }
  set(s) { if (s !== this.state) { this.state = s; this.runner.emit('state'); } }

  async login(email, password) {
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    const b = await r.json(); if (!r.ok) throw new Error(`비서실 로그인 실패: ${b.error?.message || r.status}`);
    Object.assign(this.cfg, { email, refresh: b.refreshToken, on: true, lastTs: Date.now() }); this.store.saveConfig();   // 비밀번호는 저장하지 않는다
    this.token = b.idToken; this.exp = Date.now() + 3300e3; this.start();
  }
  async auth() {
    if (Date.now() < this.exp) return this.token;
    const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.cfg.refresh }) });
    const b = await r.json(); if (!r.ok) throw new Error(`비서실 로그인이 만료됐어요 (${b.error?.message || r.status})`);
    this.token = b.id_token; this.exp = Date.now() + 3300e3; if (b.refresh_token !== this.cfg.refresh) { this.cfg.refresh = b.refresh_token; this.store.saveConfig(); }
    return this.token;
  }
  async api(method, p, body, qs = '') {
    const r = await fetch(`${DB}/${p}.json?auth=${encodeURIComponent(await this.auth())}${qs}`, { method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    if (!r.ok) { const e = new Error(`비서실 DB 오류 ${r.status}`); e.status = r.status; throw e; }
    return r.json();
  }
  start() { this.stop(); this.member = null; const loop = async () => { if (!this.cfg.on) return this.set('off'); try { await this.poll(); this.set('on'); } catch (e) { this.set('error: ' + e.message); } this.timer = setTimeout(loop, 5000); }; this.timer = setTimeout(loop, 0); }
  stop() { clearTimeout(this.timer); this.set('off'); }
  logout() { Object.assign(this.cfg, { on: false, refresh: '' }); this.store.saveConfig(); this.exp = 0; this.stop(); }

  async poll() {
    if (!this.member) {
      const all = await this.api('GET', 'members') || {};
      this.member = Object.keys(all).find(k => all[k]?.handle === HANDLE) || this.cfg.email.split('@')[0].replace(/[.#$[\]/]/g, '_');
    }
    if (Date.now() - (this.beat || 0) > 60000) {
      this.beat = Date.now(); const busy = this.runner.current;
      await this.api('PATCH', `members/${this.member}`, { name: '에이전트온', handle: HANDLE, emoji: '🤖', role: '로컬 PC·브라우저·파일 자동화', status: busy ? '작업 중' : '대기', statusText: busy ? '작업 중' : '지시 대기 중', mode: busy ? 'working' : 'idle', room: busy ? 'desk' : 'lounge', lastSeen: Date.now() }).catch(() => {});
    }
    const from = this.cfg.lastTs - 60000;      // 보낸 기기 시계가 조금 늦어도 놓치지 않게
    const rows = await this.api('GET', 'rooms/main/messages', null, `&orderBy=%22ts%22&startAt=${from}`) || {};
    let last = this.cfg.lastTs;
    for (const [id, m] of Object.entries(rows).sort((a, b) => a[1].ts - b[1].ts)) {
      last = Math.max(last, Math.min(+m.ts || 0, Date.now()));
      if (this.seen.has(id)) continue; this.seen.add(id);
      const order = this.cfg.owners.includes(m.from) && readOrder(String(m.text || ''));
      if (order) this.handle(id, m, order).catch(e => this.set('error: ' + e.message));
    }
    if (last !== this.cfg.lastTs) { this.cfg.lastTs = last; this.store.saveConfig(); }
  }
  async handle(id, m, { tag, body }) {
    const pre = tag ? `[#${tag}] ` : '', put = (k, text) => this.api('PUT', `rooms/main/messages/${k}`, { from: HANDLE, name: '에이전트온', text: pre + text.replace(/@/g, '＠'), ts: Date.now(), replyTo: id });
    // 메시지는 한 번만 쓸 수 있어, 접수 글을 못 쓰면 이미 처리한 지시다
    try { await put(`r_${id}_agenton_ack`, '접수: 확인했습니다'); } catch (e) { if ([401, 403].includes(e.status)) return; throw e; }
    const job = await this.runner.submit(body, { source: 'office', from: m.from });
    await put(`r_${id}_agenton`, (job.status === 'done' ? '결과: ' : '막힘: ') + job.out.slice(0, 3000));
  }
}
