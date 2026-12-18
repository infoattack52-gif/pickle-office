/**
 * 피클 합동 비서실 — 구글 드라이브 중계 웹앱 (Apps Script)
 * -------------------------------------------------------------
 * 웹앱 URL(= /exec)로 JSON 을 POST 하면, 이 스크립트 소유자(infoattack52@gmail.com)
 * 권한으로 구글 드라이브에 폴더를 만들고 파일을 올린다.
 *
 * 왜 필요한가: 브라우저가 받는 구글 OAuth 액세스 토큰은 1시간이면 만료되어
 * 비서실의 드라이브 연결이 1시간마다 끊겼다. 이 중계를 쓰면 브라우저는
 * Firebase 로그인(ID 토큰, SDK 가 자동 갱신)만 보내고, 실제 드라이브 작업은
 * 이 웹앱이 자기 계정 권한으로 처리하므로 만료 문제가 사라진다.
 *
 * 보안: 모든 요청은 Firebase ID 토큰을 Firebase 서버(accounts:lookup)에서
 * 검증해 ALLOWED_EMAIL 과 일치하는 경우에만 처리한다. 그 밖의 요청은 403.
 * 업로드/폴더 생성은 ROOT_FOLDER_ID(비서실 자료실) 하위 폴더로만 허용한다.
 *
 * 액션
 *   ping          : { ok, email, version }                    연결 확인(인증 필요)
 *   ensureFolder  : { parentId, name }        → { id, name, webViewLink } 폴더 확보/생성
 *   upload        : { folderId, fileName, mimeType, base64Data }
 *                                             → { id, name, size, webViewLink, downloadUrl, thumbnailLink }
 *   telegram      : { id?, room, from, name, text }  → { ok, message_id }   ← 2026-12-18 추가
 *                   텔레그램 봇(@ykh_secretary_bot) 1:1 방 알림. 검증·발송은 Telegram.gs 의
 *                   tgRelay_ 가 맡고(허용 계정 목록도 그쪽), 여기서는 한 줄로 넘기기만 한다.
 *                   봇 토큰은 스크립트 속성 TELEGRAM_BOT_TOKEN 에만 있고 코드에 없다.
 *
 * 배포 설정: 실행 주체 "나", 액세스 권한 "모든 사용자"(익명 포함) —
 *   브라우저 fetch 가 리다이렉트를 따라갈 수 있어야 하므로. 실제 접근 제어는
 *   아래 ID 토큰 검증이 담당한다.
 */

var ALLOWED_EMAIL     = 'infoattack52@gmail.com';
var ROOT_FOLDER_ID    = '1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk';   // 구글 드라이브 "피클 합동 비서실"
var FIREBASE_PROJECT  = 'pickle-office-hub';
var FIREBASE_API_KEY  = 'AIzaSyDjZMP17EbEgLMQHWGMp0Wf6_9rB2d86y0'; // 웹에 이미 공개된 Firebase 웹 API 키(비밀 아님)
var MAX_UPLOAD_BYTES  = 25 * 1024 * 1024;   // 중계 업로드 상한(원본 바이트). 그보다 큰 파일은 브라우저가 직접 업로드(OAuth)로 넘긴다.
var SERVICE_VERSION   = '1.1.0';

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* 무인증 GET — 2026-12-03 1차 보안 패치: 소유자 이메일(owner)과 루트 폴더 ID(root)를 빼고
   서비스 이름·버전만 돌려준다. 실제 동작은 모두 POST + ID 토큰 검증 뒤에 있다. */
function doGet(e) {
  return jsonOut_({
    ok: true,
    service: 'pickle-office-drive-proxy',
    version: SERVICE_VERSION
  });
}

function doPost(e) {
  var req = null;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonOut_({ ok: false, error: 'bad_json', message: '요청 본문이 JSON 이 아닙니다.' });
  }
  if (!req || typeof req !== 'object') req = {};

  /* 2026-12-18: 텔레그램 알림은 Telegram.gs 가 전담한다(요청자 검증도 그쪽).
     드라이브 경로의 권한(ALLOWED_EMAIL 한 명)은 그대로 두기 위해 분기를 먼저 둔다. */
  if (String(req.action || '') === 'telegram') return jsonOut_(tgRelay_(req));

  var who = verifyCaller_(req.idToken);
  if (!who.ok) {
    return jsonOut_({
      ok: false,
      error: who.code || 'unauthorized',
      message: who.message || '허용되지 않은 요청입니다.',
      email: who.email || ''
    });
  }

  var action = String(req.action || '').trim();
  try {
    if (action === 'ping') {
      return jsonOut_({
        ok: true,
        email: who.email,
        version: SERVICE_VERSION
      });
    }
    if (action === 'ensureFolder') {
      return jsonOut_(ensureFolder_(req.parentId, req.name));
    }
    if (action === 'upload') {
      return jsonOut_(upload_(req));
    }
    return jsonOut_({ ok: false, error: 'unknown_action', message: '알 수 없는 action: ' + action });
  } catch (err) {
    /* 2026-12-03 1차 보안 패치: 원문(폴더 ID·스택)은 로그로만 남기고 응답은 짧은 문구로 */
    Logger.log('[pickle-office] server_error: ' + String((err && err.message) || err || 'unknown error'));
    return jsonOut_({
      ok: false,
      error: 'server_error',
      message: '처리 중 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.'
    });
  }
}

/* ---------------------------------------------------------------
 * 요청자 확인 — Firebase ID 토큰을 Firebase 서버에서 검증
 * ------------------------------------------------------------- */
function verifyCaller_(idToken) {
  var token = String(idToken || '').trim();
  if (!token) return { ok: false, code: 'no_token', message: 'idToken 이 없습니다. 비서실에 Google 로그인 후 다시 시도해 주세요.' };

  /* 1) Firebase Auth REST — 토큰이 이 프로젝트의 것이고 유효한지 확인 */
  try {
    var url = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + encodeURIComponent(FIREBASE_API_KEY);
    var res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ idToken: token }),
      muteHttpExceptions: true
    });
    var code = res.getResponseCode();
    var body = {};
    try { body = JSON.parse(res.getContentText() || '{}'); } catch (e2) {}
    if (code === 200 && body && body.users && body.users.length) {
      var u = body.users[0];
      var email = String(u.email || '').toLowerCase();
      if (email !== ALLOWED_EMAIL) {
        return { ok: false, code: 'wrong_email', email: u.email || '', message: '허용되지 않은 계정입니다.' };
      }
      if (u.emailVerified === false || String(u.emailVerified) === 'false') {
        return { ok: false, code: 'email_not_verified', email: u.email || '', message: '이메일 인증이 확인되지 않은 계정입니다.' };
      }
      return { ok: true, email: u.email, uid: u.localId || '' };
    }
    if (code === 200 && body && body.error) {
      return { ok: false, code: 'invalid_token', message: String(body.error.message || 'ID 토큰이 유효하지 않습니다.') };
    }
  } catch (err) { /* 아래 tokeninfo 로 한 번 더 확인 */ }

  /* 2) 보조 수단 — 구글 tokeninfo 로도 확인 */
  try {
    var res2 = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
    var code2 = res2.getResponseCode();
    var info = {};
    try { info = JSON.parse(res2.getContentText() || '{}'); } catch (e3) {}
    if (code2 === 200 && info && info.email) {
      var em = String(info.email).toLowerCase();
      var verified = String(info.email_verified) === 'true';
      var audOk = String(info.aud || '') === FIREBASE_PROJECT;
      if (em === ALLOWED_EMAIL && verified && audOk) return { ok: true, email: info.email, uid: String(info.sub || '') };
      return { ok: false, code: 'wrong_email', email: info.email, message: '허용되지 않은 계정입니다.' };
    }
  } catch (err2) {}

  return { ok: false, code: 'invalid_token', message: 'ID 토큰을 확인하지 못했습니다. 다시 로그인해 주세요.' };
}

function safeEmail_() {
  try { return String(Session.getEffectiveUser().getEmail() || ''); } catch (e) { return ''; }
}

/* ---------------------------------------------------------------
 * 폴더 — 루트(비서실 자료실) 하위만 허용
 * ------------------------------------------------------------- */
function isUnderRoot_(folder) {
  var cur = folder;
  var depth = 0;
  while (cur && depth < 15) {
    try { if (cur.getId() === ROOT_FOLDER_ID) return true; } catch (e) { return false; }
    var parents = cur.getParents();
    cur = parents.hasNext() ? parents.next() : null;
    depth++;
  }
  return false;
}

function folderLink_(id) { return 'https://drive.google.com/drive/folders/' + id; }

function ensureFolder_(parentId, name) {
  var pid = String(parentId || ROOT_FOLDER_ID).trim() || ROOT_FOLDER_ID;
  var fname = String(name || '').trim();
  if (!fname) throw new Error('폴더 이름(name)이 없습니다.');
  if (fname.length > 120) throw new Error('폴더 이름이 너무 깁니다.');
  if (/[\/\\]/.test(fname)) throw new Error('폴더 이름에 / 나 \\ 를 쓸 수 없습니다.');

  var parent;
  try { parent = DriveApp.getFolderById(pid); }
  catch (e) { throw new Error('상위 폴더를 찾지 못했습니다: ' + pid); }
  if (!isUnderRoot_(parent)) throw new Error('비서실 자료실 하위 폴더에만 만들 수 있습니다.');

  var it = parent.getFoldersByName(fname);
  if (it.hasNext()) {
    var found = it.next();
    return { ok: true, id: found.getId(), name: found.getName(), webViewLink: folderLink_(found.getId()), created: false, parentId: pid };
  }
  var made = parent.createFolder(fname);
  return { ok: true, id: made.getId(), name: made.getName(), webViewLink: folderLink_(made.getId()), created: true, parentId: pid };
}

/* ---------------------------------------------------------------
 * 업로드
 * ------------------------------------------------------------- */
function fileLink_(id) { return 'https://drive.google.com/file/d/' + id + '/view'; }
function downloadLink_(id) { return 'https://drive.usercontent.google.com/download?id=' + id + '&export=download&confirm=t'; }
function thumbnailLink_(id, w) { return 'https://drive.google.com/thumbnail?id=' + id + '&sz=w' + (w || 512); }

function upload_(req) {
  var folderId = String(req.folderId || '').trim();
  var fileName = String(req.fileName || '').trim() || ('file-' + Date.now());
  var mimeType = String(req.mimeType || '').trim() || 'application/octet-stream';
  var b64 = String(req.base64Data || '');
  if (!folderId) throw new Error('folderId 가 없습니다.');
  if (!b64) throw new Error('base64Data 가 없습니다.');
  /* data: URL 로 와도 받아 준다 */
  var comma = b64.indexOf(',');
  if (comma >= 0 && /^data:/i.test(b64)) b64 = b64.slice(comma + 1);

  var bytes = Utilities.base64Decode(b64);
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new Error('파일이 중계 업로드 상한(' + Math.round(MAX_UPLOAD_BYTES / 1024 / 1024) + 'MB)을 넘습니다.');
  }

  var folder;
  try { folder = DriveApp.getFolderById(folderId); }
  catch (e) { throw new Error('대상 폴더를 찾지 못했습니다: ' + folderId); }
  if (!isUnderRoot_(folder)) throw new Error('비서실 자료실 하위 폴더에만 올릴 수 있습니다.');

  var blob = Utilities.newBlob(bytes, mimeType, fileName);
  var file = folder.createFile(blob);
  var id = file.getId();
  return {
    ok: true,
    id: id,
    name: file.getName(),
    mimeType: file.getMimeType(),
    size: file.getSize(),
    webViewLink: fileLink_(id),
    downloadUrl: downloadLink_(id),
    thumbnailLink: thumbnailLink_(id, 512),
    folderId: folderId
  };
}
