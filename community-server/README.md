# Community service

Receives the weekly counts that installs with community learning switched on send, and pools them
into defaults. See [docs/PRIVACY.md](../docs/PRIVACY.md) for what is collected and why.

## What it stores

Exactly the validated contribution (`core/community-validate.ts → validContribution`): category, starting
level, noisy counts, a random install id, the plugin version and data date, and optionally noisy
counts per provider model and effort (keys limited to `core/providers.ts`). Pooled provider counts
appear in the defaults under `providers`, only for cells at least 30 installs sent.

Contribution format 2 (plugin 0.3) adds `format: 2` and `slices`: the same outcome counts split by
coding tool, and by tool and codebase type (labels from fixed lists in `core/codebase.ts`, such as
`claude-code|typescript/medium/tests`; at most 100 cells). The admin `/v1/defaults` and the
proposal's `free` object (what the free plugin ships) leave out the cells cut by codebase type
(`shippedDefaults`); the approved defaults that `READ_SECRET` serves to ModelMancer Pro keep them.
They appear in the pooled defaults under
`slices`, a cell only when at least 30 installs sent it and its parent cell (the provider cell for a
tool, the tool cell for a codebase type) is published, and only while the installs left out of the
published finer cells number none or at least 30 (`publishable`), so no single install can be
worked out by subtraction. The plugin keeps a contribution under 30,000 bytes, below `MAX_BODY`
(32,768). A service from before format 2 drops the `slices` field and keeps the rest; the format
needs no new table or column, as the contribution is stored whole. No IP addresses,
headers or cookies are written. Raw contributions are deleted after 26 weeks (the weekly totals are kept; see Retention). A live contribution must be
for the current or previous ISO week (server time), and pooling reads at most the newest 10,000
rows of the last 8 weeks.

Contribution format 3 adds the consent version (`consent`, required), `source` (`history` for one
past week, otherwise live) and, per cell, `tok`, `min`, `chk`, `com`, `undo` and `exp`
(see [docs/PRIVACY.md](../docs/PRIVACY.md#community-learning)). Every new field is checked strictly:
known keys only, non-negative finite numbers up to 30; anything else is a 422. Formats 1 and 2 are
still accepted. Unknown model keys are dropped, as before.

**Estimates and limit rates.** A format 3 contribution may carry `est` (per model tier or other
provider, kind of work and size: tasks below, inside and above the estimate shown, for cost and
requests, and tasks per request band; history carries request bands only) and, live only, `lim`
(the measured limit rate as a 25% band, weekly per tier and for all models, five-hour for all, with
the plan the person stated or `unknown`). Both are checked strictly (fixed labels, counts 0 to 30,
at most 120 `est` cells, bands from -30 to 20) and pooled into the weekly totals as `est` (summed per
key and source) and `lim` (installs per band, per plan, window and tier), kept from 10 installs and
`pub` from 30. `aggregate` turns them into `priors` (request starting guesses, band middle at the
50th and 80th percentile) and `rates` (median band per plan and tier; never `unknown` or `api`), each
from 30 installs, and sums estimate accuracy into `insights.accuracy` for the owner's mail. No migration.

**Route picks.** A format 3 live contribution may carry `picks`:
`{ [tool]: { [provider/model/effort]: { [category]: n } } }`, how often `modelmancer route` picked each
model and effort in the last 7 days. Checked strictly: the tool from a fixed list (`claude`, `codex`,
`agy`, `copilot`, `aider`, `cline`, `kiro`, `opencode`), a model key the build knows, a known
category, numbers above 0 up to 30, at most 100 cells, never on a history contribution; anything else
is a 422 (an unknown tool or model key is dropped, as for slices). Picks are kept in the raw row and
pooled only into the weekly totals; the defaults and proposals never read them. A service from before
picks accepted such a contribution and stored it without them. No migration: they live in the JSON
body.

**History.** A contribution with `"source": "history"` (format 3 only) is one past week, sent once.
It is accepted only for the last 12 full ISO weeks before the current one (else 422), is stored as
its own row (primary key install, week, source), goes into the weekly archive as `source:
"history"`, and never moves the live defaults or proposals.

It also keeps a SHA-256 of each proposal it has emailed (below), with the date: no counts, no
install ids.

## Retention

- **Raw contributions:** deleted after 26 weeks (on each aggregation).
- **Weekly totals:** the table `weekly_totals` keeps one row per ISO week and is never deleted.
  Each weekly run (Mondays) pools every week that still has raw contributions into it: sums per
  cell (tool, codebase bucket, model, kind of work, live or history), only cells that at least 10
  installs contributed to, with `pub: true` from 30 installs. No install ids. Only contributions shared under consent version 2 or later (the wording that names research) go in; earlier ones feed the live defaults only. A week's row is
  recomputed each run; cells already kept stay when their raw rows have gone. Route picks are pooled
  the same way into `picks` (per tool, model and category; live contributions only). Only the owner reads
  it (`GET /v1/weekly`). Numbers are published only from cells with `pub: true`.
- **Proposal hashes:** kept, as before.
- **Deletion on request:** `POST /v1/admin/forget` (below) deletes every raw row of one install, live
  and history, at once. The weekly totals stay: anonymous sums that cannot be split per install.

### Deletion requests (owner's procedure)

1. The person emails their install id (shown by `/mancer share` and `modelmancer share`).
2. Check it is a lowercase UUID, then delete:

   ```bash
   curl -sS -X POST https://community.modelmancer.dev/v1/admin/forget \
     -H "Authorization: Bearer <ADMIN_SECRET>" \
     -H 'content-type: application/json' \
     -d '{"install": "00000000-0000-4000-8000-000000000000"}'
   ```

   It answers `{"deleted": n}`: the raw rows removed (0 when none were stored, for example after the
   26 weeks). Put your `ADMIN_SECRET` in place of `<ADMIN_SECRET>`, and keep it out of your shell history.
3. Reply with the count; do not keep the id. The worker logs only the count, never the id.

## Endpoints

| Route | Auth | Returns |
|---|---|---|
| `POST /v1/contribute` | none (rate-limited per IP if bound) | 204; 400 bad JSON, 413 too large, 422 invalid or a week not allowed, 429 rate limit |
| `GET /v1/defaults` | `ADMIN_SECRET` (live pool) or `READ_SECRET` (approved defaults, 404 if none) | `CommunityDefaults` |
| `GET /v1/proposal`, `POST /v1/approve` | `ADMIN_SECRET` | as below |
| `GET /v1/weekly[?from=YYYY-Www]` | `ADMIN_SECRET` | `{ "schema": 1, "weeks": WeeklyTotals[] }`, oldest first; 400 for a bad `from` |
| `POST /v1/admin/forget` | `ADMIN_SECRET` | `{"install": "<lowercase UUID>"}` → `{ "deleted": n }`, every raw row of that install (live and history) deleted; 400 for a bad body or id. The weekly totals are untouched |
| `GET /v1/stats` | `READ_SECRET` or `ADMIN_SECRET` | `{ schema, generated, weeks (last 12: week, installs, contributions, history), weeksArchived, models, tools, consent }` from the raw rows; `models` and `tools` are distinct keys in the last 4 weeks, `consent` the installs per consent version in the last 4 weeks (owner numbers: small counts are shown) |

A wrong or missing secret is a 403 on every route that needs one. `WeeklyTotals` is
`{ schema: 1, week, installs, cells: [{ tool, bucket, model, category, source, installs, pub, n, good, bad, tok?, min?, chk?, com?, undo?, exp? }], picks?: [{ tool, model, category, installs, pub, n }], est?: [{ key, source, installs, pub, n, usd?, req?, r? }], lim?: [{ plan, window, tier, installs, pub, bands }] }`
(`tool` and `bucket` are null for the cells across tools; see `weekly.ts`). In the totals `n`, `good`
and `bad` are the sums of each contribution cell's `wk` (its tasks of that week), not of the cell's
own cumulative `n`, `good`, `bad` (those tune the live defaults). Only format 3 contributions with
`wk` feed the totals: formats 1 and 2, and cells without `wk`, are left out of them (they still count
for the live defaults). `installs` counts the installs that sent such cells. A `wk` is validated
strictly: exactly `n`, `good` and `bad`, numbers from 0 to 30, format 3 only (else 422). `picks` in
the totals are the summed route picks per tool, model and category, kept from 10 installs and `pub`
from 30; `installs` also counts installs that sent only picks.

## Deploy

It needs Cloudflare's Wrangler command line, installed as Cloudflare's own instructions say. From this folder, copy `wrangler.toml.example` to `wrangler.toml` and put in the database id the first command prints:

```bash
wrangler d1 create modelmancer-community
wrangler d1 execute modelmancer-community --remote --file schema.sql
wrangler secret put ADMIN_SECRET    # at least 32 random characters
wrangler secret put OWNER_EMAIL     # where the weekly proposal email goes
wrangler deploy
```

A database created before the proposal email needs its new tables once; apply the migrations in order
(a database created before owner approval needs only the second one onwards):

```bash
wrangler d1 execute modelmancer-community --remote --file migrations/0001_proposals.sql
wrangler d1 execute modelmancer-community --remote --file migrations/0002_approved.sql
wrangler d1 execute modelmancer-community --remote --file migrations/0003_weekly_totals.sql
wrangler d1 execute modelmancer-community --remote --file migrations/0004_contribution_source.sql
```

`0003` adds the weekly totals table. `0004` adds the `source` column and the primary key (install,
week, source); SQLite needs a table rebuild for that, which keeps every row (as `live`) and the
index on `received`. **Apply `0003` and `0004` before you deploy this version of the worker**, which
writes the new column; the worker before it cannot write to the rebuilt table, so do the two steps
close together. Each migration was checked on a local database that already had rows
(`wrangler d1 migrations apply modelmancer-community --local`).

Then set `COMMUNITY_URL` in `core/community.ts` to `https://<your worker>/v1/contribute` and release.

## Publishing defaults

```bash
curl -s -H "Authorization: Bearer <ADMIN_SECRET>" https://<your worker>/v1/defaults
```

Review the result, then paste it into `core/community-defaults.ts` in a pull request. It leaves
out the cells cut by codebase type, which only ModelMancer Pro receives (through `/v1/approve` and
`READ_SECRET`). A human
reviews every change to defaults before it ships.

Optionally set a second secret, `READ_SECRET` (at least 32 characters), that can read the
approved defaults and nothing else. ModelMancer Pro's license server uses it to give subscribers
fresher defaults weekly instead of with each release. It gets only defaults the owner approved
(below), never the live pool, so made-up contributions can't reach anyone unreviewed; before the
first approval it gets 404 and keeps what it had. Whatever defaults a plugin receives, the engine
never lowers the starting level for security, debugging, architecture, reasoning or orchestration
work.

Contributions are rate-limited per IP when the `RL_CONTRIBUTE` binding is set (see
`wrangler.toml.example`); the IP is the limiter's key and is never written anywhere.

## Proposal email

Once a week (`[triggers] crons` in `wrangler.toml`, Mondays 08:00 UTC) the service pools the
contributions as `/v1/defaults` does and compares the result with the defaults this build ships
(`core/community-defaults.ts`). When a category's starting level would move, it emails
`OWNER_EMAIL` from hello@modelmancer.dev: which kinds of work would change, from which level to
which, and the tasks and installs behind each. Only changes that meet the aggregation rules count
(30 installs, 200 tasks, trimmed outliers, safety floors). Each distinct proposal is emailed once.

Since 0.2.0 contributions may carry feature counts (stretch outcomes, review verdicts per trigger,
👍/👎 against the guessed outcome, fixed 👍/👎 reasons, nudges shown and followed). The pool turns
them into `insights` (only cells with 30 or more installs) and into `stretchUnsafe`: kinds of work
where 20% or more of 100+ stretched tasks went wrong, which installs then skip in stretch mode. A
new `stretchUnsafe` entry is a proposed change like a level move; the insights are listed in the
email but never change its hash, so they alone send nothing. `GET /v1/proposal` returns them too.
An older service drops the `features` field and keeps the rest of a contribution.

It needs the `[[send_email]]` binding named `EMAIL` (the sending domain set up under Email > Email
Sending in the Cloudflare dashboard) and the `OWNER_EMAIL` secret. Without either, the check logs
and sends nothing; a failed send is retried the next week. See it run with `wrangler tail`.

Read the current proposal (admin secret only):

```bash
curl -s -H "Authorization: Bearer <ADMIN_SECRET>" https://<your worker>/v1/proposal
```

It returns `changes`, the full `defaults` to paste into `core/community-defaults.ts`, and the
proposal `hash`. To let ModelMancer Pro use it, approve that hash:

```bash
curl -s -X POST -H "Authorization: Bearer <ADMIN_SECRET>" -d '{"hash":"<hash>"}' https://<your worker>/v1/approve
```

204 means approved; 409 means the pool has moved on since that proposal (read it again). After
releasing, redeploy this service so it compares with the new defaults.
