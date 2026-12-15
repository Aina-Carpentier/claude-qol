import type { EngineInterface, Register } from 'claude-code'

const HEAVY_PROCESS =
  'typescript/bin/tsc|vitest/vitest\\.mjs|vitest/dist/workers|jest/bin/jest|jest-worker|node_modules/\\.bin/(tsc|vitest|jest)'
const HEAVY_PROGRAM = /^(?:.*\/)?(?:tsc|vitest|jest)$/
const SKIPPED_WORDS = new Set(['npx', 'pnpx', 'bunx', 'yarn', 'pnpm', 'npm', 'exec', 'time', 'nice'])
const POLL_MS = 2000
const KILL_DELAY_MS = 3000
const IDLE_STOP_MS = 5 * 60 * 1000
const SHOWN_PROCESSES = 3
const COMMAND_CUT = 120

const isHeavy = (command: string, extra: RegExp | undefined) =>
  command.split(/;|&&|\|\|?|\n/).some(segment => {
    if (extra?.test(segment)) return true
    // The program is the first word that is not `VAR=x`, a wrapper or a flag.
    const program = segment
      .trim()
      .split(/\s+/)
      .find(word => !/^\w+=/.test(word) && !SKIPPED_WORDS.has(word) && !word.startsWith('-') && !/^\d+$/.test(word))

    return program !== undefined && HEAVY_PROGRAM.test(program)
  })

const probe = async ($: EngineInterface, argv: string[]) => {
  try {
    return await $.process.run(argv)
  } catch {
    return undefined
  }
}

// Free RAM in percent, or undefined where it cannot be read (the guard then fails open).
const freePercent = async ($: EngineInterface) => {
  const { platform } = await $.session.info()
  let percent = NaN
  if (platform === 'macos') {
    const result = await probe($, ['sysctl', '-n', 'kern.memorystatus_level'])
    if (result?.exitCode === 0) percent = Number.parseFloat(result.stdout)
  } else if (platform === 'linux' || platform === 'wsl') {
    const result = await probe($, ['cat', '/proc/meminfo'])
    const total = Number(result?.stdout.match(/MemTotal:\s+(\d+)/)?.[1])
    const available = Number(result?.stdout.match(/MemAvailable:\s+(\d+)/)?.[1])
    if (result?.exitCode === 0) percent = (available * 100) / total
  }

  return Number.isFinite(percent) ? percent : undefined
}

const heavyPids = async ($: EngineInterface) => {
  const result = await probe($, ['pgrep', '-f', HEAVY_PROCESS])

  return result?.exitCode === 0 ? result.stdout.split(/\s+/).filter(Boolean) : []
}

const commandLines = async ($: EngineInterface, pids: string[]) => {
  if (pids.length === 0) return []
  const result = await probe($, ['ps', '-o', 'pid=,command=', '-p', pids.join(',')])

  return (result?.stdout ?? '').split('\n').map(line => line.trim()).filter(Boolean)
}

const cut = (line: string) => (line.length > COMMAND_CUT ? `${line.slice(0, COMMAND_CUT)}...` : line)

let watchdog: ReturnType<EngineInterface['clock']['every']> | undefined
let idleMs = 0
let isStopping = false
let lastStop: string | undefined
let stopCount = 0
let lastStopFree = 0

const watch = ($: EngineInterface, killMin: number) => {
  idleMs = 0
  if (watchdog) return
  watchdog = $.clock.every(POLL_MS, async () => {
    if (isStopping) return
    const pids = await heavyPids($)
    if (pids.length === 0) {
      idleMs += POLL_MS
      if (idleMs >= IDLE_STOP_MS) {
        watchdog?.cancel()
        watchdog = undefined
      }

      return
    }
    idleMs = 0
    const free = await freePercent($)
    if (free === undefined || free >= killMin) return

    isStopping = true
    stopCount += 1
    lastStopFree = Math.round(free)
    await probe($, ['kill', '-TERM', ...pids])
    const text = `mem-guard: ${Math.round(free)}% of RAM is free, under the ${killMin}% limit: stopping ${pids.length} heavy process(es).`
    lastStop = `${Math.round(free)}% free, ${pids.length} process(es) stopped`
    $.ui.toast(text)
    await $.ui.notify(text).catch(() => undefined)
    $.clock.after(KILL_DELAY_MS, async () => {
      const left = (await heavyPids($)).filter(pid => pids.includes(pid))
      if (left.length > 0) await probe($, ['kill', '-KILL', ...left])
      isStopping = false
    })
  })
}

export const register: Register = (on, options) => {
  const startMin = typeof options.startMinPercent === 'number' ? options.startMinPercent : 20
  const killMin = typeof options.killMinPercent === 'number' ? options.killMinPercent : 15
  let extra: RegExp | undefined
  try {
    if (options.extraCommands) extra = new RegExp(String(options.extraCommands))
  } catch {
    extra = undefined
  }

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (!isHeavy(e.command, extra)) return next(e)

    const running = await heavyPids($)
    if (running.length > 0) {
      const [first] = await commandLines($, running.slice(0, 1))

      return {
        deny: `mem-guard: a heavy command is already running (${cut(first ?? `pid ${running[0]}`)}). Wait for it to end, then retry; do not work around this.`,
      }
    }

    const free = await freePercent($)
    if (free !== undefined && free < startMin) {
      return {
        deny: `mem-guard: only ${Math.round(free)}% of RAM is free, under the ${startMin}% needed to start this. Ask the user to free memory, then retry.`,
      }
    }

    watch($, killMin)
    const stopsBefore = stopCount
    const result = await next(e)
    if (stopCount === stopsBefore || 'deny' in result) return result
    const note = `mem-guard stopped the heavy processes while this ran: only ${lastStopFree}% of RAM was free, under the ${killMin}% limit. Tell the user; do not retry before they free memory.`

    return { ...result, context: [...(result.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'mem-guard', description: 'Free RAM, limits and the heavy processes running.' })

    return next(e)
  })

  on('command.run', { command: 'mem-guard' }, async $ => {
    // Looking at the state also arms the watchdog, for processes started outside Claude Code.
    watch($, killMin)
    const free = await freePercent($)
    const pids = await heavyPids($)
    const lines = await commandLines($, pids)
    const shown = lines.slice(0, SHOWN_PROCESSES).map(line => `  ${cut(line)}`)
    if (lines.length > SHOWN_PROCESSES) shown.push(`  and ${lines.length - SHOWN_PROCESSES} more`)

    const text = [
      `Free RAM: ${free === undefined ? 'unknown' : `${Math.round(free)}%`} (a heavy command starts from ${startMin}%, is stopped under ${killMin}%)`,
      ...(shown.length > 0 ? ['Heavy processes:', ...shown] : ['Heavy processes: none']),
      ...(lastStop ? [`Last stop: ${lastStop}`] : []),
    ].join('\n')

    return { text }
  })
}
