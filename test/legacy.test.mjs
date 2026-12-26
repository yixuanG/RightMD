// Upgrading from an earlier product name: which process may be stopped, and what
// carries over. Everything runs in process; no real process is ever signaled.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { migrateLegacyRuntime } from '../scripts/legacy-runtime.mjs'
import { readToken, stopLegacyBridge } from '../server/legacy-bridge.mjs'

async function setup(t) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-legacy-')))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true })
    await fs.writeFile(path.join(home, file), text)
  }
  const read = (file) => fs.readFile(path.join(home, file), 'utf8').catch(() => null)
  return { home, write, read }
}

test('an earlier bridge is stopped only when the system vouches for its process', async (t) => {
  const { home, write, read } = await setup(t)
  const PID = 999_999 // as the bridge reports it; process.kill is replaced below
  let open = false
  const server = http.createServer((req, res) => {
    const ok = open || req.headers['x-markitright-token'] === 'old-token'
    res.writeHead(ok ? 200 : 401).end(JSON.stringify(ok ? { ok: true, pid: PID } : {}))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()
  const token = `.markitright/token-${port}`
  await write(token, 'old-token\n')
  const signals = []
  t.mock.method(process, 'kill', (...args) => {
    signals.push(args)
    server.close()
    server.closeAllConnections()
  })
  const vouched = { find: async () => [PID], started: async () => 'Sun Nov 29 10:15:59 2026', command: async () => 'node /x/server/index.mjs' }
  const stop = (probes) => stopLegacyBridge(port, home, undefined, { ...vouched, ...probes })
  let reads = 0
  for (const [why, probes] of Object.entries({
    'nobody can say who listens': { find: async () => [] },
    'another process listens': { find: async () => [PID + 1] },
    'the socket is shared': { find: async () => [PID, PID + 1] },
    'it is not the bridge script': { command: async () => 'node -e whatever' },
    'no start time': { started: async () => 'garbage' },
    'the pid was reused meanwhile': { started: async () => `Sun Nov 29 10:15:0${++reads} 2026` },
  })) assert.equal(await stop(probes), false, why)
  open = true
  assert.equal(await stop(), false, 'a server that lets anyone in proves nothing')
  open = false
  assert.deepEqual(signals, [])

  // Left running, its token stays: the only key to a later takeover.
  const lines = []
  await migrateLegacyRuntime(home, { log: (line) => lines.push(line), ...vouched, find: async () => [] })
  assert.equal(await read(token), 'old-token\n')
  assert.match(lines.join(), new RegExp(`port ${port} could not be stopped`))

  await migrateLegacyRuntime(home, vouched)
  assert.deepEqual(signals, [[PID, 'SIGTERM']])
  await assert.rejects(fs.access(path.join(home, '.markitright')), { code: 'ENOENT' })
})

test('a token is read only from a plain file', async (t) => {
  const { home, write } = await setup(t)
  await write('token', 'abc\n')
  await write('big', 'x'.repeat(600))
  await fs.symlink(path.join(home, 'token'), path.join(home, 'link'))
  assert.deepEqual(await Promise.all(['token', 'link', 'big', '.'].map((f) => readToken(path.join(home, f)))), ['abc', '', '', ''])
})

test('settings carry over once, and folders with anything of the person’s stay', async (t) => {
  const { home, write, read } = await setup(t)
  await write('.markitright/config.json', '{"from":"0.2"}')
  await write('.claude/edit-in-claude/config.json', '{"from":"0.1"}')
  await migrateLegacyRuntime(home)
  assert.deepEqual(JSON.parse(await read('.rightmd/config.json')), { from: '0.2' })
  assert.deepEqual([await read('.markitright/config.json'), await read('.claude/edit-in-claude/config.json')], [null, null])

  await write('.markitright/config.json', '{broken')
  await write('.claude/edit-in-claude/config.json', '{"from":"0.1"}')
  await write('.claude/edit-in-claude/notes.md', 'keep')
  await migrateLegacyRuntime(home)
  assert.deepEqual(JSON.parse(await read('.rightmd/config.json')), { from: '0.2' }, 'current settings win')
  assert.equal(await read('.markitright/config.json'), '{broken')
  assert.equal(await read('.claude/edit-in-claude/notes.md'), 'keep')
})
