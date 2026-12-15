export type Volume = { totalBytes: number; freeBytes: number; usedBytes?: number }
export type DfRow = { totalKb: number; usedKb: number; freeKb: number }
export type DuEntry = { path: string; kb: number; isPartial: boolean }
export type DockerRow = { type: string; sizeBytes: number; reclaimableBytes: number }
export type Worktree = { path: string; branch?: string; isPrunable: boolean }
export type HistoryEntry = { at: number; free: number; perCategory: Record<string, number> }
export type HistoryDelta = {
  since: number
  freeChangeBytes: number
  grew: { category: string; deltaBytes: number }[]
}
export type Item = { label: string; bytes: number; safety: 'safe' | 'review'; command: string; isPartial?: boolean; isUpTo?: boolean }
export type Project = {
  path: string
  totalBytes: number
  modifiedAtMs: number
  artifacts: { name: string; bytes: number; isDeletable?: boolean }[]
}
export type RankedProject = Project & { isStale: boolean }
export type Sized = { path: string; bytes: number }
// What the quick pass measured; kept in the store, so everything in it is plain JSON.
export type Quick = {
  at: number
  home: string
  isMac: boolean
  volume?: Volume
  snapshots: number
  swapBytes?: number
  items: Item[]
  measuredBytes: number
  notMeasured: string[]
  projects: RankedProject[]
  prunable: { repo: string; path: string }[]
  historyLine?: string
}
export type Deep = { at: number; error?: string; folders: Sized[]; files: Sized[] }

// `du -k` counts 1024-byte blocks; sizes are written in decimal units, like Finder and `df -H`.
const KIB = 1024
const KB = 1e3
const MB = 1e6
const GB = 1e9
const DAY = 86_400_000
const MIN_ITEM_BYTES = 100 * MB
const STALE_MS = 90 * DAY
const TOP_PROJECTS = 10
const TOP_ARTIFACTS = 3
const DEEP_SUGGESTION_SHARE = 0.25
const TOP_HISTORY_CATEGORIES = 3
const CLOUD_FOLDERS = ['Library/CloudStorage', 'Library/Mobile Documents']
// Docker prints decimal units.
const DOCKER_UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }

export const NOT_SUPPORTED = '/disk is not supported on this system yet'
const NOT_IGNORED_NOTE = '(tracked by git or not ignored: check before deleting)'

const integerOf = (xml: string, key: string) => {
  const match = xml.match(new RegExp(`<key>${key}</key>\\s*<integer>(\\d+)</integer>`))

  return match ? Number(match[1]) : undefined
}

export const parseDiskutilPlist = (xml: string): Volume | undefined => {
  const read = (totalKey: string, freeKey: string) => {
    const totalBytes = integerOf(xml, totalKey)
    const freeBytes = integerOf(xml, freeKey)

    return totalBytes !== undefined && freeBytes !== undefined ? { totalBytes, freeBytes } : undefined
  }

  return read('APFSContainerSize', 'APFSContainerFree') ?? read('TotalSize', 'FreeSpace')
}

export const parseDf = (stdout: string): DfRow | undefined => {
  const row = stdout
    .split('\n')
    .slice(1)
    .find(line => line.trim())
  const [totalKb, usedKb, freeKb] = (row?.trim().split(/\s+/).slice(1, 4) ?? []).map(Number)

  return totalKb === undefined || usedKb === undefined || freeKb === undefined || [totalKb, usedKb, freeKb].some(Number.isNaN)
    ? undefined
    : { totalKb, usedKb, freeKb }
}

export const parseDu = (stdout: string, exitCode: number): DuEntry[] =>
  stdout.split('\n').flatMap(line => {
    const match = line.match(/^(\d+)\t(.+)$/)

    return match ? [{ path: match[2] as string, kb: Number(match[1]), isPartial: exitCode !== 0 }] : []
  })

const dockerBytes = (text: string) => {
  const match = text.match(/^([\d.]+)\s*([kKMGT]?B)$/)

  return match ? Math.round(Number(match[1]) * (DOCKER_UNITS[match[2] as string] ?? 1)) : 0
}

export const parseDockerDf = (stdout: string): DockerRow[] =>
  stdout.split('\n').flatMap(line => {
    const match = line.match(/^(\D.*?)\s+\d+\s+\d+\s+(\S+)\s+(\S+)(?:\s+\(\d+%\))?\s*$/)

    return match
      ? [{ type: match[1] as string, sizeBytes: dockerBytes(match[2] as string), reclaimableBytes: dockerBytes(match[3] as string) }]
      : []
  })

export const parseTmutilSnapshots = (stdout: string): string[] =>
  stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('Snapshots for'))

export const parseSwapUsed = (stdout: string): number | undefined => {
  const match = stdout.match(/used = ([\d.]+)([MG])/)

  return match ? Number(match[1]) * (match[2] === 'G' ? GB : MB) : undefined
}

export const parseWorktrees = (stdout: string): Worktree[] =>
  stdout.split(/\n\s*\n/).flatMap(block => {
    const lines = block.split('\n')
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
    const branch = lines.find(line => line.startsWith('branch '))?.slice('branch '.length).replace('refs/heads/', '')

    return path ? [{ path, branch, isPrunable: lines.some(line => line.startsWith('prunable')) }] : []
  })

export const humanSize = (bytes: number): string => {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`

  return `${Math.round(bytes / KB)} KB`
}

export const historyDelta = (previous: HistoryEntry, current: HistoryEntry): HistoryDelta => ({
  since: previous.at,
  freeChangeBytes: current.free - previous.free,
  grew: Object.entries(current.perCategory)
    .map(([category, bytes]) => ({ category, deltaBytes: bytes - (previous.perCategory[category] ?? 0) }))
    .filter(one => one.deltaBytes > 0)
    .sort((a, b) => b.deltaBytes - a.deltaBytes),
})

export const formatHistoryLine = (previous: HistoryEntry | undefined, current: HistoryEntry): string | undefined => {
  if (!previous) return undefined
  const delta = historyDelta(previous, current)
  const sign = delta.freeChangeBytes < 0 ? '-' : '+'
  const grew = delta.grew.slice(0, TOP_HISTORY_CATEGORIES).map(one => `${one.category} +${humanSize(one.deltaBytes)}`)

  return `Since ${new Date(delta.since).toISOString().slice(0, 10)}: free space ${sign}${humanSize(Math.abs(delta.freeChangeBytes))}${grew.length > 0 ? `; grew most: ${grew.join(', ')}` : ''}`
}

export const selectItems = (items: Item[]): Item[] =>
  items.filter(item => item.bytes >= MIN_ITEM_BYTES).sort((a, b) => b.bytes - a.bytes)

export const rankProjects = (projects: Project[], nowMs: number): RankedProject[] => {
  const biggest = [...projects]
    .sort((a, b) => b.totalBytes - a.totalBytes)
    .slice(0, TOP_PROJECTS)
    .map(project => ({ ...project, isStale: nowMs - project.modifiedAtMs >= STALE_MS }))

  return [...biggest.filter(project => project.isStale), ...biggest.filter(project => !project.isStale)]
}

export const formatAge = (nowMs: number, modifiedAtMs: number): string => {
  const days = Math.floor((nowMs - modifiedAtMs) / DAY)
  const months = Math.floor(days / 30)
  if (months >= 1) return `${months} month${months === 1 ? '' : 's'}`
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`

  return 'today'
}

export const formatAgo = (nowMs: number, atMs: number): string => {
  const minutes = Math.floor((nowMs - atMs) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`

  return `${Math.floor(minutes / 1440)} days ago`
}

export const shellQuote = (path: string) => (/^[\w@%+=:,./~-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`)

// A path as a shell reads it: the home folder is `~`, left unquoted, and the rest is quoted when it needs it.
export const homePath = (home: string, path: string) =>
  path === home ? '~' : path.startsWith(`${home}/`) ? `~/${shellQuote(path.slice(home.length + 1))}` : shellQuote(path)

// The biggest folders of a `du -d 3` listing. A folder whose one child holds half of it or more is left out
// for that child, so the list is not a chain of a folder and its own content. Cloud folders are skipped.
export const topFolders = (entries: DuEntry[], home: string, count: number): Sized[] => {
  const isCloud = (path: string) => CLOUD_FOLDERS.some(folder => path === `${home}/${folder}` || path.startsWith(`${home}/${folder}/`))
  const kept = entries.filter(entry => entry.path !== home && !isCloud(entry.path))
  const biggestChild = new Map<string, number>()
  for (const entry of kept) {
    const parent = entry.path.slice(0, entry.path.lastIndexOf('/'))
    biggestChild.set(parent, Math.max(biggestChild.get(parent) ?? 0, entry.kb))
  }

  return kept
    .filter(entry => (biggestChild.get(entry.path) ?? 0) * 2 < entry.kb)
    .sort((a, b) => b.kb - a.kb)
    .slice(0, count)
    .map(entry => ({ path: entry.path, bytes: entry.kb * KIB }))
}

export const formatReport = (quick: Quick, deep: Deep | undefined, nowMs: number, isCached: boolean): string => {
  const { home, volume } = quick
  const usedBytes = volume ? (volume.usedBytes ?? volume.totalBytes - volume.freeBytes) : 0
  const short = (path: string) => (path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)
  const size = (bytes: number, isUpTo = false) => `${isUpTo ? 'up to ' : ''}${humanSize(bytes)}`.padStart(15)
  const lines: string[] = []

  if (volume) {
    const percent = Math.round((volume.freeBytes * 100) / volume.totalBytes)
    lines.push(
      `Disk: ${humanSize(volume.totalBytes)} total, ${humanSize(usedBytes)} used, ${humanSize(volume.freeBytes)} free (${percent}%)`,
    )
  } else {
    lines.push('Disk: not measured')
  }
  if (quick.isMac) lines.push('Finder may show more free space: it counts purgeable space.')
  if (quick.snapshots > 0) lines.push(`${quick.snapshots} local snapshots hold space (tmutil listlocalsnapshots /)`)
  if (quick.swapBytes !== undefined) lines.push(`Swap used: ${humanSize(quick.swapBytes)}`)

  lines.push('', 'What you can free, biggest first:')
  const items = selectItems(quick.items)
  if (items.length === 0) lines.push('  nothing of 100 MB or more')
  for (const item of items) {
    lines.push(`${size(item.bytes, item.isUpTo)}  ${item.label}  [${item.safety}]  ${item.command}${item.isPartial ? '  (partly measured)' : ''}`)
  }

  if (quick.projects.length > 0) {
    lines.push('', 'In your projects, stale first:')
    for (const project of quick.projects) {
      const biggest = project.artifacts.slice(0, TOP_ARTIFACTS)
      lines.push(
        `  ${short(project.path)}  ${humanSize(project.totalBytes)}  ${project.isStale ? 'stale, ' : ''}untouched ${formatAge(nowMs, project.modifiedAtMs)}  ${biggest.map(artifact => `${artifact.name} ${humanSize(artifact.bytes)}`).join(', ')}`,
      )
      for (const artifact of biggest) {
        lines.push(
          artifact.isDeletable
            ? `    rm -rf ${homePath(home, `${project.path}/${artifact.name}`)}`
            : `    ${artifact.name} ${humanSize(artifact.bytes)}  ${NOT_IGNORED_NOTE}`,
        )
      }
    }
  }
  if (quick.prunable.length > 0) {
    lines.push('', 'Git worktrees whose folder is gone:')
    for (const one of quick.prunable) lines.push(`  ${short(one.path)}  git -C ${homePath(home, one.repo)} worktree prune`)
  }

  if (quick.notMeasured.length > 0) {
    lines.push('', 'Not measured (could not be read):', ...quick.notMeasured.map(path => `  ${path}`))
  }
  if (volume) {
    const unaccounted = Math.max(0, usedBytes - quick.measuredBytes)
    lines.push('', `Unaccounted: ${humanSize(unaccounted)} of the used space is not covered by this report`)
    const hasFreshDeep = deep !== undefined && nowMs - deep.at < DAY
    if (unaccounted > usedBytes * DEEP_SUGGESTION_SHARE && !hasFreshDeep) {
      lines.push('/disk deep scans your home folder in the background and shows the biggest folders and files')
    }
  }

  if (deep) {
    lines.push('', deep.error ? `Deep scan (${formatAgo(nowMs, deep.at)}): failed, ${deep.error}` : `Deep scan (${formatAgo(nowMs, deep.at)}), biggest folders:`)
    for (const folder of deep.folders) lines.push(`${size(folder.bytes)}  ${short(folder.path)}`)
    if (deep.files.length > 0) lines.push('Biggest files (1 GB or more):')
    for (const file of deep.files) lines.push(`${size(file.bytes)}  ${short(file.path)}`)
  }

  lines.push('', `Measured ${formatAgo(nowMs, quick.at)}${isCached ? '; /disk refresh to measure again' : ''}`)
  if (quick.historyLine) lines.push(quick.historyLine)

  return lines.join('\n')
}
