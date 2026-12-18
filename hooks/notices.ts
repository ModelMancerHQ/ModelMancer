// What the person sees without asking: notices, the status line, the welcome, the weekly note and the
// version check.

import { isoWeek } from '../core/community'
import { DATA_AS_OF } from '../core/models'
import { showNote } from '../core/notices'
import { RELEASE as VERSION } from '../core/release'
import { weekNote, weekStart } from '../core/report'
import { applied, CACHE_SHOW_TOKENS, cacheEnds, cacheNote, costSuffix, withCacheInfo } from '../core/session'
import { fitCheck } from '../core/session-fit'
import { noticeModels } from '../core/verdict'
import { runVersionCheck, syncedCopy, trafficOff, updateNotice, type UpdatePath, VERSION_CHECK_KEY, VERSION_TIMEOUT_MS, VERSION_URL } from '../core/versioncheck'
import { welcomeNote } from '../core/words'
import { change, consentCurrent, type Ctx, env, now, wantsToShare } from './context'
import { shareMoment } from './rows'











/** The person wrote, or a turn runs: the cache is in use, so nothing is said about it. */
export function working(c: Ctx) {
  c.idle = false
  c.cacheTimer?.cancel()
  c.cacheTimer = null
}

