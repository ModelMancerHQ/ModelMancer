import { expect, test } from 'claude-code/testing'
import { foldersUp, modelIn, ownModel, parseAgentFile, shippedModel } from '../core/agents'

const file = (fm: string) => `---\n${fm}\n---\nFind things.\n`

test('an agent file: its name and a model of its own; nothing is none, inherit is kept apart', () => {
  expect(parseAgentFile(file('name: scout\nmodel: opus'))).toEqual({ name: 'scout', model: 'opus' })
  expect(parseAgentFile(file('name: "scout" # mine\nmodel: \'claude-opus-5-5\''))!.model).toBe('claude-opus-5-5')
  expect(parseAgentFile(file('name: scout\nmodel: haiku # cheap'))!.model).toBe('haiku')
  expect(parseAgentFile(file('name: scout\r\nmodel: sonnet\r'))!.model).toBe('sonnet')
  for (const m of ['model:', 'description: x\n  model: opus', 'models: opus']) expect(parseAgentFile(file(`name: scout\n${m}`))!.model).toBeNull()
  expect(parseAgentFile('name: scout\nmodel: opus')).toBeNull()
  expect(parseAgentFile('---\nname: scout\nmodel: opus')).toBeNull()
  for (const m of ['model: inherit', 'model: Inherit']) expect(parseAgentFile(file(`name: scout\n${m}`))!.model).toBe('inherit')
  for (const m of ['model : opus', '"model": opus', "'model': 'opus'"]) expect(parseAgentFile(file(`name: scout\n${m}`))!.model).toBe('opus')
  expect(ownModel('inherit')).toBeNull()
  expect(ownModel(undefined)).toBeNull()
})

test('finding an agent: by its name, a plugin agent without one by its file; not found is not "no model"', () => {
  const files = [
    { path: '/a/x.md', text: file('name: scout') },
    { path: '/a/deep/plain.md', text: file('model: haiku') },
    { path: '/a/y.md', text: file('name: scout\nmodel: opus') },
  ]
  expect(modelIn(files, 'scout')).toBe('opus')
  expect(modelIn(files.slice(0, 1), 'scout')).toBeNull()
  expect(modelIn(files, 'x')).toBeUndefined()
  expect(modelIn(files, 'plain')).toBeUndefined()
  expect(modelIn(files, 'plain', true)).toBe('haiku')
  // A plugin's folders are part of the name: the same file name elsewhere is another agent.
  const kit = [{ path: '/p/agents/review/security.md', text: file('description: x'), folders: ['review'] }, { path: '/p/agents/audit/security.md', text: file('model: opus'), folders: ['audit'] }]
  expect(modelIn(kit, 'review:security', true)).toBeNull()
  expect(modelIn(kit, 'audit:security', true)).toBe('opus')
  expect(modelIn(kit, 'security', true)).toBeUndefined()
})

test('project folders: from here up to the repository, nearest first', () => {
  expect(foldersUp('/r/a/b', '/r')).toEqual(['/r/a/b', '/r/a', '/r'])
  expect(foldersUp('/r', '/r/')).toEqual(['/r'])
  expect(foldersUp('/rest/a', '/r')).toEqual(['/rest/a'])
  expect(foldersUp('/a/b', '/')).toEqual(['/a/b', '/a', '/'])
  expect(foldersUp('C:\\r\\s', 'C:/r')).toEqual(['C:/r/s', 'C:/r'])
})

test('built-in agents: the small ones come with a model, the others with none', () => {
  expect(['claude-code-guide', 'web-fetch', 'statusline-setup'].map(shippedModel)).toEqual(['haiku', 'haiku', 'sonnet'])
  for (const a of ['Explore', 'Plan', 'general-purpose', 'claude', 'constructor']) expect(shippedModel(a)).toBeNull()
})
