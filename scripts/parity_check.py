#!/usr/bin/env python3
"""Feature parity: every piece of Claude Code's logic has a stated status in every other tool.

docs/PARITY.md holds one table. Each row is a feature: the Claude Code column names, in backticks,
the core functions and hooks it is made of; one column per other tool says `same`, or
`partial: ...`, `missing: ...`, `not possible: ...` or `n/a: ...` with the reason.

This script fails when
- the plugin (hooks/*.ts) uses a core function (or registers a hook) that no row and no entry under
  "Infrastructure" claims: a new Claude Code feature must state what the other tools do;
- a row claims a name the plugin no longer uses (the table went stale);
- a tool cell has no valid status, or a status other than `same` gives no reason.

Decision logic (DECISION_MODULES) is claimed function by function; support modules may be
claimed whole as `core/<module>`.

Usage: python3 scripts/parity_check.py [--summary]
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ["OpenCode", "Gemini CLI", "Proxy", "route (Antigravity, Kiro)"]
STATUSES = ("same", "partial:", "missing:", "not possible:", "n/a:")
DECISION_MODULES = {"session", "classify", "learn", "planner", "estimate", "delegation", "review", "advice", "policy", "paths", "scope"}

IMPORT = re.compile(r"import\s*(type\s*)?\{([^}]*)\}\s*from\s*'\.\./core/([\w-]+)'")
HOOK = re.compile(r"^\s*on\('([a-z.]+)'", re.M)
TICKS = re.compile(r"`([^`]+)`")


def used() -> tuple[dict[str, str], set[str]]:
    src = "\n".join(p.read_text(encoding="utf-8") for p in sorted((ROOT / "hooks").glob("*.ts")))
    names: dict[str, str] = {}
    for m in IMPORT.finditer(src):
        if m.group(1):
            continue
        for n in m.group(2).split(","):
            n = n.strip()
            if n and not n.startswith("type "):
                names[n.split(" as ")[0].strip()] = m.group(3)
    return names, set(HOOK.findall(src))


def table(doc: str) -> tuple[list[list[str]], set[str]]:
    rows: list[list[str]] = []
    lines = doc.splitlines()
    start = next((i for i, l in enumerate(lines) if l.startswith("| Feature |")), None)
    if start is None:
        raise SystemExit("docs/PARITY.md: no table starting with '| Feature |'")
    header = [c.strip() for c in lines[start].strip().strip("|").split("|")]
    if header[2:] != TOOLS:
        raise SystemExit(f"docs/PARITY.md: tool columns must be {TOOLS}, found {header[2:]}")
    for l in lines[start + 2 :]:
        if not l.startswith("|"):
            break
        rows.append([c.strip() for c in l.strip().strip("|").split("|")])
    infra: set[str] = set()
    m = re.search(r"^## Infrastructure\n(.*?)(?=^## |\Z)", doc, re.M | re.S)
    if m:
        infra = set(TICKS.findall(m.group(1)))
    return rows, infra


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--summary", action="store_true")
    args = ap.parse_args()
    names, hooks = used()
    rows, infra = table((ROOT / "docs/PARITY.md").read_text(encoding="utf-8"))
    errors: list[str] = []
    claimed: set[str] = set(infra)
    modules: set[str] = set()
    for t in infra:
        if t.startswith("core/"):
            modules.add(t[5:])
    counts = {t: {s: 0 for s in STATUSES} for t in TOOLS}
    for r in rows:
        if len(r) != 2 + len(TOOLS):
            errors.append(f"row '{r[0] if r else '?'}': {len(r)} cells, expected {2 + len(TOOLS)}")
            continue
        feature, claude, *cells = r
        for t in TICKS.findall(claude):
            if t.startswith("core/"):
                mod = t[5:]
                if mod in DECISION_MODULES:
                    errors.append(f"row '{feature}': {t} is decision logic; claim its functions one by one")
                modules.add(mod)
            else:
                claimed.add(t)
                if t not in names and t not in hooks:
                    errors.append(f"row '{feature}': `{t}` is not used by the plugin, hooks/*.ts (stale)")
        for tool, cell in zip(TOOLS, cells):
            s = next((s for s in STATUSES if cell == "same" or cell.startswith(s)), None) if cell else None
            if s is None or (s == "same" and cell != "same"):
                errors.append(f"row '{feature}', {tool}: '{cell[:40]}' must be 'same' or start with one of {STATUSES[1:]}")
                continue
            if s != "same" and len(cell) <= len(s) + 3:
                errors.append(f"row '{feature}', {tool}: '{s}' needs a reason")
            counts[tool][s] += 1
    for n, mod in sorted(names.items()):
        if n not in claimed and not (mod in modules and mod not in DECISION_MODULES):
            errors.append(f"`{n}` (core/{mod}) is used by Claude Code but no row of docs/PARITY.md claims it")
    for h in sorted(hooks):
        if h not in claimed:
            errors.append(f"hook `{h}` is registered by Claude Code but no row of docs/PARITY.md claims it")
    if args.summary or not errors:
        for tool in TOOLS:
            c = counts[tool]
            print(f"{tool}: " + ", ".join(f"{c[s]} {s.rstrip(':')}" for s in STATUSES))
    if errors:
        print("Parity check failed:", file=sys.stderr)
        for e in errors:
            print(f"  {e}", file=sys.stderr)
        return 1
    print(f"Parity: ok ({len(rows)} features, {len(names)} core names and {len(hooks)} hooks claimed)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
