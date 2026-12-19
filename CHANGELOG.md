# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.15] - 2026-12-19

### Fixed
- `plugin.json` states again, under `network.hosts`, the two hosts the hooks module contacts
  (`api.modelmancer.dev` and `community.modelmancer.dev`). 0.8.14 had removed it as unused, but
  Claude Code and the directory read it as the plugin's own statement of where it connects. The
  rules check now requires it.

## [0.8.14] - 2026-12-18

### Changed
- ModelMancer is listed in the Claude directory. The README says how to add it from there, that a
  copy from the directory updates by itself, and that ModelMancer Pro installs the GitHub copy,
  which Claude Code then runs in its place.
- `plugin.json` no longer carries the `network` field, which Claude Code does not read; the rules
  check keeps the two hosts the plugin may contact in its own list.
- The self-hosting notes for the community service call `wrangler` directly, and the provider
  notes point to each tool's own install instructions instead of showing install commands.

## [0.8.13] - 2026-12-18

### Changed
- The README states everything the Claude Code plugin reads, runs, writes and sends: every
  environment variable, the files it reads (agent definitions, its own data, past conversations
  for `/mancer replay`), each `git` command and where its arguments come from, each button, and
  when a small model reads a message.
- `$.mancer` lists its methods by name and is set before the other plugins' calls, so it never
  takes the place of another plugin's `$.mancer`.
- Community counts and the version check are sent from named fields, and counts only when they pass
  the service's own check. The preview shows the fields in the order they are sent.
- `git grep` gets its pattern after `-e` and ends its options with `--`.
- The directory rules check (`scripts/directory_check.mjs`, run in CI) also fails on a `$` call or an
  environment variable the README does not state, a request body that is not built from named
  fields, and an `engine.create` hook that could replace another plugin's call.

## [0.8.12] - 2026-12-18

### Changed
- In Claude Code, ModelMancer adds no text for Claude any more: no delegation policy in the system
  prompt, no risk checklists or notes beside your prompt or a tool result, no footer on a helper
  agent's brief, and no held commits. It still picks the model and effort for each request and each
  helper agent, raises them for risky work and failing checks, and shows its notes to you.
- Before a risky commit, a note on screen says once that a review may be worth it; the commit goes
  ahead as Claude asked. `commitReview` decides when the note shows.
- The notes ModelMancer works out (risk checklists, where a helper would fit, a commit that may want
  a review) are offered to other plugins through `$.mancer` (`preview`, `notes`, `review`):
  ModelMancer Pro gives them to Claude. The other coding tools (OpenCode, Gemini CLI, the proxy and
  `modelmancer route`) are unchanged.
- The README lists every event the plugin hooks and what it does there.

### Removed
- The settings `delegation` and `reminders`: with no text for Claude, they have nothing to turn off.

### Added
- `scripts/directory_check.mjs`, run in CI: the Claude plugin directory's rules for a hooks module, as
  far as the source shows them.

### Fixed
- CI downloads the secret scanner again when a connection to github.com drops.

## [0.8.11] - 2026-12-18

### Fixed
- The community server's curl examples use the placeholder `<ADMIN_SECRET>`: the secret scan read
  the 0.8.10 placeholder as a written-out token.

## [0.8.10] - 2026-12-18

### Changed
- Every call the Claude Code mod makes on Claude Code now sits in `hooks/register.ts`, written as a
  plain call: the functions that call Claude Code moved there, and the other files in `hooks/` keep
  the plain logic. The version check there writes its steps out with Claude Code's calls; the other
  tools keep `core/versioncheck.ts` as before. Nothing changes in what ModelMancer does.
- Git runs with fixed commands in the repository's folder (`cwd`) instead of `git -C`, and both
  network addresses are written at the call.
- The README says what each hook changes, what is sent and where, which commands and prompts run,
  and which files are written.
- Install hints for Antigravity CLI, Kiro CLI and OpenCode point to each tool's own install page.
- Documentation examples use YOUR_ADMIN_SECRET instead of a shell variable.

### Fixed
- An invisible byte-order mark in `core/agents.ts` is written as an escape.
- A parsed shell command's joining operator is named `joint`, not `then`, so the object is never
  taken for a promise.

## [0.8.9] - 2026-12-18

### Changed
- Every call the mod makes on Claude Code is now written in `hooks/register.ts` as a plain call, with fixed names for the environment variables it reads and the setting it changes; the helper files get those calls, never Claude Code's `$` itself. Nothing changes in how ModelMancer works.

## [0.8.8] - 2026-12-18

### Changed
- `hooks/register.ts` hands the hooks' `$` only to small functions declared in the same file, which call the helpers, so the directory can follow every use of `$`. Nothing changes in how ModelMancer works.

## [0.8.7] - 2026-12-18

### Changed
- The helpers that handle a tool's result moved from `hooks/register.ts` to `hooks/tool-result.ts`, so the directory can read every use of `$` in the hooks. Nothing changes in how ModelMancer works.

## [0.8.6] - 2026-12-18

### Changed
- The plugin's listing links to its documentation, privacy policy and support page.

## [0.8.5] - 2026-12-18

### Changed
- More of the directory's checks pass: the community service's files read `Response` and `console` when they run
  instead of declaring them, and two statements end with a semicolon. Nothing changes in how ModelMancer works.

## [0.8.4] - 2026-12-18

### Changed
- Ready for Anthropic's plugin directory: the code reads plainly for the directory's checks. The mode setting is
  written under its fixed name, the command-line files import `process` instead of declaring it, and one local name
  no longer looks like a hook registration. Nothing changes in how ModelMancer works.
- The README says in one place what the plugin does inside Claude Code: which hosts it contacts, which programs it
  runs, which settings and files it changes.

## [0.8.3] - 2026-12-16

### Added
- **Tell it the pick was wrong, and it learns.** `m:wrong too weak` or `m:wrong too strong`, or `/mancer wrong too weak`,
  is now your verdict on the task: such work starts stronger, or cheaper, sooner. Your own words work too
  (`m:wrong opus was needed`); where they do not say which way, it asks. In OpenCode, Gemini CLI and the proxy, for every
  provider's models.
- **The weekly report says more**: which kinds of work needed more than they started with, how often you said a pick
  was stronger than needed, and which work cost the most. `/mancer week last` and `modelmancer week last` show all of last week.

### Fixed
- **Sonnet users stay on Sonnet where it is good enough.** The first task was planned as if your model were Opus, so even a
  simple question or a typo ran on Opus. Your model is now known before the first pick, and you stay on it unless the
  work asks for more or another model is clearly cheaper.
- **Your own effort is part of the choice, not added to it afterwards.** A small edit could be planned as Opus low and then
  run as Opus high. Models are now compared at the effort they would really run at, in every tool. In Claude Code the
  usual level of your model is no longer carried to a stronger one: from Sonnet high, coding goes to Opus medium, not
  Opus high. A level above the usual still counts there, and `--effort` stays a minimum on the command line.
- **A passing test run is no longer read as failed because of what its tests print.** For Go, Python, Mocha
  and Cargo such a run now counts as unclear, never as a pass.
- **A message of `m:` words alone, such as `m:opus`, is no longer sent to Claude.** It is answered at once with what it set.
  What stands below an `m:wrong` line is sent as a message of its own.
- `m:good` and `m:bad` before the first task say that there is nothing to rate yet.
- **A model named in `m:wrong` is read against what was picked.** `m:wrong opus would do` means a stronger pick
  after Sonnet and a cheaper one after Fable; after Opus it asks which way.
- A request to fix something in German now counts as fixing earlier work in Claude Code too, as it already did in
  OpenCode, Gemini CLI and the proxy.
- After `/model`, a finished task is compared with the setting it ran under, not the new one.
- `m:` words on the lines below an `m:wrong` line are read too.
- OpenCode, Gemini CLI and the proxy say, as Claude Code does, when there is no task to rate or correct yet, and
  that a pick did not run while ModelMancer only watches. "Too strong" for another provider's model is learned from.
- A store that cannot be saved is written to `/mancer log` instead of failing silently.

## [0.8.2] - 2026-12-16

### Changed
- **The proxy watches until you switch it on**, like every other tool: `modelmancer on`, or a start with `--on`.
  Before, it applied its picks from the first request.
- **One cost per task, by name.** The status line (`task ~$0.40`), `/mancer status` and `/mancer fit` give the same
  figure, which follows the task as it runs; the next best pick is compared in percent.
- **Weeks start on Monday in your own time zone**, not at midnight UTC. All times use the 24-hour clock.
- **Less at the start of a session**: one piece of news at a time, and shorter notices and status lines.
- Help says how long `m:opus` and the like last (until `m:auto`), and lists every model and effort level.
- What was called second opinion in some places and reading in others is now "reading with a small model".
  The setting keeps its name.

### Fixed
- **Test results and helper reports are read right more often**: a check whose output went only to a file, a passing
  Go or Python run whose log mentions errors, and helper reports in unusual words. What is unclear still counts as unclear,
  and a formatter or build that failed before the tests passed still counts as failed.
- A failed task in OpenCode, Gemini CLI or the proxy no longer leads to less effort on the same model next time.
- **Damaged files are kept, not overwritten.** A stored receipt with missing parts is repaired, a damaged file in
  `~/.modelmancer` is kept beside the new one as `.bad`, and several tools writing at once no longer drop each
  other's records.
- `modelmancer share off` while the weekly counts are being sent stays off.
- **OpenCode, Gemini CLI and the proxy say why they changed nothing**: no usable model, a model that is not
  switched on, a broken setup, a port in use, a request that is too large.
- **Words it does not know are named instead of ignored**: `m:opsu`, `/mancer replay al`, a setting with a value it
  does not take, a wrong model in `neverAuto`. `--option=value` works everywhere.
- A limit that is used up says so; it no longer "lasts until it resets". Plans are taken as they are printed ("Max 5x").
- A tool that closes the connection early no longer counts as a network failure or an oversized request in the proxy.
- In the proxy, a request that asks for the model `modelmancer` is picked for even while it watches, and only that
  request: the tool's other requests keep their own model.
- The tip to start fresh sessions appears only when conversations really are long.

### Added
- `versionCheck` in the settings table and the welcome note; the plugin file names the two addresses it can reach.

## [0.8.1] - 2026-12-15

### Fixed
- **"thanks, the page is blank" no longer counts as a success.** Such messages already ran at the right effort,
  but the finished task was learned from as if it had gone well. Only clear praise or a clear go-ahead counts
  now; a message that is not sure teaches nothing. In every tool.
- **More test results are read right**: `dotnet test`, PHPUnit and Xcode, `! npm test` (its exit code says the
  opposite), an exit code the command prints itself, Go's compiler errors, crashes, and a check that never ran
  because its folder is missing. Failure words a passing test prints no longer count.
- **A failure behind a good count is seen**: a second runner's result, a crash, a wrapper's error. And a check
  that passes no longer makes good one that failed in the same command.
- **Good helper reports are no longer flagged** for words about something else ("the job ran out of time at
  src/worker.ts:30"), and German reports are read. A report that is done but for a part it names is kept.
- **The weekly limit's risk has a figure for people who use the week up in a day or less.**
- German requests to run the tests or the linter ("lass die Tests laufen") are routine steps, and "how long
  does a migration take" is a question of its own, not one about progress.

### Changed
- A permanent test set of several hundred messages in English and German: work at too low an effort fails the
  build.
- The session engine, the adapters' engine and the message reader are split into files by topic.

## [0.8.0] - 2026-12-15

### Added
- **A helper agent's report is checked before Claude builds on it.** Where it is empty, unfinished, names no
  place it was asked to find, or does not say how a change was checked, Claude is told what is missing and to
  confirm it first. In Claude Code for the helpers ModelMancer picked a model for, and in OpenCode.
- **The risk of running into your weekly limit, in percent.** `/mancer forecast` says how likely the limit runs
  out before it resets, from how your own last days went. Only after a week of readings; it says nothing before.
- **Helper agents are suggested earlier**: after 6 reading steps in a row or a large amount of text, up to three
  times per task, and on Sonnet too where the cost check says a helper saves.
- **No copies of the conversation for searching.** A copy ("fork") always runs on the conversation's own model.
  Claude is told to use a named helper instead, which can run on a cheaper one.

### Changed
- **Trials of a cheaper start compare what the work really cost**, helper agents included. A kind of work starts
  lower only after at least six trials that went well and cost at least 5% less than like tasks of the same
  size. Afterwards one task in ten still starts as before to keep the comparison honest, and if the lower
  start turns out dearer it is dropped.
- Short messages are read better: a go-ahead after a plan counts as the work it starts, and hints that a bug is
  rare, that the work runs unattended, or that it cannot be undone call for more care. A few routine steps run at
  low effort: committing and pushing, `git status`, running the tests or the linter, converting units, a plain
  thank-you.

### Fixed
- **More effort in the middle of a task is said as it is.** Claude Code keeps the effort a message began with, so
  a raise after a failing check only counts from your next message. The status line now says so, and meanwhile
  Claude is asked beside the failing check to think it through. A stronger model still takes over at once.
- **Test results are read from what they say.** `pip install pytest` is no test run, and a failing
  `npm test | tail` is no pass. Checks inside scripts and `bash -lc` count too, and so do files a command wrote.
- **Helpers in the background are done when they report**, not when they start. They were counted as finished at
  once, and reading on meanwhile counted against them.

## [0.7.0] - 2026-12-15

### Added
- **Shorten a long conversation with one press.** Every request rereads the whole conversation. After a task in
  a long one, a row above the prompt offers **Shorten it**: Claude Code keeps a summary of the goal, what is
  done, decisions and next steps. It replaces the note that came as a new task began, when nothing could be
  done about it. At most once an hour, and quiet for a week after three times passed over.
- **German requests are read much better**: the kind of work, its size, its risk, and short replies
  ("geht immer noch nicht", "mach weiter").
- The estimate names the quick case too: where many of your requests like this one stay a quick answer, it says
  how many do and what that costs, beside the range for a full task.

### Changed
- The status line names the model when it is the same as your setting (`Opus medium, your setting`). In the
  desktop app, which shortens the line, it begins with the model.
- `/mancer handoff` has Claude write the summary. Before, it only showed you the instruction.

### Fixed
- **The desktop app counts as someone being there.** Notes, the weekly line, the questions above the prompt, the
  daily version check, and Fable where you allow it were held back there, as in a run nobody watches.
- **Finished background work is no new request.** Claude Code's own notice about it ended the task, was counted
  as a task of its own, and could even bring a suggestion to split it.
- Estimates, their accuracy and the ranges learned from finished tasks now include what helper agents cost.
- **Claude Code's own small helpers stay small.** Its guide to Claude Code and its web page reader come with Haiku,
  its status line helper with Sonnet. ModelMancer picked a model for them from their task, which could be a
  larger one. They now keep the model they come with.
- A German request that begins with "mach" ("mach die Funktion kürzer") is no longer taken as a yes.

## [0.6.2] - 2026-12-15

### Changed
- **Helper agents run at the effort ModelMancer picks for them** in Claude Code, not only those for app work:
  a search at medium, a review at high, for example, whatever the conversation runs at. Until now the others
  got the model only and took the session's effort. In OpenCode and the proxy they already did. An agent with
  an effort of its own keeps it, and so do agents a workflow script starts.
- A team's effort floor for a kind of work now holds for helper agents in Claude Code too.

### Fixed
- **An agent with a model of its own keeps it.** Only a model named in the call was respected: a `model:` in an
  agent's file was replaced by ModelMancer's pick. Now it stays, for agents in your project, your home folder and
  installed plugins, and so does `CLAUDE_CODE_SUBAGENT_MODEL`. `inherit` names no model, so those agents still
  get a pick. An agent whose definition ModelMancer does not find (given on the command line, by your
  organization, from an added folder, or by a plugin loaded for one session, for example) is left as it is;
  `/mancer log` says so.
- The same in OpenCode: a subagent keeps its agent's `model`, or the one named in the call.

## [0.6.1] - 2026-12-15

### Fixed
- `modelmancer route --second-opinion` said the rules were sure when a request was not sent to the small
  model. It now names the real reasons: too few words, only pasted text, or a model you named.

## [0.6.0] - 2026-12-15

### Added
- **Four more kinds of work: business, finance, legal, and steps in apps** such as Jira, Gmail, Slack or a
  calendar, in every tool and for every provider. They used to be read as coding. Business and texts for
  people start on Opus medium; finance and legal on Opus high, and never cheaper. A quick step in an app
  runs on Opus low; one that others see or that is hard to undo (send, delete, share) on Opus medium or more.
- **Many steps in an app go to a helper.** For a big job that nobody else sees, such as labelling a whole
  backlog, Claude is asked to hand the steps to one helper on Sonnet, at the effort it needs for that; your
  conversation keeps its model.
- **A small model can read each new task.** Words alone often do not say what kind of work a task is. After a
  few such tasks ModelMancer asks once whether Haiku may read each new one first. Nothing is sent before
  your yes; then your message (up to 1,500 characters, without code blocks, quotes and marked
  pastes), through your own Claude connection. `/mancer reading on` or `off` changes it any time. In
  OpenCode, Gemini CLI, the proxy and `modelmancer route` the second opinion option does the same with the
  provider's small model.

### Changed
- The second opinion reads every new task (at most 60 a session), not only the unclear ones, and its kind of
  work counts. What the words found risky in software stays risky.

## [0.5.11] - 2026-12-15

### Added
- **How long the cache holds.** Between messages in a conversation of 100k tokens or more, the status line
  adds `cache until 14:32`, and afterwards how many tokens the next message has to read again. A message
  before then costs a fraction. Setting `statusCache`, on by default.

### Fixed
- **The prompt cache is known to last an hour on a subscription.** ModelMancer assumed five minutes
  everywhere, so after a short break it took a model switch for free although the old cache was still
  there. It now reads the cache's life from Claude's responses and Claude Code, and counts a switch at what
  it costs. Claude picks in OpenCode and the proxy now count it too.
- **A long conversation no longer raises the effort.** Costs within 10% counted as a tie, and a tie went
  to the stronger option. In a long conversation the efforts of one model cost nearly the same, so
  ordinary coding drifted from Opus medium to high and xhigh as the conversation grew. The tie now only
  decides between models; of one model, the lowest effort that reaches the needed quality is taken.
  Work that needs more care still starts higher, and failed checks and risky files still raise it.
- **Higher effort is priced at what it really costs.** It takes more steps and reads the conversation
  more often, which the comparison left out. It now follows the input tokens per task that
  [Zapier measured](https://zapier.com/benchmarks/claude-opus5_5-report) for Opus 5.5 at each effort;
  the other models are assumed to grow alike. Other providers' picks use the same growth.
- **Stretch mode and learned cheaper starts now run cheaper.** They asked for one step below the usual
  start, but ordinary work already starts on the lowest one, so nothing changed. They now take one effort
  step less (Opus low instead of medium), on routine work only: never for security, debugging,
  architecture, reasoning or risky work, and not once a check has failed. Where your own higher effort,
  a pin or a team rule holds the setting, nothing changes and the task is not marked as cheaper.
- **Cheaper starts are learned again.** Earlier good results for them came from tasks that ran at the
  usual setting, so they are dropped once; results that ask for more care stay. Receipts and an add-on's
  lessons say `cheaper` when a task really started cheaper. Advice from an add-on that does not know this
  yet can still raise a start, but not lower it, and community statistics leave out what earlier versions
  sent about cheaper starts.
- **A long message no longer raises the effort.** More than 400 characters after a pause of three minutes
  added one step. How much you write says nothing about how hard the work is.

### Changed
- **Cheaper starts are tried before they become the rule.** Once a kind of work keeps going well in a
  repository, one in five of those tasks starts one effort step lower, marked `trying a cheaper start`.
  Only when at least three went well does that work start lower, and it goes back up once about one in
  five goes badly; one bad trial pauses them. One you gave more effort yourself counts neither way.
  Never for security, debugging, architecture, reasoning, orchestration, risky or large work. The new
  setting `trials` is on by default and acts in on mode only; off also means that nothing learned
  starts work cheaper. It replaces `explore`, which is gone.
- **Savings count what it cost to fix cheaper work.** When a task has to fix files of an earlier task
  that ran cheaper than your own setting, its cost comes off the saving in `/mancer week` and the weekly
  note, and the report names it.
- **README:** a short demo at the top, and the Evidence section names its public sources (its link
  pointed to a file that is not in this repository).

## [0.5.10] - 2026-12-14

### Changed
- **Ready for Anthropic's directory.** A copy added on claude.ai (Claude Code loads it as
  `modelmancer@synced`) updates by itself, so its update notice, `/mancer version` and the note about
  old model data now say so instead of naming `/plugin update modelmancer@modelmancer`, which that
  copy does not have. ModelMancer reads where it came from in Claude Code's list of loaded plugins;
  a copy installed from the modelmancer marketplace keeps the update command, and wins over a synced
  copy when both are there (Claude Code loads only one copy of a name).

## [0.5.9] - 2026-12-14

### Changed
- **Clearer words.** Before the first task the status line says `watching · no task yet` (or `on · no
  task yet`) instead of a pick for no task; a pick that matches your setting names it ("would keep Opus
  medium (your setting)"). The welcome note while watching is shorter; the overrides are explained once
  it is on.
- **`/mancer status` keeps to what matters.** Who serves the models shows only when it is not Anthropic,
  how Fable is paid for only when this task's pick is Fable, and the add-on line only when an add-on such
  as ModelMancer Pro handed something over. The model data's date moved to `/mancer version` (and
  `modelmancer version`). A migration or money logic handled as security work reads "risky work".
- **Reports in plain words.** Receipts say "1 request" and "22k tokens read, 800 written"; weeks compare
  in words ("25% less than what ran", "11% more than your own setting", "about the same"); the fit check
  and `/mancer plan` drop the "limit rate" jargon; new models are "new models it now knows" in every tool.
- `/mancer week` points to `/pro week` (all your machines) when ModelMancer Pro is active.
- For add-ons: `$.mancer.status()` also gives the plan set with `/mancer plan`, so ModelMancer Pro's seat
  advice can use it.

## [0.5.8] - 2026-12-14

### Changed
- **Switching on lasts.** `/mancer on`, `/mancer observe` and `/mancer off` now keep the choice for new
  sessions: they set the plugin's `mode` setting (the one in `/config`), unless a company's managed
  settings fix it, and the reply says which. Before, they lasted for the session only.
- **The watching note became a question.** In observe mode, after enough tasks where its pick would
  have differed, a row above the prompt says what it would have picked and asks once: **Turn on** or
  **Keep watching** (never asked again). Within the same limits as the note: at most once a day,
  three times in all, only while Claude is not working.
- **One command for the other tools.** `modelmancer on`, `modelmancer observe` and `modelmancer off`
  (or `modelmancer mode`) keep the mode for OpenCode and Gemini CLI in `~/.modelmancer/mode.json`,
  from their next session; a set `MODELMANCER_MODE` or OpenCode's own `"mode"` option still wins.
  Their notes name it instead of the variable.

## [0.5.7] - 2026-12-14

### Fixed
- **A task ModelMancer only watched taught it as if its own pick had run.** In observe mode (the
  default) the task runs on your own setting, yet its outcome moved the pick's starting level, the
  cost and request estimates, the step counts and the word learning, left a lesson for a learner,
  counted toward later rework, and went into the shared counts and `/mancer verdict` under the
  pick's model. A watched task now teaches nothing and is never shared as evidence for a pick; its
  receipt names the model that ran and the raises ModelMancer would have made. OpenCode, Gemini CLI
  and the proxy already worked this way. What earlier watched tasks taught fades as new tasks come
  in; `/mancer forget` clears it at once.
- The README said the command-line tools send nothing anywhere: they send the daily version check
  (the version number only), as the privacy statement says. The privacy statement called contribution
  format 3 unreleased; it has been sent since 0.4.0.

### Added
- `/mancer status` says whether an add-on such as ModelMancer Pro is connected, by what it handed
  over this session (team rules, learning from your other computers, a learner's advice, fresher
  community defaults, your team's request to share).

## [0.5.6] - 2026-12-14

### Fixed
- **The weekly cost of a task ModelMancer only watched was wrong.** In observe mode the task ran on
  your own setting, but the receipt scaled the "own setting" cost the wrong way, so the weekly report
  and note showed savings or extra costs that never happened. A watched task now costs what your
  setting cost, and the report says what ModelMancer's picks would have cost instead ("ModelMancer
  only watched these: they ran on your own setting; its picks would have cost ≈ $3.00"). Receipts
  written before 0.5.6 carry no mark of having been watched, so a week that still holds some of them
  can show the old figures. OpenCode, Gemini CLI and the proxy record the same.
- **Notes in observe mode said things had changed.** An escalation, a risky file or a flaky check
  now says what ModelMancer would do and how to let it ("ModelMancer (watching): npm test failed
  again; it would add effort (Opus high). /mancer on lets it."). The Fable hint comes once a
  session, and says how to use Fable in observe mode.
- `/mancer` with no word showed the usage text instead of the status.

### Changed
- **The sharing question is a row above the prompt** with **Share counts**, **No thanks** and
  **See what's sent** buttons, instead of a toast. It is asked after a week of use and 15 real tasks,
  at a good moment (after a 👍 or the weekly note), at most twice a week apart, and never after a no.
  A yes offers to share your past weeks once (`/mancer replay share`). The wording you agree to is
  unchanged (consent version 2).
- **`/mancer` is easier to use:** `/mancer help` lists every command grouped, a mistyped command or
  option gets the likely one ("Did you mean status?"), wrong arguments are named instead of ignored,
  `forget` says what it clears and needs `forget yes`, `receipt` reads every saved task on this
  computer (at most 20), and `share` says in plain words whether it is on, shows the full wording
  while you have not answered, and gives the address for deletion requests (hello@modelmancer.dev).
- **Fewer, clearer notices:** a welcome note on the first session; the context-size advice once,
  then only when the conversation has grown by another 100k tokens; a fit warning once per verdict
  and limit window; the old-data warning once a week; important notices (a held commit, a mode change)
  still shown when the cap is reached; a held commit is said on screen.
- **One way of saying things everywhere:** picks as "Opus high", "1 task", outcomes as "went well /
  went badly / no clear outcome", costs "at API prices", one minus sign, local times. The 👍/👎 row
  reads "how did this task go?" with "good" and "bad" labels, shorter reasons on a narrow screen, and
  is asked once per task. The status line says "would keep your setting" when watching changes nothing.

### Added
- For ModelMancer Pro: `setTeamAsks` (a team may ask its members to share; it never turns sharing
  on) and `shareAnswer`.

### Changed in OpenCode, Gemini CLI, the proxy and the `modelmancer` command
- **Notes reach the screen in OpenCode.** An OpenCode server plugin cannot show anything, so its
  notes (the weekly line, new models, the sharing question) wait in `opencode-notes.json` until
  ModelMancer's new TUI part shows them as toasts; without it, `modelmancer week` or `receipt` shows
  them once. Gemini CLI and the proxy show a welcome note once.
- **The sharing question follows Claude Code's timing** in every tool: after a week and 15 real
  tasks, at most twice a week apart, never after a no, counted only once it was shown; a team that
  asks (through an add-on) is named.
- **The command is easier to use:** `-h` / `--help` after any command explains it, `-v` gives the
  version, unknown options are refused, mistyped values get "Did you mean …", and `record` takes
  Bedrock, Vertex, Foundry and the other Claude providers `route` names.
- **Plainer output:** another provider's quality in words with a `--floor` suggestion for a stronger
  pick; migrations and money logic named as risky work; planning names the build effort; `week`
  shows `route`'s picks this week and last; receipts in local time; `plan` and `forecast` say what
  an estimate needs; the share status in plain words and the preview without a random id; a watched
  task's receipt says what the pick would have cost.
- **The proxy** reports the release version (`--version`), says whether it applies its picks or
  only watches, writes plain log lines, and a failed upstream (502) names the address and the flag
  that changes it.
- `--format config` for Claude prints the `model` line for Claude Code's settings file; the effort
  stays a start flag.

## [0.5.5] - 2026-12-14

### Fixed
- The check whether the system prompt carries the delegation policy always said no: Claude Code composes a plugin's own test copy of the system prompt without that plugin's hooks, so the policy was never in it. The policy was sent beside every conversation's first prompt and the log blamed "another plugin". Now the compose hook itself notes when the system prompt carries the policy; until then the policy goes beside the prompt (as in the desktop app, which sends its own system prompt), again after compaction or `/clear`, and the log says so plainly.
- Receipts from OpenCode, Gemini CLI and the proxy counted no changed files: they now count the
  files a task changed, as Claude Code's do.

### Added
- **The proxy reads the tool calls in each request.** The calls since your last message and their
  results (Anthropic, OpenAI Chat, OpenAI Responses and Gemini shapes): a failing check raises the
  model and effort of the next requests, a risky file raises the pick, a to-do list sizes the task, a
  fix to a file an earlier task changed counts as that task's rework, and long read streaks and huge
  outputs give the nudge in the log. Each call is handled once; commands and outputs are read in
  memory and never kept. A shell failure is read from the tool's error flag or the exit code it
  printed (Codex, Gemini CLI).
- **Second opinion for xAI, Mistral, DeepSeek and Qwen, and in `modelmancer route`.** With
  `XAI_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY` or `DASHSCOPE_API_KEY` (Qwen's host by region
  from `DASHSCOPE_BASE_URL`), the provider's small model, else its only one, is asked at its least
  thinking. `modelmancer route --second-opinion` (or `MODELMANCER_SECOND_OPINION=on`) asks it for the
  one pick, and its output says whether it was asked.
- **One weekly share per machine.** With the command line's yes, the Claude Code plugin's weekly
  share carries the tools' evidence, estimate cells and route picks; when the plugin sent last week,
  the command line leaves the week to it until Wednesday. `modelmancer route` picks count toward the
  15 tasks before the sharing question, which it asks on standard error.
- **`modelmancer fit`, `export` and `forget`,** as `/mancer fit`, `/mancer export` and
  `/mancer forget`: how the tools' estimates compared with what tasks used, their learning as JSON,
  and deleting that learning (receipts stay). `modelmancer route --stretch auto|on|off`.
- **OpenCode's own cost cross-checks ours.** Every 10 steps, once a session reaches $1, our cost is
  compared with the cost OpenCode reports, and scaled per provider where the two drift past 5%
  (`cost-checks.json`), as the plugin keeps in line with Claude Code's `/cost`.
- **Pricing as the plugin prices.** OpenCode, Gemini CLI and the proxy price by the day and prompt
  size, and Claude's cache writes at 1.25x input, or 2x for one-hour writes (read from the response).
- **Your stated plan and limit estimates outside Claude Code.** `modelmancer plan` keeps your Claude
  plan (`plan.json`). With it and a pooled rate for the plan, the weekly limit is estimated from the
  last 7 days of Claude tasks in the tools' receipts: OpenCode's log line and `modelmancer route` give
  a pick's share of it and say when it may not fit, and stretch `auto` acts on it as on Claude Code's
  forecast. `modelmancer forecast` and `modelmancer learned` give `/mancer forecast` and `/mancer learned`.
- **The request range in OpenCode and the proxy.** Claude picks show the planner's request range
  beside the cost; receipts keep it and the range calibration learns it, as in Claude Code.
- **Gemini CLI's costs, estimated.** Its hooks see no token counts, so a request's usage is estimated
  from its text and the answer before it (about four characters a token). Such receipts are marked
  estimated; reports label their costs so, and they teach no range.
- **Lessons for a learner from OpenCode and the proxy.** A finished Claude task leaves a lesson in
  the plugin's shape in `lessons.jsonl` (hashed word features, never the words; the last 500), for
  ModelMancer Pro's learner. Helper picks take a learner's helper advice, and an OpenCode helper that
  writes code is raised by its parent task's risky files, as in Claude Code.
- **Corrections teach in OpenCode and the proxy.** A stronger or weaker model pinned mid-task, or
  `m:wrong` with a direction, teaches the vocabulary for Claude picks at once, and a reason after
  `m:bad` (too weak, too costly) when the task ends. A held commit's review is read back: its last
  REVIEW line is the verdict, kept in the receipt.
- **Rework is noticed outside Claude Code.** In on mode, a fix to a finished task's files soon after,
  or a check failing on a file a task changed in the last 3 days (in any of these tools,
  `recent.json`) that the current task did not change, counts once against that earlier task: as a
  failure for its model, effort and kind of work, and a bad outcome for its Claude start.
- **To-do lists size the task.** OpenCode's and Gemini CLI's to-do lists re-plan the pick as
  TodoWrite does in Claude Code; receipts keep the steps.
- **The fresh-session advice remembers across sessions** (`nudges.json`): its quiet hour and quiet
  week now hold from one session of a tool to the next.
- **`modelmancer route` keeps receipts.** Each pick goes to `route-receipts.jsonl` (the newest 500;
  never the task's words); `modelmancer receipt --tool route` shows them and `modelmancer week`
  counts them. A pick also names the models new in the tables.
- **The sharing question in the tools.** OpenCode, Gemini CLI and the proxy ask about community
  sharing once, after 15 finished tasks across them, and again only when the wording changed after a
  yes, as Claude Code asks. Your answer is still `modelmancer share on` or `off`.
- **Second opinion in OpenCode, Gemini CLI and the proxy.** Off by default, as in Claude Code: with
  `MODELMANCER_SECOND_OPINION=on` (OpenCode: `"secondOpinion": true`; the proxy: `--second-opinion`),
  a new task the rules are unsure of is classified by the provider's small model before the pick.
  Care only goes up; 15 a conversation, 2.5 seconds, any failure keeps the rules' answer. OpenCode and
  Gemini CLI use the provider's key from the environment (no key, no call); the proxy asks where the
  tool's request goes, with its headers.
- **Helper picks in the proxy.** A request marked `x-modelmancer-parent: <parent session id>` gets a
  helper's pick, counted to the parent's task; the header is not passed on. Unmarked helpers are not
  guessed.
- **An add-on's verdict in `modelmancer verdict`.** `modelmancer verdict <model> [vs <model>]` shows
  ModelMancer's verdict, then an add-on's (`setVerdict`): ModelMancer Pro's, from your benchmark,
  pooled benchmarks and your tasks.
- **The same logic in every tool.** docs/PARITY.md says, for each Claude Code feature, what OpenCode,
  Gemini CLI, the proxy and `modelmancer route` do; CI fails when Claude Code gains logic no row claims.
- **Claude picks learn in OpenCode, the proxy and `modelmancer route`.** A task that went badly (or
  well, repeatedly) moves the start for that kind of work in that repository, with Claude Code's own
  rules (core/learn.ts), kept in `~/.modelmancer/learned.json`. Other providers keep learning per model
  and effort.
- **`modelmancer route` gives Claude Code's risk reminders and takes an add-on's team rules.** The
  text and JSON output carry the reminders for a migration, security-sensitive code, money logic or
  infrastructure; team rules from `MODELMANCER_ADDON` reach its planner as in Claude Code.
- **Stretch mode in OpenCode, Gemini CLI and the proxy.** Turned on (`"stretch": "on"`,
  `MODELMANCER_STRETCH=on`, `--stretch on`), routine work starts one step cheaper, exactly as in
  Claude Code: never debugging, security, architecture, reasoning or risky work. Said once per
  conversation, and marked in the task's receipt.
- **The proxy notices when another model answered, as Claude Code does.** That model is not picked
  again in the conversation, and after two the proxy only observes it, rather than fight a gateway
  or setting that chooses the model. Usage is priced at the model that answered.
- **Gemini CLI shows ModelMancer on your screen.** The pick at each new task (as Claude Code's status
  line) and its notes (as its toasts, within the same limits) go to Gemini CLI's `systemMessage`,
  not only the log. `MODELMANCER_STATUS_COST`, `MODELMANCER_STATUS_LINE`, `MODELMANCER_NOTES`.
- **Learning from an add-on, in every tool.** Besides team rules, an add-on (`MODELMANCER_ADDON`) can
  now hand OpenCode, Gemini CLI, the proxy and `modelmancer route` what ModelMancer Pro gives Claude
  Code: your other machines' learning (`setPeers`), a learner's advice (`setAdvice`) and fresher
  community defaults (`setDefaults`). Checked as Claude Code checks them, kept in memory only, and
  applied as there.
- **Reports for OpenCode, Gemini CLI and the proxy.** `modelmancer week` gives Claude Code's weekly
  report from their receipts (`--tool` for one), `modelmancer receipt [<n>]` their last tasks, and
  each tool gives the weekly note once a week at its first session. Receipts now price "your own
  setting" on the model the tool itself asked for, as Claude Code prices the person's setting.
- **Gemini CLI: advice on a long conversation.** Its hooks see no token counts, so the conversation
  is sized from each request's text (about four characters a token); the plugin's fresh-session and
  context advice then apply as in Claude Code.
- **The observe-mode note in OpenCode and Gemini CLI, as in Claude Code.** Observing by default, they
  count each task against the model the tool asked for; after ten where the pick would have differed,
  one note says so and how to switch on (at most once a day, three times in all; never when you set the
  mode yourself). Counts only, in `~/.modelmancer/observe.json`.
- **New models and `modelmancer verdict`.** When ModelMancer's tables gain a model, OpenCode (its log),
  Gemini CLI (your screen) and the proxy (its log) say so once, in Claude Code's words.
  `modelmancer verdict [<model id>]` judges it from the results recorded on this computer, as
  `/mancer verdict` does in Claude Code. The list of models seen is `~/.modelmancer/models.json`.
- **Review before a risky commit in OpenCode and Gemini CLI, as in Claude Code.** A `git commit` or
  `git push` whose staged files need a review is held once per diff, on the plugin's own rules. In
  OpenCode the next subagent is the reviewer, on ModelMancer's reviewer model; in Gemini CLI, whose
  helpers cannot get a model, the main model reviews it on that model until the next commit goes
  through. `commitReview` option / `MODELMANCER_COMMIT_REVIEW`.
- **Fixed:** in OpenCode, the notes of a message on a model you picked yourself were logged twice.
- **Cost estimates in OpenCode and the proxy learn as in Claude Code.** After each finished task (on
  mode), the plugin's range calibration compares what it used with the range shown when it began, per
  kind of work and size, so the typical figure becomes the middle and the high one the 80% mark. Kept
  per tool and provider in `~/.modelmancer/ranges.json`. A receipt's predicted cost is now the range
  shown at the start, as in the plugin's receipts.
- **Advice on a long conversation in OpenCode and the proxy, as in Claude Code.** At a new task in a
  conversation of 150k tokens or more, a task that looks unrelated to the last one gets the plugin's
  suggestion to start it fresh, with what that saves per request; from 180k tokens, how to keep the
  conversation smaller. It is in the log, with OpenCode's own commands. Gemini CLI's hooks get no
  token counts, so there it comes only through the proxy route. A message's notes are now logged
  when the message arrives, not at the next tool.
- **Gemini CLI picks are made at the level it runs.** Gemini CLI keeps its own thinking level
  (HIGH), so each model is now weighed at HIGH: where a task needs more than a model reaches at HIGH,
  a stronger model is picked instead of a level the CLI would not use. The need itself is the task's
  own again: before, HIGH was passed as your minimum effort and raised it.
- **OpenCode helpers are briefed as in Claude Code.** A helper's brief is checked (what a build or
  review brief lacks is noted in the log) and, in on mode, ends with the plugin's request for a short
  report, so less of the helper's output lands in the main conversation.
- **Effort follows each message in OpenCode and the proxy, as in Claude Code.** The plugin reads
  every message of a task on its own task: a plan runs one effort level higher until you approve it,
  a progress question ("any update?") runs low, and the pace moves effort one step for that message
  (quick short replies lower, a long message after a pause higher). Risky work keeps its floor.
  Gemini CLI keeps its own thinking level, so only its model can change.
- **The estimate is shown.** The log line of a pick in OpenCode and Gemini CLI, and the proxy's
  `x-modelmancer` header, end with the task's estimate at the provider's list prices, as the plugin
  works it out (for example `about $0.15-$0.50 at list prices`).
- **The plugin's notes for the model now reach OpenCode and Gemini CLI.** Risk reminders (a
  migration, security-sensitive code, money logic, infrastructure, the repository's own checklist)
  go beside the message that starts a task and beside a tool's result when a risky file is first
  changed. OpenCode also gets the split suggestion and the read-streak and huge-output nudges (Gemini
  CLI does not: its helpers cannot get a model of their own). In OpenCode the starting text is added
  to the same message on every request of the task, so the provider's prompt cache keeps working, and
  the stored conversation is not changed. Off with `reminders: false` / `MODELMANCER_REMINDERS=off`;
  split suggestions and nudges follow the delegation setting.
- **Changed files and failing checks are handled as in Claude Code, in OpenCode and Gemini CLI.** The
  adapters keep the plugin's own task (without the person's words: its text and split suggestion
  are dropped, the vocabulary's reading kept as a number) and run the plugin's own handlers on it,
  then re-plan with its planner (cli/route.ts `replan`):
  - a file in a migration, money logic, auth code, a secrets file or infrastructure (the built-in
    paths), a path `.modelmancer.json` or an add-on marks, or twelve changed files raise the model and
    effort for the rest of the task;
  - a failing check is retried, then gets more effort, then a model one role stronger than the one
    running (which also ends the team's model for the task); a check that passes and fails with
    nothing changed is treated as debugging; past two automatic steps the task is handed back to the
    person and counts as gone badly. The command's output is read to tell failures apart (a missing
    tool is no reason to step up) and never kept.
  The plugin's notes go to the log in the provider's terms. Gemini CLI can change the model only.
- OpenCode: the delegation policy, the same rules as in Claude Code in OpenCode's words, in the main session's system prompt on every request (`context` hook, on mode; subagents do not get it; `"delegation": false` or `MODELMANCER_DELEGATION=off` turns it off). Gemini CLI, the proxy and `modelmancer route` do not get it; docs/ARCHITECTURE.md says why for each.

## [0.5.4] - 2026-12-14

### Fixed
- Cache writes kept for an hour are priced at 2x input (they were priced as five-minute writes, 1.25x). Claude Code reports the split per response; on one person's last 14 days this made totals 3% low.
- The share of the weekly limit a task used was measured from how far the limit moved while it ran. That counts every other session running at the same time (in one person's data, two or more sessions were spending in 65% of active 10-minute windows), and since the limit moves in whole points, tasks that moved it 0 points were dropped while those that crossed a point were kept. The learned rate came out about 4 times too high, so the fit check warned too often. The rate is now measured over all sessions (below); the old per-task rate data is dropped on load (requests and dollars are kept).

### Added
- A spend log on this computer (`core/ledger.ts`, in the plugin store, never uploaded): every Claude Code session and helper agent adds its spend at API prices beside the limit readings. The limit rate is the points that moved divided by the dollars spent over the same stretches, pooled; stretches where the limit moved with nothing spent here (claude.ai, another computer) are counted as other use and left out. Fable and other models get their own rate once enough stretches were spent almost all on them. A task's share of the weekly limit is its cost (helpers included) times the rate; receipts carry it as `percentUsed`.
- Pace forecast: readings of every session are pooled, and the weekly pace is measured per active hour and spread over the share of hours you are usually active, so a busy afternoon is not assumed to go on overnight.
- Range calibration: after every real task the typical and the high estimate are nudged, per kind of work and size, until about half of tasks cost more than the typical figure and one in five more than the high one. A learner's own correction (ModelMancer Pro) is used instead where it has one.
- Cross-check with Claude Code's own cost estimate (`/cost`): when they differ by more than 5% over three sessions or more, ModelMancer's dollar figures are scaled to match (within 0.67x to 1.5x), and the log says so.
- `/mancer fit` shows how the last 30 estimates did against their targets, the measured limit rate (per model where known), and how much limit use came from elsewhere.
- `/mancer plan`: state your subscription plan (Pro, Max 5x, Max 20x, Team standard or premium seat, Enterprise, API). Claude Code does not tell plugins the plan or seat. Your own limit rate is measured whatever the plan; until it is, a release's rate pooled across installs on your plan is the starting point, and `/mancer fit` says so.
- Community sharing (format 3, with the same consent): `est`, per model tier or other provider, kind of work and size, how many real tasks came in below, inside or above the estimate shown (cost and requests) and how many requests they took (7 bands); and `lim`, the measured limit rate as a 25%-wide band (weekly per model and for all models, five-hour), moved by noise, with the stated plan or `unknown`. Never a pooled starting rate. History replays carry request bands only, from every task that was not a short turn. The command line sends `est` for the other tools' own tasks.
- The community service accepts `est` and `lim` with strict checks, pools them into the weekly research totals (kept from 10 installs, `pub` from 30), and into the defaults as starting request guesses per model, kind of work and size, and limit rates per plan and model, each from 30 installs; how estimates did is summed for the owner's mail. Request guesses are used until a person has 3 tasks of a size. No migration.

## [0.5.3] - 2026-12-13

### Added
- Deletion on request: the community service's owner-only `POST /v1/admin/forget {"install": "<id>"}` (the admin secret, compared in constant time) deletes every raw contribution of one install, live and history, and answers `{"deleted": n}`. Only a lowercase UUID is accepted; only the count is logged. The pooled weekly totals stay (anonymous sums that cannot be split). No migration.
- `/mancer share` and `modelmancer share` show the install id, read-only, for deletion requests (not in the preview's explanation; `share reset` still replaces it). `docs/PRIVACY.md` says how to ask.

## [0.5.2] - 2026-12-13

### Added
- Community sharing from `modelmancer route`, which is how Antigravity CLI and Kiro CLI use ModelMancer. After `modelmancer share on`, its background process also sends the weekly counts, with the same consent, format, caps, noise and week claim as the other command-line senders, so a week is sent once per install. The process starts only when the version check or the week's share is due; the command never waits.
- Route picks: while command-line sharing is on, `modelmancer route` counts each pick (the `--tool` label, the model and effort, the kind of work) per UTC day in `~/.modelmancer/route-picks.json` (owner only, kept 8 days). No file without `share on`; never task text, paths or repository names. The weekly contribution carries the last 7 days as the optional format 3 field `picks`, each count capped at 30 and noised, zeros left out, at most 100 cells, dropped first when a body is too large. `modelmancer share preview` shows them. Picks never feed the community defaults or calibration.
- The community service accepts `picks` with strict checks (fixed tools, known model keys and categories, counts above 0 up to 30, at most 100 cells, live format 3 only) and pools them into the weekly research totals from 10 installs, `pub` from 30. No migration.

### Changed
- The route's background script is now `cli/background.mjs` (it runs the version check and the weekly share).

## [0.5.1] - 2026-12-13

### Added
- `modelmancer route`, which is how Antigravity CLI and Kiro CLI use ModelMancer, now runs the daily version check too, so their free installs are counted. It starts the check in a separate process (`cli/versioncheck.mjs`), so the command and your prompt never wait; it shares the other command-line tools' memory and off switch (`MODELMANCER_VERSION_CHECK=off`). A newer version is noted once in `~/.modelmancer/cli.log`.
- A type check for `core/`, `adapters/`, `cli/` and `proxy/` (`scripts/typecheck.mjs`, `tsconfig.check.json`), run in CI with pinned TypeScript and Node types.

### Fixed
- The type warning `claude plugin validate` showed for `tests/gemini-cli.test.ts`.

## [0.5.0] - 2026-12-13

### Added
- The daily version check now also runs from OpenCode, Gemini CLI and the proxy, so free installs that never open Claude Code are counted. It sends the same thing as the plugin's check: the version number and whether this is the first check of the week and month, nothing else. Once a day between these tools (memory in `~/.modelmancer/version-check.json`); a newer version is noted once in the tool's log. Off with `MODELMANCER_VERSION_CHECK=off`, `DO_NOT_TRACK=1`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` or `MODELMANCER_MODE=off`; never in CI.
- `modelmancer version` shows the version and the check's state; `modelmancer --version` prints only the number.
- The team's model per kind of work (`modelFor` in team rules) now applies in OpenCode, Gemini CLI and the proxy, with the same rules as in Claude Code. It uses the entry for the maker of the provider the tool runs. Never for security, debugging, architecture, analysis or coordinating agents. Only a model in the provider's table that the tool offers; Fable only where your plan includes it. Your `m:` choice, your floor setting and a model you pick yourself come first. Path rules, effort floors and risky work still raise it. A test run that fails twice in a row ends it for the task and steps up to a stronger model. Receipts and outcome records name it. Helpers keep their own pick.
- `modelmancer route --format json` says `"risky": true` for risky tasks.
- Community sharing from the command line, for people who use OpenCode, Gemini CLI or the proxy. Off unless you turn it on: `modelmancer share` shows the consent text (version 2) and the exact data, `modelmancer share on` agrees to the current wording, `modelmancer share off` stops it, `modelmancer share preview` prints the exact data. A yes to an older wording does not count. It sends the same format 3, caps and noise as the plugin, from `~/.modelmancer/outcomes.json` and the adapters' receipts, per provider cell and per tool; labels and numbers only. At most once per ISO week: when OpenCode starts, when a Gemini CLI session ends, or from the proxy. Network failures are silent and tried again the next week.
- One install per machine: `~/.modelmancer/community.json` holds the install id and who sent each week. The Claude Code plugin and the command line share the id (whichever runs first creates it, the other adopts it; the plugin's existing id is kept) and skip a week the other has sent.

### Changed
- `modelmancer version` and the counts the command line shares now carry the plugin's release number (the command said 0.1.0 before); one constant, `core/release.ts`, checked against `plugin.json` by the adapters self-test.
- The adapters record the tool with each outcome in `~/.modelmancer/outcomes.json` (`modelmancer record --tool` too), so per-tool cells count it.
- The proxy's default receipts file follows `MODELMANCER_HOME` like the other files.
- Antigravity CLI: `--format config` writes the model by its documented label, as agy's settings.json saves it ("Gemini 4 Carbon"; Neon with its level, "Gemini 4 Neon (Extra)" for xhigh). A model without a documented label keeps its id. Claude models stay out: agy documents only their labels, no ids for the command line.

## [0.4.0] - 2026-12-13

### Added
- Community contribution format 3 (opt-in, as before): each cell may also carry how many tasks fell in each size band (`tok`: under 10k, 10k to 50k, 50k to 200k, 200k to 1M, over 1M tokens, helper agents included; `min`: under 2, 2 to 10, 10 to 30, 30 to 90, over 90 minutes), how many ended with checks passing or failing (`chk`), in a commit (`com`), with that commit undone within 7 days (`undo`), or on a pick the explore setting swapped (`exp`). Capped and noised like the other counts; `/mancer share preview` shows them and says what each means. The service accepts only these keys and refuses anything else; formats 1 and 2 still work.
- The 7-day undo check is local: a task's commit hash stays in its local receipt only; 7 to 14 days later, when a session starts, ModelMancer asks your local git history whether the commit is still on a branch or was reverted, and sends only a count. If git cannot answer, nothing is counted; hashes are dropped after 14 days.
- Consent versions: the sharing question has a version (now 2, with research, published reports and datasets, and paid insights from pooled totals of 30 or more installs named). The version you agreed to is stored and sent with each contribution. A yes to the older wording is asked again once, and nothing is uploaded until you say yes again (`/mancer share on`).
- Community service: weekly totals of every cell that 10 or more installs contributed to are kept for research (`weekly_totals`, migration `0003`; published only from 30 installs); raw contributions are still deleted after 26 weeks. Contributions marked `source: "history"` (one past week, within the last 12 full weeks) are kept apart and never move the live defaults (migration `0004`). New owner-only routes `GET /v1/weekly` and `GET /v1/stats`.
- Pooled provider cells carry the typical task size (25th, 50th, 75th percentile band) where 30 or more installs sent bands.
- `/mancer replay [all] [days]`: reads your past Claude Code conversations on this machine (this project by default, or all; the last 30 days, at most 90), runs each request you typed through the same picker with your settings and team rules, and shows per kind of work what ran, what it would have picked, the estimated cost of both from the logged tokens at API prices, and on how many tasks it would have given more care. Local only: only when you run it, nothing sent or stored, no prompt text kept. At most 200 conversations and 50 MB per run, newest first; unreadable lines are skipped and counted; effort is unknown where the logs do not record it. Its parser (`core/replay.ts` `replayTasks`) gives one record per task with its week and kind of work, for a later history summary.
- Explore (`explore` setting, off by default): in on mode, about one task in ten starts on a neighbouring pick the rules rate equally fine (it reaches the quality target and costs within 10% of the cheapest option that does; the same model one effort step away, or the next model at the same effort), so shared results do not only confirm the rules. Never for security, debugging, architecture, reasoning or orchestration work, risky requests or files, unsure readings, pinned picks or the team's model; never above the cost of your own setting, below your model or explicitly higher effort, or below an effort floor or team rule. A failing check escalates as usual and ends the swap. The status line shows `· explore`; receipts and lessons carry `explored`. Explored good outcomes count half towards a cheaper start; a bad one counts like any other.
- `/mancer replay share preview` and `send` (DATA-7): share a one-time summary of your past weeks, only when you type it, never automatic. It needs your yes to community sharing at the current wording (otherwise it says so and stops). `preview` shows the exact bodies (one per week, at most the last 12 full weeks, format 3, `source: "history"`) and a plain summary of weeks, tasks and the tasks skipped and why (short, effort not recorded, model not in the tables, no outcome); `send` posts exactly those and records the week labels sent, so they are not sent twice without `--again`. Same fixed labels, caps and noise as the weekly counts; the codebase bucket only for the current project; no text, paths, names or hashes. After a plain `/mancer replay` one line says the summary can be shared.
- Format 3 cells carry `wk` (`{ n, good, bad }`): the true weekly counts, for tasks that ended in the same 7 days as the other evidence, capped and noised like it. The cell's own `n`, `good` and `bad` stay the running counts for the live defaults. The community service's weekly totals take `n`, `good` and `bad` from `wk` only and leave out contributions of older formats and cells without `wk`.
- `MancerReceipt` in the types lists `helperTokens`, `checksAtEnd`, `committed`, `shift`, `undone` and `settledAt` (never commit hashes).

### Changed
- The community question is asked only in interactive sessions (a question nobody saw no longer counts as asked).
- `$.mancer.receipts` leaves out commit hashes.

## [0.3.1] - 2026-12-13

### Added
- The team's model per kind of work (`modelFor` in team rules, optional): a team admin can adopt a model from the team's verdict on a new model, such as coding on a cheaper Sonnet. Where it applies it replaces ModelMancer's own model for that kind of work, with the exact model id on the Anthropic API. Never for security, debugging, architecture, analysis or coordinating agents (a policy that names one is refused whole); path rules, effort floors and risky files still raise it; a check that keeps failing steps up to a stronger model; the person's own `m:` choice comes first; the receipt names the model. 0.3.0 and older refuse a policy with it, so ModelMancer Pro hands them the other rules alone. The other tools' adapters accept it and do not apply it yet.

## [0.3.0] - 2026-12-13

### Added
- Each provider has its own picking logic, written out in plain words (`rule`): its own models, effort scale, prices (including the ones that change by date, like Gemini 3.8 Flash on 1 Jan 2027, or by prompt size), measured token use per effort, and strengths per kind of work from one independent benchmark each (FrontierCode-AA, Terminal-Bench 4.1, AA-LCR, GDPval-AA, HLE-Diamond, AutomationBench-AA; read, research and architecture: unknown). A model is never credited above the strongest Claude model it matches on that kind of work's benchmark. Facts checked 2026-12-13, with sources in docs/PROVIDERS.md.
- Each provider learns from its own results only, per model, effort and kind of work, and per coding tool and codebase type (main language, size bucket, tests yes/no). Thin cells fall back (this tool and codebase type → this tool → the provider → published scores → not picked until it proves itself), and every pick says how sure it is (high, medium, low, none, with a 90% range).
- Receipts and lessons record the exact model and the codebase type; lessons also the effort and the tool.
- New-model notice: one note when a new model appears in the tables; `/mancer verdict [model]` says per kind of work whether your own results on this machine favour switching, keeping, or give no verdict yet.
- Community contribution format 2 (opt-in, as before): outcome counts also split by tool and by tool and codebase type (`slices`, at most 100 cells, the whole kept under 30 KB). Published only per cell with 30 installs, under a published parent, and only when the installs left out of the finer cells number none or 30 or more. An older service ignores them. The free plugin ships the per-provider and per-tool cells; cells cut by codebase type go only into the approved defaults ModelMancer Pro reads (`shippedDefaults`).
- docs/API-DESIGN.md: a design (not built) for a "which model fits" service that returns pooled, thresholded counts only.
- Daily version check (`versionCheck` setting, on by default; `/mancer version`): at most once a UTC day, when an interactive session starts, ModelMancer asks api.modelmancer.dev for the latest version and tells you once when a newer one is out. It sends only `{"version","week","month"}`: its version and whether this is the first check of the ISO week and of the month, so active installs can be counted without any id. Never in headless runs or with ModelMancer off; off with `DO_NOT_TRACK=1` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. The session never waits on it (5-second limit); failures are silent and retried at the next session.

### Changed
- New published scores (Artificial Analysis, 2026-12-13) change some picks for other providers: GPT-6.2 Sol gets no writing credit, Gemini 4 Carbon is credited like Haiku for coding work, and Gemini 3.8 Flash now has an index but no coding credit.

## [0.2.0] - 2026-12-12

### Added
- Stretch mode (`stretch` setting, `/mancer stretch [on|off|auto]`): on a subscription, when the five-hour or weekly limit is 85% used or more and would run out before it resets (or usage credits are in use), routine work starts one step cheaper. Never for security, debugging, architecture, reasoning, orchestration or risky work, never below the lowest level, and not where a learner or the community found it goes wrong too often. Announced once per session. Evidence goes to the level the task ran at; a stretched task never seeds its start.
- Fresh-session nudge: in a conversation of 150k tokens or more, a new task that looks unrelated to the last one (no shared folder or file name) gets a note with what a fresh session would save, and `/mancer handoff`. At most once an hour; it replaces the general context tip; three passed over in a row make it quiet for a week.
- Review before commit, wider: besides risky files, commits of work done at a cheaper setting than usual, or of 8 files or more, are held once for review (in `risky` mode). The reviewer ends with `REVIEW: CLEAN` or `REVIEW: ISSUES`: issues count as an objection to the task, a clean review backs a commit fully. A learner can say a folder always needs a review, or never does (risky files are always reviewed).
- 👍/👎: a small row above the prompt after a task that changed files or took 8+ requests (`feedback` setting), then an optional fixed reason. Never while Claude works; gone at the next message; after three passed over in a row, only every fifth task. `m:good` and `m:bad` with an optional reason (`too weak`, `cost too much`, `misunderstood`, `broke something`, `quality`, `value`) do the same from the prompt. The person's verdict decides the outcome; "cost more than needed" counts as a good result and teaches the vocabulary to go cheaper, "quality too low" to go higher.
- Weekly report: `/mancer week` (this machine, this week and last: cost against your own setting, where more care was chosen and where it was cheaper, outcomes including problems found later and your ratings, where tokens went, one tip). The first session of a week shows a one-line summary of last week.
- Receipts and lessons record stretch mode, the review verdict, the person's 👍/👎 with its fixed reason, and the outcome ModelMancer had guessed.
- Community learning (opt-in, as before) can carry feature counts: stretch outcomes per kind of work, review verdicts per trigger, 👍/👎 against the guessed outcome, the fixed reasons per kind of work, nudges shown and followed. Capped and noised like the other cells; only fixed labels. The pool marks kinds of work where stretch went wrong too often (`stretchUnsafe`) and lists insights in the maintainer's weekly email, without changing its hash.
- Advice gains `stretch` (per kind of work) and `review` (per folder), validated like the rest.
- Observe mode says how to switch on: after 10 watched tasks (short turns not counted) where its pick would have differed from your setting, one note at a new task says for how many it would have picked a lighter setting or more care, that `/mancer on` tries it in the session, and that `mode` set to `on` in `/config` keeps it. Once a day at most, three times in all; never after you choose observe or off yourself, never when the setting is `on`. Only its own counts, no money or percentages. `/mancer on` now says how to keep it on.
- Team rules from a dashboard: `$.mancer.setTeamRules({ rules })` (`core/policy.ts`) takes per-path floors (at least a model and effort, review before commit, a higher risk) and an effort floor per kind of work, on top of `.modelmancer.json`. They only add care: a review rule holds a commit even where `commitReview` is off; a Fable floor applies only where the plan includes Fable (otherwise Opus). Refused whole when malformed (unknown keys, `..`, over 50 rules); kept in memory, never stored.

## [0.1.1 and 0.1.2]

### Added
- Similar-tasks estimate (`core/similar.ts`): with at least five finished tasks of the same kind of work and provider from the last 90 days, the fit check blends the work estimate with what the most similar ones cost ("from 6 similar past tasks"), before any advice correction. It uses only numbers and labels on receipts, never prompt text.
- Community learning goes live: the service runs at `community.modelmancer.dev`, and installs that opted in send their weekly counts there.
- Splitting before work starts (`core/split.ts`): at each new task, parts a helper agent can do more cheaply (a wide search, a long run of commands) are suggested for helpers, after a cost check (at least 25% cheaper for that part) and never for small tasks, small edits, chained edits or parts that need the conversation so far. In on mode the suggestion goes beside the prompt; observe mode only logs it.
- Nudges during a task: once each per task, after a long run of read-only steps or a huge command output in the main conversation (Opus or Fable), a short note beside the tool result suggests a helper agent for more of that work.
- Helper agents count towards their task: what they cost (receipts show it), and how their work was judged (failed, objected to right after, or redone by the main conversation).
- Rework detection: the same files fixed again soon after a task, in a task that sounds like a fix, mark the earlier task as gone wrong.
- Problems found later count: for 3 days (on this machine only, never uploaded), finished tasks keep the paths of the files they changed. A later task in the same repository, also in a later session, that sounds like a fix and touches those files, or a failing check whose output names one of them (when the current task did not change it), marks the most recent such task as gone wrong, once. Its start level counts it as a bad result too.
- Approvals count: "yes", "ok, do it" and similar replies to a plan or an answer make a task's result good, unless something was objected to or the checks ended failing.
- Untested commits weigh half: a good result backed only by a commit (no check run, no word from the person) counts half when learning a cheaper start; results backed by tests, praise or approval count fully. Receipts and lessons mark such results `weak`, and ModelMancer Pro weighs them the same way.
- Lessons and advice (`core/advice.ts`): each finished task leaves a lesson (numbers, labels, folder names, hashed words; never prompt text) that a learner such as ModelMancer Pro reads through `$.mancer.lessons`. A learner hands back advice through `$.mancer.setAdvice`: start levels per size, helper levels, escalation steps, where splitting pays, estimate corrections, folders that need care, kinds of work. ModelMancer validates advice whole and applies it only within its safety floors. `/mancer learned` shows the advice's reasons; `/mancer forget` clears lessons and advice too.
- OpenAI defaults to GPT-6.2 Sol, the balanced coding model, at the engine's effort. GPT-6.3 Astra is kept for security work and tasks at xhigh or above; recorded failures move work up on their own.
- Each task now records how it was paid for: the plan's included usage, usage credits (past a limit, or Fable on plans that sell it as credits) or API and cloud billing. `/mancer` receipts show it.
- The mid-session proxy starts in help mode (`on`): it applies its picks. `--observe` only reports them.
- `cli/`: the engine as a command for other coding tools (`route`), with text, JSON, Claude Code flag and environment output.
- `cli/`: `--provider openai` picks GPT-6 Luna, Sol or Astra by the same decision and prints Codex flags (`-m <id> -c model_reasoning_effort=<level>`); `docs/PROVIDERS.md` maps other providers and coding tools.
- Receipts record the provider that served each task.
- `TRADEMARKS.md`: the code is MIT; the name is not licensed for forks or products.
- Brand: the crow-on-steps logo (`assets/logo-mark.svg`, dark and one-colour versions, app icon and favicon), colour tokens (`assets/tokens.css`) and `docs/BRAND.md`.
- Community service: an optional read-only secret for the pooled defaults.
- Community service: a weekly check emails the owner once per suggested change to the shipped defaults, under the existing thresholds; `GET /v1/proposal` (admin) returns it as JSON.
- Community contributions now include provider outcomes (opt-in, as before): the plugin's receipts with a known outcome and the counts saved by `modelmancer record`, capped and noised like the other cells. `/mancer share preview` shows them.
- `statusCost` setting (off by default): adds the task's estimated cost to the status line (`· ~$0.40`), only when the engine has an estimate for the task.
- Per-provider calibration (`core/providers.ts`): model tables for Anthropic, OpenAI (GPT-6 Luna, Terra, Sol, Astra), Google Gemini 4, xAI Grok 4.7, Mistral Large 4, DeepSeek Flash and V4 Pro, and Qwen4-Max, with prices, effort values and quality priors from published scores (sources dated 2026-12-12 in `docs/PROVIDERS.md`; "not found" where a vendor publishes nothing). The pick for another provider is computed from its own table: the cheapest model and effort expected to reach the quality the task needs, quality first.
- Learning per provider: outcome counts (success, escalation, failure) per model, effort and kind of work update the priors with a Beta-binomial posterior, past the same minimum samples as the start learning; `modelmancer record` records them locally (`~/.modelmancer/outcomes.json`), and the plugin's receipts map to the same counts for Anthropic.
- Community contributions may carry the same counts per provider, model and effort (optional field, schema unchanged, keys limited to the tables, at most 150 cells); the service pools them for cells with enough installs.
- `cli/`: `--tool agy|copilot|aider|cline|kiro|opencode` (and `codex`, `claude`) prints the documented flags, environment variables (`--format env`) or settings file (`--format config`) to start each tool with the pick; `--provider google|xai|mistral|deepseek|qwen`.
- `proxy/`: a local proxy (127.0.0.1 only) that changes model and effort per task mid-session for tools with a configurable API base URL (Codex, Aider, Copilot BYOK, Cline), over the OpenAI Chat Completions, Responses and Anthropic Messages APIs, with your own key; `docs/MIDSESSION.md` covers setup and each tool's native options.

### Changed
- Short turns (under 8 requests, `SHORT_TURN_REQUESTS` in `core/estimate.ts`) keep their receipt, marked `short`, but no longer feed learning: not the estimate calibration (requests per size and step, limit rate), not the similar-task neighbours, not the learned start level, not provider outcomes. Their lesson carries `short: true`. Older stored receipts are judged by their request count when loaded.
- The decision log merges identical consecutive `step` lines with a count (`/mancer log` shows `(×n)`) and caps step lines separately (100), so task and shift lines are no longer pushed out. The whole log stays capped at 300.
- Every receipt records the helper agents' cost (`helperUsd`, 0 when none) and the request and weekly-limit estimates made when the task began (`predictedRequests`, `predictedPercent`, beside `predictedUsd`), so estimate accuracy and helper spend can be judged later. Numbers only.
- The status line speaks of the current request only (`this request: Opus high · security`, or `this request: your setting`), since the app's model picker beside it keeps showing the person's own setting.
- The status line is shorter: just the pick and its reasons, `Opus high · data migration`. The "ModelMancer ·" prefix is gone, because Claude Code already labels the line with the plugin name. Observe and off are unchanged.
- Small edits to documentation (a typo in the README heading, a one-line rewording, renaming a heading) are routed as small edits instead of writing: on an Opus floor, Opus low instead of Opus medium. Writing a document, a business case or release notes routes as before; safety-floor categories are unchanged (MM-22).
- Rewriting a document ("rewrite the README") routes as writing instead of long multi-agent work; rewriting code still routes as before.
- CI pins its GitHub Actions to exact commits; Dependabot proposes updates. CI also runs the command on Node.
- `--provider openai` no longer copies the Claude tier's role (Haiku → Luna, Sonnet → Sol, Opus → Astra): the OpenAI pick is computed from OpenAI's table, so efforts can differ (hard debugging: Astra xhigh instead of Astra high) and reading and writing go to Sol. The estimate uses the reference-request cost ratio instead of the output-price ratio.
- The command loads the engine with `module.registerHooks` (no deprecation warning on Node 26); tested end to end on Node 26.15.

### Fixed
- Sessions open at the same time no longer overwrite each other's learning and receipts: a save re-reads the store and replays the session's own changes on top (with compare-and-set where Claude Code supports it). Found in live use: a learned lower start for coding was lost to another session's save.
- The delegation policy reaches the model when another plugin also answers `prompt.compose`: ModelMancer's section is added once (a duplicate id made the engine skip its hook), and if a plugin above leaves it out, it is sent once with the prompt instead (MM-23).
- Risk reminders are attached to the prompt on the way down; before, they were added after the prompt had entered and never reached the model.

## [0.1.0] - unreleased

### Added
- Per-task model and effort selection across 13 kinds of work, with evidence-based ladders.
- A cost planner that includes the prompt-cache cost of switching models.
- Helper-agent model selection and a delegation policy.
- File-risk routing and team rules (`.modelmancer.json`).
- Failure-aware escalation: at most two automatic steps, then it asks.
- Risk reminders and a review before risky commits.
- Receipts, a usage forecast and a fit check that predicts the work rather than counting the prompt: task size from the words, the repository's blast radius and Claude's own plan; a per-turn cost model including context size; a limit rate learned from the person's own readings; correction during the task.
- Self-learning per repository and kind of work, with safety floors and decay.
- Confidence scoring, and an optional second-opinion classifier (off by default).
- Opt-in community learning with on-device noise, robust aggregation and the community service.
- `/clear` handling; stepping back when another tool sets the model; rationed notices.
- `$.mancer` interface for other plugins.
