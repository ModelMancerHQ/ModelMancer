# "Which model fits" API: design

**Status: design only. Nothing here is built or deployed.** It describes a read-only service that
answers "which model and effort fit this kind of work, in this tool, in this kind of codebase?" from
the community's pooled, thresholded counts, for people and tools that do not run ModelMancer.

**Where it sits.** A separate paid product, apart from the free plugin and from ModelMancer Pro:

| | What it gets |
|---|---|
| Free plugin (MIT) | Each provider's picking and learning on the machine; opt-in sharing; the basic community starting points per provider and per tool, shipped in each release; the new-model notice from the person's own local results |
| ModelMancer Pro | Deeper learning synced across machines; community results cut by codebase type; the full day-one verdict (own benchmark plus pooled data); one report across tools and providers |
| Team | The day-one verdict for the whole team, which an admin can turn into a team rule |
| This API (paid, separate) | The pooled, thresholded counts as a service, for tools that do not run ModelMancer |

What people contributed stays free for them: the starting points they helped pool ship in the free
plugin whatever happens to this API.

## What it answers

Given a kind of work (one of the 13), optionally a provider, a coding tool and a codebase type, it
returns, per model and effort, how often that work went badly in the pooled results, how many
installs and tasks that rests on, how sure that is, and what one reference request costs. It also
returns the published scores (labelled as such), so a model without results is not left out, but
it never ranks a model on published scores as if they were results.

It answers only from the defaults the owner approved (the same review as the plugin's
`core/community-defaults.ts` and what ModelMancer Pro receives), refreshed when the owner approves
a new proposal. It never reads the live pool, single contributions, or anything finer than a
published cell. Whether answers cut by codebase type, which today only Pro receives, are part of
the API is the owner's call (question 5 below).

## Endpoints

All `GET`, JSON, no cookies. Every parameter takes only values from fixed lists; anything else is
`400` with the list of allowed values.

| Endpoint | Parameters | Returns |
|---|---|---|
| `/v1/fit` | `category` (required); `provider`, `tool`, `codebase` (optional) | Per model and effort: pooled `n`, `bad`, `installs`, the bad share with its 90% range, which level answered (`tool+codebase`, `tool`, `provider`, or `published` when no cell is published), the confidence label, the published prior, the cost of the reference request, and a `pick` (the cheapest expected to reach the quality of the strongest pooled result, by the same rule as the plugin) |
| `/v1/models` | `provider` (optional) | The tables: models, effort scale, prices and price rules, published scores with source and date checked, each provider's rule in plain words |
| `/v1/verdict` | `model` (required); `tool`, `codebase` (optional) | Per kind of work: switch, keep or no verdict yet, against the model with the most pooled results for that provider (`core/verdict.ts` on pooled counts only) |
| `/v1/meta` | none | Data week, approval date, plugin version, the thresholds in force, the list of allowed values |

Allowed values: the 17 kinds of work; providers `anthropic`, `openai`, `google`, `xai`, `mistral`,
`deepseek`, `qwen`; tools and codebase types as in `core/codebase.ts`; model ids from
`core/providers.ts`.

### Example

```
GET /v1/fit?category=coding&provider=openai&tool=opencode
```

```json
{
  "schema": 1,
  "data": { "week": "<ISO week>", "approved": "<date>" },
  "category": "coding",
  "level": "tool",
  "rows": [
    { "model": "gpt-6.2-sol", "effort": "high", "n": "<tasks>", "installs": "<installs>", "badRate": "<share>", "range": ["<low>", "<high>"], "confidence": "high", "prior": 88, "usd": 0.011 },
    { "model": "gpt-6.1-terra", "effort": "high", "n": null, "installs": null, "badRate": null, "range": null, "confidence": "low", "prior": 74, "usd": 0.005 }
  ],
  "pick": { "model": "gpt-6.2-sol", "effort": "high", "why": "the cheapest with results reaching the best pooled quality" }
}
```

Placeholders in angle brackets stand for pooled counts; there are none yet. `prior` and `usd` are
what the current tables give for coding at high (`priorQuality`, `requestUsd`).

## Privacy

- **Only published cells.** A row has counts only where the pooled defaults publish them: at least
  30 installs in the cell, its parent cell published, and the installs left out of published finer
  cells none or at least 30 (`publishable` in `core/community-aggregate.ts`). Everything else is `null`.
  Counts were capped at 30 and noised on each device before they left it, and the pool trims the top
  and bottom 10% of installs.
- **One fixed answer per week.** The data changes only when the owner approves a new proposal. The
  same question gets the same answer for everyone, so asking many narrow questions cannot reveal
  more than the published cells: there is nothing finer to subtract.
- **Rounded.** Task counts to whole numbers, bad shares to 1%, costs to 0.001 USD.
- **Nothing about the asker is kept.** No IP addresses, headers, cookies or query logs are written.
  A rate limiter may use the IP or key as its key in memory, as the community service does today.
- **Only labels in, only labels out.** No free text is accepted, so no code, prompt, file or
  repository name can be sent to it, and none is in it.
- **Pro benchmarks stay out** unless the owner decides otherwise: pooled Pro benchmarks publish
  cells from 5 customers, a lower bar than the community's 30 installs, under the Pro privacy policy,
  which does not cover a public API.

## Abuse limits

- Fixed-list parameters and a fixed weekly dataset: no query can make the service compute anything
  new, so a response can be cached (one hour at the edge, until the next approval at most).
- Rate limit per key and per IP (for example 60 requests a minute, 10,000 a day per key; free
  access without a key at a lower limit), `429` past it.
- Keys stored only as a hash; a key can be revoked. No key gives access to the live pool or to
  single contributions: those stay behind the admin secret on the community service.
- The data comes only from defaults a person reviewed and approved, so made-up contributions cannot
  reach the API unreviewed (the same protection `READ_SECRET` gives Pro today).
- Responses carry `data.week` and `approved`, so a caller can tell stale data.

## Where it would run

A small read-only Worker beside the community service, holding a copy of the approved defaults and
the tables (both are already plain JSON in the repository). It needs no database: it is rebuilt or
refreshed when the owner approves a proposal. It never writes anything.

## Pricing

| Tier | Limits | Price |
|---|---|---|
| Free | | |
| Paid | | |

Left blank for the owner.

## Open questions for the owner

1. Free tier without a key, or keys for everyone?
2. Include Pro pooled benchmarks (5 customers per cell) for Pro customers only, or never?
3. Publish `/v1/verdict` publicly, or keep verdicts inside the plugin and Pro?
4. Name and domain.
5. Answers cut by codebase type in the API (today a Pro feature), or provider and tool only?
6. Does a Pro or Team subscription include some API access?
