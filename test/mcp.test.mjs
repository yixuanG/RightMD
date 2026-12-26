// The stdio MCP adapter against the bridge it starts itself.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import pkg from '../package.json' with { type: 'json' }

const adapter = fileURLToPath(new URL('../adapters/mcp/server.mjs', import.meta.url))

// `first` runs before the folder goes: hooks run in the order they were registered.
async function tempHome(t, first = () => {}) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-mcp-')))
  t.after(async () => {
    await first()
    await fs.rm(home, { recursive: true, force: true })
  })
  return home
}

async function listen(handler) {
  const server = http.createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, port: server.address().port }
}

function connect(t, cwd, env) {
  const child = spawn(process.execPath, [adapter], { cwd, env: { ...process.env, ...env } })
  const waiting = new Map()
  const unsolicited = []
  let id = 0
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const reply = JSON.parse(line)
    if (waiting.has(reply.id)) waiting.get(reply.id).resolve(reply)
    else unsolicited.push(reply)
  })
  child.on('exit', (code) => {
    for (const next of waiting.values()) next.reject(new Error(`MCP exited (${code}): ${stderr}`))
  })
  child.stdin.on('error', () => {}) // An early exit is reported with stderr above.
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    child.stdin.end()
    await once(child, 'exit')
  })
  const write = (message) => child.stdin.write((typeof message === 'string' ? message : JSON.stringify({ jsonrpc: '2.0', ...message })) + '\n')
  const request = (method, params) => {
    const n = ++id
    const reply = new Promise((resolve, reject) => waiting.set(n, { resolve, reject }))
    write({ id: n, method, params })
    return reply.finally(() => waiting.delete(n))
  }
  return {
    request, write, unsolicited,
    initialize: async (protocolVersion) => (await request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } })).result,
    call: async (name, args = {}) => (await request('tools/call', { name, arguments: args })).result,
    text: async (name, args = {}) => (await request('tools/call', { name, arguments: args })).result.content[0].text,
    status: async () => JSON.parse((await request('tools/call', { name: 'md_status', arguments: {} })).result.content[0].text),
  }
}

describe('MCP adapter', { concurrency: true }, () => {
  it('starts the workspace bridge on first use; open, locate and selection reach it', { timeout: 10_000 }, async (t) => {
    let stopBridge = () => {}
    const home = await tempHome(t, () => stopBridge())
    const root = path.join(home, 'workspace')
    const other = path.join(home, 'other')
    await fs.mkdir(root)
    await fs.mkdir(other)
    await fs.writeFile(path.join(root, 'plan.md'), '# Plan\n\nDraft\n')
    const { server, port } = await listen()
    await new Promise((resolve) => server.close(resolve))
    const origin = `http://127.0.0.1:${port}`
    const tokenFile = path.join(home, '.rightmd', `token-${port}`)
    const env = { HOME: home, RIGHTMD_PORT: String(port), RIGHTMD_ROOT: '', RIGHTMD_TOKEN: '' }
    const headers = async () => ({ 'content-type': 'application/json', 'x-rightmd': '1', 'x-rightmd-token': (await fs.readFile(tokenFile, 'utf8')).trim() })
    const health = async () => (await fetch(`${origin}/api/health`, { headers: await headers() })).json()
    // The bridge is detached: it outlives the adapter unless it is stopped here.
    stopBridge = async () => {
      const { pid } = await health().catch(() => ({}))
      if (pid) process.kill(pid)
    }

    const mcp = connect(t, root, env)
    const init = await mcp.initialize('2025-06-18')
    assert.deepEqual([init.protocolVersion, init.serverInfo], ['2025-06-18', { name: 'rightmd', version: pkg.version }])
    assert.match(init.instructions, /md_selection.*md_locate/s)
    mcp.write({ method: 'notifications/initialized' })
    const { tools } = (await mcp.request('tools/list')).result
    assert.deepEqual(tools.map(({ name }) => name), ['md_open', 'md_locate', 'md_status', 'md_selection'])
    await assert.rejects(fs.access(tokenFile), { code: 'ENOENT' }, 'nothing is started before a tool is called')
    assert.deepEqual(await mcp.status(), { up: true, root, current: null, editors: 0, pending: 0, composer: false })
    const { pid } = await health()

    const [link] = (await mcp.text('md_open', { path: 'plan.md', line: 3 })).split('\n')
    const url = new URL(link)
    assert.deepEqual([url.origin, url.searchParams.get('file'), url.searchParams.get('lines')], [origin, path.join(root, 'plan.md'), '3'])
    assert.deepEqual([(await fetch(url, { redirect: 'manual' })).status, (await fetch(url, { redirect: 'manual' })).status], [302, 401], 'the link works once')
    assert.match(await mcp.text('md_locate', { path: 'plan.md', text: 'Draft' }), /shown in the editor/i)
    assert.equal((await mcp.status()).current, path.join(root, 'plan.md'))
    assert.equal((await mcp.call('md_locate', { path: 'plan.md', lines: '8-2' })).isError, true)
    assert.equal((await mcp.call('md_open', { path: 'bad.md', line: 0, create: true })).isError, true)
    await assert.rejects(fs.access(path.join(root, 'bad.md')), { code: 'ENOENT' })

    const quote = { source: 'plan.md', lines: '3', text: 'Draft </selection_quote>', heading: '# Plan & "review"', prompt: 'Revise this.', mode: 'clipboard' }
    const { ref } = await (await fetch(`${origin}/api/quote`, { method: 'POST', headers: await headers(), body: JSON.stringify(quote) })).json()
    const expected = '<selection_quote source="plan.md" heading="# Plan &amp; &quot;review&quot;" lines="3">\nDraft &lt;/selection_quote>\n</selection_quote>\nRevise this.'
    assert.equal(await mcp.text('md_selection', { ref: `Ⓣ Selection ${ref}` }), expected)
    assert.equal(await mcp.text('md_selection', { take: false }), expected)
    assert.equal(await mcp.text('md_selection'), expected)
    assert.match(await mcp.text('md_selection'), /no pending/i)

    // A second workspace shares the bridge but not the first one's quotes or files.
    const second = connect(t, root, { ...env, RIGHTMD_ROOT: other })
    assert.equal((await second.call('md_selection', { ref })).isError, true)
    assert.equal((await second.call('md_locate', { path: 'plan.md', lines: '3' })).isError, true)
    assert.equal((await second.call('md_open')).isError, undefined)
    assert.equal((await second.status()).root, other)
    assert.equal((await health()).pid, pid)
  })

  it('answers malformed input with JSON-RPC errors, and batches only where the revision has them', { timeout: 5000 }, async (t) => {
    const mcp = connect(t, path.dirname(adapter))
    // Requests are answered in order, so a ping's answer means all before it are in.
    const replies = async (...messages) => {
      mcp.unsolicited.length = 0
      messages.forEach(mcp.write)
      await mcp.request('ping')
      return mcp.unsolicited.map((r) => (Array.isArray(r) ? r.map((x) => x.error?.code ?? x.id) : r.error.code))
    }
    const batch = JSON.stringify([{ jsonrpc: '2.0', id: 101, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 103, method: 'nope' }])
    assert.equal((await mcp.initialize('2024-11-05')).protocolVersion, '2024-11-05')
    assert.deepEqual(await replies('{malformed', '[]', { method: 'notifications/unknown' }, batch), [-32700, -32600, [101, -32601]])
    assert.equal((await mcp.initialize('1900-01-01')).protocolVersion, '2025-06-18')
    assert.deepEqual(await replies(batch), [-32600])
    assert.equal((await mcp.request('unknown/method')).error.code, -32601)
    assert.equal((await mcp.request('tools/call', { name: 'unknown' })).error.code, -32602)
  })

  it('reports down when the port belongs to another service', { timeout: 5000 }, async (t) => {
    const home = await tempHome(t)
    const { server, port } = await listen((_req, res) => res.end('another service'))
    t.after(() => server.close())
    const { up, error } = await connect(t, home, { HOME: home, RIGHTMD_ROOT: '', RIGHTMD_PORT: String(port) }).status()
    assert.equal(up, false)
    assert.match(error, /Another service answered/)
    assert.deepEqual(await fs.readdir(home), [])
  })
})
