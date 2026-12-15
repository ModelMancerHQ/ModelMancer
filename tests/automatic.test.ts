// Claude Code's own notices are not requests: the task that started the background work goes on.
import { expect, test } from 'claude-code/testing'

import { kindOf } from '../core/classify'
import { defaultEnv, initialState, onPrompt } from '../core/session'

const NOTICE = '[SYSTEM NOTIFICATION - NOT USER INPUT]\nAn automated event.\n\n<task-notification><summary>Background command "Run all tests and fix the build" completed (exit code 0)</summary></task-notification>'

test('a finished background command starts no task and suggests no split', () => {
  expect(kindOf(NOTICE)).toBe('follow-up')
  const env = defaultEnv(1_765_000_000_000)
  const first = onPrompt(initialState('on'), 'Find the root cause of the race condition in the importer', env)
  const after = onPrompt(first.state, NOTICE, env)
  expect(after.state.task?.id).toBe(first.state.task?.id)
  expect(after.state.task?.category).toBe('debugging')
  expect(after.split ?? null).toBeNull()
})
