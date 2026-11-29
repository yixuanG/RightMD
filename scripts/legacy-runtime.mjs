import fs from 'node:fs/promises'
import path from 'node:path'

import { BRIDGE_CONFIG_FILE, BRIDGE_TOKEN_FILE_PREFIX, CLAUDE_HOME_DIR, LEGACY_PRODUCT_SLUG } from '../server/product.mjs'

export async function removeLegacyRuntime(home) {
  const dir = path.join(home, CLAUDE_HOME_DIR, LEGACY_PRODUCT_SLUG)
  const stat = await fs.lstat(dir).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!stat?.isDirectory()) return

  const entries = await fs.readdir(dir, { withFileTypes: true })
  const ours = ({ name }) => name === BRIDGE_CONFIG_FILE ||
    (name.startsWith(BRIDGE_TOKEN_FILE_PREFIX) && /^\d+$/.test(name.slice(BRIDGE_TOKEN_FILE_PREFIX.length)))
  if (!entries.every((entry) => entry.isFile() && ours(entry))) return

  for (const { name } of entries) {
    await fs.unlink(path.join(dir, name)).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
  }
  await fs.rmdir(dir).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
  })
}
