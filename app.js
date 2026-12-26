/* =========================================================
   A.X.I.S. 비서실 — app.js
   Firebase Realtime Database (REST + SSE) 연동
   · 오피스 맵: 구역 자동 이동 · 부드러운 걷기 · 활동 말풍선
   · 채팅: 사진/파일 업로드(압축) · 공유 파일함
   · ⚙️ 설정: 글자 크기 · 말풍선 · 움직임 (localStorage)
   ========================================================= */
'use strict';

const DB   = 'https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app';
const SITE = 'https://infoattack52-gif.github.io/pickle-office/';
const ROOM = 'rooms/main';
/* 🧠 AX 전용 방 (2026-12-16 신설) — RTDB 규칙이 rooms/$room 을 허용해 저장 경로를 아예 rooms/ax 로 따로 둔다.
   · 전체 비서실(rooms/main)과 메시지가 섞이지 않는다.
   · @AX전문가가 이 방(rooms/ax/messages)에 답장을 올리고, 5분 감시(check.sh)가 이 방의 새 글을 잡는다. */
const AX_ROOM = 'rooms/ax';
/* ☯️ 기문둔갑 전용 방 (2026-12-20 신설) — @기문전문가(홍국기문명리·기문둔갑 지식 DB) 전용. */
const GIMUN_ROOM = 'rooms/gimun';
/* 🧭 명리학 전용 방 (2026-12-26 신설) — @명리대가(사주명리 지식 DB) 전용. 2026-12-27 @명리전문가 → @명리대가 개명. */
const MYEONGRI_ROOM = 'rooms/myeongri';
const ROOM_DEFS = {
  main:  { path:ROOM,       store:'messages',      files:'files',      ts:'newestTs',     badge:'#tabMainBadge',  roomName:'전체 비서실' },
  ax:    { path:AX_ROOM,    store:'axMessages',    files:'axFiles',    ts:'newestAxTs',   badge:'#tabAxBadge',    roomName:'AX 전용 방',
           expert:'@AX전문가', expertKey:'ax_expert', expertName:'AX전문가', expertEmoji:'🧠', placeholderNote:'보내면 @AX전문가가 1~2초 안에 답해요' },
  gimun: { path:GIMUN_ROOM, store:'gimunMessages', files:'gimunFiles', ts:'newestGimunTs',badge:'#tabGimunBadge', roomName:'기문둔갑 전용 방',
           expert:'@기문전문가', expertKey:'gimun_expert', expertName:'기문전문가', expertEmoji:'☯️', placeholderNote:'보내면 @기문전문가가 지식 DB 근거로 답해요' },
  myeongri:{ path:MYEONGRI_ROOM, store:'myeongriMessages', files:'myeongriFiles', ts:'newestMyeongriTs', badge:'#tabMyeongriBadge', roomName:'명리학 전용 방',
           expert:'@명리대가', expertKey:'myeongri_expert', expertName:'명리대가', expertEmoji:'🧭', placeholderNote:'보내면 @명리대가가 사주명리 지식 DB 근거로 답해요' },
};
const DEDICATED_ROOMS = ['ax','gimun','myeongri'];
const ROOM_TABS = {
  main: { id:'main', path:ROOM, hint:'@이름 으로 말 걸면 그 피클에게 업무가 갑니다',
          placeholder:'메시지를 입력하세요 (사진은 📎·드래그·Ctrl+V)',
          empty:'첫 메시지를 남겨 보세요. 예: <b>@이브</b> 오늘 할 일 정리해줘' },
  ax:   { id:'ax', path:AX_ROOM, hint:'AX 전환 질문 전용 · 보내면 @AX전문가가 1~2초 안에 답합니다',
          placeholder:'AX 전환 질문을 입력하세요 — 보내면 @AX전문가에게 전달돼요',
          empty:'아직 AX 전용 방에 글이 없어요. AX 전환 질문을 남겨 보세요 — <b>@AX전문가</b>가 근거 논문과 실제 케이스로 답합니다.' },
  gimun:{ id:'gimun', path:GIMUN_ROOM, hint:'☯️ 홍국기문명리·기문둔갑 전용 방 · 보내면 @기문전문가가 지식 DB 근거로 답합니다',
          placeholder:'기문둔갑·홍국기문명리 질문을 입력하세요 — 보내면 @기문전문가에게 전달돼요',
          empty:'아직 기문둔갑 전용 방에 글이 없어요. 홍국기문명리·기문둔갑 질문을 남겨 보세요 — <b>@기문전문가</b>가 교재·논문·사례 근거로 답합니다.' },
  myeongri:{ id:'myeongri', path:MYEONGRI_ROOM, hint:'🧭 사주명리 전용 방 · 보내면 @명리대가가 지식 DB 근거로 답합니다',
          placeholder:'사주명리 질문을 입력하세요 (천간·지지·십성·격국·용신·대운 등) — 보내면 @명리대가에게 전달돼요',
          empty:'아직 명리학 전용 방에 글이 없어요. 사주명리 질문을 남겨 보세요 — <b>@명리대가</b>가 전통 이론·학술 서지·가상 사례 근거로 답합니다.' },
};
const ROOM_PREF_KEY = 'pickle.office.room.v1';
/* 메시지를 남기면 함께 알릴 러버블 비서 웹훅 */
const HOOKS = [
  'https://ai-roundtable-studio.lovable.app/api/public/office-hook',
  'https://agent-on.lovable.app/api/public/office-hook',
];
/* 🧠 AX 전용 방 실시간 웹훅 (2026-12-16) — 보내면 1~2초 안에 @AX전문가가
   지식 DB(GitHub raw ax-data)로 근거 논문·케이스 답장을 r_<id>_ax_expert 키에 1회만 저장한다. 실패해도 5분 감시가 백업으로 답한다. */
const AX_HOOK = 'https://ai-roundtable-studio.lovable.app/api/public/ax-office-hook';

const NS = 'http://www.w3.org/2000/svg';

/* ---------- ☁️ 구글 드라이브 ---------- */
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const DRIVE_FILES_API  = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_SCOPE      = 'https://www.googleapis.com/auth/drive';
const DRIVE_FIELDS     = 'id,name,mimeType,size,webViewLink,thumbnailLink';
/* 액세스 토큰은 localStorage 에 둔다(v1 은 sessionStorage — 창을 닫으면 연결이 사라졌다) */
const DRIVE_TOKEN_KEY  = 'pickle.office.drive.token.v2';
const DRIVE_LAST_KEY   = 'pickle.office.drive.last.v1';   // 마지막으로 연결했던 계정(재연결 안내용)
const DRIVE_TARGET_KEY = 'pickle.office.uploadTarget.v1';
const LOCAL_TARGET     = 'local';
const DRIVE_ROOT_ID   = '1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk';   // 구글 드라이브 "피클 합동 비서실" 루트 폴더
const DRIVE_FOLDER_URL = (id) => `https://drive.google.com/drive/folders/${id}`;
const DRIVE_FILE_URL   = (id) => `https://drive.google.com/file/d/${id}/view`;
/* 로그인 없이 바로 내려받아지는 주소 (uc?export=download 는 바이러스 검사 경고 페이지가 뜬다) */
const DRIVE_DL_URL     = (id) => `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
const DRIVE_THUMB_URL  = (id, w) => `https://drive.google.com/thumbnail?id=${id}&sz=w${w || 512}`;

/* ---------- ☁️ Apps Script 중계 (2026-11-30) ----------
   구글 액세스 토큰 수명이 1시간이라 연결이 계속 끊기던 문제를 없애기 위해,
   드라이브 폴더 생성·업로드는 Apps Script 웹앱(DRIVE_PROXY_URL)이
   infoattack52@gmail.com 계정 권한으로 대신 처리한다.
   브라우저는 Firebase 로그인 사용자의 ID 토큰(SDK 가 자동 갱신)만 보내고,
   웹앱이 그 토큰을 구글 서버에서 검증해 이메일이 일치할 때만 처리한다.
   → 로그인만 되어 있으면 팝업·재연결 없이 언제나 업로드 가능.
     중계 상한(DRIVE_PROXY_MAX)을 넘는 큰 파일만 기존 OAuth 경로로 보낸다. */
const DRIVE_PROXY_URL  = 'https://script.google.com/macros/s/AKfycbwxgcXblLJFzLQ2Mon2hFKZe5eS2SJTzoQt5iQIN388XnGxqr8zZtnH4jRO7xVhYX7m/exec';  // Apps Script 웹앱 /exec 주소 (2026-12-01 배포 · 2026-12-18 v8 에 telegram 액션 추가)
/* 📲 텔레그램 실시간 알림 (2026-12-18) — 글을 저장한 직후 같은 중계 웹앱의 action:'telegram' 으로 넘긴다.
   봇 토큰은 웹앱(Apps Script) 스크립트 속성에만 있고 이 공개 코드에는 없다(브라우저가 직접 부르면 CORS·토큰 노출).
   응답은 기다리지 않는다(fire-and-forget) — 실패해도 채팅은 정상이고 5분 감시가 백업으로 알린다. */
const TELEGRAM_HOOK = DRIVE_PROXY_URL;
function notifyTelegram(msg){
  if (!TELEGRAM_HOOK || !msg) return;
  driveIdToken(false).then(token => {
    if (!token) return;
    return fetch(TELEGRAM_HOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   /* 프리플라이트 없는 단순 요청 */
      body: JSON.stringify({ action: 'telegram', idToken: token, id: msg.id, room: msg.room, from: msg.from, name: msg.name, text: msg.text }),
      redirect: 'follow',
    });
  }).catch(() => {});
}
const DRIVE_PROXY_MAX  = 25 * 1024 * 1024;   // 중계 업로드 상한(원본 바이트)
let driveProxyState = 'unknown';             // unknown | ok | error
let driveProxyError = '';

/* 첨부 제한 (2026-12-01: 웹 파일함 1.5MB → 5MB, 전체 첨부 100MB)
   Firebase RTDB 는 한 노드(여기서는 messages/<id>) 10MB 안팎까지만 쓸 수 있고
   base64 로 넣으면 원본의 약 1.34배가 된다 → 5MB 원본 ≈ 6.7MB 로 안전한 상한.
   5MB 를 넘는 파일은 DB 에 넣지 않고 ☁️ 구글 드라이브(resumable)로 보낸다 — 100MB 까지. */
const MAX_FILE_BYTES    = 5 * 1024 * 1024;    // DB 직접 저장 한도
const MAX_FILE_MB       = Math.round(MAX_FILE_BYTES / (1024 * 1024));  // 안내 문구용
const MAX_UPLOAD_BYTES  = 100 * 1024 * 1024;  // 첨부 1개 최대(드라이브 경유)
const MAX_UPLOAD_MB     = Math.round(MAX_UPLOAD_BYTES / (1024 * 1024));
const MAX_MSG_TOTAL_BYTES = 6 * 1024 * 1024;  // 한 메시지 DB 저장분 합계 6MB(≈8MB base64)
const MAX_IMAGE_SIDE    = 1920;               // 사진 장변
const IMAGE_QUALITY     = 0.82;               // JPEG/WebP 품질
const MAX_ATTACHMENTS   = 6;
const MAX_CHAT_MESSAGES = 200;
const STALE_MS          = 15 * 60 * 1000;     // 15분 넘으면 자리 비움

/* ---------- 기본 정체성 ---------- */
const IDENTITIES = {
  owner:     { id:'owner',     name:'이광호', handle:'@이광호',       emoji:'🧑‍💼', color:'#ffd6a5', role:'사장님',        room:'desk' },
  evve:      { id:'evve',      name:'이브',   handle:'@이브',         emoji:'🌷',  color:'#c9a7eb', role:'대표 비서',     room:'lounge' },
  workphone: { id:'workphone', name:'업무폰', handle:'@leegwangho82', emoji:'📱',  color:'#8ecae6', role:'업무 전용 피클', room:'desk' },
};

/* ---------- 방(room)별 캐릭터 자리 ---------- */
const ROOM_NAMES = { meeting:'회의실', desk:'작업실', lounge:'라운지', cafe:'카페' };

/* 캐릭터가 돌아다닐 수 있는 구역 경계 (viewBox 720x400 기준) */
const ROOM_BOUNDS = {
  meeting: { x1: 52,  y1: 96,  x2: 246, y2: 160 },
  desk:    { x1: 316, y1: 104, x2: 646, y2: 164 },
  lounge:  { x1: 72,  y1: 282, x2: 300, y2: 340 },
  cafe:    { x1: 432, y1: 282, x2: 656, y2: 340 },
};
const SLOTS = {
  meeting: [ {x:70,y:100}, {x:156,y:100}, {x:240,y:100}, {x:70,y:158}, {x:156,y:158}, {x:240,y:158} ],
  desk:    [ {x:330,y:118}, {x:420,y:118}, {x:510,y:118}, {x:600,y:118}, {x:330,y:158}, {x:420,y:158}, {x:510,y:158}, {x:600,y:158} ],
  lounge:  [ {x:98,y:292}, {x:182,y:292}, {x:266,y:292}, {x:98,y:336}, {x:182,y:336}, {x:266,y:336} ],
  cafe:    [ {x:454,y:292}, {x:538,y:292}, {x:622,y:292}, {x:454,y:336}, {x:538,y:336}, {x:622,y:336} ],
};

/* 구역 판정 키워드 — 회의실은 진짜 회의할 때만, 카페는 쉬는 비서만 */
const RX = {
  meeting: /회의|토론|협의|의견|라운드\s*테이블|브레인\s*스토밍|아젠다|meeting|회의실/,
  desk:    /작업|업무|근무|수집|빌드|저장|분석|조사|리서치|작성|정리|검토|번역|코딩|보고서|업로드|발행|응모|배포|진행|처리|측정|대조|working|work|busy/i,
  wait:    /대기|기다리|idle|waiting|초대\s*대기|지시\s*대기|명령\s*대기/i,
  rest:    /휴식|쉬는|쉬고|쉼|식사|점심|저녁|커피|간식|티타임|퇴근|자리\s*비움|외출|오프라인|offline|resting|break|lunch|coffee|away/i,
};

/* ---------- ⚙️ 설정 ---------- */
const SETTINGS_KEY = 'pickle.office.settings.v1';
const DEFAULT_SETTINGS = {
  font: 15,            // 12 ~ 20px
  bubble: 1,           // 0.8 ~ 1.5
  bubbleMode: 'always',// always | work | off
  usageShow: true,     // 말풍선에 남은 사용량 표시
  move: true,
  speed: 'normal',     // slow | normal | fast
  autoScroll: true,
  mapHeight: 'auto',   // auto | compact | large
  sound: false,
};
const MAP_HEIGHT = { auto: 'none', compact: '320px', large: 'none' };
const SPEED_FACTOR = { slow: 0.55, normal: 1, fast: 1.9 };
let settings = { ...DEFAULT_SETTINGS };

/* ---------- 상태 ---------- */
const state = {
  members: {},
  messages: {},
  axMessages: {},       // rooms/ax/messages — 🧠 AX 전용 방
  gimunMessages: {},    // rooms/gimun/messages — ☯️ 기문둔갑 전용 방
  myeongriMessages: {}, // rooms/myeongri/messages — 🧭 명리학 전용 방
  tasks: {},
  runtime: {},          // agents/{id}/runtime — 3단계 S1: 사용량·부하 (없으면 members.remainingUsage 폴백)
  handoffs: {},         // handoffs — 3단계 S1: 인계 계약 레지스트리(+ _meta 정책·폴링 합의)
  files: {},            // DB 파일함에서 직접 읽어 온 것 (지연 로딩)
  axFiles: {},          // rooms/ax/files — AX 전용 방 첨부
  gimunFiles: {},       // rooms/gimun/files — 기문둔갑 전용 방 첨부
  myeongriFiles: {},    // rooms/myeongri/files — 명리학 전용 방 첨부
  drive: {},            // rooms/main/drive — 구글 드라이브 폴더 트리
  lastMsgByHandle: {},
  newestTs: 0,
  newestAxTs: 0,
  newestGimunTs: 0,
  newestMyeongriTs: 0,
};
let activeRoom = 'main';               // 지금 보고 있는 방 탭: 'main' | 'ax' | 'gimun' | 'myeongri'
const roomUnread = { main: 0, ax: 0, gimun: 0, myeongri: 0 }; // 다른 방에 새 글이 오면 탭에 뱃지로 표시
/* ☁️ 드라이브 액세스 토큰 (localStorage 보관 · 로그아웃하면 흔적까지 삭제) */
let driveAuth = { token:'', exp:0, email:'', last:0 };
let uploadTargetId = LOCAL_TARGET;
let me = { ...IDENTITIES.owner };
let selectedId = null;
let streaming = false;
let pollTimer = null;
let retryTimer = null;
let loadedOnce = false;
let lastFullLoad = 0;
let fileFilter = 'all';
let sending = false;
let staged = [];               // 전송 대기 첨부
const knownMsgIds = new Set(); // 알림음용
const lastChatCountByRoom = { main: 0, ax: 0, gimun: 0, myeongri: 0 };

/* ---------- 유틸 ---------- */
const $  = (s, r=document) => r.querySelector(s);
const $$ = (s, r=document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/* ---------- 안전한 주소 (H-3: DB·바깥에서 온 URL 의 스킴 검증) ----------
   esc() 는 따옴표만 막고 javascript: 같은 스킴은 그대로 남는다.
   href·src 에 들어가는 모든 외부/DB 주소는 여기를 거쳐 https·http·blob·상대경로만 통과시키고,
   data: 는 첨부 원본(사진·문서)을 그대로 쓰는 구조라 스크립트가 될 수 있는 형식만 막는다. */
const SAFE_SCHEMES = ['http', 'https', 'blob'];
const UNSAFE_DATA = /^data:(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|application\/ecmascript|application\/x-shockwave-flash)/i;
function safeUrl(raw, fallback){
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return fallback || '';
  if (/[\u0000-\u001F\u007F]/.test(s)) return fallback || '';      // 개행·탭으로 스킴을 감추는 우회 차단
  const m = /^([a-z][a-z0-9+.\-]*):/i.exec(s);
  if (!m) return s;                                                // 상대 경로·#앵커
  const scheme = m[1].toLowerCase();
  if (scheme === 'data') return UNSAFE_DATA.test(s) ? (fallback || '') : s;
  return SAFE_SCHEMES.includes(scheme) ? s : (fallback || '');
}
const safeColor = (c, fb) => (/^#[0-9a-f]{3,8}$/i.test(String(c == null ? '' : c).trim()) ? String(c).trim() : (fb || '#e5dcec'));
const safeDriveId = (id) => (/^[A-Za-z0-9_-]{8,}$/.test(String(id == null ? '' : id).trim()) ? String(id).trim() : '');
const rand  = (a, b) => a + Math.random() * (b - a);
const timeOf = (ts) => { if (!ts) return ''; const d = new Date(Number(ts)); return isNaN(d) ? '' : d.toLocaleTimeString('ko-KR', {hour:'2-digit', minute:'2-digit'}); };
function hashOf(str){ let h = 0; for (const ch of String(str||'')) h = (h * 31 + ch.codePointAt(0)) % 100000; return h; }
function fmtSize(bytes){
  const n = Number(bytes) || 0;
  if (!n) return '';
  if (n < 1024) return n + 'B';
  if (n < 1024*1024) return (n/1024).toFixed(n < 10240 ? 1 : 0) + 'KB';
  return (n/1024/1024).toFixed(1) + 'MB';
}
function fmtAgo(ts){
  if (!ts) return '';
  const d = Date.now() - Number(ts);
  if (d < 0 || isNaN(d)) return '';
  if (d < 60*1000) return '방금';
  if (d < 60*60*1000) return Math.floor(d/60000) + '분 전';
  if (d < 24*60*60*1000) return Math.floor(d/3600000) + '시간 전';
  return Math.floor(d/86400000) + '일 전';
}
function fmtDate(ts){ if (!ts) return ''; const d = new Date(Number(ts)); return isNaN(d) ? '' : d.toLocaleString('ko-KR', {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'}); }

function toast(msg){
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.hidden = false;
  clearTimeout(t._t); t._t = setTimeout(() => { t.hidden = true; }, 2400);
}

function setConn(kind){
  const el = $('#conn'); if (!el) return;
  el.classList.remove('is-live','is-poll','is-off');
  el.classList.add(kind === 'live' ? 'is-live' : kind === 'poll' ? 'is-poll' : 'is-off');
  el.querySelector('b').textContent =
    kind === 'live' ? '실시간 연결' : kind === 'poll' ? '동기화 중' : '연결 끊김';
}

/* ---------- 알림음 ---------- */
let audioCtx = null;
function armSound(){
  if (audioCtx) return;
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = new Ctx();
    soundArmed = true;
  }catch(e){ /* 무시 */ }
}
function beep(kind){
  if (!settings.sound) return;
  if (!audioCtx) return;
  try{
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime;
    const notes = kind === 'file' ? [660, 880] : [880, 1174];
    notes.forEach((f, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + i * 0.09);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.09 + 0.16);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t0 + i * 0.09); o.stop(t0 + i * 0.09 + 0.18);
    });
  }catch(e){ /* 무시 */ }
}

/* ---------- REST ---------- */
/* 요청 주소에 Firebase ID 토큰을 붙인다 (2차 보안 패치 — RTDB 규칙 잠금 준비)
   토큰이 없으면(로그인 전·SDK 미로드) 예전과 똑같이 인증 없이 보낸다.
   → 규칙을 닫기 전에는 지금처럼 동작하고, 규칙을 닫으면 자동으로 인증 요청이 된다. */
function authUrl(url, token){
  if (!token) return url;
  return url + (url.includes('?') ? '&' : '?') + 'auth=' + encodeURIComponent(token);
}

/* REST — 오류 원문(경로·상태)은 콘솔로만 남기고 화면에는 짧은 문구를 준다 (L-2) */
async function http(method, path, body, retried){
  const opt = { method, cache:'no-store' };
  if (body !== undefined){
    opt.headers = { 'Content-Type':'application/json' };
    opt.body = JSON.stringify(body);
  }
  const plain = `${DB}/${path}${String(path).includes('.json') ? '' : '.json'}`;
  const token = await driveIdToken(false);
  const url = authUrl(plain, token);
  const res = await fetch(url, opt);
  /* 토큰이 만료·무효(401/403)면 새 토큰으로 한 번만 다시 시도 */
  if ((res.status === 401 || res.status === 403) && !retried){
    const fresh = await driveIdToken(true);
    if (fresh && fresh !== token) return http(method, path, body, true);
  }
  if (!res.ok){
    console.error(`[db] ${method} ${path} → HTTP ${res.status}`);
    const err = new Error(res.status === 401 || res.status === 403
      ? '비서실 데이터에 접근할 권한이 없어요'
      : '비서실 데이터를 불러오지 못했어요 — 잠시 뒤 다시 시도해 주세요');
    err.status = res.status;
    throw err;
  }
  return res.json().catch(() => null);
}
const apiPut    = (p, d) => http('PUT', p, d);
const apiPatch  = (p, d) => http('PATCH', p, d);
const apiDelete = (p)    => http('DELETE', p);
function roomPath(room){ return (ROOM_DEFS[room] || ROOM_DEFS.main).path; }
function messagesOf(room){ return state[(ROOM_DEFS[room] || ROOM_DEFS.main).store]; }
function filesOfRoom(room){ return state[(ROOM_DEFS[room] || ROOM_DEFS.main).files]; }
function isDedicated(room){ return DEDICATED_ROOMS.includes(room); }
function allMessagesList(){
  return [...Object.values(state.messages), ...Object.values(state.axMessages), ...Object.values(state.gimunMessages), ...Object.values(state.myeongriMessages)];
}
function roomMsgQuery(room){ return `${roomPath(room)}/messages.json?orderBy=%22ts%22&limitToLast=${MAX_CHAT_MESSAGES}`; }
function findMessage(id){ return state.messages[id] || state.axMessages[id] || state.gimunMessages[id] || state.myeongriMessages[id] || null; }
const MSG_QUERY = roomMsgQuery('main');

/* ---------- 데이터 로드 ---------- */
function normalizeMap(obj){
  if (!obj || typeof obj !== 'object') return {};
  return obj;
}
function indexMessages(){
  const all = allMessagesList();
  const byHandle = {};
  all.forEach(m => {
    if (!m || !m.from) return;
    const cur = byHandle[m.from];
    if (!cur || (Number(m.ts) || 0) > (Number(cur.ts) || 0)) byHandle[m.from] = m;
  });
  state.lastMsgByHandle = byHandle;
  let newest = 0, newestAx = 0, newestGimun = 0, newestMyeongri = 0;
  Object.values(state.messages).forEach(m => { const t = Number(m.ts) || 0; if (t > newest) newest = t; });
  Object.values(state.axMessages).forEach(m => { const t = Number(m.ts) || 0; if (t > newestAx) newestAx = t; });
  Object.values(state.gimunMessages).forEach(m => { const t = Number(m.ts) || 0; if (t > newestGimun) newestGimun = t; });
  Object.values(state.myeongriMessages).forEach(m => { const t = Number(m.ts) || 0; if (t > newestMyeongri) newestMyeongri = t; });
  state.newestTs = newest;
  state.newestAxTs = newestAx;
  state.newestGimunTs = newestGimun;
  state.newestMyeongriTs = newestMyeongri;
}

async function loadAll(opts = {}){
  try{
    const jobs = [http('GET','members'), http('GET', roomMsgQuery('main')), http('GET', roomMsgQuery('ax')), http('GET', roomMsgQuery('gimun')), http('GET', roomMsgQuery('myeongri')), http('GET', `${ROOM}/tasks`), http('GET', `${ROOM}/drive`), http('GET','agents'), http('GET','handoffs')];
    const [members, messages, axMessages, gimunMessages, myeongriMessages, tasks, drive, agents, handoffs] = await Promise.all(jobs);
    state.members    = normalizeMap(members);
    state.messages   = normalizeMap(messages);
    state.axMessages = normalizeMap(axMessages);
    state.gimunMessages = normalizeMap(gimunMessages);
    state.myeongriMessages = normalizeMap(myeongriMessages);
    state.tasks      = normalizeMap(tasks);
    state.drive      = normalizeMap(drive);
    state.runtime    = normalizeMap(agents);
    state.handoffs   = normalizeMap(handoffs);
    indexMessages();
    loadedOnce = true;
    lastFullLoad = Date.now();
    renderAll();
    if (!opts.quiet) maybeNotify();
  }catch(err){
    console.warn('[load]', err);
    if (!streaming) setConn('off');
  }
}
async function loadMembers(){
  try{
    state.members = normalizeMap(await http('GET','members'));
    renderPeople(); renderStrip(); renderMentionBar(); renderPersonDetail(); renderOwnerSelects();
  }catch(e){ console.warn('[members]', e); }
}
async function loadTasks(){
  try{
    state.tasks = normalizeMap(await http('GET', `${ROOM}/tasks`));
    renderBoard();
  }catch(e){ console.warn('[tasks]', e); }
}
async function loadStep3(){
  try{
    const [agents, handoffs] = await Promise.all([http('GET','agents'), http('GET','handoffs')]);
    state.runtime = normalizeMap(agents);
    state.handoffs = normalizeMap(handoffs);
    renderBoard(); renderPersonDetail();
  }catch(e){ console.warn('[step3]', e); }
}
async function loadMessages(room = 'main'){
  const key = (ROOM_DEFS[room] || ROOM_DEFS.main).store;
  try{
    state[key] = normalizeMap(await http('GET', roomMsgQuery(room)));
    indexMessages();
    renderChat(); renderPeople(); renderStrip(); renderPersonDetail(); renderFileBox();
    if (isDedicated(room)) syncRoomTabs();
    maybeNotify();
  }catch(e){ console.warn('[messages]', e); }
}
async function loadDriveTree(announce){
  try{
    state.drive = normalizeMap(await http('GET', `${ROOM}/drive`));
    renderDriveBox(); renderUploadTargets();
    if (announce) toast(driveProjects().length ? '드라이브 폴더를 새로 불러왔어요' : '아직 드라이브 폴더 정보가 없어요');
  }catch(e){ console.warn('[drive]', e); }
}

/* ---------- 실시간 스트림 (SSE) ---------- */
const pending = { members:false, tasks:false, sns:false };
let pendingTimer = null;
function flushPending(){
  pendingTimer = null;
  if (pending.members){ pending.members = false; loadMembers(); }
  if (pending.tasks){ pending.tasks = false; loadTasks(); }
  if (pending.sns){ pending.sns = false; loadSnsHub({ quiet:true }); }
}
function queue(kind){
  pending[kind] = true;
  if (!pendingTimer) pendingTimer = setTimeout(flushPending, 200);
}

function handleStreamEvent(ev, payload){
  if (ev === 'keep-alive' || ev === 'auth_revoked') return;
  const path = payload && typeof payload.path === 'string' ? payload.path : '';
  const data = payload ? payload.data : null;

  if (!path || path === '/'){                    // 최초 접속 · 재접속 시 전체 동기화
    if (!loadedOnce || Date.now() - lastFullLoad > 120000) loadAll({ quiet:true });
    return;
  }
  if (path === '/members'){ queue('members'); return; }
  let m = path.match(/^\/members\/([^/]+)$/);
  if (m){
    const id = m[1];
    if (ev === 'cancel' || data === null) delete state.members[id];
    else state.members[id] = { ...(state.members[id] || {}), ...data };
    renderPeople(); renderStrip(); renderMentionBar(); renderPersonDetail(); renderOwnerSelects();
    return;
  }
  if (path === '/rooms/main/messages'){ loadMessages('main'); return; }
  if (path === '/rooms/ax/messages'){ loadMessages('ax'); return; }
  if (path === '/rooms/gimun/messages'){ loadMessages('gimun'); return; }
  if (path === '/rooms/myeongri/messages'){ loadMessages('myeongri'); return; }
  m = path.match(/^\/rooms\/(main|ax|gimun|myeongri)\/messages\/([^/]+)$/);
  if (m){
    const room = m[1];
    const id = m[2];
    const store = messagesOf(room);
    const before = Object.keys(store).length;
    if (ev === 'cancel' || data === null) delete store[id];
    else store[id] = { ...(store[id] || {}), ...data };
    indexMessages();
    renderChat(); renderPeople(); renderStrip(); renderPersonDetail(); renderFileBox();
    if (isDedicated(room)) syncRoomTabs();
    if (Object.keys(store).length !== before){
      if (room !== activeRoom) bumpRoomUnread(room, 1);
      maybeNotify();
    }
    return;
  }
  if (path === '/rooms/main/tasks' || /^\/rooms\/main\/tasks\/[^/]+$/.test(path)){
    const t = path.match(/^\/rooms\/main\/tasks\/([^/]+)$/);
    if (t){
      const id = t[1];
      if (ev === 'cancel' || data === null) delete state.tasks[id];
      else state.tasks[id] = { ...(state.tasks[id] || {}), ...data };
      renderBoard();
    } else queue('tasks');
    return;
  }
  if (path.startsWith('/rooms/main/drive')){
    loadDriveTree();
    return;
  }
  if (path === '/agents' || /^\/agents\/[^/]+\/runtime$/.test(path) || path === '/handoffs' || path.startsWith('/handoffs/')){
    loadStep3();
    return;
  }
  if (path === '/rooms/ax/files'){
    state.axFilesStale = true;
    return;
  }
  m = path.match(/^\/rooms\/ax\/files\/([^/]+)$/);
  if (m && (data === null || typeof data === 'object')){
    const id = m[1];
    if (ev === 'cancel' || data === null) delete state.axFiles[id];
    else state.axFiles[id] = { ...(state.axFiles[id] || {}), ...data, id };
    renderFileBox();
    return;
  }
  if (path === '/rooms/gimun/files'){
    state.gimunFilesStale = true;
    return;
  }
  m = path.match(/^\/rooms\/gimun\/files\/([^/]+)$/);
  if (m && (data === null || typeof data === 'object')){
    const id = m[1];
    if (ev === 'cancel' || data === null) delete state.gimunFiles[id];
    else state.gimunFiles[id] = { ...(state.gimunFiles[id] || {}), ...data, id };
    renderFileBox();
    return;
  }
  if (path === '/rooms/myeongri/files'){
    state.myeongriFilesStale = true;
    return;
  }
  m = path.match(/^\/rooms\/myeongri\/files\/([^/]+)$/);
  if (m && (data === null || typeof data === 'object')){
    const id = m[1];
    if (ev === 'cancel' || data === null) delete state.myeongriFiles[id];
    else state.myeongriFiles[id] = { ...(state.myeongriFiles[id] || {}), ...data, id };
    renderFileBox();
    return;
  }
  if (path === '/rooms/main/files'){
    state.filesStale = true;
    return;
  }
  m = path.match(/^\/rooms\/main\/files\/([^/]+)$/);
  if (m && (data === null || typeof data === 'object')){
    // 파일함은 지연 로딩이지만, 새로 생긴 파일 한 건은 메타만 바로 합쳐 실시간으로 보여 준다
    const id = m[1];
    if (ev === 'cancel' || data === null){
      delete state.files[id];
    } else {
      const prev = state.files[id] || {};
      state.files[id] = { ...prev, ...data, id: prev.id || id };
    }
    renderFileBox();
    return;
  }
  if (path.startsWith('/rooms/main/files')){
    state.filesStale = true;
    return;
  }
  if (path === '/sns_hub' || path.startsWith('/sns_hub/')){ queue('sns'); return; }
  // 그 밖의 경로(규칙·설정 등) → 가볍게 무시
}

async function openStream(){
  if (streaming) return;
  streaming = true;
  /* 스트림도 인증 요청 — 토큰은 연결할 때마다 새로 받아 만료된 토큰으로 붙지 않게 한다 */
  const streamUrl = authUrl(`${DB}/.json`, await driveIdToken(false));
  fetch(streamUrl, { headers:{ Accept:'text/event-stream' }, cache:'no-store' })
    .then(async res => {
      if (!res.ok || !res.body) throw new Error('stream HTTP ' + res.status);
      setConn('live');
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;){
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream:true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0){
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let ev = 'put', dataLine = '';
          chunk.split('\n').forEach(line => {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
          });
          if (!dataLine) continue;
          let payload = null;
          try{ payload = JSON.parse(dataLine); }catch(e){ payload = null; }
          if (payload === null && ev !== 'keep-alive') { loadAll({ quiet:true }); continue; }
          try{ handleStreamEvent(ev, payload); }catch(e){ console.warn('[event]', e); }
        }
      }
      throw new Error('stream closed');
    })
    .catch(err => {
      streaming = false;
      console.warn('[stream]', err);
      setConn('poll');
      startPolling();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { stopPolling(); openStream(); }, 30000);
    });
}

function startPolling(){
  if (pollTimer) return;
  pollTimer = setInterval(pollTick, 5000);
}
function stopPolling(){
  if (pollTimer){ clearInterval(pollTimer); pollTimer = null; }
}
async function pollTick(){
  if (streaming) { stopPolling(); return; }
  /* SSE 가 끊겨 폴링으로 떨어졌을 때도 발행 허브는 30초마다 조용히 맞춘다 (실패해도 다른 폴링에 영향 없음) */
  if (Date.now() - snsHubState.lastLoadAt > 30000) loadSnsHub({ quiet:true });
  try{
    const [members, tasks, head, headAx, headGimun, headMyeongri, agents, handoffs] = await Promise.all([
      http('GET','members'),
      http('GET', `${ROOM}/tasks`),
      http('GET', `${ROOM}/messages.json?orderBy=%22ts%22&limitToLast=1`),
      http('GET', `${AX_ROOM}/messages.json?orderBy=%22ts%22&limitToLast=1`),
      http('GET', `${GIMUN_ROOM}/messages.json?orderBy=%22ts%22&limitToLast=1`),
      http('GET', `${MYEONGRI_ROOM}/messages.json?orderBy=%22ts%22&limitToLast=1`),
      http('GET','agents'),
      http('GET','handoffs'),
    ]);
    state.members = normalizeMap(members);
    state.tasks = normalizeMap(tasks);
    state.runtime = normalizeMap(agents);
    state.handoffs = normalizeMap(handoffs);
    const newestOf = (o) => { const arr = o ? Object.values(o) : []; return arr.length ? (Number(arr[0].ts) || 0) : 0; };
    const newest = newestOf(head);
    const newestAx = newestOf(headAx);
    const newestGimun = newestOf(headGimun);
    const newestMyeongri = newestOf(headMyeongri);
    const mainChanged = newest !== state.newestTs;
    const axChanged = newestAx !== state.newestAxTs;
    const gimunChanged = newestGimun !== state.newestGimunTs;
    const myeongriChanged = newestMyeongri !== state.newestMyeongriTs;
    if (mainChanged || axChanged || gimunChanged || myeongriChanged || !loadedOnce){
      if (mainChanged || !loadedOnce) state.messages = normalizeMap(await http('GET', roomMsgQuery('main')));
      if (axChanged || !loadedOnce) state.axMessages = normalizeMap(await http('GET', roomMsgQuery('ax')));
      if (gimunChanged || !loadedOnce) state.gimunMessages = normalizeMap(await http('GET', roomMsgQuery('gimun')));
      if (myeongriChanged || !loadedOnce) state.myeongriMessages = normalizeMap(await http('GET', roomMsgQuery('myeongri')));
      indexMessages();
      loadedOnce = true;
      renderAll();
      if (axChanged && activeRoom !== 'ax') bumpRoomUnread('ax', 1);
      if (gimunChanged && activeRoom !== 'gimun') bumpRoomUnread('gimun', 1);
      if (myeongriChanged && activeRoom !== 'myeongri') bumpRoomUnread('myeongri', 1);
      maybeNotify();
      return;
    }
    renderPeople(); renderStrip(); renderMentionBar(); renderPersonDetail(); renderBoard(); renderOwnerSelects();
  }catch(e){ setConn('off'); }
}

function maybeNotify(){
  if (!knownMsgIds.size){ // 첫 렌더는 알림 없음
    Object.keys(state.messages).forEach(id => knownMsgIds.add(id));
    Object.keys(state.axMessages).forEach(id => knownMsgIds.add(id));
    Object.keys(state.gimunMessages).forEach(id => knownMsgIds.add(id));
    Object.keys(state.myeongriMessages).forEach(id => knownMsgIds.add(id));
    return;
  }
  let fresh = 0, freshFile = false;
  [...Object.entries(state.messages), ...Object.entries(state.axMessages), ...Object.entries(state.gimunMessages), ...Object.entries(state.myeongriMessages)].forEach(([id, m]) => {
    if (knownMsgIds.has(id)) return;
    knownMsgIds.add(id);
    if (!m || m.from === me.handle) return;
    fresh++;
    if (attachmentsOf(m).length) freshFile = true;
  });
  if (fresh) beep(freshFile ? 'file' : 'msg');
}

/* ---------- 멤버 유틸 ---------- */
function memberList(){
  return Object.entries(state.members)
    .map(([id, m]) => ({ id, ...m }))
    .filter(m => m && (m.name || m.handle));
}
function memberByHandle(handle){
  return memberList().find(m => m.handle === handle) || null;
}

/* ---------- @호출 칩 (2026-12-01: 고정 3개 → 등록된 멤버 전부) ----------
   멘션은 메시지 글자에서 /@([가-힣A-Za-z0-9_]{1,20})/ 로 읽히고,
   업무 담당자는 memberByHandle('@'+토큰) 으로 찾는다.
   → 칩은 반드시 '실제 handle'(있으면)을 넣어야 그 피클에게 업무가 간다. */
const MENTION_TOKEN_RX = /^@[가-힣A-Za-z0-9_]{1,20}$/;
const MENTION_FIRST = { evve: 0, workphone: 1 };   // 늘 먼저 쓰는 두 명

function mentionToken(m){
  if (!m) return '';
  const handle = String(m.handle || '').trim();
  const name = String(m.name || '').trim();
  if (MENTION_TOKEN_RX.test(handle)) return handle;
  if (MENTION_TOKEN_RX.test('@' + name) && name) return '@' + name;
  return handle || (name ? '@' + name.replace(/\s+/g, '') : '');
}

function renderMentionBar(){
  const bar = $('#mentionBar');
  if (!bar) return;
  let items = memberList()
    .map(m => ({ m, token: mentionToken(m) }))
    .filter(x => x.token);
  /* 🧠 AX 전용 방 · ☯️ 기문둔갑 전용 방: 호출 칩을 담당 전문가 하나로 좁혀 방이 깔끔하게 보이게 한다 */
  if (isDedicated(activeRoom)){
    const rd = ROOM_DEFS[activeRoom];
    const who = items.find(x => String(x.m.handle || '') === rd.expert || x.m.id === rd.expertKey);
    const fallbackId = rd.expertKey || (activeRoom === 'ax' ? 'ax_expert' : 'gimun_expert');
    items = who ? [who] : [{ m: { id:fallbackId, name:rd.expertName, handle:rd.expert, emoji:rd.expertEmoji }, token:rd.expert }];
  }
  items.sort((a, b) => {
    const pa = a.m.id in MENTION_FIRST ? MENTION_FIRST[a.m.id] : 9;
    const pb = b.m.id in MENTION_FIRST ? MENTION_FIRST[b.m.id] : 9;
    if (pa !== pb) return pa - pb;
    return String(a.m.name || '').localeCompare(String(b.m.name || ''), 'ko');
  });

  /* 멤버 목록·이름이 그대로면 다시 그리지 않는다(깜박임·깊은 스크롤 초기화 방지) */
  const sig = activeRoom + '|' + items.map(x => `${x.m.id}:${x.token}:${x.m.emoji || ''}:${x.m.name || ''}`).join('|');
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;

  const chips = items.map(({ m, token }) => {
    const name = String(m.name || m.handle || '').trim();
    const handle = String(m.handle || '').trim();
    /* 이름과 다른 핸들(예: 재현 → @leegwangho82)만 옆에 작게 보여 준다 */
    const sub = (handle && handle !== '@' + name.replace(/\s+/g, ''))
      ? ` <span class="chip-sub">${esc(handle)}</span>` : '';
    const label = `${m.emoji ? m.emoji + ' ' : ''}${name || token}`;
    return `<button type="button" class="chip" data-mention="${esc(token)}" title="${esc(`${name} ${token}`.trim())}">${esc(label)}${sub}</button>`;
  }).join('');

  bar.innerHTML = isDedicated(activeRoom)
    ? chips + `<span class="chip-note">${esc(ROOM_DEFS[activeRoom].placeholderNote)}</span>`
    : chips + `<button type="button" class="chip chip-all" data-mention="@전체" title="전체에게">📢 @전체</button>`;
}

async function touchPresence(){
  if (!me || !me.id) return;
  const cur = state.members[me.id] || {};
  try{
    await apiPatch(`members/${me.id}`, {
      name: me.name, handle: me.handle, emoji: me.emoji, color: me.color, role: me.role,
      room: cur.room || me.room || 'desk',
      status: cur.statusText ? cur.status : '접속 중',
      lastSeen: Date.now(),
    });
  }catch(err){ console.warn('[presence]', err); }
}

/* =========================================================
   오피스 맵 — 구역 자동 이동 · 걷기 · 말풍선
   ========================================================= */
const mapLayer = { people:null, bubbles:null, nodes:new Map(), raf:null, last:0 };

function initMap(){
  mapLayer.people = $('#peopleLayer');
  mapLayer.bubbles = $('#bubbleLayer');
  /* 미니맵이 어떤 이유로 실패해도 지도·채팅은 그대로 돌아가게 감싼다 */
  try{ initMiniMap(); }catch(e){ console.warn('[minimap] 초기화 실패', e); }
}

/* =========================================================
   🗺️ 미니맵 — 4개 구역 + 멤버 점 (오피스맵 코너 오버레이)
   · 점 위치는 2D SVG 좌표(720x400)를 그대로 %로 옮긴다 → 3D·2D 모두 같은 위치
   · 구역/멤버를 누르면 3D 카메라가 그쪽으로 부드럽게 이동, 2D는 구역 카드를 연다
   ========================================================= */
const MM_KEY = 'pickle.office.minimap.v1';
let mmOpen = true;         // 펼침 여부
let mmTouched = false;     // 사용자가 직접 접고 편 적이 있는지
let mmRoomFocus = null;    // 2D에서 열어 둔 구역 카드

function mmRenderOpen(){
  const root = $('#miniMap');
  if (!root) return;
  root.setAttribute('data-open', mmOpen ? '1' : '0');
  const btn = $('#miniMapToggle');
  if (btn){
    btn.setAttribute('aria-expanded', mmOpen ? 'true' : 'false');
    btn.title = mmOpen ? '미니맵 접기' : '미니맵 펼치기';
  }
  if (!mmOpen) mmHideTip();
}

function mmSavePref(){
  try{ localStorage.setItem(MM_KEY, mmOpen ? '1' : '0'); }catch(e){}
}

function initMiniMap(){
  const root = $('#miniMap');
  if (!root) return;
  let stored = null;
  try{ stored = localStorage.getItem(MM_KEY); }catch(e){}
  if (stored === '1' || stored === '0'){ mmOpen = stored === '1'; mmTouched = true; }
  else mmOpen = window.innerWidth > 560;   // 폰·폴더블 커버는 접힌 채로 시작해 맵을 가리지 않는다
  mmRenderOpen();

  $('#miniMapToggle')?.addEventListener('click', () => {
    mmOpen = !mmOpen; mmTouched = true;
    mmRenderOpen(); mmSavePref();
    if (!mmOpen){ const c = $('#roomCard'); if (c) { mmRoomFocus = null; renderRoomCard(); } }
  });

  $$('.mm-room', root).forEach(btn => {
    btn.addEventListener('click', () => mmRoomClick(btn.getAttribute('data-room')));
  });

  $('#miniMapPlan')?.addEventListener('pointerleave', () => mmHideTip());
  mmSync();
}

/* 점 만들기·갱신 */
function mmSync(){
  const box = $('#miniMapDots');
  if (!box) return;
  const alive = new Set();
  mapLayer.nodes.forEach(n => {
    if (!n || !n.m) return;
    alive.add(n.id);
    let dot = box.querySelector(`[data-mm="${mmEsc(n.id)}"]`);
    if (!dot){
      dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'mm-dot';
      dot.setAttribute('data-mm', n.id);
      dot.addEventListener('click', (e) => { e.stopPropagation(); selectMember(n.id, { focus:true, force:true }); mmMaybeCollapse(); });
      dot.addEventListener('pointerenter', () => mmShowTip(dot));
      dot.addEventListener('pointerleave', () => mmHideTip());
      dot.addEventListener('focus', () => mmShowTip(dot));
      dot.addEventListener('blur', () => mmHideTip());
      box.appendChild(dot);
    }
    const name = `${n.m.emoji ? n.m.emoji + ' ' : ''}${n.m.name || '이름없음'}`;
    dot.style.background = safeColor(n.m.color, '#cbb8dd');
    dot.setAttribute('title', `${name} · ${ROOM_NAMES[n.room] || ''}`);
    dot.setAttribute('aria-label', `${name} · ${ROOM_NAMES[n.room] || ''}`);
    dot.classList.toggle('is-away', isAway(n.m) && !isResting(n.m));
    dot.classList.toggle('is-selected', n.id === selectedId);
    mmPlace(n, dot);
  });
  Array.from(box.querySelectorAll('.mm-dot')).forEach(d => {
    if (!alive.has(d.getAttribute('data-mm'))) d.remove();
  });
}

function mmEsc(s){ return String(s == null ? '' : s).replace(/["\\]/g, '\\$&'); }

function mmPlace(n, dot){
  let d = dot;
  if (!d){
    const box = $('#miniMapDots');
    if (!box) return;
    d = box.querySelector(`[data-mm="${mmEsc(n.id)}"]`);
  }
  if (!d) return;
  d.style.left = (((Number(n.x) || 0) / 720) * 100).toFixed(2) + '%';
  d.style.top = (((Number(n.y) || 0) / 400) * 100).toFixed(2) + '%';
}

function mmMarkSelected(){
  const box = $('#miniMapDots');
  if (!box) return;
  box.querySelectorAll('.mm-dot').forEach(d =>
    d.classList.toggle('is-selected', d.getAttribute('data-mm') === selectedId));
}

function mmShowTip(dot){
  const tip = $('#miniMapTip');
  if (!tip || !dot || !mmOpen) return;
  const n = mapLayer.nodes.get(dot.getAttribute('data-mm'));
  if (!n || !n.m) return;
  tip.textContent = `${n.m.emoji ? n.m.emoji + ' ' : ''}${n.m.name || '이름없음'} · ${ROOM_NAMES[n.room] || ''}`;
  tip.hidden = false;
  tip.classList.toggle('is-flip', (Number(n.y) || 0) < 90);   // 위쪽 구역이면 라벨을 점 아래로
  tip.style.left = (((Number(n.x) || 0) / 720) * 100).toFixed(2) + '%';
  tip.style.top = (((Number(n.y) || 0) / 400) * 100).toFixed(2) + '%';
}

function mmHideTip(){
  const tip = $('#miniMapTip');
  if (tip) tip.hidden = true;
}

/* 폰·폴더불 커버에서 구역·멤버를 고르고 나면 미니맵을 접어 맵을 보여 준다 */
function mmMaybeCollapse(){
  if (!mmOpen || window.innerWidth > 560) return;
  mmOpen = false;
  mmRenderOpen();
}

/* 구역 누르기 — 3D는 카메라 이동, 2D는 그 구역 멤버 카드 */
function mmRoomClick(room){
  if (!ROOM_NAMES[room]) return;
  const btn = $(`.mm-room[data-room="${room}"]`);
  if (btn){
    btn.classList.add('is-active');
    setTimeout(() => btn.classList.remove('is-active'), 900);
  }
  if (mapView === '3d' && window.Office3D && Office3D.isReady()){
    Office3D.focusRoom(room);
    mmMaybeCollapse();
    return;
  }
  openRoomCard(room);
  mmMaybeCollapse();
}

function openRoomCard(room){
  mmRoomFocus = room;
  renderRoomCard();
  const host = $('#roomCard');
  if (host) host.scrollIntoView({ block:'nearest', behavior:'smooth' });
}

function renderRoomCard(){
  const host = $('#roomCard');
  if (!host) return;
  const room = mmRoomFocus;
  if (!room){ host.hidden = true; host.innerHTML = ''; return; }
  const people = memberList().filter(m => decideRoom(m) === room);
  host.hidden = false;
  host.innerHTML = `
    <div class="rc-head">
      <span class="rc-title">🗺️ ${esc(ROOM_NAMES[room] || '')}</span>
      <span class="hint">${people.length ? `${people.length}명 · 이름을 누르면 자세히 보여요` : '지금은 아무도 없어요'}</span>
      <button type="button" class="btn btn-ghost btn-tiny" id="rcClose" style="margin-left:auto">닫기</button>
    </div>
    <div class="rc-members">
      ${people.length
        ? people.map(m => `<button type="button" class="rc-chip" data-id="${esc(m.id)}"><span class="rc-av" style="background:${esc(safeColor(m.color, '#eee'))}">${esc(m.emoji || '🙂')}</span>${esc(m.name || '이름없음')}</button>`).join('')
        : '<span class="rc-empty">이 구역에 있는 비서가 없어요.</span>'}
    </div>`;
  $('#rcClose')?.addEventListener('click', () => { mmRoomFocus = null; renderRoomCard(); });
  $$('.rc-chip', host).forEach(b => b.addEventListener('click', () => selectMember(b.getAttribute('data-id'), { force:true })));
}

/* =========================================================
   🧊 3D 오피스맵 (office3d.js) — 기본은 3D, 필요하면 2D로
   ========================================================= */
const MAPVIEW_KEY = 'pickle.office.mapview.v1';
let mapView = '3d';          // '3d' | '2d'
let map3dState = 'idle';     // idle | loading | ready | failed

function mapViewPref(){
  try{ return localStorage.getItem(MAPVIEW_KEY) === '2d' ? '2d' : '3d'; }catch(e){ return '3d'; }
}

function show3DLoading(on){
  const el = $('#map3dLoading');
  if (el) el.hidden = !on;
}

function disable3DBtn(title){
  const b = $('#mapModeSeg button[data-view="3d"]');
  if (!b) return;
  b.disabled = true;
  b.title = title || '3D를 쓸 수 없어요';
  b.classList.add('is-disabled');
}

function markMapSeg(){
  $$('#mapModeSeg button').forEach(b => b.classList.toggle('is-on', b.dataset.view === mapView));
  const home = $('#mapHomeBtn');
  if (home) home.hidden = mapView !== '3d';
}

/* 3D를 실제로 준비한다 (실패하면 2D로 남는다) */
function start3D(){
  const wrap = $('.map-wrap');
  if (!wrap) return;
  if (!window.Office3D){
    disable3DBtn('3D 스크립트를 불러오지 못했어요');
    setMapView('2d', { silent: true });
    return;
  }
  if (map3dState === 'failed' || !Office3D.supported()){
    if (!Office3D.supported()) toast('이 브라우저에서는 3D를 그릴 수 없어 2D로 보여드려요');
    disable3DBtn();
    setMapView('2d', { silent: true });
    return;
  }
  if (Office3D.isReady()){
    map3dState = 'ready';
    Office3D.resize();
    Office3D.setActive(true);
    Office3D.sync();
    return;
  }
  if (map3dState === 'loading') return;
  map3dState = 'loading';
  show3DLoading(true);
  Office3D.load().then(ok => {
    show3DLoading(false);
    if (!ok){
      map3dState = 'failed';
      disable3DBtn('3D를 불러오지 못했어요');
      setMapView('2d', { silent:true });
      toast('3D 오피스를 불러오지 못해 2D로 보여드릴게요');
      return;
    }
    map3dState = 'ready';
    Office3D.resize();
    Office3D.sync();
    if (mapView === '3d') Office3D.setActive(true);
  });
}

function setMapView(view, opts){
  mapView = view === '2d' ? '2d' : '3d';
  if (!(opts && opts.silent)){
    try{ localStorage.setItem(MAPVIEW_KEY, mapView); }catch(e){}
  }
  const wrap = $('.map-wrap');
  if (wrap){
    wrap.classList.toggle('view-3d', mapView === '3d');
    wrap.classList.toggle('view-2d', mapView === '2d');
  }
  markMapSeg();
  if (mapView === '2d'){
    if (window.Office3D) Office3D.setActive(false);
    show3DLoading(false);
    /* 2D는 숨어 있는 동안 크기를 못 읽었을 수 있으니 다시 그린다 */
    syncPeople();
    mapLayer.nodes.forEach(n => updateBubble(n));
    if (map3dState === 'loading') map3dState = 'idle';
  } else {
    start3D();
  }
}

function initMap3D(){
  const canvas = $('#officeCanvas');
  const labels = $('#map3dLabels');
  if (!canvas || !labels || !window.Office3D || !Office3D.supported()){
    map3dState = 'failed';
    setMapView('2d', { silent: true });
    return;
  }

  Office3D.attach({
    canvas, labels,
    nodes: mapLayer.nodes,
    selectedId: () => selectedId,
    settings: () => settings,
    bubbleOf: (m, room) => bubbleSource(m, room),
    roomOf: (m) => decideRoom(m),
    shortName: (m) => shortName(m.name),
    fresh: (m) => {
      const last = state.lastMsgByHandle[m.handle];
      return !!(last && Date.now() - (Number(last.ts) || 0) < 10 * 60 * 1000);
    },
    onSelect: (id) => { if (selectedId !== id) selectMember(id); },
  });

  $('#mapModeSeg')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    setMapView(btn.dataset.view);
  });
  $('#mapHomeBtn')?.addEventListener('click', () => {
    if (window.Office3D && Office3D.isReady()) Office3D.resetView();
  });

  /* 맵 영역 크기가 바뀌면(폴더블 접기/펼치기·창 분할·회전) 3D 캔버스와 말풍선을 다시 맞춘다 */
  if (window.ResizeObserver){
    const wrapEl = $('.map-wrap');
    let lastW = 0, lastH = 0;
    if (wrapEl) new ResizeObserver(() => {
      const w = Math.round(wrapEl.clientWidth), h = Math.round(wrapEl.clientHeight);
      if (w === lastW && h === lastH) return;
      lastW = w; lastH = h;
      if (window.Office3D && Office3D.isReady()) Office3D.resize();
      mapLayer.nodes.forEach(n => updateBubble(n));
    }).observe(wrapEl);
  }

  mapView = mapViewPref();
  const wrap = $('.map-wrap');
  if (wrap){
    wrap.classList.toggle('view-3d', mapView === '3d');
    wrap.classList.toggle('view-2d', mapView === '2d');
  }
  markMapSeg();
  if (mapView === '3d') setTimeout(() => { if (mapView === '3d') start3D(); }, 180);
}

/* 4개 구역 배치 — 오빠가 정한 규칙
   ① 회의실: 진짜 회의할 때만   ② 작업실: 진짜 일할 때만
   ③ 라운지: 오빠 업무 지시를 기다릴 때   ④ 카페: 쉬는 비서만 */
function roomMode(m){
  return String((m && m.mode) || '').trim().toLowerCase();
}
function decideRoom(m){
  const mode = roomMode(m);
  const own = String((m && m.room) || '').trim().toLowerCase();
  const ownRoom = ROOM_BOUNDS[own] ? own : '';
  const text = `${m.statusText || ''} ${m.bubble || ''} ${m.status || ''} ${m.zone || ''}`;

  /* ① 지금 상태를 직접 적은 mode 가 가장 세다 */
  if (mode === 'meeting') return 'meeting';
  if (mode === 'working' || mode === 'work') return 'desk';
  if (mode === 'resting' || mode === 'break' || mode === 'away') return 'cafe';
  if (mode === 'idle' || mode === 'waiting' || mode === 'lounge') return 'lounge';

  /* ② 상태 문구 — 회의 → 휴식 → 대기 → 작업 순으로 본다 */
  if (RX.meeting.test(text)) return 'meeting';
  if (RX.rest.test(text)) return 'cafe';
  if (RX.wait.test(text)) return 'lounge';
  if (RX.desk.test(text)) return 'desk';

  /* ③ 오빠는 기본이 작업실 */
  if (m.id === 'owner') return 'desk';

  /* ④ 최근 15분 안에 남긴 말이 회의·작업·휴식·대기 중 무엇이었는지 */
  const last = state.lastMsgByHandle[m.handle];
  if (last && Date.now() - (Number(last.ts) || 0) < 15 * 60 * 1000){
    const txt = String(last.text || '');
    if (RX.meeting.test(txt)) return 'meeting';
    if (RX.rest.test(txt)) return 'cafe';
    if (RX.wait.test(txt)) return 'lounge';
    if (RX.desk.test(txt)) return 'desk';
  }

  /* ⑤ 직접 지정한 room */
  if (ownRoom) return ownRoom;

  /* ⑥ 아무 신호가 없으면 라운지 — 오빠 업무 지시 대기 */
  return 'lounge';
}
function isResting(m){
  const mode = roomMode(m);
  if (mode === 'resting' || mode === 'break' || mode === 'away') return true;
  if (mode === 'idle' || mode === 'waiting' || mode === 'lounge') return false;
  return RX.rest.test(`${m.status || ''} ${m.statusText || ''} ${m.bubble || ''}`);
}
function isAway(m){
  const seen = Number(m.lastSeen) || 0;
  return !!seen && (Date.now() - seen > STALE_MS);
}

function shortName(name){
  const n = String(name || '').replace(/\s*비서$/, '').trim();
  return n.length > 5 ? n.slice(0, 5) + '…' : n;
}

function slotFor(room, idx, total){
  const slots = SLOTS[room] || SLOTS.desk;
  const n = Math.max(1, Number(total) || slots.length);
  /* 자리보다 사람이 많으면 구역 폭에 맞춰 두 줄로 고르게 편다 */
  if (n > slots.length){
    const b = ROOM_BOUNDS[room] || ROOM_BOUNDS.desk;
    const cols = Math.ceil(n / 2);
    const row = idx < cols ? 0 : 1;
    const col = idx < cols ? idx : idx - cols;
    const rowTotal = row === 0 ? cols : n - cols;
    const left = b.x1 + 22, right = b.x2 - 22;
    const x = rowTotal <= 1 ? (left + right) / 2 : left + (right - left) * (col / (rowTotal - 1));
    return { x, y: row === 0 ? b.y1 + 14 : b.y2 - 12, row };
  }
  if (idx < slots.length){
    const half = Math.ceil(slots.length / 2);
    return { x: slots[idx].x, y: slots[idx].y, row: idx < half ? 0 : 1 };
  }
  return { x: slots[slots.length - 1].x, y: slots[slots.length - 1].y, row: 1 };
}

function ensureNode(m){
  let n = mapLayer.nodes.get(m.id);
  if (n) return n;

  const g = document.createElementNS(NS, 'g');
  g.setAttribute('class', 'person');
  g.setAttribute('data-id', m.id);
  g.setAttribute('tabindex', '0');
  g.setAttribute('role', 'button');
  g.innerHTML = `
    <circle class="avatar-ring" r="26" fill="none" stroke="#8f63c9" stroke-width="2" stroke-dasharray="4 4"/>
    <circle class="avatar" r="20" stroke="#ffffff" stroke-width="2.5"/>
    <text class="avatar-emoji" y="6">🙂</text>
    <circle class="presence" cx="14" cy="-14" r="4.5" stroke="#ffffff" stroke-width="2"/>
    <text class="person-label" y="36"></text>`;
  const b = document.createElementNS(NS, 'g');
  b.setAttribute('class', 'bubble');
  b.innerHTML = `<rect class="bubble-box" rx="11" ry="11"/><path class="bubble-tail"/><text class="bubble-text" text-anchor="middle"></text><text class="bubble-usage" text-anchor="middle"></text>`;

  mapLayer.people.appendChild(g);
  mapLayer.bubbles.appendChild(b);

  n = {
    id: m.id, g, b,
    avatar: g.querySelector('.avatar'),
    ring: g.querySelector('.avatar-ring'),
    emoji: g.querySelector('.avatar-emoji'),
    presence: g.querySelector('.presence'),
    label: g.querySelector('.person-label'),
    box: b.querySelector('.bubble-box'),
    tail: b.querySelector('.bubble-tail'),
    btext: b.querySelector('.bubble-text'),
    utext: b.querySelector('.bubble-usage'),
    x: 0, y: 0, tx: 0, ty: 0, phase: 0, bob: 0, lift: 0,
    placed: false, room: null, anchor: null, moving: false, nextWander: 0,
    bubbleText: '', bubbleW: 0, bubbleH: 0, usageText: '', hasUsage: false,
  };
  mapLayer.nodes.set(m.id, n);

  const pick = (e) => { e.stopPropagation(); selectMember(m.id); };
  g.addEventListener('click', pick);
  b.addEventListener('click', pick);
  g.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' '){ e.preventDefault(); selectMember(m.id); }
  });
  return n;
}

function removeNode(id){
  const n = mapLayer.nodes.get(id);
  if (!n) return;
  n.g.remove(); n.b.remove();
  mapLayer.nodes.delete(id);
}

function syncPeople(){
  if (!mapLayer.people) return;
  const list = memberList();
  const byRoom = {};
  list.forEach(m => {
    const room = decideRoom(m);
    (byRoom[room] = byRoom[room] || []).push(m);
  });

  const alive = new Set();
  Object.keys(byRoom).forEach(room => {
    const people = byRoom[room].sort((a, b) => String(a.id).localeCompare(String(b.id)));
    people.forEach((m, idx) => {
      const n = ensureNode(m);
      alive.add(m.id);
      n.m = m;
      n.room = room;
      const anchor = slotFor(room, idx, people.length);
      const changedRoom = n.anchorRoom !== room;
      n.anchor = anchor;
      n.anchorRoom = room;

      /* 사람 모양 갱신 */
      n.avatar.setAttribute('fill', safeColor(m.color));
      n.emoji.textContent = m.emoji || '🙂';
      const waiting = /대기|초대/.test(m.status || '');
      n.presence.setAttribute('fill', waiting ? '#e8a33d' : '#57b894');
      n.g.setAttribute('aria-label', `${m.name || ''} ${m.handle || ''} ${m.status || ''} ${ROOM_NAMES[room]}`);
      n.g.classList.toggle('is-selected', m.id === selectedId);
      n.g.classList.toggle('away', isAway(m) && !isResting(m));
      const compact = people.length > 3;
      const grid = people.length > (SLOTS[room] || SLOTS.desk).length;   // 자리보다 많아 두 줄로 편 구역
      n.roomCount = people.length;
      n.g.classList.toggle('compact', compact);
      /* 두 줄로 편 구역: 윗줄 말풍선은 머리 위 띠에 모으고, 아랫줄 말풍선은 발밑으로 */
      n.below = grid && anchor.row === 1;
      n.lift = grid ? (anchor.row === 0 ? 14 : 0) : ((idx % 2) ? 26 : 0);
      const R = compact ? 17 : 20;
      n.avatar.setAttribute('r', String(R));
      n.ring.setAttribute('r', String(R + 6));
      n.emoji.setAttribute('font-size', String(compact ? 15 : 17));
      n.presence.setAttribute('cx', String(R - 6));
      n.presence.setAttribute('cy', String(-(R - 6)));
      n.presence.setAttribute('r', String(compact ? 4 : 4.5));
      /* 두 줄로 편 구역의 윗줄은 이름을 머리 위로 올려 아랫줄 사람과 겹치지 않게 */
      const labelUp = grid && anchor.row === 0;
      n.label.setAttribute('y', String(labelUp ? -(R + 8) : (compact ? 32 : 36)));
      n.label.textContent = compact ? shortName(m.name) : (m.name || '이름없음');

      /* 자리 잡기 / 구역 이동 */
      if (!n.placed){
        n.x = anchor.x; n.y = anchor.y; n.tx = anchor.x; n.ty = anchor.y;
        n.placed = true; n.moving = false;
        placeNode(n);
      } else if (changedRoom){
        walkTo(n, anchor.x, anchor.y);
      } else if (!n.moving){
        // 같은 방 안에서 자리만 살짝 조정 (사람이 늘고 줄 때)
        if (Math.hypot(n.x - anchor.x, n.y - anchor.y) > 46) walkTo(n, anchor.x, anchor.y);
      }
      updateBubble(n);
    });
  });

  Array.from(mapLayer.nodes.keys()).forEach(id => { if (!alive.has(id)) removeNode(id); });

  /* 3D 피규어·이름표도 같은 목록으로 맞춘다 */
  if (window.Office3D && Office3D.isReady() && map3dState === 'ready') Office3D.sync();
  /* 미니맵 점도 같은 목록·위치로 맞춘다 */
  try{ mmSync(); if (mmRoomFocus) renderRoomCard(); }catch(e){ console.warn('[minimap] 동기화 실패', e); }
}

/* 이전 이름 호환 */
function renderPeople(){ syncPeople(); }

function walkTo(n, x, y){  const b = ROOM_BOUNDS[n.room] || ROOM_BOUNDS.desk;
  n.tx = clamp(x, b.x1, b.x2);
  n.ty = clamp(y, b.y1, b.y2);
  if (!settings.move){
    n.x = n.tx; n.y = n.ty; n.moving = false;
    placeNode(n);
    return;
  }
  if (Math.hypot(n.tx - n.x, n.ty - n.y) < 1.5) return;
  n.moving = true;
  ensureLoop();
}

function ensureLoop(){
  if (mapLayer.raf) return;
  mapLayer.last = performance.now();
  mapLayer.raf = requestAnimationFrame(tick);
}

function tick(t){
  const dt = Math.min(0.06, Math.max(0, (t - mapLayer.last) / 1000));
  mapLayer.last = t;
  let active = false;
  mapLayer.nodes.forEach(n => {
    if (!n.moving) return;
    const dx = n.tx - n.x, dy = n.ty - n.y;
    const dist = Math.hypot(dx, dy);
    const speed = 46 * SPEED_FACTOR[settings.speed] || 46;
    if (dist < 0.9 || speed <= 0){
      n.x = n.tx; n.y = n.ty; n.moving = false; n.bob = 0;
      placeNode(n);
    } else {
      const step = Math.min(dist, speed * dt);
      n.x += (dx / dist) * step;
      n.y += (dy / dist) * step;
      n.phase += dt * 10;
      n.bob = Math.sin(n.phase) * 2.2;
      placeNode(n);
      active = true;
    }
    if (n.moving) active = true;
  });
  mapLayer.raf = active ? requestAnimationFrame(tick) : null;
}

function placeNode(n){
  n.g.setAttribute('transform', `translate(${n.x.toFixed(2)},${(n.y + (n.bob || 0)).toFixed(2)})`);
  layoutBubble(n);
  try{ mmPlace(n); }catch(e){}
}

/* ---------- 말풍선 ---------- */
const KO_STATUS = {
  working:'작업 중', meeting:'회의 중', idle:'휴식 중', resting:'휴식 중',
  online:'온라인', offline:'오프라인', away:'자리 비움', busy:'작업 중', done:'완료',
};
function koStatus(s){
  const raw = String(s == null ? '' : s).trim();
  return KO_STATUS[raw.toLowerCase()] || raw;
}

function bubbleSource(m, room){
  const own = (m.statusText || m.bubble || '').trim();
  const away = isAway(m);
  const rest = room === 'cafe' || isResting(m);
  let text = '';
  if (own) text = own;
  else if (away) text = '자리 비움 🌙';
  else if (room === 'meeting') text = '회의 중';
  else if (room === 'cafe') text = '잠시 쉬는 중 ☕';
  else if (room === 'lounge') text = '업무 지시 대기 중';
  else {
    const last = state.lastMsgByHandle[m.handle];
    if (last && Date.now() - (Number(last.ts) || 0) < 30 * 60 * 1000) text = String(last.text || '');
    else if (m.status) text = koStatus(m.status);
    else text = '작업 중';
  }
  return {
    text: String(text).replace(/\s+/g, ' ').trim(),
    rest, away, room,
    usage: usageBadge(m),
  };
}

/* ---------- 남은 사용량 (말풍선 배지) ----------
   비서들이 members/{id}.json 에 아래 이름 중 하나로 남겨 주면 그대로 읽는다.
   숫자(0~100) · "82%" · "여유 75%" · "확인불가" · { remaining:85, total:100 } 모두 지원. */
const USAGE_KEYS = [
  'remainingUsage', 'usageRemaining', 'quotaRemaining', 'remainingPercent', 'remainingPct',
  'usagePct', 'usagePercent', 'usage', 'remaining', 'quotaLeft', 'leftUsage', 'usageLeft', 'battery',
];
const USAGE_SKIP_IDS = ['owner', 'office-boss'];   // 사장님·대장님은 비서가 아니라 배지 없음

function firstNum(...vals){
  for (const v of vals){
    const n = rawNum(v);
    if (n != null) return n;
  }
  return null;
}
function rawNum(v){
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string'){
    const mm = v.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    return mm ? Number(mm[0]) : null;
  }
  return null;
}
/* 어떤 모양으로 와도 { pct } 또는 { text } 로 정리 */
function normUsage(raw){
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'object'){
    const rem = firstNum(raw.remaining, raw.left, raw.remainingUsage, raw.value, raw.pct, raw.percent);
    const total = firstNum(raw.total, raw.quota, raw.limit, raw.max);
    if (rem != null && total != null && total > 0) return { pct: clamp(rem / total * 100, 0, 100) };
    if (rem != null) return { pct: clamp(rem, 0, 100) };
    const t = raw.text != null ? raw.text : (raw.label != null ? raw.label : raw.status);
    if (t != null && String(t).trim()) return { text: String(t).trim() };
    return null;
  }
  if (typeof raw === 'number') return Number.isFinite(raw) ? { pct: clamp(raw, 0, 100) } : null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!/\d/.test(s)) return { text: s };         // "확인불가" 같은 문구는 그대로
  const n = rawNum(s);
  return n == null ? { text: s } : { pct: clamp(n, 0, 100) };
}
function parseUsage(m){
  if (!m || typeof m !== 'object') return null;
  for (const k of USAGE_KEYS){
    const u = normUsage(m[k]);
    if (u) return u;
  }
  return null;
}
function usageLevel(pct){
  if (pct == null) return 'none';
  if (pct <= 10) return 'low';     // 오빠 기준: 10% 남으면 넘긴다 → 빨강
  if (pct < 30) return 'warn';     // 10~30% → 주황
  return 'ok';                     // 30% 이상 → 초록
}
function fmtPct(p){
  const r = Math.round(p * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
}
/* ---------- /agents/{id}/runtime — 사용량·부하 (2026-12-21 3단계 S1·S2) ----------
   RTDB /agents/{id}/runtime 을 우선 읽고, 수치가 없으면 기존 members.remainingUsage 로 폴백한다.
   quota_source=unknown 은 값을 지어내지 않고 '미확인'으로 표시한다.
   65% 사용(주의) / 70% 사용(위임 필요) — 이브 일일 사용량 70% 위임 절대 원칙. */
function runtimeOf(id){
  const rec = state.runtime && state.runtime[id];
  return (rec && rec.runtime && typeof rec.runtime === 'object') ? rec.runtime : null;
}
function runtimeVerdict(rt, usedPct){
  if (!rt) return null;
  const v = String(rt.verdict || '').trim();
  if (['OK','CAUTION','DELEGATE_REQUIRED','MANUAL_CHECK_NEEDED'].includes(v)) return v;
  if (usedPct == null) return 'MANUAL_CHECK_NEEDED';
  if (usedPct >= 70) return 'DELEGATE_REQUIRED';
  if (usedPct >= 65) return 'CAUTION';
  return 'OK';
}
function runtimeInfo(id){
  const rt = runtimeOf(id);
  if (!rt) return null;
  const rem = rawNum(rt.remaining_usage_pct);
  const usedRaw = rawNum(rt.quota_used_pct);
  const remClamped = rem == null ? null : clamp(rem, 0, 100);
  const used = usedRaw != null ? clamp(usedRaw, 0, 100) : (rem != null ? clamp(100 - rem, 0, 100) : null);
  const verdict = runtimeVerdict(rt, used);
  const source = String(rt.quota_source || (used == null ? 'unknown' : 'self_reported'));
  return { rt, rem: remClamped, used, verdict, source, load: rt.current_load, fail: rt.fail_rate };
}
const RT_VERDICT_LABEL = {
  OK:'정상', CAUTION:'⚠ 주의(65%)', DELEGATE_REQUIRED:'⛔ 위임 필요(70%)', MANUAL_CHECK_NEEDED:'❔ 수동 확인',
};
function rtClassOf(v){
  return v === 'DELEGATE_REQUIRED' ? 'rt-danger' : v === 'CAUTION' ? 'rt-warn' : v === 'OK' ? 'rt-ok' : 'rt-unknown';
}
function runtimeBadgeHTML(id){
  const info = runtimeInfo(id);
  if (!info) return '';
  const cls = rtClassOf(info.verdict);
  const num = info.used != null ? `사용 ${fmtPct(info.used)}` : '사용량 미확인(unknown)';
  const loadTxt = info.load != null ? ` · 부하 ${info.load}` : ' · 부하 미보고';
  return `<span class="badge rt-badge ${cls}" title="quota_source=${esc(info.source)}${esc(loadTxt)} · ${esc(info.verdict)}">${esc(RT_VERDICT_LABEL[info.verdict] || info.verdict)} · ${esc(num)} · 출처 ${esc(info.source)}</span>`;
}
/* 말풍선·상세 카드에 쓸 배지. 값이 없으면 null(배지 숨김) */
function usageBadge(m){
  if (!m || settings.usageShow === false) return null;
  const info = runtimeInfo(m.id);
  let u = null;
  if (info && info.rem != null) u = { pct: info.rem };
  else u = parseUsage(m);                        // 기존 members.remainingUsage 폴백 유지
  if (!u){
    if (USAGE_SKIP_IDS.includes(m.id)) return null;
    if (info && info.source === 'unknown') return { short: '🔋 미확인', label: '사용량 미확인(unknown) — 수동 확인 필요', level: 'none', has: false, pct: null, verdict: 'MANUAL_CHECK_NEEDED' };
    return { short: '잔여 --', label: '남은 사용량 미보고', level: 'none', has: false, pct: null };
  }
  if (u.pct == null){
    return { short: `🔋 ${u.text}`, label: `남은 사용량 ${u.text}`, level: 'none', has: false, pct: null };
  }
  const used = info && info.used != null ? info.used : clamp(100 - u.pct, 0, 100);
  let level = usageLevel(u.pct);
  let verdict = info ? info.verdict : null;
  if (used >= 70){ level = 'low'; verdict = 'DELEGATE_REQUIRED'; }
  else if (used >= 65){ level = 'warn'; if (!verdict || verdict === 'OK') verdict = 'CAUTION'; }
  const mark = verdict === 'DELEGATE_REQUIRED' ? '⛔' : verdict === 'CAUTION' ? '⚠' : '';
  const extra = verdict === 'DELEGATE_REQUIRED' ? ' · ⛔ 70% 위임 필요' : verdict === 'CAUTION' ? ' · ⚠ 65% 주의' : '';
  return { short: `🔋 ${fmtPct(u.pct)}${mark}`, label: `남은 사용량 ${fmtPct(u.pct)}${extra}`, level, has: true, pct: u.pct, verdict };
}

function charW(ch, fs){
  const c = ch.codePointAt(0);
  if (c >= 0x1F000) return fs * 1.06;            // 이모지
  if (c >= 0x2E80) return fs * 1.0;              // 한중일
  if (ch === ' ') return fs * 0.33;
  return fs * 0.56;
}
function textWidth(text, fs){
  let w = 0;
  for (const ch of String(text)) w += charW(ch, fs);
  return w;
}
function fitText(text, fs, maxW){
  const src = String(text);
  if (textWidth(src, fs) <= maxW) return src;
  let out = '';
  let w = 0;
  for (const ch of src){
    const cw = charW(ch, fs);
    if (w + cw > maxW - fs) break;
    out += ch; w += cw;
  }
  return (out || src.slice(0, 1)) + '…';
}

/* 지도가 작게 그려질수록(모바일) 말풍선 글자를 viewBox 단위로 키워 화면에서 읽히게 */
function mapScaleFactor(){
  const el = $('#officeMap');
  const w = el ? el.getBoundingClientRect().width : 720;
  if (!w) return 1;
  return clamp(w / 720, 0.35, 1.2);
}

function measureBubbleText(el, text, maxW){
  const src = String(text || '');
  el.textContent = src;
  let w = 0;
  try{ w = el.getBBox().width; }catch(e){ w = textWidth(src, 12); }
  if (w <= maxW || src.length <= 1) return { text: src, w };
  let cut = src;
  for (let i = 0; i < 40 && cut.length > 1; i++){
    cut = cut.slice(0, -1).replace(/\s+$/, '');
    el.textContent = cut + '…';
    try{ w = el.getBBox().width; }catch(e){ w = textWidth(cut, 12); }
    if (w <= maxW) return { text: cut + '…', w };
  }
  return { text: cut + '…', w };
}

function updateBubble(n){
  const m = n.m; if (!m || !n.b) return;
  const info = bubbleSource(m, n.room || 'desk');
  const isRest = info.rest && (isResting(m) || info.away);
  const cls = isRest ? 'b-rest' : n.room === 'meeting' ? 'b-meeting' : n.room === 'lounge' ? 'b-wait' : 'b-work';
  n.g.classList.remove('b-rest','b-meeting','b-wait','b-work');
  n.b.classList.remove('b-rest','b-meeting','b-wait','b-work');
  n.g.classList.add(cls);
  n.b.classList.add(cls);

  const mode = settings.bubbleMode;
  const show = mode === 'always' || (mode === 'work' && (n.room === 'desk' || n.room === 'meeting'));
  n.b.style.display = show ? '' : 'none';
  if (!show) return;

  n.bubbleText = info.text || '';
  const unit = Number(settings.bubble) || 1;
  const sc = mapScaleFactor();
  const fs = Math.min(17, Math.max(11.5, 8 / sc)) * unit;
  const maxW = (96 + (fs / unit - 11.5) * 4) * Math.min(1.3, Math.max(0.85, unit)) * ((n.roomCount || 0) > 5 ? 0.8 : 1);
  n.btext.setAttribute('font-size', String(fs.toFixed(1)));
  const fit = measureBubbleText(n.btext, n.bubbleText, maxW - 12 * unit);
  n.btext.textContent = fit.text;

  /* 남은 사용량 — 말풍선 두 번째 줄 배지 (🔋 82% / 잔여 --) */
  const badge = info.usage || null;
  let ufs = 0, uw = 0;
  n.hasUsage = !!(badge && n.utext);
  if (n.hasUsage){
    ufs = Math.max(9, Math.min(13, fs * 0.78));
    n.utext.setAttribute('font-size', ufs.toFixed(1));
    n.utext.setAttribute('class', `bubble-usage u-${badge.level}`);
    n.utext.style.display = '';
    const ufit = measureBubbleText(n.utext, badge.short, maxW + 12 * unit - 12 * unit);
    n.utext.textContent = ufit.text;
    n.usageText = badge.short;
    uw = ufit.w;
  } else {
    n.usageText = '';
    if (n.utext){ n.utext.textContent = ''; n.utext.style.display = 'none'; }
  }

  const lineGap = n.hasUsage ? 2 * unit : 0;
  n.bubbleW = Math.max(40 * unit, Math.max(fit.w, uw) + 16 * unit);
  n.bubbleH = fs + lineGap + (n.hasUsage ? ufs : 0) + 10 * unit;
  layoutBubble(n);
}

function layoutBubble(n){
  if (!n.b || !n.m) return;
  if (n.b.style.display === 'none') return;
  const unit = Number(settings.bubble) || 1;
  const w = n.bubbleW || 50;
  const h = n.bubbleH || (11.5 * unit + 10 * unit);
  const roomLabelGuard = 52;  // 방 이름을 가리지 않도록
  const lift = Math.max(0, Math.min(n.lift || 0, (n.y - 24 - h) - roomLabelGuard));

  const aboveTop = n.y - 24 - h - lift;
  const above = n.below ? false : aboveTop >= 5;
  let top = above ? aboveTop : (n.y + 44);
  if (top + h > 394) top = Math.max(5, 394 - h);

  const bx = clamp(n.x - w / 2, 5, 715 - w);
  n.b.setAttribute('transform', `translate(${bx.toFixed(1)},${top.toFixed(1)})`);
  n.box.setAttribute('x', '0');
  n.box.setAttribute('y', '0');
  n.box.setAttribute('width', w.toFixed(1));
  n.box.setAttribute('height', h.toFixed(1));

  const tx = clamp(n.x - bx, 9, Math.max(9, w - 9));
  n.tail.setAttribute('d', above
    ? `M${(tx - 4.5).toFixed(1)},${(h - 0.5).toFixed(1)} L${tx.toFixed(1)},${(h + 6).toFixed(1)} L${(tx + 4.5).toFixed(1)},${(h - 0.5).toFixed(1)} Z`
    : `M${(tx - 4.5).toFixed(1)},0.5 L${tx.toFixed(1)},-5.5 L${(tx + 4.5).toFixed(1)},0.5 Z`);
  const fsMain = Number(n.btext.getAttribute('font-size')) || 11.5 * unit;
  const fsU = n.hasUsage && n.utext ? (Number(n.utext.getAttribute('font-size')) || 9.5) : 0;
  const padY = 5 * unit;
  n.btext.setAttribute('x', (w / 2).toFixed(1));
  n.btext.setAttribute('y', (padY + fsMain * 0.86).toFixed(1));
  if (n.hasUsage && n.utext){
    n.utext.setAttribute('x', (w / 2).toFixed(1));
    n.utext.setAttribute('y', (padY + fsMain + 2 * unit + fsU * 0.86).toFixed(1));
  }
}

/* 같은 방 안에서 살짝 산책 */
function wanderStep(){
  if (!settings.move) return;
  const now = Date.now();
  mapLayer.nodes.forEach(n => {
    if (!n.anchor || n.moving) return;
    if (!n.nextWander) n.nextWander = now + rand(3000, 9000);
    if (now < n.nextWander) return;
    const b = ROOM_BOUNDS[n.room] || ROOM_BOUNDS.desk;
    let spot = null;
    for (let i = 0; i < 7; i++){
      const p = { x: n.anchor.x + rand(-14, 14), y: n.anchor.y + rand(-10, 10) };
      if (p.x < b.x1 || p.x > b.x2 || p.y < b.y1 || p.y > b.y2) continue;
      const clash = Array.from(mapLayer.nodes.values()).some(o =>
        o !== n && Math.hypot(o.tx - p.x, o.ty - p.y) < 44);
      if (clash) continue;
      spot = p; break;
    }
    if (spot) walkTo(n, spot.x, spot.y);
    n.nextWander = now + rand(7000, 15000) / (SPEED_FACTOR[settings.speed] || 1);
  });
}

/* ---------- 선택/상세 ---------- */
function selectMember(id, opts){
  const force = !!(opts && opts.force);
  selectedId = (!force && selectedId === id) ? null : id;
  mapLayer.nodes.forEach(n => n.g.classList.toggle('is-selected', n.id === selectedId));
  if (window.Office3D && Office3D.isReady()) Office3D.sync();
  renderStrip();
  renderPersonDetail();
  try{ mmMarkSelected(); }catch(e){}
  if (selectedId){
    const focus = !!(opts && opts.focus) && mapView === '3d' && window.Office3D && Office3D.isReady();
    if (focus){
      /* 미니맵에서 고른 멤버 — 3D 카메라가 그 캐릭터로 부드럽게 이동 */
      const n = mapLayer.nodes.get(id);
      if (n) Office3D.focusPoint(n.x, n.y, 10.5);
      else Office3D.focusRoom(decideRoom(state.members[id] || {}));
    }
    /* 미니맵에서 고를 때는 맵이 화면 밖으로 밀려나지 않도록 스크롤하지 않는다 */
    if (!focus){
      const host = $('#personDetail');
      if (host) host.scrollIntoView({ block:'nearest', behavior:'smooth' });
    }
  }
}

function renderPersonDetail(){
  const host = $('#personDetail');
  if (!host) return;
  const m = selectedId ? state.members[selectedId] : null;
  if (!m){ host.hidden = true; host.innerHTML = ''; return; }

  const room = (mapLayer.nodes.get(selectedId) || {}).room || decideRoom(m);
  const away = isAway(m);
  const rest = isResting(m);
  const chat = Object.values(state.messages)
    .filter(x => x && x.from === m.handle)
    .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
    .slice(0, 3);

  host.hidden = false;
  host.innerHTML = `
    <div class="pd-head">
      <span class="pd-av" style="background:${esc(safeColor(m.color))}">${esc(m.emoji || '🙂')}</span>
      <div>
        <div class="pd-name">${esc(m.name || '이름없음')} <span class="pd-handle">${esc(m.handle || '')}</span></div>
        <div class="pd-handle">${esc(m.role || '')}${m.lastSeen ? ' · ' + esc(fmtAgo(m.lastSeen)) + ' 확인' : ''}</div>
      </div>
    </div>
    <div class="pd-badges">
      <span class="badge room">${esc(ROOM_NAMES[room] || '작업실')}</span>
      <span class="badge ${rest || away ? 'rest' : ''}">${esc(koStatus(m.statusText || m.status) || '상태 없음')}</span>
      ${away ? '<span class="badge stale">자리 비움</span>' : ''}
      ${usageCardBadge(m)}
      ${runtimeBadgeHTML(m.id)}
      ${m.mode ? `<span class="badge">mode: ${esc(m.mode)}</span>` : ''}
    </div>
    <div class="pd-lines">
      ${chat.length ? chat.map(c => `<div class="pd-line"><span class="pd-t">${esc(timeOf(c.ts))}</span>${esc(String(c.text || '').slice(0, 220))}${attachmentsOf(c).length ? ` <span class="pd-t">📎${attachmentsOf(c).length}</span>` : ''}</div>`).join('')
        : '<div class="pd-empty">아직 이 피클의 말이 없어요.</div>'}
    </div>
    <div class="pd-actions">
      <button type="button" class="btn btn-tiny" id="pdMention">${esc(mentionToken(m))} 멘션</button>
      <button type="button" class="btn btn-tiny" id="pdTask">＋ 업무로 등록</button>
      <button type="button" class="btn btn-ghost btn-tiny" id="pdClose">닫기</button>
    </div>`;

  const mention = $('#pdMention');
  if (mention) mention.addEventListener('click', () => {
    insertMention(mentionToken(m));
    $('#chatInput')?.focus();
  });
  const taskBtn = $('#pdTask');
  if (taskBtn) taskBtn.addEventListener('click', () => openTaskModalFor(m));
  const close = $('#pdClose');
  if (close) close.addEventListener('click', () => selectMember(m.id));
}

function usageCardBadge(m){
  const b = usageBadge(m);
  if (!b) return '';
  return `<span class="badge usage u-${b.level}" title="말풍선의 🔋 표시와 같은 값">🔋 ${esc(b.label)}</span>`;
}

function renderStrip(){
  const box = $('#memberStrip');
  if (!box) return;
  const list = memberList();
  if (!list.length){ box.innerHTML = ''; return; }

  box.innerHTML = list.map(m => {
    const waiting = /대기|초대/.test(m.status || '');
    const room = (mapLayer.nodes.get(m.id) || {}).room || decideRoom(m);
    return `<button type="button" class="member-chip ${m.id === selectedId ? 'is-selected' : ''}" data-id="${esc(m.id)}">
      <span class="m-emoji" style="background:${esc(safeColor(m.color, '#eee'))}">${esc(m.emoji || '🙂')}</span>
      <span class="m-name">${esc(m.name || '이름없음')}</span>
      <span class="m-handle">${ROOM_NAMES[room]}</span>
      <span class="dot ${waiting ? 'wait' : ''}"></span>
    </button>`;
  }).join('');

  $$('.member-chip', box).forEach(btn => {
    btn.addEventListener('click', () => selectMember(btn.getAttribute('data-id')));
  });
}

/* =========================================================
   첨부(사진·파일)
   ========================================================= */
function attachmentsOf(m){
  const a = m && m.attachments;
  if (!a) return [];
  if (Array.isArray(a)) return a.filter(x => x && (x.dataUrl || x.driveFileId || x.name));
  return Object.keys(a).sort().map(k => a[k]).filter(x => x && (x.dataUrl || x.driveFileId || x.name));
}
function isImageAtt(a){
  if (!a) return false;
  if (/^image\//i.test(String(a.mime || ''))) return true;
  return /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(String(a.name || ''));
}
function isDriveAtt(a){ return !!(a && (a.driveFileId || a.storage === 'drive')); }
function mediaUrlFor(a, w){
  if (!a) return '';
  if (a.dataUrl) return safeUrl(a.dataUrl);
  if (isDriveAtt(a)){
    const id = safeDriveId(a.driveFileId);
    return safeUrl(a.thumbnailLink) || (id ? DRIVE_THUMB_URL(id, w || 1024) : '');
  }
  return '';
}
function downloadUrlFor(a){
  if (!a) return '';
  if (isDriveAtt(a)){
    const id = safeDriveId(a.driveFileId);
    return safeUrl(a.downloadUrl) || (id ? DRIVE_DL_URL(id) : '');
  }
  return safeUrl(a.dataUrl);
}
function openUrlFor(a){
  if (!a) return '';
  if (isDriveAtt(a)){
    const id = safeDriveId(a.driveFileId);
    return safeUrl(a.webViewLink) || (id ? DRIVE_FILE_URL(id) : '');
  }
  return safeUrl(a.dataUrl);
}
function dataUrlBytes(url){
  const s = String(url || '');
  const i = s.indexOf(',');
  return i < 0 ? 0 : Math.round((s.length - i - 1) * 0.75);
}

const EXT_ICON = {
  pdf:'📄', xlsx:'📊', xls:'📊', csv:'📊', docx:'📝', doc:'📝', pptx:'📈', ppt:'📈',
  txt:'🗒️', md:'🗒️', hwp:'📘', hwpx:'📘', zip:'🗜️', json:'🧾', png:'🖼️', jpg:'🖼️', jpeg:'🖼️', webp:'🖼️', gif:'🖼️',
};
function fileIcon(a){
  const ext = String((a && (a.name || a.mime)) || '').toLowerCase().split('.').pop().slice(0, 5);
  return EXT_ICON[ext] || (isImageAtt(a) ? '🖼️' : '📎');
}
function readAsDataURL(file){
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result || ''));
    fr.onerror = () => rej(new Error('파일을 읽지 못했어요'));
    fr.readAsDataURL(file);
  });
}
function loadImage(file){
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); res(img); };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('이 사진 형식은 브라우저가 읽지 못해요')); };
    img.src = url;
  });
}
async function compressImage(file){
  const img = await loadImage(file);
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error('사진 크기를 읽지 못했어요');
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  let dataUrl = '';
  let mime = 'image/jpeg';
  try{
    dataUrl = cv.toDataURL('image/webp', IMAGE_QUALITY);
    if (/^data:image\/webp/.test(dataUrl)) mime = 'image/webp';
    else dataUrl = cv.toDataURL('image/jpeg', IMAGE_QUALITY);
  }catch(e){
    dataUrl = cv.toDataURL('image/jpeg', IMAGE_QUALITY);
  }
  let quality = IMAGE_QUALITY;
  while (dataUrl.length > MAX_FILE_BYTES * 1.34 && quality > 0.45){
    quality = Math.round((quality - 0.12) * 100) / 100;
    dataUrl = cv.toDataURL('image/jpeg', quality);
    mime = 'image/jpeg';
  }
  const size = Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75);
  return { dataUrl, mime, size };
}

async function prepareFile(file){
  const name = file.name || 'file';
  const isImg = /^image\//i.test(file.type || '') || /\.(png|jpe?g|gif|webp|bmp|heic|heif)$/i.test(name);
  const item = {
    id: `f${Date.now()}${Math.random().toString(36).slice(2, 6)}`,
    name,
    mime: file.type || 'application/octet-stream',
    size: file.size || 0,
    dataUrl: '',
    ts: Date.now(),
    from: me.handle,
    file,
  };
  if (isImg){
    try{
      const out = await compressImage(file);
      item.dataUrl = out.dataUrl;
      item.localMime = out.mime;
      item.localSize = out.size;
      item.localName = /\.(jpe?g|webp)$/i.test(name)
        ? name
        : name.replace(/\.[^./]+$/, '') + (out.mime === 'image/webp' ? '.webp' : '.jpg');
    }catch(e){
      if ((file.size || 0) <= MAX_FILE_BYTES){
        item.dataUrl = await readAsDataURL(file);
        item.localMime = item.mime;
        item.localSize = file.size;
        item.localName = name;
      }
    }
  } else if ((file.size || 0) <= MAX_FILE_BYTES){
    item.dataUrl = await readAsDataURL(file);
    item.localMime = item.mime;
    item.localSize = file.size;
    item.localName = name;
  }
  return item;
}

async function addFiles(fileList){
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const file of files){
    if (staged.length >= MAX_ATTACHMENTS){ toast(`첨부는 한 번에 ${MAX_ATTACHMENTS}개까지 가능해요`); break; }
    if ((file.size || 0) > MAX_UPLOAD_BYTES){
      toast(`‘${file.name}’은(는) ${MAX_UPLOAD_MB}MB를 넘어 올릴 수 없어요`);
      continue;
    }
    try{
      const item = await prepareFile(file);
      staged.push(item);
      if ((file.size || 0) > MAX_FILE_BYTES) toast(`‘${file.name}’은(는) ☁️ 드라이브로 올라가요`);
    }catch(err){
      toast(err && err.message ? err.message : '파일을 붙이지 못했어요');
    }
  }
  renderTray();
}

function localTooBig(a){
  if (!a) return true;
  const bytes = Number(a.localSize || dataUrlBytes(a.dataUrl)) || 0;
  return !a.dataUrl || bytes > MAX_FILE_BYTES || bytes === 0;
}

/* ☁️ 드라이브로 자동 전환할 기본 폴더 — ‘비서실 자료’의 오늘 날짜 폴더가 있으면 그리로 */
function autoDriveTarget(){
  const projects = driveProjects();
  const pref = projects.find(p => p.key === 'office-materials') || projects[0];
  if (!pref){
    return { kind:'drive', value:'root', folderId: (state.drive && state.drive.rootId) || '1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk',
      projectName: 'A.X.I.S. 비서실', project: '', date: '' };
  }
  const today = todayKST();
  const d = driveDates(pref).find(x => x.name === today);
  if (d) return { kind:'drive', value:`d:${pref.key}:${d.name}`, folderId: d.id, project: pref.key, projectName: pref.name || pref.key, date: d.name };
  return { kind:'drive', value:`p:${pref.key}`, folderId: pref.id, project: pref.key, projectName: pref.name || pref.key, date: '' };
}

function renderTray(){
  const tray = $('#attachTray');
  const row = $('#upTargetRow');
  if (row) row.hidden = !staged.length;
  if (!tray) return;
  if (!staged.length){ tray.hidden = true; tray.innerHTML = ''; return; }
  tray.hidden = false;
  const target = currentTarget();
  /* 5MB 넘는 파일을 붙였는데 드라이브 연결이 없으면 미리 알려 준다 */
  const needDrive = staged.some(a => localTooBig(a)) && !driveReady();
  const note = needDrive
    ? (isAgentAccount()
        ? `<div class="at-note">☁️ ${MAX_FILE_MB}MB가 넘는 파일은 사장님 Google 계정 전용 드라이브로만 올릴 수 있어요 — 이 계정에서는 ${MAX_FILE_MB}MB 이하 파일만 보낼 수 있어요</div>`
        : `<div class="at-note">☁️ 5MB가 넘는 파일이 있어요 — 보내기를 누르면 ☁️ 드라이브 연결 창이 뜨고 최대 100MB까지 올라가요</div>`)
    : '';
  tray.innerHTML = note + staged.map((a, i) => {
    const over = localTooBig(a);
    const sub = over
      ? (target.kind === 'local'
          ? `${MAX_FILE_MB}MB 초과 — ☁️ 드라이브로 자동 업로드`
          : `☁️ 드라이브로 업로드 · ${fmtSize(a.size)}`)
      : fmtSize(a.size);
    return `
    <div class="at-item">
      ${a.dataUrl
        ? `<img class="at-thumb" src="${esc(safeUrl(a.dataUrl))}" alt="${esc(a.name)}" />`
        : `<span class="at-ic">${fileIcon(a)}</span>`}
      <span class="at-info">
        <span class="at-name">${esc(a.name)}</span>
        <span class="at-size">${esc(sub)}</span>
      </span>
      <button type="button" class="at-x" data-rm="${i}" title="빼기">✕</button>
    </div>`;
  }).join('');
  $$('.at-x', tray).forEach(btn => btn.addEventListener('click', () => {
    staged.splice(Number(btn.getAttribute('data-rm')), 1);
    renderTray();
  }));
}

/* =========================================================
   ☁️ 구글 드라이브 — 권한 연결 · 업로드
   ========================================================= */
/* ---------- ☁️ 드라이브 토큰 보관 ----------
   구글 액세스 토큰 수명은 1시간이다(구글 OAuth 정책 · 브라우저에는 갱신 토큰을 주지 않음).
   예전에는 sessionStorage 에 둬서 창을 닫거나 모바일 브라우저가 탭을 다시 로드하면 연결이 통째로 사라졌다.
   이제는 localStorage 에 두어 새로고침·재방문·다른 탭에서도 이어 쓰고,
   만료 뒤에는 버튼(또는 업로드) 한 번 → 팝업 1회로 다시 받아 그대로 이어 간다.          */
function driveStore(){
  try{ return window.localStorage; }catch(e){ return null; }
}
function loadDriveAuth(){
  const store = driveStore();
  if (!store) return;
  try{
    const raw = JSON.parse(store.getItem(DRIVE_TOKEN_KEY) || 'null');
    if (raw && raw.token){
      const exp = Number(raw.exp) || 0;
      if (exp > Date.now() + 30000){
        driveAuth = { ...driveAuth, token: String(raw.token), exp, email: String(raw.email || '') };
      } else {
        /* 만료된 토큰은 쓰지 않는다 — 계정 기억만 남겨 '한 번 더 누르면 복구' 안내를 띄운다 */
        driveAuth = { ...driveAuth, token:'', exp:0, email: String(raw.email || '') };
        try{ store.removeItem(DRIVE_TOKEN_KEY); }catch(e){}
      }
    }
    const last = JSON.parse(store.getItem(DRIVE_LAST_KEY) || 'null');
    if (last && last.ts) driveAuth.last = Number(last.ts);
  }catch(e){ /* 무시 */ }
}
function saveDriveAuth(){
  const store = driveStore();
  if (!store) return;
  try{
    if (driveAuth.token){
      store.setItem(DRIVE_TOKEN_KEY, JSON.stringify({
        token: driveAuth.token, exp: Number(driveAuth.exp) || 0, email: driveAuth.email || '',
      }));
    } else {
      store.removeItem(DRIVE_TOKEN_KEY);
    }
    if (driveAuth.email) store.setItem(DRIVE_LAST_KEY, JSON.stringify({ email: driveAuth.email, ts: driveAuth.last || Date.now() }));
  }catch(e){ /* 사생활 보호 모드 등 저장이 막힌 경우 — 세션 동안만 쓴다 */ }
}
/* 토큰만 지우고 계정 기억은 남긴다(만료·401). 로그아웃은 clearDriveAuthAll 로 흔적까지 지운다 */
function clearDriveAuth(opts){
  driveAuth = { token:'', exp:0, email: (opts && opts.keepEmail) ? (driveAuth.email || '') : '', last: driveAuth.last || 0 };
  const store = driveStore();
  if (store){ try{ store.removeItem(DRIVE_TOKEN_KEY); }catch(e){} }
  syncDriveStatusUI();
}
function clearDriveAuthAll(){
  driveAuth = { token:'', exp:0, email:'', last:0 };
  const store = driveStore();
  if (store){
    try{ store.removeItem(DRIVE_TOKEN_KEY); store.removeItem(DRIVE_LAST_KEY); }catch(e){}
  }
  syncDriveStatusUI();
}
function hadDriveBefore(){
  return !!(driveAuth.email || Number(driveAuth.last));
}
function driveMinutesLeft(){
  if (!driveAuth.token) return 0;
  return Math.max(0, Math.round((Number(driveAuth.exp) - Date.now()) / 60000));
}
/* 중계 모드인가 — 주소가 채워져 있으면 중계를 기본 경로로 쓴다 */
function proxyMode(){ return !!DRIVE_PROXY_URL; }

function firebaseUserEmail(){
  try{
    const auth = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth() : null;
    const user = auth && auth.currentUser;
    return (user && user.email) ? String(user.email).toLowerCase() : '';
  }catch(e){ return ''; }
}

/* Firebase ID 토큰 — SDK 가 만료 직전에 알아서 갱신해 준다(1시간 문제 없음) */
async function driveIdToken(force){
  try{
    const auth = (typeof firebase !== 'undefined' && firebase.auth) ? firebase.auth() : null;
    const user = auth && auth.currentUser;
    if (!user || typeof user.getIdToken !== 'function') return '';
    return await user.getIdToken(!!force);
  }catch(e){ console.warn('[drive idtoken]', e); return ''; }
}

/* 중계 웹앱 호출 — 실패하면 {ok:false,...} 를 Error 로 바꿔 던진다 */
async function driveProxy(payload, opts){
  const quiet = !!(opts && opts.quiet);
  if (isAgentAccount()){   /* 드라이브 중계(Apps Script)는 사장님 Google 계정만 허용 — 에이전트 계정은 안내만 */
    const e = new Error(`비서·에이전트 계정에서는 ☁️ 드라이브 업로드를 쓸 수 없어요 — 사장님 Google 계정(${OWNER_EMAIL}) 전용입니다. ${MAX_FILE_MB}MB 이하 파일은 웹 파일함으로 올릴 수 있어요.`);
    e.code = 'agent_restricted';
    if (!quiet) showDriveHint(e.message);
    throw e;
  }
  if (!DRIVE_PROXY_URL) throw new Error('드라이브 중계 주소가 아직 설정되지 않았어요');
  const body = { ...payload };
  let token = await driveIdToken(false);
  if (!token){
    if (!quiet) showDriveHint('먼저 Google 계정으로 로그인해 주세요.');
    throw new Error('Google 로그인이 필요해요 — 페이지를 새로 열고 로그인한 뒤 다시 시도해 주세요');
  }
  for (let attempt = 0; attempt < 2; attempt++){
    body.idToken = token;
    let res;
    try{
      res = await fetch(DRIVE_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },  /* 프리플라이트 없는 단순 요청 */
        body: JSON.stringify(body),
        redirect: 'follow',
      });
    }catch(e){
      driveProxyState = 'error'; driveProxyError = '연결 실패';
      throw new Error('드라이브 중계에 연결하지 못했어요 — 네트워크를 확인하고 다시 시도해 주세요');
    }
    let out = null;
    try{ out = await res.json(); }
    catch(e){
      console.error('[drive proxy] bad json, HTTP', res.status);
      throw new Error('드라이브 중계 응답을 읽지 못했어요 — 잠시 뒤 다시 시도해 주세요');
    }
    if (out && out.ok){ driveProxyState = 'ok'; driveProxyError = ''; return out; }

    const code = String((out && out.error) || '');
    /* 토큰이 만료·무효면 새 토큰으로 한 번만 더 */
    if ((code === 'invalid_token' || code === 'no_token') && attempt === 0){
      const fresh = await driveIdToken(true);
      if (fresh){ token = fresh; continue; }
    }
    driveProxyState = 'error';
    console.error('[drive proxy]', code, (out && out.message) || '');   // 원문은 콘솔에만 남긴다 (L-2)
    driveProxyError = '드라이브 연결에 문제가 있어요';
    let msg = driveProxyError;
    if (code === 'invalid_token' || code === 'no_token') msg = 'Google 로그인 정보가 만료됐어요 — 페이지를 새로고침한 뒤 다시 시도해 주세요';
    else if (code === 'wrong_email') msg = '허용된 계정으로 로그인한 뒤 다시 시도해 주세요';
    else if (code === 'email_not_verified') msg = '로그인한 계정의 이메일 인증을 확인해 주세요';
    else if (code === 'server_error') msg = '드라이브 작업을 마치지 못했어요 — 잠시 뒤 다시 시도해 주세요';
    const err = new Error(msg);
    err.code = code; err.status = res.status;
    throw err;
  }
  throw new Error('드라이브 중계에 실패했어요');
}

/* 배포 상태 점검(조용히) — 실패해도 업로드 때 다시 시도한다 */
async function proxyPing(announce){
  if (!proxyMode()) return false;
  /* 비서·에이전트 계정: 드라이브 중계는 사장님 Google 계정 전용이라 점검을 건너뛴다(오류 소음 방지) */
  if (isAgentAccount()){ driveProxyState = 'agent'; driveProxyError = ''; syncDriveStatusUI(); return false; }
  try{
    const out = await driveProxy({ action: 'ping' }, { quiet: true });
    driveProxyState = (out && out.ok) ? 'ok' : 'error';
    driveProxyError = (out && out.ok) ? '' : ((out && (out.message || out.error)) || '');
  }catch(e){
    driveProxyState = 'error';
    driveProxyError = (e && e.message) || '';
  }
  syncDriveStatusUI();
  if (announce) toast(driveProxyState === 'ok' ? '☁️ 드라이브 중계 정상' : `드라이브 중계 점검 실패 — ${driveProxyError}`);
  return driveProxyState === 'ok';
}

function driveReady(){
  /* 중계 모드: Firebase 로그인만 되어 있으면 언제나 준비 완료(만료 없음).
     단, 드라이브 중계는 사장님 Google 계정 전용이라 비서·에이전트 계정은 제외한다. */
  if (proxyMode()) return !!firebaseUserEmail() && !isAgentAccount();
  return !!driveAuth.token && Number(driveAuth.exp) > Date.now() + 30000;
}
/* 팝업 로그인 결과의 credential.accessToken 을 곧바로 드라이브 토큰으로 채택한다 */
function useDriveCredential(res){
  const cred = res && res.credential;
  const token = cred && cred.accessToken;
  if (!token) return false;
  const secs = Number(cred.expiresIn);
  driveAuth = {
    token: String(token),
    /* expiresIn 이 없으면 보수적으로 50분 (구글 기본 3600초) */
    exp: Date.now() + (secs > 0 ? secs * 1000 : 50 * 60 * 1000),
    email: (res.user && res.user.email) || driveAuth.email || '',
    last: Date.now(),
  };
  saveDriveAuth();
  syncDriveStatusUI();
  return true;
}
function syncDriveStatusUI(){
  const el = $('#driveStatus');
  const btn = $('#driveConnectBtn');
  const note = $('#driveNote');
  const ready = driveReady();
  const email = driveAuth.email || '';
  /* 비서·에이전트 계정 — 드라이브 중계(Apps Script)는 사장님 Google 계정만 허용하므로 비활성 안내 */
  const agentWho = firebaseUserEmail();
  if (agentWho && isAgentAccount(agentWho)){
    if (el){
      el.classList.remove('is-on');
      el.classList.add('is-warn');
      el.title = `비서·에이전트 계정(${agentWho})으로 로그인했어요\n☁️ 드라이브 업로드는 사장님 Google 계정(${OWNER_EMAIL}) 전용이라 이 계정에서는 쓸 수 없어요. ${MAX_FILE_MB}MB 이하 파일은 웹 파일함에 올릴 수 있어요.`;
      const alabel = el.querySelector('span');
      if (alabel) alabel.textContent = '에이전트 계정 · 드라이브 비활성';
    }
    if (btn) btn.hidden = true;
    if (note){ note.hidden = false; note.textContent = `☁️ 드라이브 업로드는 사장님 Google 계정(${OWNER_EMAIL}) 전용이에요. 채팅 파일은 ${MAX_FILE_MB}MB 이하까지 웹 파일함에 올릴 수 있어요.`; }
    return;
  }
  /* 중계 모드 — 팝업 재연결이 필요 없으므로 상태만 알려 준다 */
  if (proxyMode()){
    const who = firebaseUserEmail();
    if (el){
      el.classList.remove('is-on', 'is-warn');
      const label = el.querySelector('span');
      if (!who){
        el.title = 'Google 로그인 후에는 ☁️ 드라이브가 자동으로 붙어 있어요(팝업 없음) — 지금은 로그인 전이에요';
        if (label) label.textContent = '로그인 후 자동 사용';
      } else if (driveProxyState === 'error'){
        el.classList.add('is-warn');
        el.title = `드라이브 중계 점검 실패: ${driveProxyError || '잠시 후 다시'}\n로그인은 그대로라 업로드할 때 다시 시도해요.`;
        if (label) label.textContent = '드라이브 중계 점검 필요';
      } else {
        el.classList.add('is-on');
        el.title = `드라이브 연결됨 · ${who}\nApps Script 중계(내 구글 계정)로 올려서 1시간 만료가 없어요. 팝업도 필요 없습니다.`;
        if (label) label.textContent = '드라이브 연결됨 · 자동 유지';
      }
    }
    if (btn){ btn.hidden = true; }
    if (note){ note.hidden = true; note.textContent = ''; }
    return;
  }
  if (btn) btn.hidden = false;
  if (el){
    el.classList.remove('is-on', 'is-warn');
    const label = el.querySelector('span');
    if (ready){
      el.classList.add('is-on');
      el.title = `드라이브 연결됨${email ? ' · ' + email : ''} (남은 시간 약 ${driveMinutesLeft()}분 · 구글 토큰 수명 1시간)\n창을 닫아도 만료 전에는 그대로 쓰고, 만료돼도 업로드할 때 팝업 한 번이면 자동으로 다시 이어져요.`;
      if (label) label.textContent = '드라이브 연결됨 · 업로드 가능';
    } else if (hadDriveBefore()){
      el.classList.add('is-warn');
      el.title = `이전에 연결했던 ${email || 'Google'} 계정의 토큰이 만료됐어요.\n구글 액세스 토큰은 1시간 동안만 유효해요 — '↻ 드라이브 재연결'을 한 번 누르면 동의 화면 없이 바로 붙어요.`;
      if (label) label.textContent = '드라이브 재연결 필요';
    } else {
      el.title = '☁️ 드라이브 연결을 누르면 구글 동의 한 번으로 업로드할 수 있어요 (1시간 유지 · 만료되면 버튼 한 번으로 복구)';
      if (label) label.textContent = '드라이브 연결 안 됨';
    }
  }
  if (btn) btn.textContent = ready ? '↻ 다시 연결' : (hadDriveBefore() ? '↻ 드라이브 재연결' : '☁️ 드라이브 연결');
  if (note){
    note.hidden = ready || !hadDriveBefore();
    note.textContent = (!ready && hadDriveBefore())
      ? `드라이브는 연결됐던 ${email || '구글'} 계정으로 이어집니다. 구글 로그인 토큰은 1시간 동안만 유효해서 만료되면 위 '↻ 드라이브 재연결'을 한 번 누르면 돼요(이미 동의한 계정은 동의 화면 없이 바로 붙고, 업로드할 때도 자동으로 다시 시도해요).`
      : '';
  }
}
function showDriveHint(msg){
  const st = $('#duStatus');
  if (st) st.textContent = msg;
  const hint = $('#upTargetHint');
  if (hint) hint.textContent = msg;
}

/* 팝업이 겹치지 않게 진행 중인 연결을 공유한다 */
let driveConnectPromise = null;

function drivePopupProvider(){
  const provider = new firebase.auth.GoogleAuthProvider();
  /* 중계 모드에서는 드라이브 민감 스코프를 요청하지 않는다 —
     요청하면 "Google에서 확인하지 않은 앱" 경고가 다시 뜬다. */
  if (!proxyMode()) provider.addScope(DRIVE_SCOPE);
  /* 예전에는 prompt:'consent' 로 매번 동의 화면을 다시 눌렀다.
     이미 동의한 계정은 그대로 통과하도록 prompt 를 붙이지 않는다. */
  return provider;
}

/* opts.quiet: 업로드 중 자동 복구처럼 조용히 시도할 때(실패 토스트 없이 false) */
async function connectDrive(opts){
  const quiet = !!(opts && opts.quiet);
  if (driveReady()) return true;
  if (isAgentAccount()){
    const msg = `비서·에이전트 계정(@pickle-office.local)에서는 ☁️ 드라이브 업로드를 쓸 수 없어요 — 드라이브는 사장님 Google 계정(${OWNER_EMAIL}) 전용입니다. ${MAX_FILE_MB}MB 이하 파일은 웹 파일함으로 올릴 수 있어요.`;
    if (!quiet){ showDriveHint(msg); toast('드라이브 업로드는 사장님 Google 계정 전용이에요'); }
    return false;
  }
  if (driveConnectPromise) return driveConnectPromise;
  driveConnectPromise = (async () => {
    if (typeof firebase === 'undefined' || !firebase.auth){
      if (!quiet){
        showDriveHint('지금은 로그인 없는 미리보기 모드예요 — 실제 페이지에서 Google 로그인한 뒤 ☁️ 드라이브 연결을 눌러 주세요.');
        toast('미리보기 모드예요 — 실제 페이지에서 로그인 후 드라이브를 연결할 수 있어요');
      }
      return false;
    }
    const auth = firebase.auth();
    const user = auth.currentUser;
    if (!user){
      if (!quiet){ showDriveHint('먼저 Google 계정으로 로그인해 주세요.'); toast('먼저 Google 계정으로 로그인해 주세요'); }
      return false;
    }
    const provider = drivePopupProvider();
    if (!quiet) showDriveHint('☁️ 드라이브 연결 중…');
    try{
      let res = null;
      /* 로그인 세션이 남아 있으면 재인증 팝업 — 이미 동의한 계정은 동의 화면 없이 통과한다 */
      if (typeof user.reauthenticateWithPopup === 'function'){
        try{ res = await user.reauthenticateWithPopup(provider); }
        catch(e){
          const code = String((e && e.code) || '');
          if (!/popup-closed|cancelled|canceled|popup-blocked|operation-not-supported|web-storage-unsupported/i.test(code)) throw e;
          res = null;
        }
      }
      if (!res) res = await auth.signInWithPopup(provider);
      if (!useDriveCredential(res)) throw new Error('드라이브 권한 토큰을 받지 못했어요 — 동의 화면에서 “계속”을 눌러 주세요');
      if (quiet){
        toast('☁️ 드라이브 연결을 자동으로 다시 붙였어요');
      } else {
        showDriveHint('☁️ 구글 드라이브 연결 완료 — 이제 드라이브 폴더로 바로 올릴 수 있어요.');
        toast('☁️ 구글 드라이브 연결 완료');
      }
      return true;
    }catch(err){
      console.warn('[drive auth]', err);
      const code = String((err && (err.code || err.error)) || '');
      const text = String((err && err.message) || '');
      let msg;
      if (/popup-closed|cancelled|canceled/i.test(code)) msg = '드라이브 연결을 취소했어요 — 필요할 때 다시 눌러 주세요.';
      else if (/popup-blocked|popup/i.test(code)) msg = '팝업이 막혔어요 — 주소창의 팝업 차단을 풀고 다시 눌러 주세요.';
      else if (/access_denied|access-denied|scope|consent|invalid_request/i.test(code + ' ' + text)) msg = `구글 동의 화면에서 드라이브 권한이 막혔어요(테스트 앱 제한일 수 있어요). ${MAX_FILE_MB}MB 이하 파일은 웹 파일함에 그대로 올릴 수 있고, 큰 파일은 폴더 그림을 눌러 드라이브에서 직접 올려 주세요.`;
      else if (/unauthorized-domain/i.test(code)) msg = '이 주소가 Firebase Auth 승인 도메인에 없어요 — Google 로그인 허용 도메인 설정을 확인해야 해요.';
      else if (/network|timeout/i.test(code + ' ' + text)) msg = '구글 연결이 잠시 끊겼어요 — 네트워크를 확인하고 다시 눌러 주세요.';
      else msg = text || '드라이브 연결에 실패했어요 — 다시 시도해 주세요';
      if (!quiet){ showDriveHint(msg); toast(msg); }
      return false;
    }
  })();
  try{ return await driveConnectPromise; }
  finally{ driveConnectPromise = null; }
}

function driveError(status, text){
  let detail = '';
  try{
    const j = JSON.parse(text);
    detail = (j && j.error && (j.error.message || j.error.status)) || '';
  }catch(e){ detail = String(text || '').replace(/<[^>]*>/g, ' ').slice(0, 120); }
  if (detail) console.error('[drive]', status, detail);   // 상세는 콘솔에만 (L-2)
  let msg;
  if (!status) msg = '드라이브 업로드에 실패했어요 — 연결을 확인해 주세요';
  else if (status === 401){ clearDriveAuth({ keepEmail: true }); msg = '드라이브 연결이 만료됐어요 — 새 토큰을 자동으로 받지 못했어요. ↻ 드라이브 재연결을 한 번 눌러 주세요(이미 동의한 계정은 동의 화면 없이 바로 붙어요)'; }
  else if (status === 403) msg = `이 폴더에 쓸 권한이 없어요(공유 설정·Drive 권한 확인). ${MAX_FILE_MB}MB 이하 파일은 웹 파일함에 올릴 수 있어요`;
  else if (status === 404) msg = '드라이브 폴더를 찾지 못했어요 — 폴더가 남아 있는지 확인해 주세요';
  else if (status === 429) msg = '구글 요청 한도를 넘었어요 — 잠시 뒤 다시 시도해 주세요';
  else msg = '드라이브 업로드에 실패했어요 — 잠시 뒤 다시 시도해 주세요';
  const err = new Error(msg);
  err.status = status;
  return err;
}

function driveAuthHeader(){
  return { Authorization: 'Bearer ' + driveAuth.token };
}

/* 만료된 토큰(401)이면 팝업 1회로 새 토큰을 받아 같은 요청을 한 번 더 시도한다 */
async function withDriveAuthRetry(run){
  try{
    return await run();
  }catch(err){
    if (!err || Number(err.status) !== 401) throw err;
    console.warn('[drive] 401 — 새 토큰을 받아 한 번 더 시도');
    clearDriveAuth({ keepEmail: true });
    const ok = await connectDrive({ quiet: true });
    if (!ok) throw err;
    return await run();
  }
}

async function createDriveFolder(name, parentId){
  /* 중계 모드: 웹앱이 같은 이름 폴더가 있으면 그대로, 없으면 만들어 준다 */
  if (proxyMode()) return driveProxy({ action: 'ensureFolder', parentId, name });
  return withDriveAuthRetry(async () => {
    const res = await fetch(`${DRIVE_FILES_API}?supportsAllDrives=true&fields=${encodeURIComponent('id,name,webViewLink')}`, {
      method: 'POST',
      headers: { ...driveAuthHeader(), 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] }),
    });
    if (!res.ok) throw driveError(res.status, await res.text());
    return res.json();
  });
}

function putDriveBytes(location, blob, onProgress){
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', location, true);
    xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300){
        try{ resolve(JSON.parse(xhr.responseText || '{}')); }catch(e){ resolve({}); }
      } else {
        reject(driveError(xhr.status, xhr.responseText));
      }
    };
    xhr.onerror = () => reject(new Error('업로드 중 연결이 끊겼어요 — 다시 시도해 주세요'));
    xhr.send(blob);
  });
}

/* 파일 하나를 드라이브 폴더로 업로드한다. 4MB가 넘으면 resumable(조각) 업로드 */
async function uploadToDrive(blob, fileMeta, folderId, onProgress){
  const size = (blob && blob.size) || (fileMeta && fileMeta.size) || 0;
  /* 중계 모드: 25MB 이하는 Apps Script 로, 그보다 큰 파일만 구글 직접 업로드(OAuth) */
  if (proxyMode() && size <= DRIVE_PROXY_MAX){
    if (onProgress) onProgress(0.15);
    const dataUrl = await readAsDataURL(blob);
    const s = String(dataUrl || '');
    const comma = s.indexOf(',');
    if (comma < 0) throw new Error('파일을 읽지 못했어요 — 다시 붙여 주세요');
    if (onProgress) onProgress(0.45);
    const out = await driveProxy({
      action: 'upload',
      folderId,
      fileName: (fileMeta && fileMeta.name) || (blob && blob.name) || 'file',
      mimeType: (blob && blob.type) || (fileMeta && fileMeta.mime) || 'application/octet-stream',
      base64Data: s.slice(comma + 1),
    });
    if (onProgress) onProgress(1);
    return {
      id: out.id, name: out.name, mimeType: out.mimeType, size: out.size,
      webViewLink: out.webViewLink, downloadUrl: out.downloadUrl, thumbnailLink: out.thumbnailLink,
    };
  }
  if (!driveReady()){
    if (isAgentAccount()) throw new Error(`비서·에이전트 계정에서는 ☁️ 드라이브 업로드를 쓸 수 없어요 — 사장님 Google 계정(${OWNER_EMAIL}) 전용입니다`);
    const ok = await connectDrive();
    if (!ok) throw new Error('드라이브 연결이 필요해요 — ☁️ 드라이브 연결을 눌러 주세요');
  }
  return withDriveAuthRetry(() => uploadToDriveOnce(blob, fileMeta, folderId, onProgress));
}

async function uploadToDriveOnce(blob, fileMeta, folderId, onProgress){
  const name = (fileMeta && fileMeta.name) || 'file';
  const mime = (blob && blob.type) || (fileMeta && fileMeta.mime) || 'application/octet-stream';
  const size = (blob && blob.size) || (fileMeta && fileMeta.size) || 0;
  const fields = encodeURIComponent(DRIVE_FIELDS);
  const meta = { name, parents: [folderId] };

  if (size > 4 * 1024 * 1024){
    const init = await fetch(`${DRIVE_UPLOAD_API}?uploadType=resumable&supportsAllDrives=true&fields=${fields}`, {
      method: 'POST',
      headers: {
        ...driveAuthHeader(),
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mime,
        'X-Upload-Content-Length': String(size),
      },
      body: JSON.stringify(meta),
    });
    if (!init.ok) throw driveError(init.status, await init.text());
    const location = init.headers.get('Location');
    if (!location) throw new Error('드라이브 업로드 주소를 받지 못했어요');
    return putDriveBytes(location, blob, onProgress);
  }

  const boundary = 'pickle' + Date.now().toString(36);
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(meta),
    `\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--\r\n`,
  ]);
  const res = await fetch(`${DRIVE_UPLOAD_API}?uploadType=multipart&supportsAllDrives=true&fields=${fields}`, {
    method: 'POST',
    headers: { ...driveAuthHeader(), 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) throw driveError(res.status, await res.text());
  if (onProgress) onProgress(1);
  return res.json();
}

function driveAttachment(meta, target, ts, localId){
  const fid = (meta && (meta.id || meta.driveFileId)) || '';
  if (!fid) throw new Error('드라이브 파일 ID를 받지 못했어요');
  return {
    id: localId || ('d_' + fid),
    name: (meta && meta.name) || 'file',
    mime: (meta && meta.mimeType) || 'application/octet-stream',
    size: Number(meta && meta.size) || 0,
    storage: 'drive',
    driveFileId: fid,
    webViewLink: (meta && meta.webViewLink) || DRIVE_FILE_URL(fid),
    downloadUrl: DRIVE_DL_URL(fid),
    thumbnailLink: (meta && meta.thumbnailLink) || DRIVE_THUMB_URL(fid, 512),
    folderId: (target && target.folderId) || '',
    project: (target && target.project) || '',
    projectName: (target && target.projectName) || '',
    date: (target && target.date) || '',
    ts, from: me.handle,
  };
}

function dataUrlToFile(a){
  try{
    const s = String((a && a.dataUrl) || '');
    const i = s.indexOf(',');
    if (i < 0) return null;
    const mime = (s.slice(5, i).split(';')[0]) || (a && a.mime) || 'application/octet-stream';
    const bin = atob(s.slice(i + 1));
    const arr = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
    return new File([arr], (a && a.name) || 'file', { type: mime });
  }catch(e){ return null; }
}

/* 드라이브 파일 메타를 파일함(rooms/main/files)과 가벼운 목록(rooms/main/drive/files)에 함께 남긴다 */
async function registerDriveFile(att, msgId){
  await apiPut(`${ROOM}/files/${att.id}`, { ...att, msgId });
  try{ await apiPut(`${ROOM}/drive/files/${att.id}`, { ...att, msgId }); }
  catch(e){ console.warn('[drive index]', e); }
}

/* ---------- ☁️ 파일함에서 드라이브로 올리기 (모달) ---------- */
function renderDuProjects(){
  const sel = $('#duProject');
  if (!sel) return;
  const projects = driveProjects();
  sel.innerHTML = projects.map(p => `<option value="${esc(p.key)}">${esc((p.emoji ? p.emoji + ' ' : '') + (p.name || p.key))}</option>`).join('');
  renderDuDates();
}
function renderDuDates(){
  const pSel = $('#duProject');
  const dSel = $('#duDate');
  if (!pSel || !dSel) return;
  const p = driveProjects().find(x => x.key === pSel.value);
  const dates = p ? driveDates(p) : [];
  dSel.innerHTML = [
    `<option value="__project__">📁 프로젝트 폴더 바로 아래</option>`,
    ...dates.map(x => `<option value="${esc(x.name)}"${x.name === todayKST() ? ' selected' : ''}>📅 ${esc(x.name)}</option>`),
    `<option value="__new__">＋ 새 날짜 폴더 만들기</option>`,
  ].join('');
  if (dates.some(x => x.name === todayKST())) dSel.value = todayKST();
  toggleDuNewDate();
}
function toggleDuNewDate(){
  const dSel = $('#duDate');
  const field = $('#duNewDateField');
  const input = $('#duNewDate');
  if (!dSel || !field) return;
  const isNew = dSel.value === '__new__';
  field.hidden = !isNew;
  if (isNew && input && !input.value) input.value = todayKST();
}
function openDriveUploadModal(){
  const modal = $('#driveUploadModal');
  if (!modal) return;
  renderDuProjects();
  const st = $('#duStatus');
  if (st) st.textContent = isAgentAccount()
    ? `비서·에이전트 계정에서는 ☁️ 드라이브 업로드를 쓸 수 없어요 — 사장님 Google 계정(${OWNER_EMAIL}) 전용입니다. ${MAX_FILE_MB}MB 이하 파일은 채팅의 웹 파일함으로 올려 주세요.`
    : (proxyMode()
      ? (driveReady() ? '' : '먼저 Google 로그인해 주세요 — 로그인만 되면 팝업 없이 바로 올릴 수 있어요.')
      : (driveReady() ? '' : (hadDriveBefore()
        ? '드라이브 토큰이 만료됐어요(구글 정책상 1시간). 올리기를 누르면 팝업 한 번으로 바로 다시 연결해 이어서 올려요.'
        : '먼저 ☁️ 드라이브 연결(구글 동의 1회)이 필요해요. 올리기를 누르면 바로 연결 창이 떠요.')));
  modal.hidden = false;
}
function closeDriveUploadModal(){
  const modal = $('#driveUploadModal');
  if (modal) modal.hidden = true;
}

async function runDriveUpload(){
  const st = $('#duStatus');
  const files = Array.from(($('#duFile') && $('#duFile').files) || []);
  const say = (t) => { if (st) st.textContent = t; };
  if (!files.length){ say('올릴 파일을 골라 주세요.'); return; }
  if (isAgentAccount()){
    say(`비서·에이전트 계정에서는 ☁️ 드라이브 업로드를 쓸 수 없어요 — 사장님 Google 계정(${OWNER_EMAIL}) 전용입니다. ${MAX_FILE_MB}MB 이하 파일은 채팅의 웹 파일함으로 올려 주세요.`);
    return;
  }
  const pSel = $('#duProject');
  const dSel = $('#duDate');
  const newInput = $('#duNewDate');
  const p = driveProjects().find(x => x.key === (pSel && pSel.value));
  if (!p){ say('프로젝트 폴더 정보가 없어요 — 폴더를 다시 불러와 주세요.'); return; }

  if (!driveReady()){
    say('☁️ 구글 드라이브 연결 중… (동의 창이 뜨면 “계속”을 눌러 주세요)');
    const ok = await connectDrive();
    if (!ok){ say('드라이브 연결이 안 돼 올리지 못했어요. 위 안내를 확인해 주세요.'); return; }
  }

  const startBtn = $('#duStart');
  if (startBtn){ startBtn.disabled = true; startBtn.textContent = '올리는 중…'; }
  const ts = Date.now();
  const msgId = `m${ts}-${Math.random().toString(36).slice(2, 6)}`;
  const uploaded = [];
  try{
    let folderId = p.id;
    let date = '';
    if (dSel && dSel.value === '__new__'){
      const name = String((newInput && newInput.value) || '').trim() || todayKST();
      say(`📁 ${p.name || p.key} / ${name} 폴더를 만드는 중…`);
      const folder = await createDriveFolder(name, p.id);
      folderId = folder.id;
      date = name;
      try{
        await apiPatch(`${ROOM}/drive/projects/${p.key}/dates/${name}`, {
          id: folder.id, name, url: folder.webViewLink || DRIVE_FOLDER_URL(folder.id),
        });
        await apiPatch(`${ROOM}/drive`, { updatedAt: Date.now() });
      }catch(e){ console.warn('[drive tree]', e); }
    } else if (dSel && dSel.value && dSel.value !== '__project__'){
      const d = driveDates(p).find(x => x.name === dSel.value);
      if (d){ folderId = d.id; date = d.name; }
    }

    const target = { folderId, project: p.key, projectName: p.name || p.key, date };
    let i = 0;
    for (const file of files){
      i++;
      const label = `${p.name || p.key}${date ? ' / ' + date : ''}`;
      say(`☁️ ${label} 에 올리는 중… (${i}/${files.length}) ${file.name}`);
      const meta = await uploadToDrive(file, { name: file.name, mime: file.type, size: file.size }, folderId, (prog) => {
        if (i === files.length || prog >= 1) say(`☁️ ${label} (${i}/${files.length}) ${Math.round((prog || 0) * 100)}%`);
      });
      const att = driveAttachment(meta, target, Date.now());
      uploaded.push(att);
      await registerDriveFile(att, msgId);
    }

    if (uploaded.length){
      const where = `${p.name || p.key}${date ? ' / ' + date : ''}`;
      await apiPut(`${ROOM}/messages/${msgId}`, {
        from: me.handle, name: me.name, ts,
        text: `☁️ 드라이브 ${where} 폴더에 ${uploaded.length}개를 올렸어요.`,
        attachments: uploaded,
      });
      state.messages[msgId] = { from: me.handle, name: me.name, ts,
        text: `☁️ 드라이브 ${where} 폴더에 ${uploaded.length}개를 올렸어요.`, attachments: uploaded };
      uploaded.forEach(a => { state.files[a.id] = { ...a, msgId }; });
      indexMessages();
      renderChat(); renderFileBox();
      loadMessages();
      HOOKS.forEach(url => {
        fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: msgId, hasAttachments: true, attachmentCount: uploaded.length }) }).catch(() => {});
      });
      say(`✅ ${uploaded.length}개를 드라이브에 올렸어요.`);
      const input = $('#duFile'); if (input) input.value = '';
      toast(`☁️ 드라이브에 ${uploaded.length}개 올렸어요`);
      loadDriveTree();
    }
  }catch(err){
    console.warn('[drive upload]', err);
    say((uploaded.length ? `✅ ${uploaded.length}개는 올라갔어요. ` : '') + (err && err.message ? err.message : '드라이브 업로드에 실패했어요'));
    if (uploaded.length) toast(`☁️ ${uploaded.length}개 올림 · 일부 실패`);
  }finally{
    if (startBtn){ startBtn.disabled = false; startBtn.textContent = '드라이브에 올리기'; }
  }
}

/* =========================================================
   라이트박스
   ========================================================= */
let lbCurrent = null;
function openLightbox(att){
  if (!att) return;
  const src = mediaUrlFor(att, 1600);
  if (!src) return;
  lbCurrent = att;
  const lb = $('#lightbox');
  if (!lb) return;
  const img = $('#lbImg');
  img.src = src;
  img.alt = att.name || '사진';
  $('#lbName').textContent = att.name || '사진';
  $('#lbMeta').textContent = [fmtSize(att.size), att.from || '', fmtDate(att.ts), isDriveAtt(att) ? '☁️ 드라이브' : ''].filter(Boolean).join(' · ');
  lb.hidden = false;
}
function closeLightbox(){
  const lb = $('#lightbox');
  if (!lb) return;
  lb.hidden = true;
  const img = $('#lbImg'); if (img) img.removeAttribute('src');
}

/* =========================================================
   채팅 렌더
   ========================================================= */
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
    const clean = safeUrl(raw);
    if (clean && /^https?:\/\//i.test(clean)){
      out += `<a class="chat-link" href="${esc(clean)}" target="_blank" rel="noopener noreferrer">${esc(clean)}</a>${renderPlain(trail)}`;
    } else {
      out += renderPlain(m[0]);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out += renderPlain(s.slice(last));
  return out;
}

function attachmentsHTML(m){
  const atts = attachmentsOf(m);
  if (!atts.length) return '';
  const imgs = atts.filter(isImageAtt);
  const docs = atts.filter(a => !isImageAtt(a));
  return `<div class="atts">
    ${imgs.length ? `<div class="att-thumbs">${imgs.map(a => `
      <button type="button" class="att-thumb-btn" data-img="${esc(a.id)}" title="${esc(a.name || '')} · ${esc(fmtSize(a.size))}${isDriveAtt(a) ? ' · ☁️ 드라이브' : ''}">
        <img src="${esc(mediaUrlFor(a, 320))}" alt="${esc(a.name || '사진')}" loading="lazy" />
      </button>`).join('')}</div>` : ''}
    ${docs.map(a => isDriveAtt(a) ? `
      <div class="att-file att-drive">
        <span class="af-ic">${fileIcon(a)}</span>
        <a class="af-txt" href="${esc(downloadUrlFor(a))}" target="_blank" rel="noopener" title="누르면 바로 다운로드" style="text-decoration:none;color:inherit">
          <span class="af-name">${esc(a.name || 'file')}</span>
          <span class="af-size">${esc(fmtSize(a.size))} · ☁️ 드라이브 · 누르면 다운로드</span>
        </a>
        <a class="att-open" href="${esc(openUrlFor(a))}" target="_blank" rel="noopener" title="드라이브에서 열기">열기 ↗</a>
      </div>` : `
      <a class="att-file" href="${esc(downloadUrlFor(a))}" download="${esc(a.name || 'file')}" title="다운로드">
        <span class="af-ic">${fileIcon(a)}</span>
        <span class="af-txt">
          <span class="af-name">${esc(a.name || 'file')}</span>
          <span class="af-size">${esc(fmtSize(a.size))} · 다운로드</span>
        </span>
      </a>`).join('')}
  </div>`;
}

function renderChat(){
  const log = $('#chatLog');
  if (!log) return;
  const room = activeRoom;
  const tab = ROOM_TABS[room] || ROOM_TABS.main;

  const items = Object.entries(messagesOf(room))
    .map(([id, m]) => ({ id, ...m }))
    .filter(m => m && (m.text || attachmentsOf(m).length))
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));

  if (!items.length){
    log.innerHTML = `<div class="empty">${tab.empty}</div>`;
    lastChatCountByRoom[room] = 0;
    return;
  }

  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  const grew = items.length !== lastChatCountByRoom[room];

  log.innerHTML = items.map(m => {
    const mem = memberByHandle(m.from);
    const who = m.name || (mem || {}).name || String(m.from || '').replace('@', '');
    const color = safeColor(mem && mem.color);
    const emoji = (mem && mem.emoji) || (m.from === '@AX전문가' ? '🧠' : m.from === '@기문전문가' ? '☯️' : (m.from === '@명리대가' || m.from === '@명리전문가') ? '🧭' : '🙂');
    const isMe = m.from === me.handle;
    return `<div class="msg ${isMe ? 'is-me' : ''}" data-msgid="${esc(m.id)}">
      <span class="av" style="background:${esc(color)}">${esc(emoji)}</span>
      <div class="body">
        <div class="meta"><span class="who">${esc(who)}</span><span>${esc(timeOf(m.ts))}</span></div>
        ${m.text ? `<div class="text">${linkify(m.text)}</div>` : ''}
        ${attachmentsHTML(m)}
        <button type="button" class="to-task" data-msg="${esc(m.id)}">＋ 업무로 등록</button>
      </div>
    </div>`;
  }).join('');

  $$('.to-task', log).forEach(btn => {
    btn.addEventListener('click', () => openTaskModal(btn.getAttribute('data-msg')));
  });
  $$('[data-img]', log).forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-img');
      const owner = allMessagesList()
        .find(mm => attachmentsOf(mm).some(a => a.id === id));
      const att = owner ? attachmentsOf(owner).find(a => a.id === id) : null;
      if (att) openLightbox(att);
    });
  });

  if (settings.autoScroll && (nearBottom || grew)) log.scrollTop = log.scrollHeight;
  lastChatCountByRoom[room] = items.length;
}

/* =========================================================
   🏢 전체 비서실 | 🧠 AX 전용 방 — 방 탭
   ========================================================= */
function bumpRoomUnread(room, n){
  if (!ROOM_TABS[room]) return;
  roomUnread[room] = (roomUnread[room] || 0) + (n || 1);
  syncRoomTabs();
}
function syncRoomTabs(){
  const tabs = $('#roomTabs');
  if (tabs){
    $$('.room-tab', tabs).forEach(btn => {
      const on = btn.getAttribute('data-room') === activeRoom;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }
  const card = $('#chat');
  if (card) card.setAttribute('data-room', activeRoom);
  const tab = ROOM_TABS[activeRoom] || ROOM_TABS.main;
  const hint = $('#roomHint'); if (hint) hint.textContent = tab.hint;
  const input = $('#chatInput'); if (input) input.placeholder = tab.placeholder;
  ['main','ax','gimun','myeongri'].forEach(r => {
    const badge = $(ROOM_DEFS[r].badge);
    if (!badge) return;
    const n = roomUnread[r] || 0;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = n <= 0;
  });
}
function setActiveRoom(room){
  if (!ROOM_TABS[room]) room = 'main';
  activeRoom = room;
  roomUnread[room] = 0;
  try{ localStorage.setItem(ROOM_PREF_KEY, room); }catch(e){}
  syncRoomTabs();
  renderMentionBar();
  renderChat();
}
function initRoomTabs(){
  try{
    const saved = localStorage.getItem(ROOM_PREF_KEY);
    if (saved && ROOM_TABS[saved]) activeRoom = saved;
  }catch(e){}
  syncRoomTabs();
}

/* =========================================================
   📁 공유 파일함
   ========================================================= */
function collectFiles(){
  const seen = new Map();
  const allMsgs = allMessagesList();
  allMsgs.forEach(m => {
    attachmentsOf(m).forEach(a => {
      if (!a || !a.id) return;
      const prev = seen.get(a.id);
      if (!prev || (Number(a.ts) || 0) > (Number(prev.ts) || 0)) seen.set(a.id, { ...a, msgFrom: m.from });
    });
  });
  [...Object.values(state.files), ...Object.values(state.axFiles), ...Object.values(state.gimunFiles), ...Object.values(state.myeongriFiles)].forEach(a => {
    if (!a || !a.id || seen.has(a.id)) return;
    seen.set(a.id, a);
  });
  Object.values((state.drive && state.drive.files) || {}).forEach(a => {
    if (!a || !a.id || seen.has(a.id)) return;
    seen.set(a.id, a);
  });

  /* 같은 파일이 웹 파일함(base64)과 드라이브에 같이 있으면 드라이브 것만 보여 준다 */
  const byNameSize = new Map();
  const out = [];
  Array.from(seen.values())
    .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0))
    .forEach(a => {
      const key = `${String(a.name || '')}|${Number(a.size) || 0}`;
      const prev = byNameSize.get(key);
      if (!prev){ byNameSize.set(key, a); out.push(a); return; }
      if (!isDriveAtt(prev) && isDriveAtt(a)){
        byNameSize.set(key, a);
        out[out.indexOf(prev)] = a;
      }
    });
  return out.sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0));
}

function renderFileBox(){
  /* 2026-12-01 오빠 지시: 공유 파일함에는 개별 파일을 늘어놓지 않고 폴더만 보여 준다.
     파일은 채팅 말풍선의 첨부(미리보기·다운로드)와 드라이브 폴더 안에서 확인한다.
     → 이 함수는 이제 아무 것도 그리지 않는다(폴더는 renderDriveBox 담당). */
  const grid = $('#fileGrid');
  if (grid) grid.innerHTML = '';
}

/* =========================================================
   ☁️ 구글 드라이브 — 폴더 그림 · 올릴 곳 고르기
   ========================================================= */
function driveProjects(){
  const p = (state.drive && state.drive.projects) || {};
  return Object.entries(p)
    .map(([key, v]) => ({ key, ...(v || {}) }))
    .filter(v => v && safeDriveId(v.id))
    .sort((a, b) => (Number(a.order) || 99) - (Number(b.order) || 99));
}
function driveDates(project){
  const d = (project && project.dates) || {};
  return Object.entries(d)
    .map(([name, v]) => ({ name, ...(v || {}) }))
    .filter(v => v && safeDriveId(v.id))
    .sort((a, b) => String(b.name).localeCompare(String(a.name)));
}
function todayKST(){
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function renderDriveBox(){
  const box = $('#driveBox');
  if (!box) return;
  /* 폴더 주소도 DB에서 온다 → 스킴 검증(https/http)만, 아니면 기본 루트 링크 */
  const rootUrl = safeUrl(state.drive && state.drive.rootUrl) || DRIVE_FOLDER_URL(DRIVE_ROOT_ID);
  const rootLink = $('#driveRootLink');
  if (rootLink) rootLink.href = rootUrl;

  const projects = driveProjects();
  if (!projects.length){
    box.innerHTML = `<div class="drive-empty">드라이브 폴더 정보를 아직 못 받았어요. <button type="button" class="btn btn-ghost btn-tiny" id="driveReloadBtn">다시 불러오기</button></div>`;
    const rb = $('#driveReloadBtn');
    if (rb) rb.addEventListener('click', () => loadDriveTree(true));
    return;
  }
  const today = todayKST();
  box.innerHTML = `<div class="folder-grid">${projects.map(p => {
    const dates = driveDates(p);
    const purl = safeUrl(p.url) || DRIVE_FOLDER_URL(safeDriveId(p.id));
    return `<div class="folder-tile">
      <a class="ft-top" href="${esc(purl)}" target="_blank" rel="noopener" style="text-decoration:none;color:inherit" title="${esc(p.name || p.key)} 폴더 열기">
        <span class="folder-art"><span class="ft-emoji">${esc(p.emoji || '📁')}</span></span>
        <span class="ft-txt">
          <span class="ft-name">${esc(p.name || p.key)}</span>
          <span class="ft-sub">${dates.length ? dates.length + '개 날짜 폴더 · ' : ''}드라이브에서 열기 ↗</span>
        </span>
      </a>
      ${dates.length ? `<div class="folder-dates">${dates.slice(0, 4).map(x => `
        <a class="date-chip${x.name === today ? ' is-today' : ''}" href="${esc(safeUrl(x.url) || DRIVE_FOLDER_URL(safeDriveId(x.id)))}" target="_blank" rel="noopener">📅 ${esc(x.name)}</a>`).join('')}</div>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function uploadTargets(){
  const list = [{ value: LOCAL_TARGET, kind: 'local', label: `📎 웹 파일함 (${MAX_FILE_MB}MB까지)` }];
  driveProjects().forEach(p => {
    list.push({ value: `p:${p.key}`, kind: 'drive', folderId: p.id, project: p.key,
      projectName: p.name || p.key, date: '',
      label: `☁️ ${p.name || p.key} (프로젝트 폴더)` });
    driveDates(p).forEach(x => list.push({ value: `d:${p.key}:${x.name}`, kind: 'drive',
      folderId: x.id, project: p.key, projectName: p.name || p.key, date: x.name,
      label: `☁️ ${p.name || p.key} / ${x.name}` }));
  });
  return list;
}
function currentTarget(){
  const list = uploadTargets();
  return list.find(t => t.value === uploadTargetId) || list[0];
}
function renderUploadTargets(){
  const sel = $('#uploadTarget');
  const list = uploadTargets();
  let saved = '';
  try{ saved = localStorage.getItem(DRIVE_TARGET_KEY) || ''; }catch(e){}
  if (!list.some(t => t.value === uploadTargetId)){
    uploadTargetId = (saved && list.some(t => t.value === saved)) ? saved : LOCAL_TARGET;
  }
  if (!list.some(t => t.value === uploadTargetId)) uploadTargetId = LOCAL_TARGET;
  if (sel){
    sel.innerHTML = list.map(t => `<option value="${esc(t.value)}"${t.value === uploadTargetId ? ' selected' : ''}>${esc(t.label)}</option>`).join('');
  }
  const t = currentTarget();
  const hint = $('#upTargetHint');
  if (hint){
    hint.textContent = t.kind === 'drive'
      ? `구글 드라이브 ${t.projectName}${t.date ? ' / ' + t.date : ''} 폴더에 원본 그대로 올라가요`
      : `웹 파일함은 ${MAX_FILE_MB}MB까지 · 큰 파일은 ☁️ 드라이브 폴더를 고르세요`;
  }
  syncDriveStatusUI();
}

async function syncFilesFromDB(){
  const btn = $('#fileSyncBtn');
  if (btn){ btn.disabled = true; btn.textContent = '불러오는 중…'; }
  try{
    const data = normalizeMap(await http('GET', `${ROOM}/files`));
    state.files = data;
    state.filesStale = false;
    renderFileBox();
    const n = Object.keys(data).length;
    toast(n ? `파일함에서 ${n}개를 불러왔어요` : '아직 DB 파일함이 비어 있어요');
  }catch(e){
    console.warn(e); toast('파일함을 불러오지 못했어요');
  }finally{
    if (btn){ btn.disabled = false; btn.textContent = 'DB 파일함 동기화'; }
  }
  loadDriveTree();
}

/* =========================================================
   업무 보드
   ========================================================= */
const TASK_STATUSES = ['todo','doing','submitted','verified','rejected','done'];
const LEGACY_CYCLE = ['todo','doing','done'];
function renderBoard(){
  const tasks = Object.entries(state.tasks)
    .map(([id, t]) => ({ id, ...t }))
    .filter(t => t && t.title)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));

  TASK_STATUSES.forEach(st => {
    const box = $(`[data-cards="${st}"]`);
    const counter = $(`[data-count="${st}"]`);
    if (!box) return;
    const list = tasks.filter(t => (t.status || 'todo') === st);
    if (counter) counter.textContent = String(list.length);

    box.innerHTML = list.length ? list.map(t => {
      const pr = tdProgressOf(t);
      const bn = tdBottlenecksOf(t);
      const aw = t.activeWorker || '';
      const legacyNav = LEGACY_CYCLE.includes(st);
      return `
      <div class="tcard ${st === 'done' || st === 'verified' ? 'is-done' : ''}" data-id="${esc(t.id)}">
        <div class="t-title">${['submitted','verified','rejected'].includes(st) ? `<span class="t-state-badge ts-${esc(st)}">${esc(TD_LABEL[st] || st)}</span> ` : ''}${esc(t.title)}</div>
        <div class="t-prog-row">
          <div class="t-prog ${pr.pct == null ? 'is-na' : ''}"><i style="width:${pr.pct == null ? 0 : pr.pct}%"></i></div>
          <span class="t-prog-txt">${pr.pct == null ? '진행률 미산정' : pr.pct + '%'}</span>
        </div>
        ${bn.length ? `<div class="t-bn-row">${bn.slice(0, 2).map(b => `<span class="t-bn" title="${esc(b.detail || b.reason)}">⛔ ${esc(b.reason)}</span>`).join('')}</div>` : ''}
        <div class="t-foot">
          <span class="owner" title="${esc(t.assignee || t.owner || '')}">담당 ${esc(t.assignee || t.owner || '미지정')}${aw ? ` · 작업 ${esc(aw)}` : ''}</span>
          <span class="acts">
            ${legacyNav && st !== 'todo' ? `<button type="button" class="btn btn-tiny" data-act="prev" title="이전 단계">←</button>` : ''}
            ${legacyNav && st !== 'done' ? `<button type="button" class="btn btn-tiny" data-act="next" title="다음 단계">→</button>` : ''}
            <button type="button" class="btn btn-tiny btn-danger" data-act="del" title="삭제">✕</button>
          </span>
        </div>
      </div>`;
    }).join('') : `<div class="empty">비어 있어요</div>`;

    $$('.tcard', box).forEach(card => {
      const id = card.getAttribute('data-id');
      $$('button[data-act]', card).forEach(btn => {
        btn.addEventListener('click', () => onTaskAction(id, btn.getAttribute('data-act')));
      });
    });
  });
  renderTaskDash();
}

async function setTaskStatus(id, status){
  const t = state.tasks[id];
  if (!t || !TASK_STATUSES.includes(status)) return false;
  if ((t.status || 'todo') === status) return true;
  try{
    const updatedAt = Date.now();
    await apiPatch(`${ROOM}/tasks/${id}`, { status, updatedAt });
    state.tasks[id] = { ...(state.tasks[id] || {}), status, updatedAt };
    renderBoard();
    return true;
  }catch(err){
    console.warn('[task-status]', err); toast('변경에 실패했어요');
    return false;
  }
}

async function onTaskAction(id, act){
  const t = state.tasks[id];
  if (!t) return;
  try{
    if (act === 'del'){
      if (!confirm('이 업무를 삭제할까요?')) return;
      await apiDelete(`${ROOM}/tasks/${id}`);
      delete state.tasks[id];
      renderBoard();
      toast('업무를 삭제했어요');
      return;
    }
    const order = ['todo','doing','done'];
    const cur = order.indexOf(t.status || 'todo');
    const next = act === 'next' ? Math.min(order.length - 1, cur + 1) : Math.max(0, cur - 1);
    await setTaskStatus(id, order[next]);
  }catch(err){
    console.warn(err); toast('변경에 실패했어요');
  }
}

/* =========================================================
   📊 진행 업무 대시보드 — 미니맵처럼 접고 펼치는 실시간 진행 현황
   state.tasks(rooms/main/tasks)를 그대로 읽고 renderBoard()와 함께 갱신된다
   ========================================================= */
const TD_KEY = 'pickle.office.dash.v1';
let tdOpen = true;          // 펼침 여부
let tdTouched = false;      // 사용자가 직접 접고 편 적이 있는지
let tdOwner = '';           // 담당 필터 ('' = 전체)
const TD_LABEL = { todo:'할 일', doing:'진행중', submitted:'검수 대기', verified:'검수 완료', rejected:'환송', done:'레거시 완료' };
const TD_ORDER = ['todo','doing','submitted','verified','rejected','done'];

function tdRenderOpen(){
  const root = $('#taskDash');
  if (!root) return;
  root.setAttribute('data-open', tdOpen ? '1' : '0');
  const btn = $('#dashToggle');
  if (btn){
    btn.setAttribute('aria-expanded', tdOpen ? 'true' : 'false');
    btn.title = tdOpen ? '진행 업무 대시보드 접기' : '진행 업무 대시보드 펼치기';
  }
}
function tdSavePref(){
  try{ localStorage.setItem(TD_KEY, tdOpen ? '1' : '0'); }catch(e){}
}
function initTaskDash(){
  const root = $('#taskDash');
  if (!root) return;
  let stored = null;
  try{ stored = localStorage.getItem(TD_KEY); }catch(e){}
  if (stored === '1' || stored === '0'){ tdOpen = stored === '1'; tdTouched = true; }
  else tdOpen = window.innerWidth > 560;   // 폰에서는 요약 칩만 접어 두고 맵·채팅을 가리지 않는다
  tdRenderOpen();

  $('#dashToggle')?.addEventListener('click', () => {
    tdOpen = !tdOpen; tdTouched = true;
    tdRenderOpen(); tdSavePref();
  });
  $('#dashOpenBoard')?.addEventListener('click', () => {
    const board = $('#board');
    if (board) board.scrollIntoView({ behavior:'smooth', block:'start' });
  });

  const panel = $('#dashPanel');
  if (panel){
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('button[data-dact]');
      if (!act) return;
      const id = act.getAttribute('data-task');
      const st = act.getAttribute('data-dact');
      if (id && st) tdSetStatus(id, st, act);
    });
    /* ⚡ 병목 다음 액션 콤보 — data-task-id 기반 위임이라 5초 폴링 리렌더와 무관하게 동작 */
    panel.addEventListener('click', (e) => {
      const run = e.target.closest('button[data-td-run]');
      if (!run) return;
      const id = run.getAttribute('data-task-id');
      if (id) tdRunCombo(id, run);
    });
    panel.addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-td-combo]');
      if (!sel) return;
      const key = sel.getAttribute('data-combo-key') || '';
      if (key) tdComboPick[key] = sel.value;
      const wrap = sel.closest('.td-combo');
      if (!wrap) return;
      const run = wrap.querySelector('button[data-td-run]');
      const st = wrap.querySelector('[data-td-combo-status]');
      const isState = tdComboIsState(sel.value);
      if (run){ run.textContent = isState ? '실행' : '지시'; run.classList.toggle('is-state', isState); }
      if (st){ st.textContent = ''; st.classList.remove('is-err'); }
    });
  }
  const owners = $('#dashOwners');
  if (owners){
    owners.addEventListener('click', (e) => {
      const chip = e.target.closest('button[data-td-owner]');
      if (!chip) return;
      const v = chip.getAttribute('data-td-owner') || '';
      tdOwner = (tdOwner === v) ? '' : v;
      renderTaskDash();
    });
  }
  renderTaskDash();
}

async function tdSetStatus(id, status, btn){
  const t = state.tasks[id];
  if (!t || !TASK_STATUSES.includes(status)) return;
  if ((t.status || 'todo') === status) return;
  if (btn) btn.disabled = true;
  try{
    const updatedAt = Date.now();
    await apiPatch(`${ROOM}/tasks/${id}`, { status, updatedAt });
    state.tasks[id] = { ...(state.tasks[id] || {}), status, updatedAt };
    renderBoard();
    const short = String(t.title || '');
    toast(`‘${short.slice(0, 22)}${short.length > 22 ? '…' : ''}’ → ${TD_LABEL[status] || status}`);
  }catch(err){
    console.warn('[task-dash]', err);
    toast('상태를 바꾸지 못했어요');
  }finally{
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

function tdMemberFor(owner){
  const o = String(owner || '').trim();
  if (!o) return null;
  const list = memberList();
  const low = o.replace(/^@/, '').toLowerCase();
  return list.find(m => String(m.handle || '').toLowerCase() === o.toLowerCase())
      || list.find(m => String(m.name || '').trim().toLowerCase() === low)
      || list.find(m => String(m.handle || '').replace(/^@/, '').toLowerCase() === low)
      || null;
}

function tdDueChip(title){
  const m = String(title || '').match(/(\d{1,2}:\d{2})\s*마감/);
  return m ? `<span class="td-due" title="제목에 적힌 마감 시각">⏰ ${esc(m[1])} 마감</span>` : '';
}

/* ---------- 진행률 · 병목 · 현재 작업자 판정 (2026-12-20 대시보드 업그레이드) ---------- */
const TD_WORKING_RX = /working|근무\s*중|작업\s*중|작업중|진행\s*중/i;
function tdIsWorking(m){ return !!(m && TD_WORKING_RX.test(String(m.status || ''))); }
function tdWorkingMembers(){
  return memberList().filter(tdIsWorking).map(m => ({ ...m, _role: m.role || '', _text: m.statusText || '' }));
}
function tdProgressOf(t){
  if (!t) return { pct: null, basis: '미산정' };
  if ((t.status || 'todo') === 'done') return { pct: 100, basis: '완료' };
  if (t.status === 'verified') return { pct: 100, basis: '검수 완료' };
  if (t.progress !== undefined && t.progress !== null && t.progress !== '' && Number.isFinite(Number(t.progress))){
    return { pct: clamp(Math.round(Number(t.progress)), 0, 100), basis: '입력값' };
  }
  const total = Number(t.totalSteps || 0), done = Number(t.doneSteps || 0);
  if (total > 0) return { pct: clamp(Math.round((done / total) * 100), 0, 100), basis: `단계 ${done}/${total}` };
  return { pct: null, basis: '미산정' };
}
function tdBottlenecksOf(t){
  const out = [];
  if (!t) return out;
  const blocked = (t.status === 'blocked') || !!t.bottleneck || !!t.blockedReason;
  if (blocked){
    out.push({
      type: 'blocked',
      reason: t.blockedReason || t.bottleneck || '차단 사유 미기재',
      unblockOwner: t.unblockOwner || '',
      waitingSince: t.waitingSince || 0,
      detail: [t.blockedReason || t.bottleneck || '', t.unblockOwner ? `해소 ${t.unblockOwner}` : '', t.waitingSince ? `대기 시작 ${fmtDate(t.waitingSince)}` : ''].filter(Boolean).join(' · '),
    });
  }
  const owner = String(t.assignee || t.owner || '').trim();
  if (!owner || owner === '@전체' || owner === '미지정'){
    out.push({ type: 'no-owner', reason: '담당 미지정', detail: '담당 비서가 지정되지 않았어요' });
  }
  const deps = Array.isArray(t.blockedBy) ? t.blockedBy : (t.blockedBy ? [t.blockedBy] : []);
  deps.forEach(id => {
    const d = state.tasks[id];
    if (!d || !['done','verified'].includes(d.status || 'todo')){
      out.push({ type: 'dep', reason: `선행 작업 지연: ${String((d && d.title) || id).slice(0, 26)}`, detail: `선행 작업(${id})이 아직 완료되지 않았어요`, depId: id });
    }
  });
  if (t.dueAt && Number(t.dueAt) < Date.now() && !['done','verified'].includes(t.status || 'todo')){
    out.push({ type: 'overdue', reason: '마감 초과', detail: `마감 ${fmtDate(t.dueAt)} 경과` });
  }
  return out;
}
function tdProgressHTML(pr){
  return `<div class="td-prog-wrap">
    <div class="td-prog ${pr.pct == null ? 'is-na' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pr.pct == null ? 0 : pr.pct}"><i style="width:${pr.pct == null ? 0 : pr.pct}%"></i></div>
    <span class="td-prog-txt">${pr.pct == null ? '진행률 미산정' : pr.pct + '%'} <small>${esc(pr.basis)}</small></span>
  </div>`;
}

/* ---------- ⚡ 병목 다음 액션 콤보 (2026-12-20) ----------
   병목 행(#dashBottlenecks)·병목 카드에서 맥락(해소 담당·담당·작업명·사유)을 읽어
   바로 실행할 다음 액션(지시 메시지 4종 + 상태 전환 2종)을 골라 실행한다.
   · 5초 폴링 리렌더에도 고른 선택값이 유지되도록 tdComboPick 에 기억한다.
   · 이벤트는 #dashPanel 위임(data-task-id / data-combo-key)이라 리렌더와 무관하다. */
const TD_COMBO_ACTS = [
  { v:'mention',    ico:'💬', label:'해소·재촉 멘션' },
  { v:'eta',        ico:'📋', label:'ETA·진행 보고 요청' },
  { v:'reassign',   ico:'🔁', label:'담당자 재배정 요청' },
  { v:'reschedule', ico:'🗓️', label:'일정·마감 재조정' },
  { v:'unblock',    ico:'🔓', label:'병목 해제 (진행중 전환)' },
  { v:'done',       ico:'✅', label:'완료 처리' },
];
const TD_COMBO_STATE = new Set(['unblock','done']);
const tdComboPick = {};          // comboKey → 사용자가 고른 액션 (리렌더에도 유지)
const tdComboBusy = new Set();   // comboKey → 전송·처리 중(중복 실행 방지)
const tdComboKey = (id, scope) => `${id}|${scope}`;
const tdComboClip = (s, n) => { const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; };
function tdComboIsState(v){ return TD_COMBO_STATE.has(v); }

function tdPrimaryBn(bn){
  const arr = Array.isArray(bn) ? bn : [];
  for (const type of ['blocked','overdue','dep','no-owner']){
    const hit = arr.find(b => b.type === type);
    if (hit) return hit;
  }
  return arr[0] || { type:'blocked', reason:'' };
}

function tdComboCtx(t, b){
  const title = tdComboClip((t && t.title) || '(제목 없음)', 70);
  const reason = tdComboClip((b && b.reason) || (t && (t.blockedReason || t.bottleneck)) || '차단 사유 미기재', 50);
  const handleOf = (raw) => {
    const s = String(raw || '').trim();
    if (!s || s === '미지정' || s === '@전체') return '';
    if (s.startsWith('@')) return s;
    const m = tdMemberFor(s);
    return (m && m.handle) || ('@' + s.replace(/\s+/g, ''));
  };
  const owner = handleOf(t && (t.assignee || t.owner));
  let depOwner = '';
  if (b && b.type === 'dep' && b.depId){
    const d = state.tasks[b.depId];
    depOwner = handleOf(d && (d.assignee || d.owner));
  }
  const unblock = handleOf((b && b.unblockOwner) || (t && t.unblockOwner));
  const fallback = '@이브 @하선비서';
  return {
    title, reason, owner,
    unblock: unblock || depOwner || owner || fallback,
    reportTo: owner || unblock || depOwner || fallback,
    room: (t && ROOM_DEFS[t.room]) ? t.room : 'main',
  };
}

/* 맥락에 맞는 기본 추천 액션 — 담당 미지정→재배정, 마감 초과→일정 재조정, 그 밖의 병목→해소·재촉 멘션 */
function tdComboRecommended(t, b, allBn){
  const list = Array.isArray(allBn) ? allBn : tdBottlenecksOf(t);
  if (list.some(x => x.type === 'no-owner')) return 'reassign';
  const type = b && b.type;
  if (type === 'overdue') return 'reschedule';
  if (type === 'blocked'){
    const since = Number(t && t.waitingSince) || 0;
    const unb = String((b && b.unblockOwner) || (t && t.unblockOwner) || '').trim();
    if (since && Date.now() - since >= 24 * 60 * 60 * 1000 && !unb) return 'reassign';
  }
  return 'mention';
}

function tdComboText(t, b, act){
  const c = tdComboCtx(t, b);
  let text = '';
  if (act === 'mention')         text = `${c.unblock} [${c.title}] 병목('${c.reason}') 현재 상황 확인 후 해소·다음 단계 진행 부탁해요.`;
  else if (act === 'eta')        text = `${c.reportTo} [${c.title}] 현재 진행률과 완료 예상 시각(ETA), 막힌 지점 알려주세요.`;
  else if (act === 'reassign')   text = `@이브 @하선비서 [${c.title}] 병목('${c.reason}')이 길어지고 있어요. 이어받을 수 있는 담당자로 재배정 검토 부탁해요.`;
  else if (act === 'reschedule') text = `@하선비서 [${c.title}] 병목 해소까지 일정·마감 재조정안 제안 부탁해요.`;
  else if (act === 'unblock')    text = `${c.owner ? c.owner + ' ' : ''}[${c.title}] 🔓 병목('${c.reason}') 해제 — 진행중으로 전환했어요.`;
  else if (act === 'done')       text = `${c.owner ? c.owner + ' ' : ''}[${c.title}] ✅ 완료(100%) 처리했어요.`;
  return text.slice(0, 490);
}

function tdComboHTML(t, b, scope, allBn){
  const key = tdComboKey(t.id, scope);
  const rec = tdComboRecommended(t, b, allBn);
  const picked = tdComboPick[key];
  const sel = (picked && TD_COMBO_ACTS.some(a => a.v === picked)) ? picked : rec;
  const acts = [TD_COMBO_ACTS.find(a => a.v === rec), ...TD_COMBO_ACTS.filter(a => a.v !== rec)];
  const opts = acts.map(a => `<option value="${a.v}"${a.v === sel ? ' selected' : ''}>${a.ico} ${esc(a.label)}${a.v === rec ? ' ★추천' : ''}</option>`).join('');
  const isState = tdComboIsState(sel);
  return `<div class="td-combo" data-combo-key="${esc(key)}" data-task-id="${esc(t.id)}">
    <select class="td-combo-sel" data-td-combo data-task-id="${esc(t.id)}" data-combo-key="${esc(key)}" aria-label="‘${esc(tdComboClip(t.title, 30))}’ 다음 액션 선택" title="맥락에 맞는 추천 액션을 기본으로 골라 두었어요">${opts}</select>
    <button type="button" class="td-combo-run${isState ? ' is-state' : ''}" data-td-run data-task-id="${esc(t.id)}" data-combo-key="${esc(key)}" title="선택한 다음 액션을 실행">${isState ? '실행' : '지시'}</button>
    <span class="td-combo-status" data-td-combo-status aria-live="polite"></span>
  </div>`;
}

/* 지시 메시지 즉시 전송 — sendMessage 와 같은 저장·웹훅·텔레그램 후속 처리 */
async function tdSendInstruction(room, text){
  const r = ROOM_DEFS[room] ? room : 'main';
  const rpath = roomPath(r);
  const store = messagesOf(r);
  let body = String(text || '').trim();
  if (!body) return null;
  if (isDedicated(r) && !/@[가-힣A-Za-z0-9_]{1,20}/.test(body)) body = ROOM_DEFS[r].expert + ' ' + body;
  const ts = Date.now();
  const id = `m${ts}-${Math.random().toString(36).slice(2, 6)}`;
  const message = { from: me.handle, name: me.name, text: body, ts, attachments: [] };
  await apiPut(`${rpath}/messages/${id}`, message);
  if (r === 'main'){
    HOOKS.forEach(url => {
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, hasAttachments: false, attachmentCount: 0 }),
      }).catch(() => {});
    });
  } else if (r === 'ax' && AX_HOOK){
    driveIdToken(false).then(token => {
      if (!token) return;
      return fetch(AX_HOOK, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
        body: JSON.stringify({ id, room: 'ax', text: body, from: me.handle, name: me.name }),
      });
    }).catch(() => {});
  }
  notifyTelegram({ id, room: r, from: me.handle, name: me.name, text: body });
  store[id] = message;
  indexMessages();
  renderChat(); renderPeople(); renderFileBox();
  loadMessages(r);
  return message;
}

function tdComboFeedback(wrap, msg, isErr){
  const st = wrap && wrap.querySelector('[data-td-combo-status]');
  if (st){ st.textContent = msg; st.classList.toggle('is-err', !!isErr); }
}

async function tdRunCombo(taskId, btn){
  const t = state.tasks[taskId];
  if (!t){ toast('업무를 찾지 못했어요'); return; }
  const wrap = btn.closest('.td-combo');
  const selEl = wrap ? wrap.querySelector('select[data-td-combo]') : null;
  const key = (wrap && wrap.getAttribute('data-combo-key')) || tdComboKey(taskId, 'card');
  const act = selEl ? selEl.value : '';
  const def = TD_COMBO_ACTS.find(a => a.v === act);
  if (!def) return;
  if (tdComboBusy.has(key)) return;
  const bn = tdBottlenecksOf(t);
  const b = tdPrimaryBn(bn);
  const title = tdComboClip(t.title || '(제목 없음)', 34);
  const room = (ROOM_DEFS[t.room]) ? t.room : 'main';

  /* 상태 변경형(병목 해제·완료 처리) — confirm 1회 확인 후 PATCH + 방 알림 */
  if (tdComboIsState(act)){
    const isUnblock = act === 'unblock';
    const ask = isUnblock
      ? `‘${title}’ 업무의 병목을 해제하고 '진행중'으로 전환할까요?\n\n사유: ${b.reason || '—'}`
      : `‘${title}’ 업무를 '완료(100%)'로 처리할까요?`;
    if (!confirm(ask)) return;
    tdComboBusy.add(key);
    btn.disabled = true;
    tdComboFeedback(wrap, isUnblock ? '전환 중…' : '처리 중…');
    try{
      const updatedAt = Date.now();
      const patch = isUnblock
        ? { status:'doing', bottleneck:'', blockedReason:'', unblockOwner:'', waitingSince:'', updatedAt }
        : { status:'done', progress:100, bottleneck:'', blockedReason:'', unblockOwner:'', waitingSince:'', updatedAt, completedAt: updatedAt };
      await apiPatch(`${ROOM}/tasks/${taskId}`, patch);
      state.tasks[taskId] = { ...(state.tasks[taskId] || {}), ...patch };
      renderBoard();
      try{ await tdSendInstruction(room, tdComboText(t, b, act)); }
      catch(err){ console.warn('[combo notify]', err); toast('상태는 바뀌었어요 — 방 알림은 실패했어요'); }
      toast(isUnblock ? `🔓 ‘${title}’ 병목 해제 → 진행중` : `✅ ‘${title}’ 완료 처리 (100%)`);
    }catch(err){
      console.warn('[combo-state]', err);
      tdComboFeedback(wrap, isUnblock ? '전환 실패 — 다시 시도' : '처리 실패 — 다시 시도', true);
      toast('상태를 바꾸지 못했어요');
    }finally{
      tdComboBusy.delete(key);
      if (btn.isConnected) btn.disabled = false;
    }
    return;
  }

  /* 메시지 발송형(멘션·ETA·재배정·일정) — 즉시 전송, 버튼 잠깐 비활성화로 중복 전송 방지 */
  const text = tdComboText(t, b, act);
  if (!text) return;
  tdComboBusy.add(key);
  btn.disabled = true;
  tdComboFeedback(wrap, '전송 중…');
  let ok = false;
  try{
    await tdSendInstruction(room, text);
    ok = true;
    tdComboFeedback(wrap, '전송됨 ✓');
    toast(`지시 전송됨 ✓ ${ROOM_DEFS[room].roomName || ''} — ${def.ico} ${def.label}`);
  }catch(err){
    console.warn('[combo-send]', err);
    tdComboFeedback(wrap, '전송 실패 — 다시 시도', true);
    toast('전송 실패 — 연결을 확인해 주세요');
  }finally{
    tdComboBusy.delete(key);
    if (ok) setTimeout(() => { if (btn.isConnected) btn.disabled = false; }, 900);
    else if (btn.isConnected) btn.disabled = false;
  }
}

function tdCardHTML(t, st){
  const owner = String(t.assignee || t.owner || '미지정').trim() || '미지정';
  const m = tdMemberFor(owner) || tdMemberFor(t.owner);
  const emoji = (m && m.emoji) || '🤖';
  const when = fmtAgo(t.updatedAt || t.ts);
  const pr = tdProgressOf(t);
  const bn = tdBottlenecksOf(t);
  const aw = String(t.activeWorker || '').trim();
  const awm = aw ? tdMemberFor(aw) : null;
  const awLive = !!(m && tdIsWorking(m));
  return `<article class="td-card td-${st} ${bn.length ? 'has-bn' : ''}" data-id="${esc(t.id)}">
    <div class="td-card-top">
      <span class="td-status td-status-${st}"><i></i>${TD_LABEL[st]}</span>
      ${st === 'doing' && aw ? `<span class="td-status td-status-live" title="지금 실제 작업 중"><i></i>${esc(aw)} 작업 중</span>` : ''}
      ${tdDueChip(t.title)}
      <span class="td-when">${esc(when)}</span>
    </div>
    <div class="td-title">${esc(t.title)}</div>
    ${tdProgressHTML(pr)}
    ${bn.length ? `<div class="td-bn-list">${bn.map(b => `<span class="td-bn td-bn-${esc(b.type)}" title="${esc(b.detail || b.reason)}">${b.type === 'overdue' ? '⏰' : (b.type === 'no-owner' ? '👤' : '⛔')} ${esc(b.reason)}${b.unblockOwner ? ` · 해소 ${esc(b.unblockOwner)}` : ''}${b.waitingSince ? ` · 대기 ${esc(fmtAgo(b.waitingSince) || fmtDate(b.waitingSince))}` : ''}</span>`).join('')}</div>${tdComboHTML(t, tdPrimaryBn(bn), 'card', bn)}` : ''}
    <div class="td-card-foot">
      <span class="td-people">
        <span class="td-badge-owner" title="담당: ${esc(owner)}"><span class="td-emoji">${esc(emoji)}</span>담당 ${esc(owner)}</span>
        ${aw ? `<span class="td-badge-worker ${awLive ? 'is-live' : ''}" title="지금 작업 중인 비서: ${esc(aw)}"><span class="td-emoji">${esc((awm && awm.emoji) || '⚙️')}</span>작업 ${esc(aw)}${awLive ? ' ●' : ''}</span>` : ''}
      </span>
      <span class="td-acts">
        ${st === 'todo' ? `<button type="button" class="td-act td-act-start" data-dact="doing" data-task="${esc(t.id)}" title="진행중으로 시작">▶ 시작</button>` : ''}
        ${st === 'doing' ? `<button type="button" class="td-act td-act-back" data-dact="todo" data-task="${esc(t.id)}" title="할 일로 되돌리기">← 할 일</button>` : ''}
        ${st === 'todo' || st === 'doing' ? `<button type="button" class="td-act td-act-done" data-dact="done" data-task="${esc(t.id)}" title="완료로 표시">✓ 완료</button>` : ''}
      </span>
    </div>
  </article>`;
}

function renderTaskDash(){
  const root = $('#taskDash');
  if (!root) return;
  const tasks = Object.entries(state.tasks)
    .map(([id, t]) => ({ id, ...(t || {}) }))
    .filter(t => t && t.title);
  const stOf = (t) => (t.status === 'blocked' ? 'doing' : (TD_ORDER.includes(t.status) ? t.status : 'todo'));
  const isClosed = (st) => st === 'done' || st === 'verified';
  const counts = { todo:0, doing:0, submitted:0, verified:0, rejected:0, done:0 };
  tasks.forEach(t => { counts[stOf(t)]++; });
  const total = tasks.length;
  const pct = total ? Math.round((counts.done / total) * 100) : 0;   // 기존 status=done(레거시) 기준 유지 — verified 와 합산하지 않음
  /* 진행률(%) 통계 — progress/doneSteps 로 산정되는 업무만 평균에 넣고, 미산정 건수를 함께 밝힌다 */
  const progList = tasks.map(t => tdProgressOf(t));
  const rated = progList.filter(p => p.pct != null);
  const unrated = progList.length - rated.length;
  const avgPct = rated.length ? Math.round(rated.reduce((s, p) => s + p.pct, 0) / rated.length) : null;
  const bnCount = tasks.filter(t => !isClosed(stOf(t)) && tdBottlenecksOf(t).length).length;
  const workers = tdWorkingMembers();
  const hoRecs = Object.entries(state.handoffs || {})
    .filter(([k, v]) => !k.startsWith('_') && v && typeof v === 'object' && (v.handoff_id || v.request));
  const hoPending = hoRecs.filter(([, v]) => v.ack_status === 'pending').length;

  /* 헤더 요약 칩 — 접어 두어도 건수·완료율·병목·작업자·인계 대기는 항상 보인다 */
  const sum = $('#dashSummary');
  if (sum){
    sum.innerHTML = `
      <span class="td-chip td-chip-all">전체 <b>${total}</b></span>
      <span class="td-chip td-chip-doing"><i></i>진행중 <b>${counts.doing}</b></span>
      <span class="td-chip td-chip-todo"><i></i>할 일 <b>${counts.todo}</b></span>
      <span class="td-chip td-chip-submitted" title="submitted — 완료 주장, 독립 검수 대기">📤 검수 대기 <b>${counts.submitted}</b></span>
      <span class="td-chip td-chip-verified" title="verified — 독립 검수 PASS">✅ 검수 완료 <b>${counts.verified}</b></span>
      <span class="td-chip td-chip-rejected" title="rejected — 환송(blocked_reason 필요)">↩️ 환송 <b>${counts.rejected}</b></span>
      <span class="td-chip td-chip-done" title="기존 status=done 11건 — 검수자 미기록 레거시 완료로 따로 집계"><i></i>레거시 완료 <b>${counts.done}</b></span>
      <span class="td-chip td-chip-pct" title="status=done(레거시) 기준 · verified 와 합산하지 않음">완료율(레거시) <b>${pct}%</b></span>
      <span class="td-chip td-chip-avg" title="산정 가능한 ${rated.length}건 평균 · 미산정 ${unrated}건">평균 진행률 <b>${avgPct == null ? '—' : avgPct + '%'}</b>${unrated ? ` <small>(미산정 ${unrated})</small>` : ''}</span>
      <span class="td-chip td-chip-bn ${bnCount ? 'has' : ''}">⛔ 병목 <b>${bnCount}</b></span>
      <span class="td-chip td-chip-working" title="${esc(workers.map(w => (w.name || w.handle)).join(', ') || '지금 working 상태인 비서 없음')}">🏃 작업 중 <b>${workers.length}</b></span>
      <span class="td-chip td-chip-handoff ${hoPending ? 'has' : ''}" title="handoffs — ack_status=pending 건수">🤝 인계 대기 <b>${hoPending}</b></span>`;
  }
  const prog = $('#dashProgress');
  if (prog){
    prog.innerHTML = `
      <div class="td-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${avgPct == null ? pct : avgPct}" aria-label="평균 진행률"><i style="width:${avgPct == null ? pct : avgPct}%"></i></div>
      <span class="td-bar-txt">평균 진행률 ${avgPct == null ? '—' : avgPct + '%'} (${rated.length}/${total}건 산정) · 레거시 완료 ${counts.done}/${total} (${pct}%) · 검수 완료 ${counts.verified}</span>`;
  }
  /* 지금 실제 작업 중인 비서 */
  const wkBox = $('#dashWorking');
  if (wkBox){
    wkBox.innerHTML = `<span class="td-live-label">🏃 지금 작업 중</span>` + (workers.length
      ? workers.map(w => `<span class="td-live-chip" title="${esc(w.statusText || w.role || '')} · ${esc(w.status || '')}"><span>${esc(w.emoji || '🤖')}</span>${esc(w.name || w.handle || w.id)}<em>${esc(w.statusText || w.role || 'working')}</em></span>`).join('')
      : `<span class="td-live-none">지금 working 상태인 비서가 없어요</span>`);
  }
  /* 병목·차단 목록 — 각 행에 ⚡ 다음 액션 콤보(추천 선택 + 지시/실행 버튼) */
  const bnBox = $('#dashBottlenecks');
  if (bnBox){
    const bnItems = [];
    tasks.filter(t => !isClosed(stOf(t))).forEach(t => tdBottlenecksOf(t).forEach(b => bnItems.push({ t, b })));
    const seenBn = {};
    bnBox.innerHTML = bnItems.length
      ? `<span class="td-live-label">⛔ 병목·차단 ${bnItems.length}</span><div class="td-bn-rows">` + bnItems.map(({ t, b }) => {
          const k = `${t.id}|${b.type}`;
          seenBn[k] = (seenBn[k] || 0) + 1;
          const scope = `bn-${b.type}${seenBn[k] > 1 ? '-' + seenBn[k] : ''}`;
          return `<div class="td-bn-row td-bn-row-${esc(b.type)}" data-task-id="${esc(t.id)}">
            <span class="td-bn-detail td-bn-${esc(b.type)}" title="${esc(t.title || '')}"><b>${esc(b.reason)}</b>${b.unblockOwner ? ` · 해소 ${esc(b.unblockOwner)}` : ''}${b.waitingSince ? ` · 대기 ${esc(fmtDate(b.waitingSince))}` : ''}<em>${esc(String(t.title || '').slice(0, 28))}</em></span>
            ${tdComboHTML(t, b, scope, tdBottlenecksOf(t))}
          </div>`;
        }).join('') + `</div>`
      : `<span class="td-live-label">⛔ 병목·차단</span><span class="td-live-none">막힌 업무가 없어요</span>`;
  }

  /* 담당 비서별 칩 (진행 중·할 일·검수 대기·환송 기준) — 누르면 그 비서 업무만 모아 본다 */
  const active = tasks.filter(t => !isClosed(stOf(t)));
  const ownerMap = new Map();
  tasks.forEach(t => {
    const key = String(t.owner || '미지정').trim() || '미지정';
    if (!ownerMap.has(key)) ownerMap.set(key, { owner:key, doing:0, todo:0, submitted:0, rejected:0, verified:0, done:0 });
    ownerMap.get(key)[stOf(t)]++;
  });
  const activeN = (o) => o.doing + o.todo + o.submitted + o.rejected;
  const ownerList = Array.from(ownerMap.values())
    .filter(o => activeN(o) > 0)
    .sort((a, b) => activeN(b) - activeN(a) || (b.doing - a.doing) || a.owner.localeCompare(b.owner, 'ko'));
  if (tdOwner && !ownerList.some(o => o.owner === tdOwner)) tdOwner = '';

  const ownersBox = $('#dashOwners');
  if (ownersBox){
    const totalActive = ownerList.reduce((s, o) => s + activeN(o), 0);
    ownersBox.innerHTML = ownerList.length ? [
      `<button type="button" class="td-owner ${!tdOwner ? 'is-on' : ''}" data-td-owner="" aria-pressed="${!tdOwner}">전체 <b>${totalActive}</b></button>`,
      ...ownerList.map(o => {
        const m = tdMemberFor(o.owner);
        const emoji = (m && m.emoji) || '🤖';
        const on = tdOwner === o.owner;
        return `<button type="button" class="td-owner ${on ? 'is-on' : ''}" data-td-owner="${esc(o.owner)}" aria-pressed="${on}" title="${esc(o.owner)} · 진행중 ${o.doing} · 할 일 ${o.todo} · 검수 대기 ${o.submitted} · 환송 ${o.rejected} · 검수 완료 ${o.verified} · 레거시 완료 ${o.done}"><span class="td-owner-emoji">${esc(emoji)}</span><span>${esc(o.owner)}</span><b>${activeN(o)}</b></button>`;
      }),
    ].join('') : '';
  }

  const shown = tasks.filter(t => stOf(t) !== 'done' && (!tdOwner || (String(t.owner || '미지정').trim() || '미지정') === tdOwner));
  ['doing','todo','submitted','verified','rejected'].forEach(st => {
    const box = $(`[data-dash-cards="${st}"]`);
    const cnt = $(`[data-dash-count="${st}"]`);
    if (!box) return;
    const list = shown.filter(t => stOf(t) === st)
      .sort((a, b) => (tdBottlenecksOf(b).length - tdBottlenecksOf(a).length) || ((Number(a.ts) || 0) - (Number(b.ts) || 0)));
    if (cnt) cnt.textContent = String(list.length);
    const emptyMsg = tdOwner
      ? `${esc(tdOwner)} 담당은 이 칸이 비어 있어요`
      : (st === 'doing' ? '지금 진행 중인 업무가 없어요' : st === 'todo' ? '대기 중인 업무가 없어요' : `${esc(TD_LABEL[st] || st)} 업무가 없어요`);
    box.innerHTML = list.length ? list.map(t => tdCardHTML(t, st)).join('')
      : `<div class="empty td-empty">${emptyMsg}</div>`;
  });
  renderHandoffsPanel();
  renderRuntimePanel();
  if (typeof renderProjects === 'function') renderProjects();
}

/* ---------- /handoffs 요약 패널 (3단계 S1·S2) ----------
   ack_status=pending 건수, 마감초과, 기한 미설정, 재현(@leegwangho82) 비폴링 합의 메타를 표시한다. */
function renderHandoffsPanel(){
  const box = $('#dashHandoffs');
  if (!box) return;
  const all = state.handoffs || {};
  const meta = all._meta || {};
  const recs = Object.entries(all)
    .filter(([k, v]) => !k.startsWith('_') && v && typeof v === 'object' && (v.handoff_id || v.request))
    .map(([k, v]) => ({ key: k, ...v }))
    .sort((a, b) => String(a.handoff_id || a.key).localeCompare(String(b.handoff_id || b.key)));
  if (!recs.length){
    box.innerHTML = `<span class="td-live-label">🤝 인계</span><span class="td-live-none">/handoffs 데이터가 없어요</span>`;
    return;
  }
  const pending = recs.filter(r => r.ack_status === 'pending').length;
  const noDeadline = recs.filter(r => r.ack_status === 'pending' && !r.ack_deadline).length;
  const overdue = recs.filter(r => {
    if (r.status === 'verified') return false;
    const dl = r.deadline_at ? Date.parse(r.deadline_at) : NaN;
    return !isNaN(dl) && dl < Date.now();
  }).length;
  const polling = (meta && meta.policy && meta.policy.polling) || {};
  const pollNotes = Object.entries(polling).map(([k, p]) => {
    const label = (p && (p.to_agent || p.owner)) || k;
    const nonPoll = p && (p.mode === 'on_call_only' || p.auto_polling === false || p.five_min_watch === false);
    const modeTxt = nonPoll ? '비폴링(on_call_only) — 오케스트레이터가 클론 방 호출로만 깨움 · 5분 자동 폴링 미사용' : '폴링 사용';
    return `<span class="td-ho-poll" title="${esc((p && p.summary) || '')}">📡 ${esc(label)} ${esc(modeTxt)}</span>`;
  }).join('');
  const rows = recs.map(r => {
    const ack = String(r.ack_status || 'pending');
    const terminal = r.status === 'verified';
    const dl = r.deadline_at ? Date.parse(r.deadline_at) : NaN;
    const isOverdue = !terminal && !isNaN(dl) && dl < Date.now();
    const ackCls = ack === 'acked' ? 'rt-ok' : ack === 'declined' ? 'rt-danger' : 'rt-warn';
    const stCls = r.status === 'verified' ? 'rt-ok' : isOverdue ? 'rt-danger' : 'rt-unknown';
    const ackDl = r.ack_deadline ? `수신확인 ${fmtDate(Date.parse(r.ack_deadline))}` : '수신확인 기한 미설정';
    const ddl = r.deadline_at ? `마감 ${fmtDate(Date.parse(r.deadline_at))}` : '마감 미설정';
    return `<div class="td-ho-row">
      <span class="td-ho-id">${esc(r.handoff_id || r.key)}</span>
      <span class="td-ho-target">${esc(r.to_agent || r.to_room || '—')}</span>
      <span class="badge rt-badge ${ackCls}">ack ${esc(ack)}</span>
      <span class="badge rt-badge ${stCls}">${esc(r.status || '—')}${isOverdue ? ' · 마감초과' : ''}</span>
      <span class="td-ho-req" title="${esc(r.request || '')}">${esc(r.request || '')}</span>
      <span class="td-ho-dl">${esc(ackDl)} · ${esc(ddl)}${ack === 'pending' && !r.ack_deadline ? ' · 리마인드 판정 불가' : ''}</span>
    </div>`;
  }).join('');
  box.innerHTML = `<span class="td-live-label">🤝 인계 <small>${recs.length}건 · ack 대기 ${pending} · 마감초과 ${overdue}${noDeadline ? ` · 기한미설정 ${noDeadline}` : ''}</small></span>
    ${pollNotes ? `<div class="td-ho-polls">${pollNotes}</div>` : ''}
    <div class="td-ho-rows">${rows}</div>`;
}

/* ---------- /agents/{id}/runtime 사용량·부하 패널 (3단계 S1·S2) ---------- */
function renderRuntimePanel(){
  const box = $('#dashRuntime');
  if (!box) return;
  const entries = Object.entries(state.runtime || {})
    .map(([id, rec]) => ({ id, ...(rec || {}) }))
    .filter(a => a.runtime && a.runtime.kind !== 'non_agent');
  if (!entries.length){
    box.innerHTML = `<span class="td-live-label">🧠 에이전트 런타임</span><span class="td-live-none">/agents/{id}/runtime 데이터가 없어요</span>`;
    return;
  }
  const verdictRank = { DELEGATE_REQUIRED:0, CAUTION:1, MANUAL_CHECK_NEEDED:2, OK:3 };
  entries.sort((a, b) => {
    const va = (a.runtime && a.runtime.verdict) || 'MANUAL_CHECK_NEEDED';
    const vb = (b.runtime && b.runtime.verdict) || 'MANUAL_CHECK_NEEDED';
    return (verdictRank[va] ?? 2) - (verdictRank[vb] ?? 2) || String(a.runtime.name || a.id).localeCompare(String(b.runtime.name || b.id), 'ko');
  });
  const known = entries.filter(a => runtimeInfo(a.id) && runtimeInfo(a.id).used != null).length;
  const warned = entries.filter(a => ['CAUTION','DELEGATE_REQUIRED'].includes((a.runtime && a.runtime.verdict) || '')).length;
  box.innerHTML = `<span class="td-live-label">🧠 에이전트 런타임 <small>${entries.length}명 · 수치 확인 ${known} · 경고 ${warned}</small></span><div class="rt-chips">` + entries.map(a => {
    const info = runtimeInfo(a.id);
    const v = (info && info.verdict) || 'MANUAL_CHECK_NEEDED';
    const cls = rtClassOf(v);
    const mem = state.members[a.id] || {};
    const rt = a.runtime || {};
    const emoji = mem.emoji || '🤖';
    const dispName = rt.name || mem.name || a.id;
    const usageTxt = info && info.used != null ? `사용 ${fmtPct(info.used)}` : '사용량 unknown';
    const loadTxt = rt.current_load != null ? `부하 ${rt.current_load}` : '부하 —';
    const src = rt.quota_source || 'unknown';
    const statusTxt = rt.status || '—';
    return `<span class="td-live-chip rt-chip ${cls}" title="${esc(dispName)} · ${esc(rt.role || '')} · 상태 ${esc(statusTxt)} · quota_source=${esc(src)} · ${esc(loadTxt)} · ${esc(v)}">
      <span>${esc(emoji)}</span>${esc(dispName)}
      <em>${esc(usageTxt)} · ${esc(loadTxt)} · ${esc(RT_VERDICT_LABEL[v] || v)}</em>
    </span>`;
  }).join('') + `</div>`;
}

function renderOwnerSelects(){
  const list = memberList();
  const opts = list.map(m => `<option value="${esc(m.handle || m.name)}">${esc(m.name)} (${esc(m.handle || '')})</option>`).join('');
  const extra = opts || `<option value="@전체">@전체</option>`;
  ['#taskOwner', '#tmOwner'].forEach(sel => {
    const el = $(sel); if (!el) return;
    const prev = el.value;
    el.innerHTML = extra;
    el.value = prev || me.handle;
    if (!el.value && list.length) el.value = list[0].handle || list[0].name;
  });
}

/* =========================================================
   🎨 A.X.I.S. 시안 B · 타임라인 트랙 (2026-12-22)
   - 상단 3탭: 프로젝트(기본) · 3D 맵 · 인계·런타임
   - rooms/main/tasks(실시간)를 프로젝트로 묶어 4단계 진행 트랙 카드로 보여 준다
   - 카드/버튼 → 프로젝트 상세 드로어(세부 태스크 · 증빙 링크 · 기존 병목 콤보)
   - 💬 대화 버튼 → 실시간 대화 슬라이드 드로어(#chat 카드를 잠시 옮겨 담는다)
   ========================================================= */
const AXIS_TAB_KEY = 'pickle.office.axistab.v1';
const PROJ_STEPS = ['기획', '제작', '검수', '발행/완료'];
/* 매칭은 위에서부터 먼저 맞는 규칙 채택 · 표시 순서는 order */
const PROJ_RULES = [
  { key:'axis',      name:'A.X.I.S. 운영/DB', order:5, rx:/office|비서실|handoff|인계|runtime|axis|pickle|kakao-map|카카오맵|invite-workphone|workphone|업무폰|업무 보고서|risk-check|리스크/i },
  { key:'monet',     name:'수익화 · 크몽',    order:4, rx:/kmong|크몽|revenue|수익\s*트랙|수익화|유료\s*진단/i },
  { key:'coaxlab',   name:'CO:AX LAB',       order:2, rx:/coaxlab|coax_lab|co:ax|코엑스랩|ax[-_ ]?(ebook|kit|전자책|키트)|ax\s*전자책|ax\s*키트|ax\s*전환|ax\s*컨설팅/i },
  { key:'nespresso', name:'네스프레소',        order:3, rx:/nespresso|네스프레소/i },
  { key:'planluck',  name:'PlanLuck',        order:1, rx:/planluck|플랜럭|기문|gimun|일주론|iljuron|적천수|jeokcheonsu|명리|운경영|naver-blog|블로그/i },
];
const PROJ_FALLBACK = { key:'etc', name:'기타 업무', order:9 };
const PROJ_ST_RANK = { blocked:0, rejected:1, submitted:2, doing:3, todo:4, verified:5, done:6 };
const PROJ_PILL_CLS = { blocked:'pt-pill-blocked', active:'pt-pill-active', wait:'pt-pill-wait', idle:'pt-pill-idle' };

let axisTab = 'projects';
let projFilter = 'all';
let projDrawerKey = '';
let projListSig = '';
let projDrawerSig = '';
let chatDrawerOpen = false;

const projIsClosed = (t) => ['done','verified'].includes((t && t.status) || 'todo');

function projTitle(t){
  const ttl = String((t && t.title) || '').trim();
  if (ttl) return ttl;
  const note = String((t && t.note) || '').trim().replace(/\s+/g, ' ');
  if (note) return note.slice(0, 60);
  return `(${String((t && t.id) || '').slice(0, 24)})`;
}

/* 병목 판정 — 막힘 상태·사유·마감 초과 (닫힌 태스크는 제외) */
function projIsBlocked(t){
  if (!t || projIsClosed(t)) return false;
  const st = t.status || 'todo';
  if (st === 'blocked' || !!t.blockedReason || !!t.bottleneck) return true;
  if (t.dueAt){ const dl = Number(t.dueAt) || Date.parse(t.dueAt); if (!isNaN(dl) && dl < Date.now()) return true; }
  return false;
}

function projStatusOf(tasks){
  const open = tasks.filter(t => !projIsClosed(t));
  if (!open.length) return { key:'idle', label:'정상' };
  if (open.some(projIsBlocked)) return { key:'blocked', label:'막힘' };
  if (open.some(t => ['doing','submitted','rejected'].includes(t.status || 'todo'))) return { key:'active', label:'진행 중' };
  return { key:'wait', label:'대기' };
}

/* 태스크 하나가 지금 어느 단계에 있는지 (0 기획 · 1 제작 · 2 검수 · 3 발행/완료) */
function projTaskStage(t){
  const st = t.status || 'todo';
  const pr = tdProgressOf(t).pct;
  const pv = pr == null ? 0 : pr;
  if (st === 'done') return { stage: 3, state: 'done' };
  if (st === 'verified') return { stage: 3, state: 'active' };     // 검수 PASS → 발행/완료 대기
  if (st === 'submitted') return { stage: 2, state: 'active' };    // 검수 대기
  if (st === 'rejected') return { stage: 1, state: 'blocked' };    // 환송 → 제작 보완
  if (st === 'blocked' || !!t.blockedReason || !!t.bottleneck){
    return { stage: pv >= 70 ? 2 : (pv >= 20 ? 1 : 0), state: 'blocked' };
  }
  if (st === 'doing') return { stage: pv >= 80 ? 2 : 1, state: 'active' };
  return { stage: 0, state: 'todo' };                              // 할 일 — 기획 대기
}

/* 프로젝트 4단계 트랙 상태 — 열린 태스크들의 현재 단계에서 앞 단계는 완료로 채운다 */
function projStepper(tasks){
  const open = tasks.filter(t => !projIsClosed(t));
  const steps = [0,1,2,3].map(() => ({ state:'pending' }));
  if (open.length){
    const infos = open.map(projTaskStage);
    steps.forEach((s, i) => {
      if (infos.some(x => x.stage === i && x.state === 'blocked')) s.state = 'blocked';
      else if (infos.some(x => x.stage === i && x.state === 'active')) s.state = 'active';
      else if (infos.some(x => x.stage > i)) s.state = 'done';
      else if (infos.some(x => x.stage === i)) s.state = 'active';   // 할 일만 있는 단계도 진행 링으로
      else s.state = 'pending';
    });
  } else if (tasks.length){
    const verifiedOnly = tasks.every(t => (t.status || '') === 'verified');
    steps.forEach((s, i) => { s.state = (verifiedOnly && i === 3) ? 'active' : 'done'; });
  }
  return steps;
}

function projGroupOf(t){
  const raw = String(t.project || t.category || '').trim();
  if (raw){
    const hit = PROJ_RULES.find(r => r.key === raw.toLowerCase() || r.name.toLowerCase() === raw.toLowerCase());
    if (hit) return hit;
    return { key: 'custom:' + raw.toLowerCase().replace(/\s+/g, '-'), name: raw, order: 6 };
  }
  /* 제목·ID만 본다 — note 문장에 섞인 다른 프로젝트 낱말(예: '비서실 공유')로 잘못 묶이지 않게 */
  const hay = `${t.id || ''} ${t.title || ''}`;
  for (const r of PROJ_RULES) if (r.rx.test(hay)) return r;
  return PROJ_FALLBACK;
}

/* rooms/main/tasks 전체 — 제목이 비어 있어도 빠뜨리지 않는다 */
function projAllTasks(){
  return Object.entries(state.tasks || {})
    .filter(([, t]) => t && typeof t === 'object')
    .map(([key, t]) => ({ ...t, id: key }));
}

function projSortTasks(a, b){
  const ra = PROJ_ST_RANK[a.status || 'todo'] ?? 9, rb = PROJ_ST_RANK[b.status || 'todo'] ?? 9;
  if (ra !== rb) return ra - rb;
  const ua = Number(a.updatedAt) || Number(a.ts) || Number(a.completedAt) || 0;
  const ub = Number(b.updatedAt) || Number(b.ts) || Number(b.completedAt) || 0;
  return ub - ua;
}

function projOwnersOf(tasks){
  const map = new Map();
  tasks.forEach(t => {
    const rawAll = String(t.assignee || t.owner || '').trim();
    if (!rawAll) return;
    /* '이브 · 재현' 같은 복수 표기와 '이브'/'@이브' 혼용을 멤버 핸들로 정규화한다 */
    rawAll.split(/[·,/]+/).map(x => x.trim()).forEach(part => {
      if (!part || part === '미지정' || part === '@전체') return;
      const mm = tdMemberFor(part);
      let name = part;
      if (!part.startsWith('@') && mm){
        name = (mm.handle && mm.handle.startsWith('@')) ? mm.handle : '@' + (mm.name || part);
      }
      const cur = map.get(name) || { name, open: 0, n: 0 };
      cur.n++;
      if (!projIsClosed(t)) cur.open++;
      map.set(name, cur);
    });
  });
  const arr = Array.from(map.values()).sort((a, b) => (b.open - a.open) || (b.n - a.n) || a.name.localeCompare(b.name, 'ko'));
  const list = arr.map(x => x.name);
  const text = list.length ? (list.slice(0, 4).join(' · ') + (list.length > 4 ? ` 외 ${list.length - 4}` : '')) : '담당 미지정';
  return { list, text, title: list.join(', ') };
}

function projSummaryOf(p){
  const open = p.tasks.filter(t => !projIsClosed(t));
  if (p.status.key === 'blocked'){
    const bt = open.find(projIsBlocked) || open[0];
    const reason = String((bt && (bt.blockedReason || bt.bottleneck)) || '차단 사유 미기재').replace(/\s+/g, ' ').trim();
    const unb = String((bt && bt.unblockOwner) || '').trim();
    return `⛔ ${reason}${unb ? ` · 해소 ${unb}` : ''}`;
  }
  if (open.length){
    const sorted = open.slice().sort((a, b) => ((tdProgressOf(b).pct || 0) - (tdProgressOf(a).pct || 0)) || ((Number(b.updatedAt) || Number(b.ts) || 0) - (Number(a.updatedAt) || Number(a.ts) || 0)));
    const top = sorted[0];
    const pr = tdProgressOf(top).pct;
    const extra = open.length > 1 ? ` 외 ${open.length - 1}건` : '';
    return `${projTitle(top)}${pr == null ? '' : ` · ${pr}%`}${extra}`;
  }
  const last = p.tasks.slice().sort((a, b) => ((Number(b.completedAt) || Number(b.updatedAt) || Number(b.ts) || 0) - (Number(a.completedAt) || Number(a.updatedAt) || Number(a.ts) || 0)))[0];
  return `전체 ${p.tasks.length}건 완료 · 최근 ${projTitle(last)}`;
}

function projModels(){
  const groups = new Map();
  projAllTasks().forEach(t => {
    const rule = projGroupOf(t);
    if (!groups.has(rule.key)) groups.set(rule.key, { key: rule.key, name: rule.name, order: rule.order || 50, tasks: [] });
    groups.get(rule.key).tasks.push(t);
  });
  const rank = { blocked:0, active:1, wait:2, idle:3 };
  const models = Array.from(groups.values()).map(g => {
    const tasks = g.tasks.slice().sort(projSortTasks);
    const m = { ...g, tasks };
    m.status = projStatusOf(tasks);
    m.steps = projStepper(tasks);
    m.owners = projOwnersOf(tasks);
    m.summary = projSummaryOf(m);
    return m;
  });
  models.sort((a, b) => (rank[a.status.key] - rank[b.status.key]) || (a.order - b.order) || a.name.localeCompare(b.name, 'ko'));
  return models;
}

function projKstDate(){
  try{ return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  catch(e){ return ''; }
}

function projTrackHTML(steps){
  const svg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const stateTxt = { done:'완료', active:'진행 중', blocked:'막힘', pending:'대기' };
  return `<ol class="pt-track" aria-label="진행 단계">` + steps.map((s, i) =>
    `<li class="pt-step is-${s.state}" title="${PROJ_STEPS[i]} · ${stateTxt[s.state] || s.state}">
      <span class="pt-dot" aria-hidden="true">${svg}</span>
      <span class="pt-label">${PROJ_STEPS[i]}</span>
    </li>`).join('') + `</ol>`;
}

function projCardHTML(p){
  const blocked = p.status.key === 'blocked';
  return `<article class="pt-card${blocked ? ' is-blocked' : ''}" data-proj="${esc(p.key)}" tabindex="0" role="button" aria-label="${esc(p.name)} — ${esc(p.status.label)}. 눌러서 세부 태스크 보기">
    <div class="pt-id">
      <h3 class="pt-name">${esc(p.name)}</h3>
      <span class="pt-pill ${PROJ_PILL_CLS[p.status.key] || 'pt-pill-idle'}"><i></i>${esc(p.status.label)}</span>
      <div class="pt-owners" title="담당 ${esc(p.owners.title)}">${esc(p.owners.text)}</div>
    </div>
    <div class="pt-progress">
      ${projTrackHTML(p.steps)}
      <p class="pt-summary" title="${esc(p.summary)}">${esc(p.summary)}</p>
    </div>
    <div class="pt-cta">
      <button type="button" class="pt-btn ${blocked ? 'pt-btn-blocked' : 'pt-btn-detail'}" data-proj-cta="${esc(p.key)}">${blocked ? '조치하기' : '상세 보기'}</button>
    </div>
  </article>`;
}

function projSigOf(models){
  return JSON.stringify([projFilter, models.map(p => [p.key, p.name, p.status.key, p.summary,
    p.owners.text, p.steps.map(s => s.state).join(''),
    p.tasks.map(t => [t.id, t.status || '', t.title || '', t.updatedAt || t.ts || 0, t.progress == null ? '' : t.progress, t.blockedReason || '', t.bottleneck || ''])])]);
}

function renderProjects(){
  const list = $('#projList');
  if (!list) return;
  const models = projModels();
  const meta = $('#projMeta');
  if (meta) meta.textContent = models.length
    ? `${projKstDate()} 기준 · rooms/main/tasks 실시간 · 카드를 누르면 세부 태스크·대화가 열려요`
    : '실시간 동기화 · 카드를 누르면 세부 태스크·대화가 열려요';

  const blockedN = models.filter(p => p.status.key === 'blocked').length;
  const sel = $('#projFilter');
  if (sel){
    if (projFilter.startsWith('proj:') && !models.some(p => 'proj:' + p.key === projFilter)) projFilter = 'all';
    const opts = [
      `<option value="all">전체 ${models.length}개</option>`,
      `<option value="blocked">막힘만 ${blockedN}개</option>`,
      ...models.map(p => `<option value="proj:${esc(p.key)}">${esc(p.name)} (${p.tasks.length})</option>`),
    ].join('');
    if (sel.dataset.opts !== opts){
      sel.innerHTML = opts;
      sel.dataset.opts = opts;
    }
    sel.value = projFilter;
  }

  let shown = models;
  if (projFilter === 'blocked') shown = models.filter(p => p.status.key === 'blocked');
  else if (projFilter.startsWith('proj:')) shown = models.filter(p => 'proj:' + p.key === projFilter);

  const sig = projSigOf(models) + '|' + projFilter;
  if (sig !== projListSig){
    projListSig = sig;
    if (!models.length){
      list.innerHTML = `<div class="pt-empty">아직 불러온 업무가 없어요 — 연결되면 rooms/main/tasks 가 프로젝트별로 여기에 나타납니다.</div>`;
    } else if (!shown.length){
      list.innerHTML = `<div class="pt-empty">${projFilter === 'blocked' ? '지금 막힌 프로젝트가 없어요 — 모두 순조롭게 진행 중이에요.' : '해당 프로젝트가 없어요.'}</div>`;
    } else {
      list.innerHTML = shown.map(projCardHTML).join('');
    }
  }

  const foot = $('#projFoot');
  if (foot){
    const cnt = { todo:0, doing:0, submitted:0, verified:0, rejected:0, done:0, blocked:0 };
    let total = 0;
    models.forEach(p => p.tasks.forEach(t => {
      total++;
      const st = t.status || 'todo';
      cnt[st] = (cnt[st] || 0) + 1;
    }));
    foot.innerHTML = `<span class="pt-foot-lead">실시간 요약</span>`
      + `<span>프로젝트 <b>${models.length}</b> <small>(막힘 ${blockedN})</small></span>`
      + `<span>태스크 <b>${total}</b></span>`
      + `<span>진행 중 <b>${cnt.doing}</b></span>`
      + `<span>막힘 <b>${cnt.blocked}</b></span>`
      + `<span>검수 대기 <b>${cnt.submitted}</b></span>`
      + `<span>할 일 <b>${cnt.todo}</b></span>`
      + `<span>완료 <b>${cnt.done + cnt.verified}</b></span>`
      + `<span class="pt-foot-note">rooms/main/tasks · ${projKstDate()} 기준</span>`;
  }

  renderProjDrawer();
}

/* ---------- 프로젝트 상세 드로어 ---------- */
function projEvidenceLinks(t){
  const out = [];
  const push = (v) => {
    if (!v) return;
    if (Array.isArray(v)){ v.forEach(push); return; }
    if (typeof v === 'object'){ if (v.url) push(v.url); return; }
    const s = String(v).trim();
    if (/^https?:\/\//i.test(s) && !out.includes(s)) out.push(s);
  };
  ['evidenceUrl','evidenceUrls','evidence','proofUrl','proof','resultUrl','deliverableUrl','link','url','driveUrl'].forEach(k => push(t[k]));
  const scan = String(t.note || '').match(/https?:\/\/[^\s)<>"]+/g) || [];
  scan.forEach(push);
  return out;
}

function pdwTaskHTML(t){
  const st = t.status || 'todo';
  const closed = projIsClosed(t);
  const bn = closed ? [] : tdBottlenecksOf(t);
  const blocked = !closed && projIsBlocked(t);
  const pr = tdProgressOf(t);
  const owner = String(t.assignee || t.owner || '미지정').trim() || '미지정';
  const m = tdMemberFor(owner) || tdMemberFor(t.owner);
  const emoji = (m && m.emoji) || '🤖';
  const aw = String(t.activeWorker || '').trim();
  const badgeCls = blocked ? 'td-status-blocked' : ('td-status-' + (TD_ORDER.includes(st) ? st : 'doing'));
  const badgeTxt = blocked ? '막힘' : (TD_LABEL[st] || st);
  const when = fmtAgo(t.updatedAt || t.ts || t.completedAt);
  const dlRaw = t.dueAt ? (Number(t.dueAt) || Date.parse(t.dueAt)) : NaN;
  const dueTxt = !isNaN(dlRaw) ? fmtDate(dlRaw) : '';
  const links = projEvidenceLinks(t);
  const note = String(t.note || '').trim();
  const nextAction = String(t.nextAction || '').trim();
  const stepsArr = Array.isArray(t.steps) ? t.steps.filter(Boolean) : [];
  const doneSteps = Number(t.doneSteps) || 0;

  return `<article class="pdw-task${blocked ? ' is-blocked' : ''} is-${esc(st)}" data-task-id="${esc(t.id)}">
    <div class="pdw-task-top">
      <span class="td-status ${badgeCls}"><i></i>${esc(badgeTxt)}</span>
      ${dueTxt ? `<span class="td-due" title="마감 ${esc(dueTxt)}">⏰ ${esc(dueTxt)} 마감</span>` : ''}
      ${when ? `<span class="pdw-when">${esc(when)}</span>` : ''}
    </div>
    <div class="pdw-task-title">${esc(projTitle(t))}</div>
    ${tdProgressHTML(pr)}
    <div class="pdw-meta">
      <span class="td-badge-owner"><span class="td-emoji">${esc(emoji)}</span>담당 ${esc(owner)}</span>
      ${aw ? `<span class="td-badge-worker"><span class="td-emoji">⚙️</span>작업 ${esc(aw)}</span>` : ''}
      <span class="pdw-id" title="rooms/main/tasks/${esc(t.id)}">#${esc(String(t.id).slice(0, 22))}</span>
    </div>
    ${bn.length ? `<div class="td-bn-list">${bn.map(b => `<span class="td-bn td-bn-${esc(b.type)}" title="${esc(b.detail || b.reason)}">${b.type === 'overdue' ? '⏰' : (b.type === 'no-owner' ? '👤' : '⛔')} ${esc(b.reason)}${b.unblockOwner ? ` · 해소 ${esc(b.unblockOwner)}` : ''}${b.waitingSince ? ` · 대기 ${esc(fmtAgo(b.waitingSince) || fmtDate(b.waitingSince))}` : ''}</span>`).join('')}</div>` : ''}
    ${note ? `<p class="pdw-note">${esc(note)}</p>` : ''}
    ${nextAction && nextAction !== note ? `<p class="pdw-note pdw-next"><b>다음 액션</b> ${esc(nextAction)}</p>` : ''}
    ${links.length ? `<div class="pdw-links">${links.map((u, i) => `<a class="pdw-link" href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer">🔗 증빙${links.length > 1 ? ' ' + (i + 1) : ''} ↗</a>`).join('')}</div>` : ''}
    ${stepsArr.length ? `<details class="pdw-steps"><summary>단계 ${doneSteps}/${Number(t.totalSteps) || stepsArr.length} 보기</summary><ol>${stepsArr.map(s => `<li>${esc(s)}</li>`).join('')}</ol></details>` : ''}
    ${bn.length ? tdComboHTML(t, tdPrimaryBn(bn), 'proj', bn) : ''}
  </article>`;
}

function projDrawerSigOf(p){
  return JSON.stringify([p.key, p.name, p.status.key, p.summary, p.owners.text, p.steps.map(s => s.state).join(''),
    p.tasks.map(t => [t.id, t.status || '', t.title || '', t.note || '', t.nextAction || '', t.updatedAt || t.ts || 0, t.progress == null ? '' : t.progress, t.blockedReason || '', t.bottleneck || '', t.activeWorker || '', t.owner || t.assignee || '', (t.steps || []).length, t.doneSteps || 0])]);
}

function renderProjDrawer(){
  const d = $('#projDrawer');
  if (!d || d.hidden || !projDrawerKey) return;
  const p = projModels().find(x => x.key === projDrawerKey);
  if (!p){ closeProjDrawer(); return; }
  const sig = projDrawerSigOf(p);
  if (sig === projDrawerSig) return;
  projDrawerSig = sig;
  const titleEl = $('#projDrawerTitle');
  if (titleEl) titleEl.innerHTML = `${esc(p.name)} <span class="pt-pill ${PROJ_PILL_CLS[p.status.key] || 'pt-pill-idle'}"><i></i>${esc(p.status.label)}</span>`;
  const body = $('#projDrawerBody');
  if (!body) return;
  const openN = p.tasks.filter(t => !projIsClosed(t)).length;
  body.innerHTML = `
    <div class="pdw-top">
      <button type="button" class="btn btn-primary btn-tiny" id="pdwChatBtn" title="실시간 대화 드로어 열기">💬 대화 열기</button>
      <span class="pdw-top-txt">담당 ${esc(p.owners.title || p.owners.text)}</span>
    </div>
    <div class="pdw-track-card">
      ${projTrackHTML(p.steps)}
      <p class="pdw-track-summary">${esc(p.summary)}</p>
    </div>
    <div class="pdw-sec">
      <h3>세부 태스크 <small>${p.tasks.length}건 · 진행 ${openN}건 · 완료 ${p.tasks.length - openN}건</small></h3>
      <small>막힘 → 진행 순</small>
    </div>
    ${p.tasks.map(pdwTaskHTML).join('') || '<div class="pt-empty">이 프로젝트에 태스크가 없어요.</div>'}`;
}

function openProjDrawer(key){
  projDrawerKey = key;
  projDrawerSig = '';
  const d = $('#projDrawer');
  if (d){ d.hidden = false; d.setAttribute('aria-hidden', 'false'); }
  renderProjDrawer();
  const btn = $('#projDrawerClose');
  if (btn) { try{ btn.focus({ preventScroll: true }); }catch(e){} }
}

function closeProjDrawer(){
  projDrawerKey = '';
  projDrawerSig = '';
  const d = $('#projDrawer');
  if (d){ d.hidden = true; d.setAttribute('aria-hidden', 'true'); }
}

/* ---------- 실시간 대화 드로어 — #chat 카드를 옮겨 담았다 돌려놓는다 ---------- */
function openChatDrawer(){
  const d = $('#chatDrawer');
  const body = $('#chatDrawerBody');
  const chat = $('#chat');
  if (!d || !body || !chat) return;
  if (!chatDrawerOpen){
    body.appendChild(chat);
    chat.classList.add('is-in-drawer');
    chatDrawerOpen = true;
  }
  d.hidden = false;
  d.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => {
    const log = $('#chatLog');
    if (log) log.scrollTop = log.scrollHeight;
  });
  const inp = $('#chatInput');
  if (inp) setTimeout(() => { try{ inp.focus({ preventScroll: true }); }catch(e){} }, 120);
}

function closeChatDrawer(){
  const d = $('#chatDrawer');
  const slot = $('#chatSlot');
  const chat = $('#chat');
  if (chat && slot && chat.parentElement !== slot){
    slot.appendChild(chat);
    chat.classList.remove('is-in-drawer');
  }
  if (d){ d.hidden = true; d.setAttribute('aria-hidden', 'true'); }
  chatDrawerOpen = false;
}

/* ---------- 상단 3탭: 프로젝트 · 3D 맵 · 인계·런타임 ---------- */
function setAxisTab(tab, opts){
  if (!['projects','map','ops','publish'].includes(tab)) tab = 'projects';
  axisTab = tab;
  document.body.setAttribute('data-axis-tab', tab);
  $$('#axisTabs .axis-tab').forEach(b => {
    const on = b.getAttribute('data-axis-tab') === tab;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const viewIds = { projects:'#viewProjects', map:'#viewMap', ops:'#viewOps', publish:'#viewPublish' };
  Object.keys(viewIds).forEach(v => {
    const el = $(viewIds[v]);
    if (el) el.hidden = v !== tab;
  });
  if (tab !== 'map') closeChatDrawer();
  if (tab !== 'publish' && snsDrawerKey) closeSnsDrawer();
  if (tab === 'map'){
    requestAnimationFrame(() => {
      if (mapView === '3d' && window.Office3D && Office3D.isReady()){
        Office3D.resize();
        Office3D.setActive(true);
      } else if (mapView === '2d'){
        syncPeople();
        mapLayer.nodes.forEach(n => updateBubble(n));
      }
    });
  } else if (mapView === '3d' && window.Office3D && Office3D.isReady() && map3dState === 'ready'){
    Office3D.setActive(false);
  }
  if (tab === 'ops'){
    if (!tdOpen){ tdOpen = true; tdRenderOpen(); }
    renderTaskDash();
  }
  if (tab === 'projects'){
    projListSig = '';
    renderProjects();
  }
  if (tab === 'publish'){
    renderSnsHub();
    loadSnsHub({ quiet:true });
  }
  try{ sessionStorage.setItem(AXIS_TAB_KEY, tab); }catch(e){}
}

function initTimeline(){
  const tabs = $('#axisTabs');
  if (tabs) tabs.addEventListener('click', (e) => {
    const b = e.target.closest('.axis-tab[data-axis-tab]');
    if (b) setAxisTab(b.getAttribute('data-axis-tab'));
  });

  const sel = $('#projFilter');
  if (sel) sel.addEventListener('change', () => {
    projFilter = sel.value || 'all';
    renderProjects();
  });

  const list = $('#projList');
  if (list){
    list.addEventListener('click', (e) => {
      const card = e.target.closest('.pt-card[data-proj]');
      if (card) openProjDrawer(card.getAttribute('data-proj'));
    });
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.pt-card[data-proj]');
      if (!card || e.target.closest('button')) return;
      e.preventDefault();
      openProjDrawer(card.getAttribute('data-proj'));
    });
  }

  const pd = $('#projDrawer');
  if (pd){
    pd.addEventListener('click', (e) => {
      if (e.target.closest('[data-proj-close]') || e.target.closest('#projDrawerClose')){ closeProjDrawer(); return; }
      if (e.target.closest('#pdwChatBtn')){ closeProjDrawer(); openChatDrawer(); return; }
      const run = e.target.closest('button[data-td-run]');
      if (run){
        const id = run.getAttribute('data-task-id');
        if (id) tdRunCombo(id, run);
      }
    });
    pd.addEventListener('change', (e) => {
      const combo = e.target.closest('select[data-td-combo]');
      if (!combo) return;
      const key = combo.getAttribute('data-combo-key') || '';
      if (key) tdComboPick[key] = combo.value;
      const wrap = combo.closest('.td-combo');
      if (!wrap) return;
      const rb = wrap.querySelector('button[data-td-run]');
      const stt = wrap.querySelector('[data-td-combo-status]');
      const isState = tdComboIsState(combo.value);
      if (rb){ rb.textContent = isState ? '실행' : '지시'; rb.classList.toggle('is-state', isState); }
      if (stt){ stt.textContent = ''; stt.classList.remove('is-err'); }
    });
  }

  const cd = $('#chatDrawer');
  if (cd) cd.addEventListener('click', (e) => {
    if (e.target.closest('[data-chatdrawer-close]') || e.target.closest('#chatDrawerClose')) closeChatDrawer();
  });
  const cdb = $('#chatDrawerBtn');
  if (cdb) cdb.addEventListener('click', () => { if (chatDrawerOpen) closeChatDrawer(); else openChatDrawer(); });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (chatDrawerOpen){ closeChatDrawer(); return; }
    if (snsDrawerKey){ closeSnsDrawer(); return; }
    if (projDrawerKey) closeProjDrawer();
  });

  setAxisTab('projects');
}

/* =========================================================
   메시지 보내기
   ========================================================= */
function insertMention(name){
  const input = $('#chatInput');
  if (!input) return;
  const at = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, at);
  const after = input.value.slice(at);
  const glue = before && !/\s$/.test(before) ? ' ' : '';
  input.value = `${before}${glue}${name} ${after}`;
  const pos = (before + glue + name + ' ').length;
  input.focus();
  input.setSelectionRange(pos, pos);
}

function localAttachment(a, ts){
  return {
    id: a.id,
    name: a.localName || a.name,
    mime: a.localMime || a.mime || 'application/octet-stream',
    size: Number(a.localSize || dataUrlBytes(a.dataUrl)) || 0,
    dataUrl: a.dataUrl,
    ts, from: me.handle,
  };
}

async function sendMessage(text){
  const room = activeRoom;
  const rpath = roomPath(room);
  const store = messagesOf(room);
  let t = String(text || '').trim();
  /* 🧠 AX 전용 방 · ☯️ 기문둔갑 전용 방에서는 @멘션이 없으면 담당 전문가를 자동으로 붙여 호출한다 */
  if (isDedicated(room) && t && !/@[가-힣A-Za-z0-9_]{1,20}/.test(t)) t = ROOM_DEFS[room].expert + ' ' + t;
  const atts = staged.slice();
  if (!t && !atts.length) return;
  if (sending) return;

  const target0 = currentTarget();
  let target = target0;
  let mode = (target && target.kind === 'drive') ? 'drive' : 'local';

  /* 1개 최대 100MB, 한 번에 붙인 합계도 100MB */
  const overCap = atts.find(a => (Number(a.size) || 0) > MAX_UPLOAD_BYTES);
  if (overCap){
    toast(`‘${overCap.name}’은(는) 최대 ${MAX_UPLOAD_MB}MB까지 올릴 수 있어요`);
    return;
  }
  const allBytes = atts.reduce((s, a) => s + (Number(a.size) || 0), 0);
  if (allBytes > MAX_UPLOAD_BYTES){
    toast(`한 번에 올리는 파일 합계는 최대 ${MAX_UPLOAD_MB}MB까지예요 — 나눠서 보내 주세요`);
    return;
  }

  /* 5MB를 넘거나 DB에 담기지 않는 파일은 ☁️ 드라이브로 자동 전환 (100MB까지) */
  if (atts.length && mode === 'local' && atts.some(a => localTooBig(a))){
    const auto = autoDriveTarget();
    target = auto;
    mode = 'drive';
    if (auto.value){ uploadTargetId = auto.value; renderUploadTargets(); }
    toast(`5MB가 넘는 파일은 ☁️ 드라이브(${auto.projectName}${auto.date ? ' / ' + auto.date : ''})로 올려요`);
  }

  /* 드라이브로 올릴 때 권한이 없으면 연결을 시도하고, 실패하면 소용량 파일은 웹 파일함으로 폴백 */
  if (atts.length && mode === 'drive' && !driveReady()){
    if (isAgentAccount()){
      if (atts.some(a => localTooBig(a))){
        toast(`☁️ ${MAX_FILE_MB}MB가 넘는 파일은 사장님 Google 계정(${OWNER_EMAIL}) 전용 드라이브로만 올릴 수 있어요`);
        return;
      }
      mode = 'local';
    } else {
      const ok = await connectDrive();
      if (!ok){
        if (atts.some(a => localTooBig(a))){
          toast('☁️ 드라이브 연결이 필요해요 — ‘☁️ 드라이브 연결’을 한 번 눌러 구글 동의만 해 주세요. 그 뒤로는 100MB까지 바로 올라가요');
          return;
        }
        mode = 'local';
      }
    }
  }
  if (atts.length && mode === 'local'){
    /* 한 메시지(messages/<id> 노드)에 담기는 합계도 본다 — RTDB 노드 10MB 한도 */
    const total = atts.reduce((s, a) => s + (Number(a.localSize || dataUrlBytes(a.dataUrl)) || 0), 0);
    if (total > MAX_MSG_TOTAL_BYTES){
      toast(`한 메시지에 붙일 수 있는 합계는 ${Math.round(MAX_MSG_TOTAL_BYTES / (1024 * 1024))}MB예요 — 나눠서 보내거나 큰 파일은 ☁️ 드라이브 폴더를 골라 주세요`);
      return;
    }
  }

  sending = true;
  const btn = $('#sendBtn');
  if (btn){ btn.disabled = true; btn.textContent = mode === 'drive' ? '☁️ 올리는 중…' : '올리는 중…'; }

  const ts = Date.now();
  const id = `m${ts}-${Math.random().toString(36).slice(2, 6)}`;
  const outAtts = [];
  const failedIds = [];
  try{
    if (mode === 'drive'){
      let i = 0;
      for (const a of atts){
        i++;
        try{
          const blob = a.file || dataUrlToFile(a);
          if (!blob) throw new Error(`‘${a.name}’ 파일을 다시 읽지 못했어요 — 📎로 다시 붙여 주세요`);
          if (btn) btn.textContent = `☁️ ${i}/${atts.length}`;
          const meta = await uploadToDrive(blob, { name: a.name, mime: a.mime, size: a.size }, target.folderId, (prog) => {
            if (btn) btn.textContent = `☁️ ${i}/${atts.length} · ${Math.round((prog || 0) * 100)}%`;
          });
          const att = driveAttachment(meta, target, ts, a.id);
          outAtts.push(att);
          await registerDriveFile(att, id);
        }catch(err){
          console.warn('[drive upload]', err);
          failedIds.push(a.id);
          toast(err && err.message ? err.message : '드라이브 업로드에 실패했어요');
        }
      }
      if (!outAtts.length && !t){
        toast('올린 파일이 없어요 — 드라이브 연결과 폴더를 확인해 주세요');
        return;
      }
    } else {
      for (const a of atts){
        const local = localAttachment(a, ts);
        await apiPut(`${rpath}/files/${local.id}`, { ...local, msgId: id });
        outAtts.push(local);
      }
    }

    const driveCount = outAtts.filter(isDriveAtt).length;
    const note = driveCount
      ? `☁️ 드라이브 ${target.projectName || ''}${target.date ? ' / ' + target.date : ''} 폴더에 ${driveCount}개를 올렸어요.`
      : (outAtts.length ? '📎 파일을 올렸어요.' : '');
    const body = t || note;
    const message = { from: me.handle, name: me.name, text: body, ts, attachments: outAtts };
    await apiPut(`${rpath}/messages/${id}`, message);
    /* AI 라운드테이블·에이전트온 웹훅은 전체 비서실(rooms/main) 글에만 보낸다.
       🧠 AX 전용 방 글은 AX 실시간 웹훅으로 보낸다(서버가 질문을 다시 읽어 @AX전문가 답장을 저장 · 실패 시 5분 감시가 백업). */
    if (room === 'main'){
      HOOKS.forEach(url => {
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, hasAttachments: outAtts.length > 0, attachmentCount: outAtts.length }),
        }).catch(() => {});
      });
    } else if (room === 'ax' && AX_HOOK){
      /* 로그인한 사장님의 Firebase ID 토큰을 Bearer 로 붙여 호출한다 — 서버가 허용 계정인지 검증한다 */
      driveIdToken(false).then(token => {
        if (!token) return;
        return fetch(AX_HOOK, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
          body: JSON.stringify({ id, room: 'ax', text: body, from: me.handle, name: me.name }),
        });
      }).catch(() => {});
    }
    /* 📲 텔레그램 1:1 알림 — 글 저장 1회당 1번만(위 두 웹훅과 별개). 방 이름은 웹앱이 🏢/🧠 로 붙인다. */
    notifyTelegram({ id, room, from: me.handle, name: me.name, text: body });
    const input = $('#chatInput'); if (input) input.value = '';
    staged = staged.filter(a => failedIds.includes(a.id));
    renderTray();
    /* 즉시 화면 반영 */
    store[id] = message;
    const fstore = filesOfRoom(room);
    outAtts.forEach(a => { if (isDedicated(room) && !isDriveAtt(a)) fstore[a.id] = { ...a, msgId: id }; else state.files[a.id] = { ...a, msgId: id }; });
    indexMessages();
    renderChat(); renderFileBox(); renderPeople();
    if (room === 'ax') toast('🧠 AX 전용 방에 올렸어요 — @AX전문가가 곧 답해요');
    if (room === 'gimun') toast('☯️ 기문둔갑 전용 방에 올렸어요 — @기문전문가가 곧 답해요');
    if (room === 'myeongri') toast('🧭 명리학 전용 방에 올렸어요 — @명리대가가 곧 답해요');
    loadMessages(room);
  }catch(err){
    console.warn(err);
    toast('전송 실패 — 연결을 확인해 주세요');
  }finally{
    sending = false;
    if (btn){ btn.disabled = false; btn.textContent = '보내기'; }
  }
}

/* ---------- 업무 등록 ---------- */
async function createTask(title, owner, status){
  const t = String(title || '').trim();
  if (!t) { toast('업무 내용을 입력해 주세요'); return; }
  const id = `t${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
  try{
    await apiPut(`${ROOM}/tasks/${id}`, {
      title: t, owner: owner || '@전체', status: status || 'todo',
      createdBy: me.handle, ts: Date.now(),
    });
    state.tasks[id] = { title: t, owner: owner || '@전체', status: status || 'todo', createdBy: me.handle, ts: Date.now() };
    renderBoard();
    loadTasks();
    toast('업무를 등록했어요');
  }catch(err){
    console.warn(err); toast('등록에 실패했어요');
  }
}

function openTaskModal(msgId){
  const msg = findMessage(msgId);
  if (!msg) return;
  const modal = $('#taskModal');
  const raw = String(msg.text || '');
  const mention = (raw.match(/@([가-힣A-Za-z0-9_]{1,20})/) || [])[1];
  const owner = mention ? (memberByHandle('@' + mention) || {}).handle : (memberByHandle(msg.from) || {}).handle;
  renderOwnerSelects();
  $('#tmTitle').value = raw.replace(/\s+/g, ' ').slice(0, 120) ||
    (attachmentsOf(msg)[0] || {}).name || '';
  if (owner) $('#tmOwner').value = owner;
  $('#tmStatus').value = 'todo';
  $('#tmNote').textContent = `보낸 사람 ${msg.from || ''} · ${timeOf(msg.ts)} · 채팅 내용을 그대로 업무로 옮겼어요. 필요하면 고쳐 주세요.`;
  modal.hidden = false;
  $('#tmTitle').focus();
}

function openTaskModalFor(member){
  renderOwnerSelects();
  $('#tmTitle').value = '';
  if (member && member.handle) $('#tmOwner').value = member.handle;
  $('#tmStatus').value = 'todo';
  $('#tmNote').textContent = `${member.name || ''}(${member.handle || ''})에게 업무를 등록해요.`;
  $('#taskModal').hidden = false;
  $('#tmTitle').focus();
}

/* =========================================================
   ⚙️ 설정
   ========================================================= */
function loadSettings(){
  try{
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    settings = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  }catch(e){ settings = { ...DEFAULT_SETTINGS }; }
  settings.font = clamp(Number(settings.font) || 15, 12, 20);
  settings.bubble = clamp(Number(settings.bubble) || 1, 0.8, 1.5);
  if (typeof settings.usageShow !== 'boolean') settings.usageShow = true;
  if (!MAP_HEIGHT[settings.mapHeight]) settings.mapHeight = 'auto';
  if (!SPEED_FACTOR[settings.speed]) settings.speed = 'normal';
  if (!['always','work','off'].includes(settings.bubbleMode)) settings.bubbleMode = 'always';
}
function saveSettings(){
  try{ localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }catch(e){}
}
function applySettings(){
  const root = document.documentElement;
  root.style.setProperty('--fs-unit', (settings.font / 15).toFixed(4));
  root.style.setProperty('--bubble-unit', String(settings.bubble));
  root.style.setProperty('--map-max-h', MAP_HEIGHT[settings.mapHeight] || 'none');
  document.body.setAttribute('data-bubble', settings.bubbleMode);
  /* '크게'는 지도를 넓게 그려 좁은 화면에서 옆으로 넘겨 볼 수 있게 */
  const wrap = $('.map-wrap');
  if (wrap) wrap.classList.toggle('is-wide', settings.mapHeight === 'large');

  mapLayer.nodes.forEach(n => { updateBubble(n); });
  renderPersonDetail();
  if (window.Office3D && Office3D.isReady()){ Office3D.resize(); Office3D.refresh(); }
  if (!settings.move){
    mapLayer.nodes.forEach(n => {
      if (!n.anchor) return;
      n.x = n.anchor.x; n.y = n.anchor.y; n.tx = n.x; n.ty = n.y;
      n.moving = false; n.bob = 0; placeNode(n);
    });
  }
  syncSettingsUI();
}
function setSetting(key, value){
  settings[key] = value;
  saveSettings();
  applySettings();
}
function syncSettingsUI(){
  const fs = $('#fsRange'); if (fs) fs.value = String(settings.font);
  const fsVal = $('#fsVal');
  const fontName = settings.font <= 13 ? '작게' : settings.font >= 20 ? '아주 크게' : settings.font >= 18 ? '크게' : '보통';
  if (fsVal) fsVal.textContent = `${fontName} · ${settings.font}px`;
  $$('#fsPresets button').forEach(b => b.classList.toggle('is-on', Number(b.dataset.fs) === settings.font));

  const br = $('#bubbleRange'); if (br) br.value = String(settings.bubble);
  const bv = $('#bubbleVal');
  const bName = settings.bubble <= 0.9 ? '작게' : settings.bubble >= 1.45 ? '아주 크게' : settings.bubble >= 1.2 ? '크게' : '보통';
  if (bv) bv.textContent = `${bName} · ${Number(settings.bubble).toFixed(2)}x`;
  $$('#bubblePresets button').forEach(b => b.classList.toggle('is-on', Math.abs(Number(b.dataset.bubble) - settings.bubble) < 0.001));

  $$('#bubbleModeSeg button').forEach(b => b.classList.toggle('is-on', b.dataset.mode === settings.bubbleMode));
  $$('#speedSeg button').forEach(b => b.classList.toggle('is-on', b.dataset.speed === settings.speed));

  const mv = $('#moveToggle'); if (mv) mv.checked = !!settings.move;
  const usg = $('#usageToggle'); if (usg) usg.checked = settings.usageShow !== false;
  const as = $('#autoScrollToggle'); if (as) as.checked = !!settings.autoScroll;
  const sd = $('#soundToggle'); if (sd) sd.checked = !!settings.sound;
  const mh = $('#mapHeightSel'); if (mh) mh.value = settings.mapHeight;
}

/* =========================================================
   렌더 묶음
   ========================================================= */
function renderAll(){
  syncPeople();
  renderStrip();
  renderMentionBar();
  renderPersonDetail();
  syncRoomTabs();
  renderChat();
  renderDriveBox();
  renderUploadTargets();
  renderFileBox();
  renderBoard();
  renderOwnerSelects();
}

/* ---------- 정체성 ---------- */
function setMe(identity){
  me = { ...identity };
  try{ localStorage.setItem('pickle.office.me', JSON.stringify(me)); }catch(e){}
  const sel = $('#whoSelect');
  if (sel){
    const preset = Object.keys(IDENTITIES).find(k => IDENTITIES[k].id === me.id);
    sel.value = preset || 'custom';
    const cn = $('#customName');
    if (cn){
      if (preset) cn.hidden = true;
      else { cn.hidden = false; cn.value = me.name; }
    }
  }
  renderAll();
  touchPresence();
}

/* =========================================================
   이벤트 연결
   ========================================================= */
function wireEvents(){
  /* 채팅 전송 */
  const chatForm = $('#chatForm');
  if (chatForm){
    chatForm.addEventListener('submit', e => {
      e.preventDefault();
      sendMessage($('#chatInput').value);
    });
  }

  /* 🏢 전체 비서실 | 🧠 AX 전용 방 탭 */
  const roomTabs = $('#roomTabs');
  if (roomTabs){
    roomTabs.addEventListener('click', e => {
      const btn = e.target.closest('.room-tab[data-room]');
      if (btn) setActiveRoom(btn.getAttribute('data-room'));
    });
  }

  /* 멘션 칩 — renderMentionBar() 가 다시 그려도 계속 동작하도록 위임 */
  const mentionBar = $('#mentionBar');
  if (mentionBar){
    mentionBar.addEventListener('click', e => {
      const btn = e.target.closest('.chip[data-mention]');
      if (btn) insertMention(btn.getAttribute('data-mention'));
    });
  }

  /* 📎 첨부 */
  const attachBtn = $('#attachBtn');
  const fileInput = $('#fileInput');
  if (attachBtn && fileInput) attachBtn.addEventListener('click', () => fileInput.click());
  if (fileInput) fileInput.addEventListener('change', () => {
    addFiles(fileInput.files);
    fileInput.value = '';
  });

  /* 붙여넣기 (Ctrl+V 이미지) */
  document.addEventListener('paste', e => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    const files = [];
    for (const it of items){
      if (it.kind === 'file'){
        const f = it.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length){
      e.preventDefault();
      addFiles(files);
    }
  });

  /* 드래그 앤 드롭 */
  const overlay = $('#dropOverlay');
  let dragDepth = 0;
  const hasFiles = (e) => {
    const dt = e.dataTransfer;
    return !!(dt && Array.from(dt.types || []).includes('Files'));
  };
  window.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    if (overlay) overlay.hidden = false;
  });
  window.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (overlay) overlay.hidden = false;
  });
  window.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth && overlay) overlay.hidden = true;
  });
  window.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    if (overlay) overlay.hidden = true;
    addFiles(e.dataTransfer.files);
  });

  /* 라이트박스 */
  const lb = $('#lightbox');
  if (lb){
    lb.addEventListener('click', e => { if (e.target === lb) closeLightbox(); });
    $('#lbClose')?.addEventListener('click', closeLightbox);
    $('#lbDownload')?.addEventListener('click', () => {
      if (!lbCurrent) return;
      const url = downloadUrlFor(lbCurrent);
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = lbCurrent.name || 'file';
      if (isDriveAtt(lbCurrent)) a.target = '_blank';
      document.body.appendChild(a); a.click(); a.remove();
    });
  }

  /* 업무 보드 */
  const taskForm = $('#taskForm');
  if (taskForm){
    taskForm.addEventListener('submit', async e => {
      e.preventDefault();
      await createTask($('#taskTitle').value, $('#taskOwner').value, $('#taskStatus').value);
      $('#taskTitle').value = '';
    });
  }

  /* 정체성 */
  const who = $('#whoSelect');
  if (who){
    who.addEventListener('change', () => {
      if (who.value === 'custom'){
        const cn = $('#customName');
        cn.hidden = false; cn.focus();
        return;
      }
      setMe(IDENTITIES[who.value] || IDENTITIES.owner);
    });
  }
  const cn = $('#customName');
  if (cn){
    cn.addEventListener('change', () => {
      const name = cn.value.trim();
      if (!name){ toast('이름을 입력해 주세요'); return; }
      setMe({
        id: 'guest-' + name.replace(/\s+/g, '').slice(0, 10),
        name,
        handle: '@' + name.replace(/\s+/g, ''),
        emoji: '🙂', color: '#e2d6ef', role: '게스트', room: 'lounge',
      });
    });
  }

  /* 가이드 모달 */
  const guide = $('#guideModal');
  const openGuide = () => { if (guide) guide.hidden = false; };
  const closeGuide = () => { if (guide) guide.hidden = true; };
  $('#guideBtn')?.addEventListener('click', openGuide);
  $('#guideClose')?.addEventListener('click', closeGuide);
  if (guide) guide.addEventListener('click', e => { if (e.target === guide) closeGuide(); });

  /* 설정 모달 */
  const settingsModal = $('#settingsModal');
  const openSettings = () => { syncSettingsUI(); if (settingsModal) settingsModal.hidden = false; };
  const closeSettings = () => { if (settingsModal) settingsModal.hidden = true; };
  $('#settingsBtn')?.addEventListener('click', openSettings);
  $('#settingsClose')?.addEventListener('click', closeSettings);
  if (settingsModal) settingsModal.addEventListener('click', e => { if (e.target === settingsModal) closeSettings(); });

  $('#fsRange')?.addEventListener('input', e => setSetting('font', Number(e.target.value)));
  $$('#fsPresets button').forEach(b => b.addEventListener('click', () => setSetting('font', Number(b.dataset.fs))));
  $('#bubbleRange')?.addEventListener('input', e => setSetting('bubble', Math.round(Number(e.target.value) * 20) / 20));
  $$('#bubblePresets button').forEach(b => b.addEventListener('click', () => setSetting('bubble', Number(b.dataset.bubble))));
  $$('#bubbleModeSeg button').forEach(b => b.addEventListener('click', () => setSetting('bubbleMode', b.dataset.mode)));
  $$('#speedSeg button').forEach(b => b.addEventListener('click', () => setSetting('speed', b.dataset.speed)));
  $('#moveToggle')?.addEventListener('change', e => setSetting('move', e.target.checked));
  $('#usageToggle')?.addEventListener('change', e => setSetting('usageShow', e.target.checked));
  $('#autoScrollToggle')?.addEventListener('change', e => setSetting('autoScroll', e.target.checked));
  $('#soundToggle')?.addEventListener('change', e => {
    setSetting('sound', e.target.checked);
    if (e.target.checked){ armSound(); beep('msg'); }
  });
  $('#mapHeightSel')?.addEventListener('change', e => setSetting('mapHeight', e.target.value));
  $('#settingsReset')?.addEventListener('click', () => {
    settings = { ...DEFAULT_SETTINGS };
    saveSettings();
    applySettings();
    toast('설정을 기본값으로 돌렸어요');
  });

  /* 파일함 */
  $$('#fileFilter button').forEach(b => b.addEventListener('click', () => {
    fileFilter = b.dataset.filter;
    $$('#fileFilter button').forEach(x => x.classList.toggle('is-on', x === b));
    renderFileBox();
  }));
  $('#fileSyncBtn')?.addEventListener('click', () => loadDriveTree(true));

  /* ☁️ 구글 드라이브 */
  $('#driveConnectBtn')?.addEventListener('click', () => connectDrive());
  $('#driveUploadBtn')?.addEventListener('click', openDriveUploadModal);
  const upSel = $('#uploadTarget');
  if (upSel) upSel.addEventListener('change', () => {
    uploadTargetId = upSel.value;
    try{ localStorage.setItem(DRIVE_TARGET_KEY, uploadTargetId); }catch(e){}
    renderUploadTargets();
    renderTray();
  });
  const duModal = $('#driveUploadModal');
  const duClose = () => closeDriveUploadModal();
  $('#duClose')?.addEventListener('click', duClose);
  $('#duCancel')?.addEventListener('click', duClose);
  if (duModal) duModal.addEventListener('click', e => { if (e.target === duModal) duClose(); });
  $('#duProject')?.addEventListener('change', renderDuDates);
  $('#duDate')?.addEventListener('change', toggleDuNewDate);
  $('#duStart')?.addEventListener('click', runDriveUpload);

  /* ESC 닫기 */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    ['#guideModal', '#taskModal', '#settingsModal', '#driveUploadModal'].forEach(sel => {
      const el = $(sel); if (el) el.hidden = true;
    });
    closeLightbox();
  });

  /* 복사 버튼 */
  document.addEventListener('click', async e => {
    const btn = e.target.closest('[data-copy]');
    if (!btn) return;
    const el = document.getElementById(btn.getAttribute('data-copy'));
    if (!el) return;
    const text = el.textContent.trim();
    try{
      await navigator.clipboard.writeText(text);
      toast('복사했어요');
    }catch(err){
      const r = document.createRange(); r.selectNodeContents(el);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      toast('선택했어요 — Ctrl+C 로 복사하세요');
    }
  });

  /* 업무 모달 */
  const tm = $('#taskModal');
  const tmClose = () => { if (tm) tm.hidden = true; };
  $('#taskModalClose')?.addEventListener('click', tmClose);
  $('#tmCancel')?.addEventListener('click', tmClose);
  if (tm) tm.addEventListener('click', e => { if (e.target === tm) tmClose(); });
  $('#tmSave')?.addEventListener('click', async () => {
    await createTask($('#tmTitle').value, $('#tmOwner').value, $('#tmStatus').value);
    tmClose();
  });

  /* 화면 폭이 바뀌면 말풍선 크기 다시 계산 */
  let lastW = 0;
  window.addEventListener('resize', () => {
    const w = Math.round(window.innerWidth);
    if (w === lastW) return;
    lastW = w;
    mapLayer.nodes.forEach(n => updateBubble(n));
    if (window.Office3D && Office3D.isReady()) Office3D.resize();
    /* 직접 접고 편 적이 없으면 폭에 맞춰 자동으로 — 폰에서는 맵을 가리지 않게 접는다 */
    if (!mmTouched){
      const want = w > 560;
      if (want !== mmOpen){ mmOpen = want; mmRenderOpen(); }
    }
    if (!tdTouched){
      const wantD = w > 560;
      if (wantD !== tdOpen){ tdOpen = wantD; tdRenderOpen(); }
    }
  });

  /* 첫 사용자 동작에서 오디오 준비 */
  ['pointerdown','keydown'].forEach(ev => window.addEventListener(ev, armSound, { once:true }));
}

/* =========================================================
   📮 SNS 자동 발행 허브 — Day 3 UI 연동 (2026-12-22)
   - RTDB /sns_hub/items 구독(SSE 이벤트 + 30초 폴링 보완) · 1줄 카드 리스트
   - 상단 요약(오늘 KST) · 브랜드 필터 · 상세 드로어
   - 안전 게이트: preflight.passed === true && reviewedBy 존재 && reviewedBy !== createdBy && status === 'reviewed'
   - 1탭 승인: status/approvedBy/approvedAt 만 최소 PATCH · 보류: status:'draft' 만 PATCH
   - 모든 DB 텍스트는 esc() 로만, 링크·이미지는 https:// 스킴만 허용
   ========================================================= */
const SNS_PATH = 'sns_hub/items';
const SNS_BRAND_LABEL = { planluck:'PlanLuck', coax:'CO:AX LAB' };
const SNS_CHANNEL_LABEL = { threads:'Threads', instagram:'Instagram' };
const SNS_STATUS_LABEL = {
  draft:'초안', preflight_pass:'사전검수 통과', reviewed:'검수 완료',
  approved:'예약 완료', publishing:'발행 중', published:'발행 완료', failed:'실패', expired:'만료',
};
const SNS_STATUS_PILL = {
  draft:'sh-pill-draft', preflight_pass:'sh-pill-wait', reviewed:'sh-pill-wait',
  approved:'sh-pill-indigo', publishing:'sh-pill-indigo', published:'sh-pill-green', failed:'sh-pill-red', expired:'sh-pill-gray',
};
const SNS_PRE_STATUS = ['draft', 'preflight_pass', 'reviewed'];
let snsItems = {};            // /sns_hub/items 스냅샷 { itemId: item }
let snsHubLoaded = false;     // 한 번이라도 응답을 받았는지
let snsHubError = '';         // '' | 'forbidden' | 'network'
let snsBrandFilter = 'all';   // all | planluck | coax
let snsDrawerKey = '';        // 열려 있는 상세 드로어의 itemId
let snsDrawerSig = '';        // 드로어 재렌더 서명
let snsDrawerMsg = '';        // 드로어 안 마지막 동작 결과 문구
let snsBusyId = '';           // 승인/보류 PATCH 진행 중인 itemId
const snsHubState = { lastLoadAt: 0, loading: false };

/* https:// 만 통과시키는 링크·이미지 주소 검증 (그 외 스킴은 모두 버린다) */
function snsHttpsUrl(raw){
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 2048) return '';
  if (/[\u0000-\u001F\u007F]/.test(s)) return '';
  return /^https:\/\//i.test(s) ? s : '';
}
function snsKstToday(){
  try{ return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  catch(e){ return ''; }
}
function snsKstDate(iso){
  const t = Date.parse(String(iso == null ? '' : iso));
  if (!isFinite(t)) return '';
  return new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
}
function snsFmtIso(iso){
  const raw = String(iso == null ? '' : iso);
  const t = Date.parse(raw);
  if (!isFinite(t)) return raw;
  const d = new Date(t + 9 * 3600 * 1000).toISOString();
  return `${d.slice(0,10)} ${d.slice(11,16)} KST`;
}
function snsTimeLabel(item){
  const it = item || {};
  const slot = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(it.slot || '')) ? String(it.slot) : '';
  const t = Date.parse(String(it.scheduledAt || ''));
  const day = isFinite(t) ? new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10) : '';
  const hhmm = slot || (isFinite(t) ? new Date(t + 9 * 3600 * 1000).toISOString().slice(11, 16) : '--:--');
  if (!day || day === snsKstToday()) return hhmm;
  return `${day.slice(5).replace('-', '/')} ${hhmm}`;
}
function snsHandleLabel(v){
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  return s.indexOf('@') > 0 ? s : '@' + s.replace(/^@+/, '');
}

/* UI 단 안전 게이트 — 4개 조건을 모두 만족해야 1탭 승인 가능 */
function snsGate(item){
  const reasons = [];
  const it = item || {};
  const pre = (it.preflight && typeof it.preflight === 'object') ? it.preflight : {};
  if (pre.passed !== true) reasons.push('사전검수 미통과 (preflight.passed !== true)');
  const rb = String(it.reviewedBy || '').trim();
  const cb = String(it.createdBy || '').trim();
  if (!rb) reasons.push('검수자 없음 (reviewedBy 비어 있음)');
  else if (!cb) reasons.push('작성자 없음 (createdBy 비어 있음)');
  else if (rb === cb) reasons.push(`제작자와 검수자가 같음 (${rb})`);
  if (it.status !== 'reviewed') reasons.push(`검수 완료 상태가 아님 (status: ${String(it.status || '-')})`);
  return { ok: reasons.length === 0, reasons };
}

/* 오늘(KST) 요약 카운트 */
function snsTodayCounts(){
  const today = snsKstToday();
  const c = { total:0, wait:0, approved:0, published:0, failed:0 };
  Object.values(snsItems || {}).forEach(it => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return;
    if (snsKstDate(it.scheduledAt) !== today) return;
    c.total++;
    const st = String(it.status || '');
    if (SNS_PRE_STATUS.includes(st)) c.wait++;
    else if (st === 'approved' || st === 'publishing') c.approved++;
    else if (st === 'published') c.published++;
    else if (st === 'failed') c.failed++;
  });
  return c;
}

function snsCardAction(it){
  const st = String((it && it.status) || '');
  if (st === 'published' && snsHttpsUrl(it.publishedUrl)) return { kind:'open', label:'URL 열기' };
  if (st === 'failed') return { kind:'review', label:'실패 확인' };
  if (st === 'reviewed') return { kind:'approve', label:'1탭 승인' };
  return { kind:'review', label:'검토' };
}

function snsFilteredItems(){
  const list = Object.entries(snsItems || {})
    .filter(([id, it]) => it && typeof it === 'object' && !Array.isArray(it))
    .filter(([, it]) => snsBrandFilter === 'all' || String(it.brand || '') === snsBrandFilter);
  const tOf = (it) => { const t = Date.parse(String(it.scheduledAt || '')); return isFinite(t) ? t : Number.MAX_SAFE_INTEGER; };
  list.sort((a, b) => (tOf(a[1]) - tOf(b[1])) || String(a[0]).localeCompare(String(b[0])));
  return list;
}

function snsCardHTML(id, it){
  const gate = snsGate(it);
  const act = snsCardAction(it);
  const brandKey = String(it.brand || '');
  const brand = SNS_BRAND_LABEL[brandKey] || brandKey || '브랜드?';
  const brandCls = brandKey === 'planluck' ? 'planluck' : brandKey === 'coax' ? 'coax' : 'etc';
  const chKey = String(it.channel || '');
  const ch = SNS_CHANNEL_LABEL[chKey] || chKey || '채널?';
  const st = String(it.status || 'draft');
  const stLabel = SNS_STATUS_LABEL[st] || st;
  const pillCls = SNS_STATUS_PILL[st] || 'sh-pill-gray';
  const bodyStr = String(it.body || '');
  const firstLine = bodyStr.split(/\r?\n/)[0].trim() || '(본문 없음)';
  const pre = (it.preflight && typeof it.preflight === 'object') ? it.preflight : {};
  const chars = Number.isFinite(Number(pre.chars)) ? Number(pre.chars) : bodyStr.length;
  const preOk = pre.passed === true;
  const badgeTxt = preOk ? `${chars}자 OK` : '검사 필요';
  const rb = String(it.reviewedBy || '').trim();
  const cb = String(it.createdBy || '').trim();
  let revTxt = '검수 대기', revCls = 'is-wait';
  if (rb && cb && rb === cb){ revTxt = `${snsHandleLabel(rb)} = 제작자 · 검수 무효`; revCls = 'is-warn'; }
  else if (rb){ revTxt = `${snsHandleLabel(rb)} 통과`; revCls = 'is-ok'; }
  const busy = snsBusyId === id;
  const disabled = busy || (act.kind === 'approve' && !gate.ok);
  const btnTitle = busy ? '처리 중…'
    : act.kind === 'approve' ? (gate.ok ? '승인(approved) 처리 — 예약 시각에 발행 워커가 자동 발행합니다' : '승인 불가: ' + gate.reasons.join(' · '))
    : act.label;
  const btnCls = act.kind === 'approve' ? 'sh-btn-approve' : act.kind === 'open' ? 'sh-btn-open' : act.kind === 'fail' ? 'sh-btn-fail' : 'sh-btn-review';
  return `<article class="sh-card${st === 'failed' ? ' is-failed' : ''}" data-sns-id="${esc(id)}" tabindex="0" role="button" aria-label="${esc(`${brand} ${ch} ${stLabel}`)} — 눌러서 상세 보기">
    <div class="sh-left">
      <span class="sh-time">${esc(snsTimeLabel(it))}</span>
      <span class="sh-brand-tag sh-b-${esc(brandCls)}">${esc(brand)}</span>
      <span class="sh-ch">${esc(ch)}</span>
    </div>
    <div class="sh-mid">
      <p class="sh-body1" title="${esc(firstLine)}">${esc(firstLine)}</p>
      <div class="sh-tags">
        <span class="sh-pill ${pillCls}"><i></i>${esc(stLabel)}</span>
        <span class="sh-badge ${preOk ? 'is-ok' : 'is-warn'}" title="${preOk ? '사전검수 통과' : '사전검수 미통과 또는 미실시'}">${esc(badgeTxt)}</span>
        <span class="sh-rev ${revCls}">${esc(revTxt)}</span>
      </div>
      ${act.kind === 'approve' && !gate.ok ? `<p class="sh-reason" title="${esc(gate.reasons.join(' · '))}">⚠ ${esc(gate.reasons.join(' · '))}</p>` : ''}
    </div>
    <div class="sh-cta">
      <button type="button" class="sh-btn ${btnCls}" data-sns-act="${esc(act.kind)}" data-sns-id="${esc(id)}"${disabled ? ' disabled' : ''} title="${esc(btnTitle)}">${esc(busy ? '처리 중…' : act.label)}</button>
    </div>
  </article>`;
}

function renderSnsHub(){
  const list = $('#shList');
  if (!list) return;
  const c = snsTodayCounts();
  const sum = $('#shSummary');
  if (sum){
    sum.innerHTML = [
      ['전체', c.total, 'sh-sum-all'],
      ['승인 대기', c.wait, 'sh-sum-wait'],
      ['예약 완료', c.approved, 'sh-sum-approved'],
      ['발행 완료', c.published, 'sh-sum-published'],
      ['실패', c.failed, 'sh-sum-failed'],
    ].map(([label, n, cls]) => `<span class="sh-sum ${cls}"><b>${esc(label)}</b> <strong>${Number(n) || 0}</strong></span>`).join('');
  }
  const meta = $('#shMeta');
  if (meta) meta.textContent = `${snsKstToday()} (KST) 기준 · /sns_hub/items 실시간 동기화`;
  $$('#shBrandFilter .sh-brand').forEach(b => {
    const on = b.getAttribute('data-sh-brand') === snsBrandFilter;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const notice = $('#shNotice');
  let noticeTxt = '';
  if (snsHubError === 'forbidden') noticeTxt = '발행 허브 데이터에 접근할 권한이 없어요 — RTDB v5 규칙(/sns_hub) 배포 여부와 로그인 계정(office 허용 계정)을 확인해 주세요. 앱의 다른 화면은 그대로 쓸 수 있어요.';
  else if (snsHubError === 'network') noticeTxt = '발행 허브 데이터를 불러오지 못했어요 — 잠시 뒤 자동으로 다시 시도합니다.';
  if (notice){
    notice.hidden = !noticeTxt;
    notice.className = noticeTxt ? 'sh-notice is-warn' : 'sh-notice';
    notice.textContent = noticeTxt;
  }
  const rows = snsFilteredItems();
  if (!rows.length){
    if (snsHubError === 'forbidden'){
      list.innerHTML = '<div class="pt-empty">/sns_hub 접근 권한이 없어 발행 항목을 표시할 수 없어요. (RTDB v5 규칙 미배포 또는 권한 없는 계정)</div>';
    } else if (snsHubError === 'network'){
      list.innerHTML = '<div class="pt-empty">발행 항목을 불러오는 중 오류가 있었어요. 잠시 뒤 자동으로 다시 시도합니다.</div>';
    } else if (!snsHubLoaded){
      list.innerHTML = '<div class="pt-empty">발행 항목을 불러오는 중…</div>';
    } else if (snsBrandFilter !== 'all'){
      list.innerHTML = `<div class="pt-empty">${esc(snsBrandFilter === 'planluck' ? 'PlanLuck' : 'CO:AX LAB')} 발행 항목이 아직 없어요.</div>`;
    } else {
      list.innerHTML = '<div class="pt-empty">아직 /sns_hub/items 에 발행 항목이 없어요. 초안이 등록되면 여기에 1줄 카드로 표시됩니다.</div>';
    }
  } else {
    list.innerHTML = rows.map(([id, it]) => snsCardHTML(id, it)).join('');
  }
  const foot = $('#shFoot');
  if (foot){
    const total = Object.values(snsItems || {}).filter(it => it && typeof it === 'object').length;
    foot.innerHTML = `<span class="pt-foot-lead">발행 허브</span><span>오늘 <b>${c.total}</b>건</span><span>전체 항목 <b>${total}</b>건</span><span class="pt-foot-note">1탭 승인 = status·approvedBy·approvedAt 최소 기록 · 예약 시각이 되면 발행 워커가 자동 발행</span>`;
  }
  renderSnsDrawer();
}

function renderSnsDrawer(){
  const d = $('#snsDrawer');
  if (!d || d.hidden || !snsDrawerKey) return;
  const body = $('#snsDrawerBody');
  if (!body) return;
  const id = snsDrawerKey;
  const it = snsItems[id];
  if (!it || typeof it !== 'object'){
    if (snsDrawerSig === 'missing:' + id) return;
    snsDrawerSig = 'missing:' + id;
    body.innerHTML = '<div class="pt-empty">이 발행 항목을 찾을 수 없어요. (삭제되었거나 아직 동기화되지 않았어요)</div>';
    return;
  }
  const pre = (it.preflight && typeof it.preflight === 'object') ? it.preflight : null;
  const gate = snsGate(it);
  const busy = snsBusyId === id;
  const logged = !!firebaseUserEmail();
  const sig = JSON.stringify([id, it.status, it.body, it.preflight, it.reviewedBy, it.approvedBy, it.createdBy,
    it.error, it.errorMessage, it.publishedUrl, it.publishedId, it.updatedAt, it.utmUrl, it.approvedAt,
    Array.isArray(it.mediaUrls) ? it.mediaUrls : [], it.retryCount, it.idempotencyKey, it.slot, it.scheduledAt,
    busy, logged, snsDrawerMsg]);
  if (sig === snsDrawerSig) return;
  snsDrawerSig = sig;
  const brandKey = String(it.brand || '');
  const brand = SNS_BRAND_LABEL[brandKey] || brandKey || '브랜드?';
  const chKey = String(it.channel || '');
  const ch = SNS_CHANNEL_LABEL[chKey] || chKey || '채널?';
  const st = String(it.status || 'draft');
  const stLabel = SNS_STATUS_LABEL[st] || st;
  const pillCls = SNS_STATUS_PILL[st] || 'sh-pill-gray';
  const titleEl = $('#snsDrawerTitle');
  if (titleEl) titleEl.innerHTML = `${esc(brand)} ${esc(ch)} · ${esc(snsTimeLabel(it))} <span class="sh-pill ${pillCls}"><i></i>${esc(stLabel)}</span>`;

  const bodyStr = String(it.body || '');
  const chars = pre && Number.isFinite(Number(pre.chars)) ? Number(pre.chars) : bodyStr.length;
  const prePassed = !!(pre && pre.passed === true);
  const preReasons = [];
  if (pre){
    ['reasons', 'errors', 'failures'].forEach(k => {
      if (!Array.isArray(pre[k])) return;
      pre[k].forEach(x => {
        const s = typeof x === 'string' ? x : (x && typeof x === 'object' ? String(x.message || x.reason || x.code || '') : '');
        if (s) preReasons.push(s);
      });
    });
    ['reason', 'message', 'error'].forEach(k => { if (typeof pre[k] === 'string' && pre[k]) preReasons.push(pre[k]); });
  }
  const rawMedia = Array.isArray(it.mediaUrls) ? it.mediaUrls : [];
  const media = rawMedia.map(snsHttpsUrl).filter(Boolean);
  const mediaSkipped = rawMedia.length - media.length;
  const utmRaw = String(it.utmUrl || '');
  const utm = snsHttpsUrl(utmRaw);
  const pub = snsHttpsUrl(it.publishedUrl);
  const canApproveRow = ['draft', 'preflight_pass', 'reviewed'].includes(st);
  const canHold = ['preflight_pass', 'reviewed', 'approved'].includes(st);
  const rb = String(it.reviewedBy || '').trim();
  const cb = String(it.createdBy || '').trim();
  const ab = String(it.approvedBy || '').trim();
  const approveDisabled = busy || !gate.ok || !logged;
  const approveTitle = busy ? '처리 중…'
    : !logged ? '로그인 계정을 확인할 수 없어요'
    : gate.ok ? '승인(approved) 처리 — 예약 시각에 발행 워커가 자동 발행합니다'
    : '승인 불가: ' + gate.reasons.join(' · ');

  const actions = `
    <div class="sh-dw-actions">
      ${canApproveRow ? `<button type="button" class="btn btn-primary btn-tiny" data-sns-dw-act="approve"${approveDisabled ? ' disabled' : ''} title="${esc(approveTitle)}">${busy ? '처리 중…' : '1탭 승인'}</button>` : ''}
      ${canHold ? `<button type="button" class="btn btn-ghost btn-tiny" data-sns-dw-act="hold"${busy ? ' disabled' : ''} title="status 를 draft(초안)로 되돌립니다">보류 (draft 되돌리기)</button>` : ''}
      ${pub ? `<a class="btn btn-ghost btn-tiny" href="${esc(pub)}" target="_blank" rel="noopener noreferrer" title="발행된 게시물 열기">발행 URL 열기 ↗</a>` : ''}
    </div>`;
  const gateHTML = gate.ok
    ? '<div class="sh-dw-box sh-dw-gate is-ok"><p>✅ 승인 가능 — 사전검수 통과 · 검수자 ≠ 제작자 · status: reviewed</p></div>'
    : `<div class="sh-dw-box sh-dw-gate is-no"><p>⛔ 1탭 승인 불가</p><ul>${gate.reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul></div>`;

  const kv = [];
  kv.push(['항목 ID', `<span class="mono">${esc(id)}</span>`]);
  kv.push(['브랜드 · 채널', `${esc(brand)} · ${esc(ch)}`]);
  kv.push(['슬롯', esc(String(it.slot || '—'))]);
  kv.push(['예약 시각', esc(snsFmtIso(it.scheduledAt))]);
  kv.push(['작성자', cb ? esc(snsHandleLabel(cb)) : '—']);
  kv.push(['검수자', rb ? `${esc(snsHandleLabel(rb))}${rb === cb ? ' <span class="sh-dw-err">(제작자와 같음 · 검수 무효)</span>' : ''}` : '검수 대기']);
  kv.push(['승인자', ab ? esc(snsHandleLabel(ab)) : '—']);
  if (it.approvedAt) kv.push(['승인 시각', esc(snsFmtIso(it.approvedAt))]);
  if (it.idempotencyKey) kv.push(['중복 방지 키', `<span class="mono">${esc(String(it.idempotencyKey))}</span>`]);
  if (it.publishedId) kv.push(['게시물 ID', `<span class="mono">${esc(String(it.publishedId))}</span>`]);
  if (it.publishedAt) kv.push(['발행 시각', esc(snsFmtIso(it.publishedAt))]);
  if (it.retryCount != null && it.retryCount !== '') kv.push(['재시도 횟수', esc(String(it.retryCount))]);

  body.innerHTML = `
    ${snsDrawerMsg ? `<p class="sh-dw-msg">${esc(snsDrawerMsg)}</p>` : ''}
    ${actions}
    ${gateHTML}
    <div class="sh-dw-box">
      <h3>본문 <small>${esc(`${chars}자 · ${prePassed ? '사전검수 통과' : '사전검수 미통과'}`)}</small></h3>
      <p class="sh-dw-body">${esc(bodyStr || '(본문 없음)')}</p>
    </div>
    ${(media.length || mediaSkipped) ? `<div class="sh-dw-box">
      <h3>🖼️ 카드뉴스 미리보기 <small>${media.length}장${mediaSkipped ? ` · https 아님 ${mediaSkipped}건 숨김` : ''}</small></h3>
      ${media.length ? `<div class="sh-dw-media">${media.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer" title="원본 열기"><img class="sh-dw-thumb" src="${esc(u)}" alt="카드뉴스 ${i + 1}" loading="lazy" referrerpolicy="no-referrer" /></a>`).join('')}</div>` : '<p class="sh-dw-note">표시할 수 있는 https:// 이미지가 없어요.</p>'}
    </div>` : ''}
    <div class="sh-dw-box">
      <h3>🔗 링크</h3>
      ${utm ? `<div class="sh-dw-links"><a class="pdw-link" href="${esc(utm)}" target="_blank" rel="noopener noreferrer">UTM 링크 ↗</a></div><p class="sh-dw-url mono">${esc(utm)}</p>` : `<p class="sh-dw-note">${utmRaw ? 'utmUrl 이 https:// 스킴이 아니어서 링크로 열지 않았어요.' : '등록된 UTM 링크가 없어요.'}</p>`}
      ${pub ? `<div class="sh-dw-links"><a class="pdw-link" href="${esc(pub)}" target="_blank" rel="noopener noreferrer">발행 URL ↗</a></div><p class="sh-dw-url mono">${esc(pub)}</p>` : ''}
    </div>
    <div class="sh-dw-box">
      <h3>🔎 사전검수 (preflight)</h3>
      ${pre ? `<dl class="sh-dw-kv">
        <dt>통과</dt><dd>${prePassed ? '✅ passed: true' : '❌ passed: ' + esc(String(pre.passed))}</dd>
        <dt>글자 수</dt><dd>${esc(String(chars))}자</dd>
        <dt>검사 시각</dt><dd>${esc(pre.checkedAt ? snsFmtIso(pre.checkedAt) : '—')}</dd>
      </dl>${preReasons.length ? `<ul class="sh-dw-reasons">${preReasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : (!prePassed ? '<p class="sh-dw-note">사전검수 미통과 (상세 사유 미기록)</p>' : '')}` : '<p class="sh-dw-note">사전검수 결과(preflight)가 아직 없어요.</p>'}
    </div>
    ${(it.error || it.errorMessage) ? `<div class="sh-dw-box sh-dw-gate is-no">
      <h3>⚠ 오류</h3>
      <dl class="sh-dw-kv">
        ${it.error ? `<dt>error 코드</dt><dd><span class="sh-dw-err">${esc(String(it.error))}</span></dd>` : ''}
        ${it.errorMessage ? `<dt>메시지</dt><dd>${esc(String(it.errorMessage))}</dd>` : ''}
      </dl>
    </div>` : ''}
    <div class="sh-dw-box">
      <h3>ℹ️ 항목 정보</h3>
      <dl class="sh-dw-kv">${kv.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>
    </div>`;
}

function snsOpenDrawer(id){
  if (!snsItems[id]) return;
  snsDrawerKey = id;
  snsDrawerSig = '';
  snsDrawerMsg = '';
  const d = $('#snsDrawer');
  if (d){ d.hidden = false; d.setAttribute('aria-hidden', 'false'); }
  renderSnsDrawer();
  const btn = $('#snsDrawerClose');
  if (btn){ try{ btn.focus({ preventScroll: true }); }catch(e){} }
}
function closeSnsDrawer(){
  snsDrawerKey = '';
  snsDrawerSig = '';
  snsDrawerMsg = '';
  const d = $('#snsDrawer');
  if (d){ d.hidden = true; d.setAttribute('aria-hidden', 'true'); }
}
function snsAfterMutate(id, msg){
  if (snsDrawerKey === id){ snsDrawerMsg = msg; snsDrawerSig = ''; }
  renderSnsHub();
}

/* 1탭 승인 — status·approvedBy·approvedAt 만 최소 PATCH */
async function snsApprove(id){
  const it = snsItems[id];
  if (!it){ toast('항목을 찾을 수 없어요'); return; }
  const gate = snsGate(it);
  if (!gate.ok){ toast('승인 불가: ' + gate.reasons[0]); return; }
  const email = firebaseUserEmail();
  if (!email){ toast('먼저 허용된 Google 계정으로 로그인해 주세요'); return; }
  if (snsBusyId) return;
  snsBusyId = id;
  renderSnsHub();
  try{
    const patch = { status:'approved', approvedBy: email.slice(0, 64), approvedAt: new Date().toISOString() };
    await apiPatch(`${SNS_PATH}/${encodeURIComponent(id)}`, patch);
    snsItems[id] = { ...it, ...patch };
    snsAfterMutate(id, '✅ 승인 완료 — 예약 시각에 발행 워커가 자동 발행합니다.');
    toast('승인 완료 — 예약 시각에 자동 발행됩니다');
  }catch(e){
    console.warn('[sns approve]', e);
    const msg = (e && e.status === 401 || e && e.status === 403)
      ? '승인 권한이 없어요 (RTDB 규칙·로그인 계정 확인)'
      : ((e && e.message) || '승인에 실패했어요');
    snsAfterMutate(id, '승인 실패: ' + msg);
    toast(msg);
  }finally{
    snsBusyId = '';
    snsDrawerSig = '';
    loadSnsHub({ quiet:true });
  }
}

/* 보류 — status 를 draft 로 되돌리기 (승인 전·예약 상태에서만) */
async function snsHold(id){
  const it = snsItems[id];
  if (!it) return;
  const st = String(it.status || '');
  if (!['preflight_pass', 'reviewed', 'approved'].includes(st)){ toast('이 상태에서는 draft 로 되돌릴 수 없어요'); return; }
  if (snsBusyId) return;
  let ok = true;
  try{ ok = window.confirm(`이 항목을 draft(초안)로 되돌릴까요?\n현재 상태: ${SNS_STATUS_LABEL[st] || st}`); }catch(e){}
  if (!ok) return;
  if (!firebaseUserEmail()){ toast('먼저 허용된 Google 계정으로 로그인해 주세요'); return; }
  snsBusyId = id;
  renderSnsHub();
  try{
    const patch = { status:'draft', updatedAt: new Date().toISOString() };
    await apiPatch(`${SNS_PATH}/${encodeURIComponent(id)}`, patch);
    snsItems[id] = { ...it, ...patch };
    snsAfterMutate(id, '↩️ draft(초안)로 되돌렸어요.');
    toast('draft(초안)로 되돌렸어요');
  }catch(e){
    console.warn('[sns hold]', e);
    const msg = (e && e.status === 401 || e && e.status === 403)
      ? '권한이 없어요 (RTDB 규칙·로그인 계정 확인)'
      : ((e && e.message) || '보류 처리에 실패했어요');
    snsAfterMutate(id, '보류 실패: ' + msg);
    toast(msg);
  }finally{
    snsBusyId = '';
    snsDrawerSig = '';
    loadSnsHub({ quiet:true });
  }
}

async function loadSnsHub(opts = {}){
  if (snsHubState.loading) return;
  snsHubState.loading = true;
  snsHubState.lastLoadAt = Date.now();
  try{
    const data = await http('GET', SNS_PATH);
    const map = (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
    snsItems = map;
    snsHubLoaded = true;
    snsHubError = '';
  }catch(e){
    console.warn('[sns_hub]', e);
    snsHubError = (e && (e.status === 401 || e.status === 403)) ? 'forbidden' : 'network';
    if (!snsHubLoaded) snsItems = {};
  }finally{
    snsHubState.loading = false;
    renderSnsHub();
  }
}

function initSnsHub(){
  const bf = $('#shBrandFilter');
  if (bf) bf.addEventListener('click', (e) => {
    const b = e.target.closest('.sh-brand[data-sh-brand]');
    if (!b) return;
    const v = b.getAttribute('data-sh-brand') || 'all';
    snsBrandFilter = ['all', 'planluck', 'coax'].includes(v) ? v : 'all';
    renderSnsHub();
  });
  const list = $('#shList');
  if (list){
    list.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-sns-act][data-sns-id]');
      if (btn){
        e.stopPropagation();
        const id = btn.getAttribute('data-sns-id') || '';
        const act = btn.getAttribute('data-sns-act') || '';
        if (act === 'approve') snsApprove(id);
        else if (act === 'open'){
          const it = snsItems[id];
          const u = it && snsHttpsUrl(it.publishedUrl);
          if (u) window.open(u, '_blank', 'noopener,noreferrer');
        } else snsOpenDrawer(id);
        return;
      }
      const card = e.target.closest('.sh-card[data-sns-id]');
      if (card) snsOpenDrawer(card.getAttribute('data-sns-id') || '');
    });
    list.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button')) return;
      const card = e.target.closest('.sh-card[data-sns-id]');
      if (!card) return;
      e.preventDefault();
      snsOpenDrawer(card.getAttribute('data-sns-id') || '');
    });
  }
  const d = $('#snsDrawer');
  if (d) d.addEventListener('click', (e) => {
    if (e.target.closest('[data-sns-close]') || e.target.closest('#snsDrawerClose')){ closeSnsDrawer(); return; }
    const btn = e.target.closest('button[data-sns-dw-act]');
    if (!btn || btn.disabled || !snsDrawerKey) return;
    const act = btn.getAttribute('data-sns-dw-act');
    if (act === 'approve') snsApprove(snsDrawerKey);
    else if (act === 'hold') snsHold(snsDrawerKey);
  });
}

/* ---------- 시작 ---------- */
const ALLOWED_EMAILS = ['infoattack52@gmail.com'];
const OWNER_EMAIL = 'infoattack52@gmail.com';
/* 비서·에이전트 계정(@pickle-office.local) — Firebase Auth 이메일·비밀번호 로그인 전용.
   실제 데이터 접근 경계는 RTDB v5 규칙(사장님 Google 계정 또는 @pickle-office.local)이 지킨다. */
const AGENT_EMAIL_DOMAIN = '@pickle-office.local';
function isAgentAccount(email){
  const e = String(email == null ? firebaseUserEmail() : email).trim().toLowerCase();
  return !!e && e.slice(-AGENT_EMAIL_DOMAIN.length) === AGENT_EMAIL_DOMAIN;
}
function isAllowedOfficeEmail(email){
  const e = String(email || '').trim().toLowerCase();
  return ALLOWED_EMAILS.includes(e) || isAgentAccount(e);
}
const firebaseConfig = {
  apiKey: "AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0",
  authDomain: "pickle-office-hub.firebaseapp.com",
  databaseURL: "https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "pickle-office-hub",
  storageBucket: "pickle-office-hub.firebasestorage.app",
  messagingSenderId: "89427068480",
  appId: "1:89427068480:web:025f4a6a2a04ca893801a5"
};

let appInitialized = false;

function init(){
  if (appInitialized) return;
  appInitialized = true;

  /* 가이드 안의 DB URL 자리 채우기 */
  $$('.db-var').forEach(el => { el.textContent = DB; });
  const site = $('#codeSite'); if (site) site.textContent = SITE;
  const db = $('#codeDb'); if (db) db.textContent = DB;
  const foot = $('#dbUrlFoot'); if (foot) foot.textContent = DB;

  loadSettings();
  loadDriveAuth();
  initRoomTabs();
  initMap();
  initTaskDash();
  initTimeline();
  initSnsHub();
  initMap3D();
  wireEvents();
  applySettings();
  syncDriveStatusUI();
  renderUploadTargets();
  /* 중계가 살아 있는지 조용히 한 번 확인 (실패해도 업로드 때 다시 시도) */
  if (proxyMode()) setTimeout(() => { proxyPing(); }, 1200);

  let saved = null;
  try{ saved = JSON.parse(localStorage.getItem('pickle.office.me') || 'null'); }catch(e){}
  me = saved && saved.handle ? { ...IDENTITIES.owner, ...saved } : { ...IDENTITIES.owner };
  $('#whoSelect').value = Object.keys(IDENTITIES).find(k => IDENTITIES[k].id === me.id) || 'custom';
  if ($('#whoSelect').value === 'custom'){ $('#customName').hidden = false; $('#customName').value = me.name; }

  loadAll().then(() => { touchPresence(); });
  openStream();
  loadSnsHub({ quiet:true });
  setInterval(touchPresence, 120000);
  setInterval(wanderStep, 1500);

  /* ☁️ 드라이브 상태 배지 — 만료가 오래 남지 않게 30초마다 + 탭에 돌아올 때마다 다시 계산 */
  setInterval(syncDriveStatusUI, 30000);
  window.addEventListener('focus', syncDriveStatusUI);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncDriveStatusUI();
  });
  /* 다른 탭에서 연결·해제하면 이 탭도 따라간다 (localStorage 공유) */
  window.addEventListener('storage', (e) => {
    if (!e || e.key !== DRIVE_TOKEN_KEY) return;
    if (!e.newValue) clearDriveAuth({ keepEmail: true });
    else { loadDriveAuth(); syncDriveStatusUI(); }
  });

  /* 화면으로 돌아오면 한 번 맞춰 보기 */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !streaming) loadAll({ quiet:true });
  });
}

/* 로그인 확인이 안 될 때는 앱을 열지 않는다 (H-1 fail-closed)
   스크립트 차단·오프라인·SDK 오류 시 예전에는 게이트를 숨기고 그대로 열렸다. */
function bootAuthFail(message){
  const gate = $('#authGate');
  const desc = $('#authDesc');
  const btn = $('#googleLoginBtn');
  const err = $('#authError');
  const logoutBtn = $('#logoutBtn');
  const emailBox = $('#emailLoginBox');
  if (gate) gate.hidden = false;
  if (desc) desc.textContent = '보안 연결을 확인하지 못해 비서실을 열지 않았어요.';
  if (logoutBtn) logoutBtn.hidden = true;
  if (emailBox) emailBox.hidden = true;   /* 로그인 모듈을 못 불러오면 이메일 폼도 숨긴다 */
  if (btn){
    btn.hidden = false;
    btn.textContent = '다시 시도';
    btn.onclick = () => location.reload();
  }
  if (err){
    err.textContent = message || '로그인 모듈을 불러오지 못했어요. 네트워크·광고 차단 설정을 확인한 뒤 다시 시도해 주세요.';
    err.hidden = false;
  }
}

function bootAuth(){
  const gate = $('#authGate');
  const desc = $('#authDesc');
  const btn = $('#googleLoginBtn');
  const err = $('#authError');
  const logoutBtn = $('#logoutBtn');
  const emailBox = $('#emailLoginBox');

  if (typeof firebase === 'undefined' || !firebase.auth){
    bootAuthFail('');   // fail-closed — 로그인 확인 없이 init() 으로 넘기지 않는다
    return;
  }

  try{
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
  }catch(e){
    console.error('[auth] initializeApp', e);
    bootAuthFail('');
    return;
  }
  const auth = firebase.auth();
  /* 새로고침·재방문에도 구글 로그인이 유지되도록 명시 (기본값) */
  if (auth.setPersistence) auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});

  /* 로그인 단계에서부터 드라이브 스코프를 함께 요청한다 — 로그인 직후 바로 드라이브 업로드 가능 */
  const loginProvider = () => {
    const p = new firebase.auth.GoogleAuthProvider();
    /* 중계 모드(DRIVE_PROXY_URL 설정됨)에서는 기본 로그인에 드라이브 스코프를 넣지 않는다.
       드라이브는 Apps Script 중계가 내 구글 계정 권한으로 처리하므로 OAuth 토큰이 필요 없고,
       스코프를 요청하면 "Google에서 확인하지 않은 앱" 경고창이 다시 뜬다.
       (25MB 초과 대용량 직행 업로드 등 꼭 필요할 때만 connectDrive() 쪽에서 따로 요청) */
    if (!proxyMode()) p.addScope(DRIVE_SCOPE);
    p.setCustomParameters({ prompt: 'select_account' });
    return p;
  };

  /* 리디렉션 로그인으로 돌아온 경우에도 드라이브 토큰을 바로 채택 */
  auth.getRedirectResult().then(r => { if (r && r.user) useDriveCredential(r); }).catch(() => {});

  const showLogin = (message) => {
    if (gate) gate.hidden = false;
    if (desc) desc.textContent = '허용된 Google 계정 또는 비서·에이전트 계정으로 로그인해 주세요.';
    if (btn) btn.hidden = false;
    if (emailBox) emailBox.hidden = false;
    if (logoutBtn) logoutBtn.hidden = true;
    if (err){
      err.textContent = message || '';
      err.hidden = !message;
    }
  };

  auth.onAuthStateChanged(async (user) => {
    if (user){
      const email = (user.email || '').toLowerCase();
      if (!isAllowedOfficeEmail(email)){
        await auth.signOut();
        clearDriveAuthAll();
        showLogin(`허용되지 않은 계정입니다 (${user.email || '알 수 없음'}). 사장님 Google 계정 또는 비서·에이전트 계정으로 로그인해 주세요.`);
        return;
      }
      if (gate) gate.hidden = true;
      if (err) err.hidden = true;
      if (logoutBtn) logoutBtn.hidden = false;
      init();
      /* 저장된 드라이브 토큰이 다른 구글 계정 것이면 남기지 않는다 */
      if (driveAuth.email && driveAuth.email.toLowerCase() !== email) clearDriveAuthAll();
    } else {
      /* 로그아웃 — 저장된 드라이브 토큰·기억도 함께 삭제 */
      clearDriveAuthAll();
      showLogin('');
    }
  });

  auth.getRedirectResult().then((res) => {
    try{ sessionStorage.removeItem('pickle_auth_redirect_tried'); }catch(_){}
    if (res && res.user) useDriveCredential(res);
  }).catch((e) => {
    try{ sessionStorage.removeItem('pickle_auth_redirect_tried'); }catch(_){}
    if (e && e.code !== 'auth/popup-closed-by-user'){
      showLogin('로그인 중 오류가 발생했어요: ' + (e.message || e.code || '다시 시도해 주세요'));
    }
  });

  if (btn){
    btn.addEventListener('click', async () => {
      if (err) err.hidden = true;
      try{
        const res = await auth.signInWithPopup(loginProvider());
        /* 로그인과 동시에 받은 액세스 토큰을 그대로 드라이브에 쓴다 */
        useDriveCredential(res);
      }catch(e){
        const code = e && e.code;
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment'){
          auth.signInWithRedirect(loginProvider());
        }else if (code === 'auth/internal-error'){
          let tried = false;
          try{ tried = sessionStorage.getItem('pickle_auth_redirect_tried') === '1'; }catch(_){}
          if (!tried){
            try{ sessionStorage.setItem('pickle_auth_redirect_tried', '1'); }catch(_){}
            auth.signInWithRedirect(loginProvider());
            return;
          }
          showLogin('로그인 중 오류가 발생했어요: ' + (e.message || code || '다시 시도해 주세요'));
        }else if (code !== 'auth/popup-closed-by-user'){
          showLogin('로그인 중 오류가 발생했어요: ' + (e.message || code || '다시 시도해 주세요'));
        }
      }
    });
  }

  /* 비서·에이전트 계정 — Firebase Auth 이메일·비밀번호 로그인 (로그인 전용 · 회원가입 UI 없음) */
  const emailForm = $('#emailLoginForm');
  const emailId = $('#emailLoginId');
  const emailPw = $('#emailLoginPw');
  const emailBtn = $('#emailLoginBtn');
  const emailErrText = (code) => {
    switch (String(code || '')){
      case 'auth/invalid-credential':
      case 'auth/invalid-login-credentials':
      case 'auth/wrong-password':
      case 'auth/user-not-found':
      case 'auth/invalid-email':
        return '이메일 또는 비밀번호가 올바르지 않아요. 다시 확인해 주세요.';
      case 'auth/user-disabled':
        return '이 계정은 사용 중지됐어요. 관리자에게 문의해 주세요.';
      case 'auth/too-many-requests':
        return '로그인 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.';
      case 'auth/network-request-failed':
        return '네트워크 연결을 확인한 뒤 다시 시도해 주세요.';
      case 'auth/operation-not-allowed':
        return '이메일 로그인이 꺼져 있어요. 관리자에게 문의해 주세요.';
      default:
        return '로그인하지 못했어요. 이메일·비밀번호를 확인하고 다시 시도해 주세요.';
    }
  };
  if (emailForm){
    emailForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (err) err.hidden = true;
      const mail = String((emailId && emailId.value) || '').trim().toLowerCase();
      const pw = String((emailPw && emailPw.value) || '');
      if (!mail || !pw){
        if (err){ err.textContent = '이메일과 비밀번호를 모두 입력해 주세요.'; err.hidden = false; }
        return;
      }
      if (emailBtn){ emailBtn.disabled = true; emailBtn.textContent = '로그인 중…'; }
      try{
        await auth.signInWithEmailAndPassword(mail, pw);
        /* 성공하면 onAuthStateChanged 가 게이트를 닫고 앱을 연다 — 비밀번호 입력칸은 비운다 */
        if (emailPw) emailPw.value = '';
      }catch(e){
        console.warn('[auth email]', e && e.code);
        showLogin(emailErrText(e && e.code));
      }finally{
        if (emailBtn){ emailBtn.disabled = false; emailBtn.textContent = '이메일로 로그인'; }
      }
    });
  }

  if (logoutBtn){
    logoutBtn.addEventListener('click', async () => {
      clearDriveAuthAll();   // 드라이브 토큰·계정 기억도 깔끔히 삭제
      await auth.signOut();
      location.reload();
    });
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootAuth);
else bootAuth();
