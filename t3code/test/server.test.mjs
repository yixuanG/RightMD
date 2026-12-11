import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { activate, createServerCore, hashOf } from '../src/server/main.mjs'

async function makeTempDir(prefix = 'rightmd-t3-srv-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('listFiles, readFile, writeFile, conflict check, force write, and mode preservation', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const fileA = path.join(dir, 'plan.md')
    await fsp.writeFile(fileA, '# Plan\n\nInitial line\n', { mode: 0o600 })
    await fsp.chmod(fileA, 0o600)
    await fsp.mkdir(path.join(dir, 'docs'))
    await fsp.writeFile(path.join(dir, 'docs', 'notes.mdx'), 'Hello\n')
    await fsp.mkdir(path.join(dir, 'node_modules'))
    await fsp.writeFile(path.join(dir, 'node_modules', 'ignore.md'), 'skip')
    await fsp.writeFile(path.join(dir, 'secret.env'), 'TOKEN=1')

    const listed = await core.handlers.listFiles({ root: dir })
    assert.deepEqual(
      listed.files.map((f) => f.rel).sort(),
      ['docs/notes.mdx', 'plan.md'],
    )

    const read1 = await core.handlers.readFile({ root: dir, path: 'plan.md' })
    assert.equal(read1.content, '# Plan\n\nInitial line\n')
    assert.equal(read1.rel, 'plan.md')
    assert.equal(read1.hash, hashOf(read1.content))

    // Valid write with matching baseHash preserves 0600 permissions
    const w1 = await core.handlers.writeFile({
      root: dir,
      path: 'plan.md',
      content: '# Plan\n\nUpdated\n',
      baseHash: read1.hash,
    })
    assert.equal(w1.ok, true)
    assert.equal(w1.hash, hashOf('# Plan\n\nUpdated\n'))
    const mode = (await fsp.stat(fileA)).mode & 0o777
    assert.equal(mode, 0o600)

    // External edit -> stale baseHash triggers conflict
    await fsp.writeFile(fileA, '# Plan\n\nAgent edit\n')
    const w2 = await core.handlers.writeFile({
      root: dir,
      path: 'plan.md',
      content: '# Plan\n\nMy edit\n',
      baseHash: w1.hash,
    })
    assert.equal(w2.ok, false)
    assert.equal(w2.conflict, true)
    assert.equal(w2.diskContent, '# Plan\n\nAgent edit\n')
    assert.equal(w2.diskHash, hashOf('# Plan\n\nAgent edit\n'))

    // Force overwrite succeeds
    const w3 = await core.handlers.writeFile({
      root: dir,
      path: 'plan.md',
      content: '# Plan\n\nMy edit\n',
      baseHash: w1.hash,
      force: true,
    })
    assert.equal(w3.ok, true)
    assert.equal(await fsp.readFile(fileA, 'utf8'), '# Plan\n\nMy edit\n')
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('symlink extension smuggling and dangling symlink creates are refused', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const secret = path.join(dir, 'secret.env')
    const txt = path.join(dir, 'plain.txt')
    await fsp.writeFile(secret, 'SECRET=1')
    await fsp.writeFile(txt, 'hello')
    await fsp.symlink(secret, path.join(dir, 'smuggle.md'))
    await fsp.symlink(txt, path.join(dir, 'link-to-txt.md'))
    await fsp.symlink(path.join(dir, 'missing.md'), path.join(dir, 'dangling.md'))

    await assert.rejects(() => core.handlers.readFile({ root: dir, path: 'smuggle.md' }), /invalid markdown\/text/)
    await assert.rejects(() => core.handlers.readFile({ root: dir, path: 'link-to-txt.md' }), /invalid markdown\/text/)
    await assert.rejects(
      () => core.handlers.createFile({ root: dir, path: 'dangling.md' }),
      /unresolved file symlink/,
    )
    // Reading plain.txt directly is allowed
    const plain = await core.handlers.readFile({ root: dir, path: 'plain.txt' })
    assert.equal(plain.content, 'hello')
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('non-UTF-8 files open read-only and refuse writes', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const bad = path.join(dir, 'gbk.md')
    await fsp.writeFile(bad, Buffer.from([0xff, 0xfe, 0x41, 0x42]))
    const res = await core.handlers.readFile({ root: dir, path: 'gbk.md' })
    assert.equal(res.readOnly, 'encoding')
    const w = await core.handlers.writeFile({ root: dir, path: 'gbk.md', content: 'overwrite', force: true })
    assert.equal(w.ok, false)
    assert.equal(w.readOnly, 'encoding')
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('chunked write (above 256 KB RPC request cap) and chunked read (above 2.4 MB)', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const target = path.join(dir, 'big.md')
    await fsp.writeFile(target, '# Start\n')
    const r0 = await core.handlers.readFile({ root: dir, path: 'big.md' })

    // Build a 2.7 MB markdown string to exercise BOTH chunked write and chunked read
    const line = 'The quick brown fox jumps over the lazy dog 1234567890.\n'
    const bigText = line.repeat(50_000) // ~2.8 MB
    const chunkSize = 150_000
    const parts = []
    for (let i = 0; i < bigText.length; i += chunkSize) parts.push(bigText.slice(i, i + chunkSize))

    const { uploadId } = core.handlers.writeBegin({
      root: dir,
      path: 'big.md',
      baseHash: r0.hash,
      totalChunks: parts.length,
    })
    for (let i = 0; i < parts.length; i++) {
      const ack = core.handlers.writeChunk({ uploadId, index: i, data: parts[i] })
      assert.equal(ack.received, i + 1)
    }
    const committed = await core.handlers.writeCommit({ uploadId })
    assert.equal(committed.ok, true)
    assert.equal(committed.hash, hashOf(bigText))

    const r1 = await core.handlers.readFile({ root: dir, path: 'big.md' })
    assert.equal(r1.chunked, true)
    assert.equal(r1.hash, committed.hash)

    let assembled = ''
    let offset = 0
    while (true) {
      const piece = core.handlers.readChunk({ readId: r1.readId, offset, length: 900_000 })
      assembled += piece.chunk
      offset += piece.chunk.length
      if (piece.done) break
    }
    assert.equal(assembled, bigText)
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('readAsset returns base64 for relative images and blocks non-image targets', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const md = path.join(dir, 'doc.md')
    const png = path.join(dir, 'pic.png')
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await fsp.writeFile(md, '![p](pic.png)\n')
    await fsp.writeFile(png, pngBytes)
    const secret = path.join(dir, 'secret.txt')
    await fsp.writeFile(secret, 'nope')
    await fsp.symlink(secret, path.join(dir, 'fake.png'))

    const asset = await core.handlers.readAsset({ root: dir, base: md, src: './pic.png?v=1' })
    assert.equal(asset.mime, 'image/png')
    assert.deepEqual(Buffer.from(asset.base64, 'base64'), pngBytes)

    await assert.rejects(() => core.handlers.readAsset({ root: dir, base: md, src: 'fake.png' }), /not an image/)

    // Workspace boundary checks: readAsset & createFile must refuse escaping root
    const outsideDir = await makeTempDir()
    try {
      const outsidePng = path.join(outsideDir, 'secret.png')
      await fsp.writeFile(outsidePng, pngBytes)
      const relEscapePng = path.relative(dir, outsidePng)
      await assert.rejects(
        () => core.handlers.readAsset({ root: dir, base: md, src: relEscapePng }),
        /escapes workspace root/,
      )
      await assert.rejects(
        () => core.handlers.createFile({ root: dir, path: '../escape.md' }),
        /outside workspace root/,
      )
      await assert.rejects(
        () => core.handlers.createFile({ root: dir, path: path.join(outsideDir, 'abs-escape.md') }),
        /outside workspace root/,
      )
      // Symlink directory inside root pointing outside root must also be blocked on createFile
      const symDir = path.join(dir, 'sym-out')
      await fsp.symlink(outsideDir, symDir)
      await assert.rejects(
        () => core.handlers.createFile({ root: dir, path: 'sym-out/evil.md' }),
        /outside workspace root/,
      )
    } finally {
      await fsp.rm(outsideDir, { recursive: true, force: true })
    }
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('fs.watch + pollEvents wakes immediately on external edit and ignores self writes', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const md = path.join(dir, 'live.md')
    await fsp.writeFile(md, '# Hello\n')
    const r0 = await core.handlers.readFile({ root: dir, path: 'live.md' })

    // Self write should NOT trigger a file-changed event
    const selfW = await core.handlers.writeFile({
      root: dir,
      path: 'live.md',
      content: '# Hello self\n',
      baseHash: r0.hash,
    })
    assert.equal(selfW.ok, true)
    const selfPoll = await core.handlers.pollEvents({ cursor: 0, paths: [md], timeoutMs: 500 })
    assert.equal(selfPoll.events.length, 0)

    // External edit SHOULD wake long-poll immediately
    const pollPromise = core.handlers.pollEvents({ cursor: selfPoll.cursor, paths: [md], timeoutMs: 5000 })
    setTimeout(() => {
      fs.writeFileSync(md, '# Hello from AI\n')
    }, 80)
    const res = await pollPromise
    assert.equal(res.events.length, 1)
    assert.equal(res.events[0].type, 'file-changed')
    assert.equal(res.events[0].content, '# Hello from AI\n')
    assert.equal(res.events[0].hash, hashOf('# Hello from AI\n'))
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('runs cleanly inside real t3code-extensions t3xCreateServerHost over Unix socket', async () => {
  const hostModPath = '/Users/mac/t3code-extensions/host/server.mjs'
  if (!fs.existsSync(hostModPath)) return // skip if t3code-extensions checkout is absent

  const { t3xCreateServerHost } = await import(hostModPath)
  const dir = await makeTempDir('rightmd-t3x-host-')
  const workDir = await makeTempDir('rightmd-t3x-work-')
  try {
    await fsp.writeFile(path.join(workDir, 'readme.md'), '# Via Socket\n')
    const code = await fsp.readFile(new URL('../src/server/main.mjs', import.meta.url))
    const sha256 = crypto.createHash('sha256').update(code).digest('hex')
    await fsp.mkdir(path.join(dir, 'code', 'rightmd'), { recursive: true })
    await fsp.mkdir(path.join(dir, 'data', 'rightmd'), { recursive: true })
    const fileRel = `code/rightmd/${sha256}.mjs`
    await fsp.writeFile(path.join(dir, fileRel), code)
    await fsp.writeFile(
      path.join(dir, 'index.json'),
      JSON.stringify({ version: 1, lang: 'zh', extensions: [{ id: 'rightmd', version: '0.4.2', file: fileRel, sha256 }] }),
    )

    const host = t3xCreateServerHost({ dir, log: { info() {}, error() {} } })
    await host.start()
    const st = host.status()
    assert.equal(st.rightmd?.state, 'running')

    const rpcCall = (name, data) =>
      new Promise((resolve, reject) => {
        const sock = net.connect(path.join(dir, 'rpc.sock'))
        let buf = ''
        sock.setEncoding('utf8')
        sock.on('connect', () => sock.write(`${JSON.stringify({ ext: 'rightmd', name, data })}\n`))
        sock.on('data', (c) => {
          buf += c
          const nl = buf.indexOf('\n')
          if (nl >= 0) {
            sock.destroy()
            resolve(JSON.parse(buf.slice(0, nl)))
          }
        })
        sock.on('error', reject)
      })

    const ping = await rpcCall('ping', null)
    assert.equal(ping.ok, true)
    assert.equal(ping.result.lang, 'zh')

    const read = await rpcCall('readFile', { root: workDir, path: 'readme.md' })
    assert.equal(read.ok, true)
    assert.equal(read.result.content, '# Via Socket\n')

    // Unload cleanly via empty index
    await fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify({ version: 1, lang: 'zh', extensions: [] }))
    await host.reload()
    assert.deepEqual(host.status(), {})
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
    await fsp.rm(workDir, { recursive: true, force: true })
  }
})
