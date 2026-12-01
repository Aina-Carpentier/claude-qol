import type { EngineInterface } from 'claude-code'
import type { Activity } from '../types'

import { TEXT } from './i18n'
import type { Lang } from './i18n'
import { baseName, oneLine } from './text'

export const ICON = { runs: '…', ok: '✓', failed: '✗', denied: '⊘' } as const

export const OPENED_BACKGROUND = '#24364d'

export const STATUS_COLOR = { runs: 'yellow', ok: 'green', failed: 'red', denied: 'gray' } as const

export const TOOL_COLOR: Record<string, string> = {
  Bash: 'blue',
  Edit: 'magenta',
  Write: 'magenta',
  Read: 'cyan',
  Grep: 'cyan',
  Glob: 'cyan',
}

// ponytail: first known argument as the label, add per-tool formats if one reads badly
export const labelOf = (args: Record<string, unknown>) => {
  const value = ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'skill', 'prompt']
    .map(key => args[key])
    .find(found => typeof found === 'string')

  return typeof value === 'string' ? oneLine(value).slice(0, 4000) : ''
}

// What the call does, verb first: Claude's own description when the tool takes one, else a line per tool.
export const summaryOf = (tool: string, args: Record<string, unknown>, lang: Lang) => {
  if (typeof args.description === 'string') return oneLine(args.description)
  const texts = TEXT[lang]
  const text = (key: string) => String(args[key] ?? '')
  const file = baseName(args.file_path ?? args.notebook_path)
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  const known = texts.tool[tool]
  if (known) return known(text, file)

  return mcp ? texts.mcpTool(mcp[2] ?? '', mcp[1] ?? '') : texts.anyTool(tool)
}

type Patch = {
  structuredPatch?: { lines: string[]; newStart?: number }[]
  type?: string
  content?: string
  originalFile?: string | null
}

export const FILE_TOOLS = new Set(['Read', 'Edit', 'Write'])

// ponytail: first OUTPUT_LINES lines kept per call; keep more if the pane needs a scroll of its own
const OUTPUT_LINES = 15

export const outputOf = (text: string, lang: Lang) => {
  const lines = text.trimEnd().split('\n')
  const kept = lines
    .slice(0, OUTPUT_LINES)
    .map(one => one.slice(0, 300))
    .join('\n')

  return lines.length > OUTPUT_LINES ? `${kept}\n${TEXT[lang].moreLines(lines.length - OUTPUT_LINES)}` : kept
}

// First changed line of an Edit's or a Write's patch, where the editor should land.
export const firstLineOf = (result: unknown) => (result as Patch | undefined)?.structuredPatch?.[0]?.newStart

// Saves the file as it was before an Edit or a Write, for VS Code's diff; a new file was empty.
// In the system's temp folder, which the OS purges: the mod API cannot delete files.
export async function saveBefore($: EngineInterface, id: string, path: string, result: unknown) {
  const original = (result as Patch | undefined)?.originalFile
  const tmp = ((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/$/, '')
  const before = `${tmp}/split-view-diffs/${id}-${baseName(path)}`
  await $.fs.write(before, original ?? '')

  return before
}

// Runs the first command that exists and succeeds.
async function runFirst($: EngineInterface, commands: string[][]) {
  for (const command of commands) {
    const ran = await $.process.run(command).catch(() => undefined)
    if (ran?.exitCode === 0) return
  }
}

// Inside VS Code's terminal the click shows VS Code's diff; elsewhere the system's default app opens the file.
export async function openInEditor($: EngineInterface, entry: Activity) {
  return runFirst($, [
    ...((await $.env.get('TERM_PROGRAM')) === 'vscode'
      ? [
          entry.before
            ? ['code', '--diff', entry.before, entry.label]
            : ['code', '-g', entry.line ? `${entry.label}:${entry.line}` : entry.label],
        ]
      : []),
    ['open', entry.label],
    ['xdg-open', entry.label],
  ])
}

// Lines added and removed by an Edit's or a Write's patch; a created file counts all its lines as added.
export const diffStatOf = (result: unknown) => {
  const patch = result as Patch | undefined
  const lines = (patch?.structuredPatch ?? []).flatMap(hunk => hunk.lines)
  if (lines.length === 0 && patch?.type === 'create' && typeof patch.content === 'string') {
    return { added: patch.content.split('\n').length, removed: 0 }
  }

  return {
    added: lines.filter(line => line.startsWith('+')).length,
    removed: lines.filter(line => line.startsWith('-')).length,
  }
}
