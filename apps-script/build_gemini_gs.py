#!/usr/bin/env python3
"""Gemini.gs(읽기용) → Gemini.deploy.gs(Apps Script 편집기에 붙여넣는 한 줄 빌드).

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


def fnv_units(s: str):
    """UTF-16 코드 단위 FNV-1a — 브라우저에서 읽은 편집기 내용과 대조하는 값."""
    units = []
    for ch in s:
        cp = ord(ch)
        if cp > 0xFFFF:
            cp -= 0x10000
            units += [0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF)]
        else:
            units.append(cp)
    h = 0x811C9DC5
    for u in units:
        h = ((h ^ u) * 0x01000193) & 0xFFFFFFFF
    return len(units), h


def main():
    src = (HERE / "Gemini.gs").read_text(encoding="utf-8")
    code = strip_comments(src)
    lines = [ln.strip() for ln in code.splitlines() if ln.strip()]
    build = "".join(lines)
    esprima.parseScript(build, {"tolerant": False})
    (HERE / "Gemini.deploy.gs").write_text(build + "\n", encoding="utf-8")
    units, h = fnv_units(build)
    print("ok: %d chars, %d utf16 units, fnv %d, functions: %s"
          % (len(build), units, h, build.count("function ")))
    print("append this file AFTER Poller.gs — both share the script global scope.")


if __name__ == "__main__":
    main()
