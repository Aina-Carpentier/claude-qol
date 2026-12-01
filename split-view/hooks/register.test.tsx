import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'split-view',
  component: 'Pane',
  requestId: 'questions',
  surface: 'terminal',
  props: {
    title: 'Questions',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const MEASURE = { rateLimits: [], context: { window: 200000 }, changed: [] } as never

const row = (role: 'user' | 'assistant', text: string) => ({ role, text, toolUses: [] })

test('the pane lists the questions of the last reply once, and the rules file is written', async ($, on) => {
  const written: { path: string; text: string }[] = []
  let transcript = [row('user', 'Fais le plan'), row('assistant', 'Voici le plan.\n❓ Je pars sur 1 et 2 ?')]
  on('store.get', (_, e) => ({ value: e.key === 'enabled' ? true : undefined }))
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/me' : undefined }))
  on('fs.write', (_, e) => {
    written.push({ path: e.path, text: e.text })

    return { value: undefined }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  // eslint-disable-next-line require-yield
  on('process.spawn', async function* () {
    return { value: { code: 0, signal: null } }
  })
  on('clock.every', () => ({ value: undefined }))
  on('session.usage', () => ({ value: MEASURE as never }))
  on('session.messages', () => ({ value: transcript }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'Titre' } as never }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', () => ({ changed: [] }))
  const listed = async () => {
    const pane = await $.ui.mount(PANE)
    const rows = await pane.findAll({ text: /^○ .+/ })
    await pane.unmount()

    return rows.map(one => one.text)
  }

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // Two turns end on the same reply: the question is listed once.
  await $.session.measure(MEASURE)
  await $.session.measure(MEASURE)
  expect(await listed()).toEqual(['○ Je pars sur 1 et 2 ?'])

  // The next reply asks something else: the older question is outdated and leaves the pane.
  transcript = [...transcript, row('user', 'ok'), row('assistant', 'Fait.\n❓ Je pousse ?')]
  await $.session.measure(MEASURE)
  expect(await listed()).toEqual(['○ Je pousse ?'])

  // A reply with no question leaves the pane empty.
  transcript = [...transcript, row('user', 'oui'), row('assistant', 'Poussé.')]
  await $.session.measure(MEASURE)
  expect(await listed()).toEqual([])

  const rules = written.find(file => file.path === '/home/me/.claude/rules/split-view.md')
  expect(rules?.text.includes('starting with `❓ `')).toBe(true)
})
