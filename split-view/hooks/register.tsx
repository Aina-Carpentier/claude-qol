import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import type { Activity, Question, System, Usage } from '../types'

import {
  diffStatOf,
  FILE_TOOLS,
  firstLineOf,
  ICON,
  labelOf,
  OPENED_BACKGROUND,
  openInEditor,
  outputOf,
  saveBefore,
  STATUS_COLOR,
  summaryOf,
  TOOL_COLOR,
} from './commands'
import type { Gauge } from './gauges'
import {
  cellsFor,
  GAUGE_COLOR,
  GAUGE_NAME_WIDTH,
  gaugeOf,
  IO_FULL_MBPS,
  levelColor,
  LIMIT_NAME,
  percentIn,
  rateOf,
  resetOf,
  SYSTEM_EVERY_MS,
} from './gauges'
import { COLOR, MARK, questionsIn, isSameQuestion } from './questions'
import { isLang, TEXT } from './i18n'
import type { Lang } from './i18n'
import { rulesFor } from './rules'
import { clip, isTypedPrompt, oneLine } from './text'

const PANE = 'questions'
const KEPT_TOOLS = new Set(['AskUserQuestion', 'Agent'])
const activity = atom({ plugin: 'split-view', key: 'activity' } as const, [], { shape: 'activity-3' })
const questions = atom({ plugin: 'split-view', key: 'questions' } as const, [], { shape: 'questions-2' })
// Every question already listed once this session, removed since or not.
const seenQuestions = atom({ plugin: 'split-view', key: 'seenQuestions' } as const, [] as string[])
// Lines scrolled back from the newest command; 0 follows the newest.
const commandsOffset = atom({ plugin: 'split-view', key: 'commandsOffset' } as const, 0)
// Lines scrolled down from the first question.
const questionsOffset = atom({ plugin: 'split-view', key: 'questionsOffset' } as const, 0)
// The command shown in full under its row; '' when none is.
const expandedId = atom({ plugin: 'split-view', key: 'expandedId' } as const, '')
const usage = atom({ plugin: 'split-view', key: 'usage' } as const, { limits: [] } as Usage, {
  shape: 'usage-1',
})
const system = atom({ plugin: 'split-view', key: 'system' } as const, {} as System, { shape: 'system-1' })
// Off until `/split-view` turns it on (the choice is kept in the store); off, every hook passes through.
const enabled = atom({ plugin: 'split-view', key: 'enabled' } as const, false)
// The pane's language and the one Claude writes summaries in; `/split-view lang fr|en`, kept in the store.
const lang = atom({ plugin: 'split-view', key: 'lang' } as const, 'fr' as Lang)
// What tells this session apart from the ones in other terminals: its title, and the git branch.
const sessionTitle = atom({ plugin: 'split-view', key: 'sessionTitle' } as const, '')
const branch = atom({ plugin: 'split-view', key: 'branch' } as const, '')
// Set with `/titre <texte>`; wins over every other title.
const manualTitle = atom({ plugin: 'split-view', key: 'manualTitle' } as const, '')
// The person's first prompt of the session, the title when Claude Code gives none.
const firstPrompt = atom({ plugin: 'split-view', key: 'firstPrompt' } as const, '')
// A short title Haiku writes from the first prompt, once per session.
const generatedTitle = atom({ plugin: 'split-view', key: 'generatedTitle' } as const, '')

// ponytail: titled from the first prompt alone; feed it the first few prompts if titles read too narrow
async function generateTitle($: EngineInterface, prompt: string) {
  if ((await read($, generatedTitle)) !== '') return
  const texts = TEXT[await read($, lang)]
  const reply = await $.model.complete({
    model: 'haiku',
    maxTokens: 30,
    system: texts.titleSystem,
    prompt: texts.titlePrompt(prompt.slice(0, 2000)),
  })
  if (reply.isAnswered) await update($, generatedTitle, () => oneLine(reply.text).replace(/^["'«\s]+|["'»\s.]+$/g, ''))
}

async function readFirstPrompt($: EngineInterface) {
  const rows = await $.session.messages()
  if ('deny' in rows) return
  const first = rows.find(row => row.role === 'user' && !row.toolResults?.length && isTypedPrompt(row.text))
  if (!first) return
  await update($, firstPrompt, () => oneLine(first.text))
  await generateTitle($, first.text)
}

// sec-default sends session.append past a person's mods and a drawing may not write state, so the questions
// of Claude's replies since the last prompt are read from the transcript after each turn (session.measure).
// The pane keeps only those: older ones are outdated. Each counts once, so one removed with ✕ stays removed.
async function captureQuestions($: EngineInterface) {
  const rows = await $.session.messages()
  if ('deny' in rows) return
  const lastPrompt = rows.findLastIndex(row => row.role === 'user' && !row.toolResults?.length)
  const replies = rows.slice(lastPrompt + 1).filter(row => row.role === 'assistant')
  if (replies.length === 0) return
  const asked = replies.flatMap(row => questionsIn(row.text).map(oneLine))
  const seen = await read($, seenQuestions)
  const fresh = asked.filter(text => !seen.includes(text))
  await update($, seenQuestions, list => [...list, ...fresh].slice(-200))
  await update($, questions, list => list.filter(one => asked.some(text => isSameQuestion(one.text, text))))
  await addQuestions($, fresh)
}

function saveTitle($: EngineInterface, title: string | undefined) {
  return title ? update($, sessionTitle, () => title) : Promise.resolve()
}

function readBranch($: EngineInterface) {
  return $.process
    .run(['git', 'branch', '--show-current'], { timeoutMs: 5000 })
    .then(({ stdout }) => update($, branch, () => stdout.trim()))
    .catch(() => undefined)
}

// io: disk throughput from one iostat left running, a line every 10 s; relaunching it each time
// cost a 1 s sample that held up agents. The engine kills it when the module unloads.
// Claude Code's sec-default mod sends prompt.compose past a person's mods, so the rules the model
// must follow live in a user rules file Claude Code loads at startup, written while the pane is on.
async function syncRules($: EngineInterface, isOn: boolean) {
  const path = `${await $.env.get('HOME')}/.claude/rules/split-view.md`
  if (isOn) {
    await $.fs.write(path, `<!-- Written by the split-view mod; removed by /split-view off. -->\n${rulesFor(await read($, lang))}\n`)
  } else {
    await $.process.run(['rm', '-f', path]).catch(() => undefined)
  }

  return path
}

let isWatchingIo = false
async function watchIo($: EngineInterface) {
  if (isWatchingIo) return
  isWatchingIo = true
  try {
    // The first line is the average since boot: skipped.
    let lines = 0
    // Pieces come as written, not as lines: an unfinished line waits for the next piece.
    let pending = ''
    for await (const { text } of $.process.spawn({ argv: ['iostat', '-d', '-w', '10'] })) {
      if (!(await read($, enabled))) break
      const parts = (pending + text).split('\n')
      pending = parts.pop() ?? ''
      for (const line of parts) {
        // KB/t, tps, MB/s of the first disk.
        const rate = Number(line.trim().split(/\s+/)[2])
        if (line.trim() === '' || !Number.isFinite(rate) || lines++ === 0) continue
        await update($, system, previous => ({ ...previous, io: rate }))
      }
    }
  } catch {
    // No iostat on this host: the io gauge stays empty.
  } finally {
    isWatchingIo = false
  }
}

// macOS commands only (memory_pressure, df on the Data volume).
// CPU: all processes' %CPU over the cores; RAM: what memory_pressure does not report free;
// disk: the Data volume's space used.
async function measureSystem($: EngineInterface) {
  const run = (argv: string[]) =>
    $.process
      .run(argv, { timeoutMs: 5000 })
      .then(({ stdout }) => stdout)
      .catch(() => '')
  const [cores, processes, memory, disk] = await Promise.all([
    run(['sysctl', '-n', 'hw.ncpu']),
    run(['ps', '-A', '-o', '%cpu=']),
    run(['memory_pressure', '-Q']),
    run(['df', '-k', '/System/Volumes/Data']),
  ])
  const cpuSum = processes.split('\n').reduce((sum, value) => sum + (Number(value) || 0), 0)
  const free = percentIn(memory, /free percentage:\s*(\d+)%/)
  const measured: System = {
    cpu: Number(cores) > 0 ? Math.min(100, cpuSum / Number(cores)) : undefined,
    ram: free === undefined ? undefined : 100 - free,
    disk: percentIn(disk, /\s(\d+)%\s/),
  }
  await update($, system, previous => ({ ...measured, io: previous.io }))
}

function saveUsage($: EngineInterface, measured: { rateLimits: Usage['limits']; context: { percent?: number } }) {
  return update($, usage, () => ({
    limits: measured.rateLimits.map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt })),
    contextPercent: measured.context.percent,
  }))
}

async function addActivity($: EngineInterface, entry: Activity) {
  await update($, activity, list => [...list, entry].slice(-300))
  // Scrolled back: stay on the same lines while new ones arrive.
  await update($, commandsOffset, offset => (offset > 0 ? Math.min(offset + 1, 299) : 0))
}

async function addQuestions($: EngineInterface, texts: string[]) {
  const fresh = texts.map(oneLine).filter(text => text.length > 0)
  if (fresh.length === 0) return
  // A question asked again replaces its older wording, so the pane lists it once.
  await update($, questions, list =>
    [
      ...list.filter(one => !fresh.some(text => isSameQuestion(one.text, text))),
      ...fresh.map(text => ({ id: crypto.randomUUID(), text, status: 'open' as const })),
    ].slice(-50),
  )
}

// Removes the questions whose text contains one of `texts`; answers how many went.
async function removeQuestions($: EngineInterface, texts: string[]) {
  const needles = texts.map(oneLine).filter(text => text.length > 0)
  const before = (await read($, questions)).length
  await update($, questions, list => list.filter(one => !needles.some(needle => one.text.includes(needle))))

  return before - (await read($, questions)).length
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'split-view',
      description: 'Turn the split-view mod on or off, or pick its language',
      argumentHint: 'on|off|lang fr|en',
    })
    // Off until the person runs /split-view: the mod ships to the whole team.
    const isOn = (await $.store.get('enabled')) === true
    await update($, enabled, () => isOn)
    const stored = await $.store.get('lang')
    await update($, lang, () => (isLang(stored) ? stored : 'fr'))
    if (isOn) void $.ui.open({ id: PANE, title: 'Questions' })
    if (isOn) void watchIo($)
    // Rewritten at each start, so a mod update reaches the rules file.
    if (isOn) void syncRules($, true).catch(() => undefined)
    void $.session.usage().then(measured => saveUsage($, measured))
    void measureSystem($)
    void readBranch($)
    void readFirstPrompt($).catch(() => undefined)
    await $.command.register({
      name: 'titre',
      description: 'Name this session in the split-view pane',
      argumentHint: '<text>',
    })
    $.clock.every(SYSTEM_EVERY_MS, () => {
      void read($, enabled).then(isEnabled => (isEnabled ? measureSystem($) : undefined))
    })

    return next(e)
  })

  // Claude Code names the session after its first prompts; every prompt carries the title it has now.
  on('classic.SessionStart', async ($, e, next) => {
    await saveTitle($, e.session_title)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.UserPromptSubmit', async ($, e, next) => {
    await saveTitle($, e.session_title)
    void readBranch($)

    return next(e)
  }).catch(($, e, next) => next(e))

  // A /clear keeps the session's state but starts a new conversation: its titles start over.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, sessionTitle, () => '')
      await update($, firstPrompt, () => '')
      await update($, generatedTitle, () => '')
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'titre' }, async ($, e) => {
    await update($, manualTitle, () => oneLine(e.args))

    return { text: e.args.trim() ? `Session titled: ${oneLine(e.args)}` : 'Session title cleared.' }
  })

  // `/split-view on|off|lang fr|en`, kept across sessions in the store.
  on('command.run', { command: 'split-view' }, async ($, e) => {
    const [word, value] = e.args.trim().split(/\s+/)
    if (word === 'lang') {
      if (!isLang(value)) return { text: 'Usage: /split-view lang fr|en' }
      await $.store.set('lang', value)
      await update($, lang, () => value)
      if (await read($, enabled)) await syncRules($, true)

      return { text: `split-view: ${value}.` }
    }
    const wanted = e.args.trim() === 'off' ? false : e.args.trim() === 'on' ? true : !(await read($, enabled))
    await $.store.set('enabled', wanted)
    await update($, enabled, () => wanted)
    const rules = await syncRules($, wanted)
    if (wanted) void watchIo($)
    if (wanted) await $.ui.open({ id: PANE, title: 'Questions' })
    else await $.ui.close({ id: PANE })

    return {
      text: wanted
        ? `split-view on. Claude's rules for the pane are in ${rules}: they apply from the next session.`
        : `split-view off: tool rows are back in the transcript, ${rules} is removed.`,
    }
  })

  // Pushed after each turn and whenever a rate-limit window moves a whole point.
  on('session.measure', async ($, e, next) => {
    await saveUsage($, e)
    if (await read($, enabled)) await captureQuestions($).catch(() => undefined)

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    if (!(await read($, enabled))) return next(e)
    const args = e as unknown as Record<string, unknown>
    if (e.tool === 'AskUserQuestion' && Array.isArray(args.questions)) {
      await addQuestions(
        $,
        args.questions.map(one => String((one as { question?: unknown }).question ?? '')),
      )
    }
    const entry: Activity = {
      id: e.tool_use_id,
      kind: 'tool',
      title: e.tool,
      summary: summaryOf(e.tool, args, await read($, lang)),
      label: labelOf(args),
      added: 0,
      removed: 0,
      status: 'runs',
    }
    await addActivity($, entry)
    const ran = await next(e)
    const status: Activity['status'] = ran.deny !== undefined ? 'denied' : ran.isError ? 'failed' : 'ok'
    const stat =
      status === 'ok' && (e.tool === 'Edit' || e.tool === 'Write') ? diffStatOf(ran.result) : { added: 0, removed: 0 }
    const line = status === 'ok' ? firstLineOf(ran.result) : undefined
    const isFileChange = status === 'ok' && (e.tool === 'Edit' || e.tool === 'Write')
    const before = isFileChange
      ? await saveBefore($, entry.id, entry.label, ran.result).catch(() => undefined)
      : undefined
    const output = outputOf(ran.deny ?? ran.text ?? '', await read($, lang))
    await update($, activity, list =>
      list.map(one => (one.id === entry.id ? { ...one, status, ...stat, line, before, output } : one)),
    )

    return ran
  }).catch(($, e, next) => next(e))

  on('session.append', async ($, e, next) => {
    const stored = await next(e)
    if (!(await read($, enabled))) return stored
    const isMainResponse = e.door === 'response' && e.agentId === undefined
    const content = isMainResponse && Array.isArray(e.message.content) ? e.message.content : []
    for (const block of content as ReadonlyArray<{ type: string; text?: string; thinking?: string }>) {
      if (block.type === 'thinking' && block.thinking) {
        await addActivity($, {
          id: crypto.randomUUID(),
          kind: 'thinking',
          title: '',
          summary: '',
          added: 0,
          removed: 0,
          label: oneLine(block.thinking).slice(0, 4000),
          status: 'ok',
        })
      }
    }

    return stored
  }).catch(($, e, next) => next(e))

  on('prompt.submit', async ($, e, next) => {
    if (isTypedPrompt(e.text) && e.command === undefined && (await read($, firstPrompt)) === '') {
      await update($, firstPrompt, () => oneLine(e.text))
      void generateTitle($, e.text).catch(() => undefined)
    }
    // Questions stay in the pane until the person removes them with ✕; a pick only lasts until the prompt is sent.
    await update($, questions, list =>
      list.map(one => (one.status === 'picked' ? { ...one, status: 'open' as const } : one)),
    )

    return next(e)
  }).catch(($, e, next) => next(e))

  // Tool rows leave the transcript (they are in the pane); ctrl+o still shows them.
  // Questions and subagents stay: their output is an answer the person reads.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    const isKept = e.props.isExpanded || KEPT_TOOLS.has(e.props.tool) || !(await read($, enabled))

    return isKept ? next(e) : <Box />
  })

  // The block under a tool row (an edit's diff, a command's output) leaves too.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    const isKept = e.props.isExpanded || KEPT_TOOLS.has(e.props.tool) || !(await read($, enabled))

    return isKept ? next(e) : <Box />
  })

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const { Box } = $.ui.resolve(e)
    const isKept =
      e.props.isExpanded || e.props.calls.some(call => KEPT_TOOLS.has(call.tool)) || !(await read($, enabled))

    return isKept ? next(e) : <Box />
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const language = await read($, lang)
    const texts = TEXT[language]
    const items = await read($, questions)

    const setStatus = (id: string, status: Question['status']) =>
      update($, questions, all => all.map(one => (one.id === id ? { ...one, status } : one)))

    // A pick appends to the draft, so several questions are answered in one prompt;
    // a second press on a picked question takes it back out.
    const pick = (question: Question) => async () => {
      const quote = `> ${question.text}`
      const { text: draft } = await $.prompt.read()
      if (question.status === 'picked') {
        const rest = draft
          .split('\n')
          .filter(line => line !== quote)
          .join('\n')
        await $.prompt.fill({ text: rest, mode: 'replace' })
        await setStatus(question.id, 'open')
        return
      }
      const needsBreak = draft !== '' && !draft.endsWith('\n')
      await $.prompt.fill({ text: `${needsBreak ? '\n' : ''}${quote}\n`, mode: 'append' })
      await setStatus(question.id, 'picked')
    }
    const width = Math.max(10, e.props.bodyColumns)
    const rows = e.props.scroll.bodyRows

    // Each section has its own window: questions at most 40% of the pane, each whole on as many rows as it wraps to.
    // "✕ " then "○ " and the text; 4 columns spare as words wrap before the last column.
    const rowsOf = (question: Question) => Math.ceil((question.text.length + 2) / Math.max(1, width - 6))
    const qBudget = Math.max(1, Math.floor(rows * 0.4) - 1)
    const fitFrom = (start: number) => {
      const shown: Question[] = []
      let used = 0
      for (const question of items.slice(start)) {
        if (shown.length > 0 && used + rowsOf(question) > qBudget) break
        shown.push(question)
        used += rowsOf(question)
      }

      return { shown, used }
    }
    // Furthest offset that still fills the window to the last question.
    const qMax = items.findIndex((_, index) => fitFrom(index).shown.length === items.length - index)
    const qOffset = Math.min(await read($, questionsOffset), Math.max(0, qMax))
    const { shown: qShown, used: qUsed } = fitFrom(qOffset)
    const qRoom = Math.max(1, qUsed)
    const scrollQuestions = (to: number) => () =>
      update($, questionsOffset, () => Math.min(Math.max(0, qMax), Math.max(0, to)))

    const all = await read($, activity)
    const opened = await read($, expandedId)
    const openedEntry = all.find(entry => entry.id === opened)
    // The open command's full text takes rows of its own (one per `width` characters).
    // +1: word wrapping can end a row before the last column.
    const rowsOfText = (text: string) =>
      text.split('\n').reduce((sum, one) => sum + Math.max(1, Math.ceil(one.length / Math.max(1, width - 2))), 0)
    const openedRows =
      openedEntry && openedEntry.label !== ''
        ? rowsOfText(`$ ${openedEntry.label}`) + 1 + (openedEntry.output ? rowsOfText(openedEntry.output) : 0)
        : 0
    const measured = await read($, usage)
    // Separator, then two groups of a title and two rows each.
    const usageRows = 1 + 3 + 3
    // Commandes gets what is left after the session row, the Questions header, the separator and the Commandes header.
    const room = Math.max(3, rows - qRoom - 4 - openedRows - usageRows)
    const title =
      (await read($, manualTitle)) ||
      (await read($, sessionTitle)) ||
      (await read($, generatedTitle)) ||
      (await read($, firstPrompt))
    const currentBranch = await read($, branch)
    const gauges: Gauge[] = [
      ...measured.limits.map(limit => ({
        name: LIMIT_NAME[limit.kind] ?? limit.kind,
        percent: limit.percentUsed,
        reset: limit.resetsAt ? `↺${resetOf(limit.resetsAt, language)}` : '',
      })),
      { name: 'ctx', percent: measured.contextPercent, reset: '' },
    ]
    const rateLimitRow = gauges.filter(gauge => gauge.name !== 'ctx')
    const machine = await read($, system)
    const machineRow: Gauge[] = [
      { name: 'cpu', percent: machine.cpu, reset: '' },
      { name: 'ram', percent: machine.ram, reset: '' },
    ]
    const diskRow: Gauge[] = [
      { name: 'disk', percent: machine.disk, reset: '' },
      {
        name: 'io',
        percent: machine.io === undefined ? undefined : Math.min(100, (machine.io / IO_FULL_MBPS) * 100),
        reset: '',
        text: machine.io === undefined ? undefined : ` ${rateOf(machine.io)}`,
      },
    ]
    // One size for every gauge: what the tightest row leaves.
    const cells = Math.min(...[rateLimitRow, machineRow, diskRow].map(row => cellsFor(row, width)))
    // A file row opens the file too; any row shows its full text and output.
    const toggle = (entry: Activity) => async () => {
      if (FILE_TOOLS.has(entry.title) && entry.label !== '') await openInEditor($, entry)
      await update($, expandedId, now => (now === entry.id ? '' : entry.id))
    }
    const maxOffset = Math.max(0, all.length - room)
    const offset = Math.min(await read($, commandsOffset), maxOffset)
    const end = all.length - offset
    // Drawn: enough lines to fill any gap; the box clips the oldest ones at its top.
    const recent = all.slice(Math.max(0, end - rows), end)
    const scrollCommands = (to: number) => () => update($, commandsOffset, () => Math.min(maxOffset, Math.max(0, to)))

    // ⤒ ▲ ▼ ⤓ for one section; `up`/`down` say which way is possible.
    const bar = (
      id: string,
      up: boolean,
      down: boolean,
      act: Record<'top' | 'up' | 'down' | 'bottom', () => unknown>,
      keys: [string, string],
    ) => (
      <Box flexDirection="row">
        <Button key={`${id}-top`} plain onPress={act.top}>
          <Text color={up ? 'cyan' : 'gray'}> ⤒ </Text>
        </Button>
        <Button key={`${id}-up`} plain hotkey={keys[0]} onPress={act.up}>
          <Text color={up ? 'cyan' : 'gray'}> ▲ </Text>
        </Button>
        <Button key={`${id}-down`} plain hotkey={keys[1]} onPress={act.down}>
          <Text color={down ? 'cyan' : 'gray'}> ▼ </Text>
        </Button>
        <Button key={`${id}-bottom`} plain onPress={act.bottom}>
          <Text color={down ? 'cyan' : 'gray'}> ⤓ </Text>
        </Button>
      </Box>
    )

    // The pane's exact height: Questions and the gauges keep theirs, Commandes takes the rest.
    return (
      <Box flexDirection="column" height={rows}>
        <Box flexDirection="column" flexShrink={0}>
          <Text>
            {clip(
              [
                { text: '▍', color: 'cyan' },
                { text: title || currentBranch || texts.untitled, color: 'cyan', bold: true },
                { text: title && currentBranch ? `  ⎇ ${currentBranch}` : '', color: 'gray', italic: true },
              ],
              width - 1,
            )
              .filter(segment => segment.text !== '')
              .map(segment => (
                <Text color={segment.color} weight={segment.bold ? 'bold' : undefined} italic={segment.italic}>
                  {segment.text}
                </Text>
              ))}
          </Text>
          <Box flexDirection="row">
            <Text weight="bold">Questions </Text>
            <Text dimColor>
              {items.length === 0 ? '' : `${qOffset + 1}–${qOffset + qShown.length}/${items.length} `}
            </Text>
            {bar(
              'questions',
              qOffset > 0,
              qOffset < qMax,
              {
                top: scrollQuestions(0),
                up: scrollQuestions(qOffset - 1),
                down: scrollQuestions(qOffset + 1),
                bottom: scrollQuestions(qMax),
              },
              ['u', 'd'],
            )}
          </Box>
          {items.length === 0 && <Text dimColor>{texts.noQuestions}</Text>}
          {qShown.map(question => (
            <Box flexDirection="row">
              <Button key={`${question.id}-x`} plain onPress={() => removeQuestions($, [question.text])}>
                <Text color="red">✕ </Text>
              </Button>
              <Button key={question.id} plain onPress={pick(question)}>
                <Text color={COLOR[question.status]}>{MARK[question.status]} </Text>
                {question.text}
              </Button>
            </Box>
          ))}
          <Text dimColor>{'─'.repeat(width)}</Text>
          <Box flexDirection="row">
            <Text weight="bold">{texts.commands} </Text>
            <Text dimColor>{all.length === 0 ? '' : `${Math.max(1, end - room + 1)}–${end}/${all.length} `}</Text>
            {bar(
              'commands',
              offset < maxOffset,
              offset > 0,
              {
                top: scrollCommands(maxOffset),
                up: scrollCommands(offset + 1),
                down: scrollCommands(offset - 1),
                bottom: scrollCommands(0),
              },
              ['k', 'j'],
            )}
          </Box>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden" justifyContent="flex-end">
          {recent.length === 0 && <Text dimColor>{texts.noCommands}</Text>}
          {recent.map(entry => (
            <Box
              flexDirection="column"
              flexShrink={0}
              backgroundColor={entry.id === opened ? OPENED_BACKGROUND : undefined}
            >
              <Button key={entry.id} plain onPress={toggle(entry)}>
                {clip(
                  entry.kind !== 'tool'
                    ? [
                        { text: entry.id === opened ? '▸ ' : '', color: 'cyan' },
                        { text: `💭 ${entry.label}`, color: 'gray', italic: true },
                      ]
                    : [
                        { text: entry.id === opened ? '▸ ' : '', color: 'cyan' },
                        { text: `${ICON[entry.status]} `, color: STATUS_COLOR[entry.status] },
                        { text: entry.summary, color: TOOL_COLOR[entry.title] ?? 'white' },
                        { text: entry.added > 0 ? ` +${entry.added}` : '', color: 'green' },
                        { text: entry.removed > 0 ? ` −${entry.removed}` : '', color: 'red' },
                        { text: entry.title === 'Bash' ? `  $ ${entry.label}` : '', dimColor: true },
                      ],
                  width - 1,
                )
                  .filter(segment => segment.text !== '')
                  .map(segment => (
                    <Text color={segment.color} dimColor={segment.dimColor} italic={segment.italic}>
                      {segment.text}
                    </Text>
                  ))}
              </Button>
              {entry.id === opened && entry.label !== '' && (
                <Box paddingLeft={2}>
                  {/* A press anywhere in the full text closes it: no scrolling back to its row. */}
                  <Button key={`${entry.id}-full`} plain onPress={() => update($, expandedId, () => '')}>
                    <Text color="white">{entry.kind === 'tool' ? `$ ${entry.label}` : entry.label}</Text>
                    {entry.output ? (
                      <Text color={entry.status === 'ok' ? 'gray' : 'red'}>{`\n${entry.output}`}</Text>
                    ) : null}
                  </Button>
                </Box>
              )}
            </Box>
          ))}
        </Box>
        <Box flexDirection="column" flexShrink={0}>
          <Text dimColor>{'─'.repeat(width)}</Text>
          {[
            { row: rateLimitRow, title: texts.tokens },
            { row: gauges.filter(gauge => gauge.name === 'ctx') },
            { row: machineRow, title: texts.performance },
            { row: diskRow },
          ].map(({ row, title }) => (
            <Box flexDirection="column">
              {title !== undefined && <Text weight="bold">{title}</Text>}
              <Text>
                {clip(
                  row.flatMap((gauge, index) => [
                    { text: index > 0 ? ' · ' : '', dimColor: true },
                    {
                      text: gauge.name.padEnd(GAUGE_NAME_WIDTH),
                      color: GAUGE_COLOR[gauge.name] ?? 'white',
                      bold: true,
                    },
                    {
                      text: gaugeOf(gauge.percent ?? 0, cells).filled,
                      color: gauge.percent === undefined ? 'gray' : levelColor(gauge.percent),
                    },
                    { text: gaugeOf(gauge.percent ?? 0, cells).empty, color: 'gray' },
                    {
                      text:
                        gauge.percent === undefined
                          ? '    –'
                          : (gauge.text ?? ` ${String(Math.round(gauge.percent)).padStart(3)}%`),
                      color: gauge.percent === undefined ? 'gray' : levelColor(gauge.percent),
                      bold: true,
                    },
                    { text: gauge.reset ? ` ${gauge.reset}` : '', color: 'gray', italic: true },
                  ]),
                  width - 1,
                )
                  .filter(segment => segment.text !== '')
                  .map(segment => (
                    <Text
                      color={segment.color}
                      dimColor={segment.dimColor}
                      weight={segment.bold ? 'bold' : undefined}
                      italic={segment.italic}
                    >
                      {segment.text}
                    </Text>
                  ))}
              </Text>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}
