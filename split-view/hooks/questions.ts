export const COLOR = { open: 'yellow', picked: 'cyan' } as const

export const MARK = { open: '○', picked: '●' } as const

// Questions are the lines Claude starts with "❓" (asked in RULES).
export const questionsIn = (text: string) =>
  text
    .split('\n')
    .map(line => line.replace(/^[\s>*_-]*/, ''))
    .filter(line => line.startsWith('❓'))
    .map(line => line.replace(/^❓\s*/, '').replace(/\*+/g, ''))

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [])

// ponytail: word overlap at 60%; tune the threshold if distinct questions get merged
// The same question asked again in other words: most of their words are shared.
export const isSameQuestion = (one: string, other: string) => {
  const [left, right] = [wordsOf(one), wordsOf(other)]
  const shared = [...left].filter(word => right.has(word)).length

  return shared / Math.max(1, Math.min(left.size, right.size)) >= 0.6
}
