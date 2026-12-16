// ModelMancer for OpenCode: the plugin OpenCode loads. It picks the model and effort (variant) for
// every task in the session, from the provider the session uses (Anthropic, OpenAI, Google, xAI,
// Mistral, DeepSeek), and for helper (subagent) sessions from their brief. Observe by default:
// it reports picks in ~/.modelmancer/opencode.log and changes nothing until "mode" is "on".
//
// Install: see adapters/opencode/README.md (one file in ~/.config/opencode/plugins/ that points here).
// Logic: adapters/opencode/adapter.ts. Prompt text is never stored or sent. What is sent: the daily
// version check (adapters/versioncheck.ts: the version number only; off with MODELMANCER_VERSION_CHECK=off)
// and, only after `modelmancer share on`, weekly counts (adapters/share.ts).
//
// The default export is the V2 plugin shape: { id, setup(ctx) } (Plugin.define in @opencode/plugin
// returns its argument unchanged, so the package is not needed).

const ID = 'modelmancer'

async function load(): Promise<{ adapter: any; store: any; addon: any; share: any; check: any; opinion: any }> {
  // Node does not resolve extension-less TypeScript imports, and Node 22 keeps a failed import
  // failed: so on Node the resolver the command uses goes in before the first import (as in the
  // Gemini CLI hook). OpenCode's own runtime (Bun) resolves them itself.
  const g = globalThis as any
  if (!g.Bun && g.process?.versions?.node) {
    const mod: any = await import('node:module')
    const hooks: any = await import('../../cli/resolve.mjs')
    mod.registerHooks?.({ resolve: hooks.resolve, load: hooks.load })
  }
  return { adapter: await import('./adapter.ts'), store: await import('../store.ts'), addon: await import('../addon.ts'), share: await import('../share.ts'), check: await import('../versioncheck.ts'), opinion: await import('../opinion.ts') }
}

export default {
  id: ID,
  async setup(ctx: any) {
    try {
      const { adapter, store, addon, share, check, opinion } = await load()
      // Team rules from an add-on (adapters/addon.ts): MODELMANCER_ADDON, or another plugin in this
      // process through globalThis[Symbol.for('modelmancer.adapter')].setTeamRules. In memory only.
      const holder = addon.policyHolder({ shareAnswer: () => share.shareAnswer(store.shareIO()) })
      const api = holder.api('opencode')
      ;(globalThis as any)[Symbol.for('modelmancer.adapter')] = { setTeamRules: api.setTeamRules, setPeers: api.setPeers, setAdvice: api.setAdvice, setDefaults: api.setDefaults, setTeamAsks: api.setTeamAsks, shareAnswer: api.shareAnswer }
      const { appendFileSync, mkdirSync } = await import('node:fs')
      const { join } = await import('node:path')
      // The mode chosen with `modelmancer on|observe|off` counts where MODELMANCER_MODE is not set (the plugin's own option still wins).
      const env = store.withSavedMode((globalThis as any).process?.env ?? {})
      const dir = ctx?.location?.directory ?? (globalThis as any).process?.cwd?.() ?? '.'
      const log = (line: string) => {
        try {
          mkdirSync(store.home(), { recursive: true, mode: 0o700 })
          appendFileSync(join(store.home(), 'opencode.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
        } catch {
          // no log then
        }
      }
      // A shared file written without its lock is said here, not on OpenCode's screen.
      store.storeNotes(log)
      // Notes for the screen: OpenCode's server side cannot show one, so they wait in opencode-notes.json for
      // the TUI part (adapters/opencode/tui.ts: toasts) or, without it, the command line (week, receipt).
      const notify = (line: string, ask = false) => store.addNote('opencode', line, Date.now(), ask)
      const startedAt = Date.now()
      // Loaded before the adapter starts, so a team that asks its members to share is known at the first session.
      await addon.loadAddon(env, holder, 'opencode', (s: string) => import(s))
      const a = adapter.createAdapter(ctx, {
        repo: store.repoFacts(dir),
        readOutcomes: () => store.readOutcomes(),
        readLearned: () => store.readLearned(),
        updateLearned: (f: any) => store.updateLearned(f),
        readRanges: (provider: string) => store.readRanges(`opencode|${provider}`),
        stagedFiles: (d: string) => store.stagedFiles(d),
        seenModels: () => store.readSeenModels(),
        keepSeenModels: (m: any) => store.writeSeenModels(m),
        receipts: (from: number) => store.readReceipts('opencode', from),
        notedWeek: () => store.readNotedWeek('opencode'),
        noteWeek: (w: string) => store.writeNotedWeek('opencode', w),
        watch: () => store.readWatch('opencode'),
        updateWatch: (f: any) => store.updateWatch('opencode', f),
        updateRanges: (provider: string, f: any) => store.updateRanges(`opencode|${provider}`, f),
        costChecks: (provider: string) => store.readCostChecks(`opencode|${provider}`),
        updateCostChecks: (provider: string, f: any) => store.updateCostChecks(`opencode|${provider}`, f),
        writeLesson: (l: unknown) => store.writeLesson(l),
        recent: (repo: string) => store.readRecent(repo, Date.now()),
        shareQuestion: () => share.shareQuestion(store.shareIO(), { ...store.realFinished(Date.now()), sessionStart: startedAt, teamAsks: holder.teamAsks() }, Date.now()),
        notify,
        welcomed: () => store.readWelcomed('opencode'),
        markWelcomed: () => store.markWelcomed('opencode'),
        // The second opinion (off unless MODELMANCER_SECOND_OPINION=on): the provider's key from the environment, or no call.
        opinion: async (provider: string, ask: unknown) => {
          const auth = opinion.envAuth(provider, env)
          return auth ? { opinion: await opinion.askOpinion(provider, ask, auth, (globalThis as any).fetch) } : null
        },
        addRecent: (ref: unknown) => store.addRecent(ref, Date.now()),
        dropRecent: (ref: unknown) => store.dropRecent(ref, Date.now()),
        freshNudge: () => store.readFreshNudge('opencode'),
        keepFreshNudge: (m: unknown) => store.writeFreshNudge('opencode', m),
        writeRecord: (r: unknown) => store.writeRecord(r),
        writeReceipt: (r: unknown) => store.writeReceipt(r),
        log,
        now: () => Date.now(),
        env,
        policy: holder.get,
        learning: holder.learning,
        plan: () => store.readPlan(),
      })
      // Community sharing, only after `modelmancer share on`: at most once a week, never waited on, failures silent.
      void share.maybeShare(store.shareIO(), (url: string, init: any) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }), Date.now()).catch(() => {})
      // The daily version check (adapters/versioncheck.ts): the version number only, at most once a day; never waited on.
      void check.maybeCheckVersion(store.shareIO(), (url: string, init: any) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) }), Date.now(), env, (line: string) => {
        log(line)
        try {
          notify(line)
        } catch {
          // in the log at least
        }
      }).catch(() => {})
      return await a.setup()
    } catch {
      // ModelMancer never stops OpenCode from starting.
      return undefined
    }
  },
}
