import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../lib/rules.mjs';
import { readOrder } from '../lib/office.mjs';
const sig = t => parse(t)?.map(s => [s.a, s.p, s.t, s.v].filter(x => x !== undefined && x !== '').join('|')) ?? null;
const N = q => 'goto|https://search.naver.com/search.naver?query=' + encodeURIComponent(q);
const cases = {
  '네이버 열어줘': ['goto|https://www.naver.com'],
  '유튜브 켜줘': ['goto|https://www.youtube.com'],
  '구글에서 제주 날씨 검색해줘': ['goto|https://www.google.com/search?q=' + encodeURIComponent('제주 날씨')],
  '제주 날씨 검색해줘': [N('제주 날씨')],
  'example.com 접속해줘': ['goto|example.com'],
  'https://a.com/b?c=1 열어줘': ['goto|https://a.com/b?c=1'],
  '로그인 버튼 눌러줘': ['click|로그인'], '로그인 클릭': ['click|로그인'],
  '검색창에 "커피 원두" 입력하고 엔터': ['type|검색|커피 원두', 'press|Enter'],
  '제목 칸에 안녕하세요 입력해줘': ['type|제목|안녕하세요'],
  '페이지 읽어줘': ['read'], '화면 캡처해줘': ['shot'], '뒤로 가줘': ['back'], '3초 기다려': ['wait|3'], '아래로 스크롤': ['scroll|down'],
  '표를 가격.csv로 저장해줘': ['table', 'write|가격.csv|$last'],
  '네이버에서 환율 검색하고 페이지 읽고 결과를 환율.txt에 저장해줘': [N('환율'), 'read', 'write|환율.txt|$last'],
  '다운로드 폴더 보여줘': ['list|다운로드'], '바탕 화면 목록': ['list|바탕화면'], '다운로드 폴더 정리해줘': ['organize|다운로드'], '다운로드 폴더 열어줘': ['open|다운로드'],
  '문서에서 보고서 찾아줘': ['find|문서|보고서'], '보고서 파일 찾아줘': ['find|보고서'], '문서 폴더에서 계약 내용이 들어있는 파일 찾아줘': ['grep|문서|계약'],
  'weekly.xlsx 읽어줘': ['readFile|weekly.xlsx'], '위클리 보고서.xlsx 열어줘': ['open|위클리 보고서.xlsx'],
  'a.txt를 문서로 이동해줘': ['move|a.txt|문서'], 'a.txt를 바탕화면 폴더로 복사해줘': ['copy|a.txt|바탕화면'],
  'a.txt 삭제해줘': ['trash|a.txt'], '메모.txt에 "우유 사기" 추가해줘': ['append|메모.txt|우유 사기'],
  'a.txt 이름을 b.txt로 바꿔줘': ['rename|a.txt|b.txt'], '12월 폴더 만들어줘': ['mkdir|12월'],
  'a.png 첨부해줘': ['upload|a.png'], '2번 탭': ['tab|2'],
  '네이버 메일 열어줘': ['goto|https://mail.naver.com'],
  '네이버 열고 로그인 눌러줘': ['goto|https://www.naver.com', 'click|로그인'],
  '메일을 읽고 요약해줘': null, '가장 싼 상품 골라서 눌러줘': null, '오늘 기분 어때?': null,
};
for (const [t, want] of Object.entries(cases)) test(t, () => assert.deepEqual(sig(t), want));
test('비서실 지시 읽기', () => {
  assert.deepEqual(readOrder('@에이전트온 [#W1A2B3-1] 다운로드 폴더 보여줘\n↳ 앞 단계 결과 [#W1-0]: x\n— 답장에 [#W1A2B3-1]를 꼭 붙여 주세요.'), { tag: 'W1A2B3-1', body: '다운로드 폴더 보여줘' });
  assert.equal(readOrder('@이브 안녕'), null); assert.equal(readOrder('@에이전트온'), null);
});
