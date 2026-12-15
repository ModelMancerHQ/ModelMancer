// German requests are read by the same rules as English ones (core/german.ts).
import { expect, test } from 'claude-code/testing'

import { kindOf, readTask } from '../core/classify'
import { inEnglish } from '../core/german'
import { sizeOf } from '../core/scope'

const same = (de: string, en: string) => {
  expect(kindOf(de)).toBe(kindOf(en))
  expect(readTask(de).category).toBe(readTask(en).category)
  expect(readTask(de).risky).toBe(readTask(en).risky)
}

test('the same kind of work as in English, with umlauts or without', () => {
  same('Behebe bitte den Fehler im Login-Formular', 'Please fix the error in the login form')
  same('Benenne die Variable tmp in userCount um', 'Rename the variable tmp to userCount')
  same('Finde die Ursache, der Import stürzt manchmal ab', 'Find the root cause, the import crashes intermittently')
  same('Finde die Ursache, der Import stuerzt manchmal ab', 'Find the root cause, the import crashes intermittently')
  same('Verschlüssel die Zugangsdaten in der Datenbank', 'Encrypt the credentials in the database')
  same('Migriere die Datenbank auf das neue Schema', 'Migrate the database to the new schema')
  same('Entwirf die Architektur für den neuen Dienst', 'Design the architecture for the new service')
})

test('replies: yes, no, again, and a request that only begins like a yes', () => {
  expect(kindOf('geht immer noch nicht')).toBe('negative')
  expect(kindOf('ne, so nicht')).toBe('negative')
  expect(kindOf('mach das')).toBe('approval')
  expect(kindOf('mach weiter')).toBe('approval')
  expect(kindOf('wie weit bist du?')).toBe('progress')
  expect(kindOf('mach die Funktion pure, ohne Seiteneffekte')).toBe('new-task')
})

test('size: the whole project is large, and nobody is quoted with words they did not write', () => {
  const t = 'Stell das gesamte Projekt auf das neue Format um'
  const s = sizeOf(t, readTask(t).category)
  expect(s.size).toBe('large')
  expect(s.reasons.join(' ')).not.toContain('you wrote')
})

test('English stays as it was', () => {
  for (const t of ['Update the updated classes and review the reviewers', 'deployment strategies for the finder', 'What was the error? Find it in the class', 'the process will die in the main thread']) expect(inEnglish(t)).toBe(t)
})

test('risk named between a verb and its particle stays, in German and in English', () => {
  for (const t of ['Lege eine Migration für die Nutzertabelle an', 'Führe das Deployment auf Produktion aus', 'Füge eine Authentifizierung mit OAuth hinzu', 'Passe die Migration der Kundentabelle an', 'Setze die Payment Integration um']) expect([t, readTask(t).risky]).toEqual([t, true])
  for (const t of ['Refactor the legacy payment module behind an adapter', 'Pass the encryption settings as an option to the server', 'Passing the payment data to an endpoint fails, fix it', 'Such a page needs a class']) expect(inEnglish(t)).toBe(t)
  expect(readTask('Refactor the legacy payment module behind an adapter').risky).toBe(true)
})

test('words that only look like work or risk', () => {
  const button = readTask('Stelle sicher, dass der Button blau ist, um ihn hervorzuheben')
  expect([button.risky, button.category]).toEqual([false, 'coding'])
  expect(readTask('Mach sicherheitshalber eine Kopie der Datei').risky).toBe(false)
  expect(readTask('Suche die Stelle, wo die Farbe steht').category).toBe(readTask('Find the place where the color is').category)
})

test('a long run of empty lines is read at once', () => {
  const t0 = performance.now()
  readTask(`fix this${'\n'.repeat(50_000)}`)
  expect(performance.now() - t0).toBeLessThan(200)
})
