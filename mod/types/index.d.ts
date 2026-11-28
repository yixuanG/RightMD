export type BridgeStatus = {
  up: boolean
  root: string
  current: string
  currentAbs: string
  pending: number
  parked?: number
}

export type Delivered = {
  id: number
  source: string
  lines: string
  prompt: string
  mode: 'insert' | 'send' | 'attach'
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'edit-in-claude': { status: Shaped<BridgeStatus>; delivered: Shaped<Delivered[]> }
  }
}
