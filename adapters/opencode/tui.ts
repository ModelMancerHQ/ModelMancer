// ModelMancer's notes on OpenCode's screen: the TUI part of the plugin, the entry OpenCode loads. The
// logic is in adapters/opencode/notes.ts; this file connects it to ~/.modelmancer (adapters/store.ts).
// Install: see adapters/opencode/README.md (a TUI plugin goes in OpenCode's cli.json, under "plugins").
// The default export is the V2 plugin shape, { id, setup(context) }, as Plugin.define in
// @opencode/plugin/tui returns it. Anything that goes wrong leaves OpenCode as it is.

import { watchNotes } from './notes'

async function load(): Promise<{ store: any; share: any }> {
  try {
    return { store: await import('../store.ts'), share: await import('../share.ts') }
  } catch (err) {
    // On a runtime that does not resolve extension-less TypeScript imports (Node), the command's resolver.
    if ((err as { code?: string })?.code !== 'ERR_MODULE_NOT_FOUND') throw err
    const mod: any = await import('node:module')
    const hooks: any = await import('../../cli/resolve.mjs')
    mod.registerHooks?.({ resolve: hooks.resolve, load: hooks.load })
    return { store: await import('../store.ts'), share: await import('../share.ts') }
  }
}

export default {
  id: 'modelmancer-notes',
  async setup(context: any) {
    try {
      if ((globalThis as any).process?.env?.MODELMANCER_MODE === 'off') return undefined
      const { store, share } = await load()
      const stop = watchNotes(context, {
        take: () => store.takeNotes('opencode', 3),
        asked: () => share.markAsked(store.shareIO(), Date.now()),
      })
      return async () => stop()
    } catch {
      // ModelMancer never stops OpenCode's screen from starting.
      return undefined
    }
  },
}
