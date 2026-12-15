# Roadmap to 1.0

Status markers: ✅ done · 🔨 in progress · ⬜ to do · 🙋 needs the maintainer (accounts, approvals, decisions)

## 1. The brain (core engine)

| | Task |
|---|---|
| ✅ | 17 task categories with evidence-based ladders, topics as a second axis, difficulty signals |
| ✅ | Planner: quality target at the lowest cost, including the cache cost of switching models |
| ✅ | Message kinds (new task, follow-up, approval, progress, positive, negative), overrides `m:…` |
| ✅ | File-risk routing, team rules (`.modelmancer.json`) |
| ✅ | Failure-type escalation (mechanical, logic, environment, flaky), at most 2 automatic steps |
| ✅ | Think high, type low; pace awareness; cache-expiry timing; context diet and handoff |
| ✅ | Risk reminders; pre-commit second opinion; receipts; forecast; fit check |
| ✅ | Self-learning: starting points per repo and category, vocabulary from corrections, decay, safety floors |
| ✅ | Replay of real prompts used for tuning (fixtures kept out of the repo) |
| ✅ | Confidence score per decision (how sure the classifier is) |
| ✅ | Second-opinion classifier: low-confidence prompts only, **off by default**, budget-capped, timeout, fallback |
| ✅ | Community learning: opt-in, counts only, on-device noise, weekly upload, robust aggregation, reviewed defaults shipped in releases |
| ✅ | Community service deployed (`community.modelmancer.dev`) and `COMMUNITY_URL` set |
| ⬜ | Helper-agent outcomes feed learning (which agent model worked) |
| ✅ | German requests read by the same rules as English ones |
| ⬜ | More languages |
| ⬜ | Replay harness as a reusable dev tool (reads local transcripts, prints counts only, never commits them) |

## 2. The Claude Code plugin

| | Task |
|---|---|
| ✅ | Hooks: prompts, model requests (model and effort), helper agents, tools, compaction, `/mancer` |
| ✅ | Observe mode default, fail-open, circuit breaker after repeated errors |
| ✅ | `$.mancer` interface for other plugins (numbers only) |
| ✅ | Validator clean; 72 tests; 100% API coverage |
| ✅ | `/clear` ends the task with a receipt and starts over |
| ⬜ | Plan mode: not exposed to plugins in 2.1.335; planning is detected from the request's words |
| ⬜ | Headless (`claude -p`) and teammates/workflows: conservative behaviour |
| ✅ | Detect another router or setting overriding the model and step back to observe |
| ✅ | Rationed notices; quiet in headless runs |
| ⬜ | Stored-data versioning and migration; toast rate limits |
| ✅ | Icon; README, architecture, privacy, security, testing docs; issue and PR templates; CI |
| ⬜ | README screenshots (need a live session) |
| 🙋 | **Live test in a real session** (proves per-request model switching works) |

## 3. ModelMancer Pro

A paid add-on builds on this plugin: deeper self-learning, cost per project and client, savings
reports, team analytics and cloud-provider reporting. See https://modelmancer.dev/pricing.
