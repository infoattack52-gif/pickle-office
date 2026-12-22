#!/usr/bin/env python3
"""A.X.I.S. 콘텐츠 사전 검사기 (content_preflight.py)

유형별(threads_planluck / instagram_planluck / threads_coax / instagram_coax / blog)
자동 사전 검사 CLI. **차단(blocking)** 과 **권고(advisory)** 를 분리해 출력한다.
반말·존댓말 같은 문맥 판단은 절대 blocking 하지 않고 수동 검토 항목(advisory)으로만 안내한다.

사용 예
    # 원고 파일 검사
    python3 work/axis-tools/content_preflight.py --type threads_planluck --file draft.txt

    # 파이프라인 MD 의 섹션(예: 4.2) 첫 코드블록 추출 검사
    python3 work/axis-tools/content_preflight.py --type threads_planluck \
        --pipeline work/gimun-expert/data/planluck_december_pipeline_20261221.md --section 4.2

    # 내장 회귀 테스트 (정상 PASS / 502자 FAIL / UTM 누락 FAIL / 과장표현 FAIL)
    python3 work/axis-tools/content_preflight.py --self-test

    # JSON 결과 파일 저장
    python3 work/axis-tools/content_preflight.py --type threads_planluck --file draft.txt --out result.json

종료 코드: 0 = PASS, 1 = FAIL(차단 오류 있음), 2 = 사용 오류 / self-test 실패
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

TOOL_NAME = "content_preflight.py"
TOOL_VERSION = "1.0.0"
WORKSPACE = Path(__file__).resolve().parents[2]  # .../workspace

TYPES = [
    "threads_planluck",
    "instagram_planluck",
    "threads_coax",
    "instagram_coax",
    "blog",
]

FORBIDDEN_CLAIMS = ["100% 적중", "반드시 맞는다", "액운", "무조건 대박"]

UTM_RULES = {
    "threads_planluck": {
        "pattern": r"utm_campaign=daily_luck_(?:am|pm)\b",
        "expected": "daily_luck_am 또는 daily_luck_pm",
        "domain_hint": "planluck.co.kr",
    },
    "instagram_planluck": {
        "pattern": r"utm_campaign=daily_luck(?![_a-z0-9])",
        "expected": "daily_luck",
        "domain_hint": "planluck.co.kr",
    },
    "threads_coax": {
        "pattern": r"utm_campaign=daily_ax_(?:am|pm)\b",
        "expected": "daily_ax_am 또는 daily_ax_pm",
        "domain_hint": "coaxlab.co.kr",
    },
    "instagram_coax": {
        "pattern": r"utm_campaign=daily_ax(?![_a-z0-9])",
        "expected": "daily_ax",
        "domain_hint": "coaxlab.co.kr",
    },
}

LENGTH_LIMITS = {
    "threads_planluck": 500,
    "threads_coax": 500,
    "instagram_planluck": 2200,
    "instagram_coax": 2200,
}

DISCLAIMER_TYPES = {"threads_planluck", "instagram_planluck"}
DISCLAIMER_ANY = ["심리 진단", "참고용"]
PRICE_PATTERN = re.compile(r"39,?000\s*원")
PRICE_TERMS_REQUIRED = "3영업일"


# ---------------------------------------------------------------------------
# 입력 텍스트 준비
# ---------------------------------------------------------------------------
def extract_section_block(md_path: Path, section: str, block_index: int = 0) -> str:
    """마크다운 파일에서 `section`(예 '4.2')으로 시작하는 헤딩 아래 첫 코드블록을 추출한다."""
    text = md_path.read_text(encoding="utf-8")
    lines = text.splitlines()
    sec = section.strip()
    start = None
    head_re = re.compile(r"^(#{1,6})\s+(.*)$")
    target_re = re.compile(r"^" + re.escape(sec) + r"(?:\b|[\s\.\]\)·\-])")
    for i, line in enumerate(lines):
        m = head_re.match(line)
        if m and target_re.match(m.group(2).strip()):
            start = i
            level = len(m.group(1))
            break
    if start is None:
        raise ValueError(f"섹션 '{section}' 헤딩을 찾지 못했습니다: {md_path}")
    # 다음 헤딩(같은 레벨 이상)까지 자른다.
    end = len(lines)
    for j in range(start + 1, len(lines)):
        m = head_re.match(lines[j])
        if m and len(m.group(1)) <= level:
            end = j
            break
    segment = "\n".join(lines[start:end])
    blocks = re.findall(r"```[^\n]*\n(.*?)\n```", segment, re.S)
    if not blocks:
        raise ValueError(f"섹션 '{section}' 아래 코드블록이 없습니다: {md_path}")
    if block_index < 0 or block_index >= len(blocks):
        raise ValueError(
            f"섹션 '{section}' 코드블록 인덱스 {block_index} 범위 초과 (총 {len(blocks)}개)"
        )
    return blocks[block_index]


def split_blog_title_body(text: str, title: str | None) -> tuple[str, str]:
    """블로그 원고: --title 우선, 없으면 첫 '# ' 헤딩을 제목으로 분리한다."""
    if title is not None:
        return title.strip(), text.strip()
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if line.startswith("# "):
            return line[2:].strip(), "\n".join(lines[:i] + lines[i + 1 :]).strip()
    return "", text.strip()


# ---------------------------------------------------------------------------
# 검사 엔진
# ---------------------------------------------------------------------------
def _chk(check_id: str, label: str, ok: bool, detail: str, kind: str = "blocking") -> dict:
    return {
        "id": check_id,
        "label": label,
        "kind": kind,  # blocking | advisory | manual_review
        "ok": bool(ok),
        "detail": detail,
    }


def _tone_hint(text: str) -> str:
    """어투(반말/존댓말) 추정 힌트 — 문맥 판단은 수동 검토. 차단 아님."""
    polite = re.findall(r"(?:습니다|습니까|세요|해요|돼요|이에요|예요|입니다)[.!?]?(?=\s|$)", text)
    informal = re.findall(r"(?:야|어|줘|해|지|다|네|군)[.!?]?(?=\s|$)", text)
    return (
        f"존댓말 어미 추정 {len(polite)}개 · 반말 어미 추정 {len(informal)}개 — "
        "반말/존댓말·말투 일관성은 기계 판정하지 않으므로 수동 검토(차단 아님)"
    )


def run_preflight(
    content_type: str,
    text: str,
    title: str | None = None,
    source: str | None = None,
) -> dict:
    if content_type not in TYPES:
        raise ValueError(f"알 수 없는 유형: {content_type}")

    text = text.replace("\r\n", "\n").strip("\n").strip()
    blocking: list[dict] = []
    advisory: list[dict] = []
    manual_review: list[dict] = []
    stats: dict = {}

    body = text
    if content_type == "blog":
        t, body = split_blog_title_body(text, title)
        stats["title_chars"] = len(t)
        stats["body_chars"] = len(body)

    # 1) 글자 수 한도 (threads / instagram)
    if content_type in LENGTH_LIMITS:
        limit = LENGTH_LIMITS[content_type]
        n = len(text)
        stats["chars"] = n
        stats["limit"] = limit
        ok = n <= limit
        detail = f"{n}자 / 한도 {limit}자" + ("" if ok else f" — {n - limit}자 초과")
        blocking.append(_chk("length", "글자 수 한도", ok, detail))

    # 2) UTM 캠페인
    if content_type in UTM_RULES:
        rule = UTM_RULES[content_type]
        found = re.search(rule["pattern"], text)
        detail = (
            f"UTM 발견: {found.group(0)}"
            if found
            else f"utm_campaign={rule['expected']} 누락"
        )
        blocking.append(_chk("utm", "UTM 캠페인", bool(found), detail))
        domain_ok = rule["domain_hint"] in text
        advisory.append(
            _chk(
                "utm_domain",
                "UTM 링크 도메인",
                domain_ok,
                f"{rule['domain_hint']} 링크 {'확인' if domain_ok else '미확인'}",
                kind="advisory",
            )
        )

    # 3) 면책 문구 (PlanLuck)
    if content_type in DISCLAIMER_TYPES:
        hit = [w for w in DISCLAIMER_ANY if w in text]
        blocking.append(
            _chk(
                "disclaimer",
                "면책 문구",
                bool(hit),
                ("면책 문구 확인: " + " / ".join(hit))
                if hit
                else '면책 문구("심리 진단" 또는 "참고용") 누락',
            )
        )

    # 4) 금지 과장 표현 (PlanLuck 원고 + 블로그)
    if content_type in ("threads_planluck", "instagram_planluck", "blog"):
        hits = [w for w in FORBIDDEN_CLAIMS if w in text]
        blocking.append(
            _chk(
                "forbidden_claims",
                "금지 과장 표현",
                not hits,
                ("금지 표현 탐지: " + ", ".join(hits))
                if hits
                else "금지 과장 표현 없음",
            )
        )

    # 5) 인스타 PlanLuck: 39,000원 표기 시 3영업일 동반
    if content_type == "instagram_planluck":
        has_price = bool(PRICE_PATTERN.search(text))
        has_terms = PRICE_TERMS_REQUIRED in text
        ok = (not has_price) or has_terms
        if has_price:
            detail = (
                "39,000원 표기 + '3영업일' 동반 확인"
                if has_terms
                else "39,000원 표기 시 '3영업일' 동반 필요"
            )
        else:
            detail = "39,000원 표기 없음 (해당 규칙 미적용)"
        blocking.append(_chk("price_terms", "39,000원 · 3영업일 동반", ok, detail))

    # 6) 블로그: 제목·본문 비어 있음 금지
    if content_type == "blog":
        t, _ = split_blog_title_body(text, title)
        blocking.append(
            _chk(
                "title_required",
                "제목 비어 있음 금지",
                bool(t),
                f"제목 {len(t)}자" if t else "제목 누락 — --title 또는 첫 '# ' 헤딩 필요",
            )
        )
        blocking.append(
            _chk(
                "body_required",
                "본문 비어 있음 금지",
                bool(body.strip()),
                f"본문 {len(body.strip())}자" if body.strip() else "본문 누락",
            )
        )

    # 7) 권고(advisory) — 문맥 판단은 절대 blocking 하지 않는다
    if content_type in ("threads_planluck", "threads_coax", "instagram_planluck", "instagram_coax"):
        tags = re.findall(r"#[0-9A-Za-z가-힣_]+", text)
        stats["hashtags"] = len(tags)
        advisory.append(
            _chk(
                "hashtag_count",
                "해시태그 수",
                len(tags) > 0,
                f"해시태그 {len(tags)}개",
                kind="advisory",
            )
        )
        manual_review.append(
            _chk(
                "tone_context",
                "어투·문맥 수동 검토",
                True,
                _tone_hint(text),
                kind="manual_review",
            )
        )

    if content_type in ("threads_planluck", "instagram_planluck", "threads_coax", "instagram_coax", "blog"):
        if content_type == "blog":
            # 블로그는 자동 차단 규칙에 제목·본문·과장 표현만 둔다. 나머지는 권고.
            words = len(re.findall(r"\S+", text))
            advisory.append(
                _chk(
                    "blog_volume",
                    "분량 참고",
                    words >= 300,
                    f"어절 약 {words}개 (참고: 300+)",
                    kind="advisory",
                )
            )
            manual_review.append(
                _chk(
                    "tone_context",
                    "어투·문맥 수동 검토",
                    True,
                    _tone_hint(text),
                    kind="manual_review",
                )
            )

    blocking_failed = [c for c in blocking if not c["ok"]]
    advisory_warn = [c for c in advisory if not c["ok"]]
    result = "PASS" if not blocking_failed else "FAIL"

    return {
        "tool": TOOL_NAME,
        "version": TOOL_VERSION,
        "type": content_type,
        "source": source or "",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "result": result,
        "stats": stats,
        "counts": {
            "blocking_total": len(blocking),
            "blocking_failed": len(blocking_failed),
            "advisory_total": len(advisory),
            "advisory_warn": len(advisory_warn),
            "manual_review": len(manual_review),
        },
        "blocking": blocking,
        "advisory": advisory,
        "manual_review": manual_review,
        "all_checks": blocking + advisory + manual_review,
        "excerpt": text[:80] + ("…" if len(text) > 80 else ""),
    }


# ---------------------------------------------------------------------------
# 출력
# ---------------------------------------------------------------------------
def _mark(ok: bool) -> str:
    return "통과" if ok else "실패"


def render_table(report: dict) -> str:
    out = []
    out.append("=" * 68)
    out.append(f"A.X.I.S. 콘텐츠 사전 검사 — {report['type']}")
    out.append(f"판정: {report['result']}  |  차단 실패 {report['counts']['blocking_failed']}/{report['counts']['blocking_total']}  |  권고 주의 {report['counts']['advisory_warn']}/{report['counts']['advisory_total']}")
    if report.get("source"):
        out.append(f"원본: {report['source']}")
    if report.get("stats"):
        out.append("통계: " + ", ".join(f"{k}={v}" for k, v in report["stats"].items()))
    out.append("-" * 68)
    out.append("[차단(blocking)] — 하나라도 실패면 FAIL")
    for c in report["blocking"]:
        out.append(f"  - [{_mark(c['ok'])}] {c['label']}: {c['detail']}")
    out.append("[권고(advisory)] — 차단 아님, 검토 권장")
    for c in report["advisory"]:
        out.append(f"  - [{'양호' if c['ok'] else '주의'}] {c['label']}: {c['detail']}")
    out.append("[수동 검토(manual_review)] — 문맥 판단, 자동 차단 아님")
    for c in report["manual_review"]:
        out.append(f"  - [검토] {c['label']}: {c['detail']}")
    out.append("=" * 68)
    return "\n".join(out)


# ---------------------------------------------------------------------------
# 내장 회귀 테스트 (4케이스)
# ---------------------------------------------------------------------------
def _base_ok_threads() -> str:
    return (
        "2027 정미년 신년운세는 띠보다 내 홍국수부터 보자.\n\n"
        "이건 심리 진단이나 미래 예측이 아니라 나를 돌아보는 참고용이야.\n"
        "https://planluck.co.kr/?utm_source=threads&utm_medium=social&utm_campaign=daily_luck_am"
    )


def run_self_test(verbose: bool = True) -> dict:
    cases: list[tuple[str, str, str | None, bool, str]] = []

    # 1) 정상 원고 PASS
    cases.append(("normal_pass", _base_ok_threads(), "threads_planluck", True, "정상 원고 PASS"))

    # 2) 502자 FAIL (한도 500 초과)
    tail = "\n이건 심리 진단이나 미래 예측이 아니라 나를 돌아보는 참고용이야.\n" \
           "https://planluck.co.kr/?utm_source=threads&utm_medium=social&utm_campaign=daily_luck_am"
    head_needed = 502 - len(tail)
    text_502 = ("가" * head_needed) + tail
    assert len(text_502) == 502, len(text_502)
    cases.append(("over_502_fail", text_502, "threads_planluck", False, "502자 원고 FAIL"))

    # 3) UTM 누락 FAIL
    no_utm = (
        "2027 정미년 신년운세는 띠보다 내 홍국수부터 보자.\n\n"
        "이건 심리 진단이나 미래 예측이 아니라 나를 돌아보는 참고용이야."
    )
    cases.append(("missing_utm_fail", no_utm, "threads_planluck", False, "UTM 누락 FAIL"))

    # 4) 과장 표현 FAIL
    exaggerated = _base_ok_threads() + "\n이 사주는 100% 적중한다."
    cases.append(("forbidden_claim_fail", exaggerated, "threads_planluck", False, "과장 표현 FAIL"))

    results = []
    passed = 0
    for cid, text, ctype, expect_pass, label in cases:
        rep = run_preflight(ctype, text, source="self-test")
        got_pass = rep["result"] == "PASS"
        ok = got_pass == expect_pass
        # 실패 케이스는 의도한 차단 항목이 실제로 걸렸는지도 확인
        failed_ids = [c["id"] for c in rep["blocking"] if not c["ok"]]
        expected_ids = {
            "over_502_fail": "length",
            "missing_utm_fail": "utm",
            "forbidden_claim_fail": "forbidden_claims",
        }
        if cid in expected_ids and expected_ids[cid] not in failed_ids:
            ok = False
        if ok:
            passed += 1
        results.append(
            {
                "id": cid,
                "label": label,
                "expected": "PASS" if expect_pass else "FAIL",
                "actual": rep["result"],
                "failed_blocking_ids": failed_ids,
                "ok": ok,
                "stats": rep["stats"],
            }
        )
        if verbose:
            state = "통과" if ok else "실패"
            print(f"[self-test {state}] {cid} — {label} (기대 {('PASS' if expect_pass else 'FAIL')} / 결과 {rep['result']})")

    summary = {
        "tool": TOOL_NAME,
        "version": TOOL_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "passed": passed,
        "total": len(cases),
        "all_passed": passed == len(cases),
        "cases": results,
    }
    if verbose:
        print(f"self-test 결과: {passed}/{len(cases)} 통과")
    return summary


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="A.X.I.S. 콘텐츠 사전 검사기")
    ap.add_argument("--type", dest="content_type", choices=TYPES, help="콘텐츠 유형")
    ap.add_argument("--file", help="검사할 원고 텍스트 파일")
    ap.add_argument("--text", help="검사할 원고 문자열 직접 지정")
    ap.add_argument("--pipeline", help="파이프라인 마크다운 파일 경로 (--section 과 함께)")
    ap.add_argument("--section", help="파이프라인 마크다운 섹션 번호 (예: 4.2)")
    ap.add_argument("--block-index", type=int, default=0, help="섹션 내 코드블록 인덱스 (기본 0)")
    ap.add_argument("--title", help="블로그 제목 (없으면 첫 '# ' 헤딩 사용)")
    ap.add_argument("--out", help="결과 JSON 저장 경로")
    ap.add_argument("--json-only", action="store_true", help="표 출력 없이 JSON만 출력")
    ap.add_argument("--self-test", action="store_true", help="내장 회귀 테스트 4케이스 실행")
    ap.add_argument("--self-test-json", help="self-test 결과 JSON 저장 경로")
    a = ap.parse_args(argv)

    if a.self_test:
        summary = run_self_test(verbose=not a.json_only)
        if a.self_test_json:
            Path(a.self_test_json).write_text(
                json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            print(f"저장: {a.self_test_json}")
        if a.json_only:
            print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0 if summary["all_passed"] else 2

    if not a.content_type:
        ap.error("--type 이 필요합니다 (또는 --self-test).")

    source = ""
    text = ""
    if a.pipeline or a.section:
        if not (a.pipeline and a.section):
            ap.error("--pipeline 과 --section 은 함께 지정해야 합니다.")
        p = Path(a.pipeline)
        if not p.is_absolute():
            p = WORKSPACE / p
        text = extract_section_block(p, a.section, a.block_index)
        source = f"{a.pipeline}#{a.section}"
    elif a.file:
        p = Path(a.file)
        if not p.is_absolute():
            p = WORKSPACE / p
        text = p.read_text(encoding="utf-8")
        source = a.file
    elif a.text is not None:
        text = a.text
        source = "(--text)"
    else:
        ap.error("--file, --text, 또는 --pipeline/--section 중 하나로 원고를 지정하세요.")

    report = run_preflight(a.content_type, text, title=a.title, source=source)

    if not a.json_only:
        print(render_table(report))
    print(json.dumps(report, ensure_ascii=False, indent=2))

    if a.out:
        out_path = Path(a.out)
        if not out_path.is_absolute():
            out_path = WORKSPACE / out_path
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        if not a.json_only:
            print(f"저장: {out_path}")

    return 0 if report["result"] == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())
