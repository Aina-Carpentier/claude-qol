// Unit tests of the pure functions. Every fixture is invented. Expected values are
// literals worked out by hand from the spec, never recomputed with the code's formula.
//
// Unit convention: `du -k` and `df -k` count 1024-byte blocks, but humanSize writes decimal units like Finder
// and `df -H` (1 GB = 1000^3 bytes, 1 MB = 1000^2, 1 KB = 1000); one decimal from 1 GB up ("1.2 GB", "50.0 GB"),
// whole numbers below ("830 MB", "512 KB").
import { expect, test } from 'claude-code/testing'
import {
  formatAge,
  formatHistoryLine,
  historyDelta,
  humanSize,
  parseDf,
  parseDiskutilPlist,
  parseDockerDf,
  parseDu,
  parseTmutilSnapshots,
  parseWorktrees,
  rankProjects,
  selectItems,
} from './parse'

const MIB = 1024 * 1024
const GIB = 1024 * MIB
const GB = 1e9
const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 15, 12, 0, 0)

const plist = (keys: Record<string, number>) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>VolumeName</key><string>Macintosh HD</string>
${Object.entries(keys)
  .map(([key, value]) => `<key>${key}</key><integer>${value}</integer>`)
  .join('\n')}
</dict></plist>`

test('humanSize writes decimal units: MB without decimals, GB with one, KB below a megabyte', () => {
  expect(humanSize(830_000_000)).toBe('830 MB')
  expect(humanSize(1_200_000_000)).toBe('1.2 GB')
  expect(humanSize(50_000_000_000)).toBe('50.0 GB')
  expect(humanSize(245_107_195_904)).toBe('245.1 GB')
  expect(humanSize(512_000)).toBe('512 KB')
  // 1 GB is 1000^3 bytes: a binary gibibyte (1073741824) reads 1.1 GB, not 1.0.
  expect(humanSize(1_073_741_824)).toBe('1.1 GB')
  expect(humanSize(999_000_000)).toBe('999 MB')
})

test('parseDiskutilPlist reads the APFS container size and free space, not the volume ones', () => {
  const xml = plist({ APFSContainerSize: 500 * GIB, APFSContainerFree: 50 * GIB, TotalSize: 400 * GIB, FreeSpace: 10000 })

  expect(parseDiskutilPlist(xml)).toEqual({ totalBytes: 536870912000, freeBytes: 53687091200 })
})

test('parseDiskutilPlist falls back to TotalSize and FreeSpace, and gives nothing for garbage', () => {
  expect(parseDiskutilPlist(plist({ TotalSize: 250 * GIB, FreeSpace: 100 * GIB }))).toEqual({
    totalBytes: 268435456000,
    freeBytes: 107374182400,
  })
  expect(parseDiskutilPlist('not a plist')).toBeUndefined()
  expect(parseDiskutilPlist(plist({ VolumeId: 7 }))).toBeUndefined()
})

test('parseDf reads total, used and available from the data row of df -kP', () => {
  const stdout = `Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/sda1        244190646 180000000  51000000      78% /
`

  expect(parseDf(stdout)).toEqual({ totalKb: 244190646, usedKb: 180000000, freeKb: 51000000 })
  expect(parseDf('Filesystem     1024-blocks      Used Available Capacity Mounted on\n')).toBeUndefined()
  expect(parseDf('')).toBeUndefined()
})

test('parseDf keeps the Used column as printed: with reserved blocks used + available is less than the total', () => {
  const stdout = `Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/sda1        488281250 390625000  48828125      89% /
`

  // 488281250 - 48828125 = 439453125 would be the wrong "used"; the column says 390625000.
  expect(parseDf(stdout)).toEqual({ totalKb: 488281250, usedKb: 390625000, freeKb: 48828125 })
})

test('parseDu reads <kb>\\t<path> lines, paths with spaces included, and marks none partial on exit 0', () => {
  const stdout = '1258291\t/Users/dev/Repositories/my app/node_modules\n2048\t/Users/dev/.npm/_cacache\n0\t/Users/dev/.bun\n\n'

  expect(parseDu(stdout, 0)).toEqual([
    { path: '/Users/dev/Repositories/my app/node_modules', kb: 1258291, isPartial: false },
    { path: '/Users/dev/.npm/_cacache', kb: 2048, isPartial: false },
    { path: '/Users/dev/.bun', kb: 0, isPartial: false },
  ])
})

test('parseDu keeps the printed total of a du that exited non-zero and marks it partial', () => {
  const stdout = '5242880\t/Users/dev/.gradle/caches\n'

  expect(parseDu(stdout, 1)).toEqual([{ path: '/Users/dev/.gradle/caches', kb: 5242880, isPartial: true }])
  // Nothing printed (unreadable path): no entry, never a 0.
  expect(parseDu('', 1)).toEqual([])
})

test('parseDockerDf reads the reclaimable figure and the size used of each row, percentages and zero included', () => {
  const stdout = `TYPE            TOTAL     ACTIVE    SIZE      RECLAIMABLE
Images          12        3         8.2GB     6.1GB (74%)
Containers      4         1         120MB     100MB (83%)
Local Volumes   5         2         1.5GB     0B (0%)
Build Cache     30        0         2GB       2GB
`
  const rows = parseDockerDf(stdout)

  expect(rows?.map(row => row.type)).toEqual(['Images', 'Containers', 'Local Volumes', 'Build Cache'])
  // Docker prints decimal units, the report may read them as binary: accept either, not a wrong order of magnitude.
  const between = (value: number | undefined, low: number, high: number) => (value ?? -1) >= low && (value ?? -1) <= high
  expect(between(rows?.[0]?.reclaimableBytes, 6.1e9, 6.1 * GIB)).toBe(true)
  expect(between(rows?.[1]?.reclaimableBytes, 100e6, 100 * MIB)).toBe(true)
  expect(rows?.[2]?.reclaimableBytes).toBe(0)
  // The SIZE column is the total used by each row (images 8.2GB, containers 120MB, volumes 1.5GB, build cache 2GB).
  const sizeOf = (row: unknown) => (row as { sizeBytes?: number } | undefined)?.sizeBytes
  expect(between(sizeOf(rows?.[0]), 8.2e9, 8.2 * GIB)).toBe(true)
  expect(between(sizeOf(rows?.[1]), 120e6, 120 * MIB)).toBe(true)
  expect(between(sizeOf(rows?.[2]), 1.5e9, 1.5 * GIB)).toBe(true)
  expect(between(sizeOf(rows?.[3]), 2e9, 2 * GIB)).toBe(true)
  expect(between(rows?.[3]?.reclaimableBytes, 2e9, 2 * GIB)).toBe(true)
  // Docker not answering: no rows, not zeros.
  expect(parseDockerDf('')).toEqual([])
})

test('parseTmutilSnapshots returns the snapshot lines after the header, none when only the header', () => {
  const stdout = `Snapshots for volume group containing disk /:
com.apple.TimeMachine.2026-12-14-120000.local
com.apple.TimeMachine.2026-12-15-090000.local
`

  expect(parseTmutilSnapshots(stdout)).toEqual([
    'com.apple.TimeMachine.2026-12-14-120000.local',
    'com.apple.TimeMachine.2026-12-15-090000.local',
  ])
  expect(parseTmutilSnapshots('Snapshots for volume group containing disk /:\n')).toEqual([])
})

test('parseWorktrees reads path, branch and the prunable mark from the porcelain output', () => {
  const stdout = `worktree /home/dev/work/app
HEAD 1111111111111111111111111111111111111111
branch refs/heads/main

worktree /home/dev/work/app-old
HEAD 2222222222222222222222222222222222222222
detached
prunable gitdir file points to non-existent location

worktree /home/dev/work/app-fix
HEAD 3333333333333333333333333333333333333333
branch refs/heads/fix
`

  expect(parseWorktrees(stdout)).toEqual([
    { path: '/home/dev/work/app', branch: 'main', isPrunable: false },
    { path: '/home/dev/work/app-old', branch: undefined, isPrunable: true },
    { path: '/home/dev/work/app-fix', branch: 'fix', isPrunable: false },
  ])
})

const previous = {
  at: Date.UTC(2026, 11, 1, 12, 0, 0),
  free: 50 * GB,
  perCategory: { Docker: 10 * GB, node_modules: 5 * GB, 'npm cache': 2 * GB, Trash: 4 * GB },
}
const current = {
  at: Date.UTC(2026, 11, 15, 12, 0, 0),
  free: Math.round(45.8 * GB),
  perCategory: { Docker: 13.1 * GB, node_modules: 6 * GB, 'npm cache': 2 * GB, Trash: 1 * GB },
}

test('historyDelta gives the free-space change and the categories that grew, biggest growth first', () => {
  const delta = historyDelta(previous, current)

  expect(delta).toBeDefined()
  expect(delta?.since).toBe(previous.at)
  expect(Math.round(((delta?.freeChangeBytes ?? 0) / GB) * 10) / 10).toBe(-4.2)
  // Trash shrank and npm cache did not move: neither "grew".
  expect(delta?.grew.map(one => one.category)).toEqual(['Docker', 'node_modules'])
  expect(delta?.grew.map(one => Math.round((one.deltaBytes / GB) * 10) / 10)).toEqual([3.1, 1.0])
})

test('formatHistoryLine writes the since line, and nothing without a previous entry', () => {
  expect(formatHistoryLine(previous, current)).toMatch(
    /^Since 2026-12-01: free space [−-]4\.2 GB; grew most: Docker \+3\.1 GB, node_modules \+1\.0 GB$/,
  )
  expect(formatHistoryLine(undefined, current)).toBeUndefined()
})

const item = (label: string, bytes: number) => ({ label, bytes, safety: 'safe' as const, command: `clean ${label}` })

test('selectItems drops items under 100 MB and sorts the rest from biggest to smallest', () => {
  const items = [item('yarn', 830 * MIB), item('gradle', 50 * MIB), item('docker', 3 * GIB), item('npm', 1.5 * GIB), item('pip', 0)]

  expect(selectItems(items)?.map(one => one.label)).toEqual(['docker', 'npm', 'yarn'])
})

const project = (path: string, gib: number, ageDays: number) => ({
  path,
  totalBytes: gib * GIB,
  modifiedAtMs: NOW - ageDays * DAY,
  artifacts: [{ name: 'node_modules', bytes: gib * GIB }],
})

test('rankProjects puts projects untouched for 3 months or more first, then biggest first', () => {
  const ranked = rankProjects(
    [project('/Users/dev/a', 2, 5), project('/Users/dev/b', 1, 120), project('/Users/dev/c', 3, 100), project('/Users/dev/d', 3, 10)],
    NOW,
  )

  expect(ranked?.map(one => [one.path, one.isStale])).toEqual([
    ['/Users/dev/c', true],
    ['/Users/dev/b', true],
    ['/Users/dev/d', false],
    ['/Users/dev/a', false],
  ])
})

test('rankProjects keeps the 10 biggest projects only', () => {
  const projects = Array.from({ length: 12 }, (_, index) => project(`/Users/dev/p${String(index + 1).padStart(2, '0')}`, 12 - index, 5))

  const ranked = rankProjects([...projects].reverse(), NOW)

  expect(ranked?.map(one => one.path)).toEqual(projects.slice(0, 10).map(one => one.path))
})

test('formatAge says how long a project was untouched, in months from 30 days on', () => {
  expect(formatAge(NOW, NOW - 120 * DAY)).toBe('4 months')
})
