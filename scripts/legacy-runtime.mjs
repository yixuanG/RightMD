// Runtime folders of the earlier product names (see LEGACY_PRODUCTS):
//   - their config.json carries over to ~/.rightmd when that has none yet
//   - a bridge still running under an old name is stopped, and its token file goes
//   - the folder itself goes only when nothing else is left in it
import fs from 'node:fs/promises'
import path from 'node:path'

import { stopLegacyBridge } from '../server/legacy-bridge.mjs'
import { BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE, BRIDGE_TOKEN_FILE_PREFIX, LEGACY_PRODUCTS } from '../server/product.mjs'

const ignoreMissing = (error) => {
  if (error.code !== 'ENOENT') throw error
}
const tokenPort = (name) => {
  const port = name.slice(BRIDGE_TOKEN_FILE_PREFIX.length)
  return name.startsWith(BRIDGE_TOKEN_FILE_PREFIX) && /^\d+$/.test(port) ? Number(port) : 0
}

async function readObject(file) {
  const stat = await fs.lstat(file).catch(ignoreMissing)
  if (!stat?.isFile()) return null
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

async function carryConfig(home) {
  const target = path.join(home, BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE)
  if (await fs.lstat(target).then(() => true, () => false)) return
  for (const product of LEGACY_PRODUCTS) {
    const config = await readObject(path.join(home, product.runtimeDir, BRIDGE_CONFIG_FILE))
    if (!config) continue
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await fs.writeFile(target, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    return
  }
}

async function removeRuntime(home, product) {
  const dir = path.join(home, product.runtimeDir)
  const stat = await fs.lstat(dir).catch(ignoreMissing)
  if (!stat?.isDirectory()) return

  let entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const port = entry.isFile() ? tokenPort(entry.name) : 0
    if (!port) continue
    await stopLegacyBridge(port, home, [product])
    await fs.unlink(path.join(dir, entry.name)).catch(ignoreMissing)
  }

  entries = await fs.readdir(dir, { withFileTypes: true })
  if (!entries.every((entry) => entry.isFile() && entry.name === BRIDGE_CONFIG_FILE)) return
  // A config that cannot be read was not carried over: leave it for its owner.
  if (entries.length && !(await readObject(path.join(dir, BRIDGE_CONFIG_FILE)))) return
  for (const { name } of entries) await fs.unlink(path.join(dir, name)).catch(ignoreMissing)
  await fs.rmdir(dir).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
  })
}

export async function migrateLegacyRuntime(home, { uninstall = false } = {}) {
  if (!uninstall) await carryConfig(home)
  for (const product of LEGACY_PRODUCTS) await removeRuntime(home, product)
}
