// The extension's background half: files, conflicts and watching, called as T3 calls it.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { createServerCore, hashOf } from '../src/server/main.mjs'

async function tempDir(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rightmd-t3-'))
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

async function setup(t) {
  const root = await tempDir(t)
  const core = createServerCore()
  t.after(() => core.dispose())
  const at = (name) => path.join(root, name)
  const call = (name, data) => core.handlers[name]({ root, ...data })
  return { root, at, call, write: (name, data, options) => fsp.writeFile(at(name), data, options), read: (name) => fsp.readFile(at(name), 'utf8') }
}

describe('extension server', { concurrency: true }, () => {
  it('lists Markdown, saves over what was read, and answers a stale save with a conflict', async (t) => {
    const { at, call, write, read } = await setup(t)
    await write('plan.md', 'start\n', { mode: 0o600 })
    for (const dir of ['docs', 'node_modules']) await fsp.mkdir(at(dir))
    for (const name of ['docs/notes.mdx', 'node_modules/skip.md', 'secret.env']) await write(name, 'x')
    assert.deepEqual((await call('listFiles')).files.map((f) => f.rel).sort(), ['docs/notes.mdx', 'plan.md'])

    const f = await call('readFile', { path: 'plan.md' })
    assert.deepEqual([f.content, f.rel, f.hash], ['start\n', 'plan.md', hashOf('start\n')])
    const saved = await call('writeFile', { path: 'plan.md', content: 'saved\n', baseHash: f.hash })
    assert.deepEqual([saved.ok, saved.hash, (await fsp.stat(at('plan.md'))).mode & 0o777], [true, hashOf('saved\n'), 0o600])
    await write('plan.md', 'agent\n')
    const mine = { path: 'plan.md', content: 'mine\n', baseHash: saved.hash }
    const stale = await call('writeFile', mine)
    assert.deepEqual([stale.ok, stale.conflict, stale.diskContent, stale.diskHash], [false, true, 'agent\n', hashOf('agent\n')])
    assert.equal((await call('writeFile', { ...mine, force: true })).ok, true)
    assert.equal(await read('plan.md'), 'mine\n')

    await write('odd.md', Buffer.from([0xff, 0xfe, 0x41]))
    assert.equal((await call('readFile', { path: 'odd.md' })).readOnly, 'encoding')
    assert.equal((await call('writeFile', { path: 'odd.md', content: 'x', force: true })).ok, false)
  })

  it('refuses links to other file types and anything outside the workspace', async (t) => {
    const { root, at, call, write } = await setup(t)
    const outside = await tempDir(t)
    await write('secret.env', 'SECRET=1')
    await write('pic.png', 'png')
    await write('doc.md', '![p](pic.png)\n')
    await fsp.writeFile(path.join(outside, 'out.png'), 'png')
    for (const [target, link] of [['secret.env', 'smuggle.md'], ['missing.md', 'dangling.md'], ['secret.env', 'fake.png'], [outside, 'sym-out']]) await fsp.symlink(target, at(link))
    await assert.rejects(call('readFile', { path: 'smuggle.md' }), /invalid markdown\/text/)
    await assert.rejects(call('createFile', { path: 'dangling.md' }), /unresolved file symlink/)
    for (const escape of ['../escape.md', path.join(outside, 'abs.md'), 'sym-out/evil.md']) await assert.rejects(call('createFile', { path: escape }), /outside workspace root/, escape)
    const asset = (src) => call('readAsset', { base: at('doc.md'), src })
    const { mime, base64 } = await asset('./pic.png?v=1')
    assert.deepEqual([mime, Buffer.from(base64, 'base64').toString()], ['image/png', 'png'])
    await assert.rejects(asset('fake.png'), /not an image/)
    await assert.rejects(asset(path.relative(root, path.join(outside, 'out.png'))), /escapes workspace root/)
  })

  it('resolves local Markdown links and safely reveals files or parent directories', async (t) => {
    const root = await tempDir(t)
    const revealed = []
    const core = createServerCore({ platform: 'darwin', revealRunner: (spec) => revealed.push(spec) })
    t.after(() => core.dispose())
    const at = (name) => path.join(root, name)
    await fsp.mkdir(at('通用篇'), { recursive: true })
    await fsp.writeFile(at('大纲.md'), '# 大纲\n')
    await fsp.writeFile(at('通用篇/00-提拔.md'), '# 00\n')

    const hit = await core.handlers.resolveLink({ root, base: at('大纲.md'), href: '通用篇/00-提拔.md#背景' })
    assert.deepEqual([hit.exists, hit.kind, hit.isMarkdown, hit.inRoot], [true, 'file', true, true])

    const rFile = await core.handlers.revealPath({ root, base: at('大纲.md'), href: '通用篇/00-提拔.md' })
    assert.equal(rFile.revealed, 'target')
    assert.deepEqual(revealed[0].args, ['-R', await fsp.realpath(at('通用篇/00-提拔.md'))])

    const rParent = await core.handlers.revealPath({ root, base: at('大纲.md'), href: '通用篇/尚未创建.md' })
    assert.equal(rParent.revealed, 'parent')
    assert.deepEqual(revealed[1].args, ['-a', 'Finder', await fsp.realpath(at('通用篇'))])

    await assert.rejects(core.handlers.resolveLink({ root, base: at('大纲.md'), href: 'https://example.com' }), /not a local file link/)
  })

  it('moves files past the RPC limits in chunks', async (t) => {
    const { call, write } = await setup(t)
    await write('big.md', 'start\n')
    const { hash } = await call('readFile', { path: 'big.md' })
    const big = 'The quick brown fox jumps over the lazy dog 1234567890.\n'.repeat(50_000) // 2.8 MB
    const parts = big.match(/[\s\S]{1,150000}/g)
    const { uploadId } = call('writeBegin', { path: 'big.md', baseHash: hash, totalChunks: parts.length })
    parts.forEach((data, index) => assert.equal(call('writeChunk', { uploadId, index, data }).received, index + 1))
    assert.equal((await call('writeCommit', { uploadId })).hash, hashOf(big))
    const { chunked, readId } = await call('readFile', { path: 'big.md' })
    assert.equal(chunked, true)
    let back = ''
    for (let piece; !piece?.done; back += piece.chunk) piece = call('readChunk', { readId, offset: back.length, length: 900_000 })
    assert.equal(back, big)
  })

  it('a waiting poll hears of an outside edit, never of our own save', async (t) => {
    const { at, call, write } = await setup(t)
    await write('live.md', 'start\n')
    const { hash } = await call('readFile', { path: 'live.md' })
    await call('writeFile', { path: 'live.md', content: 'ours\n', baseHash: hash })
    const own = await call('pollEvents', { cursor: 0, paths: [at('live.md')], timeoutMs: 400 }) // past the 250 ms debounce
    assert.deepEqual(own.events, [])
    const poll = call('pollEvents', { cursor: own.cursor, paths: [at('live.md')], timeoutMs: 5000 })
    await write('live.md', 'theirs\n')
    assert.deepEqual((await poll).events.map((e) => [e.type, e.content, e.hash]), [['file-changed', 'theirs\n', hashOf('theirs\n')]])
  })

  const HOST = '/Users/mac/t3code-extensions/host/server.mjs'
  it('runs inside the real T3 extension host over its socket', { skip: !fs.existsSync(HOST) && 'no t3code-extensions checkout here' }, async (t) => {
    const { t3xCreateServerHost } = await import(HOST)
    const { root, write } = await setup(t)
    await write('readme.md', '# Via Socket\n')
    const dir = await tempDir(t)
    const code = await fsp.readFile(new URL('../src/server/main.mjs', import.meta.url))
    const sha256 = crypto.createHash('sha256').update(code).digest('hex')
    const file = `code/rightmd/${sha256}.mjs`
    for (const d of ['code', 'data']) await fsp.mkdir(path.join(dir, d, 'rightmd'), { recursive: true })
    await fsp.writeFile(path.join(dir, file), code)
    const index = (extensions) => fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify({ version: 1, lang: 'zh', extensions }))
    await index([{ id: 'rightmd', version: '1.0.0', file, sha256 }])
    const host = t3xCreateServerHost({ dir, log: { info() {}, error() {} } })
    await host.start()
    assert.equal(host.status().rightmd?.state, 'running')
    const rpc = (name, data) =>
      new Promise((resolve, reject) => {
        const socket = net.connect(path.join(dir, 'rpc.sock'), () => socket.write(`${JSON.stringify({ ext: 'rightmd', name, data })}\n`))
        let buf = ''
        socket.on('error', reject).setEncoding('utf8').on('data', (chunk) => {
          buf += chunk
          if (buf.includes('\n')) socket.destroy() && resolve(JSON.parse(buf))
        })
      })
    assert.equal((await rpc('ping', null)).result.lang, 'zh')
    assert.equal((await rpc('readFile', { root, path: 'readme.md' })).result.content, '# Via Socket\n')
    await index([])
    await host.reload()
    assert.deepEqual(host.status(), {})
  })
})
