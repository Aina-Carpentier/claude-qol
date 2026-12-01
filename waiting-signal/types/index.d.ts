export type Moment = 'done' | 'question' | 'permission'

export type Settings = {
  on: boolean
  sound: string
  volume: number
  hourglass: boolean
  notification: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'waiting-signal': { settings: Settings }
  }
}
