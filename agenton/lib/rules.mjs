// 한국어 지시 → 실행 단계. AI 를 부르지 않는 규칙 해석기(토큰 0).
export const SITES = {
  네이버: 'https://www.naver.com', 구글: 'https://www.google.com', 다음: 'https://www.daum.net', 유튜브: 'https://www.youtube.com',
  네이버메일: 'https://mail.naver.com', 지메일: 'https://mail.google.com', 네이버블로그: 'https://blog.naver.com', 네이버카페: 'https://cafe.naver.com',
  네이버캘린더: 'https://calendar.naver.com', 구글캘린더: 'https://calendar.google.com', 구글드라이브: 'https://drive.google.com',
  쿠팡: 'https://www.coupang.com', 스마트스토어: 'https://sell.smartstore.naver.com', 인스타그램: 'https://www.instagram.com', 인스타: 'https://www.instagram.com',
  페이스북: 'https://www.facebook.com', 스레드: 'https://www.threads.net', 카카오맵: 'https://map.kakao.com', 네이버지도: 'https://map.naver.com',
  비서실: 'https://infoattack52-gif.github.io/pickle-office/',
};
const SEARCH = {
  네이버: 'https://search.naver.com/search.naver?query=', 구글: 'https://www.google.com/search?q=', 유튜브: 'https://www.youtube.com/results?search_query=',
  다음: 'https://search.daum.net/search?q=', 쿠팡: 'https://www.coupang.com/np/search?q=', 네이버지도: 'https://map.naver.com/p/search/', 카카오맵: 'https://map.kakao.com/?q=',
};
const EXT = /\.(txt|md|csv|tsv|json|log|xml|html?|xlsx?|xlsm|docx?|pptx?|pdf|hwpx?|jpe?g|png|gif|webp|bmp|svg|heic|zip|7z|rar|mp[34]|mov|avi|mkv|wav|m4a|exe|msi|bat|py|js|mjs|gs|ps1|sh)$/i;
const FOLDER = String.raw`(?:(다운로드|바탕\s?화면|문서|작업\s?폴더)(?:\s*폴더)?|((?:[A-Za-z]:[\\/]|\/)[^"]*?)|(.+?)\s*폴더)`;
const fold = m => (m[1] ? m[1].replace(/\s/g, '') : m[2] || m[3]).trim();
const unq = s => String(s || '').trim().replace(/^["'“‘「](.*)["'”’」]$/s, '$1').trim();
const isFile = s => EXT.test(unq(s));

/* 순서가 우선순위다 — 파일(확장자·폴더 이름)이 화면 조작보다 먼저 */
const RULES = [
  // ---- 파일 ----
  [/^(?:방금\s*)?(?:결과|내용|그걸|이걸|이\s*내용|이거)(?:를|을)?\s*(.+?)(?:으로|로|에)\s*(저장|추가|기록)/, m => isFile(m[1]) && { a: m[2] === '저장' ? 'write' : 'append', p: unq(m[1]), v: '$last' }],
  [/^(?:페이지\s*)?표(?:를|을)?\s*(.+?)(?:으로|로|에)\s*저장/, m => isFile(m[1]) && [{ a: 'table' }, { a: 'write', p: unq(m[1]), v: '$last' }]],
  [/^(.+?)\s*(?:파일)?에\s+(.+?)\s*(?:을|를|라고|이라고)?\s*(저장|추가|기록|적어|써)/s, m => isFile(m[1]) && { a: m[3] === '저장' ? 'write' : 'append', p: unq(m[1]), v: unq(m[2]) }],
  [/^(.+?)\s*(?:파일)?(?:을|를)?\s*(?:(.+?)\s*(?:칸|란)?에\s*)?(?:업로드|첨부)/, m => isFile(m[1]) && { a: 'upload', p: unq(m[1]), t: unq(m[2]) }],
  [/^(.+?)\s*(?:파일|폴더)?(?:을|를|의)?\s*이름(?:을|를)?\s*(.+?)\s*(?:으로|로)\s*(?:바꾸|바꿔|변경)/, m => ({ a: 'rename', p: unq(m[1]), v: unq(m[2]) })],
  [/^(.+?)\s*(?:파일|폴더)?(?:을|를)\s*(.+?)(?:\s*폴더)?\s*(?:으로|로|에)\s*(이동|옮기|옮겨|복사)/, m => ({ a: m[3] === '복사' ? 'copy' : 'move', p: unq(m[1]), v: unq(m[2]).replace(/\s*폴더$/, '').replace(/^바탕\s화면$/, '바탕화면') })],
  [/^(.+?)\s*(파일|폴더)?(?:을|를)?\s*(?:삭제|지우|지워|버리|버려)/, m => (isFile(m[1]) || m[2]) && { a: 'trash', p: unq(m[1]) }],
  [new RegExp(`^${FOLDER}(?:를|을)?\\s*(?:종류별로\\s*|깔끔하게\\s*)?정리`), m => ({ a: 'organize', p: fold(m) })],
  [new RegExp(`^${FOLDER}(?:를|을)?\\s*(?:만들|만들어|생성)`), m => (m[2] || m[3]) && { a: 'mkdir', p: fold(m) }],
  [new RegExp(`^${FOLDER}(?:에서|안에서|에)\\s*(.+?)(?:이|가)?\\s*(?:라는\\s*)?(?:내용(?:이|을)?\\s*)?(?:들어\\s?있는|적힌|포함된|있는)\\s*(?:파일|문서)?(?:을|를)?\\s*(?:찾|검색)`), m => ({ a: 'grep', v: unq(m[4]), p: fold(m) })],
  [new RegExp(`^${FOLDER}(?:에서|안에서|에)\\s*(.+?)\\s*(?:파일)?(?:을|를)?\\s*(?:찾|검색)`), m => ({ a: 'find', v: unq(m[4]), p: fold(m) })],
  [new RegExp(`^${FOLDER}(?:를|을|의|에)?\\s*(?:있는\\s*)?(?:파일\\s*)?(?:목록|리스트|뭐\\s*있|보여|보기|보고)`), m => ({ a: 'list', p: fold(m) })],
  [new RegExp(`^${FOLDER}(?:를|을)?\\s*(?:열)`), m => ({ a: 'open', p: fold(m) })],
  [/^(?:내\s*)?(?:컴퓨터|피씨|pc)에서\s*(.+?)\s*(?:파일)?(?:을|를)?\s*(?:찾|검색)/i, m => ({ a: 'find', v: unq(m[1]) })],
  [/^(.+?)\s*파일(?:을|를)?\s*찾/, m => ({ a: 'find', v: unq(m[1]) })],
  [/^(.+?)\s*(?:파일)?(?:을|를)?\s*(?:내용\s*)?(?:읽|보여)/, m => isFile(m[1]) && { a: 'readFile', p: unq(m[1]) }],
  [/^(.+?)\s*(?:파일)?(?:을|를)?\s*(?:열|실행)/, m => isFile(m[1]) && !/^https?:/i.test(m[1]) && { a: 'open', p: unq(m[1]) }],
  // ---- 브라우저 ----
  [/^((?:https?:\/\/)\S+?|(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?]\S*?)?)(?:\s*(?:사이트|페이지|주소))?(?:를|을|에|로|으로)?(?:\s+|$)(?:접속|열|이동|들어가|가|가기)?/i, m => !isFile(m[1].replace(/^https?:.*/, '')) && { a: 'goto', t: m[1] }],
  [/^(.+?)(?:에서|에)\s*(.+?)\s*(?:을|를)?\s*(?:검색|찾)/, m => { const s = unq(m[1]).replace(/\s/g, ''); return SEARCH[s] && { a: 'goto', t: SEARCH[s] + encodeURIComponent(unq(m[2])) }; }],
  [/^(.+?)(?:을|를|에|으로|로)?\s*(?:접속|열|켜|들어가|이동|가\s*$)/, m => { const s = SITES[unq(m[1]).replace(/\s|사이트|홈페이지/g, '')]; return s && { a: 'goto', t: s }; }],
  [/^(?:현재\s*|지금\s*|이\s*)?(?:페이지|화면|본문|글|탭)(?:를|을)?\s*(?:내용\s*)?(?:읽|가져|추출|긁)/, () => ({ a: 'read' })],
  [/^(?:현재\s*|지금\s*|이\s*)?(?:화면|페이지)?(?:을|를)?\s*(?:캡처|캡쳐|스크린샷)/, () => ({ a: 'shot' })],
  [/^(?:키보드\s*)?(엔터|탭|esc)\s*(?:키)?(?:를|을)?\s*(?:누르|눌러|치|쳐|입력)?$/i, m => ({ a: 'press', t: { 엔터: 'Enter', 탭: 'Tab', esc: 'Escape' }[m[1].toLowerCase()] })],
  [/^(?:화면(?:을)?\s*)?(위|아래)(?:로)?\s*(?:스크롤|내리|내려|올리|올려)/, m => ({ a: 'scroll', t: m[1] === '위' ? 'up' : 'down' })],
  [/^스크롤/, () => ({ a: 'scroll', t: 'down' })],
  [/^뒤로/, () => ({ a: 'back' })],
  [/^새로\s?고침/, () => ({ a: 'reload' })],
  [/^(\d+)\s*초\s*(?:만\s*|동안\s*)?(?:기다|대기|쉬)/, m => ({ a: 'wait', t: Math.min(+m[1], 300) })],
  [/^(?:브라우저\s*)?탭\s*(?:목록|보여)/, () => ({ a: 'tabs' })],
  [/^(\d+)\s*번\s*탭/, m => ({ a: 'tab', t: +m[1] })],
  [/^(.+?)\s*(?:칸|란|창)?에\s*(.+?)\s*(?:을|를|라고|이라고)?\s*(?:입력|타이핑|적어|적고|써|쓰|쳐|치)(?:.*?(엔터))?/s, m => ({ a: 'type', t: unq(m[1]), v: unq(m[2]), ...(m[3] ? { enter: true } : {}) })],
  [/^(.+?)(?:에서|를|을)\s*(.+?)\s*(?:을|를)?\s*(?:선택|고르|골라)/, m => ({ a: 'type', t: unq(m[1]), v: unq(m[2]) })],
  [/^(.+?)\s*(?:버튼|링크|메뉴)?\s*(?:을|를)?\s*(?:클릭|누르|눌러)/, m => ({ a: 'click', t: unq(m[1]) })],
  [/^(.+?)\s*(?:을|를)?\s*검색/, m => ({ a: 'goto', t: SEARCH.네이버 + encodeURIComponent(unq(m[1])) })],
];

/* 규칙이 뜻을 오해하기 쉬운 말 — 요약·판단·창작·조건은 규칙으로 처리하지 않는다 */
const THINK = /요약|정리해서|분석|비교|추천|번역|작성해|써\s*줘$|만약|중에서?\s*(가장|제일)|가장\s|제일\s|골라서|판단|왜\s|어떻게|각각|모두\s*(읽|열)|전부\s*(읽|열)/;

export function parseOne(line) {
  const s = line.trim().replace(/^(?:그리고|그다음|그 다음(?:에)?|다음에|이어서|그런 다음)\s+/, '').replace(/[.!~]+$/, '').trim();
  if (!s) return [];
  if (THINK.test(s.replace(/"[^"]*"|'[^']*'/g, ''))) return null;
  for (const [rx, fn] of RULES) { const m = rx.exec(s); const r = m && fn(m); if (r) return [].concat(r); }
  return null;
}
/* 전체 지시. 한 토막이라도 모르면 null — 반만 실행하지 않는다 */
export function parse(text) {
  const keep = [];
  let t = String(text).trim().replace(/"[^"]*"|“[^”]*”|'[^'\n]*'|https?:\/\/\S+/g, q => `\u0001${keep.push(q) - 1}\u0002`);
  t = t.replace(/\s*(?:→|=>|;)\s*/g, '\n').replace(/\s*,\s*(?=.*(?:줘|요|기|고|어|해)\s*$)/g, '\n')
    .replace(/(하고|열고|읽고|누르고|치고|적고|옮기고|찾고|바꾸고|가서|해서|열어서|읽어서|눌러서|한 (?:다음|뒤|후)에?|열어|눌러)\s+(?=\S)/g, (m, v, i, all) => /^\s*(줘|주세요|봐|주고)/.test(all.slice(i + m.length)) ? m : v + '\n')
    .replace(/(해|열어|읽어|눌러)\s*(?:주고|주세요\.|줘\.)\s+(?=\S)/g, '$1\n').replace(/\s+그리고\s+/g, '\n');
  const out = [];
  for (const line of t.split('\n')) {
    if (!line.trim()) continue;
    const r = parseOne(line.replace(/\u0001(\d+)\u0002/g, (_, i) => keep[i]).trim());
    if (!r) return null;
    out.push(...r);
  }
  return out.length ? out : null;
}
export const norm = s => String(s).normalize('NFC').toLowerCase().replace(/\s+/g, ' ').replace(/\s*(해\s*)?(줘|주세요|줄래)[.!?~]*$/, '').replace(/[.!?~]+$/, '').trim();
