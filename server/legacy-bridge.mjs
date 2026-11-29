// A bridge started under an earlier product name (see LEGACY_PRODUCTS) can still
// hold the port after an upgrade. It answers only its own token header, so this
// bridge, the MCP adapter and the installers cannot use it. One that proves it is
// ours, by accepting the token from its own runtime folder, is stopped so the
// current bridge can take the port.
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { BRIDGE_TOKEN_FILE_PREFIX, LEGACY_PRODUCTS } from './product.mjs'

const HOST = '127.0.0.1'

const health = (port, headers = {}, ms = 800) =>
  fetch(`http://${HOST}:${port}/api/health`, { headers, redirect: 'error', signal: AbortSignal.timeout(ms) }).catch(() => null)

const answers = (port) =>
  health(port, {}, 500).then(async (res) => {
    await res?.body?.cancel()
    return !!res
  })

const run = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (error, stdout) => resolve(error ? '' : String(stdout)))
  })

// The processes the system says listen on the port. What a server says about
// itself is not trusted: only one of these can be signaled.
export async function listeners(port) {
  // lsof lives in /usr/sbin on macOS, which a trimmed PATH leaves out
  for (const lsof of ['lsof', '/usr/sbin/lsof', '/usr/bin/lsof']) {
    const out = await run(lsof, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'])
    const found = [...out.matchAll(/^p(\d+)$/gm)].map((m) => Number(m[1]))
    if (found.length) return found
  }
  const ss = await run('ss', ['-H', '-ltnp', `sport = :${port}`])
  return [...ss.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]))
}

async function readToken(file) {
  // A plain file of our own: a link could point the header at someone else's secret.
  const stat = await fs.lstat(file).catch(() => null)
  if (!stat?.isFile() || stat.size > 512) return ''
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) return ''
  return (await fs.readFile(file, 'utf8').catch(() => '')).trim()
}

// The pid of an earlier bridge on the port, or 0. It has to turn a request without
// its token away, accept the token from its own runtime folder, and name a pid
// that the system also reports as the listener on that port.
async function legacyPid(port, product, home, find) {
  const token = await readToken(path.join(home, product.runtimeDir, `${BRIDGE_TOKEN_FILE_PREFIX}${port}`))
  if (!token) return 0
  const bare = await health(port)
  await bare?.body?.cancel()
  if (bare?.status !== 401) return 0
  const res = await health(port, { [product.tokenHeader]: token })
  const said = res?.ok ? await res.json().catch(() => null) : await res?.body?.cancel()
  const pid = said?.ok === true ? said.pid : 0
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) return 0
  return (await find(port)).includes(pid) ? pid : 0
}

// Stops a bridge of one earlier product on that port; true once the port is free.
export async function stopLegacyBridge(port, home, products = LEGACY_PRODUCTS, find = listeners) {
  for (const product of products) {
    const pid = await legacyPid(port, product, home, find)
    if (!pid) continue
    try {
      process.kill(pid, 'SIGTERM')
    } catch (error) {
      // already gone is as good as stopped; anything else is not ours to stop
      if (error.code !== 'ESRCH') continue
    }
    const until = Date.now() + 4000
    while (Date.now() < until && (await answers(port))) await delay(50)
    return !(await answers(port))
  }
  return false
}
