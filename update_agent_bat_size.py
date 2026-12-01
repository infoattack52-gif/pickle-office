#!/usr/bin/env python3
"""비서실 DB의 update_agent.bat 메타 size/ts를 수정본(2,328 bytes) 기준으로 갱신한다.

- rooms/main/files/d_<ID>       : size·ts·note (기존 필드 유지, PATCH)
- rooms/main/drive/files/d_<ID> : 같은 값 (기존 필드 유지, PATCH)
- rooms/main/drive/updatedAt    : 갱신 시각(ms)
개인정보 없음(공개 가능한 배치 스크립트).
"""
import json
import time
import urllib.request

DB = "https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app"
FID = "13SFWiPT5iUhshpPdlorZzqlN5l7sEmaV"
SIZE = 2328

NOTE = ("에이전트온 자동 업데이트·재시작 배치파일 — 실행 중 agent.mjs의 연결코드 자동 추출 후 "
        "최신 agent.mjs 내려받아 재실행. 11-30 수정: '(token detected)'의 ')'가 if 블록을 깨뜨려 "
        "토큰이 꼬이며 HTTP 401이 나던 괄호 파싱 버그 고침, 공백 제거·agent_token.txt 캐시 초기화"
        "(`update_agent.bat reset`) 추가 (2,328 bytes)")


def call(method, path, obj=None):
    data = None if obj is None else json.dumps(obj, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(f"{DB}/{path}.json", data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.read().decode()


def get(path):
    with urllib.request.urlopen(f"{DB}/{path}.json") as r:
        return json.load(r)


ts = int(time.time() * 1000)
patch = {"size": SIZE, "ts": ts, "note": NOTE}

for key in (f"rooms/main/files/d_{FID}", f"rooms/main/drive/files/d_{FID}"):
    before = get(key) or {}
    print(key, "before size=", before.get("size"), "ts=", before.get("ts"))
    call("PATCH", key, patch)
    after = get(key) or {}
    print(key, "after  size=", after.get("size"), "ts=", after.get("ts"),
          "name=", after.get("name"), "fields=", len(after))

call("PUT", "rooms/main/drive/updatedAt", ts)
print("drive/updatedAt ->", get("rooms/main/drive/updatedAt"))
