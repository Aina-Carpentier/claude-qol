// Host-probe contract the implementation must follow. The test fakes the host by
// answering `process.run` per argv (no shell). Every fixture below is invented.
// Sizes: `du -k` and `df -k` count 1024-byte blocks, but the report writes decimal units like Finder and `df -H`
// (1 GB = 1000^3 bytes, 1 MB = 1000^2): "830 MB", "1.5 GB", "50.0 GB" (one decimal from 1 GB).
// Timeouts: the project sweep `find` and every quick-pass `du` run with init.timeoutMs = 300000.
//
//   Home: `$.process.hookEnv()` (HOME) or ['sh', '-c', 'printf %s "$HOME"'], both answered.
//   Platform: `$.session.info().platform` (macos | linux | wsl | windows | unknown).
//   Existence of a path (before measuring it, and for each projectRoots folder): ['test', '-e', <path>], exit 0 = exists.
//   Low-priority wrapper, checked with ['which', <wrapper>] (exit 0 = present), else the command runs plain:
//     macos  ['taskpolicy', '-b', ...cmd]        linux  ['nice', '-n', '19', 'ionice', '-c3', ...cmd]
//   It wraps every `du` and `find` of the quick pass and of the deep pass; probes below are NOT wrapped.
//   Volume:
//     macos  ['diskutil', 'info', '-plist', '/']       stdout = plist (APFSContainerSize / APFSContainerFree)
//     linux  ['df', '-kP', <home>]                      stdout = df -kP table
//     macos  ['tmutil', 'listlocalsnapshots', '/']      and  ['sysctl', '-n', 'vm.swapusage']
//   Measuring (quick pass):
//     ['du', '-sk', ...paths]   one or several existing paths per call, stdout "<kb>\t<path>" per path;
//                               exit 1 when something under a path is unreadable (totals still printed);
//                               a path whose line is missing although it exists = "not measured".
//   Project sweep, ONE find per existing root:
//     ['find', <root>, ..., '.git', ..., '-prune', ..., '-type', 'd', ...]   argv holds '-prune', the name '.git', the artifact
//                               names (node_modules, .next, ...), no '-L' / '-follow' (links are not followed, a symlinked
//                               node_modules is not listed). stdout = one absolute path per line (-print): the artifacts
//                               (directories) and EVERY `.git` entry at any depth, directory or file (a git worktree has a
//                               `.git` file). So '-type d' must not restrict the `.git` name globally (at the top level of the
//                               argv): the fake lists the .git files only when it does not. Both .git and artifacts are pruned.
//     A project = the SHALLOWEST folder under the root holding a `.git` entry (directory or file). An artifact outside any
//                               repo belongs to the first-level folder under the root.
//     Which `.git` is a directory:  ['test', '-d', <folder>/.git]   exit 0 = directory (a repo), 1 = file (a worktree) or none.
//     Worktrees of each repo (the `.git` directories only, at any depth): ['git', '-C', <repo>, 'worktree', 'list', '--porcelain']
//     Age of a project ("untouched N"): ['git', '-C', <project>, 'log', '-1', '--format=%ct'] = last commit time, epoch seconds;
//                               when that exits non-zero (no repo, no commit) the folder mtime:
//                               macos ['stat', '-f', '%m', <project>]  linux ['stat', '-c', '%Y', <project>]  (epoch seconds)
//     Build-like artifacts (build, dist, target, coverage, Pods, .gradle, DerivedData): ['git', '-C', <project>, 'check-ignore', '-q',
//                               <path relative to the project>], exit 0 = ignored by git. Only then is `rm -rf <artifact>` printed.
//                               Otherwise (exit 1, or 128 outside a repo) the size is shown with
//                               "(tracked by git or not ignored: check before deleting)" and no command.
//                               node_modules, .next, .turbo, .nuxt keep their command, no check needed.
//                               An artifact directly under a root (no project folder, e.g. ~/dev/build) never gets a command.
//     A `du -sk` batch that times out or fails (no answer) lists the project artifacts it held under "Not measured".
//     A root written with a trailing slash (`~/code/`) is used without it: no `//` in any path, command or probe
//                               (BSD find prints such a root as `<root>//<rest>`, the fake does the same).
//     Two or more `/disk` (or `/disk` and the `disk_report` tool) started while a quick pass runs share that pass: one set of probes.
//   Report paths and commands: the home folder is written `~` (`rm -rf ~/Repositories/shop/node_modules`); the `~/` stays
//   unquoted and a path holding spaces is shell-quoted, so the command pastes and works. No absolute home path in the report.
//   Docker line (when `docker system df` answers): command `docker system prune -a` [review], text
//   "(removes stopped containers, all unused images and build cache)"; reclaimable = Images + Containers + Build Cache rows only,
//   NOT Local Volumes (the prune never removes volumes). When Docker is down the line is the VM disk file size, unchanged.
//   Spots: Logs are [review]. Claude Code transcripts: [review], command
//   `find ~/.claude/projects -name '*.jsonl' -mtime +30 -delete`, text "/resume loses them", never an rm -rf of the folders (they hold memory).
//   Simulators and pnpm store: the size reads "up to <size>" (the command frees only part of it).
//   Linux df: used space is the Used column of `df -kP`, not total - available (reserved blocks).
//   Partial reads: BSD `du: <path>/x: Permission denied` and GNU `du: cannot read directory '<path>/x': Permission denied`
//   both mark <path> partly measured.
//   History (store 'history'): per-category keys are stable labels, never artifact paths or a variable top 10: Docker is "Docker"
//   whether read through `docker system df` or the VM disk file; every project artifact together is one "Projects" key.
//   Docker:  ['docker', 'system', 'df'] with init.timeoutMs = 5000; exit != 0 = Docker not running. Nothing else of docker, ever.
//   Deep pass (only on `/disk deep`, in the background):
//     ['du', '-x', '-k', '-d', '3', <home>] with init.timeoutMs = 600000, stdout "<kb>\t<path>" lines
//     ['find', <home>, '-xdev', '-type', 'f', '-size', '+1G', '-print0']   stdout = NUL-separated paths, then sized with ['du', '-sk', ...files]
//     `du` names the unreadable path on stderr ("du: <path>/x: Permission denied"); a batched call is partial for that path only.
//   Anything else (rm, mv, kill, docker prune, `sh -c` other than the home one, ...) answers exit 127 and fails the "nothing is ever deleted" test.
//   The tool: registered with the name `disk_report`; the plugin answers `tool.run` for the name `$.tool.register` hands back
//   (the fake returns the name alone, `disk_report`); the result is the report text (a string or { text }).
//   Toasts: `$.ui.toast` only. Slash command `disk` (args '', 'refresh', 'deep'). Tool `disk_report` via `$.tool.register`
//   with isReadOnly: true. The store is `$.store` (answered from memory). Time is `$.clock.now()` (mocked).
import { expect, mock, test } from 'claude-code/testing'

type Platform = 'macos' | 'linux' | 'wsl' | 'windows' | 'unknown'
type Run = { argv: string[]; inner: string[]; wrapper: string[]; timeoutMs?: number }

// Fixture sizes in KB as `du -sk` prints them (whole numbers): 977 KB and 976563 KB are 1.0 MB and 1.0 GB once read in decimal.
const MB = 977
const GB = 976563
const GB_AND_HALF = 1464844
const GBYTES = 1e9
const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0)

const plist = (total: number, free: number) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>APFSContainerFree</key><integer>${free}</integer>
<key>APFSContainerSize</key><integer>${total}</integer>
</dict></plist>`

const DOCKER_RAW = '/Users/dev/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw'
const DOCKER_DF = `TYPE            TOTAL     ACTIVE    SIZE      RECLAIMABLE
Images          12        3         9.5GB     6.1GB (74%)
Containers      4         1         120MB     100MB (83%)
Local Volumes   5         2         1.5GB     500MB (33%)
Build Cache     30        0         2GB       2GB
`

type Init = {
  platform?: Platform
  totalBytes?: number
  freeBytes?: number
  sizes?: Record<string, number>
  partial?: Record<string, number>
  unreadable?: string[]
  protectedPaths?: string[]
  findFails?: boolean
  symlinks?: string[]
  found?: string[]
  gitDirs?: string[]
  gitFiles?: string[]
  worktrees?: Record<string, string>
  mtimes?: Record<string, number>
  docker?: string
  snapshots?: string[]
  deepDu?: string
  bigFiles?: string[]
  wrappersMissing?: string[]
  usedBytes?: number
  gnuPartial?: Record<string, number>
  duFails?: string[]
  ignored?: string[]
  commits?: Record<string, number>
}

// The fake host and everything the test reads back. Sizes are in KB, as `du -sk` prints them.
const host = (on: any, init: Init = {}) => {
  const state = {
    platform: init.platform ?? ('macos' as Platform),
    totalBytes: init.totalBytes ?? 500 * GBYTES,
    freeBytes: init.freeBytes ?? 50 * GBYTES,
    sizes: { ...init.sizes } as Record<string, number>,
    partial: { ...init.partial } as Record<string, number>,
    unreadable: [...(init.unreadable ?? [])],
    protectedPaths: [...(init.protectedPaths ?? [])],
    findFails: init.findFails ?? false,
    symlinks: [...(init.symlinks ?? [])],
    found: [...(init.found ?? [])],
    gitDirs: [...(init.gitDirs ?? [])],
    gitFiles: [...(init.gitFiles ?? [])],
    worktrees: { ...init.worktrees } as Record<string, string>,
    mtimes: { ...init.mtimes } as Record<string, number>,
    docker: init.docker as string | undefined,
    snapshots: init.snapshots ?? [],
    deepDu: init.deepDu as string | undefined,
    bigFiles: init.bigFiles ?? [],
    wrappersMissing: [...(init.wrappersMissing ?? [])],
    usedBytes: init.usedBytes,
    gnuPartial: { ...init.gnuPartial } as Record<string, number>,
    duFails: [...(init.duFails ?? [])],
    ignored: [...(init.ignored ?? [])],
    commits: { ...init.commits } as Record<string, number>,
    quickGate: undefined as Promise<void> | undefined,
    gate: undefined as Promise<void> | undefined,
    runs: [] as Run[],
    unknown: [] as string[][],
    told: [] as string[],
    registered: [] as string[],
    tools: [] as { name: string; isReadOnly?: boolean; description?: string }[],
  }
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  const home = () => (state.platform === 'macos' ? '/Users/dev' : '/home/dev')
  const out = (exitCode: number, stdout = '', stderr = '') => ({
    value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
  })
  const exists = (path: string) =>
    path.replace(/\/+$/, '') === `${home()}/Repositories` ||
    [state.sizes, state.partial, state.gnuPartial].some(map => path in map) ||
    state.unreadable.includes(path) ||
    state.protectedPaths.includes(path) ||
    state.symlinks.includes(path)
  const unwrap = (argv: string[]) => {
    if (argv[0] === 'taskpolicy' && argv[1] === '-b') return { wrapper: argv.slice(0, 2), inner: argv.slice(2) }
    if (argv[0] === 'nice' && argv[1] === '-n' && argv[2] === '19') {
      const hasIonice = argv[3] === 'ionice' && argv[4] === '-c3'

      return { wrapper: argv.slice(0, hasIonice ? 5 : 3), inner: argv.slice(hasIonice ? 5 : 3) }
    }

    return { wrapper: [], inner: argv }
  }

  on('process.run', async (_: unknown, e: { argv: string[]; init?: { timeoutMs?: number } }) => {
    const argv = [...e.argv]
    const { wrapper, inner } = unwrap(argv)
    state.runs.push({ argv, inner, wrapper, timeoutMs: e.init?.timeoutMs })
    const [bin = '', ...args] = inner
    if (bin === 'sh' && args.join(' ') === '-c printf %s "$HOME"') return out(0, home())
    if (bin === 'which') return out(state.wrappersMissing.includes(args[0] ?? '') ? 1 : 0, `/usr/bin/${args[0]}\n`)
    if (bin === 'test' && args[0] === '-e') return out(exists(args[1] ?? '') ? 0 : 1)
    if (bin === 'test' && args[0] === '-d') return out(state.gitDirs.includes(args[1] ?? '') ? 0 : 1)
    if (bin === 'diskutil') return out(0, plist(state.totalBytes, state.freeBytes))
    if (bin === 'df') {
      const total = state.totalBytes / 1024
      const free = state.freeBytes / 1024
      const used = state.usedBytes === undefined ? total - free : state.usedBytes / 1024

      return out(0, `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 ${total} ${used} ${free} 90% /\n`)
    }
    if (bin === 'tmutil') return out(0, `Snapshots for volume group containing disk /:\n${state.snapshots.map(one => `${one}\n`).join('')}`)
    if (bin === 'sysctl') return out(0, 'total = 4096.00M  used = 768.00M  free = 3328.00M  (encrypted)\n')
    if (bin === 'docker') {
      if (args.join(' ') !== 'system df') return out(127)

      return state.docker === undefined ? out(1, '', 'Cannot connect to the Docker daemon') : out(0, state.docker)
    }
    if (bin === 'git' && args[0] === '-C' && args[2] === 'check-ignore') {
      const [flag, relative = ''] = args.slice(3)

      return flag === '-q' && state.ignored.includes(`${args[1]}/${relative}`) ? out(0) : out(1)
    }
    if (bin === 'git' && args[0] === '-C' && args[2] === 'log') {
      const ms = state.commits[args[1] ?? '']

      return args.slice(3).join(' ') === '-1 --format=%ct' && ms !== undefined
        ? out(0, `${Math.floor(ms / 1000)}\n`)
        : out(128, '', 'fatal: not a git repository')
    }
    if (bin === 'git' && args[0] === '-C' && args[2] === 'worktree') {
      const porcelain = state.worktrees[args[1] ?? '']

      return porcelain === undefined ? out(128) : out(0, porcelain)
    }
    if (bin === 'stat') {
      const ms = state.mtimes[args[2] ?? ''] ?? NOW - DAY

      return out(0, `${Math.floor(ms / 1000)}\n`)
    }
    if (bin === 'du' && args[0] === '-sk') {
      await state.quickGate
      if (state.duFails.some(path => args.includes(path))) return { value: undefined }
      let exitCode = 0
      let stdout = ''
      let stderr = ''
      for (const path of args.slice(1)) {
        if (path in state.sizes) stdout += `${state.sizes[path]}\t${path}\n`
        else if (path in state.gnuPartial) {
          stdout += `${state.gnuPartial[path]}\t${path}\n`
          stderr += `du: cannot read directory '${path}/x': Permission denied\n`
          exitCode = 1
        } else if (path in state.partial) {
          stdout += `${state.partial[path]}\t${path}\n`
          stderr += `du: ${path}/locked: Permission denied\n`
          exitCode = 1
        } else {
          const reason = state.protectedPaths.includes(path)
            ? 'Operation not permitted'
            : state.unreadable.includes(path)
              ? 'Permission denied'
              : 'No such file or directory'
          stderr += `du: ${path}: ${reason}\n`
          exitCode = 1
        }
      }

      return out(exitCode, stdout, stderr)
    }
    if (bin === 'du' && args.includes('-d')) {
      await state.gate

      return state.deepDu === undefined ? out(1, '', 'du: Operation timed out') : out(0, state.deepDu)
    }
    if (bin === 'find' && args.includes('-size')) return out(0, state.bigFiles.map(one => `${one}\0`).join(''))
    if (bin === 'find') {
      if (state.findFails) return { value: undefined }
      let depth = 0
      let isGloballyDirsOnly = false
      args.forEach((arg, index) => {
        if (arg === '(') depth += 1
        else if (arg === ')') depth -= 1
        else if (arg === '-type' && args[index + 1] === 'd' && depth === 0) isGloballyDirsOnly = true
      })
      const isDirsOnly = args.some((arg, index) => arg === '-type' && args[index + 1] === 'd') && !args.includes('-L')
      const artifacts = args.includes('node_modules') ? state.found.filter(path => !isDirsOnly || !state.symlinks.includes(path)) : []
      const gitEntries = args.includes('.git') ? [...state.gitDirs, ...(isGloballyDirsOnly ? [] : state.gitFiles)] : []

      const root = args[0] ?? ''
      const printed = (path: string) => (root.endsWith('/') && path.startsWith(root) ? `${root}/${path.slice(root.length)}` : path)

      return out(0, [...artifacts, ...gitEntries].map(one => `${printed(one)}\n`).join(''))
    }
    state.unknown.push(argv)

    return out(127)
  })
  on('process.hookEnv', () => ({ value: { HOME: home() } }))
  // What the engine answers when no plugin takes the command: no text.
  on('command.run', () => ({}))
  // Likewise for the registered tool: its body is the plugin's `tool.run`; with none, the call answers an empty result.
  on('tool.call', () => ({ result: '' as never }))
  on('tool.run', () => ({ result: '' as never }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: state.platform } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', (_: unknown, e: { name: string }) => {
    state.registered.push(e.name)

    return { value: { command: e.name } }
  })
  on('tool.register', (_: unknown, e: { name: string; isReadOnly?: true; description?: string }) => {
    state.tools.push({ name: e.name, isReadOnly: e.isReadOnly, description: e.description })

    return { value: { tool: e.name } }
  })
  on('ui.toast', (_: unknown, e: { text: string }) => {
    state.told.push(e.text)

    return { value: undefined }
  })

  return Object.assign(state, { clock })
}

type State = ReturnType<typeof host>

const open = async ($: any) => {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

const slash = async ($: any, args = '') => {
  const result = await $.command.run({
    command: 'disk',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 80 },
  })

  return (result.text ?? '') as string
}

const runsOf = (state: State, bin: string) => state.runs.filter(run => run.inner[0] === bin)
const duPaths = (state: State) =>
  runsOf(state, 'du')
    .filter(run => run.inner[1] === '-sk')
    .flatMap(run => run.inner.slice(2))
const deepDuRuns = (state: State) => runsOf(state, 'du').filter(run => run.inner.includes('-d'))
// The first shell word of `input`, quotes and backslashes resolved: how a shell would read the pasted path.
const firstShellWord = (input: string) => {
  let word = ''
  let quote = ''
  for (let index = 0; index < input.length; index += 1) {
    const char = input.charAt(index)
    if (quote) {
      if (char === quote) quote = ''
      else if (char === '\\' && quote === '"') word += input.charAt(++index)
      else word += char
    } else if (char === "'" || char === '"') quote = char
    else if (char === '\\') word += input.charAt(++index)
    else if (/\s/.test(char)) break
    else word += char
  }

  return word
}
const lineWith = (text: string, ...needles: string[]) => text.split('\n').find(line => needles.every(needle => line.includes(needle))) ?? ''

test('/disk on macOS reports total, used, free and percent from diskutil, purgeable, snapshots and swap', async ($, on) => {
  const state = host(on, { snapshots: ['com.apple.TimeMachine.2026-12-14-120000.local', 'com.apple.TimeMachine.2026-12-15-090000.local'] })
  await open($)
  expect(state.registered).toContain('disk')

  const text = await slash($)

  expect(state.runs.map(run => run.argv)).toContainEqual(['diskutil', 'info', '-plist', '/'])
  expect(state.runs.map(run => run.argv)).toContainEqual(['tmutil', 'listlocalsnapshots', '/'])
  expect(state.runs.map(run => run.argv)).toContainEqual(['sysctl', '-n', 'vm.swapusage'])
  expect(text).toMatch(/\b500(\.0)? GB/)
  expect(text).toMatch(/\b450(\.0)? GB/)
  expect(text).toMatch(/\b50(\.0)? GB/)
  expect(text).toContain('10%')
  expect(text).toMatch(/purgeable/i)
  expect(text).toMatch(/2\s+(local\s+)?snapshots/i)
  expect(text).toMatch(/swap[^\n]*768 MB/i)
  expect(text.split('\n').length).toBeLessThanOrEqual(45)
})

test('/disk on Linux reads df -kP of the home folder, uses Linux paths and the nice/ionice runner', async ($, on) => {
  const state = host(on, {
    platform: 'linux',
    sizes: { '/home/dev/.cache/yarn': 830 * MB, '/home/dev/.local/share/Trash': 2 * GB },
  })
  await open($)

  const text = await slash($)

  expect(state.runs.map(run => run.argv)).toContainEqual(['df', '-kP', '/home/dev'])
  expect(runsOf(state, 'diskutil')).toEqual([])
  expect(runsOf(state, 'tmutil')).toEqual([])
  expect(text).toMatch(/\b500(\.0)? GB/)
  expect(text).not.toMatch(/purgeable/i)
  expect(lineWith(text, 'yarn cache clean', '830 MB')).not.toBe('')
  expect(lineWith(text, 'Trash', '2.0 GB')).not.toBe('')
  expect(runsOf(state, 'du')[0]?.wrapper).toEqual(['nice', '-n', '19', 'ionice', '-c3'])
})

test('what you can free lists items of 100 MB and more, biggest first, with safety and command, measuring only existing paths', async ($, on) => {
  const state = host(on, {
    sizes: {
      '/Users/dev/Downloads': 3 * GB,
      '/Users/dev/.Trash': 2 * GB,
      '/Users/dev/.npm/_cacache': GB_AND_HALF,
      '/Users/dev/Library/Caches/Yarn': 830 * MB,
      '/Users/dev/.gradle/caches': 60 * MB,
    },
  })
  await open($)

  const text = await slash($)

  const downloads = lineWith(text, 'Downloads', '3.0 GB')
  const trash = lineWith(text, 'Trash', '2.0 GB')
  const npm = lineWith(text, 'npm cache clean --force')
  const yarn = lineWith(text, 'yarn cache clean')
  expect(downloads).toMatch(/review/i)
  expect(downloads).not.toMatch(/\bsafe\b/i)
  expect(trash).toMatch(/review/i)
  expect(npm).toContain('1.5 GB')
  expect(npm).toMatch(/\bsafe\b/i)
  expect(yarn).toContain('830 MB')
  expect(text.indexOf(downloads)).toBeLessThan(text.indexOf(trash))
  expect(text.indexOf(trash)).toBeLessThan(text.indexOf(npm))
  expect(text.indexOf(npm)).toBeLessThan(text.indexOf(yarn))
  // Under 100 MB: not listed. A path that does not exist (pip cache) is never measured.
  expect(text).not.toContain('.gradle')
  expect(duPaths(state)).toContain('/Users/dev/.npm/_cacache')
  expect(duPaths(state)).not.toContain('/Users/dev/Library/Caches/pip')
})

test('a partly readable path keeps its total marked partly measured, an unreadable one is "not measured", never 0', async ($, on) => {
  const state = host(on, {
    sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF },
    partial: { '/Users/dev/.gradle/caches': 2 * GB },
    unreadable: ['/Users/dev/Library/Developer/CoreSimulator/Devices'],
  })
  await open($)

  const text = await slash($)

  const gradle = lineWith(text, '.gradle')
  expect(gradle).toContain('2.0 GB')
  expect(gradle).toMatch(/partly/i)
  // The fake du names the path it could not read on stderr, so only the gradle line is partial.
  expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toMatch(/partly/i)
  const at = text.search(/not measured/i)
  expect(at).toBeGreaterThan(-1)
  expect(text.slice(0, at)).not.toContain('CoreSimulator')
  expect(text.slice(0, at)).not.toContain('simctl')
  expect(text.slice(at)).toContain('CoreSimulator')
  expect(lineWith(text.slice(at), 'CoreSimulator')).not.toMatch(/\b0 (B|KB|MB|GB)\b/)
  expect(state.unknown).toEqual([])
})

test('an "unaccounted" line shows the used space minus what was measured', async ($, on) => {
  host(on, {
    sizes: { '/Users/dev/.Trash': 2 * GB, '/Users/dev/.npm/_cacache': GB_AND_HALF, '/Users/dev/Downloads': 3 * GB },
  })
  await open($)

  // Used 450 GB (500 - 50), measured 6.5 GB: 443.5 GB are not covered.
  expect(await slash($)).toMatch(/unaccounted[^\n]*443\.5 GB/i)
})

test('a path du cannot read at all because macOS protects it (Trash, "Operation not permitted") is "not measured" with a Full Disk Access hint', async ($, on) => {
  host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF }, protectedPaths: ['/Users/dev/.Trash'] })
  await open($)

  const text = await slash($)

  const at = text.search(/not measured/i)
  expect(at).toBeGreaterThan(-1)
  const line = lineWith(text.slice(at), '.Trash')
  expect(line).toContain('macOS protects it: grant your terminal Full Disk Access, or check it in Finder')
  expect(text.slice(0, at)).not.toContain('.Trash')
  expect(line).not.toMatch(/\b0 (B|KB|MB|GB)\b/)
})

test('sizes are decimal like Finder: a container of 245107195904 bytes reads 245.1 GB, used and percent follow', async ($, on) => {
  host(on, { totalBytes: 245107195904, freeBytes: 50 * GBYTES })
  await open($)

  const text = await slash($)

  // Used: 245107195904 - 50000000000 = 195107195904. Free share: 20.4%.
  expect(lineWith(text, 'Disk:')).toBe('Disk: 245.1 GB total, 195.1 GB used, 50.0 GB free (20%)')
})

test('when more than 25% of the used space is unaccounted, the report suggests /disk deep; at 25% or less it does not', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/Downloads': 330 * GB } })
  await open($)

  // Used 450 GB, measured about 330 GB: 120 GB (26.7%) unaccounted.
  const high = await slash($)
  expect(high).toMatch(/unaccounted[^\n]*120\.0 GB/i)
  expect(lineWith(high, '/disk deep')).not.toBe('')

  // Measured about 340 GB: 110 GB (24.4%) unaccounted.
  state.sizes['/Users/dev/Downloads'] = 340 * GB
  const low = await slash($, 'refresh')
  expect(low).toMatch(/unaccounted[^\n]*110\.0 GB/i)
  expect(low).not.toContain('/disk deep')
})

test('Docker answering: images, containers and build cache reclaimable (volumes not) with the prune -a command (review), Docker.raw is not measured', async ($, on) => {
  const state = host(on, { docker: DOCKER_DF, sizes: { [DOCKER_RAW]: 20 * GB } })
  await open($)

  const text = await slash($)

  const line = lineWith(text, 'docker system prune -a')
  expect(line).toMatch(/review/i)
  // Reclaimable 6.1 (images) + 0.1 (containers) + 2.0 (build cache) = 8.2 GB. The 500 MB of Local Volumes are not counted:
  // the old figure with them was 8.7 GB (changed assertion: it counted volumes, which prune -a never removes).
  expect(line).toMatch(/\b8\.2 GB reclaimable/)
  expect(line).not.toContain('8.7 GB')
  expect(line).toContain('(removes stopped containers, all unused images and build cache)')
  expect(line).not.toMatch(/volume/i)
  // The listed size of the item is the same 8.2 GB, so it sorts among the items by what it frees.
  expect(line).toMatch(/^\s*8\.2 GB\s/)
  expect(duPaths(state)).not.toContain(DOCKER_RAW)
  const docker = runsOf(state, 'docker')
  expect(docker.map(run => run.inner)).toEqual([['docker', 'system', 'df']])
  expect(docker[0]?.timeoutMs).toBe(5000)
})

test('Docker not running: the VM disk file is sized with du and the report says to start Docker, which is never started', async ($, on) => {
  const state = host(on, { sizes: { [DOCKER_RAW]: 20 * GB } })
  await open($)

  const text = await slash($)

  const line = lineWith(text, 'Docker', '20.0 GB')
  expect(line).not.toBe('')
  expect(text).toMatch(/start Docker/i)
  expect(text).not.toContain('docker system prune')
  expect(line).not.toContain('reclaimable of')
  expect(duPaths(state)).toContain(DOCKER_RAW)
  expect(runsOf(state, 'docker').map(run => run.inner)).toEqual([['docker', 'system', 'df']])
})

test('projects: stale ones come first with their age and the rm -rf command, fresh ones after', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    found: [`${ROOT}/old-app/node_modules`, `${ROOT}/fresh-api/node_modules`, `${ROOT}/fresh-api/.next`],
    sizes: {
      [`${ROOT}/old-app/node_modules`]: 1171875, // 1.2e9 bytes
      [`${ROOT}/fresh-api/node_modules`]: 2 * GB,
      [`${ROOT}/fresh-api/.next`]: 300 * MB,
    },
    mtimes: { [`${ROOT}/old-app`]: NOW - 120 * DAY, [`${ROOT}/fresh-api`]: NOW - 5 * DAY },
  })
  await open($)

  const text = await slash($)

  const oldAt = text.indexOf('old-app')
  const freshAt = text.indexOf('fresh-api')
  expect(oldAt).toBeGreaterThan(-1)
  // fresh-api holds more (2.3 GB against 1.2 GB) yet old-app, stale, is listed first.
  expect(oldAt).toBeLessThan(freshAt)
  expect(text.slice(oldAt, freshAt)).toMatch(/stale/i)
  expect(text.slice(oldAt, freshAt)).toContain('untouched 4 months')
  expect(text.slice(oldAt, freshAt)).toContain('1.2 GB')
  expect(text).toContain('rm -rf ~/Repositories/old-app/node_modules')
  expect(text).toContain('rm -rf ~/Repositories/fresh-api/.next')
  expect(text).not.toContain('/Users/dev')
  expect(state.runs.map(run => run.argv)).toContainEqual(['stat', '-f', '%m', `${ROOT}/old-app`])
  // Only the existing root was swept.
  expect(runsOf(state, 'find').every(run => run.inner[1] === ROOT)).toBe(true)
})

test('artifacts outside any repo are grouped by the first-level folder under the root: one line with the total and the 3 largest artifacts relative to it', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    found: [
      `${ROOT}/shop/node_modules`,
      `${ROOT}/shop/apps/api/node_modules`,
      `${ROOT}/shop/apps/web/.next`,
      `${ROOT}/shop/apps/web/node_modules`,
    ],
    sizes: {
      [`${ROOT}/shop/node_modules`]: 1953125, // 2.0e9 bytes
      [`${ROOT}/shop/apps/api/node_modules`]: 1171875, // 1.2e9 bytes
      [`${ROOT}/shop/apps/web/.next`]: 781250, // 800e6 bytes
      [`${ROOT}/shop/apps/web/node_modules`]: 292969, // 300e6 bytes
    },
    mtimes: { [`${ROOT}/shop`]: NOW - 5 * DAY },
  })
  await open($)

  const text = await slash($)

  // 2.0 + 1.2 + 0.8 + 0.3 = 4.3 GB, in a single project line.
  const projectLines = text.split('\n').filter(line => line.includes('untouched'))
  expect(projectLines).toHaveLength(1)
  const line = projectLines[0] ?? ''
  expect(line).toMatch(/Repositories\/shop\s/)
  expect(line).toContain('4.3 GB')
  expect(line).toContain('node_modules 2.0 GB')
  expect(line).toContain('apps/api/node_modules 1.2 GB')
  expect(line).toContain('apps/web/.next 800 MB')
  // The fourth artifact (300 MB) is not among the 3 largest.
  expect(line).not.toContain('apps/web/node_modules')
  expect(state.runs.map(run => run.argv)).toContainEqual(['stat', '-f', '%m', `${ROOT}/shop`])
  expect(state.runs.map(run => run.argv).filter(argv => argv[0] === 'stat' && argv[3] !== `${ROOT}/shop`)).toEqual([])
})

test('a project is the shallowest folder holding a .git entry, directory or file: worktrees are their own projects, no repo falls back to the first-level folder', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    found: [
      `${ROOT}/acme/shop/node_modules`,
      `${ROOT}/acme/shop/apps/web/node_modules`,
      `${ROOT}/acme/shop/vendor/lib/node_modules`,
      `${ROOT}/acme/shop-feature-x/node_modules`,
      `${ROOT}/acme/sandbox/node_modules`,
    ],
    sizes: {
      [`${ROOT}/acme/shop/node_modules`]: 1953125, // 2.0e9 bytes
      [`${ROOT}/acme/shop/apps/web/node_modules`]: 976563, // 1.0e9 bytes
      [`${ROOT}/acme/shop/vendor/lib/node_modules`]: 292969, // 300e6 bytes
      [`${ROOT}/acme/shop-feature-x/node_modules`]: 1464844, // 1.5e9 bytes
      [`${ROOT}/acme/sandbox/node_modules`]: 488282, // 500e6 bytes
    },
    // shop is a repo (.git directory), shop-feature-x a worktree (.git file), vendor/lib a submodule (.git file) inside shop.
    gitDirs: [`${ROOT}/acme/shop/.git`],
    gitFiles: [`${ROOT}/acme/shop-feature-x/.git`, `${ROOT}/acme/shop/vendor/lib/.git`],
    mtimes: { [`${ROOT}/acme/shop`]: NOW - 5 * DAY, [`${ROOT}/acme/shop-feature-x`]: NOW - 5 * DAY, [`${ROOT}/acme`]: NOW - 5 * DAY },
  })
  await open($)

  const text = await slash($)

  const projectLines = text.split('\n').filter(line => line.includes('untouched'))
  expect(projectLines).toHaveLength(3)
  // shop: 2.0 + 1.0 + 0.3 = 3.3 GB, the submodule is not a project of its own.
  const shop = projectLines.find(line => /Repositories\/acme\/shop\s/.test(line)) ?? ''
  expect(shop).toContain('3.3 GB')
  expect(shop).toContain('node_modules 2.0 GB')
  expect(shop).toContain('apps/web/node_modules 1.0 GB')
  expect(shop).toContain('vendor/lib/node_modules 300 MB')
  expect(shop).not.toContain('1.5 GB')
  // The worktree is a project next to it, its node_modules not merged into shop's.
  const worktree = projectLines.find(line => /Repositories\/acme\/shop-feature-x\s/.test(line)) ?? ''
  expect(worktree).toContain('1.5 GB')
  expect(worktree).toContain('node_modules 1.5 GB')
  expect(worktree).not.toContain('apps/web')
  // No repo above sandbox: it falls back to the first-level folder, acme.
  const fallback = projectLines.find(line => /Repositories\/acme\s/.test(line)) ?? ''
  expect(fallback).toContain('500 MB')
  expect(fallback).toContain('sandbox/node_modules 500 MB')
  const stats = state.runs.filter(run => run.argv[0] === 'stat').map(run => run.argv[3])
  expect(stats.sort()).toEqual([`${ROOT}/acme`, `${ROOT}/acme/shop`, `${ROOT}/acme/shop-feature-x`])
  // Worktree discovery asks the repos holding a .git directory, never a worktree or a submodule.
  // (changed assertion: it counted every git run, and the age of each project now asks `git log` too.)
  expect(state.runs.filter(run => run.argv[0] === 'git' && run.argv[3] === 'worktree').map(run => run.argv[2])).toEqual([`${ROOT}/acme/shop`])
})

test('the sweep is one find per root that prunes .git and the artifacts and follows no link', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, { found: [`${ROOT}/app/node_modules`], sizes: { [`${ROOT}/app/node_modules`]: 1 * GB } })
  await open($)

  await slash($)

  const finds = runsOf(state, 'find')
  expect(finds).toHaveLength(1)
  expect(finds[0]?.inner[1]).toBe(ROOT)
  expect(finds[0]?.inner).toEqual(expect.arrayContaining(['-prune', '.git', 'node_modules']))
  expect(finds[0]?.inner).not.toContain('-L')
  expect(finds[0]?.inner).not.toContain('-follow')
})

test('a command for a path with spaces keeps the leading ~/ unquoted and quotes the rest, so it pastes and works', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  host(on, {
    found: [`${ROOT}/my app/node_modules`],
    sizes: { [`${ROOT}/my app/node_modules`]: 1 * GB },
    gitDirs: [`${ROOT}/my app/.git`],
  })
  await open($)

  const text = await slash($)

  const command = text.split('\n').find(line => line.includes('rm -rf') && line.includes('my')) ?? ''
  const raw = command.slice(command.indexOf('rm -rf ') + 'rm -rf '.length).trimStart()
  expect(raw.startsWith('~/')).toBe(true)
  expect(firstShellWord(raw)).toBe('~/Repositories/my app/node_modules')
  expect(text).not.toContain('/Users/dev')
})

test('the sweep find and every quick-pass du run with a 300000 ms timeout', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF, [`${ROOT}/app/node_modules`]: 1 * GB },
    found: [`${ROOT}/app/node_modules`],
  })
  await open($)

  await slash($)

  const finds = runsOf(state, 'find')
  const dus = runsOf(state, 'du').filter(run => run.inner[1] === '-sk')
  // Both the spot measurement and the project artifacts went through du.
  expect(finds.length).toBeGreaterThan(0)
  expect(dus.length).toBeGreaterThanOrEqual(2)
  expect(finds.map(run => run.timeoutMs)).toEqual(finds.map(() => 300000))
  expect(dus.map(run => run.timeoutMs)).toEqual(dus.map(() => 300000))
})

test('a root whose find fails or times out is listed under "Not measured" as timed out or failed, the rest of the report stays', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF }, findFails: true })
  await open($)

  const text = await slash($)

  expect(runsOf(state, 'find').length).toBeGreaterThan(0)
  const at = text.search(/not measured/i)
  expect(at).toBeGreaterThan(-1)
  const line = lineWith(text.slice(at), 'Repositories')
  expect(line).toContain('(timed out or failed)')
  expect(line).not.toBe('')
  expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toBe('')
})

test('a root whose find answers is not listed as not measured', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  host(on, { sizes: { [`${ROOT}/app/node_modules`]: 1 * GB }, found: [`${ROOT}/app/node_modules`] })
  await open($)

  expect(await slash($)).not.toContain('timed out or failed')
})

test('a symlinked node_modules is skipped: not listed, not measured, not reclaimable', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    found: [`${ROOT}/linked/node_modules`, `${ROOT}/legit/node_modules`],
    symlinks: [`${ROOT}/linked/node_modules`],
    sizes: { [`${ROOT}/linked/node_modules`]: 5 * GB, [`${ROOT}/legit/node_modules`]: 1 * GB },
  })
  await open($)

  const text = await slash($)

  expect(text).toContain('legit')
  expect(text).toContain('1.0 GB')
  expect(text).not.toContain('linked')
  expect(duPaths(state)).not.toContain(`${ROOT}/linked/node_modules`)
})

test('a prunable git worktree gets git worktree prune, a repo without one gets nothing', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    gitDirs: [`${ROOT}/app/.git`, `${ROOT}/clean/.git`],
    worktrees: {
      [`${ROOT}/app`]: `worktree ${ROOT}/app\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n\nworktree ${ROOT}/app-old\nHEAD 2222222222222222222222222222222222222222\ndetached\nprunable gitdir file points to non-existent location\n`,
      [`${ROOT}/clean`]: `worktree ${ROOT}/clean\nHEAD 3333333333333333333333333333333333333333\nbranch refs/heads/main\n`,
    },
  })
  await open($)

  const text = await slash($)

  expect(state.runs.map(run => run.argv)).toContainEqual(['git', '-C', `${ROOT}/app`, 'worktree', 'list', '--porcelain'])
  expect(state.runs.map(run => run.argv)).toContainEqual(['git', '-C', `${ROOT}/clean`, 'worktree', 'list', '--porcelain'])
  expect(text).toContain('app-old')
  expect(text).toMatch(/git (-C ~\/Repositories\/app )?worktree prune/)
  expect(text.match(/worktree prune/g)).toHaveLength(1)
  expect(text).not.toContain('/Users/dev')
})

const deepFixture = () => {
  const folders = Array.from({ length: 16 }, (_, index) => {
    const n = String(index + 1).padStart(2, '0')

    return `${(20 - (index + 1)) * GB}\t/Users/dev/folder-${n}\n`
  }).join('')

  return `${60 * GB}\t/Users/dev/Library/CloudStorage\n${folders}${300 * GB}\t/Users/dev\n`
}

test('/disk deep answers at once, a second one starts nothing, and the finished scan is toasted and shown by /disk', async ($, on) => {
  const state = host(on, { deepDu: deepFixture(), bigFiles: ['/Users/dev/vm/disk.img'], sizes: { '/Users/dev/vm/disk.img': 12 * GB } })
  await open($)
  let release!: () => void
  state.gate = new Promise<void>(resolve => {
    release = resolve
  })

  let isAnswered = false
  const first = slash($, 'deep').then(text => {
    isAnswered = true

    return text
  })
  await state.clock.settle()
  // The deep du is still held, the command already answered.
  expect(isAnswered).toBe(true)
  const started = await first
  expect(started).toMatch(/started/i)
  expect(started).toMatch(/minutes/i)
  expect(started).toContain('/disk')
  expect(await slash($, 'deep')).toMatch(/already|running|in progress/i)
  expect(deepDuRuns(state)).toHaveLength(1)

  release()
  await state.clock.settle()

  expect(state.told.some(text => /deep/i.test(text))).toBe(true)
  const deep = deepDuRuns(state)[0]
  expect(deep?.inner).toEqual(['du', '-x', '-k', '-d', '3', '/Users/dev'])
  expect(deep?.timeoutMs).toBe(600000)
  expect(deep?.wrapper).toEqual(['taskpolicy', '-b'])
  const find = runsOf(state, 'find').find(run => run.inner.includes('-size'))
  expect(find?.inner).toEqual(expect.arrayContaining(['/Users/dev', '-xdev', '-size', '+1G']))
  const text = await slash($)
  expect(text).toContain('folder-01')
  expect(text).toContain('folder-15')
  expect(text).not.toContain('folder-16')
  expect(text).not.toContain('CloudStorage')
  expect(lineWith(text, 'disk.img', '12.0 GB')).not.toBe('')
  expect(text).toMatch(/ago|just now/i)
})

test('the /disk deep suggestion is not printed while a deep result under 24 h old is stored, and comes back once it is older', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/Downloads': 330 * GB }, deepDu: deepFixture() })
  await open($)
  // Used 450 GB, measured about 330 GB: 120 GB (26.7%) unaccounted, so the suggestion shows before any deep scan.
  expect(await slash($)).toMatch(/\/disk deep scans/i)

  await slash($, 'deep')
  await state.clock.settle()

  const fresh = await slash($, 'refresh')
  expect(fresh).toMatch(/unaccounted[^\n]*120\.0 GB/i)
  expect(fresh).toContain('folder-01')
  expect(fresh).not.toMatch(/\/disk deep scans/i)

  await state.clock.advance(DAY + 60 * 1000)
  const stale = await slash($, 'refresh')
  expect(stale).toMatch(/unaccounted[^\n]*120\.0 GB/i)
  expect(stale).toMatch(/\/disk deep scans/i)
})

test('a deep scan that fails or times out is reported as such, never as 0', async ($, on) => {
  const state = host(on, {})
  await open($)

  expect(await slash($, 'deep')).toMatch(/started/i)
  await state.clock.settle()

  expect(state.told.some(text => /deep/i.test(text) && /(fail|error|time|not complete|did not)/i.test(text))).toBe(true)
  const text = await slash($)
  expect(text).toMatch(/deep[^\n]*(fail|error|timed out|did not finish|not complete)/i)
  expect(text).not.toMatch(/folder-/)
})

test('/disk reuses the quick pass for 10 minutes, /disk refresh measures again, and so does /disk after 10 minutes', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF } })
  await open($)

  expect(lineWith(await slash($), 'npm cache clean', '1.5 GB')).not.toBe('')
  const measured = duPaths(state).length
  expect(measured).toBeGreaterThan(0)

  await state.clock.advance(5 * 60 * 1000)
  state.sizes['/Users/dev/.npm/_cacache'] = 2 * GB
  const cached = await slash($)
  expect(lineWith(cached, 'npm cache clean', '1.5 GB')).not.toBe('')
  expect(cached).toMatch(/measured 5 min ago/i)
  expect(cached).toContain('/disk refresh')
  expect(duPaths(state)).toHaveLength(measured)

  expect(lineWith(await slash($, 'refresh'), 'npm cache clean', '2.0 GB')).not.toBe('')
  expect(duPaths(state).length).toBeGreaterThan(measured)

  await state.clock.advance(11 * 60 * 1000)
  state.sizes['/Users/dev/.npm/_cacache'] = 3 * GB
  expect(lineWith(await slash($), 'npm cache clean', '3.0 GB')).not.toBe('')
})

test('the report ends with what changed since the previous scan: free space and the categories that grew', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': 1 * GB, '/Users/dev/.Trash': 3 * GB } })
  await open($)
  expect(await slash($)).not.toMatch(/\bSince\b/)

  await state.clock.advance(DAY)
  state.freeBytes = Math.round(45.8 * GBYTES)
  state.sizes['/Users/dev/.npm/_cacache'] = 2 * GB
  state.sizes['/Users/dev/.Trash'] = 2 * GB
  const text = await slash($, 'refresh')

  const since = text.split('\n').find(line => line.startsWith('Since')) ?? ''
  expect(since).toMatch(/^Since 2026-12-15: free space [−-]4\.2 GB; grew most:/)
  expect(since).toMatch(/npm[^,\n]*\+1\.0 GB/i)
  expect(since).not.toContain('Trash')
})

test('the disk_report tool is registered read-only and returns the same text as /disk', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF } })
  await open($)

  const spec = state.tools.find(tool => tool.name === 'disk_report')
  expect(spec?.isReadOnly).toBe(true)
  expect(spec?.description ?? '').not.toBe('')
  const answer = await $.tool.call({ tool: 'disk_report' } as never)
  const asText = (value: any) => String(value?.text ?? (typeof value?.result === 'string' ? value.result : value?.result?.text ?? ''))
  const strip = (text: string) => text.split('\n').filter(line => !/measured \d+ min ago|just now/i.test(line)).join('\n')

  expect(lineWith(asText(answer), 'npm cache clean', '1.5 GB')).not.toBe('')
  expect(strip(asText(answer))).toBe(strip(await slash($)))
})

test('at session start free space under lowFreePercent raises one toast and only the volume is probed', async ($, on) => {
  const state = host(on, { freeBytes: 40 * GBYTES })

  await open($)

  expect(state.told).toHaveLength(1)
  expect(state.told[0]).toMatch(/Disk: 40(\.0)? GB free \(8%\)/)
  expect(state.told[0]).toContain('/disk')
  expect(runsOf(state, 'diskutil')).toHaveLength(1)
  expect(state.runs.filter(run => !['diskutil', 'sh', 'which'].includes(run.inner[0] ?? ''))).toEqual([])
})

test('at session start free space over lowFreePercent raises no toast', async ($, on) => {
  const state = host(on, { freeBytes: 60 * GBYTES })

  await open($)

  expect(runsOf(state, 'diskutil')).toHaveLength(1)
  expect(state.told).toEqual([])
})

test('lowFreePercent 0 turns the start warning off', { options: { lowFreePercent: 0 } }, async ($, on) => {
  const state = host(on, { freeBytes: 15 * GBYTES })

  await open($)

  expect(state.told).toEqual([])
  expect(state.registered).toContain('disk')
})

test('on Windows /disk says it is not supported and probes nothing', async ($, on) => {
  const state = host(on, { platform: 'windows' })
  await open($)

  expect(await slash($)).toMatch(/\/disk is not supported on this system yet/i)
  expect(state.told).toEqual([])
  expect(state.runs.filter(run => ['du', 'find', 'diskutil', 'df', 'docker', 'git'].includes(run.inner[0] ?? ''))).toEqual([])
})

test('nothing is ever deleted: no rm, prune or other command beyond the read-only probes runs', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, {
    docker: DOCKER_DF,
    sizes: { '/Users/dev/.Trash': 2 * GB, '/Users/dev/.npm/_cacache': GB_AND_HALF, [`${ROOT}/app/node_modules`]: 1 * GB },
    found: [`${ROOT}/app/node_modules`],
    gitDirs: [`${ROOT}/app/.git`],
    worktrees: { [`${ROOT}/app`]: `worktree ${ROOT}/app\nHEAD 1111\nbranch refs/heads/main\n\nworktree ${ROOT}/app-old\nHEAD 2222\ndetached\nprunable gone\n` },
    deepDu: deepFixture(),
  })
  await open($)

  const text = await slash($)
  await slash($, 'refresh')
  await slash($, 'deep')
  await state.clock.settle()

  // The commands are printed for the user, not run.
  expect(text).toContain('npm cache clean --force')
  expect(state.unknown).toEqual([])
  const mutating = state.runs.filter(run => {
    const [bin = '', ...args] = run.inner

    return (
      ['rm', 'rmdir', 'mv', 'unlink', 'trash', 'kill', 'killall'].includes(bin) ||
      args.some(arg => /^(prune|purge|cleanup|delete|remove|rm|--force|-delete|-exec|-execdir|-ok)$/.test(arg))
    )
  })
  expect(mutating).toEqual([])
  expect(runsOf(state, 'docker').every(run => run.inner.join(' ') === 'docker system df')).toBe(true)
})

test('on macOS the measuring du and find run under taskpolicy -b, the volume probe does not', async ($, on) => {
  const ROOT = '/Users/dev/Repositories'
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF }, found: [`${ROOT}/app/node_modules`] })
  await open($)

  await slash($)

  const measuring = [...runsOf(state, 'du'), ...runsOf(state, 'find')]
  expect(measuring.length).toBeGreaterThan(1)
  expect(measuring.map(run => run.wrapper)).toEqual(measuring.map(() => ['taskpolicy', '-b']))
  expect(runsOf(state, 'diskutil')[0]?.wrapper).toEqual([])
  expect(state.runs.map(run => run.argv)).toContainEqual(['which', 'taskpolicy'])
})

test('without taskpolicy the measuring commands run plain, and still measure', async ($, on) => {
  const state = host(on, { sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF }, wrappersMissing: ['taskpolicy'] })
  await open($)

  const text = await slash($)

  expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toBe('')
  expect(runsOf(state, 'du').length).toBeGreaterThan(0)
  expect(runsOf(state, 'du').every(run => run.wrapper.length === 0)).toBe(true)
  expect(state.runs.some(run => run.argv[0] === 'taskpolicy')).toBe(false)
})

const ROOT = '/Users/dev/Repositories'
const BUILD_LIKE = ['build', 'dist', 'target', 'coverage', 'Pods', '.gradle', 'DerivedData']
const TRACKED_NOTE = '(tracked by git or not ignored: check before deleting)'
const asText = (value: any) => String(value?.text ?? (typeof value?.result === 'string' ? value.result : (value?.result?.text ?? '')))

for (const name of BUILD_LIKE) {
  test(`${name} gets its rm -rf only when git ignores it, otherwise the size with a "check before deleting" note and no command`, async ($, on) => {
    const state = host(on, {
      found: [`${ROOT}/ignored-app/${name}`, `${ROOT}/tracked-app/${name}`, `${ROOT}/nested-app/apps/web/${name}`],
      sizes: {
        [`${ROOT}/ignored-app/${name}`]: 1 * GB,
        [`${ROOT}/tracked-app/${name}`]: 1 * GB,
        [`${ROOT}/nested-app/apps/web/${name}`]: 1 * GB,
      },
      gitDirs: [`${ROOT}/ignored-app/.git`, `${ROOT}/tracked-app/.git`, `${ROOT}/nested-app/.git`],
      ignored: [`${ROOT}/ignored-app/${name}`, `${ROOT}/nested-app/apps/web/${name}`],
    })
    await open($)

    const text = await slash($)

    const argvs = state.runs.map(one => one.argv)
    expect(argvs).toContainEqual(['git', '-C', `${ROOT}/ignored-app`, 'check-ignore', '-q', name])
    // The path is relative to the project, not to the root.
    expect(argvs).toContainEqual(['git', '-C', `${ROOT}/nested-app`, 'check-ignore', '-q', `apps/web/${name}`])
    expect(text).toContain(`rm -rf ~/Repositories/ignored-app/${name}`)
    expect(text).toContain(`rm -rf ~/Repositories/nested-app/apps/web/${name}`)
    expect(text).not.toContain(`rm -rf ~/Repositories/tracked-app/${name}`)
    const notes = text.split('\n').filter(line => line.includes(TRACKED_NOTE))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(name)
    expect(notes[0]).toContain('1.0 GB')
    expect(lineWith(text, '~/Repositories/ignored-app', 'untouched')).not.toContain(TRACKED_NOTE)
    expect(lineWith(text, '~/Repositories/nested-app', 'untouched')).not.toContain(TRACKED_NOTE)
  })
}

test('node_modules, .next, .turbo and .nuxt keep their rm -rf command whatever git says, with no note', async ($, on) => {
  host(on, {
    found: [`${ROOT}/app-a/node_modules`, `${ROOT}/app-a/.turbo`, `${ROOT}/app-b/.next`, `${ROOT}/app-b/.nuxt`],
    sizes: {
      [`${ROOT}/app-a/node_modules`]: 1 * GB,
      [`${ROOT}/app-a/.turbo`]: 1 * GB,
      [`${ROOT}/app-b/.next`]: 1 * GB,
      [`${ROOT}/app-b/.nuxt`]: 1 * GB,
    },
    gitDirs: [`${ROOT}/app-a/.git`, `${ROOT}/app-b/.git`],
  })
  await open($)

  const text = await slash($)

  for (const path of ['app-a/node_modules', 'app-a/.turbo', 'app-b/.next', 'app-b/.nuxt']) expect(text).toContain(`rm -rf ~/Repositories/${path}`)
  expect(text).not.toContain(TRACKED_NOTE)
})

test('an artifact directly under a root, with no project folder, is never offered for deletion', async ($, on) => {
  host(on, {
    found: [`${ROOT}/build`, `${ROOT}/node_modules`, `${ROOT}/app/node_modules`],
    sizes: { [`${ROOT}/build`]: 1 * GB, [`${ROOT}/node_modules`]: 1 * GB, [`${ROOT}/app/node_modules`]: 1 * GB },
    gitDirs: [`${ROOT}/app/.git`],
  })
  await open($)

  const text = await slash($)

  expect(text).toContain('rm -rf ~/Repositories/app/node_modules')
  expect(text).not.toContain('rm -rf ~/Repositories/build')
  expect(text).not.toContain('rm -rf ~/Repositories/node_modules')
})

test('Claude Code transcripts: only old .jsonl files are targeted, [review], "/resume loses them", never an rm -rf of the project folders', async ($, on) => {
  host(on, { sizes: { '/Users/dev/.claude/projects': 2 * GB } })
  await open($)

  const text = await slash($)

  const line = lineWith(text, '.jsonl')
  expect(line).toContain("find ~/.claude/projects -name '*.jsonl' -mtime +30 -delete")
  expect(line).toContain('2.0 GB')
  expect(line).toMatch(/review/i)
  expect(line).not.toMatch(/\bsafe\b/i)
  expect(line).toContain('/resume loses them')
  expect(text).not.toMatch(/rm -rf[^\n]*\.claude\/projects/)
})

test('Logs are [review], not safe', async ($, on) => {
  host(on, { sizes: { '/Users/dev/Library/Logs': 1 * GB } })
  await open($)

  const line = lineWith(await slash($), 'Logs', '1.0 GB')

  expect(line).not.toBe('')
  expect(line).toMatch(/review/i)
  expect(line).not.toMatch(/\bsafe\b/i)
})

test('Simulators and the pnpm store read "up to <size>" since their command frees only part, other lines do not', async ($, on) => {
  host(on, {
    sizes: {
      '/Users/dev/Library/Developer/CoreSimulator/Devices': 3 * GB,
      '/Users/dev/Library/pnpm/store': 2 * GB,
      '/Users/dev/.npm/_cacache': GB_AND_HALF,
    },
  })
  await open($)

  const text = await slash($)

  expect(lineWith(text, 'Simulators')).toMatch(/up to\s+3\.0 GB/)
  expect(lineWith(text, 'pnpm store prune')).toMatch(/up to\s+2\.0 GB/)
  expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toMatch(/up to/)
})

test('on Linux the GNU du stderr "cannot read directory \'<path>/x\'" marks that path partly measured, only that one', async ($, on) => {
  host(on, {
    platform: 'linux',
    sizes: { '/home/dev/.npm/_cacache': GB_AND_HALF },
    gnuPartial: { '/home/dev/.cache/yarn': 2 * GB },
  })
  await open($)

  const text = await slash($)

  const yarn = lineWith(text, 'yarn cache clean', '2.0 GB')
  expect(yarn).not.toBe('')
  expect(yarn).toMatch(/partly/i)
  expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toMatch(/partly/i)
})

test('the age of a project is its last commit time (git log), the folder mtime only when git log fails', async ($, on) => {
  const state = host(on, {
    found: [`${ROOT}/committed/node_modules`, `${ROOT}/nocommit/node_modules`, `${ROOT}/busy/node_modules`],
    sizes: { [`${ROOT}/committed/node_modules`]: 1 * GB, [`${ROOT}/nocommit/node_modules`]: 1 * GB, [`${ROOT}/busy/node_modules`]: 1 * GB },
    gitDirs: [`${ROOT}/committed/.git`, `${ROOT}/nocommit/.git`, `${ROOT}/busy/.git`],
    // Old commit, fresh folder: 200 days is 6 months. Fresh commit, old folder: 2 days. No commit: the folder, 120 days is 4 months.
    commits: { [`${ROOT}/committed`]: NOW - 200 * DAY, [`${ROOT}/busy`]: NOW - 2 * DAY },
    mtimes: { [`${ROOT}/committed`]: NOW - 1 * DAY, [`${ROOT}/busy`]: NOW - 200 * DAY, [`${ROOT}/nocommit`]: NOW - 120 * DAY },
  })
  await open($)

  const text = await slash($)

  expect(state.runs.map(one => one.argv)).toContainEqual(['git', '-C', `${ROOT}/committed`, 'log', '-1', '--format=%ct'])
  const committed = lineWith(text, '~/Repositories/committed', 'untouched')
  expect(committed).toContain('untouched 6 months')
  expect(committed).toMatch(/stale/i)
  const busy = lineWith(text, '~/Repositories/busy', 'untouched')
  expect(busy).toContain('untouched 2 days')
  expect(busy).not.toMatch(/stale/i)
  expect(lineWith(text, '~/Repositories/nocommit', 'untouched')).toContain('untouched 4 months')
  expect(state.runs.map(one => one.argv)).toContainEqual(['stat', '-f', '%m', `${ROOT}/nocommit`])
})

test('a du batch that fails or times out puts the project artifacts it held under "Not measured", never drops them', async ($, on) => {
  host(on, {
    found: [`${ROOT}/big/node_modules`, `${ROOT}/big/.next`],
    sizes: { [`${ROOT}/big/node_modules`]: 2 * GB, [`${ROOT}/big/.next`]: 1 * GB },
    duFails: [`${ROOT}/big/node_modules`],
  })
  await open($)

  const text = await slash($)

  const at = text.search(/not measured/i)
  expect(at).toBeGreaterThan(-1)
  expect(text.slice(at)).toContain('Repositories/big/node_modules')
  expect(text.slice(at)).toContain('Repositories/big/.next')
  expect(lineWith(text.slice(at), 'Repositories/big/node_modules')).not.toMatch(/\b0 (B|KB|MB|GB)\b/)
  expect(text.slice(0, at)).not.toContain('Repositories/big')
})

test('on Linux used space is the Used column of df, not total minus available (reserved blocks)', async ($, on) => {
  host(on, {
    platform: 'linux',
    totalBytes: 500 * GBYTES,
    freeBytes: 50 * GBYTES,
    usedBytes: 400 * GBYTES,
    sizes: { '/home/dev/.local/share/Trash': 2 * GB, '/home/dev/.npm/_cacache': GB_AND_HALF, '/home/dev/Downloads': 3 * GB },
  })
  await open($)

  const text = await slash($)

  expect(lineWith(text, 'Disk:')).toContain('400.0 GB used')
  // 400 GB used, 6.5 GB measured: 393.5 GB unaccounted (not 443.5).
  expect(text).toMatch(/unaccounted[^\n]*393\.5 GB/i)
})

test('a root given with a trailing slash yields paths, commands and probes without //', { options: { projectRoots: '~/Repositories/' } }, async ($, on) => {
  const state = host(on, { found: [`${ROOT}/app/node_modules`], sizes: { [`${ROOT}/app/node_modules`]: 1 * GB } })
  await open($)

  const text = await slash($)

  expect(text).toContain('rm -rf ~/Repositories/app/node_modules')
  expect(text).not.toContain('//')
  expect(state.runs.filter(one => one.argv.some(arg => arg.includes('//')))).toEqual([])
})

test('a /disk, a second /disk and the disk_report tool started while a quick pass runs share it: one set of probes', async ($, on) => {
  const state = host(on, { docker: DOCKER_DF, sizes: { '/Users/dev/.npm/_cacache': GB_AND_HALF } })
  await open($)
  const diskutilBefore = runsOf(state, 'diskutil').length
  let release!: () => void
  state.quickGate = new Promise<void>(resolve => {
    release = resolve
  })

  const first = slash($)
  const second = slash($)
  const tool = $.tool.call({ tool: 'disk_report' } as never)
  await state.clock.settle()
  release()
  await state.clock.settle()
  const texts = [await first, await second, asText(await tool)]

  for (const text of texts) expect(lineWith(text, 'npm cache clean', '1.5 GB')).not.toBe('')
  expect(runsOf(state, 'diskutil').length - diskutilBefore).toBe(1)
  expect(runsOf(state, 'tmutil')).toHaveLength(1)
  expect(runsOf(state, 'sysctl')).toHaveLength(1)
  expect(runsOf(state, 'docker')).toHaveLength(1)
  expect(runsOf(state, 'find')).toHaveLength(1)
  expect(new Set(duPaths(state)).size).toBe(duPaths(state).length)
})

test('history: Docker keeps the key "Docker" when it moves from docker system df to the VM disk file', async ($, on) => {
  const state = host(on, { docker: DOCKER_DF, sizes: { [DOCKER_RAW]: 20 * GB } })
  await open($)
  await slash($)

  await state.clock.advance(DAY)
  state.docker = undefined
  const text = await slash($, 'refresh')

  const since = text.split('\n').find(line => line.startsWith('Since')) ?? ''
  expect(since).toMatch(/grew most:[^\n]*\bDocker \+/)
  expect(since).not.toContain('VM')
})

test('history: all projects count under one "Projects" key, so a project entering the list reads as Projects growth, not per artifact', async ($, on) => {
  const state = host(on, {
    found: [`${ROOT}/a/node_modules`, `${ROOT}/b/node_modules`],
    sizes: { [`${ROOT}/a/node_modules`]: 1 * GB, [`${ROOT}/b/node_modules`]: 2 * GB },
  })
  await open($)
  await slash($)

  await state.clock.advance(DAY)
  state.found.push(`${ROOT}/c/node_modules`)
  state.sizes[`${ROOT}/c/node_modules`] = GB_AND_HALF
  const text = await slash($, 'refresh')

  const since = text.split('\n').find(line => line.startsWith('Since')) ?? ''
  expect(since).toMatch(/grew most:[^\n]*\bProjects \+1\.5 GB/)
  expect(since).not.toContain('node_modules')
})
