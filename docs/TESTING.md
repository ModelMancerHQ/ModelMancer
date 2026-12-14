# Testing and quality

```bash
claude plugin validate .              # manifest, types, what the hooks touch
claude plugin test .                  # all tests
node proxy/selftest.mjs               # the proxy over real sockets (Node 22.18 or later)
python3 -I scripts/api_coverage.py    # every exported engine function is tested
```

CI runs all four on every pull request, plus the command on Node and a secret scan ([.github/workflows/ci.yml](../.github/workflows/ci.yml)).

## Test suites

| Suite | What it covers | How |
|---|---|---|
| `tests/engine.test.ts` | Classification, planning, escalation, learning, fit check, receipts, second opinion; regression cases from wrong picks | Pure functions, no Claude Code needed |
| `tests/units.test.ts` | Each smaller building block of the engine, directly | Pure functions |
| `tests/community.test.ts` | Community learning: privacy of contributions, noise, validation, robust aggregation, poisoning resistance, safety floors | Pure functions with a seeded random source |
| `tests/data-format3.test.ts`, `tests/hooks-data.test.ts` | Contribution format 3 (size bands, quality evidence, consent version, history source), strict validation of every new field, the consent flow, and the 7-day undo check against a stubbed local git | Pure functions with fixed noise; the adapter with a stubbed `process.run` |
| `tests/providers.test.ts` | Provider tables, quality priors, outcome learning (Beta-binomial, minimum samples, safety floors), the pick per provider, provider cells in community contributions | Pure functions with a seeded random source |
| `tests/cli.test.ts` (tools) | Each coding tool's flags, environment and settings output against its documented syntax; recorded outcomes moving the pick | Pure functions |
| `tests/hooks.test.ts` | The adapter in Claude Code's test kit: model and effort rewriting, observe mode, helper agents, fail-open, the second opinion with a simulated model | `claude-code/testing` with mocked engine nouns |

## Coverage

Claude Code's test runner does not report line coverage. Instead, `scripts/api_coverage.py` checks
that **every exported function in `core/` is referenced by a test**, and CI requires at least 95%.
At 0.1.0 the figure is 100% (94 of 94). The engine is pure, so testing each exported function
exercises almost all of its code. The adapter is covered through the hook tests.

## Principles

- **Invented prompts only.** Tests never contain real prompts, code or client data. A wrong-pick
  report becomes a regression test written as an invented example.
- **Behaviour, not implementation.** Tests assert what a person would notice (the model and effort
  chosen, what is stored, what is sent), not internal shapes.
- **Privacy is tested.** Tests assert that receipts, issue drafts, exports and community
  contributions do not contain prompt text or repository names.
- **Determinism.** Randomness is injected (`rand` parameters) and time is a parameter (`env.now`), so
  every test is reproducible.

## Replay (maintainers)

Classification changes are also checked against a private replay of real prompts. The replay runs
locally and reports counts only (category shares, effort shares), and its fixtures never enter the
repository (`.replay/` is git-ignored). The 0.1.0 tuning brought the share of high-effort picks on
everyday prompts from 18% to under 5%.

## Manual check before a release

1. `claude --plugin-dir .` in a scratch repository, mode `observe`: the status line shows picks.
2. `/mancer on`, then a small edit, a debugging task and a migration: each gets a sensible pick
   (`/mancer why`).
3. `/mancer receipt`, `/mancer fit`, `/mancer share preview` show sensible output.
4. `/clear`, then a new task: a fresh task starts and the previous one has a receipt.
