#!/usr/bin/env python3
"""Telegram.gs(읽기용) → Telegram.deploy.gs(Apps Script 편집기에 붙여넣는 단일행 빌드).

문자열 리터럴 밖의 // 와 /* */ 주석만 제거하고 줄을 이어붙인다.
esprima 로 문법 검사까지 통과해야 파일을 쓴다.
"""

import pathlib

import esprima

HERE = pathlib.Path(__file__).resolve().parent


def strip_comments(src: str) -> str:
    out = []
    i = 0
    n = len(src)
    quote = None
    while i < n:
        c = src[i]
        if quote:
            out.append(c)
            if c == "\\" and i + 1 < n:
                out.append(src[i + 1])
                i += 2
                continue
            if c == quote:
                quote = None
            i += 1
            continue
        if c in "'\"`":
            quote = c
            out.append(c)
            i += 1
            continue
        if src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
            continue
        if src.startswith("/*", i):
            j = src.find("*/", i + 2)
            i = n if j < 0 else j + 2
            continue
        out.append(c)
        i += 1
    return "".join(out)


def main():
    src = (HERE / "Telegram.gs").read_text(encoding="utf-8")
    code = strip_comments(src)
    lines = [ln.strip() for ln in code.splitlines() if ln.strip()]
    build = "".join(lines)
    esprima.parseScript(build, {"tolerant": False})
    (HERE / "Telegram.deploy.gs").write_text(build + "\n", encoding="utf-8")
    print("ok: %d chars, functions: %s" % (len(build), build.count("function ")))


if __name__ == "__main__":
    main()
