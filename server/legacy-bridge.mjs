// A bridge started under an earlier product name (see LEGACY_PRODUCTS) can still
// hold the port after an upgrade. It answers only its own token header, so this
// bridge, the MCP adapter and the installers cannot use it. One that proves it is
// ours, by accepting the token from its own runtime folder, is stopped so the
// current bridge can take the port.
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { BRIDGE_TOKEN_FILE_PREFIX, LEGACY_PRODUCTS } from './product.mjs'

const HOST = '127.0.0.1'

const answers = (port) =>
  fetch(`http://${HOST}:${port}/api/health`, { signal: AbortSignal.timeout(500) }).then(
    async (res) => {
      await res.body?.cancel()
      return true
    },
    () => false,
  )

async function legacyPid(port, product, home) {
  const file = path.join(home, product.runtimeDir, `${BRIDGE_TOKEN_FILE_PREFIX}${port}`)
  const token = (await fs.readFile(file, 'utf8').catch(() => '')).trim()
  if (!token) return 0
  const res = await fetch(`http://${HOST}:${port}/api/health`, {
    headers: { [product.tokenHeader]: token },
    redirect: 'error',
    signal: AbortSignal.timeout(800),
  }).catch(() => null)
  const health = res?.ok ? await res.json().catch(() => null) : await res?.body?.cancel()
  return health?.ok === true && Number.isInteger(health.pid) && health.pid > 0 && health.pid !== process.pid ? health.pid : 0
}

// Stops a bridge of one earlier product on that port; true once the port is free.
export async function stopLegacyBridge(port, home, products = LEGACY_PRODUCTS) {
  for (const product of products) {
    const pid = await legacyPid(port, product, home)
    if (!pid) continue
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      continue
    }
    for (let i = 0; i < 60 && (await answers(port)); i++) await delay(50)
    return !(await answers(port))
  }
  return false
}
