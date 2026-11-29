// Shared identity for the bridge, MCP adapter and harness installers.
import pkg from '../package.json' with { type: 'json' }
import { legacyBridgeEnv } from '../mod/hooks/bridge-env.mjs'

export const PRODUCT_SLUG = pkg.name
export const PRODUCT_VERSION = pkg.version
export const LEGACY_PRODUCT_SLUG = 'edit-in-claude'
export const CLAUDE_HOME_DIR = '.claude'
export const BRIDGE_CONFIG_DIR = `.${PRODUCT_SLUG}`
export const BRIDGE_CONFIG_FILE = 'config.json'
export const BRIDGE_ENV_PREFIX = PRODUCT_SLUG.toUpperCase()
export const BRIDGE_ENV = {
  port: `${BRIDGE_ENV_PREFIX}_PORT`,
  root: `${BRIDGE_ENV_PREFIX}_ROOT`,
  token: `${BRIDGE_ENV_PREFIX}_TOKEN`,
}
export const BRIDGE_WRITE_HEADER = `x-${PRODUCT_SLUG}`
export const BRIDGE_TOKEN_HEADER = `${BRIDGE_WRITE_HEADER}-token`
export const BRIDGE_TOKEN_FILE_PREFIX = 'token-'
export const bridgeCookie = (port) => `mir_${port}`

export function readBridgeEnv(name, env = process.env) {
  return env[name] ?? env[legacyBridgeEnv(name)]
}
