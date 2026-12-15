import { expect, test } from 'claude-code/testing'

import { nameOf } from './title'

const line = (customTitle: unknown) => JSON.stringify({ type: 'custom-title', customTitle, sessionId: 'abc' })

test('the name is the custom title of the /rename line, a trailing newline included', async () => {
  expect(nameOf(line('plan-cbs-902'), 'mono')).toBe('plan-cbs-902')
  expect(nameOf(line('plan-cbs-902') + '\n', 'mono')).toBe('plan-cbs-902')
  expect(
    nameOf('{"type":"custom-title","customTitle":"plan-cbs-902","sessionId":"669f878b-c675-4dd3-b007-0284a345d868"}\n', 'mono'),
  ).toBe('plan-cbs-902')
})

test('the folder stands in when there is no line', async () => {
  expect(nameOf('', 'mono')).toBe('mono')
  expect(nameOf('  \n', 'mono')).toBe('mono')
})

test('the folder stands in when the line is not valid JSON', async () => {
  expect(nameOf('not json', 'mono')).toBe('mono')
  expect(nameOf('{"type":"custom-title","customTitle":"cut', 'mono')).toBe('mono')
})

test('the folder stands in when the line has no usable custom title', async () => {
  expect(nameOf('{"type":"custom-title","sessionId":"abc"}', 'mono')).toBe('mono')
  expect(nameOf(line(''), 'mono')).toBe('mono')
  expect(nameOf(line('   '), 'mono')).toBe('mono')
  expect(nameOf(line(42), 'mono')).toBe('mono')
  expect(nameOf(line(null), 'mono')).toBe('mono')
  expect(nameOf('null', 'mono')).toBe('mono')
  expect(nameOf('"plan"', 'mono')).toBe('mono')
})

test('control characters are stripped, they would break the OSC escape sequence', async () => {
  expect(nameOf(line('plan\u001b]0;evil\u0007-902'), 'mono')).toBe('plan]0;evil-902')
  expect(nameOf(line('a\u0000b\u001fc\u007fd\u0080e\u009ff'), 'mono')).toBe('abcdef')
  expect(nameOf(line('plan\u0007'), 'mono')).toBe('plan')
  expect(nameOf(line('é ü ⏳'), 'mono')).toBe('é ü ⏳')
})

test('the folder stands in when only control characters remain', async () => {
  expect(nameOf(line('\u001b\u0007\u009f'), 'mono')).toBe('mono')
  expect(nameOf(line(' \u0007 '), 'mono')).toBe('mono')
})

test('the name is trimmed', async () => {
  expect(nameOf(line('  plan-cbs-902  '), 'mono')).toBe('plan-cbs-902')
  expect(nameOf(line('\u0007 plan \u001b'), 'mono')).toBe('plan')
})
