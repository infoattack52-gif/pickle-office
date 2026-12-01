#!/usr/bin/env python3
"""비서실 DB(rooms/main)에 update_agent.bat 드라이브 파일 메타를 등록한다.

- rooms/main/files/d_<ID>          : 파일함(웹 📁 공유 파일함) 메타
- rooms/main/drive/files/d_<ID>    : 경량 드라이브 목록 메타
- rooms/main/drive/projects/agent-on/dates/2026-11-30 : 날짜 폴더 트리
- rooms/main/drive/updatedAt
개인정보 없음(공개 가능한 배치 스크립트).
"""
import json
import time
import urllib.request

DB = "https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app"
FID = "13SFWiPT5iUhshpPdlorZzqlN5l7sEmaV"
FOLDER_ID = "1mD9vBlGfUhMzASLqpNr7OwB8JloMjOJg"
FOLDER_URL = "https://drive.google.com/drive/folders/" + FOLDER_ID


def put(path, obj):
    data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(f"{DB}/{path}.json", data=data, method="PUT",
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.read().decode()


def get(path):
    with urllib.request.urlopen(f"{DB}/{path}.json") as r:
        return json.load(r)


ts = int(time.time() * 1000)
entry = {
    "date": "2026-11-30",
    "downloadUrl": f"https://drive.usercontent.google.com/download?id={FID}&export=download&confirm=t",
    "driveFileId": FID,
    "folderId": FOLDER_ID,
    "from": "@이브",
    "id": "d_" + FID,
    "mime": "application/x-msdos-program",
    "name": "update_agent.bat",
    "note": "에이전트온 자동 업데이트·재시작 배치파일 — 실행 중 agent.mjs의 연결코드 자동 추출 후 최신 agent.mjs 내려받아 재실행 (1,729 bytes)",
    "project": "agent-on",
    "projectName": "에이전트온",
    "size": 1729,
    "storage": "drive",
    "thumbnailLink": f"https://drive.google.com/thumbnail?id={FID}&sz=w512",
    "ts": ts,
    "webViewLink": f"https://drive.google.com/file/d/{FID}/view",
}

print("files ->", put(f"rooms/main/files/d_{FID}", entry))
print("drive/files ->", put(f"rooms/main/drive/files/d_{FID}", entry))

date_node = {"id": FOLDER_ID, "name": "2026-11-30", "url": FOLDER_URL}
print("drive dates ->", put("rooms/main/drive/projects/agent-on/dates/2026-11-30", date_node))
print("updatedAt ->", put("rooms/main/drive/updatedAt", ts))

# 확인
back = get(f"rooms/main/files/d_{FID}")
back2 = get(f"rooms/main/drive/files/d_{FID}")
proj = get("rooms/main/drive/projects/agent-on")
print("readback files ok:", back.get("id") == "d_" + FID, back.get("name"), back.get("size"))
print("readback drive/files ok:", back2.get("id") == "d_" + FID)
print("agent-on dates:", sorted(proj.get("dates", {}).keys()))
