#!/usr/bin/env python3
"""API coverage: every exported function in core/ must be exercised by a test.

Claude Code's test runner has no line-coverage output, so this checks the next best thing: each
exported function or arrow-function constant in core/*.ts is referenced from tests/, either by
name or (for helpers used only inside the engine) through an explicit entry in INDIRECT below,
which names the tested function that covers it.

Usage: python3 scripts/api_coverage.py [--min PERCENT] [--verbose]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXPORT = re.compile(r"^export (?:async )?function (\w+)|^export const (\w+)\s*(?::[^=]+)?=\s*(?:\([^)]*\)|\w+)\s*(?::[^=]+)?=>", re.M)

# Helpers covered through the public function that calls them: helper -> covering function.
INDIRECT: dict[str, str] = {}


def exported(path: Path) -> list[str]:
    names = [a or b for a, b in EXPORT.findall(path.read_text(encoding="utf-8"))]
    # `session-pick.ts` is a part of `session.ts`: what only its sister files use is no API of its own.
    whole = path.with_name(path.name.split("-")[0] + ".ts")
    if "-" not in path.stem or not whole.exists():
        return names
    offered = re.findall(rf"^export \{{([^}}]*)\}} from '\./{re.escape(path.stem)}'", whole.read_text(encoding="utf-8"), re.M)
    return [n for n in names if re.search(rf"\b{n}\b", " ".join(offered))] if offered else names


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--min", type=float, default=0.0, help="fail below this percentage")
    parser.add_argument("--verbose", action="store_true", help="list covered functions too")
    args = parser.parse_args()

    # Only code counts: names that merely appear in import statements are not exercised.
    raw = "\n".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "tests").glob("*.test.ts*")))
    tests = re.sub(r"^import[^;]*?from\s+'[^']+'\s*$", "", raw, flags=re.M | re.S)
    total, covered, missing = 0, 0, []
    for src in sorted((ROOT / "core").glob("*.ts")):
        for name in exported(src):
            total += 1
            via = INDIRECT.get(name)
            hit = re.search(rf"\b{re.escape(name)}\b", tests) or (via and re.search(rf"\b{re.escape(via)}\b", tests))
            if hit:
                covered += 1
                if args.verbose:
                    print(f"  ok   {src.name}: {name}")
            else:
                missing.append(f"{src.name}: {name}")

    pct = 100.0 * covered / total if total else 100.0
    for m in missing:
        print(f"  MISSING  {m}")
    print(f"API coverage: {covered}/{total} exported functions referenced by tests ({pct:.1f}%)")
    if pct < args.min:
        print(f"FAIL: below the required {args.min:.0f}%")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
