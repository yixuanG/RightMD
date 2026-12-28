// The bridge, over HTTP. It runs in this process, on a temporary workspace that is also
// its home; no test touches the real ~/.rightmd or the port an open editor uses.
import { test, describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-server-')))
const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-outside-')))
const at = (name) => path.join(dir, name)
const PORT = await freePort()
const B = `http://127.0.0.1:${PORT}`
const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const T = { 'x-rightmd-token': TOKEN }
const H = { 'content-type': 'application/json', 'x-rightmd': '1', ...T }

// macOS reports a link's creation late. Made first and used last, this one cannot be
// mistaken for the edit of its target in the watcher test.
await fs.writeFile(path.join(outside, 'real.md'), 'one\n')
await fs.symlink(path.join(outside, 'real.md'), at('via-link.md'))

// A stand-in for T3 Code's CLI: node under the name t3, run as `t3 thread send <id> -`,
// takes `thread` for a script in the working directory. It keeps what it is given.
await fs.mkdir(at('t3'))
await fs.symlink(process.execPath, at('t3/t3'))
await fs.writeFile(at('t3/thread'), `const [, , send, id, dash] = process.argv
  if (id === 'gone') throw new Error('thread not found')
  require('fs').writeFileSync('sent', [send, id, dash, require('fs').readFileSync(0, 'utf8')].join('\\n'))`)
process.chdir(at('t3'))
Object.assign(process.env, { HOME: dir, RIGHTMD_PORT: String(PORT), RIGHTMD_ROOT: dir, RIGHTMD_TOKEN: TOKEN, T3CODE_CLI_PATH: at('t3/t3') })
// Never the real one: it would send to the threads of whoever runs this.
assert.equal((await import('./t3.mjs')).t3Cli(), at('t3/t3'))
// The bridge keeps its watchers for life; they must not keep this process alive.
const { watch } = fsSync
fsSync.watch = (...args) => watch(...args).unref()

const store = await import('./store.mjs')
const server = (await import('./index.mjs')).start()
await until(() => fs.access(at(`.rightmd/token-${PORT}`)).then(() => true, () => false))
after(async () => {
  server.close()
  server.closeAllConnections()
  process.chdir(os.tmpdir())
  for (const d of [dir, outside]) await fs.rm(d, { recursive: true, force: true })
})

async function until(check, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await check()) return
  assert.fail(`gave up waiting: ${check}`)
}
const call = async (p, init = {}) => {
  const r = await fetch(B + p, { ...init, headers: { ...T, ...init.headers } })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const get = (name) => call(`/api/file?path=${encodeURIComponent(name)}`)
const put = (body) => call('/api/file', { method: 'PUT', headers: H, body: JSON.stringify(body) })
const post = (p, body = {}, headers = H) => call(p, { method: 'POST', headers, body: JSON.stringify(body) })
const state = async () => (await call('/api/state')).body
const read = (name) => fs.readFile(at(name), 'utf8')
const write = (name, text, options) => fs.writeFile(at(name), text, options)
// fetch() sends its own Host and Sec-Fetch headers, so these go out raw.
const raw = (url, headers = {}, method = 'GET') =>
  new Promise((resolve, reject) => {
    http.request(new URL(url, B), { headers, method }, (res) => {
      res.resume()
      resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] ?? '' })
    }).on('error', reject).end()
  })
const withCookie = async (cookie, base = B) => (await fetch(`${base}/api/state`, { headers: { cookie: cookie.split(';')[0] } })).status

describe('who gets in', () => {
  it('refuses the API without the session token, a foreign Host, a write without our header, and paths outside dist', async () => {
    for (const headers of [{}, { 'x-rightmd-token': 'nope' }, { cookie: `mir_${PORT}=nope` }]) {
      for (const p of ['/api/state', '/api/events', '/api/quotes/pending', '/api/file?path=a.md']) assert.equal((await fetch(B + p, { headers })).status, 401, p)
    }
    const { 'x-rightmd-token': _, ...noToken } = H
    assert.equal((await fetch(`${B}/api/quote`, { method: 'POST', headers: noToken, body: '{"text":"x"}' })).status, 401)
    for (const p of ['/', '/api/health']) assert.equal((await raw(p, { host: 'evil.example', ...T })).status, 403, p)
    for (const p of ['/api/quote', '/api/open-link', '/api/lang', '/api/link-resolve', '/api/reveal']) assert.equal((await post(p, {}, T)).status, 403, p)
    assert.equal((await raw('/..%2Fdist-evil/x.html')).status, 403)
    assert.equal((await raw('/api/health', T, 'HEAD')).status, 200)
  })

  it('trades a link’s token, or a ticket once, for a strict HttpOnly cookie', async () => {
    const open = (t, init = {}) => fetch(`${B}/?t=${t}&file=a.md`, { redirect: 'manual', ...init })
    const r = await open(TOKEN)
    assert.deepEqual([r.status, r.headers.get('location')], [302, '/?file=a.md'])
    const [cookie] = r.headers.getSetCookie()
    assert.match(cookie, new RegExp(`^mir_${PORT}=.*HttpOnly.*SameSite=Strict`))
    assert.equal(await withCookie(cookie), 200)

    const { ticket } = (await post('/api/open-link')).body
    assert.notEqual(ticket, TOKEN)
    assert.equal((await open(ticket, { method: 'HEAD' })).status, 401, 'a preview does not spend it')
    assert.equal((await open(ticket)).status, 302)
    const spent = await open(ticket, { headers: { 'accept-language': 'en' } })
    assert.equal(spent.status, 401)
    assert.match(await spent.text(), /^Editor link expired/)
    assert.match(await (await open(ticket, { headers: { 'accept-language': 'zh-CN' } })).text(), /^编辑器链接已失效/)
    assert.equal((await open(ticket, { headers: { cookie: cookie.split(';')[0] } })).status, 302, 'a page already in may reload')
  })

  it('an armed preview lets one same-origin page in', async () => {
    const claim = (site) => raw('/api/preview-claim', { 'sec-fetch-site': site })
    assert.equal((await claim('same-origin')).status, 401)
    await post('/api/preview-arm')
    assert.equal((await claim('cross-site')).status, 401)
    const { status, cookie } = await claim('same-origin')
    assert.deepEqual([status, await withCookie(cookie)], [204, 200])
    assert.equal((await claim('same-origin')).status, 401)
  })

  it('a preview relay on another port has its own gate and forwards to the bridge', async (t) => {
    const port = await freePort()
    const relay = (await import('./relay.mjs')).startRelay(port)
    t.after(() => (relay.close(), relay.closeAllConnections()))
    await once(relay, 'listening')
    const base = `http://127.0.0.1:${port}`
    assert.equal((await fetch(`${base}/api/state`, { headers: T })).status, 401)
    const { cookie } = await raw(`${base}/api/preview-claim`, { 'sec-fetch-site': 'same-origin' })
    assert.equal(await withCookie(cookie, base), 200)
    const body = JSON.stringify({ source: 'a.md', text: 'relayed' })
    const { id } = await (await fetch(`${base}/api/quote`, { method: 'POST', headers: { 'x-rightmd': '1', cookie: cookie.split(';')[0] }, body })).json()
    assert.ok((await call('/api/quotes')).body.quotes.some((q) => q.id === id))
    await post('/api/quotes/ack', { ids: [id] })
  })
})

describe('files', () => {
  it('saves over what was read, and answers a stale, second or late save with a conflict', async () => {
    await write('a.md', 'start\n', { mode: 0o600 })
    const { body: f } = await get('a.md')
    assert.deepEqual([f.content, /^[0-9a-f]{16}$/.test(f.hash)], ['start\n', true])
    const first = await put({ path: 'a.md', content: 'window A\n', baseHash: f.hash })
    assert.equal(first.status, 200)
    assert.equal((await fs.stat(at('a.md'))).mode & 0o777, 0o600, 'permissions are kept')
    const second = await put({ path: 'a.md', content: 'window B\n', baseHash: f.hash })
    assert.deepEqual([second.status, second.body.diskContent, await read('a.md')], [409, 'window A\n', 'window A\n'])
    await write('a.md', 'external\n')
    const stale = await put({ path: 'a.md', content: 'mine\n', baseHash: first.body.hash })
    assert.deepEqual([stale.status, stale.body.diskContent], [409, 'external\n'])
    assert.equal((await put({ path: 'a.md', content: 'mine\n', baseHash: first.body.hash, force: true })).status, 200)
    assert.equal(await read('a.md'), 'mine\n')

    await fs.mkdir(at('gone'))
    await write('gone/a.md', 'here\n')
    const { body: g } = await get('gone/a.md')
    await fs.rm(at('gone'), { recursive: true })
    const missing = await put({ path: 'gone/a.md', content: 'x', baseHash: g.hash })
    assert.deepEqual([missing.status, missing.body.missing], [409, true])
    await assert.rejects(fs.stat(at('gone')))
  })

  it('concurrent saves are serialized: one wins, no temporary files stay', async () => {
    await write('c.md', 'start\n')
    const { body: f } = await get('c.md')
    const rs = await Promise.all([1, 2, 3, 4].map((n) => put({ path: 'c.md', content: `writer ${n}\n`, baseHash: f.hash })))
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409, 409])
    assert.equal((await get('c.md')).body.hash, rs.find((r) => r.status === 200).body.hash)
    assert.deepEqual((await fs.readdir(dir)).filter((n) => n.includes('.rightmd-')), [])
  })

  it('serves only Markdown and text, whatever a link is called', async () => {
    await write('secret.txt', 'plain\n')
    await write('target.markdown', 'old\n')
    await fs.symlink('secret.txt', at('link.md'))
    await fs.symlink('absent.txt', at('dangling.md'))
    await fs.symlink('target.markdown', at('good.md'))
    assert.equal((await get('/etc/passwd')).status, 400)
    assert.equal((await get('secret.txt')).body.content, 'plain\n')
    assert.equal((await get('link.md')).status, 400)
    for (const name of ['link.md', 'dangling.md']) assert.equal((await put({ path: name, content: 'x' })).status, 400, name)
    assert.equal((await post('/api/current', { path: 'dangling.md', create: true })).status, 400)
    assert.equal(await read('secret.txt'), 'plain\n')
    await assert.rejects(fs.stat(at('absent.txt')))
    assert.equal((await put({ path: 'good.md', content: 'new\n' })).status, 200)
    assert.deepEqual([await read('target.markdown'), await fs.readlink(at('good.md'))], ['new\n', 'target.markdown'])
  })

  it('images are sandboxed, and nothing else passes for one', async () => {
    await write('image.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')
    await fs.symlink('secret.txt', at('fake.png'))
    for (const [src, status] of [['image.svg', 200], ['fake.png', 400], ['secret.txt', 400]]) {
      const res = await fetch(`${B}/api/asset?base=a.md&src=${src}`, { headers: T })
      await res.arrayBuffer()
      assert.equal(res.status, status, src)
      assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    }
  })

  it('a file that is not UTF-8 is read-only, a byte order mark is kept, and size is limited', async () => {
    const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
    await write('latin1.md', bytes)
    const { body: l } = await get('latin1.md')
    assert.equal(l.readOnly, 'encoding')
    assert.equal((await put({ path: 'latin1.md', content: 'x', baseHash: l.hash, force: true })).status, 415)
    assert.deepEqual(await fs.readFile(at('latin1.md')), bytes)
    await write('bom.md', '\uFEFF# T\n')
    const { body: b } = await get('bom.md')
    assert.equal((await put({ path: 'bom.md', content: `${b.content}more\n`, baseHash: b.hash })).status, 200)
    assert.equal(await read('bom.md'), '\uFEFF# T\nmore\n')
    const limit = 8 * 1024 * 1024
    assert.equal((await put({ path: 'big.md', content: '\n'.repeat(limit) })).status, 200)
    assert.equal((await put({ path: 'big.md', content: 'c'.repeat(limit + 1) })).status, 413)
  })
})

describe('quotes', () => {
  const pending = async (root = dir) => (await call(`/api/quotes/pending?root=${encodeURIComponent(root)}`)).body.quotes
  const lookup = (ref, root = dir) => call('/api/quote?' + new URLSearchParams({ ref, root }))
  const refs = (quotes) => quotes.map((q) => q.ref)

  it('reach the composer queue and MCP separately, clipboard ones only MCP, and stay findable by reference', async () => {
    const q = (extra) => post('/api/quote', { source: 'a.md', text: 'words', lines: '2-3', ...extra }).then((r) => r.body)
    const one = await q({ prompt: '改成表格' })
    const two = await q()
    const copy = await q({ mode: 'clipboard' })
    assert.deepEqual(refs([one, two, copy]), ['‹a.md:2-3›', '‹a.md:2-3 #2›', '‹a.md:2-3 #3›'])
    const { quotes } = (await call('/api/quotes')).body
    assert.deepEqual(quotes.map((x) => [x.id, x.prompt, x.mode]), [[one.id, '改成表格', 'insert'], [two.id, '', 'insert']])
    await post('/api/quotes/ack', { ids: [two.id] })
    assert.deepEqual(refs((await post('/api/quotes/take', { root: dir })).body.quotes), [one.ref, copy.ref])
    assert.deepEqual(await pending(), [])
    assert.deepEqual((await call('/api/quotes')).body.quotes.map((x) => x.id), [one.id], 'taking leaves the composer queue')
    for (const { ref } of [one, two, copy]) assert.equal((await lookup(ref)).body.quote.text, 'words')
    assert.equal((await lookup('‹missing.md›')).status, 404)
    await post('/api/quotes/ack', { ids: [one.id] })
  })

  it('belong to the workspace they were made in', async (t) => {
    t.after(() => post('/api/root', { root: dir }))
    await post('/api/root', { root: outside })
    const { ref } = (await post('/api/quote', { source: 'a.md', text: 'elsewhere', mode: 'clipboard' })).body
    assert.equal((await lookup(ref)).status, 404)
    assert.deepEqual([refs(await pending()), refs(await pending(outside))], [[], [ref]])
    for (const root of ['', '  ', 42, undefined]) assert.equal((await post('/api/root', { root })).status, 400)
  })

  it('for a T3 Code thread go to that thread and never wait for an agent', async () => {
    const send = (thread) => post('/api/quote', { source: 'a.md', text: 'one\n\ntwo', prompt: 'Fix', lines: '3-5', heading: '# T', thread, lang: 'zh' })
    const sent = await send('mcp:abc-1')
    assert.deepEqual([sent.status, sent.body.thread], [200, 'mcp:abc-1'])
    assert.equal(await read('t3/sent'), `send\nmcp:abc-1\n-\nⓉ 文字选区 ${sent.body.ref} · # T\n> one\n>\n> two\n\nFix`)
    assert.equal((await lookup(sent.body.ref)).body.quote.text, 'one\n\ntwo')
    assert.equal((await send('gone')).status, 502)
    assert.equal((await send('-rf')).status, 400)
    assert.deepEqual([await pending(), (await call('/api/quotes')).body.quotes], [[], []])
  })

  it('the 51st waiting for the chat is refused; none accepted is dropped', async (t) => {
    t.after(() => void (store.state.quotes = []))
    const statuses = []
    for (let n = 0; n < 51; n++) statuses.push((await post('/api/quote', { text: `q${n}`, source: 'full.md' })).status)
    assert.deepEqual([statuses.lastIndexOf(200), statuses[50], store.state.quotes.length], [49, 429, 50])
    assert.equal((await post('/api/quote', { text: 'copy', mode: 'clipboard' })).status, 200)
  })

  it('history keeps the last 50 for a day, and a reference is never given out twice', (t) => {
    const clip = (source, text = '') => store.enqueueQuote({ source, lines: '1', text, mode: 'clipboard' })
    const first = clip('reuse.md', 'old')
    const seen = new Set([first.ref])
    for (let n = 0; n < 5200; n++) seen.add(clip(`label-${n}.md`).ref)
    assert.equal(seen.size, 5201)
    assert.equal(store.pendingQuotes(dir).length, 50)
    const again = clip('reuse.md', 'new')
    assert.equal(seen.has(again.ref), false)
    assert.deepEqual([store.quoteByRef(first.ref, dir), store.quoteByRef(again.ref, dir).text], [undefined, 'new'])
    assert.match(clip('/private/tmp/deep/notes.md').ref, /^‹notes\.md:1/, 'a file outside goes by its name')
    const now = Date.now()
    t.mock.method(Date, 'now', () => now + 24 * 60 * 60 * 1000)
    assert.deepEqual(store.pendingQuotes(dir), [])
  })
})

// Collects what one open editor page is told.
async function listen(t, name) {
  const ctrl = new AbortController()
  t.after(() => ctrl.abort())
  const res = await fetch(`${B}/api/events${name ? `?path=${name}` : ''}`, { signal: ctrl.signal, headers: T })
  const events = []
  ;(async () => {
    let buf = ''
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const frames = (buf + chunk).split('\n\n')
      buf = frames.pop()
      for (const f of frames) if (f.startsWith('data: ')) events.push(JSON.parse(f.slice(6)))
    }
  })().catch(() => {})
  await until(() => events.length)
  return { events, changes: () => events.filter((e) => e.type === 'file-changed').map((e) => e.content), close: () => ctrl.abort() }
}

it('open, locate and settings reach the open pages', async (t) => {
  assert.equal((await state()).composer, false)
  const page = await listen(t)
  await call('/api/quotes?mod=test')
  assert.deepEqual([(await state()).composer, (await state()).editors], [true, 1])
  assert.equal((await post('/api/current', { path: 'notes/new.md', create: true })).body.editors, 1)
  assert.deepEqual([await read('notes/new.md'), (await state()).current], ['', at('notes/new.md')])
  await write('other.md', '# Other\n\nthree\n')
  assert.deepEqual((await post('/api/locate', { path: 'other.md', lines: '3' })).body, { ok: true, path: at('other.md'), rel: 'other.md', editors: 1 })
  assert.equal((await state()).current, at('other.md'))
  await until(() => page.events.some((e) => e.type === 'locate'))
  assert.deepEqual(page.events.slice(1).map((e) => e.type), ['open', 'open', 'locate'])
  for (const bad of [{ text: ' ' }, {}, { lines: '3; rm' }, { lines: '0' }, { lines: '7-2' }]) assert.equal((await post('/api/locate', { path: 'other.md', ...bad })).status, 400, JSON.stringify(bad))
  assert.equal((await post('/api/locate', { path: 'nope.md', text: 'x' })).status, 404)
  page.close()
  await until(async () => (await state()).editors === 0)

  for (const lang of ['zh', null]) {
    await post('/api/lang', { lang })
    assert.equal((await state()).lang, lang)
  }
  assert.equal((await post('/api/lang', { lang: 'fr' })).status, 400)
})

// A change is reported 250 ms after the last write, so these wait side by side.
describe('changes on disk', { concurrency: true }, () => {
  const DEBOUNCED = 400
  const opened = async (t, name, text = 'start\n') => {
    if (text) await write(name, text)
    const { body } = await get(name)
    return { hash: body.hash, page: await listen(t, name) }
  }

  it('our own save is not echoed, an outside edit is', async (t) => {
    const { hash, page } = await opened(t, 'self.md')
    await put({ path: 'self.md', content: 'ours\n', baseHash: hash })
    await sleep(DEBOUNCED)
    assert.deepEqual(page.changes(), [])
    await write('self.md', 'theirs\n')
    await until(() => page.changes().length)
    assert.deepEqual(page.changes(), ['theirs\n'])
  })

  it('an earlier save of ours put back by someone else is reported', async (t) => {
    const { hash, page } = await opened(t, 'restore.md')
    const a = await put({ path: 'restore.md', content: 'A\n', baseHash: hash })
    await put({ path: 'restore.md', content: 'B\n', baseHash: a.body.hash })
    await write('restore.md', 'A\n')
    await until(() => page.changes().length)
    assert.deepEqual(page.changes(), ['A\n'])
  })

  it('a save that changes nothing does not swallow an edit still waiting to be reported', async (t) => {
    const { hash, page } = await opened(t, 'echo.md')
    await write('echo.md', 'two\n')
    assert.equal((await put({ path: 'echo.md', content: 'two\n', baseHash: hash })).body.unchanged, true)
    await until(() => page.changes().length)
    assert.deepEqual(page.changes(), ['two\n'])
  })

  it('an edit through the real path of a linked file is reported under the link', async (t) => {
    const { page } = await opened(t, 'via-link.md', null)
    await sleep(DEBOUNCED)
    await fs.writeFile(path.join(outside, 'real.md'), 'two\n')
    await until(() => page.changes().length)
    assert.deepEqual(page.events.filter((e) => e.type === 'file-changed').map((e) => [e.path, e.content]), [[at('via-link.md'), 'two\n']])
  })
})

test('run through a link, as a global install is, the CLI starts and writes a private token file', async (t) => {
  const link = at('start-link.mjs')
  await fs.symlink(fileURLToPath(new URL('./index.mjs', import.meta.url)), link)
  const port = await freePort()
  const child = spawn(process.execPath, [link], { env: { ...process.env, RIGHTMD_PORT: String(port), RIGHTMD_TOKEN: '' }, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => child.kill())
  const [line] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')])
  assert.match(String(line), /^RIGHTMD_READY /)
  const file = at(`.rightmd/token-${port}`)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
  const headers = { 'x-rightmd-token': (await fs.readFile(file, 'utf8')).trim() }
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`, { headers })).json()).pid, child.pid)
})

test('environment variables of earlier names count only when the current one is absent', async () => {
  const { readBridgeEnv } = await import('./product.mjs')
  const env = { EDIT_IN_CLAUDE_PORT: '1', MARKITRIGHT_PORT: '2', RIGHTMD_ROOT: '/now', MARKITRIGHT_ROOT: '/old', RIGHTMD_TOKEN: '', MARKITRIGHT_TOKEN: 'old' }
  assert.deepEqual(['PORT', 'ROOT', 'TOKEN'].map((k) => readBridgeEnv(`RIGHTMD_${k}`, env)), ['2', '/now', ''])
})
