// Every knob the server reads from the environment, in one place.
// Nothing else in the server should touch process.env directly.
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.resolve(HERE, '../web/dist')

export const HOST = '127.0.0.1'
export const PORT = Number(process.env.EDIT_IN_CLAUDE_PORT || 4517)
export const ROOT = path.resolve(process.env.EDIT_IN_CLAUDE_ROOT || process.cwd())
export const TOKEN = process.env.EDIT_IN_CLAUDE_TOKEN || ''

// Desktop Preview may hand us its own PORT and pass --keep-alive; see relay.mjs.
export const KEEP_ALIVE = process.argv.includes('--keep-alive')

export const MD_EXT = new Set(['.md', '.markdown', '.mdx', '.txt'])
export const MAX_BYTES = 8 * 1024 * 1024
// A write we made ourselves must not echo back as an external change.
export const SELF_WRITE_TTL = 15_000

// One cookie name per listening port, so the bridge (4517) and a relay (4518)
// never overwrite each other's session.
export const COOKIE = `eic_${PORT}`
export const PREVIEW_ARM_MS = 15_000

export const tokenFile = (port = PORT, home = process.env.HOME || os.homedir()) =>
  path.join(home, '.claude', 'edit-in-claude', `token-${port}`)
