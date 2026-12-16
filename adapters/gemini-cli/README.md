# ModelMancer for Gemini CLI

A Gemini CLI extension that switches the **model** automatically, per task. Checked against
Gemini CLI v0.73.0 (released 2026-12-08), source at commit `1ae374fd57f7`, on 2026-12-13.

## What works, by sign-in

| | Model per task | Thinking level per task |
|---|---|---|
| Login with Google | **yes**, this extension | **no** (Gemini CLI keeps its own: HIGH) |
| API key (`GEMINI_API_KEY`) | **yes**, this extension | **yes, with the proxy** (below) |
| Vertex AI | **yes**, this extension | no |

Why: Gemini CLI's `BeforeModel` hook may change the model of a request, but Gemini CLI copies back
only the model, the messages and four sampling settings from a hook. The thinking level is not one
of them (`hookTranslator.ts`, `fromHookLLMRequest`). So the extension picks at the level Gemini CLI
actually uses (HIGH for Gemini 3 and later): each model is weighed at that level, so where a task
needs more than a model reaches at HIGH, a stronger model is picked. It records that level.

## What it does

- **Each message you send** is read the way the Claude Code plugin reads it; a new task gets a new
  pick from Google's own table (Gemini 3.8 Flash, Gemini 4 Hydrogen, Neon, Carbon: their prices,
  levels and the outcomes recorded for them). `m:opus`, `m:auto`, `m:off`, `m:good`, `m:bad` work.
- **On your screen** (Gemini CLI shows a hook's `systemMessage` to you, not to the model): the pick
  at each new task, as Claude Code's status line shows it (`ModelMancer: using Gemini 4 Neon high ·
  debugging`; in observe mode `ModelMancer (watching only): would use Gemini 4 Neon high · data
  migration (handled as risky work). modelmancer on applies it.`), a welcome note the first
  time, and ModelMancer's notes (a risky file raised the pick,
  a step changed), at most 6 in 10 minutes as in Claude Code. `MODELMANCER_STATUS_COST=on` adds the
  task's cost estimate, `MODELMANCER_STATUS_LINE=off` leaves out the pick, `MODELMANCER_NOTES=off`
  shows nothing (the log still has it all).
- **Stretch mode** (off unless you turn it on), as in Claude Code: routine work starts one step
  cheaper, never debugging, security, architecture, reasoning or risky work, and never below the
  lowest start. ModelMancer says so once per conversation, and the task's receipt notes it.
  Claude Code's `auto` acts only near a Claude plan's limit; no Claude plan runs here, so `auto`
  does nothing. `MODELMANCER_STRETCH=on`. Only the model can change here
  (the thinking level is fixed), so a stretched task may keep its model.
- **Reading with a small model** (second opinion; off unless you turn it on), as in Claude Code: each new task
  is classified by Gemini's small model before the pick, with `GEMINI_API_KEY` (or
  `GOOGLE_API_KEY`) from the environment; without a key, no call. What the words found risky stays risky; at most 60 a
  conversation, 2.5 seconds. `MODELMANCER_SECOND_OPINION=on`.
- **To-do lists** (`write_todos`) size the task as TodoWrite does in Claude Code, and the model is
  picked again. Named from Gemini CLI's source, not yet seen in a running Gemini CLI.
- **Reports**, as in Claude Code: once a week your screen says how last week went; `modelmancer week`
  and `modelmancer receipt` show the details. Its hooks see no token counts, so costs are estimated
  from the text (about four characters a token) and labelled so.
- **A long conversation**: the hooks see no token counts, so the size is measured from the text of each
  request (about four characters a token, never kept); from there the plugin's advice applies, as in
  Claude Code: a fresh session for an unrelated task, otherwise how to keep it smaller.
- **New models**, as in Claude Code: when ModelMancer's tables gain a model, your screen says so once,
  at a session's first message; `modelmancer verdict` judges it from your own recorded results.
- **Before each model request** it sets the pick as the model, for the session's main model only:
  a request for a model outside Google's table (a utility model, Gemma, 2.5) keeps its own.
- **Helpers:** Gemini CLI's subagents go through the same hook and cannot be told apart from the
  main conversation (the hook input has no agent field), so they get the task's pick.
- **No delegation policy.** Claude Code and OpenCode tell the model when to hand work to a helper.
  Gemini CLI's sources do not confirm helpers a model starts, and ModelMancer could not give them a
  model of their own, so it sends no such advice here: no split suggestions or helper nudges either.
- **Risk reminders** (on mode), as Claude Code attaches them: for a migration, security-sensitive
  code, money logic, infrastructure and your repository's own checklist, beside your message when a
  task starts (`BeforeAgent`) and beside a tool's result when a risky file is first changed
  (`AfterTool`). Off with `MODELMANCER_REMINDERS=off`.
- **Review before a risky commit** (on mode), as in Claude Code: a `git commit` or `git push` whose
  staged files need a review (risky paths, 8 or more files, your team's rules) is held once
  (`BeforeTool`), and the model is asked to review the staged diff read-only before committing again.
  Gemini CLI's helpers cannot get a model of their own, so the main model does the review, on
  ModelMancer's reviewer model (the strongest Gemini model of that rank) until the next commit goes
  through. `MODELMANCER_COMMIT_REVIEW=always` or `off`.
- **Learning and receipts:** as for OpenCode: outcomes from your words, `m:good` / `m:bad`, commits
  and test runs, recorded under provider, model, effort, kind of work and `tool: "gemini-cli"`.
  Receipts in `~/.modelmancer/gemini-cli-receipts.jsonl` count requests, with tokens and cost
  **estimated from the text** and marked so: the only hook with token counts (`AfterModel`) runs once
  per streamed chunk, and running a program per chunk would slow every answer. The proxy route has
  measured tokens and cost. Rework is noticed as in Claude Code (`recent.json`), and the commit
  review's answer is read back for its verdict.
- **Observe by default**: it writes what it would pick to `~/.modelmancer/gemini-cli.log`. As in Claude
  Code, after ten tasks where its pick would have differed from your model, your screen says so once (at
  most once a day, three times in all); choosing a mode yourself (`modelmancer on`, `observe` or `off`,
  or `MODELMANCER_MODE`), observe included, stops that. `modelmancer on` is kept in
  `~/.modelmancer/mode.json` and counts from the next message; a set `MODELMANCER_MODE` still wins.

## Setup

Needs Node 22.18 or later and this repository on your machine. In the repository folder:

```bash
gemini extensions link "$PWD/adapters/gemini-cli"
```

`link` keeps the extension here, where it finds the engine. (`gemini extensions install` would copy
the folder elsewhere; then set `MODELMANCER_DIR` to this repository.) Gemini CLI lists the hooks and
asks you to confirm. Switch it on in the shell that starts Gemini CLI:

```bash
export MODELMANCER_MODE=on                                  # observe (default) | on | off; or once, kept: node cli/modelmancer.mjs on
export MODELMANCER_GEMINI_MODELS=gemini-3.8-flash,gemini-4-neon   # optional: only models your account can use
```

`MODELMANCER_GEMINI_MODELS` matters with a Google sign-in: Gemini CLI's source lists
`gemini-3.8-flash` but no Gemini 4 model, and whether a Google sign-in may use Gemini 4 is
**not verified**. Name the models you can use, or it may pick one your account refuses.

In these pages and in its notes, `modelmancer` is short for `node <this repository>/cli/modelmancer.mjs`; an
alias in your shell profile makes it one word.

To remove: `gemini extensions uninstall modelmancer`. Receipts and what it learned stay in `~/.modelmancer`,
shared by every tool; delete the folder only when no other tool uses ModelMancer.

## Model and thinking level, with an API key: the proxy

```bash
node proxy/modelmancer-proxy.mjs                       # in one terminal
GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4141 gemini     # API-key mode
```

Gemini CLI then sends `generateContent` requests through the ModelMancer proxy, which sets the
model (in the request path) and `generationConfig.thinkingConfig.thinkingLevel` per task, and
records tokens and cost. When `GOOGLE_GEMINI_BASE_URL` points at the proxy, the extension's hooks
step aside. The same works for Antigravity CLI (`agy`) in API-key mode. A Google sign-in does not
use `GOOGLE_GEMINI_BASE_URL`, so it cannot go through the proxy.

## Team rules

A repository's `.modelmancer.json` applies as in Claude Code. An add-on can hand over team rules
(kept in memory) through `MODELMANCER_ADDON`: floors per path and kind of work, and the team's
model per kind of work where an admin turned it on (never for security, debugging, architecture,
analysis or coordinating agents; your own `m:` choice and floor setting come first). The add-on can
also hand over what Pro gives Claude Code: your other machines' learning, a learner's advice and
fresher community defaults, applied as there. See
[docs/MIDSESSION.md](../../docs/MIDSESSION.md#team-rules-from-an-add-on) and `adapters/addon.ts`.

## Community sharing

Off unless you turn it on. As Claude Code does, your screen asks once ModelMancer has seen 15 real
finished tasks across these tools and a week has passed since the first, never in your first
session, and at most once more a week later if you did not answer; never again after a no. `modelmancer share` shows the question and exactly what would be sent;
`modelmancer share on` turns it on, `modelmancer share off` stops it, `modelmancer share preview`
prints the exact data. Then, at most once a week, when a session ends, it sends the same anonymous counts as the Claude
Code plugin, from what this tool recorded on this machine. Network failures are silent. See
[docs/PRIVACY.md](../../docs/PRIVACY.md#sharing-from-the-command-line).

## Version check

Once a day at most, when a session ends, it sends the same version check as the Claude Code plugin:
the version number and whether this is the first check of the week and month, nothing else. A newer
version is noted once in `~/.modelmancer/gemini-cli.log`. Off with `MODELMANCER_VERSION_CHECK=off`
(or `DO_NOT_TRACK=1`); `modelmancer version` shows its state. See
[docs/PRIVACY.md](../../docs/PRIVACY.md#the-same-check-from-the-command-line-tools).

## Not verified yet

Built and tested with recorded hook payloads, not yet in a running Gemini CLI. Open: whether a
switch to a model with other thinking settings is refused (Gemini CLI keeps the thinking settings
it worked out for the original model); whether Gemini 4 works with a Google sign-in; whether the
REST API also accepts lower-case thinking levels (the proxy sends the documented upper case).
