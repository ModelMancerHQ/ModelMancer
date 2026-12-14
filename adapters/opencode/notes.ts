// ModelMancer's notes on OpenCode's screen: the TUI part of the plugin. OpenCode's server part (the
// plugin in modelmancer.ts) has no way to show anything to the person; a TUI part does, with
// `context.ui.toast.show({ title?, message, variant?, duration? })` (OpenCode's docs, Build > Plugins >
// CLI, "Dialogs and toasts"; packages/plugin/src/tui/context.ts, interface Toast). So the server part
// keeps its notes in ~/.modelmancer/opencode-notes.json (adapters/store.ts addNote) and this part shows
// the ones not shown yet, a few at a time, checking every few seconds. A note shown here is not shown
// again by the command line (modelmancer week and receipt show the ones nobody showed).
//
// The logic, without file I/O; the entry OpenCode loads is adapters/opencode/tui.ts.
// Install: see adapters/opencode/README.md (a TUI plugin goes in OpenCode's cli.json, under "plugins").
// Only fixed texts and labels are in the notes; nothing is sent anywhere.
//
// Not tested against a running OpenCode TUI: tests drive it with a fake context; anything that goes
// wrong leaves OpenCode as it is.

import { cancel, later } from '../timers'

/** How often the notes file is read, and how long a toast stays. */
export const NOTE_POLL_MS = 5000
export const TOAST_MS = 10_000

/** The parts of the TUI context this uses (structural, so a fake can stand in). */
export interface TuiContext {
  readonly ui?: { readonly toast?: { show(options: { title?: string; message: string; variant?: 'info' | 'success' | 'warning' | 'error'; duration?: number }): void } }
}

/** What the TUI part reads and marks: the notes not shown yet (taken, so they are shown once), and the sharing question's memory. */
export interface TuiIO {
  take(): { text: string; ask?: true }[]
  /** The sharing question was shown (adapters/share.ts markAsked). */
  asked(): void
}

/** Shows the waiting notes once as toasts; the number shown. Never throws. */
export function showNotes(context: TuiContext, io: TuiIO): number {
  const toast = context?.ui?.toast
  if (!toast || typeof toast.show !== 'function') return 0
  let shown = 0
  try {
    for (const n of io.take()) {
      toast.show({ title: 'ModelMancer', message: n.text.replace(/^ModelMancer(?: \(watching only\))?: /, ''), variant: 'info', duration: n.ask ? TOAST_MS * 3 : TOAST_MS })
      if (n.ask) io.asked()
      shown++
    }
  } catch {
    // shown next time, or by the command line
  }
  return shown
}

/** Checks for notes now and every NOTE_POLL_MS until stopped; returns the stop. */
export function watchNotes(context: TuiContext, io: TuiIO, every = NOTE_POLL_MS): () => void {
  let timer: unknown = null
  let stopped = false
  const tick = () => {
    if (stopped) return
    showNotes(context, io)
    timer = later(tick, every)
    ;(timer as { unref?: () => void } | null)?.unref?.()
  }
  tick()
  return () => {
    stopped = true
    cancel(timer)
  }
}

