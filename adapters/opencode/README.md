# ModelMancer for OpenCode

Switches the model and the effort automatically in OpenCode, per task, as the Claude Code plugin
does in Claude Code. Checked against OpenCode v2.5.1 (released 2026-12-09) on 2026-12-13.

## What it does

- **Each message you send** is read the way the plugin reads it. A new task gets a new pick;
  "yes, go ahead", follow-ups and tool steps keep it. `m:opus`, `m:high`, `m:auto`, `m:off`,
  `m:good` and `m:bad` at the start of a message work as in Claude Code.
- **The pick is the session's provider's own.** An OpenAI session picks among GPT-6 models at
  OpenAI efforts, a Google session among Gemini models at Gemini thinking levels, an Anthropic
  session among Claude models. Each from that provider's own table (models, efforts, prices) and
  the outcomes recorded for that provider. Providers covered: `anthropic`, `openai`, `google`,
  `xai`, `mistral`, `deepseek`. Any other provider (OpenRouter, Copilot, Ollama, …) is left alone.
- **How it switches:** OpenCode's `experimental.model.resolve` hook, before each model request of
  the agent loop: another model *of the same provider*, and its variant (OpenCode's name for the
  effort: `low` … `max`). Titles and summaries keep their own model. It only sets a model and
  variant that exist in your OpenCode catalog; anything else would fail the request.
- **Helpers (subagents)** get their own pick from their brief, like helper agents in Claude Code; one whose
  agent has a `model` of its own, or whose call named one, keeps it. As
  there, a build or review brief that lacks files, detail or what done looks like is noted in the log,
  and in on mode the brief ends with a line asking the helper for a short report (conclusions, files
  changed, open issues, how it was verified).
- **Advice on a long conversation**, as Claude Code gives it, in the log: when a new task looks
  unrelated to the last one in a conversation of 150k tokens or more, a suggestion to start it in a
  new session (`/new`) with a handoff summary, and what that saves per request (at most once an
  hour, quiet for a week after three passed over in a row); from 180k tokens, how to keep it smaller
  (subagents for noisy work, `/compact`). The size is the main session's last request; a subagent's
  requests do not count.
- **The delegation policy** (on mode): the same rules as in Claude Code for when to hand work to a
  subagent and how to brief it, appended to the system prompt of every request of the main session
  through OpenCode's `context` hook, so it is still there after a compaction. Subagents do not get
  it. Off with `"delegation": false` in the plugin's options or `MODELMANCER_DELEGATION=off`.
- **The plugin's own notes for the model** (on mode), as Claude Code attaches them:
  - when a task starts: its risk reminders (a migration, security-sensitive code, money logic,
    infrastructure, and your repository's own checklist) and, when its cost check expects a saving, its
    suggestion to hand a part to a subagent. They go beside your message that started the task, on
    every request of that task, in the same place each time (so the provider's prompt cache still
    works); the stored conversation is not changed.
  - during a task: the reminder when a risky file is first changed, and a one-time nudge after a long
    run of read-only steps or a huge command output on a costly pick. They go beside that tool's result.

  Reminders off with `"reminders": false` or `MODELMANCER_REMINDERS=off`; split suggestions and nudges
  go with the delegation setting.
- **Review before a risky commit** (on mode), as in Claude Code: a `git commit` or `git push` whose
  staged files touch risky paths (migrations, auth, payments, infrastructure, your team's rules),
  number 8 or more, or come from work done at a cheaper setting is held once, before it runs, and the
  model is asked to start one read-only review subagent first. That subagent runs on ModelMancer's
  reviewer model (Claude Opus at xhigh, or the provider's own model of that rank); the same diff is
  not held twice. `"commitReview": "always"` or `"off"` (or `MODELMANCER_COMMIT_REVIEW`); a team
  rule that always wants a review holds even when it is off.
- **Stretch mode** (off unless you turn it on), as in Claude Code: routine work starts one step
  cheaper, never debugging, security, architecture, reasoning or risky work, and never below the
  lowest start. ModelMancer says so once per conversation, and the task's receipt notes it.
  Claude Code's `auto` acts near a subscription limit that would run out before it resets; this
  tool gives no limit readings, so here `auto` acts on the estimate from your stated plan
  (`modelmancer plan`), and says why. `"stretch": "on"` (or `MODELMANCER_STRETCH=on`).
- **Trials of a cheaper start** (Claude picks, on mode), as in Claude Code: once a kind of work keeps
  going well in a repository, one in five of those tasks starts one effort step lower, and that work
  starts lower only if those went well too. `"trials": false` (or `MODELMANCER_TRIALS=off`).
- **Your plan's limit** (Claude picks): with your plan stated (`modelmancer plan max5`), the log line
  gives a pick's share of the estimated weekly limit and says when it may not fit;
  `modelmancer forecast` shows the estimate.
- **Cost cross-check:** every 10 steps, once a session reaches $1, ModelMancer compares its cost of
  each step with the cost OpenCode reports, and scales its own per provider where the two drift past
  5% (`~/.modelmancer/cost-checks.json`).
- **Reading with a small model** (second opinion; off unless you turn it on), as in Claude Code: each new task
  is classified by the provider's small model before the pick, with the provider's key from the
  environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`,
  `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY` or `DASHSCOPE_API_KEY`; no key, no call). What the words found risky stays risky; at most 60 a
  conversation, 2.5 seconds.
  `"secondOpinion": true` (or `MODELMANCER_SECOND_OPINION=on`).
- **To-do lists** (`todowrite`) size the task as TodoWrite does in Claude Code, and the pick is
  planned again; the receipt keeps the steps.
- **Rework** (on mode), as in Claude Code: a fix to a finished task's files soon after, or a check
  failing on a file a task changed in the last 3 days (`recent.json`) that this task did not, counts
  once against that earlier task.
- **Reports**, as in Claude Code: once a week a note says how last week went; `modelmancer week` and
  `modelmancer receipt` show the details from OpenCode's receipts.
- **New models**, as in Claude Code: when ModelMancer's tables gain a model, a note says so once at
  start; `modelmancer verdict` judges it from your own recorded results.
- **Notes on screen.** ModelMancer's notes for you (the welcome note the first time, how last week
  went, new models, a newer version, the switch-on note in observe mode, advice on a long
  conversation, a risky file, the sharing question) always go to the log. OpenCode's server-side
  plugins cannot show anything on screen; its TUI plugins can (`context.ui.toast.show`, see
  [OpenCode's plugin docs](https://opencode.ai/docs/build/plugins/cli)). So the notes also wait in
  `~/.modelmancer/opencode-notes.json` until something shows them once: the TUI part below, as
  toasts, or else the command line, under the answer of `modelmancer week` or `modelmancer receipt`
  ("From OpenCode: …"). The pick for each task stays in the log (`opencode.log`).
- **You stay in charge.** Pick a model yourself in OpenCode and that choice holds for the rest of
  the task (a stronger one is noted as an escalation, so ModelMancer learns it picked too low).
- **Learning.** When a task ends, its outcome is judged from your words, `m:good` / `m:bad` (a
  reason after it, such as `m:bad too costly` or `m:wrong too weak`, teaches as Claude Code's 👎 reasons do), a revert,
  commits and test runs. A known outcome is recorded under the provider, model, effort, kind of work
  and tool, and the next pick for that provider uses it. For Claude picks, a model you pin mid-task
  and those reasons teach the vocabulary, and a finished task leaves a lesson for a learner such as
  ModelMancer Pro in `lessons.jsonl` (hashed word features, never the words).
- **Receipts** in `~/.modelmancer/opencode-receipts.jsonl` (the plugin's receipt shape plus
  `tool: "opencode"`, `provider`, `model`); outcomes in `~/.modelmancer/outcomes.json` and
  `outcomes.jsonl`, and for Claude picks the learned starting levels in `learned.json`; how the cost
  ranges compared with what tasks used in `ranges.json` (so the estimate in the log line comes to mean
  what it says, as in Claude Code); one line per pick in `~/.modelmancer/opencode.log`. No prompt text, keys or
  headers in any of them. What is sent: the daily version check (its version number and two yes/no
  flags, once a day; off with `MODELMANCER_VERSION_CHECK=off`, see
  [docs/PRIVACY.md](../../docs/PRIVACY.md#the-same-check-from-the-command-line-tools)),
  and community counts only if you turn sharing on (below).
- **Observe by default.** It only writes what it would pick to the log until you switch it on. As in
  Claude Code, after ten tasks where its pick would have differed from your model, the log says so once
  (at most once a day, three times in all); setting the mode yourself, observe included, stops that.

## Setup

Needs OpenCode 2 and this repository on your machine. One file in OpenCode's plugin folder points
to the plugin here (run in the repository folder):

```bash
mkdir -p ~/.config/opencode/plugins && printf 'export { default } from "%s/adapters/opencode/modelmancer.ts"\n' "$PWD" > ~/.config/opencode/plugins/modelmancer.ts
```

For one project only, put the same file in that project's `.opencode/plugins/` instead.

To see ModelMancer's notes as toasts in OpenCode's screen, add its TUI part too: one more file,
kept outside the server plugin folder and listed under `"plugins"` in OpenCode's `cli.json` as a TUI
plugin (the entry format is in [OpenCode's TUI plugin docs](https://opencode.ai/docs/build/plugins/cli)):

```bash
mkdir -p ~/.config/opencode/tui && printf 'export { default } from "%s/adapters/opencode/tui.ts"\n' "$PWD" > ~/.config/opencode/tui/modelmancer-tui.ts
```

then add `~/.config/opencode/tui/modelmancer-tui.ts` to the `"plugins"` list of `~/.config/opencode/cli.json`.

Without it, `modelmancer week` and `modelmancer receipt` show the notes OpenCode could not (once each).

Switch it on (it observes until then) with one command, kept for every next session, run in the repository folder:

```bash
node cli/modelmancer.mjs on       # or observe | off (~/.modelmancer/mode.json; shared with Gemini CLI)
```

Everywhere below and in its notes, `modelmancer` is short for `node <this repository>/cli/modelmancer.mjs`: an alias
in your shell profile makes it one word, `alias modelmancer="node $PWD/cli/modelmancer.mjs"` (with the full path).

Or in the shell that starts OpenCode (a set variable wins over the saved mode, and the plugin's
`"mode"` option wins over both):

```bash
export MODELMANCER_MODE=on        # observe (default) | on | off
export MODELMANCER_FLOOR=sonnet   # optional: the lowest role it may pick (haiku, sonnet, opus)
export MODELMANCER_EFFORT=high    # optional: your usual effort, kept as a minimum above medium
```

A repository's `.modelmancer.json` (team rules) applies as in Claude Code.

To remove ModelMancer from OpenCode:

1. Delete `~/.config/opencode/plugins/modelmancer.ts` (or the file in the project's `.opencode/plugins/`).
2. If you added the screen part, delete `~/.config/opencode/tui/modelmancer-tui.ts` and take its line out of
   `"plugins"` in `~/.config/opencode/cli.json`.
3. Optional: `~/.modelmancer` holds its receipts and what it learned, shared by every tool. Delete the folder
   only when no other tool uses ModelMancer.

## Team rules

A repository's `.modelmancer.json` applies as in Claude Code. An add-on can hand over team rules
(kept in memory) through `MODELMANCER_ADDON`: floors per path and kind of work, and the team's
model per kind of work where an admin turned it on (never for security, debugging, architecture,
analysis or coordinating agents; your own `m:` choice and floor setting come first). The add-on can
also hand over what Pro gives Claude Code: your other machines' learning, a learner's advice and
fresher community defaults, applied as there. See
[docs/MIDSESSION.md](../../docs/MIDSESSION.md#team-rules-from-an-add-on) and `adapters/addon.ts`.

## Community sharing

Off unless you turn it on. As Claude Code does, ModelMancer asks once it has seen 15 real finished
tasks across these tools and a week has passed since the first, never in your first session, and at
most once more a week later if you did not answer; never again after a no. It asks only where you
can see it (the TUI part's toast, or under `modelmancer week` / `receipt`), never in the log alone. `modelmancer share` shows the question and exactly what would be sent;
`modelmancer share on` turns it on, `modelmancer share off` stops it, `modelmancer share preview`
prints the exact data. Then, at most once a week, it sends the same anonymous counts as the Claude
Code plugin, from what this tool recorded on this machine. Network failures are silent. See
[docs/PRIVACY.md](../../docs/PRIVACY.md#sharing-from-the-command-line).

## Not verified yet

Built and tested against OpenCode's v2.5.1 source and recorded hook shapes, not yet in a running
OpenCode. Open points:

- Whether a subagent's brief reaches the `prompt` hook. If not, helpers keep the model OpenCode
  gives them.
- Whether OpenCode's `tokens.input` includes cached tokens (receipts assume it does not) and
  whether `output` includes reasoning (receipts add `reasoning` to it).
- Which runtime loads plugins (Bun or Node). Both are handled: on Node the plugin adds the same
  module resolver the `modelmancer` command uses.
- The TUI part (`tui.ts`): written to OpenCode's documented TUI plugin API (`context.ui.toast.show`,
  packages/plugin/src/tui/context.ts) and tested with a fake context, not in a running OpenCode. If
  it does not load, the notes still reach you through `modelmancer week` and `modelmancer receipt`.
- The catalog ids: the plugin switches only to models whose OpenCode id equals the provider's API
  id (for example `gpt-6.2-sol`). Where OpenCode names them differently, it switches nothing.
