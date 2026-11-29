#!/usr/bin/env python3
"""피클 합동 비서실 — 구글 드라이브 폴더 트리 / 초기 파일을 Firebase RTDB 에 등록.

사용: python3 drive-seed.py [--dry]
- rooms/main/drive  : 프로젝트·날짜 폴더 트리 (웹·다른 비서가 참조)
- rooms/main/files  : 업로드해 둔 초기 자료 메타(드라이브 파일, 채팅 메시지 없이 파일함에만)

폴더·파일 ID 는 2026-11-29 에 gog drive 로 만들어 실제 확인한 값이다.
"""
import json
import sys
import time
import urllib.request

DB = "https://pickle-office-hub-default-rtdb.asia-southeast1.firebasedatabase.app"
DL = "https://drive.usercontent.google.com/download?id={id}&export=download&confirm=t"
FOLDER = "https://drive.google.com/drive/folders/{id}"

ROOT_ID = "1JIi3L8qPfe0WsGtlsaiceuaNzQVh10nk"

PROJECTS = [
    dict(key="nespresso-weekly", name="네스프레소 위클리", emoji="☕", order=1,
         id="1JNCpSMkeCgnqk4ZaSvpat7ZCQll5se-x",
         dates={"2026-11-22": "1msxiY4GKd1lqpg-N8z0KxrhgK4-LVV-B",
                "2026-11-29": "1bGbVFZ4fwR1TBGnNMprGUPuB-LaUnTyY"}),
    dict(key="kakao-map", name="카카오맵 이관", emoji="🗺️", order=2,
         id="1w3kSTPM1SHNrQioQE_BBQ3G3K5IoivA4",
         dates={"2026-11-29": "1jLIgPa08OJEJefK7PxRcUu--CRncgd9m"}),
    dict(key="agent-on", name="에이전트온", emoji="🤖", order=3,
         id="16b6wXwJ_RSGqKNSYx-7CXapFf4AJMXPT",
         dates={"2026-11-29": "1f_D3ystmkw-ClyrAVjY5xyBqB0jq90lc"}),
    dict(key="office-materials", name="비서실 자료", emoji="🗂️", order=4,
         id="1Ab3e-qqXRSStX-rijPYBcFcis8ArMrCH",
         dates={"2026-11-29": "1YLvkI2JkV7TIaG0fXFUmrgXlMPIpe5ou"}),
]

FILES = [
    dict(id="1TFm0_R_ChhuWbTbbQbTGxSD-2Ugy-mR6", name="weekly_style_guide.md",
         mime="text/markdown", size=3702, project="nespresso-weekly", date=""),
    dict(id="1QHTAR_d3tc7dZxzCx6lMPRSBaCZ3RnBH", name="build_weekly_11w3.py",
         mime="text/x-python", size=15737, project="nespresso-weekly", date=""),
    dict(id="1sIW5rRqto_2zahmqU-0wC8OXeu-F-FqT", name="verify_weekly_11w3.py",
         mime="text/x-python", size=6169, project="nespresso-weekly", date=""),
    dict(id="158Qr9y5HtJ-a47p4mmTcZ9jLJq3TPva9",
         name="Demo weekly report_11월 3주차_이현모.xlsx",
         mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
         size=7308651, project="nespresso-weekly", date="2026-11-22"),
]


def build():
    now = int(time.time() * 1000)
    projects = {}
    for p in PROJECTS:
        dates = {d: {"id": fid, "name": d, "url": FOLDER.format(id=fid)}
                 for d, fid in p["dates"].items()}
        projects[p["key"]] = {
            "name": p["name"], "emoji": p["emoji"], "order": p["order"],
            "id": p["id"], "url": FOLDER.format(id=p["id"]), "dates": dates,
        }
    drive = {
        "name": "피클 합동 비서실",
        "owner": "infoattack52@gmail.com",
        "rootId": ROOT_ID,
        "rootUrl": FOLDER.format(id=ROOT_ID),
        "share": {"type": "anyone", "role": "writer",
                  "note": "링크가 있는 모든 사용자 · 편집자(읽고 쓰기)"},
        "uploadedBy": "@이브",
        "updatedAt": now,
        "projects": projects,
    }
    files = {}
    for f in FILES:
        p = next(x for x in PROJECTS if x["key"] == f["project"])
        folder_id = p["dates"].get(f["date"], p["id"]) if f["date"] else p["id"]
        key = "d_" + f["id"]
        files[key] = {
            "id": key,
            "name": f["name"], "mime": f["mime"], "size": f["size"],
            "storage": "drive",
            "driveFileId": f["id"],
            "webViewLink": "https://drive.google.com/file/d/%s/view" % f["id"],
            "downloadUrl": DL.format(id=f["id"]),
            "thumbnailLink": "https://drive.google.com/thumbnail?id=%s&sz=w512" % f["id"],
            "folderId": folder_id,
            "project": f["project"],
            "projectName": p["name"],
            "date": f["date"],
            "from": "@이브",
            "ts": now,
        }
    return drive, files


def put(path, data):
    url = f"{DB}/{path}.json"
    req = urllib.request.Request(url, data=json.dumps(data, ensure_ascii=False).encode(),
                                method="PUT", headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.status


def main():
    drive, files = build()
    if "--dry" in sys.argv:
        print(json.dumps({"drive": drive, "files": files}, ensure_ascii=False, indent=2))
        return
    print("PUT rooms/main/drive ->", put("rooms/main/drive", drive))
    for k, v in files.items():
        print("PUT rooms/main/files/%s -> %s" % (k, put("rooms/main/files/" + k, v)))
        print("PUT rooms/main/drive/files/%s -> %s" % (k, put("rooms/main/drive/files/" + k, v)))
    with urllib.request.urlopen(f"{DB}/rooms/main/drive.json") as r:
        got = json.load(r)
    print("readback projects:", list(got.get("projects", {}).keys()))


if __name__ == "__main__":
    main()
