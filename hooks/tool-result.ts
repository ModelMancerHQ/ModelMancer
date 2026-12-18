// Hook helpers that pass the hook's $ on: kept outside register.ts, which hands $ only to imported functions.
import { env, log, now, safe, type Ctx } from './context'
import { learnRework } from './learning'
import { show, toast } from './notices'
import { relativePath } from '../core/paths'
import { onCopy, onFileChange, onHelperReport, onMainTool } from '../core/session'

/**
 * After a tool ran in the main conversation: a helper agent's report closes its run; any other
 * tool counts towards the read-only streak and huge-log nudges. A nudge rides beside the tool's
 * result for the model (on mode, with the delegation policy on); in observe mode it is only logged.
 */
export async function afterTool($: any, c: Ctx, e: any, r0: any, command?: string, said: string[] = []): Promise<any> {
  if (!r0 || typeof r0 !== 'object' || 'deny' in r0) return r0
  // What Claude should read beside this result (a failing check, a risky file).
  const r = said.length && c.s.mode === 'on' ? { ...r0, context: [...(Array.isArray(r0.context) ? r0.context : []), ...said] } : r0
  const extended = await safe($, c, 'tool result', null, () => {
    if (e.tool === 'Agent' || e.tool === 'Task') {
      const delegating = c.s.mode === 'on' && c.opt.delegation
      const text = typeof r.text === 'string' ? r.text : ''
      const said: string[] = []
      if (e.subagent_type === 'fork') {
        const copy = onCopy(c.s, String(e.prompt ?? ''))
        c.s = copy.state
        if (copy.nudge) {
          log(c, 'nudge', `${delegating ? 'suggested' : 'would suggest'} a named helper: a copy of the conversation was sent to search or run commands`)
          said.push(copy.nudge)
        }
      }
      // Started in the background: its report comes later, by a notice (prompt.submit).
      if (!launched(r, text)) {
        const done = onHelperReport(c.s, { call: String(e.tool_use_id ?? '') }, r.isError === true, text, now())
        c.s = done.state
        if (done.note) {
          log(c, 'helper', 'its report was incomplete')
          said.push(done.note)
        }
      }
      return delegating && said.length ? { ...r, context: [...(Array.isArray(r.context) ? r.context : []), ...said] } : null
    }
    const out = onMainTool(c.s, { readOnly: r.isReadOnly === true, chars: typeof r.text === 'string' ? r.text.length : 0, command }, env(c))
    c.s = out.state
    if (!out.nudge) return null
    const what = out.nudge.includes('read-only steps') ? 'many read-only steps here' : 'huge command output here'
    if (c.s.mode !== 'on' || !c.opt.delegation) {
      log(c, 'nudge', `would suggest a helper: ${what}`)
      return null
    }
    log(c, 'nudge', `suggested a helper: ${what}`)
    return { ...r, context: [...(Array.isArray(r.context) ? r.context : []), out.nudge] }
  })
  return extended ?? r
}

/** The Agent tool answered that the helper started, not what it found. */
export const launched = (r: any, text: string): boolean => /^(async|remote)_launched$/.test(String(r.output?.status ?? r.data?.status ?? '')) || /^\s*(Async|Remote) agent launched/i.test(text)

/** A file is about to change, or a command changed it: what follows for the task, and what Claude should read about it. */
export function fileChanged($: any, c: Ctx, path: string): string[] {
  const r = onFileChange(c.s, relativePath(path, c.cwd), env(c))
  c.s = r.state
  learnRework(c)
  for (const n of r.notes) toast($, c, n)
  show($, c)
  return c.opt.reminders ? r.context : []
}
