# Privacy

ModelMancer is built to be safe to run on confidential code. It stores **no prompt text**, and
by default its only network request is a **daily version check** that sends nothing but the
version number (below; you can turn it off).

## What stays on your machine

ModelMancer stores the following in Claude Code's plugin store, on your machine:

| Data | Contents | Why |
|---|---|---|
| Learned starting points | Per repository name and kind of work: counts of tasks that went well or badly at each starting level | Self-learning |
| Vocabulary | Hashed word features with weights, learned from your corrections; not reversible to text | Self-learning |
| Calibration | Average output tokens per model and effort | Cost estimates |
| Receipts | Per finished task: provider (anthropic, bedrock, vertex, ...), kind of work, size (small/medium/large), files changed and plan steps (counts only), model (since 0.3 the exact model id, such as `claude-opus-5-5`), effort, tokens, cost estimate and the starting estimate, outcome, timestamps, repository name; the codebase bucket (since 0.3: main language, size bucket, tests yes/no, such as `typescript/medium/tests`); whether it ran in stretch mode, whether it started at a cheaper setting than usual, the commit review's verdict, your 👍/👎 with its fixed reason (one of six labels; never your own words) and the outcome ModelMancer had guessed; with contribution format 3 (since 0.4.0) whether checks passed at the end, whether it ended in a commit, the short hash of that commit (only until it was looked up in your local git history a week or two later, then removed), whether the commit was undone, tokens of helper agents, and whether it was a trial of a cheaper start; which earlier task it had to fix (that task's number and end time) | `/mancer receipt`, `/mancer week`, fit check, `/mancer verdict` |
| Notice memory | When the fresh-session nudge last spoke and how often in a row it was passed over; how often in a row the 👍/👎 row was passed over; the week whose Monday note was shown; how many tasks it watched in observe mode and for how many it would have picked a lighter setting or more care, and how often it said so | Fewer notices; the one note on how to switch on |
| Feature counts (since the last upload) | Counts only: stretched tasks per kind of work and how they went, commit reviews per trigger and how many found issues, 👍/👎 against the guessed outcome, the fixed 👍/👎 reasons per kind of work, nudges shown and followed | Community learning, if you opted in; cleared after each upload and by `/mancer forget` |
| Decision log | Event labels and reasons (for example `coding · opus medium`); never prompt text. An `m:wrong` note is kept in memory for `/mancer wrong` and is not stored | `/mancer log` |
| Community settings | Your answer (yes/no), the version of the consent wording you agreed to, a random install id, the date of the last upload | Community learning |
| `~/.modelmancer/community.json` | The random install id, the command line's own answer and consent version, the version of the question the tools last asked (`cli.asked`), and which sender (`claude-code` or `cli`) sent each week (labels only, last 30 weeks) | One install per machine: the plugin and the command line use the same id and never both send the same week |
| Version check | The day, week and month of the last check, the latest version it heard of, the newer version it last told you about | One check a day; each update announced once (see [Daily version check](#daily-version-check)) |
| `~/.modelmancer/route-picks.json` | Only while the command line shares (`modelmancer share on`): how often `modelmancer route` picked each model and effort, per coding tool (its `--tool` label) and kind of work, counted per UTC day, last 8 days (labels and counts only; never task text, paths or repository names). Owner only | The weekly `picks` counts (see [Sharing from the command line](#sharing-from-the-command-line)); no file when sharing is off |
| `~/.modelmancer/learned.json` | Claude picks made in OpenCode, the proxy or `modelmancer route`: per repository name and kind of work, counts of tasks that went well or badly at each starting level (the plugin's learned starting points, in its own format). Owner only | Their Claude picks start where these tasks taught them to; never uploaded |
| `~/.modelmancer/observe.json` | OpenCode and Gemini CLI, per tool: in observe mode, how many tasks were watched and how many the pick would have made lighter or given more care, and when the switch-on note was shown. Counts and times only. Owner only | The observe-mode note, as Claude Code gives it; never uploaded |
| `~/.modelmancer/weeks.json` | OpenCode, Gemini CLI and the proxy: the week (such as `2026-W51`) each last gave its weekly note. Owner only | The weekly note once a week, as Claude Code gives it; never uploaded. `modelmancer week` and `modelmancer receipt` read the tools' receipt files on this machine only when you run them |
| `~/.modelmancer/models.json` | The command-line tools (OpenCode, Gemini CLI, the proxy, `modelmancer verdict`): the model ids in ModelMancer's tables when they last looked, and the ones new then. Owner only | One note when a model is new, and `modelmancer verdict`; never uploaded |
| `~/.modelmancer/ranges.json` | OpenCode and the proxy, per tool and provider: per kind of work and size, two multipliers and a task count saying how their cost ranges compared with what tasks used (the plugin's range calibration, in its own format). Owner only | Their cost estimates come to mean what they say; never uploaded |
| `~/.modelmancer/recent.json` | OpenCode, Gemini CLI and the proxy: per finished task that changed files (last 3 days, up to 50 per repository), as the plugin's recent tasks: repository name, kind of work, size, starting level, tool, provider, model, effort, end time, whether it was risky and the repository-relative paths it changed. Owner only | To notice rework across sessions and tools, as Claude Code does; never uploaded |
| `~/.modelmancer/opencode-notes.json` | OpenCode: ModelMancer's own notes waiting to be shown (the weekly line, new models, the sharing question and the like), each with its time and whether it was shown; fixed texts, never prompts or code. Owner only | Shown as toasts by ModelMancer's OpenCode TUI part, or once under `modelmancer week` / `receipt`; never uploaded |
| `~/.modelmancer/share-asked.json` | The command-line tools: how often and when the sharing question was shown, and when sharing was turned on. Owner only | So the question is asked at most twice, a week apart, and `modelmancer share` can say since when it is on; never uploaded |
| `~/.modelmancer/welcomed.json` | The command-line tools that have shown their welcome note. Owner only | The welcome is shown once per tool; never uploaded |
| `~/.modelmancer/nudges.json` | Per tool: when the fresh-session advice last spoke and how often in a row it was passed over. Owner only | Its quiet hour and quiet week across sessions; never uploaded |
| `~/.modelmancer/lessons.jsonl` | OpenCode and the proxy: per finished Claude task, a lesson in the plugin's shape (the last 500): labels, numbers, folders two levels deep and hashed word features; never prompt text or file names. Owner only | For a learner such as ModelMancer Pro, which reads it on this machine; never uploaded by ModelMancer |
| `~/.modelmancer/mode.json` | The mode you chose with `modelmancer on`, `observe` or `off` (one of those words). Owner only | Whether OpenCode and Gemini CLI apply their picks, where `MODELMANCER_MODE` is not set; never uploaded |
| `~/.modelmancer/plan.json` | The Claude plan you stated with `modelmancer plan`, one of the same fixed list. Owner only | Limit estimates in OpenCode and `modelmancer route`; never uploaded |
| `~/.modelmancer/route-receipts.jsonl` | `modelmancer route`: per pick (the newest 500), the tool, model, effort, kind of work, size, estimate, and whether it stretched or was risky; never the task's words. Owner only | `modelmancer receipt --tool route` and `modelmancer week`; never uploaded |
| `~/.modelmancer/version-check.json` | The same, for OpenCode, Gemini CLI, the proxy and `modelmancer route` | Their one check a day between them (see [the same check from the command-line tools](#the-same-check-from-the-command-line-tools)) |
| Recent tasks (last 3 days, up to 50 per repository) | Per finished task that changed files: repository name, kind of work, size, starting level, end time, and the repository-relative paths of the files it changed | To notice when a later task, also in a later session, fixes those files or a failing check names them: that earlier task then counts as gone wrong. Never uploaded, shared or synced; deleted after 3 days and by `/mancer forget` |
| Lessons (last 300 tasks) | Per finished task: repository name, kind of work, size, starting level, outcome, cost, requests, limit share, the starting estimates, escalations and helper agents (kind of job, level, verdict), the folders of changed files (two levels deep, such as `src/billing`), and hashed word features; since 0.3 also the exact model and effort, the tool (`claude-code`) and the codebase bucket; never prompt text or file names | For a learner such as ModelMancer Pro, which reads them on this machine |
| Models seen | The model ids in ModelMancer's tables when it last looked, and the ones that were new then | One note when a new model appears; `/mancer verdict` |
| Your plan (since 0.5.4) | The plan you stated with `/mancer plan`, one of a fixed list (Pro, Max 5x, Max 20x, Team standard or premium seat, Enterprise, API), or nothing | A starting limit rate for your plan until yours is measured; the label on shared rate bands |
| Spend log (since 0.5.4) | Cumulative spend at API prices on this computer (all Claude Code sessions and helper agents, per model tier), the limit readings with their times and reset times (kept 14 days, at most 500), and the hours with spend (14 days); numbers only | Measures how much of your limit a dollar of work uses; never uploaded |
| Estimate calibration (since 0.5.4) | Per kind of work and size: two multipliers and a count | Makes the estimate ranges mean what they say; never uploaded |
| `~/.modelmancer/cost-checks.json` | OpenCode, per provider: for its last 20 sessions, how OpenCode's own cost compared with ModelMancer's (a ratio, a dollar amount and a time). Owner only | Keeps its dollar figures in line with OpenCode's; never uploaded |
| Cost cross-check (since 0.5.4) | For the last 20 sessions: how Claude Code's own cost estimate compared with ModelMancer's (a ratio, a dollar amount and a time) | Keeps dollar figures in line with `/cost`; never uploaded |

`/mancer export` shows the learned data. `/mancer forget` deletes it, and the lessons and recent tasks too.
For the command-line tools, `modelmancer export` and `modelmancer forget` do the same for
`learned.json`, `lessons.jsonl`, `recent.json`, `observe.json` and `route-picks.json`; receipts stay.

The proxy reads the tool calls in the requests it passes on (names, file paths, commands and their
results, since your last message) in memory, to notice failing checks, risky files and rework. It
keeps only what the table above says (file paths in `recent.json`); commands and outputs are never
written.

`/mancer verdict` reads `~/.modelmancer/outcomes.json` (what `modelmancer record` saved) on this
machine when you run it, to judge a model on all your results. Nothing is sent.

## Your past conversations (`/mancer replay`)

Only when you run `/mancer replay`, ModelMancer reads Claude Code's own conversation files on this
machine (the folder of the current session's transcript, or with `all` every project's folder next
to it): the requests you typed, the model, effort and token counts of each answer, the files edited
and whether commands failed. Each conversation is held in memory only while it is replayed through
the picker; what it shows you is counts, labels and estimated dollars. Nothing is stored, nothing
is sent, and nothing is read at any other time.

### Sharing a summary of your past weeks (`/mancer replay share`)

Never automatic. After a replay you may type `/mancer replay share preview`, which shows the exact
bodies that would be sent, a short summary (weeks, tasks, and how many tasks were skipped and why),
and sends nothing. `/mancer replay share send` then sends exactly those bodies and nothing else (it
refuses to send what you have not previewed in the same session). Both need your yes to community
sharing at the current wording of the consent text (`/mancer share on`); without it, with the
`community` setting `off`, or without a community service, they say so and stop, and read nothing.
A hook never runs them.

What is sent: at most the last 12 full weeks before the current one, one contribution per week in
the same format 3 as the weekly sharing, marked `"source": "history"`. The service keeps it in its
own row and never lets it move the live community starting points. Per model, effort and kind of
work (the same fixed labels, and only for models in ModelMancer's tables) and for the tool
`claude-code` (plus the codebase bucket for the project you ran the command in only; none for
other projects): `wk` (tasks that week, how many went well or badly), `tok` and `min` (size bands),
`chk` (checks passed or failed at the end), `com` (ended in a commit). Never `undo` or `exp`.
Since 0.5.4 also `est`: per model tier (or another provider), kind of work and size, how many tasks
took how many requests (`r` bands, as in the weekly `est` below), from every task that was not a
short turn, even where the effort or outcome is unknown. Never how an estimate did (none was shown
then) and never a limit rate.
Capped at 30 tasks per cell and noised on your device exactly like the weekly counts. A week
belongs to the ISO week the task started in. Tasks are left out, and counted in the preview, when
the conversation did not record the effort (it is never guessed), the model is not in the tables,
no outcome could be told, or the task is short (under 8 requests); a week the days read only partly
cover is left out too. No text, path, file or project name, no hash and no other model id is in any body. The
week labels you sent are kept on this machine, so the same weeks are not sent twice unless you add
`--again` (the service keeps one row per install and week, so a resend replaces rather than adds).
`/mancer share reset` gives a new random install id for later contributions; it does not link or
unlink earlier ones.

### Sharing from the command line

For people who use OpenCode, Gemini CLI, the proxy, or Antigravity CLI and Kiro CLI through
`modelmancer route`, with or without Claude Code. Off unless you turn it on, with the same question
and the same rules as the plugin:

- `modelmancer share` shows the question above and exactly what would be sent;
  `modelmancer share preview` prints only the exact data. Neither sends anything.
- `modelmancer share on` is your yes to the current wording; `modelmancer share off` stops it. A yes
  to an older wording does not count. This yes is separate from the plugin's `/mancer share on`.
- **What is sent:** the same contribution format 3, caps and noise as the plugin: counts per
  provider, model, effort and kind of work, and the same per coding tool (`opencode`, `gemini-cli`,
  `proxy`), with the size, check and commit counts of the tasks that ended in the last 7 days. It is
  built from `~/.modelmancer/outcomes.json` and the adapters' receipts
  (`opencode-receipts.jsonl`, `gemini-cli-receipts.jsonl`, `proxy-receipts.jsonl`, the last 7 days).
  No start-level or feature counts, and never text, paths, names or hashes.
- **Route picks:** `modelmancer route` (how Antigravity CLI and Kiro CLI use ModelMancer) never learns
  how a task went, so for it the contribution may carry `picks`: how often it picked each model and
  effort, per coding tool and kind of work, in the last 7 days, for example
  `"picks": { "agy": { "google/gemini-4-neon/high": { "coding": 4.6 } } }`. The tool is the
  `--tool` label (`claude`, `codex`, `agy`, `copilot`, `aider`, `cline`, `kiro`, `opencode`; without
  `--tool`, the command's default); the model key can only name a model and effort from ModelMancer's
  own tables; the kind of work is one of the fixed categories. Each count is capped at 30 and noised
  like every other count, a count that ends at zero is left out, at most 100 cells, and they are the
  first to go when a body is too large. They are counted in `~/.modelmancer/route-picks.json` (owner
  only, per UTC day, kept 8 days) only while this sharing is on: without `modelmancer share on` no
  file is written. Picks say nothing about whether the pick was right, so they never change the
  community defaults or calibration; the service only pools them into its weekly research totals.
- **When:** at most once per ISO week, when OpenCode starts, when a Gemini CLI session ends (waited
  on for at most 5 seconds), from the proxy (at start and every 6 hours), or from `modelmancer route`,
  in a separate background process so the command never waits (started only when the week's share is
  due). A network failure is silent and tried again the next week.
- **One install per machine:** the install id lives in `~/.modelmancer/community.json` (owner only).
  Whichever of the plugin and the command line runs first creates it; the other adopts it. The
  plugin writes its existing id there when the file has none (once it shares, has shared, or the
  file exists), and `/mancer share reset` writes the new id there too.
- **No double counting:** the file records which sender sent each week. The command line skips a
  week the plugin has sent, and the plugin skips a week the command line has sent. When the plugin
  sent last week, the command line leaves the week to it until Wednesday (UTC). With your command
  line yes, the plugin's weekly share also carries the command line's counts, estimate cells and
  route picks above, merged into its own, so one send covers both; without that yes it carries none
  of them. Each claims the
  week just before sending and gives it back if the send fails. The plugin's own weekly share
  already includes `outcomes.json`, so a week is never sent twice for the same install.

## Reading your repository

To size tasks, ModelMancer lists the repository's tracked file names (`git ls-files`) when a
session starts, and, for a task that names an area ("the auth system"), counts files that import
it (`git grep`). Both run locally; only counts are kept, in memory for the session and on the
task's receipt. From the same list of names it works out the repository's **codebase bucket**:
the main language (by file extension; "other" when no language holds a fifth of the source
files), a size bucket (under 200 tracked files, under 2,000, or more) and whether any test files
exist. Only that label (such as `python/large/tests`) is kept, on receipts and lessons; the names it
was worked out from are not. File contents are never stored or sent. The names of changed files are kept only
for tasks finished in the last 3 days, on this machine (Recent tasks, above), and never leave it;
the lessons keep only the folders of changed files, two levels deep.

When a helper agent starts, ModelMancer looks up whether that agent has a model of its own. It reads agent
files (`.claude/agents` in your project and in your home folder, and an installed plugin's) and, to find a
plugin's folder, Claude Code's own list of installed plugins. This happens on your computer. Only the agent's
name and its model go into ModelMancer's local log; nothing of it is uploaded.

## Other plugins

Other plugins can read receipts, status, limits, the learned numbers and the lessons through
`$.mancer`. They can pass in learning from your other machines (ModelMancer Pro's encrypted sync),
fresher community defaults, advice from a learner such as ModelMancer Pro, or your team's rules
from the ModelMancer Team dashboard (floors per path and kind of work). What they pass in is
validated, kept in memory only, and can never move work below a safety floor. No interface returns
prompt text.

## Daily version check

On by default; off with the setting `versionCheck` (in `/config`, under ModelMancer), with
`DO_NOT_TRACK=1`, or with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. It never runs in headless
sessions (scripts, CI) or when ModelMancer is set to off.

At most once a UTC day, when an interactive session starts, ModelMancer asks
`https://api.modelmancer.dev/v1/version` for the latest version, and tells you once when a newer
one is out. **What is sent** is this, and nothing else:

```json
{ "version": "0.2.0", "week": true, "month": false }
```

`week` and `month` say whether this is the install's first check of the ISO week and of the month,
so the number of installs active in a week or month can be counted without any id.

- **Not sent:** an install id, your name, account or email, prompts, code, file names, repository
  names, settings, or anything ModelMancer learned.
- **Server:** it adds one to a counter for the day and version (and to the week and month counters
  when those flags are true), and keeps nothing else: no IP address, no install id, no request log.
  Like every website, the host (Cloudflare) sees your IP address to deliver the answer; the server
  uses it only for a short-lived rate limit and does not store it. The counts are kept.
- **On your machine:** the plugin store keeps the date, week and month of the last check, the
  latest version it heard of, and the version it last told you about.
- `/mancer version` shows your version, the latest one it heard of, and whether the check is on.

### The same check from the command-line tools

ModelMancer's engines for OpenCode, Gemini CLI and the proxy, and the `modelmancer route` command
(how Antigravity and Kiro use ModelMancer), send the same request, so free installs that never open
Claude Code are counted too: the version number and the two flags above, nothing else, at most once a
UTC day between them. OpenCode checks when it starts, Gemini CLI when a session ends (waiting at most
5 seconds), the proxy when it starts and every 6 hours, and `modelmancer route` starts it in a separate
process, so the command and your prompt never wait for it.

- **Off** with `MODELMANCER_VERSION_CHECK=off`, `DO_NOT_TRACK=1`,
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` or `MODELMANCER_MODE=off`. It never runs in CI.
- **On your machine:** `~/.modelmancer/version-check.json` keeps the same dates and version numbers
  as the plugin store does (owner-only). The tools share it; Claude Code keeps its own, so a computer
  that uses both sends one check from each.
- **A newer version** is noted once in the tool's log (`~/.modelmancer/opencode.log`,
  `gemini-cli.log`, `cli.log` for `modelmancer route`, or the proxy's terminal); nothing interrupts
  the tool.
- `modelmancer version` shows your version, the latest one heard of, and whether the check is on. It
  sends nothing.

## Optional: reading with a small model (the `secondOpinion` setting)

Off until you say yes. After a few tasks whose words did not say what kind of work they are,
ModelMancer asks once, in the row above the prompt, whether a small model may read each new task.
**Use it** turns it on; **No thanks**, or passing it by, leaves it off, and it does not ask again.
`/mancer reading on` and `off` change it any time, and the setting `secondOpinion` turns it on for good.
When on, for each new task, ModelMancer sends your message (up to 1,500 characters) to a small Claude model **through your own Claude Code connection**: the same provider,
account and data terms as the rest of your session. Nothing goes to ModelMancer or any third party.
Code blocks, quotes, log lines and text Claude Code marks as pasted are taken out first. Other text you paste
into a message looks the same as typed text and is sent with it. Messages from other sessions, channels,
schedules or plugins are never sent.

In OpenCode, Gemini CLI and `modelmancer route` (`MODELMANCER_SECOND_OPINION=on`, or
`--second-opinion` for the command) the same text goes to the session's own provider (Anthropic,
OpenAI, Google, xAI, Mistral, DeepSeek or Qwen) with your key for it from the environment; without
one, nothing is sent. The proxy (`--second-opinion`) sends it where the tool's own request goes, with the tool's
own headers. ModelMancer keeps no copy.

## Community learning

Community learning helps tune the starting levels for everyone. It is **opt-in**: with the default
setting (`ask`), ModelMancer sends nothing unless you answer yes (the **Share counts** button, or
`/mancer share on`).

**When it asks.** In the row above the prompt, never in a way that stops your work: not in the first
week or before 15 finished tasks (short turns do not count), and only at a good moment, after a 👍
or the weekly note. The row shows a short summary of the wording below with three buttons: **Share
counts**, **No thanks**, and **See what's sent**, which replaces the summary with the full wording.
If you pass it by, it is shown once more, at least a week later, and then never again; after **No
thanks** (or `/mancer share off`) it is never shown again. A team using ModelMancer Pro can ask its
members to share: the question may then come sooner, starting with "Your team asks members to share
anonymous weekly counts with ModelMancer." The team only asks. Each member answers for themselves,
and nothing is turned on or sent for them. `/mancer share` shows where you stand at any time, with
the full wording while you have not answered.

The full wording, which is what you agree to:

> Share anonymous weekly counts? They improve ModelMancer's starting picks for everyone. Pooled totals, where at least 30 installs contributed, are also used for research, published reports and datasets, and ModelMancer's paid insights. Only counts and fixed labels are sent, never your code, prompts, file or project names. Raw contributions are deleted after 26 weeks and never sold, and the community starting points stay free. See exactly what would be sent with /mancer share preview.

**Consent versions.** The wording has a version (version 2 is the one above; a yes given before
versions existed counts as version 1, which did not mention research, reports, datasets or paid
insights). ModelMancer stores the version you agreed to and sends it with every contribution. When
the wording changes, nothing is uploaded until you are asked again, once, and say yes. A no stays a
no. The plugin setting `community: share` does not skip this: it waits for the yes to the current
wording too.

**What is sent**, at most once a week:

```json
{
  "schema": 1,
  "install": "a random id, new on /mancer share reset",
  "week": "2026-W50",
  "version": "0.1.0",
  "data": "2026-12-11",
  "cats": { "coding": { "0": { "n": 12.4, "good": 10.1, "bad": 1.7 } } }
}
```

That is, for each kind of work and starting level, how many tasks went well or badly, summed across
all your repositories.

Since 0.2.0 it may also carry `"features"`: how the newer features fared that week, as counts only,
capped and noised like the rest.

```json
"features": {
  "stretch": { "coding": { "n": 4.2, "good": 3.1, "bad": 0.9 } },
  "review": { "cheaper": { "n": 2.3, "issues": 1.1 } },
  "feedback": { "good|down": 1.4 },
  "why": { "coding": { "too-weak": 1.2 } },
  "nudge": { "shown": 3.1, "followed": 0.8 }
}
```

`stretch`: stretched tasks per kind of work and how they went. `review`: commit reviews per trigger
(risky files, cheaper work, many files, always) and how many found blocking issues. `feedback`: your
👍/👎 against the outcome ModelMancer had guessed, so we can see whether its guesses are right.
`why`: the fixed reasons for 👍/👎 per kind of work (quality, value, too-weak, too-costly, wrong,
broke). These are fixed labels; your own words are never sent. `nudge`: how often the
fresh-session nudge was shown and followed. The service accepts only these keys and labels.

It may also carry
`"providers": { "openai/gpt-6.2-sol/high": { "coding": { "n": 9.8, "good": 8.9, "bad": 1.2 } } }`:
the same counts per provider, model and effort, capped and noised the same way. They come from two
places on this machine: the plugin's finished tasks with a known outcome (Claude, at the model and
effort the receipt records), and what you saved with `modelmancer record` (`~/.modelmancer/outcomes.json`,
read only when a contribution is built). Tasks whose outcome is unknown, which includes every proxy
receipt, add nothing. Keys can only name a model and effort from ModelMancer's own tables (the service drops a
model it does not know and keeps the rest), at most 150 cells, most-used first. Noise hides the
counts, not which cells exist: a contribution shows which providers, models, efforts and kinds of
work this install used, as the start-level counts already show which kinds of work it did. The command line can share too, with
its own yes: see [Sharing from the command line](#sharing-from-the-command-line).

Since 0.3 (contribution `"format": 2`) it may also carry the same counts split by **coding tool**
and **codebase bucket**, so the community can learn which model does which kind of work well in
which tool and kind of codebase:

```json
"format": 2,
"slices": {
  "claude-code": { "anthropic/claude-opus-5-5/high": { "coding": { "n": 9.6, "good": 8.7, "bad": 1.1 } } },
  "claude-code|typescript/medium/tests": { "anthropic/claude-opus-5-5/high": { "coding": { "n": 6.2, "good": 5.8, "bad": 0.7 } } }
}
```

The tool is one of a fixed list (`claude-code`, `opencode`, `gemini-cli`, `codex`, `copilot`,
`aider`, `cline`, `kiro`, `antigravity`, `proxy`, `other`); the codebase bucket is one of 18
languages (or `other`), three sizes and tests yes/no. Nothing else can be written there: the
service refuses any other label. At most 100 such cells, most-used first, capped and noised like
the rest, and the whole contribution is kept under 30 KB (slices dropped first). A service released
before 0.3 accepts the contribution and ignores the slices.

Contribution `"format": 3` (since 0.4.0) is what a sharing install sends: every contribution carries `"consent": 2` (the wording
version you agreed to), and a cell may carry, besides `n`, `good` and `bad`, these counts of tasks:

```json
"anthropic/claude-opus-5-5/high": { "coding": {
  "n": 9.6, "good": 8.7, "bad": 1.1,
  "tok": { "t1": 3.2, "t2": 5.1 },
  "min": { "m1": 6.0, "m2": 2.4 },
  "chk": { "pass": 4.1, "fail": 0.9 },
  "com": 3.0, "undo": 0.5, "exp": 0.0,
  "wk": { "n": 7.2, "good": 6.1, "bad": 1.4 }
} }
```

- `tok`: tasks by size in tokens (input, output and cache, including helper agents): `t0` under 10k,
  `t1` 10k to 50k, `t2` 50k to 200k, `t3` 200k to 1M, `t4` over 1M.
- `min`: tasks by wall-clock time: `m0` under 2 minutes, `m1` 2 to 10, `m2` 10 to 30, `m3` 30 to 90,
  `m4` over 90.
- `chk`: tasks whose checks (tests, build, lint) passed or failed at the end; tasks where no check ran
  are in neither.
- `com`: tasks that ended in a commit. `undo`: commits undone within 7 days, counted in the week
  they were checked (see below), so it comes from tasks one or two weeks old.
- `exp`: tasks where the explore setting swapped the pick (removed in 0.5.11, so 0 from then on).
- `wk`: the cell's true weekly counts: tasks that ended in the same 7 days as the counts above
  (`n` tasks, `good`, `bad`), capped and noised the same way. The cell's own `n`, `good` and `bad`
  are decayed running counts that tune the live starting points; research reads `wk` only. Only
  format 3 contributions carry it; older formats are left out of the weekly archive.

The service accepts only these keys, each a number from 0 to 30; anything else is refused. The
counts are for the tasks of the last 7 days, capped at 30 tasks per cell and noised like `n`.

**The 7-day undo check is local.** When a task makes a commit, ModelMancer keeps git's short hash
of it in that task's receipt on your machine, and nowhere else. When a session starts 7 to 14 days
later, it asks your local git history two questions about each such commit: is it still on a branch
or tag, and did a revert of it appear in the week after the task. It sends only how many were
undone. If git cannot answer (it fails, or the commit is not in this clone), nothing is counted and
nothing is guessed; after 14 days the hash is dropped. A commit rewritten by a rebase or amend is
no longer on any branch and counts as undone. The hash is removed from the receipt once checked,
and never leaves your machine.

**Estimates and limit rates (since 0.5.4).** A format 3 contribution may also carry:

```json
"est": { "opus|coding|medium": { "n": 6.1, "usd": [2.0, 2.2, 1.1], "req": [1.4, 3.0, 1.9], "r": { "r2": 1.2, "r3": 3.9, "r4": 1.0 } } },
"lim": { "plan": "team-premium", "w": { "*": -9, "opus": -9, "fable": -6 }, "f": 2 }
```

- `est`, per model tier (`haiku`, `sonnet`, `opus`, `fable`) or another provider (`openai`,
  `google`, ...), kind of work and size, for the real tasks (8 requests or more) that ended in the
  last 7 days: `usd` and `req` count tasks whose cost and requests came in below the typical
  figure ModelMancer showed, between typical and high, and above high; `r` counts tasks by requests
  (`r0` under 4, `r1` 4 to 7, `r2` 8 to 15, `r3` 16 to 31, `r4` 32 to 63, `r5` 64 to 127, `r6` 128 or
  more). Capped at 30 tasks per cell and noised like every count; at most 120 cells. From the
  command line, the same for the other tools' own tasks.
- `lim`, only when ModelMancer has measured how much of your limit a dollar of work uses on this
  computer (core/ledger.ts): that rate as a band number (each band 25% wide, so `-9` means about
  0.13% to 0.17% of the weekly limit per dollar), moved by noise on your device; `w` for the weekly
  limit, for all models (`*`) and per model where measured, `f` for the five-hour limit. `plan` is
  the plan you stated with `/mancer plan`, or `unknown`. Never a dollar amount, never how much of
  your limit is used or left, never the times. A starting rate taken from the pool is never sent back.

Claude Code does not tell plugins which plan or seat you have, so the label is only what you
stated. Pooled across at least 30 installs, request bands become starting guesses for new installs
and new models (until you have 3 tasks of a size), and rate bands per plan and model become the
starting rate for people on that plan until their own is measured. How the estimates did is summed
for the maintainer, to fix the estimate where it is off for everyone. The service accepts only these
keys and labels, and a service released before them stores the contribution without them.

**Pooled and kept.** Contributions are pooled for the community starting points, as before. Where at
least 30 installs contributed to a cell, the pooled totals (including the typical size bands) are
also used for research, published reports and datasets, and ModelMancer's paid insights. Each week,
the service also keeps the pooled totals of every cell that at least 10 installs contributed to Only contributions shared under consent version 2 or later go into these totals; what was shared under the earlier question is used only for the starting points.
(sums only, no install ids), without a time limit, for research; it publishes a number only for a
cell of at least 30 installs. Raw contributions are deleted after 26 weeks, are never sold, and the
community starting points stay free.

**Who sees the pooled numbers.** The free plugin ships the starting levels and the counts per
provider and per tool in each release, after the maintainer reviewed them. The counts cut by
codebase type go only into the approved defaults that ModelMancer Pro's license server reads; they
follow the same thresholds. Contributing is free and stays opt-in either way.

**How the thresholds protect you.** The service publishes a number only for a cell enough installs
contributed to, so no one install's data can be read back out:

| Published cell | Needs |
|---|---|
| Starting level of a kind of work | 30 installs and 200 tasks |
| Provider, model, effort and kind of work | 30 installs (the typical size bands of a cell: 30 installs that sent bands) |
| The weekly archive for research (not published) | 10 installs per cell; a number is published only from 30 |
| Route picks in the weekly archive (tool, model, effort and kind of work; not published) | 10 installs per cell; a number is published only from 30 |
| Estimates and limit-rate bands in the weekly archive (not published) | 10 installs per cell; a number is published only from 30 |
| A starting request guess (model, kind of work, size), a plan's starting rate, how estimates did | 30 installs that sent them; `unknown` and API plans never become a starting rate |
| The same in one tool | 30 installs, and the cell above published |
| The same in one tool and one codebase bucket | 30 installs, and the tool cell above published |

Splitting a cell into finer ones could let someone subtract the published parts from the whole and
see the rest. So where a cell is split, the installs left out of the published finer cells (in no
finer cell, or in one that was withheld) must number none or at least 30; otherwise more finer cells
are withheld until that holds (`publishable` in `core/community-aggregate.ts`). Each install counts once per
cell (its latest week), the top and bottom 10% of installs by bad share are trimmed, and every count
was already capped at 30 and noised on the device before it left.

- **Not sent:** prompts, code, file names or paths, repository names, model outputs, the words of
  a `m:good`/`m:bad` or a review, your name,
  account or email, or any identifier beyond the random install id.
- **Noise:** before sending, each count is capped at 30 and Laplace noise is added on your
  device, so a single contribution reveals little about any one week of work.
- **Transparency:** `/mancer share preview` shows the exact JSON before anything is sent, with
  what each field means.
- **Control:** `/mancer share off` stops sharing; `/mancer share reset` replaces the install id so
  earlier contributions can no longer be linked to you.
- **Deletion on request:** `/mancer share` (and `modelmancer share` on the command line) shows your
  install id. Email it to [hello@modelmancer.dev](mailto:hello@modelmancer.dev) and ask for deletion:
  the maintainer deletes every raw contribution stored under that id, weekly and one-time history
  alike. The weekly totals already pooled stay: they are anonymous sums of at least 10 installs, hold
  no install ids and cannot be split back into one install's data. Ask before `/mancer share reset`,
  or send the old id too: after a reset the service cannot tell which earlier rows were yours.
- **Server:** the community service ([community-server/](../community-server)) stores only the
  validated contribution, no IP addresses, headers or request logs, and deletes contributions after
  26 weeks. Before then it adds each week's pooled sums to an archive (cells of 10 or more installs,
  no install ids) that is kept. To tell the maintainer when the pooled defaults would change, it also keeps a hash of
  each suggested change it has reported, which holds no counts or install ids.
- **Use:** contributions are pooled with outlier-trimmed sums, minimum thresholds and safety floors.
  A maintainer reviews the result and ships it in a release (`core/community-defaults.ts`). Your
  install never downloads anything at runtime.

The service runs at `https://community.modelmancer.dev` (Cloudflare Workers, database in the EU),
with request logging off. Nothing is sent without your consent.

## Other plugins

ModelMancer exposes `$.mancer` to other Claude Code plugins you install: receipts, status, limits,
learned numbers and lessons. These contain numbers and labels only, plus repository names and the
folders of changed files. See [types/index.d.ts](../types/index.d.ts).

## Contact

Privacy questions: open an issue, or use the private channel in [SECURITY.md](../SECURITY.md).
