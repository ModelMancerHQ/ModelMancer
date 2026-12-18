// Hook helpers that pass the hook's $ on: kept outside register.ts, which hands $ only to imported functions.
import { env, log, now, type Ctx } from './context'
import { learnRework } from './learning'
import { relativePath } from '../core/paths'
import { onCopy, onFileChange, onHelperReport, onMainTool } from '../core/session'


/** The Agent tool answered that the helper started, not what it found. */
export const launched = (r: any, text: string): boolean => /^(async|remote)_launched$/.test(String(r.output?.status ?? r.data?.status ?? '')) || /^\s*(Async|Remote) agent launched/i.test(text)

