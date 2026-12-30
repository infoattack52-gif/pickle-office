/* =========================================================
   🎯 지시 본부 (2026-12-30) — app.js 보다 먼저 불러온다
   한 번 지시 → 비서별 자동 배분 → 답장 자동 수거 → 한곳에서 승인·재요청·종합

   · 업무 하나 = rooms/main/tasks/{id} 1건 + 담당 방의 지시 메시지 1건. 둘을 태그([#W…-1])로 잇는다.
   · 결과 수거 기준: ① 답장 키가 r_<지시 메시지 ID>_… 이거나 ② 담당 비서 글에 태그가 있을 때만 자동.
     태그 없는 글은 '이 글이 결과인가요?'로 사람에게 묻는다(엉뚱한 글을 결과로 확정하지 않는다).
   · 순서대로 진행: 앞 단계 결과가 오면(또는 승인하면) 다음 담당에게 결과를 붙여 자동 전달한다.
   · 자동 처리는 지시한 사람의 화면이 열려 있을 때 돈다(서버 없음). 닫혀 있던 동안의 답장은 다음에 열 때 처리된다.
     지시 메시지 ID 를 업무 ID 에서 정해 두어, 탭이 여러 개여도 같은 지시가 두 번 나가지 않는다.
   ========================================================= */
'use strict';

const CMD_NOREPLY_MS = 30 * 60 * 1000;        // 지시 후 첫 반응이 없으면 '무응답'
const CMD_STALL_MS   = 3 * 60 * 60 * 1000;    // 접수 뒤 소식이 없으면 '지연'
const CMD_MAX_BRIEF  = 700;
const CMD_MAX_ITEMS  = 12;
const CMD_MAX_RESULT = 4000;

/* 역할 문구에 없는 특기를 보완하는 낱말 묶음 — 업무 문장과 비서 소개가 같은 묶음에 걸리면 어울린다고 본다 */
const CMD_SKILLS = [
  { label:'조사·분석', rx:/조사|리서치|분석|경쟁사|시장|자료|수집|통계|트렌드|비교|검색|research/i },
  { label:'글쓰기',    rx:/글|초안|블로그|원고|카피|문구|작성|콘텐츠|전자책|기획안|번역|네이버/i },
  { label:'디자인',    rx:/디자인|이미지|썸네일|그림|로고|배너|시안|포스터|일러스트/i },
  { label:'개발',      rx:/개발|코드|코딩|버그|배포|웹|앱|사이트|자동화|스크립트|에이전트온|lovable|러버블/i },
  { label:'문서·보고', rx:/엑셀|보고서|위클리|ppt|문서|정리|취합|집계|회의록|표로/i },
  { label:'일정·조율', rx:/일정|예약|스케줄|마감|조율|관리|배정|총괄|대표\s*비서|비서실장/i },
  { label:'SNS·발행',  rx:/sns|인스타|threads|스레드|발행|게시|업로드|마케팅|홍보|광고/i },
  { label:'검수',      rx:/검수|검토|교정|확인|리뷰|팩트|점검/i },
];
const CMD_DOMAINS = [
  { room:'gimun',    rx:/기문|둔갑|홍국/ },
  { room:'myeongri', rx:/명리|사주|대운|십성|용신|격국/ },
  { room:'ax',       rx:/\bax\b|ax\s*전환|ai\s*전환/i },
];

let cmdMode = 'parallel';
let cmdFilter = 'open';
let cmdDraft = [];                    // 보내기 전 미리보기 [{text, owner, why, picked}]
const cmdOwnerPick = new Map();       // 업무 문장 → 직접 고른 담당(다시 입력해도 유지)
const cmdBusy = new Set();            // 처리 중인 업무 ID
const cmdFailedAt = new Map();        // 자동 전달 실패 시각(1분 쉬고 재시도)
const cmdOpen = new Set();            // 펼친 결과
const cmdAsk = new Map();             // 열어 둔 입력 칸: 업무 ID → 'revise' | 'move'
let cmdTimer = null;
let cmdSig = '';
let cmdSending = false;

/* ---------- 문장 나누기 ---------- */
function cmdSplit(raw){
  const text = String(raw || '').replace(/\r/g, '').trim();
  if (!text) return [];
  let lines = text.split('\n');
  if (lines.length === 1){
    lines = text
      .replace(/\s+(?=\d{1,2}[.)]\s)/g, '\n')         // "1. A 2. B"
      .replace(/([^\d\s][.!?;])\s+/g, '$1\n')          // 문장 끝
      .split('\n');
  }
  const out = [];
  lines.forEach(line => {
    let s = line.replace(/^\s*(?:[-*•·▪]|\d{1,2}[.)]|[①-⑳])\s*/, '').replace(/[;]\s*$/, '').trim();
    if (!s) return;
    const owners = [];
    let m;
    while ((m = /^@([가-힣A-Za-z0-9_]{1,20})[\s,:]*/.exec(s))){ owners.push('@' + m[1]); s = s.slice(m[0].length); }
    s = s.trim();
    if (!s) return;
    if (owners.length) owners.forEach(o => out.push({ text: s, owner: o }));   // 여러 명을 부르면 각자에게
    else out.push({ text: s, owner: '' });
  });
  return out;
}

/* ---------- 담당 추천 ---------- */
function cmdIsHuman(m){
  const rt = (state.runtime[m.id] || {}).runtime || {};
  return m.id === 'owner' || /^guest-/.test(m.id) || rt.kind === 'non_agent'
    || ['@이광호', '@대장님'].includes(m.handle) || /사장|게스트/.test(m.role || '');
}
function cmdAgents(){ return memberList().filter(m => m.handle && m.handle !== '@전체' && !cmdIsHuman(m)); }
function cmdOwnerOf(t){ return String((t && (t.assignee || t.owner)) || '').trim(); }
function cmdOpenCount(handle){
  return Object.values(state.tasks).filter(t => t && t.title && cmdOwnerOf(t) === handle && ['doing', 'blocked', 'rejected'].includes(t.status)).length;
}
function cmdRank(text, extraLoad){
  const domain = CMD_DOMAINS.find(d => d.rx.test(text));
  const expert = domain && ROOM_DEFS[domain.room].expert;
  const skills = CMD_SKILLS.filter(s => s.rx.test(text));
  return cmdAgents().map(m => {
    const about = `${m.name || ''} ${m.role || ''} ${((state.runtime[m.id] || {}).runtime || {}).role || ''}`;
    const rt = (state.runtime[m.id] || {}).runtime || {};
    const load = cmdOpenCount(m.handle) + ((extraLoad && extraLoad[m.handle]) || 0);
    let score = 0;
    const why = [];
    if (expert && m.handle === expert){ score += 100; why.push('전문 분야'); }
    else if (Object.values(ROOM_DEFS).some(r => r.expert === m.handle)) score -= 40;   // 전용 방 전문가는 자기 분야만
    const hit = skills.filter(s => s.rx.test(about));
    if (hit.length){ score += 20 * hit.length; why.push(hit.map(s => s.label).join('·')); }
    score -= load * 8;
    why.push(load ? `맡은 일 ${load}건` : '맡은 일 없음');
    if (rt.verdict === 'DELEGATE_REQUIRED'){ score -= 60; why.push('사용량 부족'); }
    else if (rt.verdict === 'CAUTION') score -= 10;
    if (m.lastSeen && Date.now() - Number(m.lastSeen) > 3 * 24 * 60 * 60 * 1000){ score -= 25; why.push('3일 넘게 접속 없음'); }
    if (m.id === 'evve') score += 1;                                                    // 비슷하면 대표 비서
    return { handle: m.handle, score, why: why.join(' · ') };
  }).sort((a, b) => b.score - a.score);
}
function cmdRoomFor(handle){
  return Object.keys(ROOM_DEFS).find(r => ROOM_DEFS[r].expert === handle) || 'main';
}

/* ---------- 업무 상태 ---------- */
function cmdIsMine(t){ return !!(t && t.tag && t.cmdBy === me.handle); }
function cmdDeps(t){ return Array.isArray(t.blockedBy) ? t.blockedBy : (t.blockedBy ? Object.values([].concat(t.blockedBy)) : []); }
function cmdDepReady(t, id){
  const d = state.tasks[id];
  if (!d) return false;                       // 사라진 선행 업무는 사람이 판단한다
  return (t.gate === 'approve' ? ['verified', 'done'] : ['submitted', 'verified', 'done']).includes(d.status);
}
/* 지시했는데 반응이 없거나 접수 뒤 멈춘 업무 */
function cmdIsStalled(t){
  if (!t || !t.tag || t.status !== 'doing' || !t.sentAt) return false;
  const last = Number(t.heardAt) || 0;
  return last ? Date.now() - last > CMD_STALL_MS : Date.now() - Number(t.sentAt) > CMD_NOREPLY_MS;
}
function cmdView(t){
  if (['verified', 'done'].includes(t.status)) return { key:'done', label:'완료' };
  if (t.status === 'submitted') return { key:'review', label:'확인 필요' };
  if (t.status === 'blocked' || t.blockedReason) return { key:'stuck', label:'막힘' };
  if (!t.msgId){
    const deps = cmdDeps(t);
    if (deps.some(id => !state.tasks[id])) return { key:'stuck', label:'앞 단계 없음' };
    return deps.length ? { key:'wait', label:'앞 단계 대기' } : { key:'stuck', label:'전송 안 됨' };
  }
  if (cmdIsStalled(t)) return { key:'stuck', label: t.heardAt ? '소식 없음' : '무응답' };
  if (t.status === 'rejected') return { key:'run', label:'다시 하는 중' };
  return { key:'run', label: t.heardAt ? '진행 중' : '전달됨' };
}

/* ---------- 지시 보내기 ---------- */
function cmdClip(s, n){ const v = String(s || '').trim(); return v.length > n ? v.slice(0, n - 1) + '…' : v; }
/* 앞 단계 결과 안의 @이름 이 다른 비서를 또 부르지 않게 한다 */
function cmdMute(s){ return String(s || '').replace(/@/g, '＠'); }

function cmdMessage(t, note){
  const parts = [`${cmdOwnerOf(t)} [#${t.tag}] ${t.brief || t.title}`];
  if (note) parts.push(`↳ 다시 요청: ${note}`);
  const ready = cmdDeps(t).map(id => state.tasks[id]).filter(d => d && d.result);
  const room = Math.floor(600 / Math.max(1, ready.length));
  ready.forEach(d => parts.push(`↳ 앞 단계 결과 [#${d.tag}] ${cmdMute(cmdOwnerOf(d))}: ${cmdMute(cmdClip(d.result.replace(/\s+/g, ' '), room))}`));
  parts.push(`— 답장에 [#${t.tag}]를 꼭 붙여 주세요. 막히면 "막힘: 이유"로 알려 주세요.`);
  return parts.join('\n');
}
function cmdMsgId(taskId, rev){ return `m${String(taskId).replace(/^t/, '')}-r${rev}`; }

async function cmdPatch(id, patch){
  const p = { ...patch, updatedAt: Date.now() };
  await apiPatch(`${ROOM}/tasks/${id}`, p);
  state.tasks[id] = { ...(state.tasks[id] || {}), ...p };
}

/* 지시 메시지 저장 + 담당 호출. 추가 전용 규칙이라 같은 ID 가 이미 있으면 거절된다 → 이미 나간 지시로 본다 */
async function cmdPost(t, msgId, text){
  const room = t.room || 'main';
  const path = `${roomPath(room)}/messages/${msgId}`;
  const message = { from: me.handle, name: me.name, text, ts: Date.now() };
  try{ await apiPut(path, message); }
  catch(err){
    if (err.status !== 401 && err.status !== 403) throw err;
    if (!(await http('GET', path).catch(() => null))) throw err;
    return;
  }
  messagesOf(room)[msgId] = message;
  if (room === 'main'){
    HOOKS.forEach(url => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: msgId, hasAttachments: false, attachmentCount: 0 }),
    }).catch(() => {}));
  } else if (room === 'ax'){
    driveIdToken(false).then(token => token && fetch(AX_HOOK, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token },
      body: JSON.stringify({ id: msgId, room: 'ax', text, from: me.handle, name: me.name }),
    })).catch(() => {});
  }
}

/* 업무를 담당에게 (다시) 보낸다 — note: 재요청 내용, owner: 담당 변경 */
async function cmdDispatch(id, opts = {}){
  const t = state.tasks[id];
  if (!t || cmdBusy.has(id)) return false;
  cmdBusy.add(id);
  try{
    const owner = opts.owner || cmdOwnerOf(t);
    const rev = t.msgId ? (Number(t.rev) || 0) + 1 : (Number(t.rev) || 0);
    const next = { ...t, owner, assignee: owner, room: cmdRoomFor(owner) };
    const msgId = cmdMsgId(id, rev);
    await cmdPost(next, msgId, cmdMessage(next, opts.note));
    await cmdPatch(id, {
      owner, assignee: owner, room: next.room, rev, msgId, sentAt: Date.now(),
      status: 'doing', heardAt: 0, progress: 0, blockedReason: '', bottleneck: '', waitingSince: 0,
      ...(opts.note ? { note: opts.note } : {}),
    });
    cmdFailedAt.delete(id);
    return true;
  }catch(err){
    console.warn('[cmd dispatch]', err);
    cmdFailedAt.set(id, Date.now());
    return false;
  }finally{ cmdBusy.delete(id); }
}

function cmdNewTag(ts){ return 'W' + Math.floor(ts / 1000).toString(36).slice(-5).toUpperCase(); }

async function cmdSubmit(){
  if (cmdSending || !cmdDraft.length) return;
  cmdSending = true;
  cmdSyncSend();
  const items = cmdDraft.slice();
  const ts = Date.now();
  const batch = cmdNewTag(ts);
  const chain = cmdMode === 'chain' && items.length > 1;
  const gate = chain && $('#cmdGate') && $('#cmdGate').checked ? 'approve' : 'auto';
  const title = cmdClip(items[0].text, 40) + (items.length > 1 ? ` 외 ${items.length - 1}건` : '');
  const ids = items.map((_, i) => `t${ts}-${batch.toLowerCase()}${i + 1}`);
  let saved = 0, sent = 0;
  try{
    /* 업무를 모두 저장한 뒤에 보낸다 — 중간에 끊겨도 '전송 안 됨'으로 남아 다시 보낼 수 있다 */
    for (let i = 0; i < items.length; i++){
      const it = items[i];
      const task = {
        title: cmdClip(it.text, 120), brief: it.text, owner: it.owner, assignee: it.owner,
        status: 'todo', createdBy: me.handle, cmdBy: me.handle, ts: ts + i, updatedAt: ts,
        tag: `${batch}-${i + 1}`, batchId: batch, batchTitle: title, seq: i + 1, room: cmdRoomFor(it.owner), gate,
        ...(chain && i ? { blockedBy: [ids[i - 1]] } : {}),
      };
      await apiPut(`${ROOM}/tasks/${ids[i]}`, task);
      state.tasks[ids[i]] = task;
      saved++;
    }
    const now = chain ? [ids[0]] : ids;
    const res = await Promise.all(now.map(id => cmdDispatch(id)));
    sent = res.filter(Boolean).length;
    $('#cmdInput').value = '';
    cmdOwnerPick.clear();
    cmdFilter = 'open';
    toast(sent === now.length ? (chain ? '첫 단계를 보냈어요 — 결과가 오면 다음 비서에게 이어져요' : `${sent}건을 보냈어요`)
      : `${now.length - sent}건은 전송하지 못했어요 — 아래에서 다시 보내 주세요`);
  }catch(err){
    console.warn('[cmd submit]', err);
    toast(saved ? '일부만 저장했어요 — 아래에서 다시 보내 주세요' : '지시를 저장하지 못했어요 — 연결을 확인해 주세요');
    if (saved) $('#cmdInput').value = items.slice(saved).map(it => `${it.owner} ${it.text}`).join('\n');
  }finally{
    cmdSending = false;
    cmdPreview();
    renderBoard(); renderChat();
  }
}

/* 기존 업무 보드의 일을 지시 본부로 가져와 담당에게 보낸다 */
async function cmdAdopt(id, owner){
  const t = state.tasks[id];
  if (!t) return;
  const agent = tdMemberFor(owner);
  if (!agent || !agent.handle || cmdIsHuman(agent)){ toast('먼저 비서를 담당으로 정해 주세요'); return; }
  const batch = cmdNewTag(Date.now());
  try{
    await cmdPatch(id, {
      tag: `${batch}-1`, batchId: batch, batchTitle: cmdClip(t.title, 40), seq: 1, brief: t.brief || t.title,
      cmdBy: me.handle, owner: agent.handle, assignee: agent.handle, gate: 'auto',
    });
    const ok = await cmdDispatch(id);
    toast(ok ? `${agent.handle}에게 보냈어요` : '전송하지 못했어요 — 지시 본부에서 다시 보내 주세요');
  }catch(err){ console.warn('[cmd adopt]', err); toast('지시를 보내지 못했어요'); }
  renderBoard();
}

/* ---------- 답장 읽기 ---------- */
function cmdStrip(text, tag){
  return String(text || '').split(`[#${tag}]`).join(' ').split(`#${tag}`).join(' ')
    .replace(/^\s*(?:@[가-힣A-Za-z0-9_]{1,20}[\s,:]*)+/, '').trim();
}
function cmdClassify(body, hasFiles){
  let m;
  if (/^막힘|^막혔|^진행\s*불가/.test(body)) return { kind:'blocked', text: body.replace(/^막힘\s*[:：-]?\s*/, '') || '이유를 적지 않았어요' };
  if (/^접수/.test(body)) return { kind:'ack' };
  if ((m = /^진행[^\d\n]{0,8}(\d{1,3})\s*%/.exec(body)) && Number(m[1]) < 100) return { kind:'progress', pct: Number(m[1]) };
  if (!hasFiles && body.length < 40 && /^(네|넵|넹|예|확인했|알겠|알았|시작할|진행할|바로\s*(시작|진행|할)|곧)/.test(body)) return { kind:'ack' };
  return { kind:'result', text: body.replace(/^(결과|완료)\s*[:：-]\s*/, '') };
}
function cmdSeen(t){ return new Set(String(t.replyIds || '').split(',').filter(Boolean)); }

/* 이 업무의 답장 — sure: 자동 수거해도 되는 것, maybe: 사람이 확인할 것 */
function cmdReplies(id, t){
  const sure = [], maybe = [];
  if (!t.msgId) return { sure, maybe };
  const seen = cmdSeen(t);
  const owner = cmdOwnerOf(t);
  const rooms = [...new Set([t.room || 'main', 'main'])];
  const rx = new RegExp(`#${t.tag}(?![0-9])`);
  const onlyOne = Object.values(state.tasks).filter(x => cmdIsMine(x) && x.msgId && cmdOwnerOf(x) === owner && ['doing', 'blocked'].includes(x.status)).length === 1;
  rooms.forEach(room => Object.entries(messagesOf(room)).forEach(([mid, m]) => {
    if (!m || mid === t.msgId || seen.has(mid) || m.from === t.cmdBy) return;
    const row = { id: mid, m, ts: Number(m.ts) || 0 };
    /* 다시 물은 뒤 이전 지시에 달린 답장도 받는다(-r0, -r1 …). 담당이 바뀐 뒤 온 이전 담당의 답은 확인을 거친다 */
    if (mid.startsWith(`r_${cmdMsgId(id, '')}`)) (m.from === owner ? sure : maybe).push(row);
    else if (rx.test(m.text || '')) (m.from === owner ? sure : maybe).push(row);
    else if (onlyOne && m.from === owner && row.ts > Number(t.sentAt) && !/#W[0-9A-Z]+-\d/.test(m.text || '') && !mid.startsWith('r_')) maybe.push(row);
  }));
  const byTs = (a, b) => a.ts - b.ts;
  return { sure: sure.sort(byTs), maybe: maybe.sort(byTs) };
}
function cmdFiles(m){
  /* 큰 원본(base64)은 메시지에 그대로 두고, 업무에는 어느 글의 첨부인지만 남긴다 */
  return attachmentsOf(m).length;
}

async function cmdApply(id, rows){
  const t = state.tasks[id];
  if (!t || !rows.length || cmdBusy.has(id)) return;
  cmdBusy.add(id);
  try{
    const patch = { replyIds: [...cmdSeen(t), ...rows.map(r => r.id)].slice(-40).join(','), heardAt: Date.now() };
    const results = [];
    rows.forEach(r => {
      const files = cmdFiles(r.m);
      const c = r.force ? { kind:'result', text: cmdStrip(r.m.text, t.tag) } : cmdClassify(cmdStrip(r.m.text, t.tag), files > 0);
      if (c.kind === 'result'){ results.push(c.text); if (files) patch.resultMsg = [patch.resultMsg, r.id].filter(Boolean).join(','); }
      else if (c.kind === 'blocked' && !results.length) Object.assign(patch, { status:'blocked', blockedReason: cmdClip(c.text, 200), unblockOwner: me.handle, waitingSince: Date.now() });
      else if (c.kind === 'progress') patch.progress = c.pct;
    });
    if (results.length){
      const before = t.status === 'submitted' && t.result ? [t.result] : [];
      Object.assign(patch, {
        status:'submitted', result: cmdClip([...before, ...results].join('\n\n'), CMD_MAX_RESULT) || '(첨부 파일을 확인해 주세요)',
        submittedAt: Date.now(), progress: 100, blockedReason:'', waitingSince: 0,
      });
      if (before.length && t.resultMsg) patch.resultMsg = [t.resultMsg, patch.resultMsg].filter(Boolean).join(',');
    } else if (t.status === 'blocked' && !patch.status && rows.length){
      Object.assign(patch, { status:'doing', blockedReason:'', waitingSince: 0 });    // 막혔다가 다시 진행
    }
    await cmdPatch(id, patch);
    if (results.length){ toast(`${cmdOwnerOf(t)} 결과가 도착했어요`); beep('msg'); }
    else if (patch.status === 'blocked'){ toast(`${cmdOwnerOf(t)} 업무가 막혔어요`); beep('msg'); }
  }catch(err){ console.warn('[cmd apply]', err); }
  finally{ cmdBusy.delete(id); }
}

/* 데이터가 바뀔 때마다: 답장 수거 → 다음 단계 전달 → 화면 */
function cmdOnData(){
  if (cmdTimer) return;
  cmdTimer = setTimeout(() => { cmdTimer = null; cmdTick(); }, 150);
}
async function cmdTick(){
  const mine = Object.entries(state.tasks).filter(([, t]) => cmdIsMine(t));
  for (const [id, t] of mine){
    if (!['doing', 'blocked', 'submitted', 'rejected'].includes(t.status)) continue;
    const { sure } = cmdReplies(id, t);
    if (sure.length) await cmdApply(id, sure);
  }
  for (const [id] of mine){
    const t = state.tasks[id];
    if (!t || t.msgId || t.status !== 'todo') continue;
    const deps = cmdDeps(t);
    if (!deps.length || !deps.every(d => cmdDepReady(t, d))) continue;
    if (Date.now() - (cmdFailedAt.get(id) || 0) < 60000) continue;
    if (await cmdDispatch(id)) toast(`앞 단계 결과를 ${cmdOwnerOf(t)}에게 넘겼어요`);
  }
  cmdRender();
}

/* ---------- 결과 처리 ---------- */
async function cmdAct(id, act, btn){
  const t = state.tasks[id];
  if (!t) return;
  if (act === 'toggle'){ cmdOpen.has(id) ? cmdOpen.delete(id) : cmdOpen.add(id); cmdRender(true); return; }
  if (act === 'revise' || act === 'move'){
    cmdAsk.get(id) === act ? cmdAsk.delete(id) : cmdAsk.set(id, act);
    cmdRender(true);
    const f = $(`[data-cmd-input="${CSS.escape(id)}"]`); if (f) f.focus();
    return;
  }
  if (btn) btn.disabled = true;
  try{
    if (act === 'approve') await cmdPatch(id, { status:'verified', verifiedBy: me.handle, verifiedAt: Date.now(), progress: 100 });
    else if (act === 'send'){ if (!(await cmdDispatch(id))) toast('전송하지 못했어요 — 잠시 뒤 다시 눌러 주세요'); }
    else if (act === 'nudge'){
      if (await cmdDispatch(id, { note: '진행 상황이나 결과를 알려 주세요.' })) toast(`${cmdOwnerOf(t)}에게 다시 물었어요`);
      else toast('전송하지 못했어요');
    }
    else if (act === 'accept'){
      const row = cmdReplies(id, t).maybe.slice(-1)[0];
      if (row) await cmdApply(id, [{ ...row, force: true }]);
    }
    else if (act === 'ignore'){
      const rows = cmdReplies(id, t).maybe;
      await cmdPatch(id, { replyIds: [...cmdSeen(t), ...rows.map(r => r.id)].slice(-40).join(',') });
    }
    else if (act === 'confirm'){
      const mode = cmdAsk.get(id);
      const f = $(`[data-cmd-input="${CSS.escape(id)}"]`);
      const v = f ? f.value.trim() : '';
      if (!v){ toast(mode === 'move' ? '넘길 비서를 골라 주세요' : '무엇을 고칠지 적어 주세요'); return; }
      const ok = await cmdDispatch(id, mode === 'move' ? { owner: v } : { note: v.slice(0, 400) });
      if (ok){ cmdAsk.delete(id); toast(mode === 'move' ? `${v}에게 넘겼어요` : '다시 요청했어요'); }
      else toast('전송하지 못했어요');
    }
  }catch(err){ console.warn('[cmd act]', act, err); toast('처리하지 못했어요 — 다시 시도해 주세요'); }
  finally{ if (btn && btn.isConnected) btn.disabled = false; }
  cmdRender(true);
  renderBoard();
}

function cmdBatches(){
  const map = new Map();
  Object.entries(state.tasks).forEach(([id, t]) => {
    if (!cmdIsMine(t)) return;
    const b = map.get(t.batchId) || { id: t.batchId, title: t.batchTitle || t.title, ts: 0, items: [] };
    b.items.push({ id, t, v: cmdView(t) });
    b.ts = Math.max(b.ts, Number(t.ts) || 0);
    map.set(t.batchId, b);
  });
  const list = [...map.values()];
  list.forEach(b => b.items.sort((x, y) => (x.t.seq || 0) - (y.t.seq || 0)));
  return list.sort((a, b) => b.ts - a.ts);
}
function cmdDigest(b){
  return `${b.title}\n\n` + b.items.filter(x => x.t.result).map(x => `■ ${x.t.brief || x.t.title} (${cmdOwnerOf(x.t)})\n${x.t.result}`).join('\n\n');
}
async function cmdBatchAct(batchId, act, btn){
  const b = cmdBatches().find(x => x.id === batchId);
  if (!b) return;
  if (btn) btn.disabled = true;
  try{
    if (act === 'approve-all'){
      for (const x of b.items.filter(i => i.v.key === 'review')) await cmdPatch(x.id, { status:'verified', verifiedBy: me.handle, verifiedAt: Date.now(), progress: 100 });
      toast('모두 승인했어요');
    } else if (act === 'copy'){
      await navigator.clipboard.writeText(cmdDigest(b));
      toast('결과를 모아 복사했어요');
    } else if (act === 'merge'){
      const withResult = b.items.filter(x => x.t.result);
      const lead = cmdAgents().find(m => m.id === 'evve') || cmdAgents()[0];
      if (!lead){ toast('종합을 맡길 비서가 없어요'); return; }
      const seq = Math.max(...b.items.map(x => x.t.seq || 0)) + 1;
      const ts = Date.now();
      const id = `t${ts}-${b.id.toLowerCase()}${seq}`;
      const task = {
        title: `종합: ${b.title}`, brief: `아래 결과 ${withResult.length}건을 하나로 종합해 주세요. 전체 내용은 각 [#태그] 글을 참고해 주세요.`,
        owner: lead.handle, assignee: lead.handle, status:'todo', createdBy: me.handle, cmdBy: me.handle, ts, updatedAt: ts,
        tag: `${b.id}-${seq}`, batchId: b.id, batchTitle: b.title, seq, room: cmdRoomFor(lead.handle), gate:'auto',
        blockedBy: withResult.map(x => x.id),
      };
      await apiPut(`${ROOM}/tasks/${id}`, task);
      state.tasks[id] = task;
      toast((await cmdDispatch(id)) ? `${lead.handle}에게 종합을 맡겼어요` : '전송하지 못했어요 — 아래에서 다시 보내 주세요');
    }
  }catch(err){ console.warn('[cmd batch]', act, err); toast(act === 'copy' ? '복사하지 못했어요' : '처리하지 못했어요 — 다시 시도해 주세요'); }
  finally{ if (btn && btn.isConnected) btn.disabled = false; }
  cmdRender(true);
  renderBoard();
}

/* ---------- 막힌 일 정리 (지시 본부 밖의 기존 업무) ---------- */
function cmdJamGroups(){
  const groups = new Map();
  Object.entries(state.tasks).forEach(([id, t]) => {
    if (!t || !t.title || cmdIsMine(t) || ['done', 'verified', 'submitted'].includes(t.status)) return;
    const bn = tdBottlenecksOf(t);
    if (!bn.length) return;
    const none = bn.some(b => b.type === 'no-owner');
    const main = tdPrimaryBn(bn);
    const raw = main.unblockOwner || cmdOwnerOf(t);
    const who = none && !main.unblockOwner ? '' : ((tdMemberFor(raw) || {}).handle || raw);
    if (!groups.has(who)) groups.set(who, []);
    groups.get(who).push({ id, t, reason: main.reason });
  });
  return [...groups.entries()].sort((a, b) => (a[0] === '') - (b[0] === '') || b[1].length - a[1].length);
}
async function cmdJamAsk(who, btn){
  const g = cmdJamGroups().find(([k]) => k === who);
  if (!g) return;
  btn.disabled = true;
  const rows = g[1].slice(0, 8).map((x, i) => `${i + 1}. ${cmdMute(cmdClip(x.t.title, 60))} — ${cmdMute(cmdClip(x.reason, 50))}`);
  const more = g[1].length > 8 ? `\n외 ${g[1].length - 8}건` : '';
  try{
    await tdSendInstruction('main', `${who} 막혀 있는 업무 ${g[1].length}건이에요. 번호별로 계속/중단/필요한 것을 한 번에 답해 주세요.\n${rows.join('\n')}${more}`);
    btn.textContent = '물어봤어요';
    toast(`${who}에게 한 번에 물었어요`);
  }catch(err){ console.warn('[cmd jam]', err); btn.disabled = false; toast('전송하지 못했어요'); }
}

/* ---------- 화면 ---------- */
function cmdAgentOptions(selected){
  const list = cmdAgents();
  const known = list.some(m => m.handle === selected);
  return (known ? '' : `<option value="${esc(selected || '')}" selected>${esc(selected || '담당 고르기')}</option>`)
    + list.map(m => `<option value="${esc(m.handle)}"${m.handle === selected ? ' selected' : ''}>${esc(`${m.emoji || '🙂'} ${m.name || m.handle}`)}</option>`).join('');
}
function cmdSyncSend(){
  const btn = $('#cmdSend'), hint = $('#cmdHint');
  if (!btn) return;
  const long = cmdDraft.find(d => d.text.length > CMD_MAX_BRIEF);
  const missing = cmdDraft.some(d => !d.owner || d.unknown);
  let msg = '';
  if (cmdDraft.length > CMD_MAX_ITEMS) msg = `한 번에 ${CMD_MAX_ITEMS}건까지 보낼 수 있어요`;
  else if (long) msg = `한 업무는 ${CMD_MAX_BRIEF}자까지예요 (지금 ${long.text.length}자)`;
  else if (missing) msg = '담당이 비어 있는 업무가 있어요';
  hint.textContent = msg;
  btn.disabled = cmdSending || !cmdDraft.length || !!msg;
  btn.textContent = cmdSending ? '보내는 중…' : (cmdDraft.length > 1 ? `지시 ${cmdDraft.length}건 보내기` : '지시 보내기');
  $('#cmdGateWrap').hidden = cmdMode !== 'chain' || cmdDraft.length < 2;
  $('#cmdMode').hidden = cmdDraft.length < 2;
}
function cmdPreview(){
  const box = $('#cmdPreview');
  if (!box) return;
  const load = {};
  cmdDraft = cmdSplit($('#cmdInput').value).map((it, i) => {
    const key = `${i}|${it.text}`;
    const picked = cmdOwnerPick.get(key);
    let owner = picked || '', why = picked ? '직접 고름' : '', unknown = false;
    if (!owner && it.owner){
      const m = tdMemberFor(it.owner);
      owner = m ? m.handle : it.owner; unknown = !m || cmdIsHuman(m);
      why = unknown ? '비서실에 없는 이름이에요' : '직접 부름';
    }
    if (!owner){ const top = cmdRank(it.text, load)[0]; if (top){ owner = top.handle; why = top.why; } }
    if (owner) load[owner] = (load[owner] || 0) + 1;
    return { text: it.text, owner, why, key, unknown };
  });
  box.innerHTML = cmdDraft.map((d, i) => `
    <div class="cmd-row${d.unknown ? ' is-bad' : ''}">
      <span class="cmd-no">${i + 1}</span>
      <span class="cmd-text">${esc(d.text)}</span>
      <span class="cmd-pick"><select data-cmd-owner="${i}" aria-label="${i + 1}번 업무 담당">${cmdAgentOptions(d.owner)}</select><small>${esc(d.why)}</small></span>
    </div>`).join('');
  cmdSyncSend();
}

function cmdWhen(t, v){
  if (v.key === 'done') return fmtAgo(t.verifiedAt || t.updatedAt);
  if (v.key === 'review') return `${fmtAgo(t.submittedAt)} 도착`;
  if (!t.sentAt) return '';
  return t.heardAt ? `${fmtAgo(t.heardAt)} 소식` : `${fmtAgo(t.sentAt)} 전달`;
}
function cmdResultFiles(t){
  const ids = String(t.resultMsg || '').split(',').filter(Boolean);
  return ids.map(id => findMessage(id)).filter(Boolean).map(m => attachmentsHTML(m)).join('');
}
function cmdItemHTML({ id, t, v }){
  const m = tdMemberFor(cmdOwnerOf(t));
  const guess = ['doing', 'blocked'].includes(t.status) ? cmdReplies(id, t).maybe.slice(-1)[0] : null;
  const long = String(t.result || '').length > 420;
  const open = cmdOpen.has(id);
  const b = (act, label, cls) => `<button type="button" class="btn btn-tiny ${cls || ''}" data-cmd-act="${act}" data-id="${esc(id)}">${label}</button>`;
  const acts = [];
  if (v.key === 'review') acts.push(b('approve', '승인', 'btn-primary'), b('revise', '다시 요청'), b('move', '다른 비서에게'));
  else if (v.key === 'wait') acts.push(b('send', '기다리지 않고 보내기'));
  else if (!t.msgId) acts.push(b('send', '보내기', 'btn-primary'), b('move', '다른 비서에게'));
  else if (t.status === 'blocked') acts.push(b('revise', '답해 주기', 'btn-primary'), b('move', '다른 비서에게'));
  else if (v.key === 'stuck') acts.push(b('nudge', '다시 묻기', 'btn-primary'), b('move', '다른 비서에게'));
  else if (v.key === 'run') acts.push(b('move', '다른 비서에게'));
  const ask = cmdAsk.get(id);
  const best = ask === 'move' ? (cmdRank(t.brief || t.title).find(r => r.handle !== cmdOwnerOf(t)) || {}) : {};
  return `<li class="cmd-item is-${v.key}">
    <div class="cmd-item-head">
      <span class="cmd-who" title="${esc(cmdOwnerOf(t))}">${esc((m && m.emoji) || '🙂')} ${esc((m && m.name) || cmdOwnerOf(t))}</span>
      <span class="cmd-brief">${esc(t.brief || t.title)}</span>
      <span class="cmd-state">${esc(v.label)}${v.key === 'run' && Number(t.progress) > 0 ? ` ${Number(t.progress)}%` : ''}</span>
      <span class="cmd-when">${esc(cmdWhen(t, v))}</span>
    </div>
    ${t.status === 'blocked' && t.blockedReason ? `<p class="cmd-reason">${esc(t.blockedReason)}</p>` : ''}
    ${t.result && (v.key === 'review' || v.key === 'done') ? `<div class="cmd-result${long && !open ? ' is-clipped' : ''}">${linkify(t.result)}</div>
      ${long ? b('toggle', open ? '접기' : '전체 보기', 'btn-ghost') : ''}${cmdResultFiles(t)}` : ''}
    ${guess ? `<div class="cmd-guess"><span>이 글이 결과인가요?</span><blockquote>${esc(cmdClip(guess.m.text || '(첨부 파일)', 160))}</blockquote>${b('accept', '결과로 받기')}${b('ignore', '아니에요', 'btn-ghost')}</div>` : ''}
    ${acts.length ? `<div class="cmd-acts">${acts.join('')}</div>` : ''}
    ${ask === 'revise' ? `<div class="cmd-ask"><input type="text" maxlength="400" data-cmd-input="${esc(id)}" placeholder="${t.status === 'blocked' ? '필요한 답을 적어 주세요' : '무엇을 고칠지 적어 주세요'}" />${b('confirm', '보내기', 'btn-primary')}</div>` : ''}
    ${ask === 'move' ? `<div class="cmd-ask"><select data-cmd-input="${esc(id)}" aria-label="넘길 비서">${cmdAgentOptions(best.handle || '')}</select><small>${esc(best.why || '')}</small>${b('confirm', '넘기기', 'btn-primary')}</div>` : ''}
  </li>`;
}

function cmdRender(force){
  const box = $('#cmdList');
  if (!box) return;
  const batches = cmdBatches();
  const all = batches.flatMap(b => b.items);
  const n = (k) => all.filter(x => x.v.key === k).length;
  const attention = n('review') + n('stuck');
  const badge = $('#cmdBadge');
  if (badge){ badge.textContent = String(attention); badge.hidden = !attention; }
  if (axisTab !== 'command') return;
  /* 입력 중인 칸을 지우지 않는다 */
  if (!force && box.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) return;

  const FILTERS = [
    ['open', '진행 전체', all.length - n('done')], ['review', '확인 필요', n('review')],
    ['stuck', '막힘·무응답', n('stuck')], ['done', '완료', n('done')],
  ];
  const filters = all.length ? FILTERS.map(([k, label, c]) =>
    `<button type="button" class="cmd-filter is-${k}${cmdFilter === k ? ' is-on' : ''}" data-cmd-filter="${k}" aria-pressed="${cmdFilter === k}">${label} <b>${c}</b></button>`).join('') : '';

  const shown = batches.map(b => {
    const open = b.items.some(x => x.v.key !== 'done');
    const items = cmdFilter === 'open' ? (open ? b.items : []) : cmdFilter === 'done' ? (open ? [] : b.items) : b.items.filter(x => x.v.key === cmdFilter);
    return { b, items };
  }).filter(x => x.items.length).slice(0, 30);

  const html = shown.map(({ b, items }) => {
    const done = b.items.filter(x => ['review', 'done'].includes(x.v.key)).length;
    const got = b.items.filter(x => x.t.result).length;
    const review = b.items.filter(x => x.v.key === 'review').length;
    const bb = (act, label) => `<button type="button" class="btn btn-tiny btn-ghost" data-cmd-batch="${act}" data-batch="${esc(b.id)}">${label}</button>`;
    return `<article class="cmd-batch">
      <header><h3>${esc(b.title)}</h3><span class="cmd-count">결과 ${done}/${b.items.length}</span>
        <span class="cmd-batch-acts">${review > 1 ? bb('approve-all', `${review}건 모두 승인`) : ''}${got > 1 ? bb('merge', '하나로 종합 맡기기') : ''}${got ? bb('copy', '결과 복사') : ''}</span>
      </header>
      <ol>${items.map(cmdItemHTML).join('')}</ol>
    </article>`;
  }).join('') || `<p class="cmd-empty">${all.length ? '여기에 해당하는 업무가 없어요.' : '아직 보낸 지시가 없어요. 위에 할 일을 적으면 어울리는 비서에게 나눠 보내고, 답장은 여기에 모아 드려요.'}</p>`;

  const jam = cmdJamGroups();
  const jamHtml = jam.length ? `<h3>기존 업무 중 막힌 일 ${jam.reduce((s, g) => s + g[1].length, 0)}건</h3>` + jam.map(([who, rows]) => {
    const agent = who && tdMemberFor(who);
    const canAsk = agent && !cmdIsHuman(agent);
    return `<div class="cmd-jam-group"><div class="cmd-jam-head"><b>${esc(who ? ((agent && agent.name) || who) : '담당 없음')}</b> ${rows.length}건
      ${canAsk ? `<button type="button" class="btn btn-tiny" data-cmd-jam="${esc(who)}">한 번에 물어보기</button>` : ''}</div>
      <ul>${rows.slice(0, 8).map(x => {
        const top = who ? null : cmdRank(x.t.title)[0];
        return `<li><span>${esc(cmdClip(x.t.title, 70))}</span><em>${esc(x.reason)}</em>${top ? `<button type="button" class="btn btn-tiny" data-cmd-adopt="${esc(x.id)}" data-owner="${esc(top.handle)}">${esc(top.handle)}에게 맡기기</button>` : ''}</li>`;
      }).join('')}${rows.length > 8 ? `<li><em>외 ${rows.length - 8}건</em></li>` : ''}</ul></div>`;
  }).join('') : '';

  const sig = filters + html + jamHtml;
  if (sig === cmdSig) return;
  cmdSig = sig;
  $('#cmdFilters').innerHTML = filters;
  box.innerHTML = html;
  $('#cmdJam').innerHTML = jamHtml;
}

function initCommand(){
  const form = $('#cmdForm');
  if (!form) return;
  const input = $('#cmdInput');
  input.addEventListener('input', cmdPreview);
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing){ e.preventDefault(); if (!$('#cmdSend').disabled) cmdSubmit(); }
  });
  form.addEventListener('submit', e => { e.preventDefault(); if (!$('#cmdSend').disabled) cmdSubmit(); });
  $('#cmdPreview').addEventListener('change', e => {
    const s = e.target.closest('select[data-cmd-owner]');
    if (!s) return;
    const d = cmdDraft[Number(s.dataset.cmdOwner)];
    if (d && s.value) cmdOwnerPick.set(d.key, s.value);
    cmdPreview();
  });
  $('#cmdMode').addEventListener('click', e => {
    const b = e.target.closest('button[data-mode]');
    if (!b) return;
    cmdMode = b.dataset.mode;
    $$('#cmdMode button').forEach(x => { const on = x === b; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', String(on)); });
    cmdSyncSend();
  });
  $('#viewCommand').addEventListener('click', e => {
    const f = e.target.closest('[data-cmd-filter]');
    if (f){ cmdFilter = f.dataset.cmdFilter; cmdRender(true); return; }
    const a = e.target.closest('[data-cmd-act]');
    if (a){ cmdAct(a.dataset.id, a.dataset.cmdAct, a); return; }
    const b = e.target.closest('[data-cmd-batch]');
    if (b){ cmdBatchAct(b.dataset.batch, b.dataset.cmdBatch, b); return; }
    const j = e.target.closest('[data-cmd-jam]');
    if (j){ cmdJamAsk(j.dataset.cmdJam, j); return; }
    const ad = e.target.closest('[data-cmd-adopt]');
    if (ad){ ad.disabled = true; cmdAdopt(ad.dataset.cmdAdopt, ad.dataset.owner); return; }
    const img = e.target.closest('[data-img]');
    if (img){
      const att = allMessagesList().flatMap(attachmentsOf).find(x => x.id === img.dataset.img);
      if (att) openLightbox(att);
    }
  });
  $('#cmdList').addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || !e.target.matches('input[data-cmd-input]')) return;
    e.preventDefault();
    cmdAct(e.target.dataset.cmdInput, 'confirm');
  });
  cmdPreview();
}
