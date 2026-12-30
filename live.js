/* =========================================================
   실시간 구독 (Firebase SDK · 2026-12-30) — app.js 보다 먼저 불러온다
   예전에는 DB 최상위(/.json)를 통째로 구독해 접속·재연결 때마다 첨부 원본까지 전부 내려받았다.
   이제는 화면에 필요한 경로만 구독한다 — 처음 한 번만 받고, 그 뒤로는 바뀐 부분만 온다.
   토큰 갱신·재연결은 SDK 가 처리하고, 연결이 안 되면 app.js 의 REST 폴링으로 내려간다.
   ========================================================= */
'use strict';

let liveStarted = false;
let liveDownTimer = null;

function liveDown(){
  streaming = false;
  if (liveDownTimer || pollTimer) return;
  liveDownTimer = setTimeout(() => {
    liveDownTimer = null;
    if (streaming) return;
    setConn('poll');
    startPolling();
    pollTick();
  }, 5000);
}
function liveUp(){
  streaming = true;
  clearTimeout(liveDownTimer); liveDownTimer = null;
  stopPolling();
  setConn('live');
}

const liveRoomReady = {};
function onLiveMessages(room, val){
  const store = ROOM_DEFS[room].store;
  const prev = state[store] || {};
  const next = normalizeMap(val);
  const first = !liveRoomReady[room];
  liveRoomReady[room] = true;
  if (first){
    /* 방마다 첫 묶음은 '새 글'이 아니다 — 알림음·뱃지 없이 기준선으로만 삼는다 */
    Object.keys(next).forEach(id => knownMsgIds.add(id));
  } else if (room !== activeRoom){
    const fresh = Object.keys(next).filter(id => !prev[id] && !knownMsgIds.has(id) && (next[id] || {}).from !== me.handle).length;
    if (fresh) bumpRoomUnread(room, fresh);
  }
  state[store] = next;
  loadedOnce = true;
  indexMessages();
  renderChat(); renderPeople(); renderStrip(); renderPersonDetail(); renderFileBox();
  if (!first) maybeNotify();
  cmdOnData();
}

function openStream(){
  if (liveStarted) return;
  if (typeof firebase === 'undefined' || typeof firebase.database !== 'function'){ liveDown(); return; }
  let db;
  try{
    /* 롱폴링은 script 태그를 끼워 넣는 방식이라 CSP 에 막힌다. 고정하지 않으면 한 번 끊긴 뒤
       SDK 가 롱폴링으로 갈아타 실시간으로 돌아오지 못한다 → 웹소켓만 쓰고, 그동안은 REST 폴링 */
    db = firebase.database();
    db.INTERNAL.forceWebSockets();   // 첫 ref() 전에 불러야 한다
  }catch(e){ console.warn('[live]', e); liveDown(); return; }
  liveStarted = true;

  const on = (ref, name, fn, denied) => ref.on('value',
    snap => { try{ fn(snap.val()); }catch(e){ console.warn('[live]', name, e); } },
    err => { console.warn('[live denied]', name, err && err.code); if (denied) denied(err); });

  db.ref('.info/connected').on('value', snap => { if (snap.val() === true) liveUp(); else liveDown(); });

  let seenMembers = false;
  on(db.ref('members'), 'members', v => {
    state.members = normalizeMap(v);
    loadedOnce = true;
    renderPeople(); renderStrip(); renderMentionBar(); renderPersonDetail(); renderOwnerSelects();
    if (!seenMembers){ seenMembers = true; touchPresence(); renderChat(); }
    cmdOnData();
  });
  Object.keys(ROOM_DEFS).forEach(room => {
    on(db.ref(`${roomPath(room)}/messages`).orderByChild('ts').limitToLast(MAX_CHAT_MESSAGES), room, v => onLiveMessages(room, v));
  });
  on(db.ref(`${ROOM}/tasks`), 'tasks', v => { state.tasks = normalizeMap(v); renderBoard(); });
  on(db.ref(`${ROOM}/drive`), 'drive', v => { state.drive = normalizeMap(v); renderDriveBox(); renderUploadTargets(); });
  on(db.ref('agents'), 'agents', v => { state.runtime = normalizeMap(v); renderBoard(); renderPersonDetail(); });
  on(db.ref('handoffs'), 'handoffs', v => { state.handoffs = normalizeMap(v); renderBoard(); });
  on(db.ref(SNS_PATH), 'sns', v => {
    snsItems = normalizeMap(v);
    snsHubLoaded = true; snsHubError = '';
    snsHubState.lastLoadAt = Date.now();
    renderSnsHub();
  }, () => { snsHubError = 'forbidden'; renderSnsHub(); });
}
