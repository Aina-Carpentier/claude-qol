// Host-probe contract the implementation must follow. The test fakes the host
// by answering `process.run` per argv (no shell), so these exact vectors are
// the interface:
//
//   RAM, platform from `$.session.info().platform`:
//     macos        ['sysctl', '-n', 'kern.memorystatus_level']  stdout "37\n" = 37 (% available)
//     linux, wsl   ['cat', '/proc/meminfo']                      MemAvailable * 100 / MemTotal
//     windows, unknown, a non-zero exit or unparsable stdout: no reading, the call is allowed
//   Running heavy processes:
//     ['pgrep', '-f', <ERE pattern>]   the fake matches the pattern, as a JS RegExp, against the
//                                      command line of each running process: exit 0 + one pid per
//                                      line; exit 1 + empty stdout = none
//     ['ps', '-o', 'pid=,command=', '-p', '4242,4243']  one "<pid> <command line>" per line
//   Stopping them:
//     ['kill', '-TERM', ...pids] then ['kill', '-KILL', ...pids], pids as separate args
//     or one comma-joined arg (the fake accepts both)
//   Watchdog: `$.clock.every(~2000, ...)`, on the kit's mocked clock. TERM is
//   expected by 2.5 s, KILL not right after TERM and by 3.5 s later.
//   Notice to the user: `$.ui.toast` and/or `$.ui.notify`, text holding the % and the limit.
import { expect, mock, test } from 'claude-code/testing'

type Platform = 'macos' | 'linux' | 'wsl' | 'windows' | 'unknown'
type Running = { pid: number; command: string }
type Options = { startMinPercent?: number; killMinPercent?: number; extraCommands?: string }

const BUSY: Running[] = [{ pid: 4242, command: 'node /work/node_modules/.bin/vitest run big.spec.ts' }]

const meminfo = (totalKb: number, availableKb: number) =>
  `MemTotal:       ${totalKb} kB\nMemFree:         100000 kB\nMemAvailable:   ${availableKb} kB\nBuffers:          5000 kB\n`

// The fake host and everything the test reads back.
const host = (on: any, init: { platform?: Platform; level?: number | 'broken'; meminfo?: string; running?: Running[] } = {}) => {
  const state = {
    platform: init.platform ?? ('macos' as Platform),
    level: init.level ?? (50 as number | 'broken'),
    meminfo: init.meminfo ?? meminfo(16000000, 8000000),
    running: [...(init.running ?? [])],
    // What the tool beneath the plugin does while a Bash command is in flight.
    during: undefined as undefined | (() => Promise<void>),
    argvs: [] as string[][],
    ran: [] as string[],
    signals: [] as { signal: string; pids: string[] }[],
    told: [] as string[],
    registered: [] as string[],
    // Which notice channel throws, to check the watchdog survives it.
    broken: undefined as undefined | 'toast' | 'notify',
  }
  const out = (exitCode: number, stdout = '') => ({
    value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  const pidsOf = (args: string[]) => args.flatMap(arg => arg.split(/[,\s]+/)).filter(Boolean)

  on('process.run', (_: unknown, e: { argv: string[] }) => {
    state.argvs.push([...e.argv])
    const [bin, ...args] = e.argv
    if (bin === 'sysctl') {
      return state.level === 'broken' ? out(1) : out(0, `${state.level}\n`)
    }
    if (bin === 'cat' && args[0] === '/proc/meminfo') return out(0, state.meminfo)
    if (bin === 'pgrep') {
      const pattern = new RegExp(args[args.indexOf('-f') + 1] ?? '')
      const matching = state.running.filter(one => pattern.test(one.command))

      return matching.length ? out(0, matching.map(one => `${one.pid}\n`).join('')) : out(1)
    }
    if (bin === 'ps') {
      const wanted = pidsOf(args.slice(args.indexOf('-p') + 1))
      const lines = state.running.filter(one => wanted.includes(String(one.pid)))

      return out(0, lines.map(one => `${one.pid} ${one.command}\n`).join(''))
    }
    if (bin === 'kill') {
      const pids = pidsOf(args.slice(1))
      const signal = args[0] ?? ''
      state.signals.push({ signal, pids })
      // TERM is ignored by the fake processes, only KILL ends them.
      if (signal === '-KILL') state.running = state.running.filter(one => !pids.includes(String(one.pid)))

      return out(0)
    }

    return out(127)
  })
  on('session.info', () => ({ value: { transcriptPath: '', platform: state.platform } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', (_: unknown, e: { name: string }) => {
    state.registered.push(e.name)

    return { value: { command: e.name } }
  })
  on('ui.toast', (_: unknown, e: { text: string }) => {
    if (state.broken === 'toast') throw new Error('toast is broken')
    state.told.push(e.text)

    return { value: undefined }
  })
  on('ui.notify', (_: unknown, e: { text: string }) => {
    if (state.broken === 'notify') throw new Error('notify is broken')
    state.told.push(e.text)

    return { value: { isSent: true, channel: 'terminal_bell' } as never }
  })
  // The engine beneath the plugin: a Bash command that reaches it was allowed.
  on('tool.call', async (_: unknown, e: { tool: string; command?: string }) => {
    if (e.tool === 'Bash') {
      state.ran.push(e.command ?? '')
      await state.during?.()
    }

    return { result: { stdout: '', stderr: '' } as never }
  })

  return state
}

const open = async ($: any) => {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

// Runs a Bash command through the plugin: `reason` is the denial, `isAllowed` that it reached the engine.
const bash = async ($: any, state: ReturnType<typeof host>, command: string) => {
  const before = state.ran.length
  const result = (await $.tool.call({ tool: 'Bash', command })) as { deny?: string }

  return { reason: result.deny, isAllowed: state.ran.length > before && result.deny === undefined }
}

// Runs a slash command and reads its text back.
const slash = async ($: any, command: string) => {
  const result = await $.command.run({
    command,
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })

  return result.text as string
}

const kills = (state: ReturnType<typeof host>, signal: '-TERM' | '-KILL') =>
  state.signals.filter(one => one.signal === signal)

const HEAVY = [
  'cd app && npx vitest run a.spec.ts',
  'yarn tsc --noEmit',
  'FOO=1 node_modules/.bin/jest',
  'pnpm exec vitest run',
  'npm exec jest -- --watch',
  'time nice tsc -p .',
  'echo go | /usr/local/bin/tsc --noEmit',
  'ls || bunx vitest',
  'echo start\nBAR=2 FOO=1 pnpx jest',
  'cat a; pnpm tsc',
]
const NOT_HEAVY = [
  'echo "run vitest later"',
  'grep -rn vitest package.json',
  'cat tsconfig.json',
  'yarn test:int x',
  'git commit -m "fix jest config"',
  'ls -la',
]

test('a segment whose program is tsc, vitest or jest is heavy, anything else is not', async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  const verdict: Record<string, string> = {}
  for (const command of [...HEAVY, ...NOT_HEAVY]) {
    const { isAllowed } = await bash($, state, command)
    verdict[command] = isAllowed ? 'passed' : 'denied'
  }

  expect(verdict).toEqual({
    ...Object.fromEntries(HEAVY.map(command => [command, 'denied'])),
    ...Object.fromEntries(NOT_HEAVY.map(command => [command, 'passed'])),
  })
})

test('a command that is not heavy runs no host probe and starts no watchdog', async ($, on) => {
  const state = host(on, { running: BUSY, level: 5 })
  const clock = mock.clock(on)
  await open($)
  const probesBefore = state.argvs.length

  for (const command of NOT_HEAVY) {
    expect((await bash($, state, command)).isAllowed).toBe(true)
  }
  await clock.advance(10 * 60 * 1000)

  expect(state.argvs.slice(probesBefore)).toEqual([])
  expect(state.signals).toEqual([])
  // Control: the same fixture does make a heavy command probe, and refuses it.
  const heavy = await bash($, state, 'npx tsc --noEmit')
  expect(heavy.isAllowed).toBe(false)
  expect(state.argvs.length).toBeGreaterThan(probesBefore)
})

test('extraCommands marks more commands heavy', { options: { extraCommands: 'yarn test:' } }, async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  expect((await bash($, state, 'yarn test:int x')).isAllowed).toBe(false)
  expect((await bash($, state, 'cd api && yarn test:unit')).isAllowed).toBe(false)
  expect((await bash($, state, 'yarn tsc --noEmit')).isAllowed).toBe(false)
  expect((await bash($, state, 'yarn lint')).isAllowed).toBe(true)
  expect((await bash($, state, 'echo "yarn tests"')).isAllowed).toBe(true)
})

test('a heavy command is refused while another one runs, naming it and telling to wait', async ($, on) => {
  const long = `vitest run ${'very-long-argument '.repeat(100)}`
  const state = host(on, { running: [{ pid: 4242, command: `node /work/node_modules/.bin/${long}` }] })
  await open($)

  const { isAllowed, reason } = await bash($, state, 'npx jest')

  expect(isAllowed).toBe(false)
  expect(reason).toMatch(/already/i)
  expect(reason).toMatch(/wait/i)
  expect(reason).toMatch(/retry|try again/i)
  expect(reason).toContain('node /work/node_modules/.bin/vitest run')
  // The running command line is cut short, not pasted whole.
  expect(reason).not.toContain(long)
  expect((reason ?? '').length).toBeLessThan(1000)
  expect(state.ran).toEqual([])
})

test('a heavy command is refused under startMinPercent of free RAM, and allowed from it', async ($, on) => {
  const state = host(on, { level: 12 })
  await open($)

  const low = await bash($, state, 'npx vitest run')
  expect(state.argvs).toContainEqual(['sysctl', '-n', 'kern.memorystatus_level'])
  expect(low.isAllowed).toBe(false)
  expect(low.reason).toContain('12%')
  expect(low.reason).toContain('20%')
  expect(low.reason).toMatch(/ask the user to free/i)
  expect(state.ran).toEqual([])

  state.level = 19
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(false)
  state.level = 20
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
})

test('startMinPercent lowered under the current level lets the command run', { options: { startMinPercent: 10 } }, async ($, on) => {
  const state = host(on, { level: 12 })
  await open($)

  const { isAllowed } = await bash($, state, 'npx vitest run')

  expect(state.argvs).toContainEqual(['sysctl', '-n', 'kern.memorystatus_level'])
  expect(isAllowed).toBe(true)
  state.level = 9
  const low = await bash($, state, 'npx vitest run')
  expect(low.isAllowed).toBe(false)
  expect(low.reason).toContain('10%')
})

test('startMinPercent raised over the current level refuses the command', { options: { startMinPercent: 30 } }, async ($, on) => {
  const state = host(on, { level: 25 })
  await open($)

  const { isAllowed, reason } = await bash($, state, 'npx vitest run')

  expect(isAllowed).toBe(false)
  expect(reason).toContain('25%')
  expect(reason).toContain('30%')
})

test('on linux and wsl the RAM is MemAvailable over MemTotal from /proc/meminfo', async ($, on) => {
  const state = host(on, { platform: 'linux', meminfo: meminfo(16000000, 2400000) })
  await open($)

  const linux = await bash($, state, 'npx vitest run')
  expect(state.argvs).toContainEqual(['cat', '/proc/meminfo'])
  expect(linux.isAllowed).toBe(false)
  expect(linux.reason).toContain('15%')

  state.platform = 'wsl'
  const wsl = await bash($, state, 'npx vitest run')
  expect(wsl.isAllowed).toBe(false)
  expect(wsl.reason).toContain('15%')

  state.meminfo = meminfo(16000000, 3200000)
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
})

test('a platform or a probe the guard cannot read never refuses the command', async ($, on) => {
  const state = host(on, { level: 5 })
  await open($)
  // Control: macos at 5% is refused, so what follows is the guard failing open.
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(false)

  state.platform = 'windows'
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
  state.platform = 'unknown'
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)

  state.platform = 'macos'
  state.level = 'broken'
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
  expect(state.argvs.filter(argv => argv[0] === 'sysctl').length).toBeGreaterThan(1)

  state.platform = 'linux'
  state.meminfo = 'garbage\n'
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
  expect(state.argvs).toContainEqual(['cat', '/proc/meminfo'])
})

// A heavy command starts at 50% free, then the fake processes appear and RAM changes.
const started = async ($: any, on: any, level: number, running: Running[], init: Parameters<typeof host>[1] = {}) => {
  const state = host(on, { level: 50, ...init })
  const clock = mock.clock(on)
  await open($)
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
  state.level = level
  state.running = [...running]

  return { state, clock }
}

const TWO: Running[] = [
  { pid: 4242, command: 'node /work/node_modules/.bin/vitest run big.spec.ts' },
  { pid: 4243, command: 'node /work/node_modules/.bin/tsc --noEmit' },
]

test('the watchdog stops heavy processes under killMinPercent: TERM first, KILL later, and tells the user', async ($, on) => {
  const { state, clock } = await started($, on, 10, TWO)

  await clock.advance(2500)
  expect(kills(state, '-TERM').length).toBeGreaterThan(0)
  expect(state.signals[0]?.signal).toBe('-TERM')
  expect([...(state.signals[0]?.pids ?? [])].sort()).toEqual(['4242', '4243'])
  expect(kills(state, '-KILL')).toEqual([])
  expect(state.told.some(text => text.includes('10%') && text.includes('15%'))).toBe(true)

  await clock.advance(3500)
  const killed = kills(state, '-KILL')
  expect(killed.length).toBeGreaterThan(0)
  expect([...(killed[0]?.pids ?? [])].sort()).toEqual(['4242', '4243'])
})

test('the watchdog kills nothing while RAM is at or above killMinPercent', async ($, on) => {
  const { state, clock } = await started($, on, 40, TWO)
  const probes = () => state.argvs.filter(argv => argv[0] === 'pgrep').length
  const before = probes()

  await clock.advance(10_000)
  expect(probes()).toBeGreaterThan(before)

  state.level = 15
  const mid = probes()
  await clock.advance(10_000)
  expect(probes()).toBeGreaterThan(mid)
  expect(state.signals).toEqual([])
  expect(state.told).toEqual([])
})

test('the watchdog kills nothing when RAM is low but no heavy process runs', async ($, on) => {
  const { state, clock } = await started($, on, 5, [])
  const probes = () => state.argvs.filter(argv => argv[0] === 'pgrep').length
  const before = probes()

  await clock.advance(10_000)

  expect(probes()).toBeGreaterThan(before)
  expect(state.signals).toEqual([])
  expect(state.told).toEqual([])
})

test('killMinPercent is read from the options', { options: { killMinPercent: 30 } }, async ($, on) => {
  const { state, clock } = await started($, on, 25, BUSY)

  await clock.advance(2500)

  expect(kills(state, '-TERM').length).toBeGreaterThan(0)
  expect(state.told.some(text => text.includes('25%') && text.includes('30%'))).toBe(true)
})

test('the watchdog polls for about 5 minutes with no heavy process, then stops', async ($, on) => {
  const { state, clock } = await started($, on, 50, [])
  const polls = () => state.argvs.filter(argv => argv[0] === 'pgrep').length
  const afterStart = polls()

  await clock.advance(2 * 60 * 1000)
  const atTwoMinutes = polls()
  expect(atTwoMinutes).toBeGreaterThan(afterStart)

  await clock.advance(4 * 60 * 1000)
  const atSixMinutes = polls()
  expect(atSixMinutes).toBeGreaterThan(atTwoMinutes)

  await clock.advance(5 * 60 * 1000)
  expect(polls()).toBe(atSixMinutes)
})

test('/mem-guard answers free RAM, both limits, the heavy processes and the last stop', async ($, on) => {
  const state = host(on, { level: 40 })
  const clock = mock.clock(on)
  await open($)
  expect(state.registered).toContain('mem-guard')

  const idle = await slash($, 'mem-guard')
  expect(idle).toContain('40%')
  expect(idle).toContain('20%')
  expect(idle).toContain('15%')
  expect(idle).toMatch(/none/i)
  expect(idle.split('\n').length).toBeLessThanOrEqual(8)

  state.running = [...BUSY]
  const busy = await slash($, 'mem-guard')
  expect(busy).toContain('vitest run big.spec.ts')

  // A stop at 10%, then RAM recovers and the process is gone.
  state.running = [...TWO]
  state.level = 10
  await clock.advance(6000)
  state.level = 40
  const after = await slash($, 'mem-guard')
  expect(after).toContain('40%')
  expect(after).toContain('10%')
  expect(after).toMatch(/none/i)
})

test('a wrapper numeric argument is not the program: nice -n 10 tsc and time -p vitest are heavy', async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  const verdict: Record<string, string> = {}
  for (const command of ['nice -n 10 tsc --noEmit', 'time -p vitest run', 'nice -n 10 ls', 'time -p cat tsconfig.json']) {
    verdict[command] = (await bash($, state, command)).isAllowed ? 'passed' : 'denied'
  }

  expect(verdict).toEqual({
    'nice -n 10 tsc --noEmit': 'denied',
    'time -p vitest run': 'denied',
    'nice -n 10 ls': 'passed',
    'time -p cat tsconfig.json': 'passed',
  })
})

type Answer = { result?: unknown; context?: readonly string[] }

// A heavy Bash call whose tool takes 6 s on the mocked clock; `during` runs when it starts.
const inFlight = async ($: any, state: ReturnType<typeof host>, clock: ReturnType<typeof mock.clock>, during: () => void) => {
  state.during = async () => {
    during()
    await clock.sleep(6000)
  }
  const call = $.tool.call({ tool: 'Bash', command: 'npx vitest run' }) as Promise<Answer>
  await clock.settle()
  await clock.advance(6000)

  return call
}

test('a heavy call during which the watchdog stopped processes tells the model, and only that call', async ($, on) => {
  const state = host(on, { level: 50 })
  const clock = mock.clock(on)
  await open($)

  const stopped = await inFlight($, state, clock, () => {
    state.running = [...TWO]
    state.level = 10
  })

  expect(kills(state, '-TERM').length).toBeGreaterThan(0)
  expect(stopped.result).toEqual({ stdout: '', stderr: '' })
  const note = (stopped.context ?? []).join('\n')
  expect(note).toMatch(/mem-guard/)
  expect(note).toContain('10%')
  expect(note).toContain('15%')
  expect(note).toMatch(/retry/i)

  // Memory is back and nothing runs: the next heavy call is not stopped, so it carries no note.
  state.level = 50
  state.running = []
  const calm = await inFlight($, state, clock, () => {})
  expect((calm.context ?? []).join('\n')).not.toMatch(/mem-guard|stopped/i)
})

test('a heavy call during which nothing was stopped carries no mem-guard note', async ($, on) => {
  const state = host(on, { level: 50 })
  const clock = mock.clock(on)
  await open($)

  // Heavy processes run, but RAM stays above killMinPercent: the watchdog polls and stops nothing.
  const calm = await inFlight($, state, clock, () => {
    state.running = [...TWO]
  })

  expect(state.argvs.some(argv => argv[0] === 'pgrep')).toBe(true)
  expect(state.signals).toEqual([])
  expect(calm.result).toEqual({ stdout: '', stderr: '' })
  expect((calm.context ?? []).join('\n')).not.toMatch(/mem-guard|stopped/i)
})

const heavyVerdicts = async ($: any, state: ReturnType<typeof host>, commands: string[]) => {
  const verdict: Record<string, string> = {}
  for (const command of commands) verdict[command] = (await bash($, state, command)).isAllowed ? 'passed' : 'denied'

  return verdict
}

test('a jest-worker child process is not a heavy process, a real runner still is', async ($, on) => {
  const worker = 'node /work/app/node_modules/jest-worker/build/workers/processChild.js'
  const state = host(on, { running: [{ pid: 5000, command: worker }] })
  await open($)

  // Only a Metro or `next build` worker runs: nothing heavy is running.
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)

  // Controls: the same host with a real runner running refuses the command.
  for (const command of [
    'node /work/app/node_modules/jest/bin/jest.js --watch',
    'node /work/app/node_modules/vitest/vitest.mjs run',
    'node /work/app/node_modules/typescript/bin/tsc --noEmit',
  ]) {
    state.running = [{ pid: 5001, command }, { pid: 5000, command: worker }]
    expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(false)
  }
})

test('quoted text and heredoc bodies are not commands', async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  const commands = [
    'git commit -m "build; tsc now passes"',
    "echo 'a | vitest'",
    "echo 'a | vitest run'",
    "cat > notes.md <<'EOF'\n- vitest runs in CI now\nEOF",
    'echo start && npx vitest run',
    'echo "a;b" && tsc',
    "cat <<'EOF'\nplain text\nEOF\nnpx tsc",
  ]

  expect(await heavyVerdicts($, state, commands)).toEqual({
    'git commit -m "build; tsc now passes"': 'passed',
    "echo 'a | vitest'": 'passed',
    "echo 'a | vitest run'": 'passed',
    "cat > notes.md <<'EOF'\n- vitest runs in CI now\nEOF": 'passed',
    'echo start && npx vitest run': 'denied',
    'echo "a;b" && tsc': 'denied',
    "cat <<'EOF'\nplain text\nEOF\nnpx tsc": 'denied',
  })
})

test('wrapper arguments are not the program: workspace, --filter, -F and a subshell', async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  const commands = [
    'yarn workspace api tsc --noEmit',
    'pnpm --filter api vitest run',
    'pnpm -F api jest',
    '(cd api && tsc)',
    'yarn workspace api lint',
    'pnpm --filter api build',
    '(cd api && ls)',
  ]

  expect(await heavyVerdicts($, state, commands)).toEqual({
    'yarn workspace api tsc --noEmit': 'denied',
    'pnpm --filter api vitest run': 'denied',
    'pnpm -F api jest': 'denied',
    '(cd api && tsc)': 'denied',
    'yarn workspace api lint': 'passed',
    'pnpm --filter api build': 'passed',
    '(cd api && ls)': 'passed',
  })
})

test('the refusal names the running pid and says it may be a watch-mode process to stop', async ($, on) => {
  const state = host(on, { running: BUSY })
  await open($)

  const { isAllowed, reason } = await bash($, state, 'npx jest')

  expect(isAllowed).toBe(false)
  expect(reason).toMatch(/\b4242\b/)
  expect(reason).toMatch(/watch/i)
  expect(reason).toMatch(/stop/i)
})

// A stop whose notice channel throws, then a second stop and the idle end of the watchdog.
const survivesBrokenNotice = async ($: any, on: any, broken: 'toast' | 'notify') => {
  const { state, clock } = await started($, on, 10, TWO)
  state.broken = broken
  const polls = () => state.argvs.filter(argv => argv[0] === 'pgrep').length

  await clock.advance(2500)
  expect(kills(state, '-TERM').length).toBeGreaterThan(0)
  // The stop goes on to its KILL step although the notice threw.
  await clock.advance(3500)
  expect(kills(state, '-KILL').length).toBeGreaterThan(0)

  // Another heavy process shows up while RAM is still low: a later tick stops it again.
  const termsBefore = kills(state, '-TERM').length
  state.running = [...BUSY]
  await clock.advance(2500)
  expect(kills(state, '-TERM').length).toBeGreaterThan(termsBefore)
  await clock.advance(3500)
  expect(state.running).toEqual([])

  // Nothing runs any more: the watchdog still ends after about 5 minutes.
  state.level = 50
  await clock.advance(6 * 60 * 1000)
  const atEnd = polls()
  await clock.advance(5 * 60 * 1000)
  expect(polls()).toBe(atEnd)
}

test('the watchdog keeps working when ui.toast throws during a stop', async ($, on) => {
  await survivesBrokenNotice($, on, 'toast')
})

test('the watchdog keeps working when ui.notify throws during a stop', async ($, on) => {
  await survivesBrokenNotice($, on, 'notify')
})

test('an invalid extraCommands regex is reported at session start, commands still pass normally', { options: { extraCommands: 'yarn test:(' } }, async ($, on) => {
  const state = host(on, { level: 50 })
  await open($)

  expect(state.told.some(text => text.includes('extraCommands'))).toBe(true)

  expect((await bash($, state, 'ls')).isAllowed).toBe(true)
  expect((await bash($, state, 'yarn test:int x')).isAllowed).toBe(true)
  expect((await bash($, state, 'npx vitest run')).isAllowed).toBe(true)
  // The built-in heavy commands are still guarded.
  state.running = [...BUSY]
  expect((await bash($, state, 'npx tsc --noEmit')).isAllowed).toBe(false)
})

test('a valid extraCommands regex is not reported', { options: { extraCommands: 'yarn test:' } }, async ($, on) => {
  const state = host(on, { level: 50 })
  await open($)

  expect(state.told).toEqual([])
})

const notes = (answer: Answer) => (answer.context ?? []).join('\n')

test('a stop with no Bash call in flight reaches the model on the next Bash call, once', async ($, on) => {
  const { state, clock } = await started($, on, 10, TWO)
  await clock.advance(2500)
  expect(kills(state, '-TERM').length).toBeGreaterThan(0)

  const next = (await $.tool.call({ tool: 'Bash', command: 'ls' })) as Answer
  expect(notes(next)).toMatch(/mem-guard/)
  expect(notes(next)).toContain('10%')
  expect(notes(next)).toContain('15%')
  expect(notes(next)).toMatch(/retry/i)

  const after = (await $.tool.call({ tool: 'Bash', command: 'ls' })) as Answer
  expect(notes(after)).not.toMatch(/mem-guard|stopped/i)
})

test('a stop with no Bash call in flight reaches the model on the next tool call of any kind, once', async ($, on) => {
  const { state, clock } = await started($, on, 10, TWO)
  await clock.advance(2500)
  expect(kills(state, '-TERM').length).toBeGreaterThan(0)

  const next = (await $.tool.call({ tool: 'Read', file_path: '/work/app/package.json' })) as Answer
  expect(notes(next)).toMatch(/mem-guard/)
  expect(notes(next)).toContain('10%')
  expect(notes(next)).toContain('15%')
  expect(notes(next)).toMatch(/retry/i)

  const after = (await $.tool.call({ tool: 'Read', file_path: '/work/app/package.json' })) as Answer
  expect(notes(after)).not.toMatch(/mem-guard|stopped/i)
})

test('a stop already reported on the in-flight heavy call is not reported again on the next call', async ($, on) => {
  const state = host(on, { level: 50 })
  const clock = mock.clock(on)
  await open($)

  const stopped = await inFlight($, state, clock, () => {
    state.running = [...TWO]
    state.level = 10
  })
  expect(notes(stopped)).toMatch(/mem-guard/)
  state.during = undefined

  const next = (await $.tool.call({ tool: 'Bash', command: 'ls' })) as Answer
  expect(notes(next)).not.toMatch(/mem-guard|stopped/i)
})
