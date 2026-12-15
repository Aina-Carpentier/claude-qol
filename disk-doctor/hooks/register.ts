import type { EngineInterface, Register } from 'claude-code'
import {
  type Deep,
  type HistoryEntry,
  type Item,
  type Project,
  type Quick,
  type Sized,
  type Volume,
  NOT_SUPPORTED,
  formatHistoryLine,
  formatReport,
  humanSize,
  parseDf,
  parseDiskutilPlist,
  parseDockerDf,
  parseDu,
  parseSwapUsed,
  parseTmutilSnapshots,
  parseWorktrees,
  rankProjects,
  selectItems,
  topFolders,
} from './parse'

type Spot = { label: string; path: string; safety: Item['safety']; command: string; isRest?: true; isUpTo?: true }

const CACHE_MS = 10 * 60 * 1000
const HISTORY_MIN_GAP_MS = 60 * 60 * 1000
const HISTORY_SIZE = 30
const DOCKER_TIMEOUT_MS = 5000
const DEEP_TIMEOUT_MS = 600_000
const QUICK_TIMEOUT_MS = 300_000
const DU_BATCH = 50
const TOP_FOLDERS = 15
const TOP_FILES = 10
const ARTIFACTS = ['node_modules', '.next', '.turbo', '.nuxt', 'dist', 'build', 'target', 'coverage', '.gradle', 'Pods', 'DerivedData']
// Build output can be tracked by git: these are deletable only when git ignores them.
const BUILD_LIKE = new Set(['build', 'dist', 'target', 'coverage', 'Pods', '.gradle', 'DerivedData'])
const MIN_ARTIFACT_BYTES = 100e6
const DOCKER_VM = 'Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw'
const PROTECTED_HINT = 'macOS protects it: grant your terminal Full Disk Access, or check it in Finder'

const shortPath = (home: string, path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)

const spotsOf = (isMac: boolean): Spot[] => {
  const spot = (label: string, path: string, safety: Item['safety'], command: string): Spot => ({ label, path, safety, command })
  const xcode = 'Library/Developer/Xcode'

  return [
    spot('Trash', isMac ? '.Trash' : '.local/share/Trash', 'review', `rm -rf ${isMac ? '~/.Trash' : '~/.local/share/Trash'}/*`),
    spot('npm cache', '.npm/_cacache', 'safe', 'npm cache clean --force'),
    spot('Yarn cache', isMac ? 'Library/Caches/Yarn' : '.cache/yarn', 'safe', 'yarn cache clean'),
    spot('Yarn Berry cache', '.yarn/berry/cache', 'safe', 'yarn cache clean'),
    { ...spot('pnpm store', isMac ? 'Library/pnpm/store' : '.local/share/pnpm/store', 'safe', 'pnpm store prune'), isUpTo: true as const },
    spot('Bun cache', '.bun/install/cache', 'safe', 'bun pm cache rm'),
    spot('pip cache', isMac ? 'Library/Caches/pip' : '.cache/pip', 'safe', 'pip cache purge'),
    spot('Gradle caches', '.gradle/caches', 'safe', 'rm -rf ~/.gradle/caches'),
    spot('Cargo registry', '.cargo/registry', 'safe', 'cargo cache -a, or rm -rf ~/.cargo/registry'),
    spot('Go module cache', 'go/pkg/mod', 'safe', 'go clean -modcache'),
    spot('Android emulators', '.android/avd', 'review', 'delete the unused AVDs in Android Studio'),
    spot('Claude Code transcripts', '.claude/projects', 'review', "find ~/.claude/projects -name '*.jsonl' -mtime +30 -delete  (/resume loses them)"),
    ...(isMac
      ? [
          spot('Homebrew cache', 'Library/Caches/Homebrew', 'safe', 'brew cleanup -s'),
          spot('CocoaPods cache', 'Library/Caches/CocoaPods', 'safe', 'pod cache clean --all'),
          spot('Xcode DerivedData', `${xcode}/DerivedData`, 'safe', `rm -rf ~/${xcode}/DerivedData`),
          spot('Xcode Archives', `${xcode}/Archives`, 'review', `rm -rf the old ones in ~/${xcode}/Archives`),
          spot('iOS DeviceSupport', `${xcode}/iOS DeviceSupport`, 'review', `rm -rf the old versions in ~/${xcode}/iOS\\ DeviceSupport`),
          { ...spot('Simulators', 'Library/Developer/CoreSimulator/Devices', 'safe', 'xcrun simctl delete unavailable'), isUpTo: true as const },
          spot('Android SDK', 'Library/Android/sdk', 'review', 'remove unused SDK versions in Android Studio'),
          spot('Logs', 'Library/Logs', 'review', 'rm -rf ~/Library/Logs/*'),
          { ...spot('Other app caches', 'Library/Caches', 'review', 'review ~/Library/Caches, app by app'), isRest: true as const },
        ]
      : [
          spot('Android SDK', 'Android/Sdk', 'review', 'remove unused SDK versions in Android Studio'),
          { ...spot('Other app caches', '.cache', 'review', 'review ~/.cache, folder by folder'), isRest: true as const },
        ]),
    spot('Downloads', 'Downloads', 'review', 'ls -lhS ~/Downloads | head'),
  ]
}

const run = async ($: EngineInterface, argv: string[], init?: { timeoutMs: number }) => {
  try {
    return await $.process.run(argv, init)
  } catch {
    return undefined
  }
}

const exists = async ($: EngineInterface, path: string) => (await run($, ['test', '-e', path]))?.exitCode === 0

const homeOf = async ($: EngineInterface) => {
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)

  return env.HOME || (await run($, ['sh', '-c', 'printf %s "$HOME"']))?.stdout || ''
}

const lowPriority = async ($: EngineInterface, isMac: boolean) => {
  const has = async (bin: string) => (await run($, ['which', bin]))?.exitCode === 0
  if (isMac) return (await has('taskpolicy')) ? ['taskpolicy', '-b'] : []
  const nice = (await has('nice')) ? ['nice', '-n', '19'] : []
  const ionice = (await has('ionice')) ? ['ionice', '-c3'] : []

  return [...nice, ...ionice]
}

const readVolume = async ($: EngineInterface, isMac: boolean, home: string): Promise<Volume | undefined> => {
  if (isMac) {
    const result = await run($, ['diskutil', 'info', '-plist', '/'])

    return result?.exitCode === 0 ? parseDiskutilPlist(result.stdout) : undefined
  }
  const result = await run($, ['df', '-kP', home])
  const row = result?.exitCode === 0 ? parseDf(result.stdout) : undefined

  // The Used column, not total minus available: reserved blocks are in neither.
  return row && { totalBytes: row.totalKb * 1024, freeBytes: row.freeKb * 1024, usedBytes: row.usedKb * 1024 }
}

// `du -sk` over many paths; a path with no line in the answer could not be measured.
const duBatches = async ($: EngineInterface, wrapper: string[], paths: string[]) => {
  const sizes = new Map<string, { kb: number; isPartial: boolean }>()
  const isProtected = new Set<string>()
  const unanswered = new Set<string>()
  for (let at = 0; at < paths.length; at += DU_BATCH) {
    const batch = paths.slice(at, at + DU_BATCH)
    const result = await run($, [...wrapper, 'du', '-sk', ...batch], { timeoutMs: QUICK_TIMEOUT_MS })
    if (!result) {
      batch.forEach(path => unanswered.add(path))
      continue
    }
    for (const path of batch) if (result.stderr.includes(`du: ${path}: Operation not permitted`)) isProtected.add(path)
    for (const entry of parseDu(result.stdout, result.exitCode)) {
      // du names on stderr the paths it could not read inside (BSD, then GNU wording); only those are partial.
      const isNamed = result.stderr.includes(`du: ${entry.path}`) || result.stderr.includes(`du: cannot read directory '${entry.path}`)
      sizes.set(entry.path, { kb: entry.kb, isPartial: entry.isPartial && isNamed })
    }
  }

  return { sizes, isProtected, unanswered }
}

const dockerItem = async ($: EngineInterface): Promise<Item | undefined> => {
  const result = await run($, ['docker', 'system', 'df'], { timeoutMs: DOCKER_TIMEOUT_MS })
  if (result?.exitCode !== 0) return undefined
  // `prune -a` never removes volumes, so they are not counted.
  const rows = parseDockerDf(result.stdout).filter(row => /^(Images|Containers|Build Cache)$/.test(row.type))
  const bytes = rows.reduce((sum, row) => sum + row.reclaimableBytes, 0)
  const total = rows.reduce((sum, row) => sum + row.sizeBytes, 0)

  return {
    label: 'Docker',
    bytes,
    safety: 'review',
    command: `docker system prune -a  (removes stopped containers, all unused images and build cache)  ${humanSize(bytes)} reclaimable of ${humanSize(total)}`,
  }
}

const measureSpots = async ($: EngineInterface, wrapper: string[], home: string, spots: Spot[]) => {
  const present: Spot[] = []
  const checks = await Promise.all(spots.map(spot => exists($, spot.path)))
  spots.forEach((spot, index) => checks[index] && present.push(spot))
  const { sizes, isProtected } = await duBatches($, wrapper, present.map(spot => spot.path))

  const items: Item[] = []
  const notMeasured: string[] = []
  for (const spot of present) {
    const size = sizes.get(spot.path)
    if (!size) {
      notMeasured.push(isProtected.has(spot.path) ? `${shortPath(home, spot.path)}  (${PROTECTED_HINT})` : shortPath(home, spot.path))
      continue
    }
    const inside = [...sizes].filter(([path]) => path.startsWith(`${spot.path}/`)).reduce((sum, [, one]) => sum + one.kb, 0)
    const kb = spot.isRest ? Math.max(0, size.kb - inside) : size.kb
    items.push({ label: spot.label, bytes: kb * 1024, safety: spot.safety, command: spot.command, isPartial: size.isPartial || undefined, isUpTo: spot.isUpTo })
  }

  return { items, notMeasured }
}

const isGitIgnored = async ($: EngineInterface, project: string, relative: string) =>
  (await run($, ['git', '-C', project, 'check-ignore', '-q', relative]))?.exitCode === 0

const epochMs = (result: { exitCode: number; stdout: string } | undefined) => {
  const seconds = parseInt(result?.stdout ?? '', 10)

  return result?.exitCode === 0 && Number.isFinite(seconds) ? seconds * 1000 : undefined
}

// The last commit time, else the folder mtime (no repo, no commit).
const lastActivityMs = async ($: EngineInterface, isMac: boolean, path: string, nowMs: number) =>
  epochMs(await run($, ['git', '-C', path, 'log', '-1', '--format=%ct'])) ??
  epochMs(await run($, isMac ? ['stat', '-f', '%m', path] : ['stat', '-c', '%Y', path])) ??
  nowMs

const sweepProjects = async ($: EngineInterface, wrapper: string[], isMac: boolean, home: string, roots: string[], nowMs: number) => {
  const artifactPaths: string[] = []
  const projectOf = new Map<string, string>()
  const notMeasured: string[] = []
  const gitFolders = new Set<string>()
  for (const root of roots) {
    if (!(await exists($, root))) continue
    // Any `.git` entry (a worktree has a file) and the artifact directories; both are pruned, links are not followed.
    const artifactNames = ARTIFACTS.flatMap((name, index) => (index === 0 ? ['-name', name] : ['-o', '-name', name]))
    const found = await run(
      $,
      [...wrapper, 'find', root, '(', '-name', '.git', '-o', '(', '-type', 'd', '(', ...artifactNames, ')', ')', ')', '-prune', '-print'],
      { timeoutMs: QUICK_TIMEOUT_MS },
    )
    // find exits non-zero when it skipped an unreadable folder but still prints the rest: only no answer is a failure.
    if (!found || (found.exitCode !== 0 && !found.stdout)) {
      notMeasured.push(`${shortPath(home, root)}  (timed out or failed)`)
      continue
    }
    const paths = found.stdout.split('\n').filter(Boolean)
    const rootGit = new Set<string>()
    for (const path of paths) {
      if (path.endsWith('/.git')) rootGit.add(path.slice(0, -'/.git'.length))
    }
    for (const path of paths) {
      if (path.endsWith('/.git')) continue
      const segments = path.slice(root.length + 1).split('/')
      const folders = segments.slice(0, -1).map((_, index) => `${root}/${segments.slice(0, index + 1).join('/')}`)
      artifactPaths.push(path)
      // The shallowest repo folder, else the first-level folder; an artifact right under the root belongs to the root itself.
      projectOf.set(path, folders.find(folder => rootGit.has(folder)) ?? (segments.length > 1 ? `${root}/${segments[0]}` : root))
    }
    rootGit.forEach(folder => gitFolders.add(folder))
  }

  const { sizes, unanswered } = await duBatches($, wrapper, artifactPaths)
  notMeasured.push(...artifactPaths.filter(path => unanswered.has(path)).map(path => shortPath(home, path)))
  const byProject = new Map<string, Project['artifacts']>()
  for (const [path, { kb }] of sizes) {
    if (kb * 1024 < MIN_ARTIFACT_BYTES) continue
    const project = projectOf.get(path) as string
    const name = path.slice(project.length + 1)
    const isDeletable = !roots.includes(project) && (!BUILD_LIKE.has(name.split('/').pop() as string) || (await isGitIgnored($, project, name)))
    byProject.set(project, [...(byProject.get(project) ?? []), { name, bytes: kb * 1024, isDeletable }])
  }
  const projects: Project[] = []
  for (const [path, artifacts] of byProject) {
    projects.push({
      path,
      totalBytes: artifacts.reduce((sum, one) => sum + one.bytes, 0),
      modifiedAtMs: await lastActivityMs($, isMac, path, nowMs),
      artifacts: artifacts.sort((a, b) => b.bytes - a.bytes),
    })
  }

  const prunable: Quick['prunable'] = []
  for (const repo of gitFolders) {
    // A `.git` file is a worktree or a submodule: only a repo, whose `.git` is a directory, lists worktrees.
    if ((await run($, ['test', '-d', `${repo}/.git`]))?.exitCode !== 0) continue
    const listed = await run($, ['git', '-C', repo, 'worktree', 'list', '--porcelain'])
    if (listed?.exitCode !== 0) continue
    for (const worktree of parseWorktrees(listed.stdout)) if (worktree.isPrunable) prunable.push({ repo, path: worktree.path })
  }

  return { projects: rankProjects(projects, nowMs), prunable, notMeasured }
}

const readList = async <T>($: EngineInterface, key: string) => (await $.store.get(key)) as T | undefined

const measure = async ($: EngineInterface, isMac: boolean, home: string, roots: string[], nowMs: number): Promise<Quick> => {
  const wrapper = await lowPriority($, isMac)
  const volume = await readVolume($, isMac, home)
  let snapshots = 0
  let swapBytes: number | undefined
  if (isMac) {
    const tmutil = await run($, ['tmutil', 'listlocalsnapshots', '/'])
    snapshots = tmutil?.exitCode === 0 ? parseTmutilSnapshots(tmutil.stdout).length : 0
    const swap = await run($, ['sysctl', '-n', 'vm.swapusage'])
    swapBytes = swap?.exitCode === 0 ? parseSwapUsed(swap.stdout) : undefined
  }

  // Docker is only asked, never started: without an answer its VM disk file is sized instead.
  const docker = await dockerItem($)
  const spots = [...spotsOf(isMac), ...(isMac && !docker ? [dockerVmSpot()] : [])].map(spot => ({ ...spot, path: `${home}/${spot.path}` }))
  const { items, notMeasured } = await measureSpots($, wrapper, home, spots)
  if (docker) items.push(docker)
  const { projects, prunable, notMeasured: sweepNotMeasured } = await sweepProjects($, wrapper, isMac, home, roots, nowMs)
  notMeasured.push(...sweepNotMeasured)

  // Stable keys, so the history compares like with like.
  const perCategory: Record<string, number> = {}
  for (const item of items) perCategory[item.label] = (perCategory[item.label] ?? 0) + item.bytes
  for (const project of projects) perCategory.Projects = (perCategory.Projects ?? 0) + project.totalBytes
  const measuredBytes = Object.values(perCategory).reduce((sum, bytes) => sum + bytes, 0)

  let historyLine: string | undefined
  if (volume) {
    const history = await readList<HistoryEntry[]>($, 'history') ?? []
    const current: HistoryEntry = { at: nowMs, free: volume.freeBytes, perCategory }
    historyLine = formatHistoryLine(history.filter(entry => nowMs - entry.at >= HISTORY_MIN_GAP_MS).pop(), current)
    await $.store.set('history', [...history, current].slice(-HISTORY_SIZE))
  }

  return { at: nowMs, home, isMac, volume, snapshots, swapBytes, items, measuredBytes, notMeasured, projects, prunable, historyLine }
}

const dockerVmSpot = (): Spot => ({
  label: 'Docker',
  path: DOCKER_VM,
  safety: 'review',
  command: 'start Docker to see what is reclaimable (size of its VM disk file)',
})

// The quick pass running now: /disk and disk_report started meanwhile wait for it instead of probing again.
let inFlight: Promise<Quick> | undefined

const diskText = async ($: EngineInterface, options: Record<string, unknown>, isRefresh: boolean) => {
  const { platform } = await $.session.info()
  if (platform !== 'macos' && platform !== 'linux' && platform !== 'wsl') return NOT_SUPPORTED
  const home = await homeOf($)
  const nowMs = await $.clock.now()
  let quick = await readList<Quick>($, 'quick')
  const isCached = !isRefresh && quick !== undefined && nowMs - quick.at < CACHE_MS
  if (!isCached || !quick) {
    const roots = String(options.projectRoots ?? '')
      .split(',')
      .map(root => root.trim())
      .filter(Boolean)
      .map(root => (root.startsWith('~') ? `${home}${root.slice(1)}` : root).replace(/\/{2,}/g, '/').replace(/\/$/, ''))
      .filter(Boolean)
    inFlight ??= measure($, platform === 'macos', home, roots, nowMs)
      .then(async measured => {
        await $.store.set('quick', measured)

        return measured
      })
      .finally(() => {
        inFlight = undefined
      })
    quick = await inFlight
  }

  return formatReport(quick, await readList<Deep>($, 'deep'), nowMs, isCached)
}

const deepScan = async ($: EngineInterface, state: { isRunning: boolean }) => {
  let deep: Deep = { at: await $.clock.now(), folders: [], files: [] }
  try {
    const { platform } = await $.session.info()
    const home = await homeOf($)
    const wrapper = await lowPriority($, platform === 'macos')
    const du = await run($, [...wrapper, 'du', '-x', '-k', '-d', '3', home], { timeoutMs: DEEP_TIMEOUT_MS })
    const entries = du ? parseDu(du.stdout, du.exitCode) : []
    if (entries.length === 0) {
      deep = { ...deep, error: 'du timed out or did not finish' }
    } else {
      const find = await run($, [...wrapper, 'find', home, '-xdev', '-type', 'f', '-size', '+1G', '-print0'], { timeoutMs: DEEP_TIMEOUT_MS })
      const files = (find?.stdout ?? '').split('\0').filter(Boolean)
      const { sizes } = await duBatches($, wrapper, files)
      const biggest: Sized[] = [...sizes]
        .map(([path, { kb }]) => ({ path, bytes: kb * 1024 }))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, TOP_FILES)
      deep = { ...deep, folders: topFolders(entries, home, TOP_FOLDERS), files: biggest }
    }
  } catch {
    deep = { ...deep, error: 'the scan stopped on an error' }
  } finally {
    state.isRunning = false
  }
  await $.store.set('deep', deep)
  $.ui.toast(deep.error ? `Disk: deep scan failed (${deep.error}). /disk has the details.` : 'Disk: deep scan finished. /disk shows the biggest folders and files.')
}

const startDeep = async ($: EngineInterface, state: { isRunning: boolean }) => {
  const { platform } = await $.session.info()
  if (platform !== 'macos' && platform !== 'linux' && platform !== 'wsl') return NOT_SUPPORTED
  if (state.isRunning) return 'A deep scan is already running; /disk shows it when it is done.'
  state.isRunning = true
  $.clock.after(0, () => deepScan($, state))

  return 'Deep scan started in the background, about 5 minutes (10 at most). /disk shows it when it is done.'
}

const warnIfLow = async ($: EngineInterface, lowFreePercent: number) => {
  if (!(lowFreePercent > 0)) return
  const { platform } = await $.session.info()
  if (platform !== 'macos' && platform !== 'linux' && platform !== 'wsl') return
  const volume = await readVolume($, platform === 'macos', await homeOf($))
  if (!volume) return
  const percent = Math.round((volume.freeBytes * 100) / volume.totalBytes)
  if (percent < lowFreePercent) $.ui.toast(`Disk: ${humanSize(volume.freeBytes)} free (${percent}%). /disk shows what to free.`)
}

export const register: Register = (on, options) => {
  const lowFreePercent = typeof options.lowFreePercent === 'number' ? options.lowFreePercent : 10
  const deepState = { isRunning: false }
  let toolName: string | undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'disk',
      description: 'What fills the disk and what can be freed. Add refresh to measure again, deep for the biggest folders and files.',
      argumentHint: '[refresh|deep]',
    })
    toolName = (
      await $.tool.register({
        name: 'disk_report',
        description: 'Free space of the disk, what can be freed (caches, build folders, Docker, trash) with the command for each, and what grew since the last scan. Read-only.',
        isReadOnly: true,
      })
    ).tool
    await warnIfLow($, lowFreePercent)

    return next(e)
  })

  on('command.run', { command: 'disk' }, async ($, e) => {
    const arg = e.args.trim()

    return { text: arg === 'deep' ? await startDeep($, deepState) : await diskText($, options, arg === 'refresh') }
  })

  on('tool.run', async ($, e, next) =>
    e.tool === toolName ? { result: await diskText($, options, false) } : next(e),
  ).catch(($, e, next) => next(e))
}
