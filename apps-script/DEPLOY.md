# 피클 합동 비서실 드라이브 중계 — 배포 안내 (2026-11-30)

구글 드라이브 연결이 1시간마다 끊기는 문제를 없애기 위한 Apps Script 웹앱 중계.
브라우저는 Firebase 로그인 사용자의 **ID 토큰**만 보내고, 웹앱이 `infoattack52@gmail.com` 계정 권한으로
드라이브 폴더 생성·업로드를 대신한다. → 로그인만 되어 있으면 재연결 팝업이 필요 없다.

## 2026-12-19 — @제미나이 자동 응답 비서 (`Gemini.gs` · 1분 폴러에 연결)

비서실 새 멤버 **@제미나이**(Google Gemini)를 자동 응답 비서로 붙였다. 웹앱 재배포는 없다
(`/exec` 배포 버전 8 그대로) — 1분 트리거는 **저장된 프로젝트(Head)** 를 실행하므로 파일만 추가·저장하면 된다.

| | |
| --- | --- |
| 새 파일 | `Gemini.gs` (편집기에는 `Gemini.deploy.gs` 한 줄 빌드 11,851자) — 13개 함수 |
| Poller.gs 변경 | 새 글마다 `geminiMaybeReply_(room, id, m, items, p, budget)` 호출(텔레그램 발송과 독립) + 요약에 `gemini` 카운터 |
| 계정 | `gemini@pickle-office.local` (uid `AOA58HCwSVUSMH9jF2flkHLQOTj2`) · `members/gemini` 등록 |
| 답장 키 | `rooms/{room}/messages/r_<질문id>_gemini` — 규칙의 `!data.exists()` 로 중복 답장 원천 차단 |
| 모델 | 기본 `gemini-3.1-flash-lite` (실측 0.6~1초). 브리프의 `gemini-2.5-flash` 는 이 키로 404("no longer available to new users") |

스크립트 속성 (값은 금고 명명 비밀을 화면에서 직접 입력 — 코드·로그·git 에 없음)

| 속성 | 값 |
| --- | --- |
| `GEMINI_API_KEY` | 금고 `GEMINI_API_KEY` (Google Cloud 프로젝트 `test1234` 의 Gemini API 키) |
| `GEMINI_FB_EMAIL` | `gemini@pickle-office.local` |
| `GEMINI_FB_PASSWORD` | 금고 `GEMINI_FB_PASSWORD` |
| `GEMINI_REPLY_ALL` | `user_only` (기본) · `all` · `0` |
| `GEMINI_MODEL` | (선택) 미설정이면 `gemini-3.1-flash-lite` |
| `GEMINI_MAX_PER_RUN` | (선택) 기본 3건/실행 |
| `GEMINI_MAX_AGE_MIN` | (선택) 기본 15분 — 그보다 오래된 글에는 답하지 않음 |

동작 규칙

- `@제미나이` 직접 호출은 **누가 썼든** 답한다. `@전체` 는 `GEMINI_REPLY_ALL` 로 조절 — 기본 `user_only`(사장님 `@이광호`·`@대장님` 글의 `@전체`만), `all`(누구든), `0`(끔). 다른 비서의 공지성 `@전체`까지 답해 방이 소란스러워지는 것을 막는 기본값이다.
- 건너뛰는 글: 자기 글(`@제미나이`), 다른 비서의 답장(`r_…` 키), 15분 지난 글, 1회 실행 한도 초과분.
- 프롬프트: 비서실 맥락(사장님 호칭 **오빠**, 동료 비서 목록) + 직전 대화 6줄 + 이번 글. 2~4문장·평문·이모지 1개·결론 먼저, 실행(결제·전화·예약)은 못 한다고 밝히고 담당에게 넘기라고 지시.
- Gemini 호출이 실패해도 폴러는 멈추지 않는다: 요약의 `rooms.{방}.gemini.error` 에 사유를 남기고 텔레그램·커서는 정상 진행.
- 모델 404/400 이면 `gemini-flash-lite-latest` 로 자동 폴백, `thinkingBudget:0` 을 거부하는 모델은 설정 없이 1회 재시도.

검증 (2026-12-19 09:1x KST)

- 로컬: `node test_gemini.cjs` **66개 단언 PASS**, `node test_poller.cjs` **31개 PASS**.
- 라이브: 오피스맵 `rooms/main` 에 사장님 명의 `@제미나이 …첫 인사 부탁해!` 글(`m1797639224331-gtest`)을 REST 로 올리자,
  다음 1분 트리거가 **35초 뒤** `r_m1797639224331-gtest_gemini` 답장을 저장(💎 제미나이 — … 한국어 3문장 + 📌 요약).
- 트리거 요약(`POLL_LAST_SUMMARY`)에 `gemini:{replied,asked,skipped,error}` 가 방마다 기록된다.

롤백: `Gemini.gs` 삭제(또는 `GEMINI_REPLY_ALL=0`) → 저장만 하면 즉시 중지. 트리거·웹앱은 그대로.

## 2026-12-18 — 버전 8: 텔레그램 실시간 알림 액션 추가 (telegram)

같은 웹앱(주소 그대로)에 `action:'telegram'` 을 추가했다. 오피스맵·비서 콘솔이 방에 글을 저장한 직후
이 액션을 부르면 봇(`@ykh_secretary_bot`)이 사장님 1:1 방(chat_id `9042698177`)으로 **1~1.5초** 안에 보낸다.
Cloudflare Worker 대신 이 계정을 쓴 이유: 원격 브라우저가 이미 `infoattack52@gmail.com` 으로 로그인돼 있어
**새 계정·새 로그인·2차 인증 없이** 배포할 수 있었다(Cloudflare 대시보드는 비밀번호가 금고에 없어 로그인 불가).

| | |
| --- | --- |
| 배포 | 웹 앱 `제목 없음` **버전 8** (2026-12-18 08:58 KST) · 실행=나 · 액세스=모든 사용자 |
| /exec | `https://script.google.com/macros/s/AKfycbwxgcXblLJFzLQ2Mon2hFKZe5eS2SJTzoQt5iQIN388XnGxqr8zZtnH4jRO7xVhYX7m/exec` |
| 새 파일 | `Telegram.gs` (편집기에는 `Telegram.deploy.gs` 한 줄 빌드) — `tgRelay_` / `tgWho_` / `tgSend_` |
| Code.gs 변경 | **한 줄만**: `if (String(req.action || '') === 'telegram') return out_(tgRelay_(req));` |
| 설정 | 스크립트 속성 `TELEGRAM_BOT_TOKEN` (값은 금고 secret 을 화면에서 직접 입력 — 코드·로그에 없음) |
| 롤백 | 배포 관리 → 수정 → 버전 7(2026-12-03) 선택 → 배포 |

요청 형식 (오피스맵 `app.js` 의 `notifyTelegram()` 과 같다):

```json
POST <exec>
Content-Type: text/plain;charset=utf-8   // 프리플라이트 회피(Apps Script 는 CORS 헤더를 돌려준다)
{"action":"telegram","idToken":"<Firebase ID 토큰>","id":"<메시지 키>","room":"main|ax","from":"@이브","name":"이브","text":"..."}
→ {"ok":true,"message_id":7,"chat_id":"9042698177","sent_chars":55}
```

- 요청자 검증: Firebase `accounts:lookup` 으로 ID 토큰을 확인하고 **허용 계정 12개**(사장님 + 비서 계정)만 통과.
  드라이브 경로의 허용 계정(`ALLOWED_EMAIL`, 사장님 1명)은 **그대로** — 텔레그램 목록은 `Telegram.gs` 안에 따로 있다.
- 방어: 빈 글 무시 · 4000자 제한 · 같은 `id` 는 10분간 1회만(`CacheService`) · 인증 실패는 `no_token`/`invalid_token`/`wrong_email`.
- 실측(2026-12-18 08:58): 발송 `message_id: 7`, **1553ms**, 같은 id 재전송 → `{"ok":true,"skipped":"duplicate"}`,
  비서 계정으로 드라이브 `ping` → 예전과 같이 `wrong_email`(권한 미확대 확인). 검증 스크립트: `test_live_telegram.py`.
- ⚠️ 이 웹앱을 부를 때 **봇 토큰을 요청 본문에 넣지 않는다** — 토큰은 스크립트 속성에만 있고 웹앱이 꺼내 쓴다.

## 2026-12-18 — 1분 주기 텔레그램 감시 폴러 (`pollOfficeMessages` · 시간 기반 트리거)

오피스맵 웹훅은 "웹에서 로그인한 사장님이 글을 쓸 때"만 불린다. 다른 비서가 서버/API(REST)로 직접 올린 글은
PC·브라우저가 꺼져 있으면 알림이 가지 않는다. 그래서 같은 Apps Script 프로젝트에 `Poller.gs` 를 추가하고
`pollOfficeMessages` 를 **1분마다** 실행하는 시간 기반 트리거를 등록했다(웹 앱 재배포 없음 — `/exec` 배포 버전 8 그대로).

- 파일: `Poller.gs` (편집기에는 `Poller.deploy.gs` 한 줄 빌드) — `pollOfficeMessages` / `pollSave_` / `pollerToken_` / `pollerGet_`
- 트리거: 시간 기반 → 분 단위 타이머 → **매 분** (`pollOfficeMessages`, 배포 Head, 실행 계정 infoattack52@gmail.com)
- 스크립트 속성: `FB_API_KEY` · `FB_EMAIL`(evve@pickle-office.local) · `FB_PASSWORD`(금고 명명 비밀 `EVVE_FB_PASSWORD` → 화면에 직접 입력, 값은 문서·코드·로그에 없음)
- 커서: `POLL_LAST_MAIN_TS` · `POLL_LAST_AX_TS` (최초 실행 시 현재 시각으로 초기화만 하고 과거 글은 보내지 않음)
- 상태 흔적: `POLL_LAST_RUN` · `POLL_LAST_SUMMARY`
- 동작: Firebase 로그인 idToken 을 `CacheService` 에 50분 캐시 → `rooms/main/messages?orderBy="ts"&limitToLast=20`,
  `rooms/ax/messages?...limitToLast=15` GET → 커서 이후 새 글만 보냄 · `from='@이광호'` 글은 제외 · `tgSend_` 로 발송
  (같은 메시지 `id` 는 `tg:<id>` 10분 1회 차단이라 앱 웹훅과 겹쳐도 두 번 울리지 않음).
- 실측(2026-12-18 18:20~18:28 KST): 편집기 수동 1회 **0.867초**(커서 초기화, 발송 0) · 18:22:16 부터 매분 완료
  (1.2~3.4초, 보통 1~2초) · 18:22:51 에 REST 로 직접 올린 테스트 글을 18:23:16 실행이 `fresh 1, sent 1` 로 전송 ·
  사장님 글 섞인 분은 `fresh 3 → sent 2` 로 제외 확인.
- 한도: 무료(Gmail) 시간 기반 트리거 총 실행 **90분/일**. 1분 주기 ≈ 1,440회 × 1~2초 ≈ 하루 25~50분 + 메시지 발송분.
- 끄기: 편집기 왼쪽 **트리거** → `pollOfficeMessages` 휴지통. 다시 켜기: 같은 트리거 추가.
- 테스트: `node test_poller.cjs` (31개 단언 통과).

## 지금 상태 (2026-12-01 23:10 KST) — ✅ 배포·연결·검증 완료

- **배포 완료**: 웹 앱 `v1 - 피클 비서실 드라이브 중계` / 실행 주체 나(infoattack52@gmail.com) / 액세스 모든 사용자
  - /exec 주소: `https://script.google.com/macros/s/AKfycbwxgcXblLJFzLQ2Mon2hFKZe5eS2SJTzoQt5iQIN388XnGxqr8zZtnH4jRO7xVhYX7m/exec`
- `app.js` 의 `DRIVE_PROXY_URL` 에 위 주소를 넣었고(커밋 `87cdcc9`), 로그인 시 드라이브 스코프를 요청하지 않도록
  `drivePopupProvider()`·`loginProvider()` 의 `addScope(DRIVE_SCOPE)` 를 `if (!proxyMode())` 로 감쌌다
  → 로그인 화면에서 "Google에서 확인하지 않은 앱" 경고가 더 이상 뜨지 않는다(실제 로그인으로 확인).
- 검증: GET → `{"ok":true,...}` / 토큰 없는 POST → `{"ok":false,"error":"no_token"}` /
  사이트에서 로그인 후 자동 ping `driveProxyState=ok`(배지 `드라이브 연결됨 · 자동 유지`) /
  비서실 자료 폴더에 42바이트 txt 실제 업로드 성공(확인 후 휴지통으로 정리).
- ⚠️ 25MB 초과 파일만 기존 구글 직접 업로드(OAuth) 경로를 쓰므로 그때만 동의 팝업이 뜬다.

## 2026-11-30 당시 상태 (기록용)

- Apps Script 프로젝트 생성·코드 저장 **완료**
  - 이름: `피클 합동 비서실 드라이브 중계`
  - scriptId: `1p86ZTUXdsq2011FhRsIT2-TOnwRhDo2BhWli8HSXLv8gPg4FIWBtECq1`
  - 편집기: https://script.google.com/home/projects/1p86ZTUXdsq2011FhRsIT2-TOnwRhDo2BhWli8HSXLv8gPg4FIWBtECq1/edit
  - 들어간 코드: `Code.deploy.gs` (한 줄 빌드). 검증: `test-deploy.mjs` 24건 통과.
- 배포 설정 입력까지 진행했고, **구글 본인 확인(2단계 인증)에서 멈춤** — 오빠 폰에서만 승인 가능.
- 클라이언트(`app.js`)는 준비 완료. `DRIVE_PROXY_URL` 이 비어 있어 지금은 기존 OAuth 경로로 동작한다(무해).

## 남은 절차 (오빠 승인 후, 약 2분)

1. 위 편집기를 연다 → 오른쪽 위 **배포 → 새 배포**.
2. 톱니(배포 유형 사용 설정) → **웹 앱**.
3. 설명: `v1 - 피클 비서실 드라이브 중계`, 실행 주체 **나(infoattack52@gmail.com)**, 액세스 권한 **모든 사용자**.
4. **배포** → **액세스 승인** → 구글 계정 선택 → (필요하면 폰에서 본인 확인) → **허용/계속** → **완료**.
5. 표시되는 웹 앱 URL(`https://script.google.com/macros/s/…/exec`)을 복사.
6. `work/pickle-office/app.js` 의 `const DRIVE_PROXY_URL  = '';` 에 그 URL을 넣고, `index.html` 의
   `app.js?v=`·`styles.css?v=` 를 오늘 날짜+알파벳으로 올린 뒤 커밋·푸시.
7. GitHub Pages 빌드가 `built` 가 되면 사이트를 열어 ☁️ 파일함에서 파일 하나를 드라이브 폴더로 올려 확인하고,
   드라이브에서 그 파일을 지운다. 배지는 `드라이브 연결됨 · 자동 유지` 로 보여야 한다.

## 검증 명령

```
# 웹앱이 살아 있는지 (배포 직후)
curl -s -L "<EXEC_URL>"            # {"ok":true,"service":"pickle-office-drive-proxy","owner":"infoattack52@gmail.com",...}
# 토큰 없이 POST → 거부되어야 정상
curl -s -L -X POST "<EXEC_URL>" -H "Content-Type: text/plain" -d '{"action":"ping"}'
#   {"ok":false,"error":"no_token",...}
```

## 클라이언트 검증 (배포 전 코드 기준)

```
cd "handoffs/☁️-비서실-apps-script-드라이브-영구-연결-구현/verify"
python3 run-verify.py /workspace/.local/lib/python3.12/site-packages/nodejs/bin/node   # 28건 통과
cd work/pickle-office/apps-script
/workspace/.local/lib/python3.12/site-packages/nodejs/bin/node test-deploy.mjs          # 24건 통과
```

## 주의

- 프로젝트 소유자는 `infoattack52@gmail.com`. 다른 계정으로 배포하면 파일이 그 계정 드라이브에 쌓인다.
- 액세스 권한이 **모든 사용자**인 이유: 브라우저 `fetch` 가 리다이렉트를 따라가려면 필요하다.
  실제 접근 제어는 코드의 ID 토큰 검증(이메일 일치)이 담당한다.
- 업로드·폴더 생성은 비서실 자료실 `1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk` 하위 폴더만 허용.
- Apps Script 무료(Gmail) 계정 쿼터: 실행 6분/회, 하루 드라이브 생성 용량 제한이 있어 대량 업로드는
  하루 한도에 걸릴 수 있다. 걸리면 다음 날 자동으로 풀린다.
