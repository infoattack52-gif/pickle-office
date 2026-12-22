#!/usr/bin/env python3
"""A.X.I.S. SNS 발행 허브 — 1단계 발행 워커 (publish_sns_hub.py)

Firebase RTDB `/sns_hub/items` 에서 `status == "approved"` 이고
`scheduledAt <= now(KST)` 인 항목을 조회해 Meta Threads API / Instagram Graph API 로
발행하고 `publishedId` · `publishedUrl` · 상태를 RTDB 에 되돌려 기록한다.

- Python 표준 라이브러리만 사용(추가 pip 패키지 없음).
- 기본값은 `--dry-run` (실제 외부 API 호출 없음 · RTDB 쓰기 없음).
- 실제 실행은 `--live` + 필수 환경변수(Secrets) 존재 시에만 수행.
- RTDB 인증(권장): 실행 시 `FIREBASE_WEB_API_KEY` + 워커 전용 계정(`FIREBASE_WORKER_EMAIL`,
  `FIREBASE_WORKER_PASSWORD`, 예 `*@pickle-office.local`)으로 Firebase ID 토큰을 즉석 발급
  (`identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=...`)해 메모리 내에서만
  `?auth=<idToken>` 으로 전달한다. 하위 호환으로 고정 `FIREBASE_AUTH_TOKEN` 도 유지(둘 다 있으면 고정 토큰 우선).
- 비밀값은 환경변수 이름으로만 참조하며, API Key·비밀번호·idToken·토큰은 파일·표준출력·에러 로그에 출력하지 않는다.
- `--self-test` : 오프라인 mock 데이터로 10개 시나리오 검증.

사용 예
    python3 work/sns-hub/publish_sns_hub.py --self-test
    python3 work/sns-hub/publish_sns_hub.py --dry-run                 # RTDB 읽기만(환경변수 필요)
    python3 work/sns-hub/publish_sns_hub.py --dry-run --items-file items.json   # 완전 오프라인
    python3 work/sns-hub/publish_sns_hub.py --live --expire-window-minutes 60

종료 코드
    0 = 정상 완료(개별 항목의 failed/expired 처리 포함) 또는 self-test 전체 PASS
    1 = 치명적 오류(RTDB 조회 실패, --live 필수 환경변수 누락) 또는 self-test 실패
    2 = 사용법 오류
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

# 원본(work/axis-tools/content_preflight.py)을 수정하지 않고 그대로 복사한 동봉 파일.
import content_preflight  # noqa: E402

TOOL_NAME = "publish_sns_hub.py"
TOOL_VERSION = "1.1.0"

KST = timezone(timedelta(hours=9))

STATUS_DRAFT = "draft"
STATUS_PREFLIGHT_PASS = "preflight_pass"
STATUS_REVIEWED = "reviewed"
STATUS_APPROVED = "approved"
STATUS_PUBLISHING = "publishing"
STATUS_PUBLISHED = "published"
STATUS_FAILED = "failed"
STATUS_EXPIRED = "expired"
STATUSES = (
    STATUS_DRAFT,
    STATUS_PREFLIGHT_PASS,
    STATUS_REVIEWED,
    STATUS_APPROVED,
    STATUS_PUBLISHING,
    STATUS_PUBLISHED,
    STATUS_FAILED,
    STATUS_EXPIRED,
)

BRANDS = ("planluck", "coax")
CHANNELS = ("threads", "instagram")
CONTENT_TYPES = {
    ("planluck", "threads"): "threads_planluck",
    ("planluck", "instagram"): "instagram_planluck",
    ("coax", "threads"): "threads_coax",
    ("coax", "instagram"): "instagram_coax",
}

THREADS_GRAPH_BASE = "https://graph.threads.net/v1.0"
IG_API_VERSION_DEFAULT = "v23.0"
IG_GRAPH_BASE_DEFAULT = f"https://graph.facebook.com/{IG_API_VERSION_DEFAULT}"

ENV_FIREBASE_DB_URL = "FIREBASE_DB_URL"
ENV_FIREBASE_AUTH_TOKEN = "FIREBASE_AUTH_TOKEN"  # 하위 호환(고정 토큰)
ENV_FIREBASE_AUTH_PARAM = "FIREBASE_AUTH_PARAM"  # "auth"(기본: ID 토큰/DB 시크릿) | "access_token"(OAuth access token)
ENV_FIREBASE_WEB_API_KEY = "FIREBASE_WEB_API_KEY"
ENV_FIREBASE_WORKER_EMAIL = "FIREBASE_WORKER_EMAIL"
ENV_FIREBASE_WORKER_PASSWORD = "FIREBASE_WORKER_PASSWORD"
ENV_IG_API_VERSION = "META_IG_API_VERSION"

IDENTITY_TOOLKIT_SIGNIN_URL = "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword"
AUTH_MODE_STATIC = "static_token"
AUTH_MODE_ID_TOKEN = "id_token_signin"

DEFAULT_EXPIRE_WINDOW_MINUTES = 60


def meta_env_names(brand: str, channel: str) -> tuple[str, str]:
    """brand/channel 에 대응하는 (액세스 토큰, 사용자 ID) 환경변수 이름."""
    suffix = brand.upper()
    if channel == "threads":
        return f"META_THREADS_ACCESS_TOKEN_{suffix}", f"META_THREADS_USER_ID_{suffix}"
    return f"META_IG_ACCESS_TOKEN_{suffix}", f"META_IG_USER_ID_{suffix}"


REQUIRED_LIVE_ENV: list[str] = [ENV_FIREBASE_DB_URL] + [
    name for brand in BRANDS for channel in CHANNELS for name in meta_env_names(brand, channel)
]
# RTDB 인증은 FIREBASE_AUTH_TOKEN(하위 호환) 또는 FIREBASE_WEB_API_KEY + FIREBASE_WORKER_EMAIL +
# FIREBASE_WORKER_PASSWORD(권장: 실행 시 ID 토큰 즉석 발급) 중 하나가 있으면 된다(select_firebase_auth).


# ---------------------------------------------------------------------------
# 공통 유틸
# ---------------------------------------------------------------------------
class RTDBError(RuntimeError):
    def __init__(self, message: str, status: int | None = None, retries_used: int = 0):
        super().__init__(message)
        self.status = status
        self.retries_used = retries_used


class PublishError(RuntimeError):
    def __init__(self, code: str, message: str = "", retryable: bool = True, http_status: int | None = None):
        super().__init__(message or code)
        self.code = code
        self.message = message or code
        self.retryable = retryable
        self.http_status = http_status


class FirebaseAuthError(RuntimeError):
    """Firebase RTDB 인증 설정 누락/ID 토큰 즉석 발급 실패. code 는 로그용 식별자(비밀값 미포함)."""

    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code
        self.message = message or code


_REDACT_PARAM_RE = re.compile(
    r"((?:key|api_key|auth|access_token|password|idToken|id_token)=)([^&\s\"'<>]+)", re.IGNORECASE
)


def redact_sensitive(text: Any, secrets: list[str] | tuple[str, ...] | None = None) -> str:
    """비밀값(원문·URL 인코딩 형태)과 쿼리 파라미터(key=, auth=, password= 등) 값을 `***` 로 치환한다."""
    out = "" if text is None else str(text)
    variants: list[str] = []
    for secret in secrets or []:
        if not secret or len(secret) < 6:
            continue
        variants.append(secret)
        quoted = urllib.parse.quote(secret, safe="")
        if quoted != secret:
            variants.append(quoted)
    for variant in sorted(set(variants), key=len, reverse=True):
        out = out.replace(variant, "***")
    return _REDACT_PARAM_RE.sub(lambda m: f"{m.group(1)}***", out)


def now_kst() -> datetime:
    return datetime.now(KST)


def to_iso_kst(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=KST)
    return dt.astimezone(KST).isoformat(timespec="seconds")


def parse_scheduled_at(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=KST)
    return dt.astimezone(KST)


def clip(text: Any, limit: int) -> str:
    s = "" if text is None else str(text)
    if len(s) <= limit:
        return s
    return s[: max(0, limit - 1)] + "…"


# ---------------------------------------------------------------------------
# 저장소 (RTDB REST / self-test 용 메모리 대역)
# ---------------------------------------------------------------------------
class RTDBStore:
    """Firebase RTDB REST API 클라이언트 (표준 라이브러리 urllib).

    인증 토큰은 쿼리파라미터(`auth` 기본, OAuth access token 이면 `access_token`)로 전달하며
    URL/토큰을 로그나 예외 메시지에 남기지 않는다. 재시도는 워커(`_store_call`)가 담당한다.
    """

    def __init__(
        self,
        db_url: str,
        auth_token: str,
        auth_param: str = "auth",
        timeout: float = 20.0,
        opener: Callable[..., Any] | None = None,
    ):
        self.base = db_url.rstrip("/")
        self.auth_token = auth_token
        self.auth_param = auth_param if auth_param in ("auth", "access_token") else "auth"
        self.timeout = timeout
        self._opener = opener or urllib.request.urlopen

    def _build_url(self, path: str, params: dict | None = None) -> str:
        clean = path.strip("/")
        url = f"{self.base}/{clean}.json"
        query = dict(params or {})
        query[self.auth_param] = self.auth_token
        return url + "?" + urllib.parse.urlencode(query)

    def _request_once(self, method: str, path: str, params: dict | None = None, payload: Any = None) -> Any:
        url = self._build_url(path, params)
        data = None
        headers = {"Accept": "application/json"}
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with self._opener(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            body = ""
            try:
                body = exc.read().decode("utf-8", errors="replace")[:200]
            except Exception:
                pass
            raise RTDBError(f"RTDB HTTP {exc.code} ({method} {path}): {body or exc.reason}", status=exc.code) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise RTDBError(f"RTDB 요청 실패 ({method} {path}): {type(exc).__name__}: {reason}") from None
        if not raw.strip():
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError as exc:
            raise RTDBError(f"RTDB 응답 JSON 파싱 실패 ({method} {path}): {exc}") from None

    def fetch_items_by_status(self, status: str) -> dict:
        data = self._request_once(
            "GET",
            "/sns_hub/items",
            params={"orderBy": '"status"', "equalTo": json.dumps(status)},
        )
        return data if isinstance(data, dict) else {}

    def find_by_idempotency_key(self, key: str) -> dict:
        if not key:
            return {}
        data = self._request_once(
            "GET",
            "/sns_hub/items",
            params={"orderBy": '"idempotencyKey"', "equalTo": json.dumps(key)},
        )
        return data if isinstance(data, dict) else {}

    def patch_item(self, item_id: str, fields: dict) -> Any:
        quoted = urllib.parse.quote(item_id, safe="")
        return self._request_once("PATCH", f"/sns_hub/items/{quoted}", payload=fields)


# ---------------------------------------------------------------------------
# Firebase RTDB 인증 (실행 시 ID 토큰 즉석 발급 · 하위 호환 고정 토큰)
# ---------------------------------------------------------------------------
class IdentityToolkitTransport:
    """Firebase Auth REST(identitytoolkit) `signInWithPassword` 호출 (표준 라이브러리만 사용).

    API Key 는 요청 URL 쿼리(`?key=`)로만, 비밀번호는 요청 본문으로만 전달한다.
    API Key·비밀번호·idToken 은 로그·예외 메시지에 남기지 않는다.
    """

    def __init__(self, timeout: float = 20.0):
        self.timeout = timeout

    def sign_in_with_password(self, api_key: str, email: str, password: str) -> str:
        url = f"{IDENTITY_TOOLKIT_SIGNIN_URL}?key={urllib.parse.quote(api_key, safe='')}"
        body = json.dumps({"email": email, "password": password, "returnSecureToken": True}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=body,
            method="POST",
            headers={"Content-Type": "application/json; charset=utf-8", "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            err_raw = ""
            try:
                err_raw = exc.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            raise self._auth_error(exc.code, err_raw, api_key, password) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = redact_sensitive(getattr(exc, "reason", exc), [api_key, password])
            raise FirebaseAuthError(
                "firebase_signin_network_error",
                f"Firebase 로그인 요청 실패: {type(exc).__name__}: {clip(reason, 200)}",
            ) from None
        try:
            payload = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            raise FirebaseAuthError(
                "firebase_signin_invalid_response", "Firebase 로그인 응답이 JSON 이 아닙니다"
            ) from None
        token = payload.get("idToken") if isinstance(payload, dict) else None
        if not isinstance(token, str) or not token:
            reason = ""
            err = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(err, dict):
                reason = str(err.get("message") or "")
            suffix = f" ({clip(redact_sensitive(reason, [api_key, password]), 80)})" if reason else ""
            raise FirebaseAuthError(
                "firebase_signin_no_id_token", f"Firebase 로그인 응답에 idToken 이 없습니다{suffix}"
            )
        return token

    @staticmethod
    def _auth_error(status: int, raw: str, api_key: str, password: str) -> FirebaseAuthError:
        reason_text = ""
        try:
            payload = json.loads(raw) if raw.strip() else {}
            err = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(err, dict):
                reason_text = str(err.get("message") or "")
        except Exception:
            pass
        # Firebase 오류 메시지의 첫 토큰(예 INVALID_LOGIN_CREDENTIALS)만 코드로 사용한다.
        reason_token = reason_text.strip().split(":")[0].strip().split(" ")[0] if reason_text.strip() else ""
        reason_token = re.sub(r"[^A-Za-z0-9_]+", "_", reason_token).strip("_")[:60]
        slug = (reason_token.lower() or f"http_{status}")
        message = (
            f"Firebase 로그인 실패 (HTTP {status}, "
            f"{clip(redact_sensitive(reason_token or 'UNKNOWN_ERROR', [api_key, password]), 80)})"
        )
        return FirebaseAuthError(f"firebase_signin_http_{status}_{slug}", message)


@dataclass
class FirebaseAuthConfig:
    mode: str  # static_token | id_token_signin
    token: str = ""
    web_api_key: str = ""
    worker_email: str = ""
    worker_password: str = ""

    def secrets(self) -> list[str]:
        """로그·예외 리댁션 대상(고정 토큰·웹 API 키·워커 비밀번호). 이메일은 비밀값 아님."""
        return [v for v in (self.token, self.web_api_key, self.worker_password) if v]


def select_firebase_auth(env: dict) -> FirebaseAuthConfig:
    """FIREBASE_AUTH_TOKEN(하위 호환, 있으면 우선) 또는 워커 3개 env(권장: 즉석 발급)로 인증 방식을 고른다."""
    static_token = (env.get(ENV_FIREBASE_AUTH_TOKEN) or "").strip()
    if static_token:
        return FirebaseAuthConfig(mode=AUTH_MODE_STATIC, token=static_token)
    api_key = (env.get(ENV_FIREBASE_WEB_API_KEY) or "").strip()
    email = (env.get(ENV_FIREBASE_WORKER_EMAIL) or "").strip()
    password = (env.get(ENV_FIREBASE_WORKER_PASSWORD) or "").strip()
    if api_key and email and password:
        return FirebaseAuthConfig(
            mode=AUTH_MODE_ID_TOKEN,
            web_api_key=api_key,
            worker_email=email,
            worker_password=password,
        )
    missing = [
        name
        for name, value in (
            (ENV_FIREBASE_WEB_API_KEY, api_key),
            (ENV_FIREBASE_WORKER_EMAIL, email),
            (ENV_FIREBASE_WORKER_PASSWORD, password),
        )
        if not value
    ]
    raise FirebaseAuthError(
        "firebase_auth_not_configured",
        "Firebase RTDB 인증 정보가 없습니다 — 권장: "
        f"{ENV_FIREBASE_WEB_API_KEY}, {ENV_FIREBASE_WORKER_EMAIL}, {ENV_FIREBASE_WORKER_PASSWORD} "
        f"(누락: {', '.join(missing)}) / 하위 호환: {ENV_FIREBASE_AUTH_TOKEN}",
    )


def acquire_firebase_auth_token(auth: FirebaseAuthConfig, transport: Any = None) -> tuple[str, str | None]:
    """RTDB 요청에 쓸 토큰과 (즉석 발급 시) idToken 을 반환한다. idToken 은 메모리에서만 유지한다."""
    if auth.mode == AUTH_MODE_STATIC:
        return auth.token, None
    client = transport or IdentityToolkitTransport()
    id_token = client.sign_in_with_password(auth.web_api_key, auth.worker_email, auth.worker_password)
    return id_token, id_token


class MemoryStore:
    """오프라인 self-test 전용 in-memory RTDB 대역. 실제 네트워크 접근 없음."""

    def __init__(self, items: dict):
        self.items: dict[str, dict] = {
            str(k): json.loads(json.dumps(v)) for k, v in items.items()
        }
        self.calls: list[dict] = []
        self.patch_attempts: dict[str, int] = {}
        self.fail_patch_predicate: Callable[[str, dict, int], bool] | None = None

    def fetch_items_by_status(self, status: str) -> dict:
        self.calls.append({"op": "fetch_items_by_status", "status": status})
        return {
            k: json.loads(json.dumps(v))
            for k, v in self.items.items()
            if isinstance(v, dict) and v.get("status") == status
        }

    def find_by_idempotency_key(self, key: str) -> dict:
        self.calls.append({"op": "find_by_idempotency_key", "key": key})
        return {
            k: json.loads(json.dumps(v))
            for k, v in self.items.items()
            if isinstance(v, dict) and v.get("idempotencyKey") == key
        }

    def patch_item(self, item_id: str, fields: dict) -> dict:
        attempt = self.patch_attempts.get(item_id, 0) + 1
        self.patch_attempts[item_id] = attempt
        self.calls.append(
            {
                "op": "patch_item",
                "item_id": item_id,
                "fields": json.loads(json.dumps(fields)),
                "attempt": attempt,
            }
        )
        if self.fail_patch_predicate and self.fail_patch_predicate(item_id, fields, attempt):
            raise RTDBError(f"simulated RTDB error on PATCH {item_id} (attempt {attempt})", status=500)
        cur = self.items.setdefault(item_id, {})
        for k, v in fields.items():
            if v is None:
                cur.pop(k, None)
            else:
                cur[k] = json.loads(json.dumps(v))
        return json.loads(json.dumps(cur))


# ---------------------------------------------------------------------------
# Meta API 전송 계층 + 발행 클라이언트
# ---------------------------------------------------------------------------
class UrllibTransport:
    """Meta Graph/Threads API 용 HTTP 전송 계층. 토큰/전체 URL 은 로그·예외에 남기지 않는다."""

    def __init__(self, timeout: float = 30.0):
        self.timeout = timeout

    def request(self, method: str, url: str, query: dict | None = None, form: dict | None = None) -> dict:
        full = url
        if query:
            sep = "&" if "?" in url else "?"
            full = url + sep + urllib.parse.urlencode(query)
        data = urllib.parse.urlencode(form).encode("utf-8") if form is not None else None
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        req = urllib.request.Request(full, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            raw = ""
            try:
                raw = exc.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            raise self._meta_error(method, url, exc.code, raw) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise PublishError(
                "network_error",
                f"Meta API 요청 실패 ({method} {url}): {type(exc).__name__}: {reason}",
                retryable=True,
            ) from None
        if not raw.strip():
            return {}
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            raise PublishError("invalid_response", f"Meta API 응답이 JSON이 아님: {raw[:200]}", retryable=True) from None
        return payload if isinstance(payload, dict) else {"data": payload}

    @staticmethod
    def _meta_error(method: str, url: str, status: int, raw: str) -> PublishError:
        code = f"meta_http_{status}"
        message = raw[:300]
        retryable = status == 429 or status >= 500
        try:
            payload = json.loads(raw)
            err = payload.get("error") if isinstance(payload, dict) else None
            if isinstance(err, dict):
                message = str(err.get("message") or message)
                sub = err.get("error_subcode") or err.get("code")
                if sub is not None:
                    code = f"meta_http_{status}_code_{sub}"
                if err.get("is_transient") or err.get("code") in (1, 2, 4, 17, 32, 613):
                    retryable = True
                # Instagram 미디어 컨테이너 준비 대기(곧 준비됨) → 재시도 가능
                if err.get("error_subcode") == 2207027 or "not ready" in message.lower() or "processed" in message.lower():
                    retryable = True
        except Exception:
            pass
        return PublishError(code, f"{method} {url} → HTTP {status}: {message}", retryable=retryable, http_status=status)


@dataclass
class PublishResult:
    published_id: str
    permalink: str | None
    channel: str
    dry_run: bool = False
    steps: list[str] = field(default_factory=list)


class BasePublisher:
    channel = ""

    def publish(self, item: dict) -> PublishResult:  # pragma: no cover - interface
        raise NotImplementedError


class ThreadsPublisher(BasePublisher):
    """Meta Threads API: container 생성 → threads_publish → permalink 조회."""

    channel = "threads"

    def __init__(
        self,
        user_id: str,
        access_token: str,
        transport: UrllibTransport | None = None,
        base_url: str = THREADS_GRAPH_BASE,
    ):
        self.user_id = user_id
        self.access_token = access_token
        self.transport = transport or UrllibTransport()
        self.base_url = base_url.rstrip("/")

    def _post(self, path: str, form: dict) -> dict:
        body = dict(form)
        body["access_token"] = self.access_token
        return self.transport.request("POST", f"{self.base_url}/{path.lstrip('/')}", form=body)

    def _get(self, path: str, query: dict) -> dict:
        q = dict(query)
        q["access_token"] = self.access_token
        return self.transport.request("GET", f"{self.base_url}/{path.lstrip('/')}", query=q)

    def publish(self, item: dict) -> PublishResult:
        text = str(item.get("body") or "")
        media = [u for u in (item.get("mediaUrls") or []) if isinstance(u, str) and u.startswith("https://")]
        steps: list[str] = []

        if not media:
            container = self._post(f"{self.user_id}/threads", {"media_type": "TEXT", "text": text})
            steps.append("threads: create TEXT container")
        elif len(media) == 1:
            container = self._post(
                f"{self.user_id}/threads",
                {"media_type": "IMAGE", "image_url": media[0], "text": text},
            )
            steps.append("threads: create IMAGE container")
        else:
            child_ids: list[str] = []
            for image_url in media[:20]:
                child = self._post(
                    f"{self.user_id}/threads",
                    {"media_type": "IMAGE", "image_url": image_url, "is_carousel_item": "true"},
                )
                child_ids.append(str(child.get("id") or ""))
            container = self._post(
                f"{self.user_id}/threads",
                {"media_type": "CAROUSEL", "children": ",".join(child_ids), "text": text},
            )
            steps.append(f"threads: create CAROUSEL container ({len(child_ids)} items)")

        creation_id = str(container.get("id") or "")
        if not creation_id:
            raise PublishError("threads_container_missing_id", "Threads 컨테이너 생성 응답에 id가 없습니다", retryable=True)

        try:
            published = self._post(f"{self.user_id}/threads_publish", {"creation_id": creation_id})
        except PublishError as exc:
            # 게시 요청의 네트워크 타임아웃은 실제 게시 여부가 불확실 → 중복 게시 방지를 위해 재시도 금지
            if exc.code == "network_error":
                raise PublishError(
                    "publish_outcome_unknown",
                    f"Threads threads_publish 결과 불확실(네트워크 오류): {exc.message}",
                    retryable=False,
                ) from exc
            raise

        published_id = str(published.get("id") or "")
        if not published_id:
            raise PublishError("threads_publish_missing_id", "Threads threads_publish 응답에 id가 없습니다", retryable=True)
        steps.append("threads: threads_publish")

        permalink = None
        try:
            info = self._get(published_id, {"fields": "id,permalink"})
            permalink = info.get("permalink") or None
            steps.append("threads: fetch permalink ok" if permalink else "threads: permalink empty")
        except PublishError as exc:
            steps.append(f"threads: fetch permalink failed ({exc.code})")
        return PublishResult(published_id=published_id, permalink=permalink, channel=self.channel, steps=steps)


class InstagramPublisher(BasePublisher):
    """Instagram Graph API: media container 생성 → media_publish → permalink 조회."""

    channel = "instagram"

    def __init__(
        self,
        user_id: str,
        access_token: str,
        transport: UrllibTransport | None = None,
        base_url: str = IG_GRAPH_BASE_DEFAULT,
    ):
        self.user_id = user_id
        self.access_token = access_token
        self.transport = transport or UrllibTransport()
        self.base_url = base_url.rstrip("/")

    def _post(self, path: str, form: dict) -> dict:
        body = dict(form)
        body["access_token"] = self.access_token
        return self.transport.request("POST", f"{self.base_url}/{path.lstrip('/')}", form=body)

    def _get(self, path: str, query: dict) -> dict:
        q = dict(query)
        q["access_token"] = self.access_token
        return self.transport.request("GET", f"{self.base_url}/{path.lstrip('/')}", query=q)

    def publish(self, item: dict) -> PublishResult:
        caption = str(item.get("body") or "")
        media = [u for u in (item.get("mediaUrls") or []) if isinstance(u, str) and u.startswith("https://")]
        if not media:
            raise PublishError(
                "media_required",
                "Instagram 발행에는 공개 HTTPS 이미지 URL(mediaUrls)이 1개 이상 필요합니다",
                retryable=False,
            )
        steps: list[str] = []

        if len(media) == 1:
            container = self._post(f"{self.user_id}/media", {"image_url": media[0], "caption": caption})
            steps.append("instagram: create IMAGE container")
        else:
            child_ids: list[str] = []
            for image_url in media[:10]:
                child = self._post(
                    f"{self.user_id}/media",
                    {"image_url": image_url, "is_carousel_item": "true"},
                )
                child_ids.append(str(child.get("id") or ""))
            container = self._post(
                f"{self.user_id}/media",
                {"media_type": "CAROUSEL", "children": ",".join(child_ids), "caption": caption},
            )
            steps.append(f"instagram: create CAROUSEL container ({len(child_ids)} items)")

        creation_id = str(container.get("id") or "")
        if not creation_id:
            raise PublishError("ig_container_missing_id", "Instagram 미디어 컨테이너 응답에 id가 없습니다", retryable=True)

        try:
            published = self._post(f"{self.user_id}/media_publish", {"creation_id": creation_id})
        except PublishError as exc:
            if exc.code == "network_error":
                raise PublishError(
                    "publish_outcome_unknown",
                    f"Instagram media_publish 결과 불확실(네트워크 오류): {exc.message}",
                    retryable=False,
                ) from exc
            raise

        published_id = str(published.get("id") or "")
        if not published_id:
            raise PublishError("ig_publish_missing_id", "Instagram media_publish 응답에 id가 없습니다", retryable=True)
        steps.append("instagram: media_publish")

        permalink = None
        try:
            info = self._get(published_id, {"fields": "id,permalink"})
            permalink = info.get("permalink") or None
            steps.append("instagram: fetch permalink ok" if permalink else "instagram: permalink empty")
        except PublishError as exc:
            steps.append(f"instagram: fetch permalink failed ({exc.code})")
        return PublishResult(published_id=published_id, permalink=permalink, channel=self.channel, steps=steps)


class DryRunPublisher(BasePublisher):
    """실제 외부 API 를 호출하지 않고 발행 결과를 모의한다.

    Instagram 의 공개 이미지 URL 필수 조건 등 플랫폼 사전 조건은 실제와 동일하게 검사한다.
    """

    def __init__(self, brand: str, channel: str):
        self.brand = brand
        self.channel = channel

    def publish(self, item: dict) -> PublishResult:
        if self.channel == "instagram":
            media = [u for u in (item.get("mediaUrls") or []) if isinstance(u, str) and u.startswith("https://")]
            if not media:
                raise PublishError(
                    "media_required",
                    "Instagram 발행에는 공개 HTTPS 이미지 URL(mediaUrls)이 1개 이상 필요합니다",
                    retryable=False,
                )
        key = str(item.get("idempotencyKey") or item.get("id") or "item")
        digest = hashlib.sha1(key.encode("utf-8")).hexdigest()[:12]
        published_id = f"dryrun-{self.channel}-{digest}"
        permalink = f"https://dry-run.invalid/{self.brand}/{self.channel}/{digest}"
        steps = [
            f"dry-run: no HTTP call ({self.channel})",
            f"dry-run: would create container → publish → fetch permalink ({published_id})",
        ]
        return PublishResult(
            published_id=published_id,
            permalink=permalink,
            channel=self.channel,
            dry_run=True,
            steps=steps,
        )


def make_publisher_resolver(
    env: dict,
    live: bool,
    transport: UrllibTransport | None = None,
) -> Callable[[str, str], BasePublisher]:
    """(brand, channel) → 발행 클라이언트. live=False 면 항상 DryRunPublisher."""

    cache: dict[tuple[str, str], BasePublisher] = {}

    def resolve(brand: str, channel: str) -> BasePublisher:
        cache_key = (brand, channel)
        if cache_key in cache:
            return cache[cache_key]
        if not live:
            pub: BasePublisher = DryRunPublisher(brand, channel)
        else:
            token_name, user_id_name = meta_env_names(brand, channel)
            token = (env.get(token_name) or "").strip()
            user_id = (env.get(user_id_name) or "").strip()
            if not token or not user_id:
                raise PublishError(
                    "publisher_not_configured",
                    f"{token_name} / {user_id_name} 환경변수가 없습니다",
                    retryable=False,
                )
            if channel == "threads":
                pub = ThreadsPublisher(user_id, token, transport=transport)
            else:
                version = (env.get(ENV_IG_API_VERSION) or IG_API_VERSION_DEFAULT).strip() or IG_API_VERSION_DEFAULT
                base_url = f"https://graph.facebook.com/{version}"
                pub = InstagramPublisher(user_id, token, transport=transport, base_url=base_url)
        cache[cache_key] = pub
        return pub

    return resolve


# ---------------------------------------------------------------------------
# 발행 워커
# ---------------------------------------------------------------------------
@dataclass
class RunConfig:
    live: bool = False
    commit_writes: bool = False
    expire_window_minutes: int = DEFAULT_EXPIRE_WINDOW_MINUTES
    max_rtdb_retries: int = 1
    max_publish_retries: int = 1
    rtdb_retry_delay: float = 1.0
    publish_retry_delay: float = 5.0


@dataclass
class ItemResult:
    item_id: str
    idempotency_key: str = ""
    brand: str = ""
    channel: str = ""
    slot: str = ""
    scheduled_at: str = ""
    outcome: str = ""  # published | failed | expired | not_due
    final_status: str = ""
    error: str | None = None
    error_message: str | None = None
    published_id: str | None = None
    published_url: str | None = None
    dry_run: bool = False
    publish_attempts: int = 0
    rtdb_retries: int = 0
    writes_committed: bool = False
    detail: str = ""
    steps: list[str] = field(default_factory=list)


class SnsHubWorker:
    def __init__(
        self,
        store: Any,
        publisher_resolver: Callable[[str, str], BasePublisher],
        *,
        config: RunConfig,
        now_fn: Callable[[], datetime] = now_kst,
        sleep_fn: Callable[[float], None] = time.sleep,
        log_fn: Callable[[str], None] | None = None,
        secrets: list[str] | None = None,
    ):
        self.store = store
        self.publisher_resolver = publisher_resolver
        self.config = config
        self.now_fn = now_fn
        self.sleep_fn = sleep_fn
        self.log_fn = log_fn
        self._secrets = [s for s in (secrets or []) if s and len(s) >= 6]
        self.seen_keys: set[str] = set()

    # -- 로그/리뎁션 --------------------------------------------------------
    def _redact(self, text: Any) -> str:
        return redact_sensitive(text, self._secrets)

    def log(self, message: str) -> None:
        if self.log_fn:
            self.log_fn(self._redact(message))

    # -- RTDB 호출(재시도 최대 N회, 기본 1회) -------------------------------
    def _store_call(self, op: str, fn: Callable, *args: Any, **kwargs: Any) -> tuple[Any, int]:
        retries_used = 0
        while True:
            try:
                return fn(*args, **kwargs), retries_used
            except RTDBError as exc:
                if retries_used < max(0, self.config.max_rtdb_retries):
                    retries_used += 1
                    self.log(
                        f"RTDB {op} 실패 — 재시도 {retries_used}/{self.config.max_rtdb_retries}: {self._redact(str(exc))}"
                    )
                    self.sleep_fn(self.config.rtdb_retry_delay)
                    continue
                raise RTDBError(str(exc), status=exc.status, retries_used=retries_used) from exc

    def _write(self, item_id: str, fields: dict) -> tuple[bool, int]:
        """commit_writes(=live)일 때만 RTDB 에 PATCH. 실패해도 예외를 밖으로 던지지 않고 결과를 돌려준다."""
        if not self.config.commit_writes:
            return False, 0
        try:
            _, retries = self._store_call(f"patch_item({item_id})", self.store.patch_item, item_id, fields)
            return True, retries
        except RTDBError as exc:
            self.log(f"RTDB 기록 실패 ({item_id}): {self._redact(str(exc))}")
            return False, exc.retries_used

    # -- 실패 종결 ----------------------------------------------------------
    def _fail(
        self,
        item_id: str,
        res: ItemResult,
        code: str,
        message: str,
        now: datetime,
        *,
        extra_fields: dict | None = None,
        detail: str = "",
    ) -> ItemResult:
        code = clip(code or "failed", 120)
        message = clip(message, 500)
        fields: dict[str, Any] = {
            "status": STATUS_FAILED,
            "error": code,
            "errorMessage": message,
            "failedAt": to_iso_kst(now),
            "updatedAt": to_iso_kst(now),
        }
        if extra_fields:
            fields.update(extra_fields)
        ok, retries = self._write(item_id, fields)
        res.outcome = "failed"
        res.final_status = STATUS_FAILED
        res.error = code
        res.error_message = message
        res.writes_committed = res.writes_committed or ok
        res.rtdb_retries += retries
        res.detail = detail or message
        if not ok and self.config.commit_writes:
            res.detail = (res.detail + " | failed 상태 RTDB 기록 실패").strip(" |")
        return res

    # -- 실행 ---------------------------------------------------------------
    def run(self) -> dict:
        started = self.now_fn()
        report: dict[str, Any] = {
            "tool": TOOL_NAME,
            "version": TOOL_VERSION,
            "generated_at": to_iso_kst(started),
            "mode": "live" if self.config.live else "dry-run",
            "writes_committed": bool(self.config.commit_writes),
            "expire_window_minutes": self.config.expire_window_minutes,
            "max_rtdb_retries": self.config.max_rtdb_retries,
            "max_publish_retries": self.config.max_publish_retries,
            "results": [],
            "fatal_error": None,
            "summary": {},
        }
        try:
            approved, fetch_retries = self._store_call(
                "fetch_items_by_status(approved)", self.store.fetch_items_by_status, STATUS_APPROVED
            )
        except RTDBError as exc:
            report["fatal_error"] = f"rtdb_fetch_failed: {self._redact(str(exc))}"
            report["summary"] = _summarize([])
            return report

        items = approved if isinstance(approved, dict) else {}
        ordered = sorted(
            items.items(),
            key=lambda kv: (str((kv[1] or {}).get("scheduledAt") or "") if isinstance(kv[1], dict) else "", str(kv[0])),
        )
        results = []
        self.log(f"approved 항목 {len(ordered)}건 조회 (fetch 재시도 {fetch_retries}회)")
        for item_id, item in ordered:
            res = self._process_item(str(item_id), item if isinstance(item, dict) else {}, started)
            results.append(res)
            report["results"].append(asdict(res))
        report["summary"] = _summarize(results)
        return report

    def _process_item(self, item_id: str, item: dict, now: datetime) -> ItemResult:
        dry = not self.config.live
        res = ItemResult(item_id=item_id, dry_run=dry)
        res.idempotency_key = str(item.get("idempotencyKey") or "")
        res.brand = str(item.get("brand") or "")
        res.channel = str(item.get("channel") or "")
        res.slot = str(item.get("slot") or "")
        res.scheduled_at = str(item.get("scheduledAt") or "")
        res.final_status = str(item.get("status") or "")

        if item.get("status") != STATUS_APPROVED:
            res.outcome = "not_due"
            res.detail = f"status={item.get('status')!r} — 승인 상태가 아니어서 대상 제외"
            return res

        scheduled = parse_scheduled_at(item.get("scheduledAt"))
        if scheduled is None:
            return self._fail(
                item_id, res, "invalid_scheduled_at", f"scheduledAt 파싱 불가: {item.get('scheduledAt')!r}", now
            )

        if scheduled > now:
            res.outcome = "not_due"
            res.detail = f"예약 시각 전 ({to_iso_kst(scheduled)} > {to_iso_kst(now)})"
            return res

        # 1) 허용 윈도우 초과 → expired (자동 이월 금지, 항목을 다른 날짜로 옮기지 않음)
        window = self.config.expire_window_minutes
        if window is not None and window >= 0:
            deadline = scheduled + timedelta(minutes=window)
            if now > deadline:
                late_min = int((now - scheduled).total_seconds() // 60)
                detail = (
                    f"예약 시각 {to_iso_kst(scheduled)} 대비 {late_min}분 지연 "
                    f"(허용 {window}분 초과) — 다음 슬롯으로 이월하지 않고 expired 처리"
                )
                fields = {
                    "status": STATUS_EXPIRED,
                    "error": "expired_window_exceeded",
                    "errorMessage": clip(detail, 500),
                    "expiredAt": to_iso_kst(now),
                    "updatedAt": to_iso_kst(now),
                }
                ok, retries = self._write(item_id, fields)
                res.outcome = "expired"
                res.final_status = STATUS_EXPIRED
                res.error = "expired_window_exceeded"
                res.error_message = clip(detail, 500)
                res.writes_committed = ok
                res.rtdb_retries += retries
                res.detail = detail
                if not ok and self.config.commit_writes:
                    res.detail += " | expired 상태 RTDB 기록 실패"
                return res

        # 2) 중복 발행 차단 (idempotencyKey · 기발행 흔적)
        key = res.idempotency_key
        if item.get("publishedUrl") or item.get("publishedId"):
            return self._fail(
                item_id,
                res,
                "already_published",
                f"이미 발행 흔적(publishedUrl/publishedId)이 있는 승인 항목 — 재발행하지 않음 "
                f"(publishedId={item.get('publishedId')!r})",
                now,
            )
        if not key:
            return self._fail(item_id, res, "missing_idempotency_key", "idempotencyKey 가 비어 있음", now)
        if key in self.seen_keys:
            return self._fail(
                item_id,
                res,
                "duplicate_idempotency_key",
                f"같은 실행에서 이미 처리된 idempotencyKey: {key}",
                now,
            )
        try:
            same_key_items, retries = self._store_call(
                "find_by_idempotency_key", self.store.find_by_idempotency_key, key
            )
            res.rtdb_retries += retries
        except RTDBError as exc:
            return self._fail(
                item_id, res, "rtdb_error", f"중복 확인용 RTDB 조회 실패: {self._redact(str(exc))}", now
            )
        for other_id, other in (same_key_items or {}).items():
            if not isinstance(other, dict):
                continue
            if other.get("status") in (STATUS_PUBLISHED, STATUS_PUBLISHING):
                return self._fail(
                    item_id,
                    res,
                    "duplicate_idempotency_key",
                    f"같은 idempotencyKey({key})가 이미 {other.get('status')} 상태입니다 "
                    f"(itemId={other_id}) — 중복 발행 차단",
                    now,
                )

        # 3) 제작 ≠ 검수 / 사전검수 재확인
        created_by = item.get("createdBy")
        reviewed_by = item.get("reviewedBy")
        if not isinstance(created_by, str) or not created_by.strip():
            return self._fail(item_id, res, "created_by_missing", "createdBy 가 비어 있음", now)
        if not isinstance(reviewed_by, str) or not reviewed_by.strip():
            return self._fail(item_id, res, "reviewer_missing", "reviewedBy 가 비어 있음(검수자 미지정)", now)
        if reviewed_by.strip() == created_by.strip():
            return self._fail(
                item_id,
                res,
                "reviewer_same_as_creator",
                f"제작자와 검수자가 같음(createdBy=reviewedBy={created_by!r}) — 제작≠검수 위반",
                now,
            )

        preflight_obj = item.get("preflight") if isinstance(item.get("preflight"), dict) else {}
        if preflight_obj.get("passed") is not True:
            return self._fail(
                item_id, res, "preflight_not_passed", "저장된 preflight.passed 가 true 가 아님", now
            )

        content_type = CONTENT_TYPES.get((res.brand, res.channel))
        if not content_type:
            return self._fail(
                item_id,
                res,
                "unsupported_brand_channel",
                f"지원하지 않는 brand/channel 조합: {res.brand!r}/{res.channel!r}",
                now,
            )

        body = item.get("body")
        if not isinstance(body, str) or not body.strip():
            return self._fail(item_id, res, "body_missing", "본문(body)이 비어 있음", now)

        preflight_report = content_preflight.run_preflight(content_type, body, source=f"sns_hub:{item_id}")
        if preflight_report.get("result") != "PASS":
            failed_blocking = [c for c in preflight_report.get("blocking", []) if not c.get("ok")]
            failed_ids = ", ".join(str(c.get("id")) for c in failed_blocking)
            details = "; ".join(f"[{c.get('id')}] {c.get('detail')}" for c in failed_blocking)
            return self._fail(
                item_id,
                res,
                "preflight_failed",
                f"content_preflight 재검사 FAIL({content_type}) — {failed_ids}: {details}",
                now,
            )

        # 4) 발행 클라이언트 준비
        if key:
            self.seen_keys.add(key)
        try:
            publisher = self.publisher_resolver(res.brand, res.channel)
        except PublishError as exc:
            return self._fail(item_id, res, exc.code, exc.message, now)

        # 5) publishing 클레임 (RTDB 쓰기 실패 시 재시도 1회, 최종 실패면 발행하지 않고 failed)
        if self.config.commit_writes:
            try:
                _, retries = self._store_call(
                    "patch_item(claim publishing)",
                    self.store.patch_item,
                    item_id,
                    {"status": STATUS_PUBLISHING, "updatedAt": to_iso_kst(now)},
                )
                res.rtdb_retries += retries
                res.writes_committed = True
            except RTDBError as exc:
                res.rtdb_retries += exc.retries_used
                res.detail = f"publishing 클레임 RTDB 쓰기 실패(재시도 {exc.retries_used}회) — 발행 호출 안 함"
                return self._fail(
                    item_id,
                    res,
                    "rtdb_error",
                    f"publishing 전환 RTDB 쓰기 실패(재시도 {exc.retries_used}회): {self._redact(str(exc))}",
                    now,
                )

        # 6) 외부 API 발행 (사전 단계 오류만 최대 N회 재시도, 기본 1회)
        attempts = 0
        result: PublishResult | None = None
        last_err: PublishError | None = None
        while True:
            attempts += 1
            try:
                result = publisher.publish(item)
                break
            except PublishError as exc:
                last_err = exc
                can_retry = exc.retryable and (attempts - 1) < max(0, self.config.max_publish_retries)
                if can_retry:
                    self.log(
                        f"{item_id}: 발행 실패({exc.code}) — 재시도 {attempts}/{self.config.max_publish_retries}: "
                        f"{self._redact(exc.message)}"
                    )
                    self.sleep_fn(self.config.publish_retry_delay)
                    continue
                break
            except Exception as exc:  # 예상하지 못한 오류
                last_err = PublishError("unexpected_error", f"{type(exc).__name__}: {exc}", retryable=False)
                break
        res.publish_attempts = attempts
        retry_count = max(0, attempts - 1)

        if result is None:
            err = last_err or PublishError("publish_failed", "발행 실패", retryable=False)
            return self._fail(
                item_id,
                res,
                err.code,
                f"{err.message} ({attempts}회 시도, 재시도 {retry_count}회)",
                now,
                extra_fields={"retryCount": retry_count},
                detail=f"발행 실패: {err.code} ({attempts}회 시도)",
            )

        res.steps = list(result.steps)
        res.published_id = result.published_id
        res.published_url = result.permalink

        if not result.published_id:
            return self._fail(
                item_id,
                res,
                "publish_missing_id",
                "발행 응답에 게시물 id가 없음",
                now,
                extra_fields={"retryCount": retry_count},
            )

        if not result.permalink:
            return self._fail(
                item_id,
                res,
                "permalink_missing",
                f"발행 응답 id={result.published_id} 는 확인했으나 permalink 를 가져오지 못함 — 수동 확인 필요",
                now,
                extra_fields={"publishedId": result.published_id, "retryCount": retry_count},
                detail="발행은 되었으나 permalink 미확인 → failed 처리(publishedId 저장, 중복 발행 차단)",
            )

        # 7) 최종 기록: published
        done = self.now_fn()
        final_fields = {
            "status": STATUS_PUBLISHED,
            "publishedId": result.published_id,
            "publishedUrl": result.permalink,
            "publishedAt": to_iso_kst(done),
            "error": None,
            "errorMessage": None,
            "retryCount": retry_count,
            "updatedAt": to_iso_kst(done),
        }
        if self.config.commit_writes:
            try:
                _, retries = self._store_call(
                    "patch_item(published)", self.store.patch_item, item_id, final_fields
                )
                res.rtdb_retries += retries
                res.writes_committed = True
            except RTDBError as exc:
                res.rtdb_retries += exc.retries_used
                # 클레임(publishing) 상태가 남아 같은 키의 재발행을 차단한다.
                res.outcome = "failed"
                res.final_status = STATUS_PUBLISHING
                res.error = "rtdb_final_write_failed"
                res.error_message = clip(
                    f"발행 성공(publishedId={result.published_id}, permalink={result.permalink})했으나 "
                    f"RTDB 최종 기록 실패: {self._redact(str(exc))}",
                    500,
                )
                res.detail = "RTDB 상태는 publishing 으로 남음 — 중복 발행 방지를 위해 자동 재시도하지 않음, 수동 확인 필요"
                return res

        res.outcome = "published"
        res.final_status = STATUS_PUBLISHED
        res.error = None
        res.error_message = None
        if dry:
            res.detail = "dry-run 모의 발행 (외부 API 호출·RTDB 쓰기 없음)"
        else:
            res.detail = f"published {result.permalink}"
        return res


def _summarize(results: list[ItemResult]) -> dict:
    summary = {"total": len(results), "published": 0, "failed": 0, "expired": 0, "not_due": 0}
    for r in results:
        if r.outcome in summary:
            summary[r.outcome] += 1
    return summary


# ---------------------------------------------------------------------------
# 실행 결과 출력
# ---------------------------------------------------------------------------
def render_report(report: dict, verbose: bool = False) -> str:
    lines: list[str] = []
    lines.append("=== A.X.I.S. SNS 발행 허브 워커 ===")
    lines.append(
        f"mode: {report.get('mode')} | now: {report.get('generated_at')} | "
        f"expire_window: {report.get('expire_window_minutes')}m | "
        f"writes_committed: {report.get('writes_committed')}"
    )
    if report.get("fatal_error"):
        lines.append(f"[치명 오류] {report['fatal_error']}")
    results = report.get("results", [])
    if not results and not report.get("fatal_error"):
        lines.append("(처리할 approved 항목 없음)")
    for r in results:
        head = (
            f"- [{r.get('outcome')}] {r.get('item_id')} "
            f"({r.get('brand')}/{r.get('channel')} {r.get('slot')}) "
            f"key={r.get('idempotency_key')}"
        )
        lines.append(head)
        if r.get("error"):
            lines.append(f"    error: {r.get('error')} — {r.get('error_message')}")
        if r.get("published_url"):
            lines.append(f"    publishedUrl: {r.get('published_url')} (id={r.get('published_id')})")
        if r.get("detail"):
            lines.append(f"    detail: {r.get('detail')}")
        if verbose and r.get("steps"):
            for step in r["steps"]:
                lines.append(f"      · {step}")
    s = report.get("summary", {})
    lines.append(
        f"summary: total={s.get('total', 0)} published={s.get('published', 0)} failed={s.get('failed', 0)} "
        f"expired={s.get('expired', 0)} not_due={s.get('not_due', 0)}"
    )
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# self-test (오프라인 mock 7개 시나리오)
# ---------------------------------------------------------------------------
@dataclass
class SelfTestCase:
    case_id: str
    label: str
    ok: bool
    evidence: dict


def _fixed_now(y: int = 2026, mo: int = 12, d: int = 23, h: int = 9, mi: int = 5, s: int = 0) -> datetime:
    return datetime(y, mo, d, h, mi, s, tzinfo=KST)


def _threads_planluck_body(campaign: str = "daily_luck_am") -> str:
    return (
        "2027 정미년 신년운세는 띠보다 내 홍국수부터 보자.\n\n"
        "이건 심리 진단이 아니라 나를 돌아보는 참고용이야.\n"
        f"https://planluck.co.kr/?utm_source=threads&utm_medium=social&utm_campaign={campaign}"
    )


def _ig_planluck_body() -> str:
    return (
        "오늘의 PlanLuck 카드뉴스 — 2027 정미년 신년운세 핵심 3가지.\n\n"
        "이건 심리 진단이 아니라 나를 돌아보는 참고용이야.\n"
        "https://planluck.co.kr/?utm_source=instagram&utm_medium=social&utm_campaign=daily_luck\n"
        "#PlanLuck #신년운세 #홍국수"
    )


def _make_item(**overrides: Any) -> dict:
    base: dict[str, Any] = {
        "brand": "planluck",
        "channel": "threads",
        "slot": "09:00",
        "scheduledAt": "2026-12-23T09:00:00+09:00",
        "status": "approved",
        "body": _threads_planluck_body(),
        "mediaUrls": [],
        "utmUrl": "https://planluck.co.kr/?utm_source=threads&utm_medium=social&utm_campaign=daily_luck_am",
        "preflight": {"passed": True, "chars": 0, "checkedAt": "2026-12-22T12:00:00+09:00"},
        "createdBy": "evve",
        "reviewedBy": "imseokeun",
        "approvedBy": "owner",
        "publishedUrl": None,
        "publishedId": None,
        "error": None,
        "idempotencyKey": "planluck:threads:2026-12-23:0900",
    }
    base.update(overrides)
    pre = dict(base["preflight"]) if isinstance(base.get("preflight"), dict) else {}
    if not pre.get("chars"):
        pre["chars"] = len(str(base.get("body") or ""))
    base["preflight"] = pre
    return base


def _run_worker_on(
    items: dict,
    *,
    now: datetime,
    live: bool = False,
    commit_writes: bool = True,
    expire_window_minutes: int = 60,
    fail_patch_predicate: Callable[[str, dict, int], bool] | None = None,
) -> tuple[MemoryStore, dict]:
    """self-test 용: MemoryStore + DryRunPublisher(live=False) 조합으로 워커를 실행한다.

    live=False 이므로 외부 API 는 전혀 호출되지 않는다(DryRunPublisher).
    commit_writes=True 는 '실제 RTDB' 가 아니라 in-memory MemoryStore 에 상태 전이를 기록해
    검증하기 위한 테스트 설정이다. (프로덕션 dry-run 에서는 commit_writes=False)
    """
    store = MemoryStore(items)
    store.fail_patch_predicate = fail_patch_predicate
    resolver = make_publisher_resolver(env={}, live=live)
    config = RunConfig(
        live=live,
        commit_writes=commit_writes,
        expire_window_minutes=expire_window_minutes,
        max_rtdb_retries=1,
        max_publish_retries=1,
    )
    worker = SnsHubWorker(store, resolver, config=config, now_fn=lambda: now, sleep_fn=lambda _s: None)
    report = worker.run()
    return store, report


def _patch_statuses(store: MemoryStore, item_id: str | None = None) -> list[Any]:
    return [
        c["fields"].get("status")
        for c in store.calls
        if c["op"] == "patch_item" and (item_id is None or c["item_id"] == item_id)
    ]


def _case_1_threads_dry_run() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    item_id = "20261223-planluck-am-th"
    key = "planluck:threads:2026-12-23:0900"
    store, report = _run_worker_on({item_id: _make_item()}, now=now)
    res = report["results"][0]
    stored = store.items[item_id]
    statuses = _patch_statuses(store, item_id)
    ok = (
        report["fatal_error"] is None
        and res["outcome"] == "published"
        and res["dry_run"] is True
        and res["final_status"] == "published"
        and res["publish_attempts"] == 1
        and str(res["published_id"]).startswith("dryrun-threads-")
        and str(res["published_url"]).startswith("https://dry-run.invalid/planluck/threads/")
        and str(res["published_url"]).endswith(hashlib.sha1(key.encode()).hexdigest()[:12])
        and statuses == ["publishing", "published"]
        and stored.get("status") == "published"
        and stored.get("publishedId") == res["published_id"]
        and stored.get("publishedUrl") == res["published_url"]
        and stored.get("error") is None
    )
    return SelfTestCase(
        "1_threads_dry_run",
        "정상 Threads dry-run 발행 (approved → publishing → published, publishedUrl 기록)",
        ok,
        {
            "outcome": res["outcome"],
            "publishedId": res["published_id"],
            "publishedUrl": res["published_url"],
            "patch_statuses": statuses,
            "stored_status": stored.get("status"),
        },
    )


def _case_2_instagram_dry_run() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    item_id = "20261223-planluck-am-ig"
    ig_item = _make_item(
        channel="instagram",
        body=_ig_planluck_body(),
        mediaUrls=["https://storage.googleapis.com/axis-cards/2026-12-23-planluck-01.png"],
        utmUrl="https://planluck.co.kr/?utm_source=instagram&utm_medium=social&utm_campaign=daily_luck",
        idempotencyKey="planluck:instagram:2026-12-23:0900",
    )
    store, report = _run_worker_on({item_id: ig_item}, now=now)
    res = report["results"][0]
    stored = store.items[item_id]
    statuses = _patch_statuses(store, item_id)
    normal_ok = (
        report["fatal_error"] is None
        and res["outcome"] == "published"
        and res["dry_run"] is True
        and res["final_status"] == "published"
        and str(res["published_id"]).startswith("dryrun-instagram-")
        and str(res["published_url"]).startswith("https://dry-run.invalid/planluck/instagram/")
        and statuses == ["publishing", "published"]
        and stored.get("status") == "published"
        and stored.get("publishedUrl") == res["published_url"]
    )

    # 보조 확인: Instagram 은 공개 이미지 URL 없으면 발행 전에 차단(media_required)
    no_media_item = _make_item(
        channel="instagram",
        body=_ig_planluck_body(),
        mediaUrls=[],
        idempotencyKey="planluck:instagram:2026-12-23:1400",
        slot="14:00",
        scheduledAt="2026-12-23T14:00:00+09:00",
    )
    now2 = _fixed_now(h=14, mi=5)
    store2, report2 = _run_worker_on({"no-media-ig": no_media_item}, now=now2)
    res2 = report2["results"][0]
    media_guard_ok = (
        res2["outcome"] == "failed"
        and res2["error"] == "media_required"
        and store2.items["no-media-ig"].get("status") == "failed"
        and "published" not in _patch_statuses(store2, "no-media-ig")
    )
    return SelfTestCase(
        "2_instagram_dry_run",
        "정상 Instagram dry-run 발행 + 이미지 URL 누락 시 media_required 차단",
        normal_ok and media_guard_ok,
        {
            "outcome": res["outcome"],
            "publishedId": res["published_id"],
            "publishedUrl": res["published_url"],
            "patch_statuses": statuses,
            "stored_status": stored.get("status"),
            "no_media_error": res2["error"],
        },
    )


def _case_3_reviewer_blocks() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    same = _make_item(reviewedBy="evve")  # createdBy == reviewedBy == evve
    store, report = _run_worker_on({"same-reviewer": same}, now=now)
    res = report["results"][0]
    stored = store.items["same-reviewer"]
    statuses = _patch_statuses(store, "same-reviewer")
    same_ok = (
        res["outcome"] == "failed"
        and res["error"] == "reviewer_same_as_creator"
        and res["publish_attempts"] == 0
        and statuses == ["failed"]
        and stored.get("status") == "failed"
        and stored.get("error") == "reviewer_same_as_creator"
    )

    missing = _make_item(reviewedBy=None)
    store2, report2 = _run_worker_on({"missing-reviewer": missing}, now=now)
    res2 = report2["results"][0]
    missing_ok = (
        res2["outcome"] == "failed"
        and res2["error"] == "reviewer_missing"
        and res2["publish_attempts"] == 0
        and _patch_statuses(store2, "missing-reviewer") == ["failed"]
    )
    return SelfTestCase(
        "3_reviewer_same_as_creator",
        "createdBy == reviewedBy 차단(제작≠검수) + reviewedBy 누락 차단",
        same_ok and missing_ok,
        {
            "error": res["error"],
            "patch_statuses": statuses,
            "stored_status": stored.get("status"),
            "missing_reviewer_error": res2["error"],
        },
    )


def _case_4_idempotency_duplicate() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    key = "planluck:threads:2026-12-23:0900"
    existing = _make_item(
        status="published",
        publishedId="threads-abc123",
        publishedUrl="https://www.threads.net/@planluck/post/abc123",
    )
    dup = _make_item()
    store, report = _run_worker_on({"existing-published": existing, "dup-approved": dup}, now=now)
    res = report["results"][0]
    res_item_id = res["item_id"]
    dup_ok = (
        res_item_id == "dup-approved"
        and res["outcome"] == "failed"
        and res["error"] == "duplicate_idempotency_key"
        and res["publish_attempts"] == 0
        and _patch_statuses(store, "dup-approved") == ["failed"]
        and store.items["existing-published"].get("status") == "published"
        and "publishing" not in _patch_statuses(store, "dup-approved")
    )

    # 보조 A: 승인 상태인데 이미 publishedId 가 남아 있는 경우
    stale = _make_item(publishedId="threads-stale-1")
    store2, report2 = _run_worker_on({"stale-approved": stale}, now=now)
    res2 = report2["results"][0]
    stale_ok = (
        res2["outcome"] == "failed"
        and res2["error"] == "already_published"
        and res2["publish_attempts"] == 0
        and _patch_statuses(store2, "stale-approved") == ["failed"]
    )

    # 보조 B: 같은 실행 안에 같은 키의 approved 항목 2개 → 먼저 것만 발행, 두 번째는 중복 차단
    store3, report3 = _run_worker_on(
        {"20261223-planluck-am-th-a": _make_item(), "20261223-planluck-am-th-b": _make_item()},
        now=now,
    )
    by_id = {r["item_id"]: r for r in report3["results"]}
    same_run_ok = (
        by_id["20261223-planluck-am-th-a"]["outcome"] == "published"
        and by_id["20261223-planluck-am-th-b"]["outcome"] == "failed"
        and by_id["20261223-planluck-am-th-b"]["error"] == "duplicate_idempotency_key"
        and by_id["20261223-planluck-am-th-b"]["publish_attempts"] == 0
        and store3.items["20261223-planluck-am-th-b"].get("status") == "failed"
    )
    return SelfTestCase(
        "4_idempotency_duplicate",
        "idempotencyKey 중복(기발행 키 / 발행 흔적 보유 / 동일 실행 내 중복) 차단",
        dup_ok and stale_ok and same_run_ok,
        {
            "dup_error": res["error"],
            "dup_patch_statuses": _patch_statuses(store, "dup-approved"),
            "stale_error": res2["error"],
            "same_run_first": by_id["20261223-planluck-am-th-a"]["outcome"],
            "same_run_second": by_id["20261223-planluck-am-th-b"]["error"],
        },
    )


def _case_5_preflight_fail() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    bad_body = _threads_planluck_body() + "\n이 사주는 100% 적중한다."
    bad = _make_item(body=bad_body)  # 저장된 preflight.passed 는 true 지만 본문이 재검사에서 FAIL
    store, report = _run_worker_on({"bad-body": bad}, now=now)
    res = report["results"][0]
    stored = store.items["bad-body"]
    statuses = _patch_statuses(store, "bad-body")
    rerun_ok = (
        res["outcome"] == "failed"
        and res["error"] == "preflight_failed"
        and res["publish_attempts"] == 0
        and "forbidden_claims" in str(res["error_message"])
        and statuses == ["failed"]
        and stored.get("status") == "failed"
    )

    flag_missing = _make_item(preflight={"passed": False, "chars": 0, "checkedAt": "2026-12-22T12:00:00+09:00"})
    store2, report2 = _run_worker_on({"flag-false": flag_missing}, now=now)
    res2 = report2["results"][0]
    flag_ok = (
        res2["outcome"] == "failed"
        and res2["error"] == "preflight_not_passed"
        and res2["publish_attempts"] == 0
        and _patch_statuses(store2, "flag-false") == ["failed"]
    )
    return SelfTestCase(
        "5_preflight_fail",
        "preflight 실패(재검사 FAIL · passed 플래그 false) 시 발행 차단",
        rerun_ok and flag_ok,
        {
            "error": res["error"],
            "error_message": res["error_message"],
            "patch_statuses": statuses,
            "stored_status": stored.get("status"),
            "flag_error": res2["error"],
        },
    )


def _case_6_expired() -> SelfTestCase:
    item_id = "late-approved"
    late = _make_item()  # scheduledAt 09:00, now 11:30 → 150분 지연 > 60분 윈도우
    now = _fixed_now(h=11, mi=30)
    store, report = _run_worker_on({item_id: late}, now=now, expire_window_minutes=60)
    res = report["results"][0]
    stored = store.items[item_id]
    statuses = _patch_statuses(store, item_id)
    late_ok = (
        res["outcome"] == "expired"
        and res["error"] == "expired_window_exceeded"
        and res["final_status"] == "expired"
        and res["publish_attempts"] == 0
        and statuses == ["expired"]
        and stored.get("status") == "expired"
        and stored.get("error") == "expired_window_exceeded"
        and stored.get("scheduledAt") == "2026-12-23T09:00:00+09:00"  # 이월/재예약 없음
        and len(store.items) == 1  # 새 항목으로 이월하지 않음
    )

    # 보조: 예약 시각 전 항목은 not_due 로 통과, 승인 상태 유지(쓰기 없음)
    future = _make_item(
        slot="14:00",
        scheduledAt="2026-12-23T14:00:00+09:00",
        idempotencyKey="planluck:threads:2026-12-23:1400",
    )
    store2, report2 = _run_worker_on({"future": future}, now=now)
    res2 = report2["results"][0]
    future_ok = (
        res2["outcome"] == "not_due"
        and res2["publish_attempts"] == 0
        and _patch_statuses(store2, "future") == []
        and store2.items["future"].get("status") == "approved"
    )
    return SelfTestCase(
        "6_expired",
        "허용 윈도우 초과 지연분 expired 분리(자동 이월 금지) + 예약 전 항목 not_due",
        late_ok and future_ok,
        {
            "outcome": res["outcome"],
            "error": res["error"],
            "patch_statuses": statuses,
            "stored_status": stored.get("status"),
            "stored_scheduledAt": stored.get("scheduledAt"),
            "item_count": len(store.items),
        },
    )


def _case_7_rtdb_error() -> SelfTestCase:
    now = _fixed_now(h=9, mi=5)
    item_id = "rtdb-fail"

    # 1) publishing 클레임 PATCH 가 계속 오류 → 최초 1회 + 재시도 1회(총 2회) 후 발행하지 않고 failed 처리
    def fail_publishing(_item_id: str, fields: dict, _attempt: int) -> bool:
        return fields.get("status") == "publishing"

    store, report = _run_worker_on({item_id: _make_item()}, now=now, fail_patch_predicate=fail_publishing)
    res = report["results"][0]
    stored = store.items[item_id]
    publishing_attempts = [
        c for c in store.calls if c["op"] == "patch_item" and c["item_id"] == item_id and c["fields"].get("status") == "publishing"
    ]
    failed_attempts = [
        c for c in store.calls if c["op"] == "patch_item" and c["item_id"] == item_id and c["fields"].get("status") == "failed"
    ]
    fail_ok = (
        res["outcome"] == "failed"
        and res["error"] == "rtdb_error"
        and res["publish_attempts"] == 0
        and res["rtdb_retries"] == 1
        and len(publishing_attempts) == 2  # 최초 1 + 재시도 1 (최대 재시도 1회)
        and len(failed_attempts) == 1
        and stored.get("status") == "failed"
        and stored.get("error") == "rtdb_error"
    )

    # 2) 보조: 첫 시도만 오류 → 재시도 1회 성공 후 정상 발행
    def fail_first_publishing(_item_id: str, fields: dict, attempt: int) -> bool:
        return fields.get("status") == "publishing" and attempt == 1

    store2, report2 = _run_worker_on({"retry-ok": _make_item()}, now=now, fail_patch_predicate=fail_first_publishing)
    res2 = report2["results"][0]
    retry_ok = (
        res2["outcome"] == "published"
        and res2["rtdb_retries"] == 1
        and res2["publish_attempts"] == 1
        and store2.items["retry-ok"].get("status") == "published"
        and len([c for c in store2.calls if c["op"] == "patch_item" and c["item_id"] == "retry-ok" and c["fields"].get("status") == "publishing"]) == 2
    )
    return SelfTestCase(
        "7_rtdb_error_retry",
        "RTDB 응답 오류 시 최대 재시도 1회 후 failed 처리(발행 호출 안 함) + 1회성 오류는 재시도로 복구",
        fail_ok and retry_ok,
        {
            "outcome": res["outcome"],
            "error": res["error"],
            "publish_attempts": res["publish_attempts"],
            "rtdb_retries": res["rtdb_retries"],
            "publishing_patch_attempts": len(publishing_attempts),
            "failed_patch_attempts": len(failed_attempts),
            "stored_status": stored.get("status"),
            "transient_recovered_outcome": res2["outcome"],
        },
    )


class _FakeHttpResponse:
    """self-test 용 urlopen 응답 대역(context manager + read)."""

    def __init__(self, body: str):
        self._body = body.encode("utf-8")

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *_args: Any) -> bool:
        return False


_MOCK_ID_TOKEN = "mock-id-token.eyJhbGciOiJSUzI1NiJ9.c2lnbmF0dXJl+/=Tok3n"
_MOCK_WEB_API_KEY = "AIzaMockWebApiKey-0123456789abcdef"
_MOCK_WORKER_EMAIL = "sns-worker@pickle-office.local"
_MOCK_WORKER_PASSWORD = "Mock-Worker-Passw0rd!"


def _live_env_with_auth(*, include_auth: bool = True, **overrides: Any) -> dict:
    env: dict[str, Any] = {ENV_FIREBASE_DB_URL: "https://axis-demo-default-rtdb.firebaseio.com"}
    for brand in BRANDS:
        for channel in CHANNELS:
            token_name, user_id_name = meta_env_names(brand, channel)
            env[token_name] = f"mock-meta-token-{brand}-{channel}-0123456789"
            env[user_id_name] = f"mock-meta-user-{brand}-{channel}"
    if include_auth:
        env[ENV_FIREBASE_WEB_API_KEY] = _MOCK_WEB_API_KEY
        env[ENV_FIREBASE_WORKER_EMAIL] = _MOCK_WORKER_EMAIL
        env[ENV_FIREBASE_WORKER_PASSWORD] = _MOCK_WORKER_PASSWORD
    env.update(overrides)
    return env


def _case_8_firebase_id_token_signin() -> SelfTestCase:
    from unittest import mock

    captured: list[dict] = []

    def fake_urlopen(req, timeout=None):
        captured.append(
            {
                "url": req.full_url,
                "method": req.get_method(),
                "body": req.data.decode("utf-8") if req.data else "",
            }
        )
        return _FakeHttpResponse(
            json.dumps({"idToken": _MOCK_ID_TOKEN, "expiresIn": "3600", "email": _MOCK_WORKER_EMAIL})
        )

    env = _live_env_with_auth()
    auth_cfg = select_firebase_auth(env)
    with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
        token, issued = acquire_firebase_auth_token(auth_cfg)
    signin = captured[0] if captured else {}
    signin_query = urllib.parse.parse_qs(urllib.parse.urlparse(signin.get("url", "")).query)
    try:
        signin_body = json.loads(signin.get("body") or "{}")
    except json.JSONDecodeError:
        signin_body = {}
    signin_ok = (
        auth_cfg.mode == AUTH_MODE_ID_TOKEN
        and token == _MOCK_ID_TOKEN
        and issued == _MOCK_ID_TOKEN
        and len(captured) == 1
        and signin.get("url", "").startswith(IDENTITY_TOOLKIT_SIGNIN_URL + "?key=")
        and signin_query.get("key") == [_MOCK_WEB_API_KEY]
        and signin.get("method") == "POST"
        and signin_body
        == {"email": _MOCK_WORKER_EMAIL, "password": _MOCK_WORKER_PASSWORD, "returnSecureToken": True}
    )

    # 발급된 idToken 이 RTDB REST 요청의 ?auth=<idToken> 으로만 전달되는지 확인(메모리 내 URL)
    rtdb_urls: list[str] = []

    def fake_rtdb_open(req, timeout=None):
        rtdb_urls.append(req.full_url)
        return _FakeHttpResponse("{}")

    store = RTDBStore(env[ENV_FIREBASE_DB_URL], token, auth_param="auth", opener=fake_rtdb_open)
    store.fetch_items_by_status(STATUS_APPROVED)
    rtdb_url = rtdb_urls[0] if rtdb_urls else ""
    rtdb_query = urllib.parse.parse_qs(urllib.parse.urlparse(rtdb_url).query)
    url_ok = (
        len(rtdb_urls) == 1
        and rtdb_url.startswith(env[ENV_FIREBASE_DB_URL] + "/sns_hub/items.json?")
        and rtdb_query.get("auth") == [_MOCK_ID_TOKEN]
        and "orderBy" in rtdb_query
        and "equalTo" in rtdb_query
        and ("auth=" + urllib.parse.quote_plus(_MOCK_ID_TOKEN, safe="")) in rtdb_url
    )

    # 하위 호환: FIREBASE_AUTH_TOKEN 이 있으면 즉석 발급 없이 고정 토큰 사용(둘 다 있으면 고정 토큰 우선)
    static_cfg = select_firebase_auth({ENV_FIREBASE_AUTH_TOKEN: "legacy-static-token-0123456789"})
    both_cfg = select_firebase_auth(
        {**_live_env_with_auth(), ENV_FIREBASE_AUTH_TOKEN: "legacy-static-token-0123456789"}
    )
    legacy_ok = (
        static_cfg.mode == AUTH_MODE_STATIC
        and acquire_firebase_auth_token(static_cfg) == ("legacy-static-token-0123456789", None)
        and both_cfg.mode == AUTH_MODE_STATIC
        and both_cfg.token == "legacy-static-token-0123456789"
    )
    return SelfTestCase(
        "8_firebase_id_token_signin",
        "signInWithPassword 즉석 발급 mock 성공 → idToken 을 RTDB ?auth= 로 전달 + FIREBASE_AUTH_TOKEN 하위 호환",
        signin_ok and url_ok and legacy_ok,
        {
            "auth_mode": auth_cfg.mode,
            "signin_url_ok": signin_ok,
            "signin_method": signin.get("method"),
            "rtdb_auth_attached": url_ok,
            "rtdb_url_prefix": rtdb_url.split("?")[0],
            "legacy_mode": static_cfg.mode,
            "both_modes_static_first": both_cfg.mode == AUTH_MODE_STATIC,
        },
    )


def _case_9_signin_failure_blocks_live() -> SelfTestCase:
    import contextlib
    import io
    from unittest import mock

    live_env = _live_env_with_auth()

    def run_main(env: dict, fake):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch("urllib.request.urlopen", side_effect=fake):
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = main(["--live"], env=env)
        return code, out.getvalue(), err.getvalue()

    # ① 자격증명 오류(HTTP 400 INVALID_LOGIN_CREDENTIALS) → exit 1, RTDB 조회·발행 호출 없음
    calls_fail: list[str] = []

    def failing_signin(req, timeout=None):
        calls_fail.append(req.full_url)
        raise urllib.error.HTTPError(
            req.full_url,
            400,
            "Bad Request",
            hdrs=None,
            fp=io.BytesIO(json.dumps({"error": {"code": 400, "message": "INVALID_LOGIN_CREDENTIALS"}}).encode("utf-8")),
        )

    code1, out1, err1 = run_main(live_env, failing_signin)
    fail_ok = (
        code1 == 1
        and len(calls_fail) == 1
        and "firebase_signin_http_400_invalid_login_credentials" in err1
        and "[published]" not in out1
        and _MOCK_WEB_API_KEY not in err1 + out1
        and _MOCK_WORKER_PASSWORD not in err1 + out1
    )

    # ② 인증 env 자체가 없음(고정 토큰도 3개도 없음) → exit 1, firebase_auth_not_configured, 네트워크 호출 없음
    calls_none: list[str] = []
    env_no_auth = {
        k: v
        for k, v in live_env.items()
        if k
        not in (
            ENV_FIREBASE_AUTH_TOKEN,
            ENV_FIREBASE_WEB_API_KEY,
            ENV_FIREBASE_WORKER_EMAIL,
            ENV_FIREBASE_WORKER_PASSWORD,
        )
    }
    code2, out2, err2 = run_main(env_no_auth, lambda req, timeout=None: calls_none.append(req.full_url))
    missing_ok = (
        code2 == 1
        and len(calls_none) == 0
        and "firebase_auth_not_configured" in err2
        and "[published]" not in out2
    )

    # ③ 3개 중 일부(비밀번호) 누락 → exit 1, 누락 이름 표시
    env_partial = {k: v for k, v in live_env.items() if k != ENV_FIREBASE_WORKER_PASSWORD}
    code3, _out3, err3 = run_main(env_partial, lambda req, timeout=None: calls_none.append(req.full_url))
    partial_ok = (
        code3 == 1
        and "firebase_auth_not_configured" in err3
        and ENV_FIREBASE_WORKER_PASSWORD in err3
        and len(calls_none) == 0
    )

    # ④ 응답에 idToken 없음 → exit 1, firebase_signin_no_id_token, RTDB 조회·발행 없음
    calls_no_token: list[str] = []

    def no_token(req, timeout=None):
        calls_no_token.append(req.full_url)
        return _FakeHttpResponse(json.dumps({"kind": "identitytoolkit#VerifyPasswordResponse"}))

    code4, out4, err4 = run_main(live_env, no_token)
    no_token_ok = (
        code4 == 1
        and len(calls_no_token) == 1
        and "firebase_signin_no_id_token" in err4
        and "[published]" not in out4
    )

    return SelfTestCase(
        "9_firebase_signin_failure_blocks_live",
        "ID 토큰 발급 실패·누락·미설정 시 --live 는 exit 1 로 종료하고 RTDB 조회·발행을 수행하지 않음",
        fail_ok and missing_ok and partial_ok and no_token_ok,
        {
            "signin_error_exit": code1,
            "signin_error_line": next((ln for ln in err1.splitlines() if "firebase_" in ln), ""),
            "missing_config_exit": code2,
            "missing_config_line": next((ln for ln in err2.splitlines() if "firebase_" in ln), "")[:200],
            "partial_config_exit": code3,
            "no_id_token_exit": code4,
            "network_calls": [len(calls_fail), len(calls_none), len(calls_no_token)],
        },
    )


def _case_10_secret_redaction() -> SelfTestCase:
    import contextlib
    import io
    from unittest import mock

    env = _live_env_with_auth()
    static_token = "legacy-static-token-0123456789"
    meta_token = env["META_THREADS_ACCESS_TOKEN_PLANLUCK"]
    secrets = [_MOCK_WEB_API_KEY, _MOCK_WORKER_PASSWORD, _MOCK_ID_TOKEN, meta_token, static_token]
    encoded_token = urllib.parse.quote(_MOCK_ID_TOKEN, safe="")
    encoded_password = urllib.parse.quote(_MOCK_WORKER_PASSWORD, safe="")
    messages = [
        f"idToken={_MOCK_ID_TOKEN} auth={_MOCK_ID_TOKEN}",
        f"url?key={_MOCK_WEB_API_KEY}&auth={encoded_token}",
        f"password={encoded_password} raw-password={_MOCK_WORKER_PASSWORD}",
        f"static={static_token} meta={meta_token}",
    ]

    # ① redact_sensitive: 원문·URL 인코딩·쿼리 파라미터 형태 모두 치환
    redacted = [redact_sensitive(m, secrets) for m in messages]
    joined = "\n".join(redacted)
    helper_ok = all("***" in line for line in redacted) and all(
        s not in joined for s in (*secrets, encoded_token, encoded_password)
    )

    # ② 워커 로그 리댁션(log_fn 출력)
    log_lines: list[str] = []
    worker = SnsHubWorker(
        MemoryStore({}),
        make_publisher_resolver(env={}, live=False),
        config=RunConfig(),
        log_fn=log_lines.append,
        secrets=secrets,
    )
    for m in messages:
        worker.log(m)
    logs = "\n".join(log_lines)
    worker_ok = len(log_lines) == len(messages) and all(
        s not in logs for s in (*secrets, encoded_token, encoded_password)
    )

    # ③ --live 실제 경로(즉석 발급 → RTDB 조회) 출력에 API Key·비밀번호·idToken 미노출
    seen_rtdb_urls: list[str] = []

    def dispatcher(req, timeout=None):
        if req.full_url.startswith(IDENTITY_TOOLKIT_SIGNIN_URL):
            return _FakeHttpResponse(json.dumps({"idToken": _MOCK_ID_TOKEN, "expiresIn": "3600"}))
        seen_rtdb_urls.append(req.full_url)
        return _FakeHttpResponse("{}")

    out, err = io.StringIO(), io.StringIO()
    with mock.patch("urllib.request.urlopen", side_effect=dispatcher):
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = main(["--live"], env=env)
    combined = out.getvalue() + err.getvalue()
    live_ok = (
        code == 0
        and len(seen_rtdb_urls) == 1
        and urllib.parse.parse_qs(urllib.parse.urlparse(seen_rtdb_urls[0]).query).get("auth") == [_MOCK_ID_TOKEN]
        and all(s not in combined for s in (_MOCK_WEB_API_KEY, _MOCK_WORKER_PASSWORD, _MOCK_ID_TOKEN))
    )

    return SelfTestCase(
        "10_secret_redaction",
        "비밀번호·API Key·idToken·고정/Meta 토큰이 로그·표준출력·에러 메시지에 노출되지 않음(원문·URL 인코딩 모두)",
        helper_ok and worker_ok and live_ok,
        {
            "redacted_sample": redacted[0],
            "redacted_key_sample": redacted[1],
            "worker_log_lines": len(log_lines),
            "live_exit_code": code,
            "live_rtdb_calls": len(seen_rtdb_urls),
            "live_output_contains_secret": any(
                s in combined for s in (_MOCK_WEB_API_KEY, _MOCK_WORKER_PASSWORD, _MOCK_ID_TOKEN)
            ),
        },
    )


def run_self_test(verbose: bool = True) -> dict:
    cases = [
        _case_1_threads_dry_run(),
        _case_2_instagram_dry_run(),
        _case_3_reviewer_blocks(),
        _case_4_idempotency_duplicate(),
        _case_5_preflight_fail(),
        _case_6_expired(),
        _case_7_rtdb_error(),
        _case_8_firebase_id_token_signin(),
        _case_9_signin_failure_blocks_live(),
        _case_10_secret_redaction(),
    ]
    passed = sum(1 for c in cases if c.ok)
    if verbose:
        for idx, c in enumerate(cases, 1):
            mark = "PASS" if c.ok else "FAIL"
            print(f"[self-test {mark}] {c.case_id} — {c.label}")
            print(f"    evidence: {json.dumps(c.evidence, ensure_ascii=False)}")
        print(f"self-test 결과: {passed}/{len(cases)} PASS")
    return {
        "tool": TOOL_NAME,
        "version": TOOL_VERSION,
        "generated_at": to_iso_kst(now_kst()),
        "passed": passed,
        "total": len(cases),
        "all_passed": passed == len(cases),
        "cases": [asdict(c) for c in cases],
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def _load_items_file(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, dict) and isinstance(raw.get("items"), dict):
        raw = raw["items"]
    if isinstance(raw, list):
        out: dict[str, Any] = {}
        for i, item in enumerate(raw):
            item_id = str(item.get("id") or item.get("itemId") or f"item-{i}") if isinstance(item, dict) else f"item-{i}"
            out[item_id] = item
        return out
    if isinstance(raw, dict):
        return {str(k): v for k, v in raw.items()}
    raise ValueError("items 파일은 RTDB items dict 또는 item 리스트 JSON 이어야 합니다.")


def main(
    argv: list[str] | None = None,
    *,
    env: dict | None = None,
    auth_transport: Any = None,
    rtdb_opener: Callable[..., Any] | None = None,
) -> int:
    ap = argparse.ArgumentParser(description="A.X.I.S. SNS 발행 허브 발행 워커")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="(기본값) 외부 API 호출·RTDB 쓰기 없이 모의 실행")
    mode.add_argument("--live", action="store_true", help="실제 발행(필수 환경변수가 모두 있을 때만)")
    ap.add_argument("--self-test", action="store_true", help="오프라인 mock 데이터로 10개 시나리오 자체 검증")
    ap.add_argument("--items-file", help="RTDB 대신 로컬 JSON(items dict/list)으로 dry-run (완전 오프라인)")
    ap.add_argument(
        "--expire-window-minutes",
        type=int,
        default=None,
        help=f"예약 시각 대비 발행 허용 윈도우(분). 초과 시 expired. 기본 {DEFAULT_EXPIRE_WINDOW_MINUTES}, -1 이면 만료 처리 비활성",
    )
    ap.add_argument("--max-rtdb-retries", type=int, default=1, help="RTDB 호출 실패 시 최대 재시도 횟수(기본 1)")
    ap.add_argument("--max-publish-retries", type=int, default=1, help="발행 사전 단계 오류 시 최대 재시도 횟수(기본 1)")
    ap.add_argument("--json-out", help="실행 결과(self-test 요약 포함) JSON 저장 경로")
    ap.add_argument("--verbose", action="store_true", help="항목별 단계(step)까지 출력")
    args = ap.parse_args(argv)

    if args.self_test:
        summary = run_self_test(verbose=True)
        if args.json_out:
            Path(args.json_out).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"저장: {args.json_out}")
        return 0 if summary["all_passed"] else 1

    live = bool(args.live)
    expire_window = DEFAULT_EXPIRE_WINDOW_MINUTES if args.expire_window_minutes is None else args.expire_window_minutes
    env = dict(os.environ) if env is None else dict(env)

    if live and args.items_file:
        print("[오류] --live 와 --items-file 은 함께 사용할 수 없습니다.", file=sys.stderr)
        return 2

    store: Any
    auth_secrets: list[str] = []
    if args.items_file:
        try:
            items = _load_items_file(Path(args.items_file))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            print(f"[오류] --items-file 읽기 실패: {exc}", file=sys.stderr)
            return 2
        store = MemoryStore(items)
    else:
        db_url = (env.get(ENV_FIREBASE_DB_URL) or "").strip()
        if not db_url:
            print(
                f"[오류] RTDB 접속 환경변수 누락: {ENV_FIREBASE_DB_URL} "
                "(--items-file 로 완전 오프라인 dry-run 가능)",
                file=sys.stderr,
            )
            return 1
        # RTDB 인증 방식 확정(네트워크 호출 없음): 고정 토큰(하위 호환) 또는 워커 3개 env(즉석 발급)
        try:
            auth_cfg = select_firebase_auth(env)
        except FirebaseAuthError as exc:
            print(f"[오류] {exc.code}: {exc.message}", file=sys.stderr)
            return 1
        if live:
            missing = [name for name in REQUIRED_LIVE_ENV if not (env.get(name) or "").strip()]
            if missing:
                print(f"[오류] --live 실행에 필요한 환경변수(Secrets) 누락: {', '.join(missing)}", file=sys.stderr)
                return 1
        # 즉석 발급(id_token_signin)이면 여기서 signInWithPassword 호출, 토큰은 메모리에서만 사용
        try:
            token, issued_id_token = acquire_firebase_auth_token(auth_cfg, transport=auth_transport)
        except FirebaseAuthError as exc:
            print(f"[오류] {exc.code}: {exc.message}", file=sys.stderr)
            return 1
        auth_secrets = auth_cfg.secrets() + ([issued_id_token] if issued_id_token else [])
        auth_param = (env.get(ENV_FIREBASE_AUTH_PARAM) or "auth").strip() or "auth"
        if auth_cfg.mode == AUTH_MODE_ID_TOKEN:
            auth_param = "auth"
        print(f"[인증] RTDB 인증 방식: {auth_cfg.mode}", file=sys.stderr)
        store = RTDBStore(db_url, token, auth_param=auth_param, opener=rtdb_opener)

    resolver = make_publisher_resolver(env, live=live)
    secret_values = [env[name] for name in REQUIRED_LIVE_ENV if env.get(name)] + auth_secrets
    secret_values = list(dict.fromkeys(v for v in secret_values if v))
    config = RunConfig(
        live=live,
        commit_writes=live,  # dry-run 에서는 RTDB 쓰기 없음
        expire_window_minutes=expire_window,
        max_rtdb_retries=max(0, args.max_rtdb_retries),
        max_publish_retries=max(0, args.max_publish_retries),
    )
    worker = SnsHubWorker(
        store,
        resolver,
        config=config,
        log_fn=lambda m: print(m, file=sys.stderr),
        secrets=secret_values,
    )
    report = worker.run()
    print(render_report(report, verbose=args.verbose))
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"저장: {args.json_out}")
    return 1 if report.get("fatal_error") else 0


if __name__ == "__main__":
    sys.exit(main())
