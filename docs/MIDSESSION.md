# Changing model and effort during a session, in other coding tools

In Claude Code the plugin changes the model and effort per task, mid-session. Most other coding
tools take the model and effort at start-up. This page covers what changes them mid-session, tool
by tool:

1. **Adapters that run inside the tool** (`adapters/`): an **OpenCode plugin** (model and effort,
   any sign-in) and a **Gemini CLI extension** (model, any sign-in; the thinking level cannot be set
   from a Gemini CLI hook).
2. **The ModelMancer proxy** (`proxy/`). It works with any tool that lets you set an API base URL
   and that speaks the OpenAI Chat Completions, OpenAI Responses, Anthropic Messages or Gemini
   `generateContent` API.
3. **The tool's own mechanisms**: slash commands, and config files the tool reloads.

All three use the same engine (`adapters/engine.ts`): one pick per task, from the **provider's own
table** (its models, effort scale and prices; [PROVIDERS.md](PROVIDERS.md)), learning from the
outcomes recorded for that provider. When a task ends, its outcome is judged from the person's
words, `m:good` / `m:bad`, a revert, commits and test runs, as in the plugin, and a known outcome is
recorded under provider, model, effort, kind of work and tool (`~/.modelmancer/outcomes.json`, which
the next pick reads, and `outcomes.jsonl`, one line per outcome with the tool). A Claude pick also
teaches its starting level for that kind of work in that repository, with the plugin's own rules
(`~/.modelmancer/learned.json`), and the cost range shown at a task's start is calibrated against
what tasks used, as the plugin's is (`~/.modelmancer/ranges.json`, per tool and provider); see
[PARITY.md](PARITY.md).

Facts were checked on 2026-12-12 and, for OpenCode, Gemini CLI and the Gemini API, again on
2026-12-13 against each tool's docs and source (links below). Anything marked *not verified* could
not be confirmed. Check it before you rely on it.

## Which tools switch automatically

| Tool | Model per task | Effort per task | Sign-in | How |
|---|---|---|---|---|
| Claude Code | yes | yes | any | the plugin |
| OpenCode 2 | yes | yes (OpenCode's variants) | any | [OpenCode plugin](../adapters/opencode/README.md) |
| Gemini CLI | yes | **no** from a hook; yes through the proxy with an API key | any for the model; API key for the level | [Gemini CLI extension](../adapters/gemini-cli/README.md), or the proxy |
| Antigravity CLI (`agy`) | yes, API key only | yes, API key only | API key | the proxy (Gemini `generateContent`) |
| Codex CLI, Aider, Cline CLI | yes, API key only | yes, API key only | API key | the proxy |
| GitHub Copilot CLI | **advice only** | **advice only** | | `modelmancer route`; Copilot controls its own switching |
| Grok Build (formerly Cursor) | **advice only** | **advice only** | | `modelmancer route`; its hooks cannot set the model ([PROVIDERS.md](PROVIDERS.md)) |
| Kiro CLI | advice only | advice only | | no custom endpoint, no plugin API |

**Copilot and Cursor stay advice-only.** Both control their own model switching (Copilot has its
own Auto model; Cursor, now Grok Build, has a model picker its hooks cannot change), and their
subscription models do not go through a custom address. ModelMancer does not take that over:
`modelmancer route --tool copilot "…"` says what it would pick, and you choose. Copilot's
bring-your-own-key mode can still go through the proxy (below) if you want it to.

## Team rules from an add-on

The OpenCode plugin, the Gemini CLI extension, the proxy and `modelmancer route` each have one
plug-in point where an add-on (such as a team add-on) can hand over team rules, as ModelMancer Pro does in Claude Code with
`$.mancer.setTeamRules`. It is described in [adapters/addon.ts](../adapters/addon.ts):

- **Shape:** `TeamPolicy` from `core/policy.ts`, checked with `validTeamPolicy`; anything malformed
  is refused whole, `null` clears it.
- **Floors:** path rules raise the model role and effort for the files the task changed
  (to the provider's own model with that role, the strongest it has for `fable`); `effortFloor` raises
  the effort per kind of work. No rule adds text to a prompt. `review` holds a commit for review
  where the tool can hold one (OpenCode, Gemini CLI); `risk` only marks a changed file as risky for
  the team's model (below).
- **The team's model per kind of work (`modelFor`, optional, newer than 0.3.0):** one exact model id
  per model maker and kind of work, present only while a team admin has it turned on. The adapters
  and the proxy apply it with the rules of `core/session.ts` `planTask` (`adapters/engine.ts`
  `teamPick`):
  - It takes the entry of the maker the session's provider belongs to, in place of ModelMancer's own
    pick, at the effort the task needs.
  - Never for security, debugging, architecture, analysis or coordinating agents.
  - Only a model in the provider's table that the tool offers (OpenCode's catalog,
    `MODELMANCER_GEMINI_MODELS`); Fable only where the plan includes it. Otherwise the own pick.
  - Your own choice comes first: `m:opus` and the like replace it, `m:high` sets its effort, a
    floor setting (`MODELMANCER_FLOOR`, `--floor`) above its role keeps the own pick, and your usual
    effort above medium stays a minimum. In OpenCode, a model you choose yourself wins for the task.
  - Path rules and effort floors still raise it. On risky work (its words, or a team rule marking a
    changed file risky) it is never a weaker model than the own pick.
  - A test run that fails twice in a row ends it for the task and steps up to a stronger model (an
    escalation, so the outcome record teaches it).
  - Receipts and outcome records name it while the task ran on it. Helpers keep their own pick.
- **In memory only**, never written to disk.
- **How it arrives:** a module named by `MODELMANCER_ADDON`, whose default export is called with
  `{ setTeamRules, tool }`; in OpenCode another plugin can also call
  `globalThis[Symbol.for('modelmancer.adapter')].setTeamRules(...)`. The proxy reads file paths from
  the tool calls in its requests, so path rules apply there from the next request, as do effort
  floors and the team's model. `modelmancer route` gives
  the rules to the planner as Claude Code gives them, for its one pick when the tool starts (no files
  have changed yet, so path rules do not apply).

**Learning from an add-on.** The same module can also hand over what ModelMancer Pro gives Claude
Code: `setPeers({ learned })` (the person's other machines' learning, at most 10 snapshots),
`setAdvice({ advice })` (a learner's advice; `null` clears it) and `setDefaults({ defaults })`
(fresher community defaults). Each is checked as Claude Code checks it and refused when malformed,
kept in memory only, and applied as there:

- Other machines' learning is merged with this machine's for Claude picks (`mergePeers`), for
  decisions only: it is never stored, and what a finished task teaches is learned on this machine's
  own numbers.
- The advice applies to Claude picks (starts, risk, escalation, helpers, splits, stretch,
  estimates), as the start shifts learned here do; its commit-review entries hold commits in every
  tool that can hold one. Starts below the usual one apply only when the advice says `cheaper: true`:
  they rest on tasks that really ran cheaper.
- Community defaults apply to every provider (start shifts, stretch, pooled outcomes, estimates).

In OpenCode another plugin can call them on `globalThis[Symbol.for('modelmancer.adapter')]` too.

**A team that asks members to share.** `setTeamAsks({ sharing })` says that the person's team asks
its members to share anonymous weekly counts (Claude Code: `$.mancer.setTeamAsks`). It only asks:
the sharing question comes sooner and starts by naming the team's request, and the person still
answers yes or no; it never turns sharing on, and a no stays a no. `{ sharing: false }` or `null`
withdraws the request. Anything but `{ sharing: boolean }` is refused, and it is kept in memory only.
`shareAnswer()` gives the person's own answer, `'yes'`, `'no'` or `'unasked'`, so an add-on can
leave out its own mention of sharing once the person has answered.

A finished Claude task in OpenCode or the proxy leaves a lesson in `lessons.jsonl`, in the plugin's
shape, for a learner such as ModelMancer Pro's to read on this machine.

**A verdict from an add-on.** For `modelmancer verdict`, the add-on can also hand over
`setVerdict({ verdict })`: an async function of `{ model, vs }` that returns text (or null). It is
shown after ModelMancer's own verdict; an answer that is not text, or comes after 8 seconds, is left
out, and the text is cut to 6,000 characters with control characters removed. It never changes a pick.

ModelMancer itself checks no license and ships no add-on; `.modelmancer.json` in the repository
(team rules as in Claude Code) applies in every tool without one.

## The proxy

```bash
node proxy/modelmancer-proxy.mjs                 # watches: reports its picks, changes nothing; http://127.0.0.1:4141, receipts in ~/.modelmancer/
node proxy/modelmancer-proxy.mjs --on            # applies them (modelmancer on does too)
node proxy/modelmancer-proxy.mjs --help
```

It needs Node 22.18 or later and has no dependencies. It runs the same engine as the adapters
(`adapters/engine.ts`, which calls `route` from `cli/route.ts`), loaded the way
`cli/modelmancer.mjs` loads it.

What it does with each request:

- **Finds the person's newest words.** That is the last message when it is a user message with
  text. Tool results and function-call output continue the current turn and keep the current
  pick, so the prompt cache stays warm.
- **Picks once per task.** A new task gets a new pick from the engine. Follow-ups, approvals ("yes,
  go ahead") and tool turns keep the pick, because models change at task boundaries, as in the
  plugin. Inline overrides work too: `m:opus`, `m:high`, `m:auto` and `m:off` at the start of a
  message.
- **Rewrites the model and the effort field the API uses:**

  | API | Paths | Model | Effort field |
  |---|---|---|---|
  | Anthropic Messages | `…/messages` | Claude ids (aliases on a gateway) | `output_config.effort` |
  | OpenAI Chat Completions | `…/chat/completions` | GPT-6 Luna, Sol, Astra | `reasoning_effort` |
  | OpenAI Responses | `…/responses` | GPT-6 Luna, Sol, Astra | `reasoning.effort` |
  | Gemini generateContent | `…/models/{model}:generateContent`, `:streamGenerateContent` | Gemini 3.8 Flash, Gemini 4 Hydrogen, Neon, Carbon (the model is in the path) | `generationConfig.thinkingConfig.thinkingLevel` (`LOW` … `XHIGH`; a `thinkingBudget` the tool sent is removed) |

  It rewrites only requests for a model ModelMancer routes: a Claude model, a GPT-6 model, a Gemini
  model in Google's table, or the name `modelmancer`. Every other model, path (`/v1/models`, `count_tokens`, embeddings) and any
  unreadable body is forwarded untouched.
- **Forwards with your own key.** It passes on the `Authorization`, `x-api-key` or `x-goog-api-key`
  header (or Gemini's `?key=`) the tool sends. It stores no key and never logs a path or header.
- **Streams answers back unchanged**, chunk by chunk. The only addition is an `x-modelmancer` header
  that names the pick.
- **Reports**, as the Claude Code plugin gives them: once a week at start the log says how last week
  went; `modelmancer week` and `modelmancer receipt` read the proxy's receipts. The cost on your own
  setting is the task priced on the model and effort the tool asked for.
- **Notes new models at start**, as the Claude Code plugin does: when ModelMancer's tables gain a
  model, the log says so once; `modelmancer verdict` judges it from your own recorded results.
- **Notices when another model answered**, as the Claude Code plugin does. The response names the
  model that answered. When that is a different model than the pick (an account without it, a
  gateway, a safety fallback), the log says so. That model is not picked again in the conversation:
  the next request goes to the provider's model for the same need among the others. Once two picks
  have been answered by other models, something else is choosing the model, so the proxy only
  observes that conversation (requests go as the tool sent them, and its receipts say `observe`).
  It compares Claude models by role, as the plugin does.
- **Writes receipts.** It appends one JSON line per finished task to
  `~/.modelmancer/proxy-receipts.jsonl`, in the plugin's receipt shape plus `tool: "proxy"`,
  `provider` and `model` (`--receipts <file>` or `--no-receipts` to change that). A receipt holds
  labels and numbers only: category, chosen model and effort, tokens, cost at the provider's list
  prices, the repository name. Outcomes it can judge go to `~/.modelmancer/outcomes.json`, so each
  provider's next pick learns from them (`--no-receipts` turns that off too).
- **Logs one line per request** (API, model asked for, pick, status, time, token counts). Logs never
  include prompt text, keys or headers. At a new task in a long conversation, the log also carries the
  Claude Code plugin's advice: start an unrelated task in a new conversation (from 150k tokens), or
  keep it smaller (from 180k).
- **Checks for a newer version once a day** (at start and every 6 hours): its version number and two yes/no flags only, as
  the Claude Code plugin's check; a newer version is logged once. Off with `MODELMANCER_VERSION_CHECK=off`
  ([PRIVACY.md](PRIVACY.md#the-same-check-from-the-command-line-tools)).
- **Shares only if you turned it on** (`modelmancer share on`): the weekly counts, checked at start
  and every 6 hours, sent at most once a week and never in a week the Claude Code plugin sent
  ([PRIVACY.md](PRIVACY.md#sharing-from-the-command-line)). The default receipts file follows
  `MODELMANCER_HOME`.
- **Binds to loopback only** (127.0.0.1 by default; `::1` and `localhost` are also allowed). Any
  other `--host` is refused. It also refuses requests that come from a browser page (an `Origin`
  header) or that name another host (DNS rebinding).
- **Fails open.** If anything goes wrong while it reads or rewrites a request, it forwards the
  request as it came.

`--floor` sets the lowest model it may pick, and `--effort` your usual effort, as for the command.
`--stretch on` turns on stretch mode, as in Claude Code: routine work starts one step cheaper, where
the provider has a cheaper setting that still fits; never debugging, security, architecture,
reasoning or risky work. Its `auto` acts only near a subscription limit, and API keys have none, so it
is off unless you turn it on.
`--second-opinion` (or `MODELMANCER_SECOND_OPINION=on`) turns on the second opinion, as in Claude
Code: each new task is classified by the provider's small model before the pick.
The proxy sends it where the tool's request goes, with the tool's own headers, and only when the
request is that provider's own shape. What the words found risky stays risky; at most 60 a conversation, 2.5 seconds.
**Helper agents:** a request with the header `x-modelmancer-parent: <parent session id>` gets a
helper's pick from its first message, counted to the parent's task, as Claude Code picks for helper
agents; the header is not passed on. Requests without it are never guessed to be helpers.
`--google-upstream <url>` changes where Gemini requests go (default
`https://generativelanguage.googleapis.com`).
`-C <dir>` reads that repository's name and `.modelmancer.json`. Unlike the command, the proxy does
not count files in the area a task names.

`--trials off` turns off trials of a cheaper start for Claude picks (on by default in on mode, as in
Claude Code): one in five tasks of a kind of work that keeps going well starts one effort step lower,
and that work starts lower only if those went well too.

### Setup per tool

Start the proxy first. Then point the tool at `http://127.0.0.1:4141/v1` and set its model to one
ModelMancer routes.

**OpenAI Codex CLI.** Codex sends the Responses API only (`wire_api = "chat"` is rejected). Put
this in `~/.codex/config.toml`; a project's `.codex/config.toml` cannot set providers:

```toml
model = "gpt-6.2-sol"
model_provider = "modelmancer"

[model_providers.modelmancer]
name = "ModelMancer proxy"
base_url = "http://127.0.0.1:4141/v1"
env_key = "OPENAI_API_KEY"
wire_api = "responses"
```

Codex sends `session_id` / `conversation_id` headers. The proxy uses them, hashed in memory, to tell
conversations apart.

**Aider.** It sends Chat Completions through litellm:

```bash
aider --openai-api-base http://127.0.0.1:4141/v1 --model openai/gpt-6.2-sol
```

The proxy sets `reasoning_effort` itself, so Aider does not need to send it. An Anthropic base URL
for Aider (through litellm) is *not verified*; use the OpenAI route.

**GitHub Copilot CLI (bring your own key).** Add a provider to `providers.json` in `~/.copilot`
(or the file named by `COPILOT_PROVIDERS_CONFIG`): `type` `openai` (or `anthropic`),
`baseUrl` `http://127.0.0.1:4141/v1`, your key in `apiKey`, `wireApi` `completions` or `responses`,
and a model entry with `id` (for example `gpt-6.2-sol`) and `provider`. The exact file layout is in
GitHub's [BYOK guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-byok-models).
Copilot's own models (sold with the subscription) cannot be sent through the proxy.

**Cline CLI.** Run `cline auth -p <provider> -k <key> -m gpt-6.2-sol -b http://127.0.0.1:4141/v1`
with the OpenAI-compatible provider. Its provider name and wire format are *not verified*: check
`cline auth --help`.

**OpenCode.** Either point an OpenAI-compatible provider's base URL at the proxy, or, better, use
OpenCode's own plugin hooks (below), which need no proxy. The config key for the base URL has
changed between versions (`options.baseURL`, now `settings.baseURL`): check the
[providers docs](https://opencode.ai/docs/providers/).

**Gemini CLI and Antigravity CLI (`agy`), API-key mode.** Both read `GOOGLE_GEMINI_BASE_URL` (in
Gemini CLI's source it selects the `GATEWAY` auth type and is used as the base URL in API-key mode):

```bash
GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:4141 gemini      # or agy
```

The proxy then sets the model and the thinking level per task. A Google sign-in does not use this
variable, so it cannot go through the proxy; for Gemini CLI use the extension (model only).

**Kiro CLI.** The proxy cannot serve it (see the table).

## Tool by tool

| Tool | Base URL → proxy | API it sends | Subscription sign-in through the proxy | Native mid-session switch | Best way |
|---|---|---|---|---|---|
| OpenAI Codex CLI | yes: `[model_providers.<id>] base_url` | Responses only | technically yes, see note 1; **not supported** | `/model <id> --reasoning=<level>`, applied after the current turn | proxy with an API key |
| Antigravity CLI (`agy`) | `GOOGLE_GEMINI_BASE_URL`, Gemini API-key mode only | Gemini `generateContent` | not documented | `/model`, `/effort <level>` (this session) | proxy with an API key; slash commands otherwise |
| Gemini CLI | `GOOGLE_GEMINI_BASE_URL`, API-key mode only | Gemini `generateContent` | no: a Google sign-in goes to `cloudcode-pa.googleapis.com` | `BeforeModel` hook: model yes, thinking no (note 4) | the extension (model, any sign-in); the proxy (model and level, API key) |
| GitHub Copilot CLI | BYOK `providers.json` (`baseUrl`, `wireApi`) | Chat Completions, Responses or Anthropic Messages | no: BYOK needs your own key | `/model … `; extensions: `session.setModel(model, { reasoningEffort })` (experimental) | proxy with BYOK, or an extension (note 2) |
| Aider | `--openai-api-base` | Chat Completions (litellm) | no: API keys only | `/model`, `/reasoning-effort` | proxy |
| Cline CLI | `cline auth … -b <url>` | Chat Completions (*not verified*) | no (custom endpoints need a key) | `/model`; plugin `beforeModel` cannot change the model | proxy |
| Kiro CLI | **none** | Kiro's own service | no | `/model`, `/effort <level>` (this session) | slash commands only |
| OpenCode | provider base URL | configurable | ChatGPT, Copilot and Claude sign-ins exist; through a base URL *not verified* | plugin hook `experimental.model.resolve`: model and variant (effort), same provider | **the OpenCode plugin** (note 3) |

**Note 1: Codex with a ChatGPT sign-in.** Codex's source sends the ChatGPT token to a configured
`base_url` (`requires_openai_auth`). The subscription backend lives at
`chatgpt.com/backend-api/codex`. A proxy could therefore rewrite subscription traffic. We do not
support this: it would hand your ChatGPT session token to a local program and change requests to a
service that is not a public API. OpenAI's terms on this were not checked. Use an API key.

**Note 2: Copilot extensions.** `joinSession()` from `@github/copilot-sdk/extension` returns a
session with `setModel(model, { reasoningEffort })`, and the SDK has an `onUserPromptSubmitted`
hook. That could make a native ModelMancer extension. It works with the Copilot subscription,
because it uses the tool's own switch instead of a proxy. Two things are *not verified*: whether a
switch made inside the prompt hook applies to that same turn (the SDK says a switch during an
active turn is deferred), and how the experimental extension API will settle.

**Note 3: OpenCode plugins (checked in the v2.5.1 source, 2026-12-13).** V2 plugins export
`{ id, setup(ctx) }` (`Plugin.define`, `packages/plugin/src/promise/plugin.ts`) and load from
`~/.config/opencode/plugins/` or a project's `.opencode/plugins/` (`plugin` and `plugins` both work,
`packages/core/src/plugin/source-directory.ts`). `ctx.session.hook("experimental.model.resolve", e
=> { e.model = { providerID, id, variant } })` runs before every model request (`kind` `primary`,
`title`, `compaction`, `generate`) and may choose another model *of the same provider*; a model or
variant that is not in the catalog fails the request (`model-resolver.ts`). The effort is the
model's **variant** (`packages/core/src/variant.ts`): OpenAI Responses `none` … `xhigh`, Anthropic
`low` … `max`, Gemini `low`, `medium`, `high`. The `prompt` hook gives the user's words
(`prompt.text`); `ctx.model.list()` the catalog with each model's variants; `ctx.session.get()`
a session's `parentID` (a subagent's session); `ctx.tool.hook("execute.after")` shell commands
(tool `shell`); `ctx.event.subscribe()` token usage (`session.step.ended`) and the person's own
model choice (`session.model.selected`). The V1 hooks `chat.message` and `chat.params` do not run in
V2; PR #22044 (model switching via `chat.message`) was closed unmerged on 2026-05-15, and issue
#18793 (`chat.model`) was closed as not planned on 2026-08-03. ModelMancer's plugin is in
[adapters/opencode](../adapters/opencode/README.md).

**Note 4: Gemini CLI hooks (checked in the source at `1ae374fd57f7`, v0.73.0, 2026-12-13).** The
`BeforeModel` hook gets `llm_request` `{ model, messages, config: { temperature, maxOutputTokens,
topP, topK } }` and may return `hookSpecificOutput.llm_request`; Gemini CLI copies back only the
model, the messages and those four settings (`packages/core/src/hooks/hookTranslator.ts`,
`fromHookLLMRequest`). `thinkingConfig` is neither passed nor copied back, so **a hook cannot change
the thinking level**; Gemini CLI sends `thinkingLevel: HIGH` for Gemini 3 and later
(`defaultModelConfigs.ts`). Hooks run for every sign-in, before the content generator is chosen,
and for subagents too, without any field that tells them apart. Extensions carry hooks in
`hooks/hooks.json` (`docs/extensions/reference.md`); `gemini extensions link <path>` uses the
folder in place. `AfterModel` (the only event with token counts) runs once per streamed chunk.

### Slash commands, hooks, config reloads and MCP

- **Slash commands.** Codex, agy, Copilot, Aider and Kiro accept `/model` (and agy and Kiro
  `/effort`) in the session. No tool lets a hook's output become a command. A wrapper can type a
  command into the terminal (for example `tmux send-keys`), but every tool applies a model change
  only after the current turn ends, and typing into a running session is racy. We do not ship this.
- **Config reloads.** OpenCode reloads its config automatically ("a model request already in
  progress keeps the settings it started with"). For the other tools, reloading on each turn is not
  documented, so assume a restart is needed.
- **MCP.** No MCP method sets the host's model or effort. Sampling (`sampling/createMessage`) asks
  the client for one completion, and its `modelPreferences` are hints for that one call. MCP cannot
  do this.

## Limits

- **Sign-in-only tools cannot be proxied.** Kiro has no custom endpoint. Copilot's subscription
  models and agy's Google sign-in go to their vendors' own services. Codex's ChatGPT sign-in is
  possible but not supported (note 1). For these tools, use slash commands or a native plugin.
- **API keys are billed per token.** Running a tool through the proxy means paying API prices
  instead of the subscription.
- **Gemini CLI's thinking level** can be set per task only through the proxy, with an API key.
- **Side requests count too.** A tool's own small requests, such as titles or summaries, are
  rewritten when they name a routed model. Set the tool's helper model to one the proxy does not
  route if you want those left alone.
- **Switching models has costs.** It ends the prompt cache for the conversation, so the proxy
  switches only at task boundaries. For Claude it counts that cost while the cache lives (an hour or
  five minutes, as the responses say); other providers' picks do not weigh it. A conversation kept on the server (`previous_response_id`) or
  reasoning carried over from another model may be refused by some APIs after a switch. This is
  *not verified* for GPT-6. If you see that, use `--observe` or pin a model with `m:<model>`.
- **Learning needs words and tool calls.** The proxy sees only requests: it learns from `m:good` /
  `m:bad`, from objections and praise in your next message, and from overrides (`m:opus` mid-task is
  an escalation). It also reads the tool calls each request carries since your last message: a
  failing check or a risky file raises the next requests' pick, and a fix to a file an earlier task
  changed counts as that task's rework. It reads a commit only after it ran, so it cannot hold one
  for review; the OpenCode plugin can. A task with none of these has an unknown outcome and teaches
  nothing.
- **The OpenAI mapping is not calibrated.** It is the same as the command's ([PROVIDERS.md](PROVIDERS.md)).

## Sources (checked 2026-12-12)

- Codex: [config reference](https://learn.chatgpt.com/docs/config-file/config-reference), [advanced config](https://learn.chatgpt.com/docs/config-file/config-advanced), [slash commands](https://learn.chatgpt.com/docs/cli/slash-commands), [hooks](https://learn.chatgpt.com/docs/hooks); source [openai/codex](https://github.com/openai/codex) (`codex-rs/model-provider-info/src/lib.rs`, `codex-rs/app-server-protocol/src/protocol/v2/turn.rs`)
- Antigravity CLI: [install](https://antigravity.google/docs/cli/install), [settings](https://antigravity.google/docs/settings), [`/effort`](https://antigravity.google/docs/cli/commands/effort), [hooks](https://antigravity.google/docs/hooks)
- Copilot CLI: [command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference), [BYOK models](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-byok-models), [create an extension](https://docs.github.com/en/copilot/tutorials/copilot-cli/create-an-extension), [hooks](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-hooks-reference); source [microsoft/copilot-sdk](https://github.com/microsoft/copilot-sdk) (`nodejs/src/session.ts`, `extension.ts`)
- Aider: [options](https://aider.chat/docs/config/options.html), [reasoning](https://aider.chat/docs/config/reasoning.html), [OpenAI-compatible APIs](https://aider.chat/docs/llms/openai-compat.html)
- Cline: [CLI reference](https://docs.cline.bot/cline-cli/cli-reference), [plugins](https://docs.cline.bot/sdk/plugins); source [cline/cline](https://github.com/cline/cline) (`sdk/packages/agents/src/agent-runtime.ts`)
- Kiro: [model selection](https://kiro.dev/docs/cli/chat/model-selection/); [kirodotdev/Kiro#9367](https://github.com/kirodotdev/Kiro/issues/9367)
- OpenCode: [server plugins](https://opencode.ai/docs/build/plugins/server), [providers](https://opencode.ai/docs/providers/), [models](https://opencode.ai/docs/models/); source [anomalyco/opencode v2.5.1](https://github.com/anomalyco/opencode/tree/v2.5.1) (`packages/plugin/src/promise/{plugin,session,model,tool,event,registration}.ts`, `packages/core/src/session/runner/model.ts`, `packages/core/src/model-resolver.ts`, `packages/core/src/variant.ts`, `packages/core/src/tool/plugin/{shell,subagent}.ts`, `packages/schema/src/{model,prompt-input,session-event,token-usage}.ts`); [PR #22044](https://github.com/anomalyco/opencode/pull/22044), [issue #18793](https://github.com/anomalyco/opencode/issues/18793) (checked 2026-12-13)
- Gemini CLI: [hooks reference](https://geminicli.com/docs/hooks/reference), [extensions reference](https://github.com/google-gemini/gemini-cli/blob/main/docs/extensions/reference.md); source [google-gemini/gemini-cli @1ae374fd57f7](https://github.com/google-gemini/gemini-cli/tree/1ae374fd57f7) (`packages/core/src/hooks/{types,hookTranslator,hookRunner,hookEventHandler}.ts`, `packages/core/src/core/geminiChat.ts`, `packages/core/src/config/{models,defaultModelConfigs}.ts`, `packages/core/src/core/contentGenerator.ts`, `packages/cli/src/config/extension-manager.ts`, `packages/core/src/services/environmentSanitization.ts`); v0.73.0 released 2026-12-08 (checked 2026-12-13)
- Gemini API: [thinking](https://aistudio.google.com/docs/thinking) (levels per model), [generateContent](https://aistudio.google.com/docs/api-reference/generate-content) (`usageMetadata`), [streamGenerateContent](https://aistudio.google.com/api-reference/generate-content/stream-generate-content) (`thinkingConfig.thinkingLevel` enum `MINIMAL`, `LOW`, `MEDIUM`, `HIGH`, `XHIGH`; `?alt=sse`) (checked 2026-12-13)
- MCP: [sampling](https://modelcontextprotocol.io/specification/2025-11-25/client/sampling)
- Anthropic effort: [effort](https://platform.claude.com/docs/en/build-with-claude/effort); OpenAI reasoning: [reasoning guide](https://developers.openai.com/api/docs/guides/reasoning)
