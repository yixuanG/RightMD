export type BridgeStatus = {
  up: boolean
  root: string
  current: string
  currentAbs: string
  pending: number
  parked?: number
  // the bridge is rooted outside this session's folder: another session owns the editor
  elsewhere?: boolean
}

export type Delivered = {
  id: number
  source: string
  lines: string
  prompt: string
  mode: 'insert' | 'send' | 'attach'
  at: number
}

// A quote shown in the prompt box as `ref`, attached as `quote` when sent.
export type Staged = {
  ref: string
  quote: string
  at: number
}

declare module 'claude-code' {
  interface PluginState {
    'edit-in-claude': { status: Shaped<BridgeStatus>; delivered: Shaped<Delivered[]>; staged: Shaped<Staged[]> }
  }
}
