// A typed prompt, not a command, a caveat or a tool result the engine stores as a user row.
export const isTypedPrompt = (text: string) =>
  text.trim() !== '' && !text.trim().startsWith('<') && !text.trim().startsWith('/')

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

export const baseName = (path: unknown) =>
  String(path ?? '')
    .split('/')
    .pop() ?? ''

type Segment = { text: string; color?: string; dimColor?: boolean; italic?: boolean; bold?: boolean }

// A Button never truncates its text, so a row is cut to `max` characters here: one row each.
export const clip = (segments: Segment[], max: number) =>
  segments.reduce<{ out: Segment[]; left: number }>(
    ({ out, left }, segment) => {
      if (left <= 0) return { out, left }
      if (segment.text.length <= left) return { out: [...out, segment], left: left - segment.text.length }

      return { out: [...out, { ...segment, text: `${segment.text.slice(0, Math.max(0, left - 1))}…` }], left: 0 }
    },
    { out: [], left: max },
  ).out
