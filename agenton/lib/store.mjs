// 설정·레시피·예약·기록을 ~/.agenton 에 JSON 으로 보관한다. 저장소(공개)에는 아무것도 남기지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const HOME = process.env.AGENTON_HOME || path.join(os.homedir(), '.agenton');

/* 윈도우는 바탕화면·문서가 OneDrive 로 옮겨져 있는 일이 많아 시스템에 직접 묻는다 */
function knownFolders() {
  const h = os.homedir();
  const out = { 바탕화면: path.join(h, 'Desktop'), 문서: path.join(h, 'Documents'), 다운로드: path.join(h, 'Downloads') };
  if (process.platform !== 'win32') return out;
  try {
    const ps = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' +
      '[Environment]::GetFolderPath("Desktop");[Environment]::GetFolderPath("MyDocuments");' +
      '(New-Object -ComObject Shell.Application).NameSpace("shell:Downloads").Self.Path';
    const [d, m, w] = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 20000, windowsHide: true })
      .split(/\r?\n/).map(s => s.trim());
    if (d) out.바탕화면 = d;
    if (m) out.문서 = m;
    if (w) out.다운로드 = w;
  } catch { /* 기본 경로 사용 */ }
  return out;
}

export class Store {
  constructor(home = HOME) {
    this.home = home;
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    this.config = this.read('config.json', null);
    if (!this.config) {
      this.config = {
        port: 7799,
        key: crypto.randomBytes(24).toString('hex'),
        folders: { ...knownFolders(), 작업폴더: path.join(os.homedir(), 'AgentON') },
        browser: { mode: 'own', path: '' },               // own = 전용 크롬 · mine = 평소 쓰는 크롬
        ai: { provider: 'none', model: '', key: '', dailyTokens: 30000 },
        office: { on: false, email: 'agenton@pickle-office.local', refresh: '', auto: false, owners: ['@이광호', '@대장님'], lastTs: 0 },
      };
      this.saveConfig();
    }
    this.recipes = this.read('recipes.json', {});     // 이름 → {steps, trusted, ts}
    this.learned = this.read('learned.json', {});     // 정규화한 문장 → {steps, answer}
    this.schedules = this.read('schedules.json', []);
    this.usage = this.read('usage.json', { day: '', tokens: 0, total: 0, freeRuns: 0, aiRuns: 0 });
    this.history = this.read('history.json', []);
  }
  read(name, dflt) {
    const f = path.join(this.home, name);
    if (!fs.existsSync(f)) return dflt;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
    catch { fs.renameSync(f, `${f}.broken-${Date.now()}`); return dflt; }   // 깨진 파일은 지우지 않고 옆에 둔다
  }
  write(name, v) {
    const f = path.join(this.home, name);
    fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
  }
  saveConfig() { this.write('config.json', this.config); }
  saveRecipes() { this.write('recipes.json', this.recipes); }
  saveLearned() { this.write('learned.json', this.learned); }
  saveSchedules() { this.write('schedules.json', this.schedules); }
  saveHistory() { this.history = this.history.slice(-100); this.write('history.json', this.history); }
  today() { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
  tokensToday() { return this.usage.day === this.today() ? this.usage.tokens : 0; }
  addTokens(n) {
    this.usage.tokens = this.tokensToday() + n; this.usage.day = this.today(); this.usage.total += n;
    this.write('usage.json', this.usage);
  }
  countRun(ai) { this.usage[ai ? 'aiRuns' : 'freeRuns']++; this.write('usage.json', this.usage); }
}
