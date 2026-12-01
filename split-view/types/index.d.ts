export type Activity = {
  id: string
  kind: 'tool' | 'thinking'
  title: string
  summary: string
  label: string
  added: number
  removed: number
  line?: number
  before?: string
  output?: string
  status: 'runs' | 'ok' | 'failed' | 'denied'
}

export type Question = {
  id: string
  text: string
  status: 'open' | 'picked'
}

export type Usage = {
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  contextPercent?: number
}

export type System = { cpu?: number; ram?: number; disk?: number; io?: number }

declare module 'claude-code' {
  interface PluginState {
    'split-view': {
      activity: Shaped<Activity[]>
      questions: Shaped<Question[]>
      commandsOffset: number
      questionsOffset: number
      expandedId: string
      usage: Shaped<Usage>
      system: Shaped<System>
      enabled: boolean
      lang: 'fr' | 'en'
      sessionTitle: string
      branch: string
      manualTitle: string
      firstPrompt: string
      generatedTitle: string
      seenQuestions: string[]
    }
  }
}
