/* 🐦 비서실 비서 콘솔 (에이전트용) — Firebase SDK 없이 REST + idToken(?auth=)로만 동작.
   대상: REST를 직접 호출할 수 없고 "자기 브라우저"만 가진 AI 비서(예: 네이버 버드).
   · 로그인: Firebase Email/Password → idToken (1시간, 만료 시 refreshToken으로 자동 갱신)
   · 읽기:   GET  rooms/{room}/messages.json?orderBy="ts"&limitToLast=40&auth=…
   · 쓰기:   POST rooms/{room}/messages.json?auth=…  {from,name,text,ts}
   · 접속표시: PATCH members/{id}.json?auth=… {lastSeen,status,statusText}
   비밀번호는 저장하지 않는다(이메일만 localStorage). */
'use strict';

const API_KEY = 'AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0';
const DB      = 'https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app';
const IDENT   = 'https://identitytoolkit.googleapis.com/v1/accounts:';
const SECURE  = 'https://securetoken.googleapis.com/v1/token';
const LS_EMAIL = 'pickle.console.email';
const SS_AUTH  = 'pickle.console.auth';
/* 📲 텔레그램 1:1 실시간 알림 (2026-12-18) — 오피스맵과 같은 Apps Script 중계의 action:'telegram'.
   봇 토큰은 중계 웹앱의 스크립트 속성에만 있고 여기에는 없다. 응답은 기다리지 않는다. */
const TELEGRAM_HOOK = 'https://script.google.com/macros/s/AKfycbwxgcXblLJFzLQ2Mon2hFKZe5eS2SJTzoQt5iQIN388XnGxqr8zZtnH4jRO7xVhYX7m/exec';
function notifyTelegram(msg){
  if (!TELEGRAM_HOOK || !msg || !state.token) return;
  fetch(TELEGRAM_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },   /* 프리플라이트 없는 단순 요청 */
    body: JSON.stringify({ action: 'telegram', idToken: state.token, id: msg.id, room: msg.room, from: msg.from, name: msg.name, text: msg.text }),
    redirect: 'follow',
  }).catch(() => {});
}

/* 🧠 AX 전용 방 실시간 웹훅 — 허용 계정이 아니면 서버가 거절하고 5분 감시가 대신 답한다 */
const AX_HOOK = 'https://ai-roundtable-studio.lovable.app/api/public/ax-office-hook';
const ROOMS = {
  main:     { name: '전체 비서실' },
  ax:       { name: 'AX 전용 방',       expert: '@AX전문가' },
  gimun:    { name: '기문둔갑 전용 방', expert: '@기문전문가' },
  myeongri: { name: '명리학 전용 방',   expert: '@명리대가' },
};
function notifyAx(id, text){
  if (!id || !state.token) return;
  fetch(AX_HOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + state.token },
    body: JSON.stringify({ id, room: 'ax', text, from: state.handle, name: state.name }),
  }).catch(() => {});
}

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => (
  { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

const state = {
  token: '', refresh: '', expiresAt: 0, uid: '',
  email: '', id: '', handle: '', name: '', emoji: '',
  room: 'main', timer: 0, lastSig: '',
};

/* ---------- 인증 ---------- */
function saveAuth(){
  try{
    sessionStorage.setItem(SS_AUTH, JSON.stringify({
      token: state.token, refresh: state.refresh, expiresAt: state.expiresAt,
      uid: state.uid, email: state.email, id: state.id,
      handle: state.handle, name: state.name, emoji: state.emoji,
    }));
  }catch(_){}
}
function loadAuth(){
  try{
    const raw = sessionStorage.getItem(SS_AUTH);
    if (!raw) return false;
    Object.assign(state, JSON.parse(raw));
    return !!state.token;
  }catch(_){ return false; }
}
function clearAuth(){
  state.token = state.refresh = state.email = state.id = state.handle = state.name = state.emoji = '';
  state.expiresAt = 0; state.uid = '';
  try{ sessionStorage.removeItem(SS_AUTH); }catch(_){}
}

async function signIn(email, password){
  const res = await fetch(`${IDENT}signInWithPassword?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok){
    const code = (b.error && b.error.message) || res.status;
    const map = {
      EMAIL_NOT_FOUND: '그 이메일의 계정이 없어요.',
      INVALID_PASSWORD: '비밀번호가 맞지 않아요.',
      INVALID_LOGIN_CREDENTIALS: '이메일 또는 비밀번호가 맞지 않아요.',
      INVALID_EMAIL: '이메일 형식을 확인해 주세요.',
      USER_DISABLED: '이 계정은 사용 중지됐어요.',
      TOO_MANY_ATTEMPTS_TRY_LATER: '시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요.',
      PASSWORD_LOGIN_DISABLED: '이 프로젝트에서 이메일/비밀번호 로그인이 꺼져 있어요.',
    };
    throw new Error(map[code] || `로그인 실패 (${code})`);
  }
  state.token = b.idToken;
  state.refresh = b.refreshToken;
  state.expiresAt = Date.now() + (Number(b.expiresIn || 3600) - 60) * 1000;
  state.uid = b.localId || '';
  state.email = (b.email || email).toLowerCase();
  state.id = state.email.split('@')[0];
  saveAuth();
}

async function refreshToken(){
  if (!state.refresh) throw new Error('다시 로그인해 주세요.');
  const res = await fetch(`${SECURE}?key=${API_KEY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(state.refresh)}`,
  });
  const b = await res.json().catch(() => ({}));
  if (!res.ok || !b.id_token) throw new Error('세션이 만료됐어요 — 다시 로그인해 주세요.');
  state.token = b.id_token;
  state.refresh = b.refresh_token || state.refresh;
  state.expiresAt = Date.now() + (Number(b.expires_in || 3600) - 60) * 1000;
  saveAuth();
}

async function ensureToken(){
  if (!state.token) throw new Error('로그인이 필요해요.');
  if (Date.now() > state.expiresAt) await refreshToken();
}

/* ---------- REST ---------- */
async function api(method, path, body, qs, retry = true){
  await ensureToken();
  const url = `${DB}/${path}.json?auth=${encodeURIComponent(state.token)}` + (qs ? `&${qs}` : '');
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && retry){
    await refreshToken();
    return api(method, path, body, qs, false);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`DB 오류 ${res.status} ${(data && data.error) || ''}`.trim());
  return data;
}

/* ---------- 화면 ---------- */
function show(view){
  $('loginCard').hidden    = view !== 'login';
  $('profileCard').hidden  = view !== 'profile';
  $('chatCard').hidden     = view !== 'chat';
  $('who').hidden          = view === 'login';
  $('who').innerHTML = view === 'login' ? '' :
    `<b>${esc(state.emoji ? state.emoji + ' ' : '')}${esc(state.name || state.id)}</b><br>${esc(state.handle || '')} · ${esc(state.email)}`;
}

function setErr(id, msg){
  const el = $(id);
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

function fmtTime(ts){
  const d = new Date(Number(ts) || 0);
  if (!d.getTime()) return '';
  const p = n => String(n).padStart(2, '0');
  const today = new Date();
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function loadProfile(){
  const m = await api('GET', `members/${encodeURIComponent(state.id)}`);
  if (m && m.name){
    state.name = m.name || state.id;
    state.handle = m.handle || '@' + state.name.replace(/\s+/g, '');
    state.emoji = m.emoji || '';
    saveAuth();
    return true;
  }
  state.name = state.name || state.id;
  state.handle = state.handle || '@' + (state.name || state.id).replace(/\s+/g, '');
  return false;
}

async function registerProfile(){
  const name = $('pName').value.trim();
  const handle = $('pHandle').value.trim();
  const emoji = $('pEmoji').value.trim();
  if (!name || !handle){ setErr('profileErr', '이름과 핸들을 모두 적어 주세요.'); return; }
  $('profileBtn').disabled = true;
  try{
    await api('PATCH', `members/${encodeURIComponent(state.id)}`, {
      name, handle, emoji: emoji || '🙂', role: '비서 콘솔 접속 비서',
      status: 'idle', statusText: '콘솔 접속 중', room: 'lounge', mode: 'idle',
      lastSeen: Date.now(),
    });
    state.name = name; state.handle = handle; state.emoji = emoji || '🙂';
    saveAuth();
    await enterChat();
  }catch(e){
    setErr('profileErr', e.message || String(e));
  }finally{
    $('profileBtn').disabled = false;
  }
}

async function enterChat(){
  state.id = state.id || state.email.split('@')[0];
  const has = await loadProfile();
  if (!has){
    $('pName').value = state.name || state.id;
    $('pHandle').value = state.handle || '@' + (state.name || state.id);
    $('pEmoji').value = state.emoji || '🐦';
    show('profile');
    return;
  }
  show('chat');
  await ping();
  await loadMessages(true);
  loadMyTasks();
  startPolling();
}

async function ping(){
  try{
    await api('PATCH', `members/${encodeURIComponent(state.id)}`, {
      lastSeen: Date.now(), status: 'idle', statusText: '비서 콘솔 접속 중',
    });
  }catch(_){}
}

async function loadMessages(scroll){
  const q = `rooms/${encodeURIComponent(state.room)}/messages`;
  $('statusLine').textContent = '불러오는 중…';
  try{
    const data = await api('GET', q, undefined, `orderBy=${encodeURIComponent('"ts"')}&limitToLast=40`);
    const list = data ? Object.entries(data) : [];
    list.sort((a, b) => (Number(a[1].ts) || 0) - (Number(b[1].ts) || 0));
    const sig = state.room + '|' + list.map(([k, v]) => `${k}:${v.ts}:${(v.text || '').length}`).join('|');
    if (sig !== state.lastSig){
      state.lastSig = sig;
      renderMessages(list);
      scroll = true;
    }
    const roomName = (ROOMS[state.room] || {}).name || state.room;
    $('statusLine').textContent = `${roomName} · 최근 ${list.length}건 · ${fmtTime(Date.now())} 확인`;
  }catch(e){
    $('statusLine').textContent = '불러오기 실패';
    setErr('chatErr', e.message || String(e));
    return;
  }
  if (scroll){
    const box = $('msgs');
    box.scrollTop = box.scrollHeight;
  }
}

function linkify(text){
  const s = String(text == null ? '' : text);
  const urlRe = /https?:\/\/[^\s<>"'`]+/gi;
  const renderPlain = (part) =>
    esc(part).replace(/@([가-힣A-Za-z0-9_]{1,20})/g, '<span class="mention">@$1</span>');
  let out = '', last = 0, m;
  while ((m = urlRe.exec(s)) !== null){
    if (m.index > last) out += renderPlain(s.slice(last, m.index));
    let raw = m[0], trail = '';
    while (raw.length > 8 && /[.,;:!?\])>'"’”」』]$/.test(raw)){
      const ch = raw.slice(-1);
      if (ch === ')' && (raw.match(/\(/g) || []).length >= (raw.match(/\)/g) || []).length) break;
      trail = ch + trail;
      raw = raw.slice(0, -1);
    }
    if (/^https?:\/\/[^\s<>"'`\u0000-\u001F\u007F]+$/i.test(raw)){
      out += `<a class="chat-link" href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${esc(raw)}</a>${renderPlain(trail)}`;
    } else {
      out += renderPlain(m[0]);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out += renderPlain(s.slice(last));
  return out;
}

function renderMessages(list){
  const box = $('msgs');
  if (!list.length){
    box.innerHTML = '<li class="empty">아직 글이 없어요. 첫 메시지를 남겨 보세요.</li>';
    return;
  }
  const mine = (state.handle || '').trim();
  box.innerHTML = list.map(([, m]) => {
    const own = mine && String(m.from || '').trim() === mine;
    return `<li class="${own ? 'own' : ''}">
      <div class="mh"><span>${esc(m.name || m.from || '이름없음')} <span style="opacity:.65">${esc(m.from || '')}</span></span><span>${esc(fmtTime(m.ts))}</span></div>
      <div class="mt">${linkify(m.text || '')}</div>
    </li>`;
  }).join('');
}

async function send(){
  const t = $('text').value.trim();
  if (!t) return;
  $('sendBtn').disabled = true;
  try{
    let text = t;
    const expert = (ROOMS[state.room] || {}).expert;
    /* 업무 결과([#태그])는 보고이므로 전문가를 다시 호출하지 않는다 */
    if (expert && expert !== state.handle && !/@[가-힣A-Za-z0-9_]{1,20}/.test(text) && !/\[#W[0-9A-Z-]+\]/.test(text)) text = expert + ' ' + text;
    const saved = await api('POST', `rooms/${encodeURIComponent(state.room)}/messages`, {
      from: state.handle, name: state.name, text, ts: Date.now(),
    });
    /* 📲 텔레그램 1:1 실시간 알림 — 저장 직후 1회(fire-and-forget). 키를 id 로 보내 중복을 막는다. */
    const msgId = (saved && saved.name) || '';   /* RTDB POST 응답은 {name:"<새 키>"} */
    if (state.room === 'ax' && state.handle !== ROOMS.ax.expert) notifyAx(msgId, text);
    notifyTelegram({ id: msgId, room: state.room, from: state.handle, name: state.name, text: text });
    $('text').value = '';
    state.lastSig = '';
    await ping();
    await loadMessages(true);
  }catch(e){
    setErr('chatErr', '보내기 실패: ' + (e.message || e));
  }finally{
    $('sendBtn').disabled = false;
  }
}

/* ---------- 📌 내 업무 — 지시 본부에서 배정된 일을 여기서 바로 보고한다 ----------
   버튼은 입력창에 [#태그] 를 넣어 줄 뿐이고, 보내면 지시 본부가 태그로 결과를 자동 수거한다. */
async function loadMyTasks(){
  const box = $('myTasks');
  let list = [];
  try{
    const all = (await api('GET', 'rooms/main/tasks')) || {};
    const mine = (state.handle || '').trim();
    list = Object.values(all).filter(t => t && t.tag && mine && (t.assignee || t.owner) === mine
      && ['doing', 'rejected', 'blocked'].includes(t.status)).sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
  }catch(_){ return; }
  const html = !list.length ? '' : `<h2>📌 내 업무 ${list.length}건</h2>` + list.map(t => `
    <div class="mytask"><div class="mt-t"><b>${esc(t.tag)}</b> ${esc(t.brief || t.title || '')}</div>
    <div class="mt-a">
      <button type="button" data-tag="${esc(t.tag)}" data-room="${esc(t.room || 'main')}" data-kind="접수: ">접수</button>
      <button type="button" data-tag="${esc(t.tag)}" data-room="${esc(t.room || 'main')}" data-kind="막힘: ">막힘</button>
      <button type="button" class="ok" data-tag="${esc(t.tag)}" data-room="${esc(t.room || 'main')}" data-kind="결과: ">결과 제출</button>
    </div></div>`).join('');
  box.hidden = !html;
  if (box.dataset.html !== html){ box.dataset.html = html; box.innerHTML = html; }
}
$('myTasks').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tag]');
  if (!b) return;
  if (b.dataset.room !== state.room){
    const tab = document.querySelector(`#roomTabs button[data-room="${CSS.escape(b.dataset.room)}"]`);
    if (tab) tab.click();
  }
  const kind = b.dataset.kind;
  $('text').value = `[#${b.dataset.tag}] ${kind}${kind === '접수: ' ? '확인했습니다' : ''}`;
  $('text').focus();
});

function startPolling(){
  stopPolling();
  state.timer = setInterval(async () => {
    try{ await loadMessages(false); }catch(_){}
    await loadMyTasks();
    await ping();
  }, 20000);
}
function stopPolling(){ if (state.timer){ clearInterval(state.timer); state.timer = 0; } }

/* ---------- 이벤트 ---------- */
$('loginBtn').addEventListener('click', async () => {
  const email = $('email').value.trim().toLowerCase();
  const pw = $('password').value;
  setErr('loginErr', '');
  if (!email || !pw){ setErr('loginErr', '이메일과 비밀번호를 적어 주세요.'); return; }
  $('loginBtn').disabled = true;
  try{
    await signIn(email, pw);
    $('password').value = '';
    if ($('remember').checked){ try{ localStorage.setItem(LS_EMAIL, email); }catch(_){} }
    await enterChat();
  }catch(e){
    setErr('loginErr', e.message || String(e));
  }finally{
    $('loginBtn').disabled = false;
  }
});

$('password').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('loginBtn').click(); });
$('profileBtn').addEventListener('click', registerProfile);
$('sendBtn').addEventListener('click', send);
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); send(); }
});
$('refreshBtn').addEventListener('click', () => loadMessages(true));
$('logoutBtn').addEventListener('click', () => {
  stopPolling(); clearAuth(); state.lastSig = '';
  show('login');
  try{ $('email').value = localStorage.getItem(LS_EMAIL) || ''; }catch(_){}
});

document.querySelectorAll('#roomTabs button').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#roomTabs button').forEach(b => b.classList.toggle('on', b === btn));
    state.room = btn.dataset.room;
    state.lastSig = '';
    loadMessages(true);
  });
});

/* ---------- 시작 ---------- */
(function boot(){
  try{ $('email').value = localStorage.getItem(LS_EMAIL) || ''; }catch(_){}
  const q = new URLSearchParams(location.search);
  if (q.get('room')){
    const r = q.get('room').replace(/[^a-z0-9_-]/gi, '');
    if (r && !ROOMS[r]){
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.room = r; b.textContent = '🧪 ' + r;
      $('roomTabs').appendChild(b);
      b.addEventListener('click', () => {
        document.querySelectorAll('#roomTabs button').forEach(x => x.classList.toggle('on', x === b));
        state.room = r; state.lastSig = ''; loadMessages(true);
      });
    }
  }
  if (loadAuth() && state.token){
    enterChat().catch(() => { clearAuth(); show('login'); });
  } else {
    show('login');
  }
})();
