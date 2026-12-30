// 허용된 폴더 안에서만 움직이는 파일 작업. 삭제는 보관함으로 옮기고, 덮어쓰지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const MAX_READ = 30 * 1024 * 1024;
const CATS = {
  이미지: 'jpg jpeg png gif webp bmp svg heic tif tiff ico', 문서: 'pdf doc docx hwp hwpx txt md rtf ppt pptx odt epub',
  엑셀: 'xls xlsx xlsm csv tsv', 영상: 'mp4 mov avi mkv wmv webm', 음악: 'mp3 wav m4a flac ogg aac',
  압축: 'zip 7z rar tar gz alz egg', 설치파일: 'exe msi dmg pkg apk iso', 코드: 'js mjs ts py html css json xml sh bat ps1 gs',
};
const EXT_CAT = Object.fromEntries(Object.entries(CATS).flatMap(([c, l]) => l.split(' ').map(e => [e, c])));
const EXECUTABLE = /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|jse?|wsf|hta|lnk|url|reg|jar|sh|command|app|desktop|msc|cpl|pif)$/i;
export const isExecutable = p => EXECUTABLE.test(p);

export class Files {
  constructor(store) { this.store = store; this.trashDir = path.join(store.home, 'trash'); }
  get folders() { return this.store.config.folders; }
  get work() { return this.folders.작업폴더; }

  /* 실제 경로(심볼릭 링크 해석)가 허용 폴더 안인지 확인한다 */
  guard(p) {
    let cur = path.resolve(p); const tail = [];
    while (!fs.existsSync(cur)) { const up = path.dirname(cur); if (up === cur) break; tail.unshift(path.basename(cur)); cur = up; }
    const real = path.join(fs.realpathSync(cur), ...tail);
    for (const r of Object.values(this.folders)) {
      let root = path.resolve(r); if (fs.existsSync(root)) root = fs.realpathSync(root);
      const rel = path.relative(root, real);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      if (rel.split(path.sep).some(s => s.startsWith('.'))) throw new Error(`숨김 파일·폴더는 다루지 않아요: ${p}`);
      return real;
    }
    throw new Error(`허용한 폴더 밖이에요: ${p}\n(⚙️ 설정에서 폴더를 추가할 수 있어요)`);
  }
  isRoot(p) { return Object.values(this.folders).some(r => fs.existsSync(r) && fs.realpathSync(r) === p); }

  /* '다운로드/a.txt' · 'a.txt' · 절대경로 → 실제 경로. mustExist 면 허용 폴더에서 같은 이름을 찾아 준다 */
  resolve(name, mustExist = false) {
    name = String(name || '').trim();
    if (!name) throw new Error('파일 이름이 비어 있어요.');
    if (path.isAbsolute(name)) { const p = this.guard(name); if (mustExist && !fs.existsSync(p)) throw new Error(`파일이 없어요: ${name}`); return p; }
    const [head, ...rest] = name.split(/[\\/]/);
    const alias = [head, head.replace(/\s/g, ''), head.replace(/\s*폴더$/, '')].filter(k => Object.hasOwn(this.folders, k)).map(k => this.folders[k])[0];
    if (alias) { const p = this.guard(path.join(alias, ...rest)); if (mustExist && !fs.existsSync(p)) throw new Error(`없어요: ${name}`); return p; }
    const inWork = this.guard(path.join(this.work, name));
    if (!mustExist || fs.existsSync(inWork)) return inWork;
    const want = path.basename(name).normalize('NFC').toLowerCase();
    const hits = this.walk(null, f => path.basename(f).normalize('NFC').toLowerCase() === want, 6);
    if (hits.length === 1) return this.guard(hits[0]);
    if (!hits.length) throw new Error(`파일을 못 찾았어요: ${name}`);
    throw new Error(`같은 이름이 여러 개예요. 전체 경로로 적어 주세요:\n${hits.join('\n')}`);
  }

  walk(dir, test, limit = 100) {
    const out = [], seen = new Set(); let count = 0;
    const go = (d, depth) => {
      if (depth > 8 || out.length >= limit || count > 60000 || seen.has(d)) return;
      seen.add(d);
      let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        if (out.length >= limit) return;
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.isSymbolicLink()) continue;
        count++;
        const p = path.join(d, e.name);
        if (e.isDirectory()) go(p, depth + 1); else if (test(p)) out.push(p);
      }
    };
    for (const d of dir ? [dir] : Object.values(this.folders)) go(d, 0);
    return out;
  }

  list(where) {
    const d = this.resolve(where, true);
    const rows = fs.readdirSync(d, { withFileTypes: true }).filter(e => !e.name.startsWith('.') && e.name !== 'desktop.ini').map(e => {
      let s = null; try { s = fs.statSync(path.join(d, e.name)); } catch { /* 끊어진 링크 */ }
      return { name: e.name, dir: !!s?.isDirectory(), size: s?.size || 0, t: s?.mtimeMs || 0 };
    }).sort((a, b) => b.dir - a.dir || b.t - a.t);
    const more = rows.length > 100 ? `\n… 외 ${rows.length - 100}개` : '';
    return `${d} · ${rows.length}개\n` + rows.slice(0, 100).map(r => r.dir ? `📁 ${r.name}` : `📄 ${r.name}  (${size(r.size)}, ${new Date(r.t).toLocaleDateString('ko-KR')})`).join('\n') + more;
  }
  find(q, where) {
    const words = q.normalize('NFC').toLowerCase().split(/\s+/);
    const hits = this.walk(where ? this.resolve(where, true) : null, p => { const n = path.basename(p).normalize('NFC').toLowerCase(); return words.every(w => n.includes(w)); });
    return hits.length ? `${hits.length}개 찾았어요\n${hits.join('\n')}` : `'${q}' 이름의 파일이 없어요.`;
  }
  grep(q, where) {
    const hits = this.walk(where ? this.resolve(where, true) : null, p => {
      if (!/\.(txt|md|csv|tsv|json|html?|xml|log|xlsx|docx)$/i.test(p)) return false;
      try { return fs.statSync(p).size < 5e6 && this.text(p).toLowerCase().includes(q.toLowerCase()); } catch { return false; }
    }, 50);
    return hits.length ? `'${q}' 내용이 있는 파일 ${hits.length}개\n${hits.join('\n')}` : `'${q}' 내용이 있는 파일이 없어요.`;
  }
  text(p) {
    if (fs.statSync(p).size > MAX_READ) throw new Error('30MB보다 큰 파일은 읽지 않아요.');
    const b = fs.readFileSync(p);
    if (/\.xls[xm]$/i.test(p)) return xlsxText(b);
    if (/\.docx$/i.test(p)) return docxText(b);
    if (b.subarray(0, 4000).includes(0)) throw new Error(`글자로 읽을 수 없는 파일이에요: ${path.basename(p)} ('열어줘'로 열 수 있어요)`);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
    catch { return new TextDecoder('euc-kr').decode(b); }        // 옛 한글 CSV·TXT
  }
  readFile(name) { return this.text(this.resolve(name, true)); }

  write(name, text, append) {
    const p = this.resolve(name); fs.mkdirSync(path.dirname(p), { recursive: true });
    if (append) { fs.appendFileSync(p, (fs.existsSync(p) && fs.statSync(p).size ? '\n' : '') + text); return { out: `추가했어요: ${p}`, undo: [] }; }
    const undo = [];
    if (fs.existsSync(p)) undo.push(...this.trash(p).undo);      // 기존 내용은 보관함에
    fs.writeFileSync(p, (/\.csv$/i.test(p) ? '\ufeff' : '') + text);   // BOM: 엑셀에서 한글 유지
    return { out: `저장했어요: ${p}`, undo: undo.length ? [{ drop: p }, ...undo] : [{ drop: p }] };
  }
  mkdir(name) { const p = this.resolve(name); fs.mkdirSync(p, { recursive: true }); return `폴더를 만들었어요: ${p}`; }

  dest(src, to) {
    let p = this.resolve(to);
    if (Object.hasOwn(this.folders, to) || (fs.existsSync(p) && fs.statSync(p).isDirectory()) || !path.extname(p)) p = path.join(p, path.basename(src));
    return this.guard(p);
  }
  move(from, to) {
    const s = this.resolve(from, true); if (this.isRoot(s)) throw new Error('기본 폴더 자체는 옮기지 않아요.');
    const d = free(this.dest(s, to)); mv(s, d);
    return { out: `옮겼어요: ${s} → ${d}`, undo: [{ from: d, to: s }] };
  }
  rename(from, to) {
    if (/[\\/]/.test(to)) throw new Error('새 이름에는 / 를 쓸 수 없어요.');
    const s = this.resolve(from, true); if (this.isRoot(s)) throw new Error('기본 폴더 이름은 바꾸지 않아요.');
    const d = free(this.guard(path.join(path.dirname(s), path.extname(to) ? to : to + path.extname(s)))); mv(s, d);
    return { out: `이름을 바꿨어요: ${path.basename(d)}`, undo: [{ from: d, to: s }] };
  }
  copy(from, to) {
    const s = this.resolve(from, true), d = free(this.dest(s, to));
    fs.mkdirSync(path.dirname(d), { recursive: true }); fs.cpSync(s, d, { recursive: true, errorOnExist: true, force: false });
    return { out: `복사했어요: ${d}`, undo: [{ drop: d }] };
  }
  trash(name) {
    const s = this.resolve(name, true); if (this.isRoot(s)) throw new Error('기본 폴더 자체는 지우지 않아요.');
    fs.mkdirSync(this.trashDir, { recursive: true });
    const d = free(path.join(this.trashDir, `${Date.now()}-${path.basename(s)}`)); mv(s, d);
    return { out: `보관함으로 치웠어요: ${path.basename(s)} ('되돌려'로 복구)`, undo: [{ from: d, to: s }] };
  }
  organize(where) {
    const d = this.resolve(where, true), undo = [], sum = {};
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isFile() || e.name.startsWith('.') || /\.(crdownload|part|tmp|lnk|url|ini)$/i.test(e.name)) continue;
      const cat = EXT_CAT[path.extname(e.name).slice(1).toLowerCase()] || '기타';
      const s = path.join(d, e.name), t = free(path.join(d, cat, e.name));
      try { mv(s, t); } catch { sum['사용 중이라 건너뜀'] = (sum['사용 중이라 건너뜀'] || 0) + 1; continue; }
      undo.unshift({ from: t, to: s }); sum[cat] = (sum[cat] || 0) + 1;
    }
    const parts = Object.entries(sum).map(([k, n]) => `${k} ${n}개`);
    return { out: parts.length ? `정리했어요: ${parts.join(', ')}` : '정리할 파일이 없어요.', undo };
  }
  undo(list) {
    let n = 0; const fail = [];
    for (const u of list) {
      try {
        if (u.drop) { if (fs.existsSync(u.drop)) { fs.mkdirSync(this.trashDir, { recursive: true }); mv(u.drop, free(path.join(this.trashDir, `${Date.now()}-${path.basename(u.drop)}`))); n++; } }
        else { mv(u.from, free(u.to)); n++; }
      } catch (e) { fail.push(`${path.basename(u.to || u.drop)}: ${e.message}`); }
    }
    return `${n}건 되돌렸어요.` + (fail.length ? `\n되돌리지 못한 것:\n${fail.join('\n')}` : '');
  }
  open(name) { const p = this.resolve(name, true); openWithOS(p); return `열었어요: ${p}`; }
}

export function openWithOS(target) {
  const isUrl = /^https?:/.test(target);
  const [cmd, args] = process.platform === 'win32'
    ? (isUrl ? ['rundll32.exe', ['url.dll,FileProtocolHandler', target]] : ['powershell.exe', ['-NoProfile', '-Command', 'Invoke-Item -LiteralPath $env:AGENTON_OPEN']])
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', [target]];
  const c = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true, env: { ...process.env, AGENTON_OPEN: target } });
  c.on('error', () => {}); c.unref();
}
const size = n => n < 1024 ? `${n}B` : n < 1048576 ? `${(n / 1024).toFixed(0)}KB` : `${(n / 1048576).toFixed(1)}MB`;
function free(p) { if (!fs.existsSync(p)) return p; const x = path.extname(p), b = p.slice(0, p.length - x.length); for (let i = 2; ; i++) if (!fs.existsSync(`${b} (${i})${x}`)) return `${b} (${i})${x}`; }
function mv(s, d) {
  fs.mkdirSync(path.dirname(d), { recursive: true });
  try { fs.renameSync(s, d); }
  catch (e) { if (e.code !== 'EXDEV') throw e; fs.cpSync(s, d, { recursive: true }); fs.rmSync(s, { recursive: true }); }
}

/* ---- 엑셀·워드(zip) 글자만 꺼내기 ---- */
function unzip(b, want) {
  let e = b.length - 22; while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('파일이 깨졌거나 암호가 걸려 있어요.');
  let p = b.readUInt32LE(e + 16); const n = b.readUInt16LE(e + 10), out = {};
  for (let i = 0; i < n; i++) {
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nl);
    if (want.test(name)) {
      const s = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(s, s + csize);
      out[name] = (method ? zlib.inflateRawSync(raw, { maxOutputLength: 80e6 }) : raw).toString('utf8');
    }
    p += 46 + nl + xl + cl;
  }
  return out;
}
const unx = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const runs = s => [...s.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<(?:w:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:w:)?t>/g)].map(m => unx(m[1])).join('');
function docxText(b) {
  const x = unzip(b, /^word\/document\.xml$/)['word/document.xml'] || '';
  return x.split('</w:p>').map(runs).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
function xlsxText(b) {
  const z = unzip(b, /^xl\/(sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/);
  const ss = [...(z['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => runs(m[1]));
  const keys = Object.keys(z).filter(k => k.includes('worksheets/')).sort((a, c) => parseInt(a.match(/\d+/)) - parseInt(c.match(/\d+/)));
  return keys.map((k, i) => {
    const rows = [...z[k].matchAll(/<row[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)].map(r => {
      const cells = [];
      for (const c of (r[1] || '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = (c[1].match(/r="([A-Z]+)/)?.[1] || 'A').split('').reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
        const v = (c[2] || '').match(/<v>([\s\S]*?)<\/v>/)?.[1];
        cells[col] = /t="s"/.test(c[1]) ? ss[+v] ?? '' : /t="inlineStr"/.test(c[1]) ? runs(c[2] || '') : unx(v || '');
      }
      return Array.from(cells, x => x ?? '').join('\t');
    });
    return (keys.length > 1 ? `[시트 ${i + 1}]\n` : '') + rows.join('\n');
  }).join('\n\n');
}
