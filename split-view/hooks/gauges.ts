import { TEXT } from './i18n'
import type { Lang } from './i18n'

export const SYSTEM_EVERY_MS = 10_000

export const percentIn = (text: string, pattern: RegExp) => {
  const found = pattern.exec(text)?.[1]

  return found === undefined ? undefined : Number(found)
}

export const LIMIT_NAME: Record<string, string> = { five_hour: '5h', seven_day: '7j', spend_limit: '€' }

export const levelColor = (percent: number) => (percent >= 80 ? 'red' : percent >= 50 ? 'yellow' : 'green')

// `14:30` today, `lun. 14:30` on another day.
export const resetOf = (iso: string, lang: Lang) => {
  const date = new Date(iso)
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

  return date.toDateString() === new Date().toDateString() ? time : `${TEXT[lang].days[date.getDay()]} ${time}`
}

export const GAUGE_COLOR: Record<string, string> = {
  '5h': 'magenta',
  '7j': 'blue',
  ctx: 'cyan',
  cpu: '#e5c07b',
  ram: '#98c379',
  disk: '#d19a66',
  io: '#c678dd',
}

// A gauge of `cells` cells in eighths of a cell: the filled part, then the empty cells.
const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉']

export const gaugeOf = (percent: number, cells: number) => {
  const eighths = Math.round((Math.min(100, Math.max(0, percent)) / 100) * cells * 8)
  const full = Math.floor(eighths / 8)
  const filled = '█'.repeat(full) + (EIGHTHS[eighths % 8] ?? '')

  return { filled, empty: '░'.repeat(Math.max(0, cells - full - (eighths % 8 > 0 ? 1 : 0))) }
}

// `text` stands for the percentage when the figure is no share (io's MB/s).
export type Gauge = { name: string; percent?: number; reset: string; text?: string }

// io's gauge is full at 500 MB/s, a guess for a laptop SSD: tune it if the gauge sits pinned or empty.
export const IO_FULL_MBPS = 500

export const rateOf = (mbps: number) => `${mbps < 10 ? mbps.toFixed(1) : Math.round(mbps)} MB/s`

// Names padded to one width ("disk" and a space) so the gauges start in one column.
export const GAUGE_NAME_WIDTH = 5

// The gauges of one row share what the pane's width leaves after their texts.
export const cellsFor = (row: Gauge[], width: number) => {
  const texts = row.reduce(
    (sum, gauge) =>
      sum + GAUGE_NAME_WIDTH + (gauge.text ?? ' 100%').length + (gauge.reset ? gauge.reset.length + 1 : 0),
    3 * (row.length - 1),
  )

  return Math.max(5, Math.floor((width - 2 - texts) / Math.max(1, row.length)))
}
