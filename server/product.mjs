// Shared identity for the bridge, MCP adapter and harness installer.
export const PRODUCT_SLUG = 'edit-in-claude'
export const CLAUDE_HOME_DIR = '.claude'
export const BRIDGE_CONFIG_DIR = [CLAUDE_HOME_DIR, PRODUCT_SLUG]
export const BRIDGE_ENV_PREFIX = 'EDIT_IN_CLAUDE'
export const BRIDGE_ENV = {
  port: `${BRIDGE_ENV_PREFIX}_PORT`,
  root: `${BRIDGE_ENV_PREFIX}_ROOT`,
  token: `${BRIDGE_ENV_PREFIX}_TOKEN`,
}
export const BRIDGE_WRITE_HEADER = `x-${PRODUCT_SLUG}`
export const BRIDGE_TOKEN_HEADER = `${BRIDGE_WRITE_HEADER}-token`
export const BRIDGE_TOKEN_FILE_PREFIX = 'token-'
