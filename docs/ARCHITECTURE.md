# Architecture

ModelMancer has two layers: a **pure engine** that holds all the decisions, and a **thin adapter**
that connects it to Claude Code. The split is the most important design rule in the codebase.

```mermaid
flowchart TB
  subgraph Claude Code
    E[Events: prompt.submit, turn.step,<br/>agent.spawn, tool.call, session.*]
  end
  subgraph "hooks/ (adapter)"
    H[Hooks] --> ST[(Plugin store:<br/>learned, receipts, log)]
  end
  subgraph "core/ (pure engine, no I/O)"
    CL[classify.ts] --> SE[session.ts<br/>state machine]
    PA[paths.ts] --> SE
    FA[failures.ts] --> SE
    LE[learn.ts] --> SE
    CO[community.ts] --> SE
    SE --> PL[planner.ts]
    MO[models.ts<br/>data] --> PL
    SE --> RE[report.ts]
  end
  E --> H
  H -- "state, Env" --> SE
  SE -- "new state, model + effort" --> H
```

## The engine: `core/`

Every function in `core/` is deterministic. Each takes state and inputs and returns new state.
Nothing in it reads the clock, the network, the file system or randomness, except where those are
explicit parameters (`env.now`, an injectable `rand`). That makes every decision reproducible in a
unit test, and lets the adapter change without touching the logic.

| Module | Responsibility |
|---|---|
| `models.ts` | Data: prices, quality per kind of work and effort, ladders, model ids per provider, `DATA_AS_OF`. Every number cites its source in the evidence report. |
| `classify.ts` | Reads a prompt: separates the person's own words from pastes, logs and quotes, then scores signals into a category, difficulty bump, risk, *plan first* and confidence. Also classifies helper agents and inline overrides. Its parts: `classify-signals` (what it is about), `classify-reply` (new work, go-ahead, praise, complaint), `classify-routine` (the steps that take no thought), `classify-words` (shared word lists), all imported through `classify.ts`. |
| `planner.ts` | Picks the cheapest model and effort expected to reach the quality target for the category, at no less than the person's own effort and keeping their model when the estimates are close, including the cache cost of switching models and the extra reading higher effort takes (`effortReadFactor`). Of each model it takes the lowest effort that reaches the target; between models, costs within 10% are a tie that goes to quality. `rungBelow` is one effort step under a ladder's lowest rung, for cheaper starts. A switch is priced at what writing the conversation to the new model's cache costs, for one hour where it is kept that long (`Situation.cacheHour`). |
| `session.ts` | The state machine: tasks start, escalate and finish; per-request effort; quota tracking; forecast; fit check; context advice; `/clear` and compaction. Stretch mode (`stretchWanted`: one step cheaper for routine work near a subscription limit that would run out before it resets; `levelOf` in `learn.ts` is the level a task really started at; `Task.cheaper` says whether the cheaper step changed what runs), the fresh-session nudge (`freshNudge`, with its back-off), the person's 👍/👎 (`giveFeedback`) and the commit reviewer's verdict (`reviewVerdict`). How long the prompt cache lives (`cacheTtl`): what the last cache write or Claude Code's own figure (`withCacheInfo`) says, else one hour on a subscription within its plan and five minutes otherwise; `cacheNote` is the status line's word on it. Trials (`trialWanted`, setting `trials`, on mode only): one in five tasks of a kind that keeps going well starts one step lower (injected random source), and `redoes` on a receipt names the earlier task it had to fix, so `weekSums` in `report.ts` takes its cost off the saving. Its parts by topic: `session-state`, `session-pick`, `session-work`, `session-helpers`, `session-fit`, `session-nudges`, all imported through `session.ts`. |
| `german.ts` | German work words turned into English for the reading rules only; in memory, the first 4,000 characters |
| `notices.ts` | How often notes may show, shared by Claude Code and OpenCode |
| `scope.ts` | Task size from three kinds of evidence: the person's words, the repository (files in the named area and files importing them) and Claude's own task list. Prompt length is deliberately not evidence. |
| `estimate.ts` | The work estimate: requests (from the plan, past tasks of the same size, or starting guesses), dollars from a per-turn model that includes context size, and limit percent through the rate measured on this computer (`ledger.ts`). During a task the measured pace takes over. Range calibration (`learnRange`, `calibrated`). |
| `plan.ts` | The plan the person states with `/mancer plan` (Claude Code does not tell plugins the plan or seat): a fixed label for shared rate bands, and the key to a release's pooled starting rate until the person's own is measured. |
| `ledger.ts` | The spend log: every session's and helper's spend on this computer beside the limit readings; the limit rates it supports (pooled, other use left out, per model once trusted), active hours for the weekly pace, the risk of running out before the reset (`weeklyRisk`), and the cross-check of our cost with Claude Code's estimate. Local only; with sharing on, the measured rate leaves only as a 25% band (`rateBand`). `startingRates` uses a pooled rate for the stated plan until one is measured. |
| `paths.ts` | File-risk rules (migrations, auth, payments, infrastructure) and team rules from `.modelmancer.json`. |
| `failures.ts` | Classifies check failures (mechanical, logic, environment, flaky) and decides the next step. |
| `shell.ts` | Reads a command line: the commands in it (through pipes, `bash -lc` and a project's own scripts), which of them is a check, and which files it writes. |
| `handback.ts` | What a helper hands back: Claude Code's notice of finished background work, and whether a report is complete enough to rely on. |
| `learn.ts` | Self-learning: starting points per repository and kind of work, with decay and safety floors; a cheaper start only after trials that held up and cost less (`trialsHeld`, `costRatio`), among like tasks of one size (`comparedAs`), with a tenth of the tasks held back at the usual start (`heldBack`); a hashed vocabulary from corrections. Judging outcomes: the person's 👍/👎 comes first ("cost more than needed" is a good result that teaches the vocabulary to go cheaper); a review that found issues counts as an objection, a clean one backs a commit fully. Evidence goes to the level a task really started at (a cheaper step that changed nothing counts as the usual start); a stretched task never seeds its start. The usual start moves down only where trials or stretch mode showed that less is enough (`trialDue`, `trialsHeld`); `startOutcome` is what a task that started cheaper says about that level once something raised it (a failed check: not enough; its files or the person, `noteLift` in `session.ts`: nothing). No single task makes a cheaper start the usual one, and work below the usual start goes back up sooner (`BAD_RATE_BACK`). `withoutUntested` drops, once, the good results for cheaper starts that were gathered before 0.5.11, when those ran at the usual setting. |
| `community.ts` | Opt-in community learning: building noisy contributions (`community-build.ts`), validating them (`community-validate.ts`, the format and its limits), robust aggregation (`community-aggregate.ts`, run by the community service only), blending pooled defaults with local learning (`community.ts`, which offers the three parts as one module). Feature counts (stretch outcomes, review verdicts per trigger, 👍/👎 against the guessed outcome, fixed reasons, nudges) are noised like the rest; pooled, they mark kinds of work where stretch went wrong too often (`stretchUnsafe`) and feed the maintainer's weekly insights. |
| `second.ts` | The optional second-opinion classifier: when to ask, what to send, how to merge the answer (it names the kind of work; what the words found risky in software stays). |
| `delegation.ts`, `review.ts` | The delegation policy text, helper-brief checks, and the commit review. |
| `similar.ts` | Estimate from the most similar finished tasks (receipts), blended with the work estimate. |
| `agents.ts` | Agent definitions: whether an agent's file names a model of its own, which ModelMancer then keeps |
| `split.ts` | Splitting a task before it starts: suggests moving independent read, terminal or review parts to helper agents on a cheaper model when the cost check says it saves enough. Never lowers the main conversation's model. |
| `advice.ts` | Lessons from finished tasks (numbers, labels and hashed words, never prompt text) for an outside learner such as ModelMancer Pro, and the rules that bound the advice it hands back. |
| `policy.ts` | Team policy from a dashboard (through Pro): validated whole; floors per path (model, effort, review, risk) and per kind of work that only add care, and the team's model per kind of work (`modelFor`, applied in Claude Code and in the other tools' adapters). Fable floors apply only where the plan includes Fable. |
| `community-defaults.ts` | The pooled community defaults shipped with a release, after a maintainer reviewed them. Never fetched at runtime. |
| `providers.ts` | Per-provider tables (models, effort scale, prices and price rules by date or prompt size, token use per effort, general index, strengths per kind of work, each provider's `rule` in plain words) and the pick for each provider. Per-provider learning: outcome counts per provider, model, effort and kind of work, and per tool and codebase type (`slices`), with the fallback `evidenceFor` (tool and codebase → tool → provider → prior) and `confidenceOf`. |
| `codebase.ts` | The coarse codebase type (main language, size bucket, tests yes/no) worked out from tracked file names, and the fixed list of coding tools. Only labels, never names. |
| `verdict.ts` | The day-one new-model notice: per kind of work, switch, keep or no verdict yet, from the person's own results on this machine only, never from published scores. (The full verdict with benchmarks and pooled data is ModelMancer Pro's.) |
| `replay.ts` | History replay (`/mancer replay`): reads Claude Code's transcript lines (`parseLog`, tolerant: unreadable lines are skipped and counted), replays each conversation through the session engine as the live plugin would have seen it (`replayTasks`: one record per task with its ISO week, kind of work, what ran, the pick, tokens, minutes, estimated costs and outcome signals; never text), sums them (`summarizeReplay`) and bounds the work (`readPlan`: 200 conversations, 50 MB, newest first). The adapter reads the files with `$.fs` from the folder of the session's own transcript (`$.session.info().transcriptPath`). |
| `report.ts` | Every text a person sees: status, receipts, forecast, fit check, learned summary, issue drafts, the weekly report and the Monday note. |

## The command: `cli/`

A second adapter, for tools other than Claude Code. `cli/route.ts` is pure: it builds the engine's
`Env` from what the caller passes (the repository's files, `.modelmancer.json`, provider, floor),
runs `onPrompt` with `asTask` (the input is always a task), `applied` and `fitCheck`, and renders
the answer. `cli/main.ts` does the I/O on Node: arguments, standard input, `git ls-files` and the
bounded `git grep` for importers, both run without a shell. `cli/modelmancer.mjs` registers
`cli/resolve.mjs` with `module.registerHooks` (synchronous; the command needs Node 22.18 or later, where type stripping is on by default), which lets Node
load the engine's extensionless TypeScript imports directly.
`tests/cli.test.ts` covers the pure part; the Node entry is not run by the test kit.

`core/providers.ts` holds a table per provider (models, prices, effort values, published scores)
and picks for another provider from its own table: the engine's Claude pick sets the quality the
task needs, and the cheapest model and effort of that provider expected to reach it wins. Priors
come from the Artificial Analysis Intelligence Index carried to each kind of work through Claude's
measured points at the same effort; recorded outcomes (`modelmancer record`, receipts, pooled
community counts) update them with a Beta-binomial posterior past the start learning's minimum
samples. `cli/tools.ts` has each coding tool's documented flags, environment variables, settings
file and model ids; `render` prints them. [PROVIDERS.md](PROVIDERS.md) has the method and sources.

## The proxy: `proxy/`

A third adapter, for tools that only let you set an API base URL. `proxy/server.ts` runs an HTTP
server on 127.0.0.1 only. For each request, `proxy/rewrite.ts` reads which API it speaks, the
person's newest words and the token usage of the answer, and writes the model and effort into the
body; `proxy/handler.ts` gets the pick from the engine OpenCode and Gemini CLI use
(`adapters/engine.ts`, one pick per task, per provider), sends the request upstream and streams the
answer back. It holds no key: the tool's own authorization header is passed on unchanged and never
logged. Receipts (numbers only) are appended to a local file. `node proxy/selftest.mjs` checks it end
to end against a local stand-in upstream; CI runs it.

## The community service: `community-server/`

A Cloudflare Worker with a D1 database that receives the opt-in weekly contributions
(`core/community-build.ts` builds them, `core/community-validate.ts` checks them) and pools them into defaults (`core/community-aggregate.ts`). It stores exactly the
validated contribution: no IP addresses, headers or cookies. Reading the pool needs a secret.
Contribution format 2 adds outcome counts split by tool and codebase type; format 3 adds the consent version and per cell size bands, check, commit, undo and explore counts (`tallyReceipts`, `withEvidence`), and `core/settle.ts` holds the pure parts of the 7-day undo check (the git lookups run in `hooks/learning.ts`). The service also keeps weekly totals of cells with 10 or more installs (`community-server/weekly.ts`); they are published
only per cell with 30 installs, under a published parent cell, and with the left-out installs
none or 30 or more (`publishable`). A
weekly job emails the maintainer a proposal when the pool would change the shipped defaults; a
release ships reviewed defaults in `core/community-defaults.ts`. Its README covers the routes and
deployment, and [PRIVACY.md](PRIVACY.md) what is collected.

## The adapter: `hooks/`

The adapter owns everything with side effects: hooks, the plugin store, notices, the status line,
the optional model call and network upload. `register.ts` holds the hooks themselves, in the order a
session meets them; what they do lives beside it, by topic:

| File | Holds |
|---|---|
| `context.ts` | the settings, the session's state (`Ctx`) and the engine's view of it (`env`) |
| `stored.ts` | what is kept between sessions: checked on reading, saved as changes |
| `learning.ts` | what finished tasks, spending and limit readings teach |
| `helpers.ts` | the delegation policy, helper agents' own models and their effort |
| `reading.ts` | reading a new task with a small model, after a yes |
| `notices.ts` | notices, the status line, the weekly note, the version check |
| `rows.ts` | the questions in the row above the prompt |
| `sharing.ts` | anonymous counts, after a yes |
| `replay.ts` | `/mancer replay` |
| `command.ts` | `/mancer` |
| `noun.ts` | `$.mancer`, for other plugins |

Its rules:

- **Fail open.** Engine work runs inside `safe()`. On an error the hook passes the event through
  unchanged and counts the error. After five errors ModelMancer switches itself off for the session.
- **Top-level functions only.** Claude Code's validator requires every function that receives `$`
  to be a top-level declaration, so per-session state lives in one `Ctx` object passed explicitly. A function that takes `$` and is
  used from another file is a `function` declaration, never an arrow function in a `const`.
- **No prompt text in storage.** Persisted data is numbers and labels. The decision log stores
  categories and reasons, never the prompt.
- **Notices are rationed.** `toast()` shows nothing in headless runs, drops repeats, and shows at
  most six notices per ten minutes. On top of that each notice has its own limit: the stretch note
  once per session, the fresh-session nudge once an hour (it replaces the context tip, and goes quiet
  for a week after three passed over), the Monday note once a week.

### Hooks

| Hook | What ModelMancer does |
|---|---|
| `session.start` | Lists the repository's tracked files (`git ls-files`, local, capped at 50,000) for sizing tasks; detects the provider, loads stored learning and team rules, registers `/mancer`, asks once about community sharing, uploads the weekly contribution if the person opted in |
| `prompt.submit` | Classifies the message, starts or continues a task, records finished tasks, handles `m:` overrides, shows the fit check; attaches risk reminders (and, when needed, the delegation policy) as context on the way down |
| `prompt.compose` | Adds the delegation policy (in `on` mode): after the sections the hooks beneath answered, once, on the session side of the cache boundary, and notes that the system prompt carries it (a `/context` measurement or a teammate's render does not count). Until it has, `prompt.submit` sends the policy once as context instead, and again after compaction or `/clear`: so where a host sends its own system prompt (the desktop app) or a plugin above answers `prompt.compose` alone, the model still gets it. Only this hook can tell: `$.prompt.compose` skips the calling plugin's own hooks |
| `turn.step` | Sets model and effort for each main-conversation request (Claude Code keeps the effort a turn began with on models that take it per message, so a change waits for the next message and the status line says so); records usage and quota; warns once if a task turns out bigger than estimated |
| `agent.spawn` | Picks a model and an effort for helper agents, unless a model was named in the call or the agent has its own (a few built-in ones do; otherwise its definition is read where the agent comes from, `core/agents.ts`; one that cannot be read is left alone); the effort is set on each of the helper's requests (`turn.step`), unless the agent has its own or a workflow started it |
| `tool.call` | Counts the steps of Claude's task list (`TodoWrite`, `TaskCreate`) for the work estimate; raises effort for risky files; holds a commit once for review (risky files, work done cheaper than usual, 8+ files, or where a learner says so) and reads the reviewer's `REVIEW: CLEAN`/`ISSUES` line; reads check results for escalation; suggests a helper after a streak of reading, counts files a command wrote, and checks a helper's report |
| `ui.render` (`AbovePrompt`) | The 👍/👎 row: only after a task that changed files or took 8+ requests, never while Claude works, gone at the next message; after three passed over in a row, only every fifth task |
| `session.compact`, `session.end` | Handles compaction and `/clear`, and saves |
| `engine.create` | Exposes `$.mancer` to other plugins (ModelMancer Pro): receipts, status, limits and this machine's learning (numbers only); `classify` (labels for a text); `setPeers` (learning from the person's other machines, merged for decisions only and never stored, floors kept); `setDefaults` (fresher community defaults, validated); `lessons` (what finished tasks taught: numbers, labels, folder names and hashed words, never prompt text); `setAdvice` (advice from a learner such as ModelMancer Pro, validated whole and applied only within the safety rules in `core/advice.ts`); `setTeamRules` (a team's dashboard rules, `core/policy.ts`: floors, and the team's model per kind of work where an admin turned it on; in memory, refused whole when malformed). See `types/index.d.ts` |

### Delegation policy per tool

The same rules (`core/delegation.ts`, `delegationPolicyFor`) reach every tool whose model starts
helper agents and whose helpers ModelMancer gives a model:

| Tool | How the model gets the policy | After compaction |
|---|---|---|
| Claude Code | System prompt (`prompt.compose`); beside the prompt where the system prompt does not carry it | Kept in the system prompt; sent again beside the prompt otherwise |
| OpenCode | Appended to the system prompt of every agent-loop request of the main session (`context` hook, on mode); helpers do not get it | Part of every request, so still there |
| Gemini CLI | None yet: its sources do not confirm subagents a model starts, and ModelMancer gives them no model of their own (they share the task's pick) | |
| Proxy (Codex, Copilot, Aider, Cline, ...) | None: the proxy changes the model of a request, never the text the model reads | |
| `modelmancer route` (Antigravity, Kiro) | None: the model is chosen when the tool starts; ModelMancer sees no prompt | |

A change to the policy or to when it is sent goes to every row above, or the table says why not.

## The work estimate

Prompt length does not predict usage: almost all of a task's usage is Claude's working loop, and
every turn rereads the conversation. So the fit check predicts the work, in five steps:

1. **Size** (`scope.ts`): small, medium or large, from the words ("entire", "migrate", a single
   named file), from the repository (how many files the named area has and how many files import
   them, a local `git grep` capped at 1.5 seconds and run after the prompt, never before it), and,
   as soon as Claude writes a task list, from its number of steps, which outweighs everything else.
2. **Requests** (`estimate.requestsFor`): plan steps × requests per step, or the typical and
   high counts of this person's past tasks of the same size, or starting guesses (`PRIORS`)
   until three tasks of that size have finished.
3. **Dollars** (`estimate.dollarsFor`): each request at API prices for the chosen model and
   effort, rereading a context that grows with every turn. This makes the cost of a long
   conversation visible, and suggests a fresh session when that would save 25% or more. Cache
   writes are priced by how long they are kept (five minutes 1.25x input, one hour 2x), from each
   response's split. Where Claude Code's own estimate (`/cost`) differs from ours by more than 5%
   over three sessions or more, ours is scaled to match (`ledger.costScaleOf`).
4. **Limit percent**: dollars × the limit rate measured on this computer (`ledger.ts`): every
   session and helper agent adds its spend to one local spend log beside the limit readings, and
   the rate is the limit points that moved divided by the dollars spent over the same stretches,
   pooled (stretches where the limit did not move count too; stretches where it moved with
   nothing spent here are other use, left out). A model gets its own rate once enough stretches
   were spent almost all on it. Until 4 points have moved, there is no percent. Per-task readings
   are not used: the limit moves in whole points and other sessions move it too.
   The weekly pace forecast pools every session's readings and spreads the pace per active hour
   over the share of hours this person is usually active. The risk of running out before the reset
   (`weeklyRisk`) goes through every way the days left could go if each were like one of the last
   14, at a calmer, the same and a busier pace. It needs 7 days of readings.
5. **Similar tasks** (`similar.ts`): at the start of a task, the person's own receipts of the same
   kind of work and provider, from the last 90 days, with a known cost, are ranked by distance
   (size, files changed, plan steps, same repository, recency; never prompt text). With at least
   five, the nearest eight give a range (weighted 20th to 80th percentile of their actual dollars,
   requests and limit percent). It is blended with the steps above in log space, with weight
   n/(n+5) to the neighbours, before the advice correction (`advice.applyCorrection`) is applied.
   The fit check says "from N similar past tasks" when it did.

During a task the measured cost per request blends in with weight k/(k+3) after k requests, a
fail-fix-test loop widens the range, and only the remaining work is compared with the limit left.
If the task turns out bigger than it looked, ModelMancer says so once. Receipts record the size,
files changed, plan steps and the starting estimate, so accuracy can be measured: after every real
task the typical and high figures are nudged (per kind of work and size, and per size across all
kinds) until about half of tasks cost more than the typical figure and one in five more than the
high one (`estimate.learnRange`; a learner's own correction, such as ModelMancer Pro's, is used
instead where it has one). `/mancer fit` shows how the last 30 estimates did and what the limit
rate rests on.

## Data flow for one task

1. `prompt.submit`: `classify.readTask` reads the person's own words. `session.onPrompt` decides
   whether this is a new task, a follow-up, an approval or a correction, and `planner.plan` picks a
   starting model and effort.
2. `turn.step`: for each request, `session.applied` returns the model and effort (effort may vary
   per message, the model only at task boundaries).
3. `tool.call`: risky paths and check failures feed `session.onFileChange` and `session.onCommand`,
   which may escalate.
4. The next new task finishes the previous one. `session.finish` builds a receipt (cost, quota used,
   outcome, and a baseline of what the person's own model would have cost), and `learn.recordOutcome`
   updates the starting point. `learn.judgeOutcome` reads the outcome from the task's signals
   (objections, praise, approval, checks at the end, commits, reverts); a good result backed only by
   a commit counts half (`learn.outcomeWeight`).
5. Problems found later: the plugin keeps the changed files of tasks finished in the last 3 days
   (`Env.recent`, this machine only). A later fix to those files, or a failing check naming one of
   them, sets `State.rework`, and the plugin marks that earlier task as gone wrong once.

## Why rules and not a model?

Classification runs on every prompt, so it must be fast, free, private and predictable. Published
router studies show that model-judged routing often does not beat good rules for this kind of
coarse decision. It holds for coding. For other work (writing, business, steps in apps) the words people use are too
varied for rules, so the optional second opinion asks a small model about each new task, after a yes.

## Testing

See [TESTING.md](TESTING.md).
