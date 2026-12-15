import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Moment, Settings } from '../types'
import { nameOf } from './title'

const COMMAND = 'signal'
const PANE = 'waiting-signal'
const MESSAGES: Record<Moment, string> = {
  done: 'Claude finished and waits for you',
  question: 'Claude asks you a question',
  permission: 'Claude needs your permission',
}
const HOURGLASS_HINT = 'Shows ⏳ in the terminal tab title while Claude waits, removed when it works again'
const NOTIFICATION_HINT = 'Also shows a system notification, with the folder and why Claude waits'

type Os = {
  sounds: readonly string[]
  sound: string
  hasVolume: boolean
  hasTitle: boolean
  play: (name: string, volume: number) => string[]
  notify: (title: string, text: string) => string[]
}

const quotePs = (text: string) => `'${text.replace(/'/g, "''")}'`
const ps = (shell: string, script: string) => [shell, '-NoProfile', '-NonInteractive', '-Command', script]
const windowsSounds = ['Chimes', 'Chord', 'Ding', 'Notify', 'Tada', 'Windows Ding']
const playWindows = (shell: string) => (name: string) =>
  ps(shell, `(New-Object Media.SoundPlayer (Join-Path $env:WINDIR ${quotePs(`Media\\${name}.wav`)})).PlaySync()`)
// Toasts need a registered app id: borrow PowerShell's.
const notifyWindows = (shell: string) => (title: string, text: string) =>
  ps(
    shell,
    [
      '$m = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
      '$x = $m::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)',
      '$t = $x.GetElementsByTagName("text")',
      `$t.Item(0).AppendChild($x.CreateTextNode(${quotePs(title)})) > $null`,
      `$t.Item(1).AppendChild($x.CreateTextNode(${quotePs(text)})) > $null`,
      `$m::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))`,
    ].join('; '),
  )
const linuxSounds = ['bell', 'complete', 'dialog-information', 'message', 'message-new-instant', 'service-login', 'window-attention']

const OSES: Record<'macos' | 'linux' | 'wsl' | 'windows', Os> = {
  macos: {
    sounds: ['Basso', 'Blow', 'Bottle', 'Frog', 'Funk', 'Glass', 'Hero', 'Morse', 'Ping', 'Pop', 'Purr', 'Sosumi', 'Submarine', 'Tink'],
    sound: 'Glass',
    hasVolume: true,
    hasTitle: true,
    play: (name, volume) => ['afplay', '-v', String(volume), `/System/Library/Sounds/${name}.aiff`],
    notify: (title, text) => [
      'osascript', '-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', text, title,
    ],
  },
  linux: {
    sounds: linuxSounds,
    sound: 'complete',
    hasVolume: true,
    hasTitle: true,
    play: (name, volume) => ['paplay', `--volume=${Math.round(volume * 65536)}`, `/usr/share/sounds/freedesktop/stereo/${name}.oga`],
    notify: (title, text) => ['notify-send', title, text],
  },
  wsl: {
    sounds: windowsSounds,
    sound: 'Notify',
    hasVolume: false,
    hasTitle: true,
    play: playWindows('powershell.exe'),
    notify: notifyWindows('powershell.exe'),
  },
  windows: {
    sounds: windowsSounds,
    sound: 'Notify',
    hasVolume: false,
    hasTitle: false,
    play: playWindows('powershell'),
    notify: notifyWindows('powershell'),
  },
}

// A mod has no tab-title API: write the title to the tty of the first ancestor that has one.
const TITLE_SCRIPT = `p=$$
while [ "$p" -gt 1 ]; do
  t=$(ps -o tty= -p "$p" | tr -d ' ')
  case "$t" in ''|'?'|'??') p=$(ps -o ppid= -p "$p" | tr -d ' ') ;; *) break ;; esac
done
[ "$p" -gt 1 ] || exit 0
printf '\\033]0;%s\\007' "$1" > "/dev/$t"`

let os: Os | undefined
let folder = ''
// The session name set with /rename, else the folder; shown is the last one written to the tab.
let name = ''
let shown = ''

const DEFAULTS: Settings = { on: true, sound: '', volume: 0.5, hourglass: true, notification: false }
const settings = atom({ plugin: 'waiting-signal', key: 'settings' } as const, DEFAULTS)

// $.store is shared by every session: read it each time so a change in one tab reaches the others.
const load = async ($: EngineInterface): Promise<Settings> => {
  const raw = await $.store.get('settings')
  // 0.2 kept 'on' and 'sound' as keys of their own.
  const got: Partial<Settings> =
    typeof raw === 'object' && raw !== null
      ? (raw as Partial<Settings>)
      : { on: (await $.store.get('on')) !== false, sound: String((await $.store.get('sound')) ?? '') }
  const now = { ...DEFAULTS, ...got }
  if (os !== undefined && !os.sounds.includes(now.sound)) now.sound = os.sound
  await update($, settings, () => now)

  return now
}

const change = async ($: EngineInterface, fn: (s: Settings) => Settings) => {
  const next = fn(await load($))
  await update($, settings, () => next)
  await $.store.set('settings', next)

  return next
}

const run = ($: EngineInterface, argv: string[]) => void $.process.run(argv).catch(() => {})

const play = ($: EngineInterface, name: string, volume: number) => {
  if (os !== undefined) run($, os.play(name, volume))
}

const title = ($: EngineInterface, text: string) => {
  if (os?.hasTitle) run($, ['sh', '-c', TITLE_SCRIPT, 'sh', text])
}

const notify = ($: EngineInterface, text: string) => {
  if (os !== undefined) run($, os.notify(`Claude Code · ${folder}`, text))
}

const setOn = async ($: EngineInterface, on: boolean) => {
  await change($, s => ({ ...s, on }))

  return { text: on ? 'Signal on.' : 'Signal off.' }
}

const setSound = async ($: EngineInterface, sound: string) => {
  const s = await change($, s => ({ ...s, sound }))
  play($, sound, s.volume)

  return { text: `Sound: ${sound}.` }
}

const setVolume = async ($: EngineInterface, delta: number) => {
  const s = await change($, s => ({
    ...s,
    volume: Math.round(Math.min(1, Math.max(0.1, s.volume + delta)) * 10) / 10,
  }))
  play($, s.sound, s.volume)
}

const openTab = async ($: EngineInterface) => {
  await load($)
  await $.ui.open({ id: PANE, title: 'Signal', focus: true })

  return { text: 'Signal tab opened.' }
}

const momentOf = (status: string, waitingFor: string | undefined, last: string): Moment | undefined => {
  // A dialog the person opened (double Esc's rewind, /config...) is no wait on Claude's side.
  if (status === 'waiting' && waitingFor === 'dialog open') return undefined
  if (status === 'waiting') return waitingFor === 'permission prompt' ? 'permission' : 'question'
  if (status === 'idle' && last === 'busy') return 'done'

  return undefined
}

let last = 'idle'
let titled = false
let aborted = false
// Only a model turn of the main loop ends with a signal: a local command (/signal, /config...) goes busy then idle too.
let turned = false
// turn.complete and session.state carry no order between them: wait this long before ringing an end of turn.
const DONE_DELAY_MS = 300

// /rename appends a custom-title line to the transcript: the last one is the current name.
const readName = async ($: EngineInterface) => {
  name = await $.session
    .info()
    .then(({ transcriptPath }) =>
      $.process.run(['sh', '-c', 'grep -a \'"type":"custom-title"\' "$1" | tail -n 1', 'sh', transcriptPath], { timeoutMs: 5000 }),
    )
    .then(({ stdout }) => nameOf(stdout, folder))
    .catch(() => folder)
}

// A local command such as /rename ends idle without a signal: show the name it may have changed.
const followName = async ($: EngineInterface) => {
  await readName($)
  if (name === shown || !(await load($)).hourglass) return
  title($, name)
  shown = name
}

const signal = async ($: EngineInterface, moment: Moment) => {
  const s = await load($)
  if (!s.on) return
  play($, s.sound, s.volume)
  if (s.notification) notify($, MESSAGES[moment])
  if (s.hourglass) {
    await readName($)
    title($, `⏳ ${name}`)
    titled = true
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Sound and ⏳ when Claude waits for you: /signal opens its settings',
    })
    const { platform } = await $.session.info()
    os = platform === 'macos' || platform === 'linux' || platform === 'wsl' || platform === 'windows' ? OSES[platform] : undefined
    folder = (await $.session.cwd()).split(/[\\/]/).filter(Boolean).pop() ?? ''
    shown = folder
    await readName($)
    const s = await load($)
    if (name !== folder && s.hourglass) {
      title($, name)
      shown = name
    }

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    const name = rest.join(' ')
    if (verb === '' || (verb === 'sound' && name === '')) return openTab($)
    if (verb === 'on') return setOn($, true)
    if (verb === 'off') return setOn($, false)
    const sounds = os?.sounds ?? []
    const usage = `Usage: /signal [on|off|sound <name>]. Sounds: ${sounds.join(', ')}`
    if (verb === 'sound') {
      const match = sounds.find(one => one.toLowerCase() === name.toLowerCase())

      return match === undefined ? { text: `Unknown sound "${name}". ${usage}` } : setSound($, match)
    }

    return { text: usage }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = (await read($, settings)) as Settings
    if (os === undefined) return <Text color="error">This system is not supported: no sound player known for it.</Text>
    const nameWidth = Math.max(...os.sounds.map(one => one.length)) + 3
    // The terminal has no tooltips: the hint sits under its option, lit while hovered.
    const option = (key: string, isSet: boolean, label: string, hint: string, onPress: () => void) => (
      <Box key={key} flexDirection="column">
        <Button key={`${key}-toggle`} label={label} onPress={onPress}>
          <Text color={isSet ? 'success' : 'inactive'}>{`${isSet ? '✓' : '·'} ${label}`}</Text>
        </Button>
        <Box paddingLeft={2}>
          <Text dimColor hover={{ dimColor: false }}>
            {hint}
          </Text>
        </Box>
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={2}>
          <Text bold>Signal</Text>
          <Text bold color={s.on ? 'success' : 'error'}>{s.on ? 'ON' : 'OFF'}</Text>
          <Button key="toggle" onPress={() => void setOn($, !s.on)}>
            {s.on ? 'Turn off' : 'Turn on'}
          </Button>
        </Box>
        {os.hasVolume && (
          <Box flexDirection="row" gap={2}>
            <Text>Volume</Text>
            <Button key="volume-down" onPress={() => void setVolume($, -0.1)}>
              −
            </Button>
            <Text color="suggestion">{`${Math.round(s.volume * 100)}%`}</Text>
            <Button key="volume-up" onPress={() => void setVolume($, 0.1)}>
              +
            </Button>
          </Box>
        )}
        <Box flexDirection="column" gap={1}>
          <Text bold>Also</Text>
          {os.hasTitle &&
            option('hourglass', s.hourglass, 'Tab ⏳', HOURGLASS_HINT, () =>
              void change($, x => ({ ...x, hourglass: !x.hourglass })),
            )}
          {option('notification', s.notification, 'Notification', NOTIFICATION_HINT, () =>
            void change($, x => ({ ...x, notification: !x.notification })),
          )}
        </Box>
        <Box flexDirection="column">
          <Text bold>Sound</Text>
          {os.sounds.map(one => (
            <Box flexDirection="row" gap={1}>
              <Box width={nameWidth} flexShrink={0}>
                <Text bold={one === s.sound} color={one === s.sound ? 'success' : undefined}>
                  {one === s.sound ? `● ${one}` : `  ${one}`}
                </Text>
              </Box>
              <Button key={`test-${one}`} onPress={() => play($, one, s.volume)}>
                <Text color="suggestion">▶ Test</Text>
              </Button>
              <Button key={`choose-${one}`} onPress={() => void setSound($, one)}>
                <Text color="merged">Choose</Text>
              </Button>
            </Box>
          ))}
        </Box>
        <Box flexDirection="row" gap={2}>
          <Button key="done" variant="primary" onPress={() => void $.ui.close({ id: PANE })}>
            <Text bold color="success">✓ Done</Text>
          </Button>
          <Text dimColor>Changes are saved as you make them.</Text>
        </Box>
      </Box>
    )
  })

  // The person stopped the turn (Esc, Ctrl+C): they are already looking, so no signal.
  // session.stop is raised before the abort; turn.complete covers a stop it missed.
  on('session.stop', ($, e, next) => {
    aborted = true

    return next(e)
  })

  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) turned = true

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined && e.reason === 'aborted') aborted = true

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    const moment = momentOf(e.status, e.waitingFor, last)
    last = e.status
    if (moment === 'done') {
      $.clock.after(DONE_DELAY_MS, () => {
        const rings = turned && !aborted && last === 'idle'
        aborted = false
        turned = false
        if (rings) void signal($, 'done')
      })
    } else if (moment !== undefined) {
      void signal($, moment)
    } else if (e.status === 'busy') {
      aborted = false
      if (titled) {
        title($, name)
        shown = name
        titled = false
      }
    } else if (e.status === 'idle') {
      void followName($)
    }

    return next(e)
  })
}
