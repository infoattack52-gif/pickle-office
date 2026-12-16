# 🧠 AX 전용 방 실시간 웹훅 — 서버 라우트 소스 (AI 라운드테이블 러버블 앱에 추가되는 파일 원본)

오피스맵의 `🧠 AX 전용 방`(rooms/ax/messages)이 새 질문을 저장한 직후
`POST https://ai-roundtable-studio.lovable.app/api/public/ax-office-hook` 을 호출하면
1~2초 안에 `@AX전문가`가 `rooms/ax/messages/r_<질문id>_ax_expert.json` 에 답한다.

| 파일 | 러버블 앱(AI 라운드테이블, `650ac5d5-116b-4b09-b8c0-b37da4f205f1`) 안 경로 |
| --- | --- |
| `ax-search.ts` | `src/lib/ai/ax-search.ts` — BM25 검색·답변 본문 생성(순수 함수) |
| `ax-office-hook.server.ts` | `src/lib/ai/ax-office-hook.server.ts` — 지식 DB 5분 캐시·RTDB 읽기/쓰기 |
| `ax-office-hook.ts` | `src/routes/api/public/ax-office-hook.ts` — 공개 라우트(CORS `*`) |

지식 DB 는 이 저장소의 `ax-data/ax-web-data.json` (GitHub raw) 에서 읽는다.
`ax-data/` 는 `python3 work/ax-expert/scripts/sync_web_data.py` 가 갱신한다(매일 09:30 자동 학습 뒤 실행).
