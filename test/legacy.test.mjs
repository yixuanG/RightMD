// Upgrading from an earlier product name (MarkItRight 0.2, EditInClaude 0.1):
// runtime folders, settings carry-over, and a bridge still running under an old name.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { migrateLegacyRuntime } from '../scripts/legacy-runtime.mjs'
import { listeners, stopLegacyBridge } from '../server/legacy-bridge.mjs'

const installer = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url))
const bridge = fileURLToPath(new URL('../server/index.mjs', import.meta.url))
const adapter = fileURLToPath(new URL('../adapters/mcp/server.mjs', import.meta.url))
const generations = [
  { dir: '.markitright', header: 'x-markitright-token' },
  { dir: path.join('.claude', 'edit-in-claude'), header: 'x-edit-in-claude-token' },
]

async function tempHome(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'legacy-home-')))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  return home
}

async function write(file, content) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

const exists = (file) => fs.access(file).then(() => true, () => false)
const running = (child) => child.exitCode === null && child.signalCode === null

// A stand-in for a bridge of an earlier name: it answers /api/health with its pid
// only to its own token header, as both earlier generations did, and holds a port
// picked by the system. With `home`, it writes its token file as they did.
async function fakeBridge(t, { header, token = 'old-token', home, dir }) {
  const source = `
    const http = require('node:http')
    const [header, token] = process.argv.slice(1)
    const server = http.createServer((req, res) => {
      const ok = req.headers[header] === token
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
      res.end(JSON.stringify(ok ? { ok: true, root: '/', pid: process.pid, quotes: 0 } : { error: 'session token required' }))
    })
    server.listen(0, '127.0.0.1', () => console.log(server.address().port))`
  // run as server/index.mjs, the script every earlier bridge was started from
  const script = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'old-bridge-')), 'server', 'index.mjs')
  t.after(() => fs.rm(path.dirname(path.dirname(script)), { recursive: true, force: true }))
  await write(script, source.replace("const http = require('node:http')", "import http from 'node:http'").replace('process.argv.slice(1)', 'process.argv.slice(2)'))
  const child = spawn(process.execPath, [script, header, token], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => {
    if (running(child)) child.kill('SIGKILL')
  })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  const port = Number(line)
  if (home) await write(path.join(home, dir, `token-${port}`), `${token}\n`)
  return { child, port }
}

// Stops every process of ours listening on the port and waits until they are gone.
async function stopListeners(port) {
  for (const pid of await listeners(port)) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
    for (let i = 0; i < 60; i++) {
      try {
        process.kill(pid, 0)
      } catch {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function exited(child, ms = 3000) {
  if (!running(child)) return true
  return Promise.race([once(child, 'exit').then(() => true), new Promise((resolve) => setTimeout(resolve, ms, false))])
}

test('the installer stops bridges still running under both earlier names and removes their runtime folders', async (t) => {
  const home = await tempHome(t)
  const bridges = []
  for (const generation of generations) {
    await write(path.join(home, generation.dir, 'config.json'), JSON.stringify({ from: generation.dir }))
    bridges.push(await fakeBridge(t, { ...generation, home }))
  }
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'codex'], { encoding: 'utf8' })
  for (const { child } of bridges) assert.ok(await exited(child), 'old bridge stopped')
  for (const { dir } of generations) assert.equal(await exists(path.join(home, dir)), false, dir)
  // the newest earlier generation's settings win
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(home, '.rightmd', 'config.json'), 'utf8')), { from: '.markitright' })
})

test('a holder that does not take the old token is left running; the old token stays while the port is held', async (t) => {
  const home = await tempHome(t)
  const [generation] = generations
  const other = await fakeBridge(t, { header: generation.header, token: 'someone-else' })
  const kept = path.join(home, generation.dir, `token-${other.port}`)
  await write(kept, 'old-token\n')
  // the current name's header is not proof either
  const current = await fakeBridge(t, { header: 'x-rightmd-token', home, dir: generation.dir })
  const out = execFileSync(process.execPath, [installer, '--home', home, '--harness', 'codex', '--uninstall'], { encoding: 'utf8' })
  assert.equal(await exited(other.child, 300), false)
  assert.equal(await exited(current.child, 300), false)
  // the port is still held: the old token is the only key to a later takeover
  assert.equal(await fs.readFile(kept, 'utf8'), 'old-token\n')
  assert.ok(await exists(path.join(home, generation.dir, `token-${current.port}`)))
  for (const port of [other.port, current.port]) assert.match(out, new RegExp(`earlier bridge on port ${port} could not be stopped`))
  // once nothing listens there, the next run takes the token and the folder
  for (const { child } of [other, current]) {
    child.kill('SIGKILL')
    await exited(child)
  }
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'codex', '--uninstall'], { encoding: 'utf8' })
  assert.equal(await exists(path.join(home, generation.dir)), false)
})

test('an old token goes when the current bridge is the one holding its port', async (t) => {
  const home = await tempHome(t)
  const current = await fakeBridge(t, { header: 'x-rightmd-token', token: 'new-token', home, dir: '.rightmd' })
  await write(path.join(home, '.markitright', `token-${current.port}`), 'old-token\n')
  const lines = []
  await migrateLegacyRuntime(home, { log: (line) => lines.push(line) })
  assert.equal(await exists(path.join(home, '.markitright')), false)
  assert.deepEqual(lines, [])
  assert.ok(running(current.child))
})

test('a new bridge takes the port from a bridge running under an earlier name', { timeout: 10_000 }, async (t) => {
  const home = await tempHome(t)
  for (const generation of generations) {
    const old = await fakeBridge(t, { ...generation, home })
    const child = spawn(process.execPath, [bridge], {
      env: { ...process.env, HOME: home, RIGHTMD_PORT: String(old.port), RIGHTMD_ROOT: home, RIGHTMD_TOKEN: '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    t.after(() => {
      if (running(child)) child.kill()
    })
    const [line] = await once(createInterface({ input: child.stdout }), 'line')
    assert.match(line, /^RIGHTMD_READY /, generation.dir)
    assert.ok(await exited(old.child))
    const token = (await fs.readFile(path.join(home, '.rightmd', `token-${old.port}`), 'utf8')).trim()
    const health = await (await fetch(`http://127.0.0.1:${old.port}/api/health`, { headers: { 'x-rightmd-token': token } })).json()
    assert.equal(health.pid, child.pid)
    child.kill()
    await once(child, 'exit')
  }
})

test('a bridge holding the port under the current name is joined, not stopped', { timeout: 10_000 }, async (t) => {
  const home = await tempHome(t)
  const current = await fakeBridge(t, { header: 'x-rightmd-token' })
  // an old token file for the same port that the holder does not take
  await write(path.join(home, '.markitright', `token-${current.port}`), 'old-token\n')
  const child = spawn(process.execPath, [bridge], {
    env: { ...process.env, HOME: home, RIGHTMD_PORT: String(current.port), RIGHTMD_ROOT: home },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => {
    if (running(child)) child.kill('SIGKILL')
  })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  assert.match(line, /^RIGHTMD_ALREADY_RUNNING /)
  assert.equal(await exited(current.child, 300), false)
})

test('the MCP adapter replaces a bridge running under an earlier name', { timeout: 15_000 }, async (t) => {
  const home = await tempHome(t)
  const old = await fakeBridge(t, { ...generations[0], home })
  const env = { ...process.env, HOME: home, RIGHTMD_PORT: String(old.port), RIGHTMD_ROOT: home, RIGHTMD_TOKEN: '' }
  const mcp = spawn(process.execPath, [adapter], { cwd: home, env, stdio: ['pipe', 'pipe', 'inherit'] })
  const replies = createInterface({ input: mcp.stdout })
  // The adapter starts the new bridge detached, under the temporary home that an
  // earlier cleanup removes: stop whatever the system says listens on the port.
  t.after(async () => {
    if (running(mcp)) mcp.kill()
    await stopListeners(old.port)
  })
  const send = (message) => mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/call', params: { name: 'md_status', arguments: {} } })
  for await (const line of replies) {
    const reply = JSON.parse(line)
    if (reply.id !== 2) continue
    assert.equal(reply.result.isError, undefined, line)
    assert.equal(JSON.parse(reply.result.content[0].text).up, true)
    break
  }
  assert.ok(await exited(old.child))
  mcp.stdin.end()
})

test('settings carry over from the newest earlier runtime folder, never over current settings', async (t) => {
  const home = await tempHome(t)
  const target = path.join(home, '.rightmd', 'config.json')
  const [markitright, editInClaude] = generations.map(({ dir }) => path.join(home, dir))

  await write(path.join(editInClaude, 'config.json'), '{"from":"edit-in-claude"}')
  await migrateLegacyRuntime(home)
  assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf8')), { from: 'edit-in-claude' })
  assert.equal(await exists(editInClaude), false)

  await write(path.join(markitright, 'config.json'), '{"from":"markitright"}')
  await migrateLegacyRuntime(home)
  assert.deepEqual(JSON.parse(await fs.readFile(target, 'utf8')), { from: 'edit-in-claude' })
  assert.equal(await exists(markitright), false)

  // uninstall carries nothing over; a folder with something unrelated in it stays,
  // keeping its config, but loses its token files
  await fs.rm(path.join(home, '.rightmd'), { recursive: true })
  await write(path.join(markitright, 'config.json'), '{"from":"markitright"}')
  await write(path.join(markitright, 'notes.md'), 'keep')
  await write(path.join(markitright, 'token-9'), 'stale')
  await migrateLegacyRuntime(home, { uninstall: true })
  assert.equal(await exists(target), false)
  assert.deepEqual((await fs.readdir(markitright)).sort(), ['config.json', 'notes.md'])

  // a config that is not a JSON object is not carried over
  await fs.rm(markitright, { recursive: true })
  await write(path.join(markitright, 'config.json'), '[1]')
  await migrateLegacyRuntime(home)
  assert.equal(await exists(target), false)
})

// A server on the port that is not an earlier bridge, with a token file left behind.
async function rogue(t, home, dir, body) {
  const source = `
    const http = require('node:http')
    const reply = process.argv[1]
    const server = http.createServer((req, res) => {
      res.writeHead(reply === 'strict' && !req.headers['x-markitright-token'] ? 401 : 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, pid: Number(process.argv[2]) || process.pid }))
    })
    server.listen(0, '127.0.0.1', () => console.log(server.address().port))`
  const child = spawn(process.execPath, ['-e', source, ...body], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => {
    if (running(child)) child.kill('SIGKILL')
  })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  const port = Number(line)
  await write(path.join(home, dir, `token-${port}`), 'old-token\n')
  return { child, port }
}

test('a server that answers any request is not taken for an earlier bridge', async (t) => {
  const home = await tempHome(t)
  const open = await rogue(t, home, '.markitright', ['open'])
  assert.equal(await stopLegacyBridge(open.port, home), false)
  assert.ok(running(open.child))
})

test('a pid the listener does not own is never signaled', async (t) => {
  const home = await tempHome(t)
  const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => {
    if (running(victim)) victim.kill('SIGKILL')
  })
  for (const pid of [victim.pid, 1]) {
    const liar = await rogue(t, home, '.markitright', ['strict', String(pid)])
    assert.equal(await stopLegacyBridge(liar.port, home), false)
    assert.ok(running(liar.child))
  }
  assert.ok(running(victim))
})

test('a token file that is a link is not read', async (t) => {
  const home = await tempHome(t)
  const old = await fakeBridge(t, { header: 'x-markitright-token', token: 'old-token' })
  const secret = path.join(home, 'secret')
  await write(secret, 'old-token\n')
  await fs.mkdir(path.join(home, '.markitright'), { recursive: true })
  await fs.symlink(secret, path.join(home, '.markitright', `token-${old.port}`))
  assert.equal(await stopLegacyBridge(old.port, home), false)
  assert.ok(running(old.child))
})

test('an old config that cannot be read stays where it is', async (t) => {
  const home = await tempHome(t)
  await write(path.join(home, '.markitright', 'config.json'), '{broken')
  const { migrateLegacyRuntime } = await import('../scripts/legacy-runtime.mjs')
  await migrateLegacyRuntime(home)
  assert.equal(await fs.readFile(path.join(home, '.markitright', 'config.json'), 'utf8'), '{broken')
})

// What the system reports, as the tests tell it.
const reports = (pid) => async () => [pid]

test('a listener on the wildcard address or of another user is not the one the probe talked to', async (t) => {
  const home = await tempHome(t)
  const source = `
    const http = require('node:http')
    const server = http.createServer((req, res) => {
      const ok = req.headers['x-markitright-token'] === 'old-token'
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
      res.end(JSON.stringify(ok ? { ok: true, pid: process.pid } : {}))
    })
    server.listen(0, () => console.log(server.address().port))`
  const wild = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => {
    if (running(wild)) wild.kill('SIGKILL')
  })
  const port = Number((await once(createInterface({ input: wild.stdout }), 'line'))[0])
  await write(path.join(home, '.markitright', `token-${port}`), 'old-token\n')
  assert.deepEqual(await listeners(port), [])
  assert.equal(await stopLegacyBridge(port, home), false)
  assert.ok(running(wild))

  // the same check on a loopback listener: found for this user, not for another
  const old = await fakeBridge(t, { ...generations[0] })
  assert.deepEqual(await listeners(old.port), [old.child.pid])
  assert.deepEqual(await listeners(old.port, process.getuid() + 1), [])
})

test('a pid whose start time changed before the signal is not signaled', async (t) => {
  const home = await tempHome(t)
  const old = await fakeBridge(t, { ...generations[0], home })
  let reads = 0
  const started = async () => `Sun Nov 29 10:15:0${++reads} 2026`
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { find: reports(old.child.pid), started }), false)
  assert.equal(reads, 2)
  assert.ok(running(old.child))
  // ps that cannot say is a refusal too
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { find: reports(old.child.pid), started: async () => '' }), false)
  assert.ok(running(old.child))
  // gone from the listeners just before the signal
  let finds = 0
  const fading = async () => (++finds === 1 ? [old.child.pid] : [])
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { find: fading }), false)
  assert.ok(running(old.child))
})

test('when no tool can say who listens, nothing is signaled and the old token stays', async (t) => {
  const home = await tempHome(t)
  const old = await fakeBridge(t, { ...generations[0], home })
  const lines = []
  await migrateLegacyRuntime(home, { log: (line) => lines.push(line), find: async () => [] })
  assert.ok(running(old.child))
  assert.equal(await fs.readFile(path.join(home, '.markitright', `token-${old.port}`), 'utf8'), 'old-token\n')
  assert.equal(lines.length, 1)
  assert.match(lines[0], new RegExp(`port ${old.port} could not be stopped`))
})

test('a runtime folder that is the current one under another name keeps its config', async (t) => {
  for (const linkCurrent of [true, false]) {
    const home = await tempHome(t)
    const real = path.join(home, linkCurrent ? '.markitright' : '.rightmd')
    await write(path.join(real, 'config.json'), '{"server":"/kept"}')
    // a token of a port nothing listens on goes; the folder and config stay
    await write(path.join(real, 'token-9'), 'stale\n')
    await fs.symlink(real, path.join(home, linkCurrent ? '.rightmd' : '.markitright'))
    await migrateLegacyRuntime(home)
    assert.equal(await fs.readFile(path.join(home, '.rightmd', 'config.json'), 'utf8'), '{"server":"/kept"}', `link current: ${linkCurrent}`)
    assert.ok(await exists(path.join(home, '.markitright')))
    assert.equal(await exists(path.join(real, 'token-9')), linkCurrent ? false : true)
    await migrateLegacyRuntime(home, { uninstall: true })
    assert.equal(await fs.readFile(path.join(home, '.rightmd', 'config.json'), 'utf8'), '{"server":"/kept"}')
  }
})

test('a token file is read through one handle that refuses links and other owners’ files', async (t) => {
  const { readToken } = await import('../server/legacy-bridge.mjs')
  const home = await tempHome(t)
  const file = path.join(home, 'token')
  await write(file, 'abc\n')
  assert.equal(await readToken(file), 'abc')
  await fs.symlink(file, path.join(home, 'link'))
  assert.equal(await readToken(path.join(home, 'link')), '')
  await write(path.join(home, 'big'), 'x'.repeat(600))
  assert.equal(await readToken(path.join(home, 'big')), '')
  await fs.mkdir(path.join(home, 'dir'))
  assert.equal(await readToken(path.join(home, 'dir')), '')
  execFileSync('mkfifo', [path.join(home, 'fifo')])
  assert.equal(await readToken(path.join(home, 'fifo')), '')
})

test('only one listener running the bridge script, with a start time ps can print, is stopped', async (t) => {
  const home = await tempHome(t)
  const old = await fakeBridge(t, { ...generations[0], home })
  const pid = old.child.pid
  // two processes share the socket
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { find: async () => [pid, process.pid] }), false)
  // a server of the same user that is not the bridge script
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { command: async () => 'node -e whatever' }), false)
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { command: async () => '' }), false)
  // ps answering with something that is not a start time, even the same thing twice
  assert.equal(await stopLegacyBridge(old.port, home, undefined, { started: async () => 'garbage' }), false)
  assert.ok(running(old.child))
  assert.equal(await stopLegacyBridge(old.port, home), true)
  assert.ok(await exited(old.child))
})

test('a server open to anyone is not taken for the current bridge, and the old token stays', async (t) => {
  const home = await tempHome(t)
  const open = await rogue(t, home, '.markitright', ['open'])
  await write(path.join(home, '.rightmd', `token-${open.port}`), 'current-token\n')
  await migrateLegacyRuntime(home, { log: () => {} })
  assert.equal(await fs.readFile(path.join(home, '.markitright', `token-${open.port}`), 'utf8'), 'old-token\n')
})

test('a token file named for a number that is not a port is left alone', async (t) => {
  const home = await tempHome(t)
  await write(path.join(home, '.markitright', 'token-65536'), 'x\n')
  await migrateLegacyRuntime(home, { log: () => {} })
  assert.ok(await exists(path.join(home, '.markitright', 'token-65536')))
})
