<div align="center">

[![ModelMancer: every Claude Code task finds its step. A crow on three steps, low, medium and high; this request: Opus high, data migration.](assets/social-preview.png)](https://modelmancer.dev)

# ModelMancer

**Every Claude Code task finds its step: the right model and effort, chosen automatically.**

A Claude Code plugin that reads what you are working on and sets the model (Fable, Opus, Sonnet, Haiku)
and effort (low → max) for your conversation and every helper agent. Quality first, then cost.
It learns from how your tasks turn out.

[Website](https://modelmancer.dev) · [How it works](https://modelmancer.dev/how) · [Pricing](https://modelmancer.dev/pricing) · [FAQ](https://modelmancer.dev/faq)

[![CI](https://github.com/ModelMancerHQ/ModelMancer/actions/workflows/ci.yml/badge.svg)](https://github.com/ModelMancerHQ/ModelMancer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-8A63D2)
![No runtime dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

</div>

![Demo: four Claude Code requests, each with its own model, effort and cost estimate. A README typo gets Opus low (about $0.08); a checkout bug that only happens in Safari gets Opus high (about $0.42), and its search goes to a helper agent on Sonnet medium, about 32% cheaper for that part; a billing architecture gets Opus xhigh (about $0.56); a payments rewrite gets Opus high (about $1.40) and a fit-check warning that it is tight for the 7% of the weekly limit left.](assets/demo.gif)

<sub>The picks, costs, helper and warning are ModelMancer's output for these prompts; costs are its estimates at API prices, and the usage is an example week.</sub>

---

## Contents

- [Why](#why) · [How it works](#how-it-works) · [Install](#install) · [Try it](#try-it) · [Features](#features)
- [Commands](#commands) · [Settings](#settings) · [Team rules](#team-rules-modelmancerjson) · [Other tools](#other-coding-tools)
- [Privacy](#privacy) · [Evidence](#evidence) · [FAQ](#faq) · [Contributing](#contributing)

## Why

Most people pick one model and one effort level and keep them all day. That overpays for renames
and typo fixes, and under-powers the work that matters: a database migration or an auth fix runs on
the same settings as a typo. Picking by hand is tedious, and the right choice depends on evidence
few people have time to read: benchmarks per kind of task, effort-versus-quality curves, and
prompt-cache prices.

ModelMancer makes that choice for you, every task, and shows its reasoning.

## How it works

```mermaid
flowchart LR
  P[Your prompt] --> C[Classify<br/>17 kinds of work,<br/>topics, difficulty, risk]
  F[Files touched,<br/>test failures] --> C
  C --> PL[Plan<br/>quality target at the<br/>lowest expected cost]
  L[Learned starting points<br/>per repo and kind of work] --> PL
  PL --> A[Apply<br/>model + effort per request,<br/>per helper agent]
  A --> O[Outcome<br/>receipts, fit check,<br/>escalation]
  O --> L
```

- **Rules, not a model.** Classification is fast, local and deterministic. Optionally
  a [small model reads each new task](#settings) too. That is off until you say yes.
- **Quality first.** Never goes below your own model in the main conversation, nor below your own effort on it when
  that is high or more. Effort changes per
  message. Models change mostly at task boundaries, so the prompt cache survives. Within a task, a
  switch happens only for a reason (an escalation or a risky file), and at most once.
- **Fails open.** Any internal error falls back to Claude Code's normal behaviour. After repeated
  errors ModelMancer switches itself off for the session.
- **Starts in observe mode.** It shows what it would pick and changes nothing until you switch it on.

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## Install

```text
/plugin install modelmancer --marketplace ModelMancerHQ/ModelMancer
```

Or add it from the [Claude directory](https://claude.ai/directory?q=ModelMancer) on claude.ai:
Claude Code picks it up at its next start. That needs Claude Code signed in with claude.ai; with an
API key, Bedrock, Vertex AI, Foundry or a gateway, use the command above. ModelMancer Pro installs
the command's copy, which Claude Code then runs in place of a copy from the directory.

Watch it in observe mode for a day. After enough tasks where it would have picked differently, a
row above the prompt asks once whether to let it pick (**Turn on** or **Keep watching**). Or switch
it on yourself:

```text
/mancer on
```

New sessions keep that choice; `/mancer observe` goes back to watching. It is the `mode` setting in
`/config`, under ModelMancer, so a company's managed settings can still fix it.

## Keep it up to date

Added from the Claude directory, it updates by itself: Claude Code fetches the new version when it
starts, once the directory lists it.

Installed with the command, Claude Code does not update it from GitHub by itself until you turn it
on, once: run
`/plugin`, open **Marketplaces**, choose `modelmancer` and enable auto-update. New versions then
arrive in the background; `/reload-plugins` (or a new session) starts using them. To update by
hand instead: `/plugin update modelmancer@modelmancer`.

ModelMancer also tells you itself when a new version is out: at most once a day, when a session
starts, it asks modelmancer.dev for the latest version. It sends only its own version number and
whether this is its first check of the week and of the month, nothing else (no id, account, code or
prompts); the server keeps only a count per day and version. `/mancer version` shows what it found.
Turn it off with the `versionCheck` setting in `/config`, or `DO_NOT_TRACK=1`.

Requirements: Claude Code 2.1.335 or later. Works with Claude subscriptions (Pro, Max, Team,
Enterprise), the Claude API, Amazon Bedrock, Google Vertex AI, Microsoft Foundry and gateways. It
only picks models your provider offers, and learns if one turns out to be unavailable.

## Try it

Three prompts to see what it does. Watch the status line and `/mancer receipt`:

1. `fix the typo in the README heading`: a small edit, so it takes a light setting such as Opus
   low instead of your default.
2. `find the root cause of the flaky login test`: debugging, a safety-floor kind of work, so it
   never starts below your default and steps up if a check fails.
3. `add a database migration that renames the invoices total column`: a migration, so it raises
   effort, and before the commit it tells you once that a review may be worth it.

ModelMancer runs as a Claude Code hooks module (`hooks/`, TypeScript read by Claude Code
itself): no shell scripts, no binaries, and no network requests apart from the daily version check
(its version number and two yes/no flags; you can turn it off) unless you switch on an optional feature.

## Features

| | |
|---|---|
| **Picks per task** | 17 kinds of work, each read for size, difficulty and risk: coding, small edits, debugging, review, security, architecture, reasoning, research, writing, reading, orchestration, terminal work, long context, business, finance, legal, and steps in apps such as Jira, Gmail or a calendar. Size comes from your words, the files involved and Claude's own plan; risk from the files a task touches. Each kind of work has an evidence-based ladder of model and effort. |
| **Counts the real cost** | Compares options on expected quality *and* cost, including the prompt-cache cost of switching models (the cache lives an hour on a subscription, five minutes otherwise), so it raises effort on the same model when that is cheaper than switching, and the extra steps and reading that higher effort takes. Of one model it takes the lowest effort that does the job, however long the conversation is. |
| **Risky files** | Editing migrations, auth, payments, secrets or infrastructure raises effort automatically (from your next message on current Claude models). |
| **Smart escalation** | Reads *why* a check failed. Mechanical errors retry; logic errors get more effort; the same failure again gets a stronger model; flaky tests become a debugging task. At most two automatic steps, then it asks you. On current Claude models, Claude Code applies a change of effort from your next message; a stronger model takes over at once. |
| **Splits work before it starts** | When a new task has a part a helper agent can do more cheaply, such as a wide search before a change, it works that out and notes it in `/mancer log`. It considers a split only for medium or larger tasks, and only when its cost check expects at least 25% savings on that part. It never splits follow-ups or chained edits, and never lowers the main conversation's model. During a task it notes where a helper would fit: after 6 reading steps in a row or a large amount of text, up to three times, where the cost check says a helper saves, and after huge command outputs. |
| **Think high, type low** | Plans one effort level higher, then builds at the normal level on the same model. |
| **Helper agents** | Each agent gets a model and an effort for its job: searching and reading cheaply, reviews and decisions carefully. A model or an effort you set for an agent yourself is always respected. |
| **Review before commit** | Before a commit that touches risky files, work done at a cheaper setting than usual, or 8 files or more, a note on screen says once that a review may be worth it. The commit goes ahead as Claude asked. |
| **Stretch mode** | On a subscription, when a usage limit is close (85% or more) and would run out before it resets, routine work starts one step cheaper (Opus low instead of medium, for example) so your limit lasts. It never applies to security, debugging, architecture, reasoning or risky work, a failing check steps up as usual, and your own higher effort, a pin or a team rule still holds. It tells you once per session; `/mancer stretch off` turns it off for the session. ModelMancer Pro learns which kinds of work go wrong in stretch mode and skips them. |
| **Shorten long conversations** | Every request rereads the whole conversation. After a task in a long one (150k tokens or more when the task was unrelated to the one before, 180k otherwise), a row above the prompt offers **Shorten it**: one press keeps a summary of the goal, what is done, decisions and next steps. It asks at most once an hour and goes quiet for a week after you pass it over three times in a row. |
| **👍/👎** | After a task that changed files, a small row above the prompt asks how it went, with an optional fixed reason (quality too low, cost more than needed, misunderstood, broke something). It never shows while Claude works, disappears at your next message, and asks less often when you pass it over. You can also type `m:good` or `m:bad`, with a reason if you like. "Cost more than needed" teaches it to go cheaper, "quality too low" to go higher. |
| **Asks once to switch on** | In observe mode, after 10 tasks where its pick would have differed from your setting, a row above the prompt says for how many it would have picked a lighter setting or more care, with **Turn on** and **Keep watching**. Shown only while Claude is not working; at most once a day and three times in all; never after you choose observe or off yourself. |
| **Weekly report** | `/mancer week`: this week and last on this machine. What tasks cost against your own setting, where more care was chosen, what fixing earlier cheaper work cost (taken off the saving), how tasks went, which kinds of work needed more than they started with, what cost the most, where tokens went, and one tip. `/mancer week last` is all of last week, and the first session of a week starts with one line of it. ModelMancer Pro adds every machine, six months of trends and CSV. |
| **Fit check and forecast** | *"This task should need about 4–7% of your weekly limit; you have 9% left."* Predicts the work, not the prompt: task size from your words, the repository and Claude's own plan; cost per turn including context size. Blends in what your most similar finished tasks cost once you have a few. Your share of the limit is measured across all your sessions on the computer, so parallel windows don't inflate it, and the ranges recalibrate after every task (`/mancer fit` shows how the last 30 did). Corrects itself as the task runs, warns once if a task outgrows its estimate, and forecasts when your limit runs out. After a week of readings, `/mancer forecast` also gives the risk of that in percent. |
| **Status line** | `this request: Opus high · data migration`: what this request runs on, and up to two reasons. Claude Code labels the line with the plugin name, and its own model picker beside it keeps showing your setting, which ModelMancer does not change. When the pick is the same as your setting the line reads `this request: Opus medium, your setting`; the desktop app shortens the line, so there it begins with the model; in observe mode, `would use Opus high`. Between messages in a long conversation it adds until when the prompt cache holds, `· cache until 14:32` (`statusCache`). Optionally adds the task's estimated cost, `· task ~$0.40` (`statusCost`). |
| **Receipts** | `/mancer receipt` shows what each task cost, which model it used and why. Turns under 8 requests are marked short and not learned from. |
| **Learns from you** | Moves its starting point per repository and kind of work based on how tasks went, and learns your vocabulary from your corrections. It starts work cheaper only after [trying it](#trials-of-a-cheaper-start) on single tasks, and never below safety floors. ModelMancer Pro adds a deeper learner: it learns start levels per task size, helper models, escalation, splitting, estimate accuracy and risky folders. ModelMancer applies its advice only within the same safety floors, and the rules for that are in this repository ([core/advice.ts](core/advice.ts)). |
| **Community learning** | Opt-in: pooled, noise-protected counts tune the defaults for everyone, and, where at least 30 installs contributed, feed research on which model and effort is good enough for which work. [Details](docs/PRIVACY.md#community-learning). |
| **Team rules** | Commit a `.modelmancer.json` to set risky paths, effort floors and reminders for everyone. |
| **Other providers and tools** | A command picks from OpenAI, Google Gemini, xAI, Mistral, DeepSeek or Qwen models by each provider's own prices, efforts, token use and published scores per kind of work, learns from that provider's own outcomes you record (per tool and kind of codebase when there are enough), says how sure it is, and prints the flags to start Codex, Antigravity CLI, Copilot CLI, Aider, Cline, Kiro or OpenCode with the pick. [Details](#other-coding-tools). |
| **New-model notice** | When a new model appears in its tables, one note; `/mancer verdict [model]` then says, per kind of work, whether your own results on this machine favour switching to it, with the results behind each line and how sure it is. No results, no verdict: published scores are shown, never used to decide. ModelMancer Pro gives the full verdict on day one, from a benchmark on your own commits and pooled data. |

## Commands

**Inline overrides.** Start a prompt with one:

| Override | Effect |
|---|---|
| `m:fable` `m:opus` `m:sonnet` `m:haiku` | Pin a model until `m:auto` |
| `m:low` `m:medium` `m:high` `m:xhigh` `m:max` | Pin an effort level until `m:auto` |
| `m:auto` | Clear pins |
| `m:on` `m:observe` `m:off` | Change the mode for this session |
| `m:wrong too weak`, `m:wrong too strong` | The pick for this task was wrong: it starts such work stronger or cheaper sooner, and drafts an anonymous report you can send. Your own words work too (`m:wrong opus was needed`) |
| `m:good` · `m:bad [reason]` | Rate the current task. Reasons: `too weak`, `cost too much`, `misunderstood`, `broke something` (for 👎); `quality`, `value` (for 👍) |

**`/mancer`** (`/mancer help` lists them all; a mistyped word gets the likely command):

| Command | Shows or does |
|---|---|
| `status`, `why` | Current pick and the reasons (also `/mancer` alone) |
| `receipt [n]` | The last *n* finished tasks on this computer (3 unless you say, at most 20): cost, model, outcome; for a task it only watched, what its pick would have cost |
| `week` | This week and last, Monday to Sunday in your time zone: cost against your own setting, outcomes, where tokens went |
| `replay [all] [days]` | What it would have picked in your past conversations against what ran, with the estimated cost difference ([details](#see-what-it-would-have-picked)) |
| `forecast` | When your 5-hour and weekly limits run out at the current pace |
| `reading [on\|off]` | Whether a small model reads each new task to see what kind of work it is; turn it on or off |
| `stretch [on\|off\|auto]` | Whether stretch mode is active, and why; change it for this session |
| `fit` | Whether the current task is likely to fit what is left, how the last 30 estimates did, and the limit rate measured on this computer |
| `plan [plan\|unset]` | Your subscription plan (`pro`, `max5`, `max20`, `team-standard`, `team-premium`, `enterprise`, `api`). Claude Code does not tell plugins your plan or seat; your own limit rate is measured whatever the plan, and until it is, a release's pooled rate for your plan is the starting point |
| `learned` · `forget` · `export` | What it has learned; reset it (`forget` says what it clears, `forget yes` does it); export it as JSON |
| `log` | The decision log (numbers and labels, never prompt text) |
| `wrong [too weak\|too strong]` | The same as `m:wrong`, for the task you are on. Alone: the anonymous report it drafted, ready to email to hello@modelmancer.dev |
| `share [on\|off\|preview\|reset]` | Community learning: where it stands, with the full wording when you have not answered; yes, no, the exact data (`preview`), a new install id |
| `help` | Every command, one line each, grouped |
| `handoff` | Claude writes a summary to continue from in a new conversation |
| `on` · `observe` · `off` | Change the mode, for this session and new ones |
| `version` | Your version, the latest one, and whether the daily check is on |

### See what it would have picked

`/mancer replay` reads your past Claude Code conversations on this machine, runs each request you
typed through the same picker (with your settings and the repository's team rules), and shows per
kind of work what ran, what it would have picked, and the estimated cost of both from the token
counts in the logs at API prices. It also says on how many tasks it would have given more care.

```text
/mancer replay            this project, last 30 days
/mancer replay all 90     every project, last 90 days (at most 90)
```

It is local only: it runs only when you type it, sends nothing, stores nothing, and keeps no
prompt text (each request is held in memory only while it is classified). It reads at most 200
conversations and 50 MB per run, newest first, and skips lines it cannot read (it says how many).
The costs are estimates, and effort shows as unknown where older logs do not record it. In the main
conversation it never picks a weaker model than the one that ran, and what ran may include
ModelMancer's own earlier picks.

#### Sharing a summary of your past weeks (optional)

After a replay you can, if you want, share a one-time summary of your past weeks, so the community
data shows how each model and effort did before ModelMancer changed anything. It is never
automatic and never started by ModelMancer: you ask for it, you see exactly what would go, and you
send it yourself.

```text
/mancer replay share preview            shows the exact data, and why any tasks were left out
/mancer replay share send               sends exactly what the preview showed
/mancer replay share preview all 84     the same for every project, last 84 days
```

It needs your yes to community sharing first (`/mancer share on`, at the current wording); without
it the commands say so and stop. At most the last 12 full weeks are shared, one small bundle per
week, marked as history so it stays apart from the live data and never moves the community
starting points. It carries the same fixed labels and rough counts as the weekly sharing (model,
effort, kind of work, how many tasks went well or badly, size bands, whether checks passed, whether
it ended in a commit), with the same noise added on your device. Tasks where the old conversation
did not record the effort, or used a model ModelMancer does not know, are left out and counted in the
preview; short tasks too. No text, file or project names ever go. Weeks you sent are remembered
(week labels only) and not sent twice unless you add `--again`. Read only the last 30 days by
default; use `all 84` or `84` to cover 12 weeks.

## Settings

Change them in `/config` under ModelMancer.

| Setting | Default | |
|---|---|---|
| `mode` | `observe` | `observe` shows picks only; `on` applies them; `off` does nothing |
| `fable` | `auto` | `auto` suggests Fable but never spends on it by itself; `included` if your plan includes Fable; `credits`; `off` |
| `commitReview` | `risky` | When the note before a commit shows: `risky` (risky files, work done cheaper than usual, or 8+ files), `always` or `off` |
| `stretch` | `auto` | `auto` starts routine work one step cheaper near a subscription limit that would run out before it resets; `on`; `off` |
| `feedback` | on | The 👍/👎 row after tasks that changed files |
| `statusLine` | on | Shows the current pick |
| `statusCost` | **off** | Adds the task's estimated cost at API prices to the status line (`· task ~$0.40`), only when there is an estimate |
| `secondOpinion` | **off** | Asks a small model (through your own Claude connection) what kind of work each new task is. At most 60 calls per session. ModelMancer asks you about it once, after a few tasks whose words did not say; `/mancer reading on` or `off` sets it any time |
| `community` | `ask` | `ask` asks in the row above the prompt after a week and 15 tasks (at most twice); `share` opts in; `off` never shares. When the wording of the question changes, nothing is sent until you say yes again |
| `statusCache` | on | In a conversation of 100k tokens or more, shows between messages until when the prompt cache holds (`· cache until 14:32`), and afterwards that it expired. A message before then reads the conversation at the cheap cached price |
| `versionCheck` | on | Asks modelmancer.dev once a day whether a newer version is out; only the version number and two yes/no flags go out ([details](docs/PRIVACY.md)) |
| `trials` | on | Tries cheaper starts for routine work that keeps going well, and keeps them only if they hold up. On mode only; [details](#trials-of-a-cheaper-start). Off: work never starts cheaper because of past results or an add-on's advice |

### Trials of a cheaper start

Good results at the usual setting do not show that less would do. So once a kind of work has gone
well for a while in a repository, one in five of those tasks starts one effort step lower (Opus low
instead of medium, for example). The status line says `trying a cheaper start`, and the receipt says
it was a trial. Only when at least six trials went well and the work really cost less (at least 5%,
helper agents included) does that kind of work start lower as a rule. One task in ten then still
starts as before, to keep comparing. If about one in five goes badly, or the lower start turns out
dearer, the start moves back up.

A trial never happens:

- for security, debugging, architecture, reasoning, orchestration, finance or legal work, risky requests, or large tasks;
- when the rules are unsure what kind of work a task is, or you asked it to think hard;
- with a pinned model or effort (`m:`), and it changes nothing where your own higher effort, an effort floor or a team rule holds.

A failing check or a risky file raises a trial like any other task, and its commit gets the review
note. A trial that needed raising after a failed check counts as "not enough", and one bad trial
pauses them for about a dozen tasks of that kind. One you gave more effort or a stronger model
yourself counts neither way.

## Team rules: `.modelmancer.json`

Commit this to a repository to apply rules for everyone working in it:

```json
{
  "paths": { "billing/**": "critical", "docs/**": "cheap" },
  "effortFloor": { "security": "xhigh", "review": "high" },
  "neverAuto": ["fable"],
  "reminders": ["run make check-migrations"],
  "commitReview": "risky"
}
```

Invalid entries are ignored with a warning, never an error. The same goes for a setting that holds a value it
does not take: ModelMancer says so at the start of a session, and which value applies instead.

With ModelMancer Team, admins can also set rules on the team dashboard: per path, at least a model
and effort, a review before commit, or a higher risk; and an effort floor per kind of work. Pro
hands them to ModelMancer at each session start (`$.mancer.setTeamRules`). They come on top of
`.modelmancer.json` and only add care: a dashboard rule can hold a commit for review even where
`commitReview` is off, but can never lower a pick. A model floor of Fable applies only where your
plan includes Fable; otherwise it means Opus. They are kept in memory, never stored.

One kind of dashboard rule can lower cost: **the team's model per kind of work**, which an admin
adopts from the team's verdict on a new model (for example "coding on Sonnet 6"). It is off unless
an admin turns it on. Where it applies, it replaces ModelMancer's own model for that kind of work,
even a cheaper one, at the effort the task needs. It never applies to security, debugging,
architecture, analysis or coordinating agents; path rules, effort floors and risky files still raise
it; on risky files it is never weaker than ModelMancer's own choice; a check that keeps failing
steps up to a stronger model as always; and your own `m:` choice for a task still comes first.
Versions up to 0.3.0 cannot take it: Pro then hands them the other rules alone. The same rules
apply in OpenCode, Gemini CLI and the proxy, with the team's model for that tool's model maker.

## Other coding tools

ModelMancer also switches the model, and where the tool allows it the effort, automatically in
other coding tools, per task, from **the provider's own models** (an OpenAI session picks among
GPT-6 models, a Gemini session among Gemini models), and learns per provider from how tasks went:

| Tool | Switches automatically | Setup |
|---|---|---|
| **OpenCode 2** | model and effort, any sign-in | [OpenCode plugin](adapters/opencode/README.md): one file in `~/.config/opencode/plugins/` |
| **Gemini CLI** | model, any sign-in; model and thinking level with an API key through the proxy | [Gemini CLI extension](adapters/gemini-cli/README.md): `gemini extensions link "$PWD/adapters/gemini-cli"` |
| **Antigravity CLI (`agy`)**, **Codex CLI**, **Aider**, **Cline CLI** | model and effort, with an API key | the [local proxy](docs/MIDSESSION.md#the-proxy): `node proxy/modelmancer-proxy.mjs`, then point the tool's base URL at it |
| **GitHub Copilot CLI**, **Cursor** (now Grok Build), **Kiro CLI** | no: advice only | they control their own switching; `modelmancer route` below says what to pick |

All of them start in observe mode (they report what they would pick and change nothing) until you
switch them on, and keep receipts in `~/.modelmancer/` without prompt text. They send nothing but
the daily version check (its version number and two yes/no flags; `MODELMANCER_VERSION_CHECK=off` turns it off)
unless you turn on sharing or reading with a small model. The proxy too only watches until
`modelmancer on`, or a start with `--on`.
What each tool allows, with sources, is in [docs/MIDSESSION.md](docs/MIDSESSION.md).

### The command

The same engine is available as a command for any tool and for scripts. It reads a task and says
which model and effort fit, for Claude or another provider, and how to start the tool with them;
it recommends and changes nothing. It needs Node 22.18 or later and has no dependencies.

```bash
git clone https://github.com/ModelMancerHQ/ModelMancer && cd ModelMancer
node cli/modelmancer.mjs route "Refactor the entire authentication system"
```

To type `modelmancer` instead, add an alias to your shell profile (`~/.zshrc` or `~/.bashrc`), with
the folder you cloned into: `alias modelmancer="node <folder>/cli/modelmancer.mjs"`, and for the
proxy `alias modelmancer-proxy="node <folder>/proxy/modelmancer-proxy.mjs"`. `modelmancer --help`
lists the commands, and `modelmancer <command> --help` explains one.

```text
Opus high (claude-opus-5-5)
  security · large task
  size: you wrote "entire"
  about $1.40–$5.54 at API prices, 30–90 requests
  start: claude --model claude-opus-5-5 --effort high
  reminder: for this security-sensitive change: validate all inputs, keep secrets out of code and logs, check who is allowed to do what, and add a test for the failure path.
```

The `reminder:` lines are risk checklists for such work: keep them in mind, or paste them with the
task. Team rules and learning from an add-on (`MODELMANCER_ADDON`) apply as in Claude Code.

| Option | |
|---|---|
| `--provider` | Claude by who serves it (`anthropic`, `bedrock`, `vertex`, `foundry`, `mantle`, `aws-platform`, `gateway`; detected from the same variables Claude Code uses), or another provider: `openai`, `google`, `xai`, `mistral`, `deepseek`, `qwen` |
| `--tool` | The tool to start: `claude` (default), `codex` (default for OpenAI), `agy`, `copilot`, `aider`, `cline`, `kiro`, `opencode` |
| `--format` | `text` (default), `args` (the tool's flags, e.g. `claude $(… --format args "…")`), `env`, `config` (where the tool documents them), `json` |
| `--floor` | The lowest model allowed; other vendors' models by role, such as `sol` or `neon` |
| `--effort` | Your usual effort; above medium it is kept as a minimum |
| `--no-repo`, `-C <dir>` | Do not read the repository; or read another one |

Inside a repository it also counts the files in the area the task names and the files importing
them, which can move the size and the estimate. Run `node cli/modelmancer.mjs help` for everything.

### Other providers

For another provider, the engine first works out what the task needs in Claude terms, then picks
from that provider's own table the cheapest model and effort expected to reach it:

```bash
codex $(node cli/modelmancer.mjs route --provider openai --format args "find the root cause of the race condition in the job queue") "…"
# -m gpt-6.3-astra -c model_reasoning_effort=xhigh
```

Its priors come from each vendor's prices, effort settings and measured token use and the
independent Artificial Analysis Intelligence Index, carried to each kind of work through Claude's
measured tables and capped by one independent benchmark per kind of work (a model weak at writing
gets no writing credit, however strong in general). They are conservative: a model where nothing
is published is not picked until it proves itself. The command learns from outcomes you record
(`modelmancer record … [--tool <tool>] success|escalation|failure`, kept in `~/.modelmancer/`;
the OpenCode plugin, the Gemini CLI extension and the proxy record them for you), each provider from
its own results only, with a Bayesian update that needs a minimum number of tasks before it
overrides the prior; thin cells fall back from this tool and kind of codebase, to this tool, to the
provider, to the published scores, and each pick says how sure it is. With community sharing,
pooled counts calibrate each provider for everyone.

When a model is new in the tables, the OpenCode plugin, the Gemini CLI extension, the proxy and a
`modelmancer route` pick say so once, as Claude Code does. `modelmancer verdict` (or `modelmancer
verdict <model id>`) then judges it from the results recorded on this computer against what runs each
kind of work now, as `/mancer verdict` does in Claude Code: switch, keep, or no verdict until there
are enough results. With an add-on such as ModelMancer Pro, its verdict follows (`modelmancer verdict
<model id> vs <model id>` names the model to compare with).

`modelmancer week` gives Claude Code's weekly report for OpenCode, Gemini CLI and the proxy, from
their receipts on this computer (`week last` for all of last week, `--tool` for one of them); `modelmancer receipt [<n>]` shows their
last finished tasks, as `/mancer receipt` does (`--tool route` for `modelmancer route`'s picks). Once
a week each tool also gives the short note about last week at its first session. The cost "on your
own setting" is the same task priced on the model the tool itself asked for. Gemini CLI's hooks see
no token counts, so its costs are estimated from the text and labelled so.

`modelmancer plan <plan>` states your Claude plan, as `/mancer plan` does. With it, OpenCode and
`modelmancer route` give a pick's share of your estimated weekly limit, and `modelmancer forecast`
shows the estimate. `modelmancer learned` shows what these tools learned, as `/mancer learned` does;
`modelmancer fit` shows how their estimates compared with what tasks used, and `modelmancer export`
and `modelmancer forget` give and delete their learning, as `/mancer export` and `/mancer forget` do.
[docs/PROVIDERS.md](docs/PROVIDERS.md) has the tables with sources, the method, and setup for each
tool.

## Privacy

| | By default | Optional |
|---|---|---|
| Network requests | **One a day at most:** the version check, which sends only the version number and whether it is the first check of the week and month (off with `versionCheck` or `DO_NOT_TRACK=1`; the OpenCode, Gemini CLI and proxy engines and `modelmancer route` send the same check, off with `MODELMANCER_VERSION_CHECK=off`) | Second opinion (your own Claude connection); community sharing (weekly, with consent) |
| Prompt text stored | **Never** | Never |
| Your past conversations | **Read only when you run `/mancer replay`**, on this machine; nothing kept | A summary in counts of past weeks, sent once only when you type `/mancer replay share send` after its preview |
| What is stored locally | Learned starting points, token averages, receipts and lessons (numbers, labels, folder names, hashed words, the codebase type), a decision log without prompt text; for 3 days, the paths of files each task changed, to notice later fixes; your 👍/👎 and its fixed reason on the receipt | |
| Data shared | **None** beyond the version number above | Noisy counts per kind of work and starting level, and per provider model and effort (also split by coding tool and codebase type: main language, size bucket, tests yes/no); how many of those tasks fell in each size band (tokens and minutes), had passing or failing checks at the end, ended in a commit, had that commit undone within 7 days, or, before 0.5.11, ran on a pick the explore setting swapped; per model, kind of work and size, how many tasks came in below, inside or above the estimate shown and how many requests they took (bands); the limit rate measured on this computer as a 25%-wide band, with the plan you stated (or `unknown`); the version of the consent wording you agreed to; how the newer features fared (stretch outcomes per kind of work, review verdicts per trigger, 👍/👎 against the guessed outcome, the fixed 👍/👎 reasons per kind of work, nudges shown and followed). Nothing else. `/mancer share preview` shows the exact JSON |

### What sharing means

ModelMancer asks once you have used it for a while: not in your first week or before 15 real tasks,
and at a good moment, after a 👍 or the weekly note. The question sits in the row above the prompt
with three buttons: **Share counts**, **No thanks**, and **See what's sent**, which shows the full
wording below. If you pass it by, it asks once more a week later; after a no it never asks again.
When you say yes, `/mancer replay share preview` shows your past weeks, which you can share once too.
If your team uses ModelMancer Pro and its admin asks members to share, the question may come sooner
and names the team's request; you still answer for yourself, and nothing is turned on for you.

The full wording, which is what you agree to:

> Share anonymous weekly counts? They improve ModelMancer's starting picks for everyone. Pooled totals, where at least 30 installs contributed, are also used for research, published reports and datasets, and ModelMancer's paid insights. Only counts and fixed labels are sent, never your code, prompts, file or project names. Raw contributions are deleted after 26 weeks and never sold, and the community starting points stay free. See exactly what would be sent with /mancer share preview.

The commit check is local: ModelMancer keeps the short hash of a commit it saw on this machine, looks it up in your local git history a week later, and sends only a count. It never sends a hash, a commit message or a name.

If this wording changes, nothing is sent until you say yes to the new one (`/mancer share on`). `/mancer share off` stops sharing at any time.

People who use OpenCode, Gemini CLI, the proxy, or Antigravity CLI and Kiro CLI through
`modelmancer route` can share the same counts from the command line: `modelmancer share` shows the
question and the exact data, `modelmancer share on` turns it on, `modelmancer share off` stops it.
Nothing is sent before `share on`. For `modelmancer route`, which never learns how a task went, the
counts are its picks: how often it picked each model and effort, per tool and kind of work (kept in
`~/.modelmancer/route-picks.json` only while sharing is on); they never change the community defaults. The plugin and the command line
use one install id per machine and never both send the same week
([details](docs/PRIVACY.md#sharing-from-the-command-line)).

### What the plugin does inside Claude Code

ModelMancer is a Claude Code mod. Everything it can do, in one place:

- **What Claude reads:** ModelMancer adds no text for Claude anywhere. It adds no section to the
  system prompt, nothing beside your prompt and nothing beside a tool result, and it leaves helper
  agents' briefs and Claude's replies as they are. The one change to your message: the `m:` words you
  type for ModelMancer (`m:opus`, `m:wrong too weak`) are taken out before it goes to Claude, and a
  message of nothing but `m:` words is answered by ModelMancer on screen and not sent to Claude.
- **Model and effort:** in `on` mode it sets the model and effort of each request (`turn.step`),
  yours and your helper agents', and the model and effort a helper agent starts with
  (`agent.spawn`). It changes nothing else in a request.
- **What it reads in Claude Code:** every message you send (`prompt.submit`), to tell the kind of
  work, its size and its risk; the text is never stored or sent. Each tool call's name, input and
  result (the files it changes, the command it runs, whether a test or build passed). Each
  request's model, effort and token use. Of the session: its model, the repository's name and root,
  where its conversation file is, its token use, and the login kind (claude.ai, API key or Console),
  only to tell a subscription from pay per use. The list of running helper agents, only to see
  whether one has an effort of its own. Claude Code's settings rows, only to find its own
  `modelmancer.mode`. The list of loaded plugins (`$.state`, `engine.plugins`), only to tell whether
  this copy was added on claude.ai.
- **Environment variables it reads:** `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`,
  `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_MANTLE` and `ANTHROPIC_BASE_URL` (which provider
  runs Claude); `CLAUDE_CODE_SUBAGENT_MODEL` and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` (a model you set
  for all helpers, which it keeps); `HOME`, `USERPROFILE`, `CLAUDE_CONFIG_DIR`,
  `CLAUDE_CODE_PLUGIN_CACHE_DIR` and `MODELMANCER_HOME` (where the files below are); `DO_NOT_TRACK`
  and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` (either one turns the version check off). It reads
  no other variable and no key or token.
- **Files it reads:** the repository's `.modelmancer.json` (team rules). At each start,
  `~/.modelmancer/community.json`, the install id and sharing answer it shares with the command line. Helper agent definitions,
  only for the model one sets for itself: `.claude/agents` in the folders from the current one up to
  the repository's root, `agents` in your Claude folder (`CLAUDE_CONFIG_DIR` or `~/.claude`), and for
  an agent from a plugin, that plugin's `agents` folder and `.claude-plugin/plugin.json`, found
  through Claude Code's `plugins/installed_plugins.json`, `plugins/known_marketplaces.json`, the
  marketplace's `.claude-plugin/marketplace.json` or `plugins/synced`. Its own files in
  `~/.modelmancer`: `community.json`, `share-asked.json` and `outcomes.json`, and, only when the
  command line shares too, `opencode-receipts.jsonl`, `gemini-cli-receipts.jsonl`,
  `proxy-receipts.jsonl` and `route-picks.json`, the other tools' records it then sends with its own
  weekly counts. Only when you run `/mancer replay`: Claude Code's saved conversations (`.jsonl`)
  of this project, or of every project with `all`, from the last 30 days or the days you give; read on
  this machine, kept nowhere and sent nowhere.
- **Tool calls:** every tool call runs as Claude asked. ModelMancer holds none, changes none, answers
  none in a tool's place and takes no permission decision. It reads each call's input and result:
  the file paths of edits and writes, the text of each shell command (which files it writes, whether
  it commits or pushes) and of its output (whether a test or build passed, how long the output was),
  and a helper agent's report (whether it left parts out). This picks the next effort and the notes
  below; nothing of it is stored as text or sent.
- **Notes on screen:** short notes for you (toasts, the status line, a row above the prompt), such as
  the note before a risky commit. They are shown to you only.
- **Network:** it contacts only `api.modelmancer.dev` (the daily version check above) and
  `community.modelmancer.dev` (weekly counts, only after you said yes to sharing). Both are fixed
  addresses in the code and listed in `plugin.json`.
- **Programs:** it runs only `git`, read-only, with no shell, in the current repository:
  `git diff --cached --name-only` before a commit or push in `on` mode, only when `commitReview`
  is not `off` or a team rule asks for reviews (for the review note); `git rev-parse`,
  `git for-each-ref` and `git log` with a commit hash it kept, to see whether a commit from a finished
  task was later undone (only once you said yes to sharing at its current wording); `git ls-files` for the list of tracked files (the
  codebase type and the files a task names); and `git grep`, with a pattern made of the area names
  in your message (words of letters, digits and dashes only), to count how many files import that
  area. The output stays on your computer. Nothing is downloaded or
  installed, and nothing it fetches is ever run.
- **Its own calls:** it adds one call of its own, `$.mancer` (the `engine.create` hook), for
  ModelMancer Pro and any other plugin you install. To read: its status (version, mode, repository
  name, provider, current pick, context size, stated plan), limit readings and forecasts, receipts
  (without commit hashes), what it learned (numbers and hashed words) and lessons (labels, folder
  names, hashed words), your sharing answer, and the kind of work of a piece of text. The notes it
  worked out (risk checklists, where a helper would fit, a commit that may want a review): `preview`
  works them out on a copy, `notes` hands over a tool call's notes and drops them, `review` marks a
  staged diff as handled. To give: learning from your other machines (`setPeers`), advice on starting
  levels (`setAdvice`), team rules (`setTeamRules`), fresher community defaults (`setDefaults`) and a
  team's request to share (`setTeamAsks`). What it is given is checked whole, kept in memory only,
  and works inside ModelMancer's own floors; a team's request to share only asks you. ModelMancer
  itself never gives the notes to Claude; a plugin that asks for them decides what to do with them
  and says so in its own description. `$.mancer` replaces no built-in call and no other plugin's
  `$.mancer` (files, network, programs and the rest stay Claude Code's own).
- **What it reads of Claude Code:** the list of loaded plugins (`$.state`, `engine.plugins`), only to
  tell whether this copy was added on claude.ai, so the update hint names the right way to update.
- **Prompts and commands it runs:** only when you ask. The Shorten it button compacts the
  conversation with fixed instructions on what to keep (`$.session.compact`, or the `/compact`
  command where a program running Claude Code takes only that); `/mancer handoff` submits one fixed
  prompt asking Claude to write a handoff summary. Both texts are in `core/session-nudges.ts`, and neither carries anything
  out of your computer: they go to Claude like any message you type. It registers one command of its
  own, `/mancer`.
- **Second opinion:** only with `secondOpinion` on, or after you press Use it where ModelMancer
  asks (in the row above the prompt, when it could not tell the kind of work several times), a small
  model reads the start of your message (up to 1,500 characters) through your own Claude
  connection and answers with a kind of work. No thanks, or `secondOpinion` off before you pressed
  Use it, keeps it off.
- **Settings it changes:** only its own `mode` setting (`modelmancer.mode`), when you run
  `/mancer on`, `observe` or `off` or press Turn on, so the choice holds in new sessions. No Claude
  Code setting, permission mode or environment variable is changed.
- **Files it writes:** its own data in `~/.modelmancer` (or `MODELMANCER_HOME`): `community.json`,
  your sharing choice (a damaged copy is kept beside it as `community.json.bad`), and Claude
  Code's plugin storage. None of them is a settings, instructions,
  build or start-up file, and no other tool runs or reads them. It never writes into your project or
  into its own plugin folder.
- **What it sends, and where:** to `api.modelmancer.dev`, the version number once a day; to
  `community.modelmancer.dev`, only after you said yes, weekly counts (tasks, models, efforts,
  outcomes) with no prompt text, code, file names or paths, and, only when you type
  `/mancer replay share send` after its preview, the summary of past weeks that preview showed.
  Each request is built from named fields and sent only if it passes the same check the service
  makes. Nothing it reads from the conversation is sent anywhere else.
- **Credentials:** the Claude Code plugin reads none. The separate command-line adapters for other
  tools (OpenCode, Gemini CLI, the proxy) use the API key you already gave that tool.

Each event it hooks, and what it does there:

| Event | What ModelMancer does |
|---|---|
| `engine.create` | Adds `$.mancer` (above). |
| `session.start` | Reads its settings, its stored data, the environment variables and files above, the repository's `.modelmancer.json` and the list of tracked files; registers `/mancer`; runs the daily version check and, if you said yes, the weekly share and the commit check. Changes nothing in the session. |
| `session.attach` | Notes that an app (the desktop app) is attached, so its notes are shown there; the first time, its greeting and the daily version check run there. |
| `prompt.submit` | Reads your message to tell the kind of work, its size and risk; with the second opinion on, a small model reads it too; for a task that names an area, runs the `git grep` above. Takes out `m:` words; answers a message of nothing but `m:` words itself. Adds nothing. |
| `turn.step` | In `on` mode, sets the model and effort of the request, yours or a helper's; reads its model, effort, token use and limit readings, and the list of running helpers. |
| `turn.complete` | Notes that Claude's turn ended and reads the token use (for the status line and the row above the prompt). |
| `session.compact` | Notes that the conversation was shortened. Changes nothing in the summary. |
| `agent.spawn` | In `on` mode, sets a helper agent's model and effort for its job; a model you or the agent's definition set stays (it reads the definition files above to find it). The brief goes on unchanged. |
| `tool.call` | Reads which files a call changes and whether checks pass; before `git commit` or `git push`, reads the staged file names (`git diff --cached --name-only`) for the review note. The call and its result go on unchanged. |
| `command.run` | Answers `/mancer`, including `/mancer replay` (reads past conversations, above), `/mancer replay share` (sends a summary you previewed, only on `send`), `/mancer handoff` (submits the hand-off prompt), `/mancer share on`, `off` or `reset` (your sharing answer in `community.json`), `/mancer reading on` or `off` (the second opinion), `/mancer forget yes` (clears what it learned, in its own storage) and `/mancer on`, `observe` or `off` (its own mode setting). Its answers are shown to you only. |
| `ui.render` | Draws its own row above the prompt (`AbovePrompt`). Its buttons do what they say: 👍/👎 and a reason (kept on the receipt), Turn on or Keep watching (its mode setting), Shorten it (compacts the conversation), Share counts or No thanks (your sharing answer), Use it or No thanks (the second opinion). |
| `session.end` | Keeps the finished task's receipt in its own storage. |

The full statement is in [docs/PRIVACY.md](docs/PRIVACY.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Evidence

The ladders, quality tables and prices come from Anthropic's documentation and announcements (for
example [Optimizing for cost and intelligence](https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence)),
independent leaderboards such as [Artificial Analysis](https://artificialanalysis.ai),
[Vals AI](https://www.vals.ai) and [ARC Prize](https://arcprize.org), benchmarks such as SWE-bench Pro
and Terminal-Bench, and practitioner reports. How much more a task reads at higher effort comes from
[Zapier's AutomationBench](https://zapier.com/benchmarks/claude-opus5_5-report). What each effort step buys on Anthropic's own coding
benchmark is shown on [modelmancer.dev/how](https://modelmancer.dev/how#evidence). The data is dated (`DATA_AS_OF` in [core/models.ts](core/models.ts)), and ModelMancer warns once
it is more than 90 days old.

## FAQ

**Does it make extra model calls?** Not by default. Reading each new task with a small model does, once you
say yes: at most 60 small calls per session, one for each new task.

**Will it pick a weaker model than mine?** Not in the main conversation. Helper agents doing
read-only work (searching, summarizing) may use a smaller model, unless you set their model yourself.

**What if I disagree with a pick?** Override it inline (`m:opus`), or say `m:wrong too weak` (or `too strong`) so it learns.

**Does it work in headless runs (`claude -p`)?** Yes. It stays conservative there: it never spends
Fable credits or picks `max` by itself (only when the prompt asks for it, such as "ultrathink"),
and it shows no notices.

**What if another tool also sets the model?** ModelMancer notices when a different model keeps
answering, and steps back to observe mode.

## Contributing

Contributions are welcome, especially better task signals, ladder corrections backed by evidence,
and `m:wrong` reports. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the
[architecture notes](docs/ARCHITECTURE.md); logo, colours and voice are in [docs/BRAND.md](docs/BRAND.md). The [roadmap](docs/ROADMAP.md) lists what is next.

## License

[MIT](LICENSE) for the code; the name is covered by the [trademark policy](TRADEMARKS.md).
ModelMancer is an independent project, not affiliated with or endorsed by Anthropic.
"Claude" is a trademark of Anthropic.
