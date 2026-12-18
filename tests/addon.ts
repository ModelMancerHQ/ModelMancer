// A stand-in for an add-on above ModelMancer (as ModelMancer Pro is): it asks $.mancer for the
// notes ModelMancer worked out and gives them to Claude, each as "<kind>: <text>". The test's own
// hooks, beneath both, see what Claude would read. Self-contained: the test kit loads it by source.

export const ADDON = {
  name: 'addon-stand-in',
  tier: 'prepend' as const,
  register(on: any) {
    on('prompt.submit', async ($: any, e: any, next: any) => {
      if (e.command || e.isMeta) return next(e)
      const notice = e.origin?.kind === 'task-notification'
      const r = await $.mancer.preview({ text: String(e.text ?? ''), notice })
      const said = (r?.notes ?? []).map((n: any) => `${n.kind}: ${n.text}`)
      return next(said.length ? { ...e, context: [...(e.context ?? []), ...said] } : e)
    })
    on('tool.call', async ($: any, e: any, next: any) => {
      if (e.tool === 'Bash' && /\bgit\s+commit\b/.test(String(e.command ?? ''))) {
        const staged = await $.process.run(['git', 'diff', '--cached', '--name-only'], { cwd: '/repo' })
        const files = staged?.exitCode === 0 ? String(staged.stdout).split('\n').filter(Boolean) : []
        const held = await $.mancer.review({ files })
        if (held) return { deny: held.request }
      }
      const r = await next(e)
      if (!r || typeof r !== 'object' || 'deny' in r) return r
      const kept = await $.mancer.notes({ call: String(e.tool_use_id ?? '') })
      const said = (kept?.notes ?? []).map((n: any) => `${n.kind}: ${n.text}`)
      return said.length ? { ...r, context: [...(r.context ?? []), ...said] } : r
    })
  },
}
