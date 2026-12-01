import { expect, test } from 'claude-code/testing'

import { diffStatOf, outputOf, summaryOf } from './commands'
import { gaugeOf } from './gauges'
import { isSameQuestion, questionsIn } from './questions'
import { clip } from './text'

test('a command is summed up by its description, else by a verb per tool', async () => {
  expect(summaryOf('Bash', { description: 'Lance les tests', command: 'yarn test' }, 'fr')).toBe('Lance les tests')
  expect(summaryOf('Edit', { file_path: '/repo/src/a.ts' }, 'fr')).toBe('Modifie a.ts')
  expect(summaryOf('Edit', { file_path: '/repo/src/a.ts' }, 'en')).toBe('Edits a.ts')
  expect(summaryOf('mcp__linear__get_issue', {}, 'fr')).toBe('Appelle get_issue (linear)')
  expect(summaryOf('Unknown', {}, 'en')).toBe('Uses Unknown')
  expect(summaryOf('Unknown', {}, 'fr')).toBe('Utilise Unknown')
})

test('an output keeps its first 15 lines and says how many are left out', async () => {
  const output = outputOf(Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n'), 'fr')

  expect(output.split('\n')).toHaveLength(16)
  expect(output.endsWith('… 5 lignes de plus')).toBe(true)
})

test('an edit counts its added and removed lines; a created file counts all its lines', async () => {
  expect(diffStatOf({ structuredPatch: [{ lines: ['+a', '+b', '-c', ' d'] }] })).toEqual({ added: 2, removed: 1 })
  expect(diffStatOf({ structuredPatch: [], type: 'create', content: 'a\nb\nc' })).toEqual({ added: 3, removed: 0 })
})

test('questions are the lines starting with ❓, quoted or bold included', async () => {
  expect(questionsIn('Intro\n❓ First?\n> **❓ Second?**\nOutro')).toEqual(['First?', 'Second?'])
})

test('a gauge fills eighths of a cell and keeps its width', async () => {
  expect(gaugeOf(50, 4)).toEqual({ filled: '██', empty: '░░' })
  const { filled, empty } = gaugeOf(10, 4)
  expect(filled + empty).toHaveLength(4)
})

test('a row is cut to its width with an ellipsis', async () => {
  const segments = clip([{ text: 'abc' }, { text: 'defgh' }], 6)

  expect(segments.map(segment => segment.text).join('')).toBe('abcde…')
})

test('a question asked again in other words is the same question', async () => {
  expect(
    isSameQuestion(
      "Je push et j'ouvre la PR une fois que tu as relu ?",
      "Je push et j'ouvre la PR une fois que tu as relu (`git show HEAD`) ?",
    ),
  ).toBe(true)
  expect(isSameQuestion('Je push la PR ?', "Tu préfères le français ou l'anglais par défaut ?")).toBe(false)
})
