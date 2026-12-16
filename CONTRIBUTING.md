# Contributing to ModelMancer

Thanks for helping. ModelMancer is only as good as its evidence and its task signals, so the most
valuable contributions are better signals, ladder corrections backed by evidence, and reports of
wrong picks.

## Getting started

You need [Claude Code](https://claude.com/claude-code) 2.1.335 or later. There are no other
dependencies.

```bash
git clone https://github.com/ModelMancerHQ/ModelMancer
cd ModelMancer
claude plugin validate .
claude plugin test .
```

To try your changes in a session without installing them:

```bash
claude --plugin-dir .
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first: it explains the split between the pure
engine (`core/`) and the adapter (`hooks/`).

## Rules

- **Evidence for data changes.** A change to a quality table, ladder or price cites a source: a
  benchmark, official documentation or a reproducible measurement. Mark estimates `/* est */`.
- **Quality first.** A change must not lower quality on risky work (security, migrations,
  debugging, architecture) to save cost.
- **Privacy.** No prompt text is stored or sent. Tests and fixtures use invented prompts, never real
  ones.
- **Engine stays pure.** No clock, network, file or randomness access in `core/` except through
  parameters.
- **Fail open.** Anything in the adapter that can throw goes through `safe()`.
- **Tests.** Every classification fix comes with a test written as an invented example. Every new
  exported function in `core/` needs a test: CI checks this (`scripts/api_coverage.py`).
- **Every tool, every change.** Logic, tuning and fixes made for Claude Code go to OpenCode,
  Gemini CLI, the proxy and `modelmancer route` too, wherever the tool can take them. Update the
  feature's row in [docs/PARITY.md](docs/PARITY.md) in the same change: CI
  (`scripts/parity_check.py`) fails when Claude Code uses a core function or hook no row claims.

## Pull requests

1. Open an issue first for anything larger than a fix, so we can agree on the approach.
2. Keep pull requests focused: one change, with tests and a CHANGELOG entry.
3. CI must pass: validation, tests, API coverage and a secret scan.
4. Describe *why*, and for data changes, link the evidence.

## Reporting a wrong pick

Type `m:wrong too weak`, `m:wrong too strong` or what would have been right in Claude Code. `/mancer wrong` then shows an anonymous
report (no prompt text, code or paths) that you can paste into a
[wrong-pick issue](https://github.com/ModelMancerHQ/ModelMancer/issues/new?template=wrong_pick.yml).

## Style

TypeScript, strict, two-space indent, single quotes, no semicolons, lines up to about 160
characters. Comments explain *why*, not *what*. Name constants instead of using magic numbers.
