# Other providers and coding tools

ModelMancer's engine works out what a task needs in Claude terms, because its quality tables are
measured for Claude. For every other provider, the command then picks from that provider's own
table: the cheapest model and effort expected to reach the same quality, corrected by that
provider's own outcomes as they are recorded. Every provider has its own picking logic (its models,
effort scale, prices, token use and strengths per kind of work) and its own learning (only its own
results count). This page has the tables, how the pick is computed, how it learns, the model
verdicts, and how to start each coding tool with it.

All facts were checked on **2026-12-13** against the pages linked below. Vendors change lineups
and prices often: check the source before relying on a number. Where a page did not say something,
this page says "not found", and the code has `null` for it, never a guess.

## Supported

| Tool | Providers it runs (as the command picks them) | Output | Status |
|---|---|---|---|
| Claude Code (plugin) | Anthropic, Bedrock, Vertex, Foundry, gateways | switches model and effort per task and helper agent | supported |
| Claude Code (command) | as above | `--model … --effort …`, `ANTHROPIC_MODEL`… | supported |
| Codex CLI | OpenAI | `-m <id> -c model_reasoning_effort=<level>`, config.toml | supported; output tested, not run against `codex` here |
| Antigravity CLI (`agy`) | Google Gemini | `--model <id> --effort <level>`, settings.json (model by its label; Neon's label carries the level) | flags from the docs; output tested, not run against `agy` |
| GitHub Copilot CLI | Anthropic, OpenAI, Google | `--model=<id> --effort=<level>`, `COPILOT_MODEL`, settings.json | flags from the docs; output tested, not run against `copilot` |
| Aider | Anthropic, OpenAI, Google, xAI, DeepSeek, Mistral (prefix unconfirmed) | `--model <provider>/<id> --reasoning-effort <level>`, `AIDER_*`, `.aider.conf.yml` | flags from the docs; output tested, not run against `aider` |
| Cline CLI | Anthropic, OpenAI, Google | `-P <provider> -m <id> --thinking <level>` | flags from the docs; output tested, not run against `cline` |
| Kiro CLI | Anthropic, OpenAI (Luna), xAI | `chat --model <id> --effort <level>` | flags from the docs; **model ids unconfirmed** (Kiro documents display names) |
| OpenCode | Anthropic, OpenAI; Google, xAI, Mistral, DeepSeek with unconfirmed provider ids | `--model <provider>/<id>#<effort>` for `opencode run` | flags from the docs; output tested, not run against `opencode` |

"Output tested" means the test suite checks every flag string against the documented syntax.
None of these six tools was installed on the machine that built this, so none has been run end to
end yet. Please report the first run of each (an issue with the command line and what the tool
said is enough).

## Not supported

| Tool | Why |
|---|---|
| Grok Build (formerly Cursor), Devin Desktop (formerly Windsurf) | model picker only; hooks cannot set the model ([Grok Build hooks](https://docs.grok.com/build/agents-window/hooks)). Advice only. |
| OpenRouter, LiteLLM | they route per request themselves (`openrouter/auto`, LiteLLM's complexity router); ModelMancer could be the classifier behind a gateway |
| Qwen in any tool above | no tool's documentation shows a provider id for Alibaba Model Studio; `--provider qwen` works for the pick and `--format json` |

For switching automatically, per task: the OpenCode plugin and the Gemini CLI extension
(`adapters/`), and the local proxy for tools that take an API base URL. See
[MIDSESSION.md](MIDSESSION.md), with sources checked 2026-12-13. They pick from the tables below,
per provider, and record outcomes per provider, model, effort, kind of work and tool.

## How the pick is computed

1. **What the task needs.** The engine reads the task as it does in the plugin (kind of work,
   size, risky files, team rules) and picks a Claude model and effort. The quality that pick
   reaches for the task's kind of work, on that kind's own scale (`core/models.ts`), is the need.
   For other providers Fable is left out: no other vendor has a model in that role.
2. **What each model and effort is expected to reach (the prior).** Two kinds of score, both
   measured the same way for every vendor by [Artificial Analysis](https://artificialanalysis.ai/models)
   (independent):
   - **General.** The Intelligence Index v5.0.2, per effort. A model's index is carried to the
     task's scale through Claude's own measured points at the same effort: it is credited with the
     quality of the strongest Claude model whose index it matches or exceeds at that effort, and
     with nothing when it is below all of them.
   - **Per kind of work.** Where one benchmark stands for a kind of work (table below), the credit
     is capped at what the strongest Claude model it matches *on that benchmark* reaches. A model
     strong in general but weak at, say, writing gets no writing credit. The cap only ever lowers
     the credit. Read, research and architecture have no such benchmark: their strength is
     "unknown" and only the general index applies.
   - Efforts without a published score are derived from the same model's measured ones, using the
     steepest drop between those two efforts in any published curve (conservative); efforts above
     the highest measured one get no extra credit, and a lower effort is never credited above a
     higher one.
   - A model with no published score has no prior: it is picked only once outcomes show it does
     the work.
3. **What outcomes say (learning).** Each finished task counts as a success, an escalation or a
   failure for its provider, model, effort and kind of work, and also for the coding tool it ran in
   and the coarse type of codebase (main language, size bucket, tests or not). Only that provider's
   own results count: a Claude result never moves a GPT or Gemini model, and the other way round.
   The share that went badly (escalated or failed) gets a Beta-binomial posterior with a uniform
   Beta(1, 1) prior. It overrides the table only with enough evidence, using the same thresholds as
   the plugin's own start learning (`core/learn.ts`): **demoted** at 8 or more tasks with a bad
   share of 35% or more; **promoted** at 15 or more tasks with 5% or less (in practice 20 to 25 good
   tasks in a row, because of the uniform prior and the fading), and never promoted for security,
   debugging, architecture, reasoning or orchestration work. Old counts fade like the plugin's
   (×0.97 per new task in the same cell). Local counts win once they reach the minimum; before
   that, local and pooled community counts add up.
   - **Thin cells fall back** step by step: this tool in this kind of codebase → this tool → this
     provider across all tools → the published prior → not picked until it proves itself. The first
     step with at least 8 tasks decides (`evidenceFor`).
   - **How sure.** Every pick says so: *high* (15 or more results), *medium* (8 or more), *low*
     (published scores only), *none* (no score and no results), with the 90% range of the bad share
     and which step decided (`confidenceOf`).
4. **The choice.** Among the models the tool offers (and at or above `--floor` by role), the
   cheapest model and effort expected to reach the need. If none is, the strongest one, with a
   note saying so. `max` only when the task asks for it, as for Claude. Cost compares one
   reference request: 50,000 tokens read from cache plus the expected answer, at the price that
   applies on the day (Gemini 3.8 Flash's promotion ends 31 Dec 2026; Grok and Haiku cost more past
   long prompts). Answer lengths are Claude's measured ones; for other vendors, the model's own
   measured token use at that effort (Artificial Analysis), on Claude's scale, so a model that
   writes three times as much costs three times as much per answer. Claude's average where a vendor
   has nothing published. The cost estimate is the engine's Claude estimate scaled by that ratio.

The output says which: `needs what Claude opus high reaches (95.3 on the debugging scale):
expected to reach it; prior only` or `…; 20 recorded tasks (local), 5% expected to go badly`.

### Each provider's own rule

| Provider | Rule (`rule` in `core/providers.ts`) | Effort scale | Can reasoning be off? |
|---|---|---|---|
| Anthropic | Quality measured per kind of work and effort for every Claude model; the cheapest Claude model and effort that reaches it | `effort`: low, medium, high, xhigh, max | not applicable |
| OpenAI | GPT-6.2 Sol runs most work at the effort the task needs; GPT-6.3 Astra for security work and the hardest tasks; Luna or Terra where they reach the quality for less | `reasoning.effort`: low–max (also none, never used) | yes (none), never switched off |
| Google | The cheapest Gemini model and thinking level expected to reach the quality, at the price on the day; Neon and Hydrogen take one level more (xhigh) than Carbon and Flash | `thinking_level`: low–high, Neon and Hydrogen to xhigh | not found |
| xAI | One model: the lowest effort expected to reach the quality (no score published for medium); long prompts cost twice | `reasoning_effort`: low–xhigh | no |
| Mistral | One model, below every Claude model on every score: used as Mistral's strongest, with a note, until your results show what it does well | `reasoning_effort`: low, medium, high | no |
| DeepSeek | V4.1 Flash first, V4 Pro only where Flash is not expected to do; peak-hour prices | `reasoning_effort`: low, high, max | yes, never switched off |
| Qwen | One model, measured only at xhigh: lower efforts derived conservatively; full input price where the cached price is not published | `reasoning_effort`: low, high, xhigh | yes, never switched off |

### Recording outcomes

The command does not see how a task ended, so it is told:

```bash
node cli/modelmancer.mjs record --provider openai --model gpt-6.2-sol --effort xhigh --category coding success
# success | escalation (you had to step up the model or effort) | failure
```

Counts are kept in `~/.modelmancer/outcomes.json` (or `$MODELMANCER_HOME`), on this machine only.
Only model ids from the tables and the 17 kinds of work are accepted, so nothing else can be
written. The plugin's receipts map to the same counts for Anthropic (`outcomesFromReceipts`), under
the tool `claude-code` and the repository's codebase type.

Each count can also be kept per **coding tool** (`claude-code`, `opencode`, `gemini-cli`, `codex`,
`copilot`, `aider`, `cline`, `kiro`, `antigravity`, `proxy`, or `other`) and **codebase type**
(one of 18 main languages or `other`, `small` under 200 tracked files, `medium` under 2,000,
`large`, and `tests` or `no-tests`; `core/codebase.ts`). The engine takes them as the context of
`recordProviderOutcome` and keeps at most 64 such slices; the `--tool` flag of `record` comes with
the OpenCode and Gemini adapters. Names, paths and code never go into these labels: the codebase
type is worked out on this machine from the list of tracked file names, and only the label is kept.

### Community data

Community contributions (opt-in, see [PRIVACY.md](PRIVACY.md#community-learning)) carry the
same counts per provider, model and effort, noised and capped like the rest, at most 150 cells:
the plugin's receipts with a known outcome plus `outcomes.json` from `record`, read by the plugin
when it builds a contribution (`sharedOutcomes`). Proxy receipts have no outcome and add nothing.
Without the plugin, recorded counts stay local unless you turn on sharing from the command line
(`modelmancer share on`, [PRIVACY.md](PRIVACY.md#sharing-from-the-command-line)): the same format,
sent by the OpenCode plugin, the Gemini CLI hook or the proxy, at most once a week, never in a week
the plugin sent.
Keys must name a model in the tables. The service pools them with the same trimming, only for cells
at least 30 installs sent, and publishes them as evidence counts in the reviewed defaults
(`providers` in `core/community-defaults.ts`). The schema stays 1: older installs send without them.

Since contribution format 2 the same counts also go split by tool, and by tool and codebase type
(`slices`, at most 100 cells). The free plugin ships the per-tool cells; the cells cut by codebase
type go only to ModelMancer Pro. A finer cell is published only when 30 installs sent it **and** its
parent cell is published, and only while the installs left out of the published finer cells number
none or at least 30, so no one install can be worked out by subtracting one published number from
another. A service from before format 2 ignores the slices. Format 3 adds, per cell, task counts by
size band (tokens, minutes), checks passed or failed, commits and undone commits; pooled cells then
show the typical size where 30 installs sent bands (see [PRIVACY.md](PRIVACY.md#community-learning)).

## The tables

Prices are USD per million tokens, standard tier, short prompts (OpenAI up to 272K tokens,
Google and xAI up to 200K). "Index" is the Artificial Analysis Intelligence Index v5.0.2 at
low / medium / high / xhigh / max ("–" where not published); "Tokens" is the output Artificial
Analysis measured to run that index, in millions, at the same efforts: each model's own cost of
thinking harder. Everything else in the prior is derived as described above.

### Anthropic

| Model | In | Cache read | Out | Efforts (default) | Quality |
|---|---|---|---|---|---|
| `claude-haiku-5-5` | 0.10 | 0.01 | 0.50 | low–max (medium) | measured per kind of work, `core/models.ts` |
| `claude-sonnet-5-5` | 2 | 0.10 | 10 | low–max (high) | same |
| `claude-opus-5-5` | 4 | 0.20 | 20 | low–max (medium) | same |
| `claude-fable-5-2` | 8 | 0.20 | 40 | low–max (high) | same |

Sources: [pricing](https://platform.claude.com/docs/en/about-claude/pricing),
[effort](https://platform.claude.com/docs/en/build-with-claude/effort),
[models](https://platform.claude.com/docs/en/models/overview). Haiku costs 5× past 100K-token prompts.

### OpenAI (`reasoning.effort`)

| Model | In | Cached | Out | Efforts (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `gpt-6-luna` | 0.10 | 0.01 | 0.50 | none, low–max (medium) | 10 / 18 / 21 / 23 / 28 | 3.3 / 19.8 / 32.8 / 43.9 / 75.3 |
| `gpt-6.1-terra` | 1 | 0.05 | 5 | none, low–max (medium) | 29 / 38 / 43 / 45 / 51 | 4.42 / 10.9 / 16.7 / 26.2 / 59.9 |
| `gpt-6.2-sol` | 2 | 0.10 | 10 | rejects none; low–max (default not found) | 41 / 52 / 55 / 56 / 57 | 5.98 / 13.7 / 20.2 / 24.3 / 40.4 |
| `gpt-6.3-astra` | 8 | 0.40 | 40 | low–max (default not found) | 43 / 57 / 61 / 62 / 64 | 3.13 / 7.94 / 14 / 20.2 / 44.6 |

Sources: [models](https://developers.openai.com/api/docs/models),
[pricing](https://developers.openai.com/api/docs/pricing),
[gpt-6.2-sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol),
[gpt-6.3-astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra),
[gpt-6.1-terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra),
[gpt-6-luna](https://developers.openai.com/api/docs/models/gpt-6-luna),
[reasoning](https://developers.openai.com/api/docs/guides/reasoning),
AA pages for [Luna](https://artificialanalysis.ai/models/gpt-6-luna),
[Terra](https://artificialanalysis.ai/models/gpt-6-1-terra),
[Sol](https://artificialanalysis.ai/models/gpt-6-2-sol) and
[Astra](https://artificialanalysis.ai/models/gpt-6-3-astra) (index and tokens per effort). Astra also
has a "persistent" setting above max (63, not used). Not in the table: `gpt-6-cyber` (security
research, $20 / $2 / $100) and `gpt-6.2-astra` (still offered by Copilot; no index found).

What the priors give: Luna is below every Claude model in general and on FrontierCode, so it gets
no prior (it can be picked only on evidence). Terra is credited like Haiku for coding work; Sol like
Sonnet for coding work, but with nothing for writing (its GDPval score is below Haiku's); Astra at
high like Opus for coding work.

**Default: Sol.** OpenAI's balanced coding model runs most work, at the effort the engine picks for
the task. This is a product decision, not a score: OpenAI says 6.2 Sol is within half a point
of 6.2 Astra on FrontierCode 2.0, without absolute scores
([OpenAI](https://openai.com/index/introducing-gpt-6-2-astra-sol/)), and Astra costs four times as
much. Astra is kept for security work and for tasks the engine puts at xhigh or above (or when you
pass `--effort xhigh`). A cheaper model still wins where it reaches the need (Luna or Terra for
small reads), and if recorded outcomes show Sol failing at a kind of work, that work moves up on its
own. The output says when Sol was picked as the default and whether the published scores expect it
to reach the quality of the Claude pick.

### Google Gemini (`thinking_level`)

| Model | In | Cached | Out | Levels (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `gemini-3.8-flash` | 0.75 (1.50 from 1 Jan 2027) | 0.075 (0.15) | 3.75 (7.50) | low, medium, high (medium) | 22 / 30 / 31 / – / – | – / 82.1 / 98.9 / – / – |
| `gemini-4-hydrogen` | 1.50 | 0.075 | 7.50 | low–xhigh (high) | 27 / 41 / 51 / 54 / – | 14.1 / 39.4 / 85 / 154 / – |
| `gemini-4-neon` | 3 | 0.15 | 15 | low–xhigh (high) | 44 / 55 / 60 / 62 / – | 21.7 / 50 / 90.2 / 142 / – |
| `gemini-4-carbon` | 4 | 0.20 | 20 | low, medium, high (medium) | 54 / 58 / 60 / – / – | 86.2 / 103 / 123 / – / – |

Sources: [pricing](https://aistudio.google.com/docs/pricing), [thinking](https://aistudio.google.com/docs/thinking),
AA pages for [Flash](https://artificialanalysis.ai/models/gemini-3-8-flash),
[Hydrogen](https://artificialanalysis.ai/models/gemini-4-hydrogen),
[Neon](https://artificialanalysis.ai/models/gemini-4-neon) and
[Carbon](https://artificialanalysis.ai/models/gemini-4-carbon). `gemini-4-argon` is deprecated
(routed to Carbon from 15 Dec 2026). From 12 Jan 2027 cache writes cost 1.25× input. Context
windows: not found. The pick uses Flash's price on the day of the task, so its cost doubles on
1 Jan 2027 without a code change.

What the priors give: Flash gets no coding credit (FrontierCode below Haiku's) but is credited for
reading and research. Carbon, Google's most capable model in general, is credited only like Haiku
for coding work (FrontierCode 40.6, below Sonnet's 41.9) and uses many tokens, so Neon is usually
the Gemini pick for coding.

### xAI (`reasoning_effort`)

| Model | In | Cached | Out | Efforts (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `grok-4.7` | 2 | 0.50 | 6 | low, medium, high, xhigh (high); cannot be off | 31 / – / 35 / 35 / – | 42.7 / – / 89.1 / 105 / – |

Sources: [grok-4.7](https://docs.grok.com/developers/models/grok-4.7.md), [models](https://docs.grok.com/docs/models),
[reasoning](https://docs.grok.com/developers/model-capabilities/text/reasoning), [AA](https://artificialanalysis.ai/models/grok-4-7).
Prompts over 200K tokens: $4 / $1 / $12 (used when the prompt is that long). Left out: `grok-4.3`
(Artificial Analysis lists it as deprecated; no index).

### Mistral (`reasoning_effort`)

| Model | In | Cached | Out | Efforts (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `mistral-large-4` | 0.70 | 0.07 | 2.10 | low, medium, high (high); none rejected | – / 23 / 26 / – / – | – / 56.3 / 82 / – / – |

Sources: [pricing](https://docs.mistral.ai/inference/pricing),
[release note](https://docs.mistral.ai/resources/release-notes/2026-10-29-mistral-large-4-reasoning-effort-update),
[models](https://docs.mistral.ai/models), [AA](https://artificialanalysis.ai/models/mistral-large-4).
Its scores are below every Claude model, so it has no prior: it is picked as Mistral's strongest,
with a note, until outcomes say more. Codestral retires 31 Dec 2026 and Devstral 2 is retired;
Mistral Small 4's API id and effort parameter were not found.

### DeepSeek (`reasoning_effort`, thinking on by default)

| Model | In (peak) | Cached (peak) | Out (peak) | Efforts (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `deepseek-flash` (V4.1 Flash) | 0.30 | 0.006 | 1.20 | low, high, max (high) | – / – / 29 / – / 32 | – / – / 110 / – / 139 |
| `deepseek-v4-pro` | 1.32 | 0.044 | 3.96 | low, high, max (high) | – / – / 21 / – / 23 | – / – / 70.3 / – / 98.7 |

Sources: [pricing](https://api-docs.deepseek.com/quick_start/pricing),
[thinking mode](https://api-docs.deepseek.com/guides/thinking_mode),
[AA Flash](https://artificialanalysis.ai/models/deepseek-v4-1-flash-1017),
[AA V4 Pro](https://artificialanalysis.ai/models/deepseek-v4-pro). Peak prices are used
(conservative); off-peak is half. DeepSeek's own pages disagree on whether `deepseek-v4-pro` is still
served after 14 Sep 2026 ([news](https://api-docs.deepseek.com/news/news260910) vs
[updates](https://api-docs.deepseek.com/updates)). Neither has a prior (below every Claude model).

### Alibaba Qwen (`reasoning_effort`, `enable_thinking` on by default)

| Model | In | Cached | Out | Efforts (default) | Index | Tokens |
|---|---|---|---|---|---|---|
| `qwen4-max` | 1.50 | **not found** (input price used) | 4.50 | low, high, xhigh (high) | – / – / – / 43 / – | – / – / – / 105 / – |

Sources: [qwen4-max](https://www.alibabacloud.com/help/en/model-studio/qwen4-max),
[context cache](https://www.alibabacloud.com/help/en/model-studio/context-cache),
[AA](https://artificialanalysis.ai/models/qwen4-max). International prices. Left out:
`qwen3.7-plus` and `qwen3.8-flash` (effort parameter not found).

### Strengths per kind of work

One benchmark per kind of work, each measured by Artificial Analysis the same way for every vendor
and read from each model's AA page on 2026-12-13, at the one setting AA shows it for ("Setting").
A vendor model is never credited above the strongest Claude model it matches on that kind of work's
benchmark; Claude was measured at max, so the cap leans conservative. "–" means not published: that
strength is unknown and only the general index applies.

| Benchmark | Kinds of work |
|---|---|
| FrontierCode-AA 2.0 (%) | coding, small edits, debugging, review, security |
| Terminal-Bench 4.1 (%) | terminal |
| AA-LCR v1.1 (%) | long context |
| GDPval-AA v2.1 (Elo) | writing |
| HLE-Diamond (%) | reasoning |
| AutomationBench-AA (%) | orchestration |
| none | read, research, architecture: unknown for every vendor |

| Model | Setting | FrontierCode | Terminal | LCR | GDPval | HLE-D | Automation |
|---|---|---|---|---|---|---|---|
| Claude Fable 5.2 | max | 48.8 | 61.6 | 83.3 | 1833 | 80.2 | 76.4 |
| Claude Opus 5.5 | max | 46.9 | 59.1 | 84.7 | 1866 | 67.9 | 69.5 |
| Claude Sonnet 5.5 | max | 41.9 | 65.2 | 82.7 | 1838 | 53.3 | 71.8 |
| Claude Haiku 5.5 | max | 34.9 | 33.3 | 82.7 | 1629 | 29.6 | 35.4 |
| GPT-6 Luna | max | 25.2 | 12.6 | 83.3 | 1446 | 22.2 | 53.2 |
| GPT-6.1 Terra | max | 42.1 | 56.6 | 82.7 | 1476 | 47.3 | 60.2 |
| GPT-6.2 Sol | max | 44.4 | 60.1 | – | 1549 | 64.0 | 71.3 |
| GPT-6.3 Astra | persistent | 48.1 | 63.6 | – | – | 74.6 | 74.8 |
| Gemini 3.8 Flash | high | 18.7 | 18.2 | 81.3 | 1447 | 33.1 | 59.9 |
| Gemini 4 Hydrogen | xhigh | 39.0 | 55.1 | – | – | 58.8 | 76.1 |
| Gemini 4 Neon | xhigh | 44.4 | 65.2 | – | – | 71.3 | 79.3 |
| Gemini 4 Carbon | high | 40.6 | 66.2 | – | 1733 | 69.1 | 77.8 |
| Grok 4.7 | xhigh | 28.9 | 24.2 | 76.7 | 1719 | 23.2 | 65.6 |
| Mistral Large 4 | high | 15.0 | 24.7 | – | – | 17.3 | 57.8 |
| DeepSeek V4.1 Flash | max | 28.2 | 32.3 | 82.7 | 1746 | 25.3 | 66.6 |
| DeepSeek V4 Pro | max | 17.1 | 14.1 | 80.3 | 1459 | 19.5 | 56.7 |
| Qwen4-Max | xhigh | 26.5 | 47.5 | – | 1809 | 44.9 | 72.6 |

Sources: each model's page at `https://artificialanalysis.ai/models/<model>` (for example
[Opus 5.5](https://artificialanalysis.ai/models/claude-opus-5-5),
[Sol](https://artificialanalysis.ai/models/gpt-6-2-sol),
[Carbon](https://artificialanalysis.ai/models/gemini-4-carbon)); `strengthOf` gives the link for
each. Three of those pages were checked twice and matched.

### Other published scores (recorded, not used)

They are not on one scale across vendors, or come only from press coverage, and some disagree with
the independent numbers above:

| Model | Benchmark | Score | Source |
|---|---|---|---|
| GPT-6 Astra (6.0) | Terminal-Bench 4.0 / DeepSWE v1.1 | 57.9% / 74.1% | [OpenAI](https://openai.com/index/gpt-6-astra/) (vendor) |
| Gemini 4 Carbon | FrontierCode 2.0 | 41.1% (medium) | [Anthropic](https://anthropic.com/news/claude-fable-and-mythos-5-2) (another vendor); AA has 40.6% at high |
| Grok 4.7 | Terminal-Bench 4.0 | 38.0% | press coverage only; AA has 24.2% on Terminal-Bench 4.1 |
| Mistral Large 4 | Terminal-Bench 4.0 | 41% | [Mistral](https://mistral.ai/news/mistral-large-4-oss/) (vendor); AA has 24.7% on 4.1 |

No vendor page gave SWE-bench Verified or Pro for any of these models, and no vendor page saying
which kinds of work a model is best at was found.

## Model verdicts

When a new model appears in the tables, ModelMancer says so once, and `/mancer verdict [model]`
answers "should I switch?" per kind of work from **your own results** (`core/verdict.ts`):

- **Switch** a kind of work when the new model has at least 15 results there (as many as a
  promotion needs) and, compared with what runs that work now: goes badly no more than 2 points
  more often when it is cheaper, or at least 5 points less often when it costs more. A cheaper
  model is never switched to for a safety-floor kind (security, debugging, architecture,
  reasoning, orchestration).
- **Keep** a kind of work when the new model has at least 8 results there and does worse, or is
  not clearly better for its higher cost.
- **No verdict yet** with fewer than 8 results on the new model (or 8 to 14 that are no worse so
  far). Published scores are shown next to it, labelled as published scores, and never decide.

Each line gives the results it rests on, the 90% range and how sure it is. The free plugin uses
only your own results on this machine. The full day-one verdict is ModelMancer Pro's: it adds your
own benchmark of past commits, benchmarks pooled across Pro customers and community results cut by
codebase type.

## Setting up each tool

The command needs Node 22.18 or later and a clone of this repository. A small function keeps the
pick out of the way; each runs the tool with the pick for the task you give it.

```bash
git clone https://github.com/ModelMancerHQ/ModelMancer ~/ModelMancer
mm() { node ~/ModelMancer/cli/modelmancer.mjs "$@"; }
```

`mm route --tool <tool> "<task>"` shows the pick, the reasons and the start line;
`--format args` prints only the flags; `--format env` and `--format config` print environment
variables or a settings file where the tool documents them.
Once a day at most, `mm route` also starts the daily version check in a separate process (its
version number and two yes/no flags; the command never waits). Off with `MODELMANCER_VERSION_CHECK=off`; see
[PRIVACY.md](PRIVACY.md#the-same-check-from-the-command-line-tools).

### Antigravity CLI (`agy`)

Install: follow the install instructions at https://antigravity.google/cli
([getting started](https://antigravity.google/docs/getting-started?tab=cli)).
Flags: `--model`, `--effort` (low to max by model; Neon and Hydrogen add xhigh), one-shot
`-p "<prompt>"` ([CLI reference](https://antigravity.google/docs/cli/reference),
[models](https://antigravity.google/docs/models.md)). The settings file
`~/.gemini/antigravity-cli/settings.json` has `"model"` but no effort key; it saves the model by its
label, so `--format config` writes the label: "Gemini 4 Carbon", "Gemini 4 Hydrogen", "Gemini 3.8
Flash", and for Neon the label with the level, "Gemini 4 Neon (Low)" to "(Extra)" (xhigh). That label
sets the level too; for the others pass `--effort`. `agy models` lists ids. agy also runs Claude
Opus 5.5 and Sonnet 5.5, but its documentation gives only their labels (such as "Claude Opus 5.5
(High)"), no ids for the command line, so the command picks among Gemini models.

```bash
agyx() { agy $(mm route --tool agy --format args "$*") -p "$*"; }
```

### GitHub Copilot CLI

Install: follow the install instructions at https://github.com/github/copilot-cli
([install](https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli)).
Flags: `--model=<id>`, `--effort=<level>` (alias `--reasoning-effort`, low to max), one-shot
`-p "<prompt>"`; `COPILOT_MODEL` sets the model (no effort variable); `~/.copilot/settings.json` takes
`model` and `effortLevel` ([command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference),
[programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)).
Copilot names Claude models with a dot (`claude-opus-5.5`) and offers GPT-6.2 Astra rather than 6.3,
so for OpenAI the command picks among Luna, Terra and Sol there.

```bash
copilotx() { copilot $(mm route --tool copilot --format args "$*") -p "$*"; }
# OpenAI models in Copilot: add --provider openai to the mm call
```

### Aider

Install: follow the install instructions at https://aider.chat/docs/install.html
([install](https://aider.chat/docs/llms/openai.html)). Flags: `--model <provider>/<id>`,
`--reasoning-effort` (documented values low, medium, high, so the command stays within them),
one-shot `--message "<task>"`; variables `AIDER_MODEL`, `AIDER_REASONING_EFFORT`; settings in
`.aider.conf.yml` ([options](https://aider.chat/docs/config/options.html),
[reasoning](https://aider.chat/docs/config/reasoning.html), [other providers](https://aider.chat/docs/llms/other.html)).
Aider documents `--reasoning-effort` for OpenAI models; for other providers the command adds
`--no-check-model-accepts-settings` so it is passed on, which has not been confirmed to work for
each provider. The `mistral/` prefix is LiteLLM's; aider's docs show Mistral without one.

```bash
aiderx() { aider $(mm route --tool aider --format args "$*") --message "$*"; }
```

### Cline CLI

Install: follow the install instructions at https://cline.bot (Node 20 or later). Flags: `-P <provider>` (`anthropic`,
`openai-native`, `gemini`), `-m <model-id>`, `--thinking none|low|medium|high|xhigh`; a task is the
argument ([CLI reference](https://docs.cline.bot/cli/), [model orchestration](https://docs.cline.bot/cli/samples/model-orchestration)).
Cline runs without asking for approval by default; add `--auto-approve false` to keep approvals.
`-p` means plan mode, not print.

```bash
clinex() { cline $(mm route --tool cline --format args "$*") "$*"; }
```

### Kiro CLI

Install: follow the install instructions at https://cli.kiro.dev
([installation](https://kiro.dev/docs/getting-started/installation/)). Flags:
`kiro-cli chat --model <id> --effort low|medium|high|xhigh|max`, one-shot
`--no-interactive "<prompt>"`; `kiro-cli settings chat.defaultModel <id>` sets the default
([CLI commands](https://kiro.dev/docs/reference/cli-commands/), [effort](https://kiro.dev/docs/models/effort/),
[model selection](https://kiro.dev/docs/cli/chat/model-selection/)). Kiro's docs list display
names, not ids: the command prints the vendor's API id, which **may not be what Kiro expects**.
Check with `kiro-cli chat --list-models --format json` and report what you find.

```bash
kirox() { kiro-cli $(mm route --tool kiro --format args "$*") --no-interactive "$*"; }
```

Antigravity CLI and Kiro CLI never report how a task went, so ModelMancer cannot learn their
outcomes. With `modelmancer share on`, `modelmancer route` counts its picks instead (tool label,
model and effort, kind of work; per UTC day in `~/.modelmancer/route-picks.json`, kept 8 days) and
sends them once a week as `picks`, from the same background process as the version check, so the
command never waits. Without `share on` nothing is counted or sent
([details](PRIVACY.md#sharing-from-the-command-line)).

### OpenCode

Install: follow the install instructions at https://opencode.ai
([docs](https://opencode.ai/docs/)). The model and effort go together as
`--model provider/model#variant` for `opencode run` ([models](https://opencode.ai/docs/models/),
[CLI](https://opencode.ai/docs/cli/)). Variants come from each model's catalog entry, and a variant
a model does not have is an error. The `model` key in `opencode.json` does not keep a variant, so
`--format config` sets the model only. Provider ids other than `anthropic` and `openai` come from
the models.dev catalog and are not shown in OpenCode's docs.

```bash
opencodex() { opencode run $(mm route --tool opencode --format args "$*") "$*"; }
```

### Codex CLI

`codex $(mm route --provider openai --format args "<task>") "<task>"`, or `--format config` for
`~/.codex/config.toml` or a profile (`codex -p <name>`).

## Why a command and not a plugin for these tools

No hook in these tools can change the model or effort: Codex's hooks take `model` as input only
([Codex hooks](https://learn.chatgpt.com/docs/hooks)); the same holds for
[Antigravity](https://antigravity.google/docs/hooks) and
[Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-hooks-reference);
Aider has no hook system; for Cline and Kiro none was found. OpenCode's `chat.params` plugin hook may
set the effort (community sources only; not confirmed in its reference). So the pick is applied when
the tool starts and holds for the session.
