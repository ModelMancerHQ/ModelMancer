# Design decisions

A short log of what ModelMancer decided and why. Newest last.

| Date | Decision | Why |
|---|---|---|
| 2026-12-11 | Quality first: never below the person's own model in the main conversation | Saving money must not cost answer quality |
| 2026-12-11 | Switch models only at task boundaries; change effort per message | A model switch rewrites the prompt cache; effort changes keep it |
| 2026-12-11 | Escalate effort before switching models, at most 2 automatic steps | Anthropic guidance: under-tried means more effort, a knowledge gap means a bigger model |
| 2026-12-11 | Never pick `max` or auto-pick Fable on credits or in headless runs | Cost risk without a person watching |
| 2026-12-11 | Local rules only, no extra model calls | Trust, privacy, speed; router studies show model-judged routing often does not beat rules |
| 2026-12-11 | Observe mode is the default | Let people see the picks before anything changes |
| 2026-12-11 | 13 task categories plus topics as a second axis, plus difficulty signals (scope, ambiguity, novelty, reversibility) | Topics map onto categories that carry benchmark data, so new topics need no new data |
| 2026-12-11 | Self-learning per repo and category, never below safety floors, with decay | Adapts to each person and codebase without risking quality on risky work |
| 2026-12-11 | Second-opinion Haiku classifier ships off | Turn it on only once replay data shows it helps |
| 2026-12-11 | Community learning ships in 0.1, opt-in: asks once after 15 tasks, sends nothing without a yes; counts only, capped, with Laplace noise on the device; a random rotatable install id | GDPR consent, trust, and useful defaults sooner |
| 2026-12-11 | Fable `auto` suggests but never spends on its own | Plans differ: some include Fable, some bill it as credits |
| 2026-12-11 | A bare paste and resumed-session summaries do not decide the category | The replay showed pasted logs and summaries trigger false high-effort picks |
| 2026-12-11 | Fail open; switch off after 5 internal errors in a session | A router bug must never block work |
| 2026-12-11 | Community defaults are reviewed by a maintainer and shipped in releases, never downloaded at runtime | Installs that do not share make no requests; a human checks every change; no remote control of routing |
| 2026-12-11 | Aggregation is robust: one contribution per install per week, per-cell caps, 10% trimmed sums, minimum installs and tasks, no cheaper starts on safety-floor categories | Resistance to poisoning and mistakes |
| 2026-12-11 | Second opinion: only below 0.4 confidence, at most 15 calls per session, 2.5 s timeout, care only goes up | Bounded cost and latency; a classifier mistake never lowers quality |
| 2026-12-11 | Step back to observe mode when two different requested models are answered by another | Another router, setting or gateway decides the model; fighting it helps no one |
| 2026-12-11 | Notices are rationed: none in headless runs, no repeats, at most six per ten minutes | Useful signals, never noise |
| 2026-12-11 | Every exported engine function must be tested; CI requires 95% API coverage | The test runner has no line coverage; the engine is pure, so this covers almost all of its code |
| 2026-12-12 | Small edits to documentation (typos, spelling, rewording, renaming a heading) classify as small edits, not writing; the small-edit ladder stays at Sonnet medium, not Sonnet low or Haiku (MM-22) | "readme", "docstring" and "comment" say where an edit is, not that a document is written. The report's pick for small precise edits is Sonnet medium; everything below it is estimated, Haiku is near-equal only on read-only checkable work, and a prose edit runs no check that would trigger escalation. On an Opus floor this already moves a typo fix from Opus medium to Opus low |
| 2026-12-12 | The delegation policy does not depend on reaching ModelMancer's `prompt.compose` hook (MM-23) | A plugin above can answer the system prompt without calling `next`. Once per conversation ModelMancer composes the prompt through every hook; if the policy is missing it sends it once as context with the prompt. Its own section is added once, last, on the session side |
| 2026-12-13 | Contribution format 3 and consent version 2: size bands, check, commit and undo counts per cell; a yes to older wording is asked again before anything more is sent; weekly totals of cells with 10+ installs are kept for research, published only from 30 | The owner wants ModelMancer to be the independent source of data on which model and effort is good enough for which work; consent stays first, labels and counts only, raw contributions still deleted after 26 weeks |
| 2026-12-13 | A commit's hash stays in the local receipt and is looked up in local git 7 to 14 days later; only a count is sent; if git cannot answer, nothing is guessed | The undo signal needs no identifier to leave the machine |
| 2026-12-15 | Four more kinds of work: business, finance, legal and steps in apps. Finance and legal never start cheaper | Work outside software was read as coding and started at the coding level or higher |
| 2026-12-15 | The second opinion reads every new task once the person said yes, at most 60 a session; its kind of work replaces the rules', risk found in software stays. Asked about once, in the row above the prompt | The rules are sure and wrong on work outside software, so asking only when they are unsure misses it |
| 2026-12-15 | On models that take effort per message, a raise inside a turn is announced for the next message, and Claude is asked in words to think the failure through meanwhile | Measured in live sessions: Claude Code keeps the effort a turn began with. Raises after a failing check looked applied and were not. A model switch does take effect at once |
| 2026-12-15 | A cheaper start is kept only after six trials that went well and cost at least 5% less, compared by typical cost (the mean of logarithms) within one size and only among tasks a trial could have been, helpers included; a tenth of the tasks keep the usual start | Three good tries can be luck, and less effort that needs more steps saves nothing. One huge task must not decide. Without tasks at the usual start there is nothing left to compare with |
| 2026-12-15 | The weekly risk is counted from the person's own last days, as a percentage in steps of 5, and not said before a week of readings. Time spent at the limit is left out | One pace in a straight line hides how uneven days are; a figure without data behind it would be a guess |
| 2026-12-15 | Checks are judged by the command that ran and what its output says, not by the exit code alone | A pipe hides a failing test behind a 0, and installing a test tool is no test |
| 2026-12-15 | A helper is suggested on Sonnet too, but only where the cost check finds that it saves | On Sonnet a helper at medium effort saves only when there is much to read |
