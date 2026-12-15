// A control character would end the OSC escape sequence that sets the tab title early.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g

// line: the last "custom-title" line of the transcript, written by /rename.
export const nameOf = (line: string, folder: string): string => {
  try {
    const parsed: unknown = JSON.parse(line)
    const customTitle = typeof parsed === 'object' && parsed !== null ? (parsed as { customTitle?: unknown }).customTitle : undefined
    if (typeof customTitle !== 'string') return folder

    return customTitle.replace(CONTROL_CHARACTERS, '').trim() || folder
  } catch {
    return folder
  }
}
