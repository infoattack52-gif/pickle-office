import fs from 'fs';

const SRC = fs.readFileSync(new URL('./Code.deploy.gs', import.meta.url), 'utf8');

// ---- stubs --------------------------------------------------------------
const ROOT = '1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk';
let folderStore = {};
let createdFiles = [];
let fetchHandler = null;

function iter(items){ let i = 0; return { hasNext: () => i < items.length, next: () => items[i++] }; }
function makeFolder(id, name, parents){
  const f = {
    getId: () => id, getName: () => name,
    getParents: () => iter((parents||[]).map(p => makeFolder(p, 'p', []))),
    getFoldersByName: (n) => iter(Object.values(folderStore).filter(x => x.parent === id && x.name === n).map(x => makeFolder(x.id, x.name, [x.parent]))),
    createFolder: (n) => { const nid = 'new-' + n; folderStore[nid] = { id: nid, name: n, parent: id }; return makeFolder(nid, n, [id]); },
    createFile: (blob) => { const fid = 'fid-' + (createdFiles.length + 1); createdFiles.push({ id: fid, name: blob.name, mime: blob.mime, size: blob.bytes.length, folder: id }); return { getId: () => fid, getName: () => blob.name, getMimeType: () => blob.mime, getSize: () => blob.bytes.length }; },
  };
  return f;
}

globalThis.ContentService = {
  MimeType: { JSON: 'application/json' },
  createTextOutput: (t) => ({ setMimeType(){ return { ok: true, text: t }; }, text: t }),
};
const logLines = [];
globalThis.Logger = { log: (s) => { logLines.push(String(s)); } };
globalThis.Session = { getEffectiveUser: () => ({ getEmail: () => 'infoattack52@gmail.com' }) };
globalThis.Utilities = {
  base64Decode: (s) => Array.from(Buffer.from(s, 'base64')),
  newBlob: (bytes, mime, name) => ({ bytes, mime, name }),
};
globalThis.DriveApp = { getFolderById: (id) => {
  if (id === ROOT) return makeFolder(ROOT, '피클 합동 비서실', []);
  if (folderStore[id]) return makeFolder(id, folderStore[id].name, folderStore[id].parent === 'topmost' ? [] : [folderStore[id].parent]);
  throw new Error('not found');
} };
globalThis.UrlFetchApp = { fetch: (url, opt) => fetchHandler(url, opt) };

const app = new Function(SRC + '\nreturn { doGet, doPost, who_, ensure_, upload_, underRoot_ };')();

// ---- helpers ------------------------------------------------------------
let pass = 0, fail = 0;
function check(name, cond, extra){ if (cond){ pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name, extra ?? ''); } }
function post(body){ return JSON.parse(app.doPost({ postData: { contents: JSON.stringify(body) } }).text); }
const okLookup = (email, verified) => () => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({ users: [{ email, emailVerified: verified !== false, localId: 'uid1' }] }) });

console.log('1) doGet / no token / bad token');
const getOut = JSON.parse(app.doGet({}).text);
check('doGet ok', getOut.ok === true);
check('doGet hides owner email', !('owner' in getOut) && !('email' in getOut), JSON.stringify(getOut));
check('doGet hides root folder id', !('root' in getOut) && !('rootId' in getOut), JSON.stringify(getOut));
check('doGet leaks no folder id in text', !app.doGet({}).text.includes(ROOT), app.doGet({}).text);
fetchHandler = okLookup('infoattack52@gmail.com');
let r = post({ action: 'ping' });
check('no token rejected', r.ok === false && r.error === 'no_token', JSON.stringify(r));
fetchHandler = () => ({ getResponseCode: () => 400, getContentText: () => JSON.stringify({ error: { message: 'INVALID_ID_TOKEN' } }) });
r = post({ action: 'ping', idToken: 'bad' });
check('invalid token rejected', r.ok === false && r.error === 'invalid_token', JSON.stringify(r));
r = post({ action: 'ping', idToken: 'bad', x: 1 });
check('fallback tokeninfo also rejected', r.ok === false, JSON.stringify(r));

console.log('2) ping with allowed account');
let pingCalls = [];
fetchHandler = (url, opt) => { pingCalls.push(url); return okLookup('infoattack52@gmail.com')(); };
r = post({ action: 'ping', idToken: 'good' });
check('ping ok', r.ok === true && r.email === 'infoattack52@gmail.com', JSON.stringify(r));
check('ping hides owner/root', !('owner' in r) && !('root' in r), JSON.stringify(r));
check('lookup uses identitytoolkit with firebase key', pingCalls[0].includes('identitytoolkit.googleapis.com') && pingCalls[0].includes('AIzaSy'), pingCalls[0]);

console.log('3) other accounts');
r = post({ action: 'ping', idToken: 'good2' });  // same handler -> allowed
fetchHandler = okLookup('someone@else.com');
r = post({ action: 'ping', idToken: 'x' });
check('other email rejected', r.ok === false && r.error === 'wrong_email', JSON.stringify(r));
fetchHandler = okLookup('infoattack52@gmail.com', false);
r = post({ action: 'ping', idToken: 'x' });
check('unverified rejected', r.ok === false && r.error === 'email_not_verified', JSON.stringify(r));

console.log('4) ensureFolder');
fetchHandler = okLookup('infoattack52@gmail.com');
r = post({ action: 'ensureFolder', idToken: 'good', parentId: ROOT, name: '네스프레소 위클리' });
check('creates under root', r.ok === true && r.created === true && r.id === 'new-네스프레소 위클리', JSON.stringify(r));
check('folder link', String(r.webViewLink || '').includes('drive.google.com/drive/folders/'), JSON.stringify(r));
r = post({ action: 'ensureFolder', idToken: 'good', parentId: ROOT, name: '네스프레소 위클리' });
check('reuses existing', r.ok === true && r.created === false, JSON.stringify(r));
r = post({ action: 'ensureFolder', idToken: 'good', parentId: 'unknown-folder', name: 'x' });
check('unknown parent -> short server_error', r.ok === false && r.error === 'server_error', JSON.stringify(r));
check('server_error carries no folder id', !String(r.message).includes('unknown-folder') && !app.doPost({ postData: { contents: JSON.stringify({ action: 'ensureFolder', idToken: 'good', parentId: 'unknown-folder', name: 'x' }) } }).text.includes('unknown-folder'));
check('server_error logged for owner', logLines.some(l => l.includes('unknown-folder')), JSON.stringify(logLines));
r = post({ action: 'ensureFolder', idToken: 'good', parentId: ROOT, name: 'a/b' });
check('slash rejected', r.ok === false && r.error === 'server_error', JSON.stringify(r));

console.log('5) upload');
createdFiles = [];
const b64 = Buffer.from('hello pickle office').toString('base64');
r = post({ action: 'upload', idToken: 'good', folderId: ROOT, fileName: 'test.txt', mimeType: 'text/plain', base64Data: b64 });
check('upload ok', r.ok === true && r.name === 'test.txt' && r.size === 19, JSON.stringify(r));
check('file written to root', createdFiles.length === 1 && createdFiles[0].folder === ROOT, JSON.stringify(createdFiles));
check('download link', String(r.downloadUrl).includes('drive.usercontent.google.com/download'), JSON.stringify(r));
r = post({ action: 'upload', idToken: 'good', folderId: ROOT, fileName: 'd.txt', mimeType: 'text/plain', base64Data: 'data:text/plain;base64,' + b64 });
check('data url accepted', r.ok === true && r.size === 19, JSON.stringify(r));
folderStore['outside'] = { id: 'outside', name: 'outside', parent: 'elsewhere' };
folderStore['elsewhere'] = { id: 'elsewhere', name: 'elsewhere', parent: 'topmost' };
r = post({ action: 'upload', idToken: 'good', folderId: 'outside', fileName: 'x.txt', base64Data: b64 });
check('folder outside root rejected', r.ok === false && r.error === 'server_error', JSON.stringify(r));
check('nothing written for rejected folder', createdFiles.every(f => f.folder !== 'outside'), JSON.stringify(createdFiles));
r = post({ action: 'upload', idToken: 'good', folderId: ROOT, fileName: 'x.txt' });
check('missing data rejected', r.ok === false, JSON.stringify(r));
r = post({ action: 'upload', idToken: 'good', folderId: 'new-네스프레소 위클리', fileName: 'in-sub.txt', base64Data: b64 });
check('subfolder of root allowed', r.ok === true, JSON.stringify(r));

console.log('6) malformed');
r = JSON.parse(app.doPost({ postData: { contents: 'not json' } }).text);
check('bad json handled', r.ok === false && r.error === 'bad_json', JSON.stringify(r));
r = post({ action: 'nope', idToken: 'good' });
check('unknown action', r.ok === false && r.error === 'unknown_action', JSON.stringify(r));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
