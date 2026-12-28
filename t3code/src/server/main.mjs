// RightMD background service for T3 Code Extensions (entries.server).
// Runs inside T3 Code's own Node backend over t3x's private RPC socket —
// no TCP listener, no standalone daemon, no auth token files.
// All mutable state is scoped to each activate(t3x) instance so disable ->
// re-enable on the same ESM instance starts completely clean.
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MD_EXT = new Set(['.md', '.markdown', '.mdx', '.txt'])
const MAC_BUNDLE_RE = /\.(app|pkg|mpkg|prefpane|workflow|action|scptd|bundle|framework|kext|plugin|qlgenerator|saver|xpc|appex)$/i
const IMG_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
}

const MAX_FILE_BYTES = 8 * 1024 * 1024
const INLINE_READ_MAX_BYTES = 2_400_000 // safely below t3x 4 MB JSON response cap
const INLINE_EVENT_MAX_BYTES = 2_000_000
const MAX_ASSET_BYTES = 2_600_000 // base64 expands ~4/3 -> ~3.47 MB < 4 MB
const MAX_CHUNK_CHARS = 1_500_000
const SELF_WRITE_TTL_MS = 15_000
const WATCH_DEBOUNCE_MS = 250
const EVENT_BUFFER_MAX = 256
const MAX_POLL_MS = 35_000 // strictly below t3x 50 s RPC timeout
const MIN_POLL_MS = 200
const MAX_WAITERS = 16
const MAX_UPLOADS = 8
const MAX_READ_BUFFERS = 4
const SESSION_TTL_MS = 60_000
const LIST_MAX_DEPTH = 5
const LIST_MAX_FILES = 800
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '.next', '.turbo', '.cache'])

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function hashOf(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16)
}

function makeError(message, code) {
  const err = new Error(message)
  if (code) err.code = code
  return err
}

function expandHome(p) {
  return p.replace(/^~(?=$|[\\/])/, process.env.HOME || os.homedir() || '~')
}

function safeDecodeHref(str) {
  return String(str).replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq)
    } catch {
      return seq
    }
  })
}

function extractLocalHrefPath(rawHref) {
  if (typeof rawHref !== 'string') return null
  let s = rawHref.trim()
  if (!s) return null
  if (s.startsWith('<') && s.endsWith('>') && s.length > 2) s = s.slice(1, -1).trim()
  if (!s || s.startsWith('#')) return null

  const hasWinDrive = /^[A-Za-z]:[\\/]/.test(s)
  if (!hasWinDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    if (!/^file:/i.test(s)) return null
    try {
      const u = new URL(s)
      if (u.protocol !== 'file:') return null
      if (u.hostname && u.hostname !== 'localhost') return null
      return fileURLToPath(u)
    } catch {
      return null
    }
  }

  let body = s.split('#')[0].split('?')[0]
  const lineSuffix = body.match(/^(.*):(\d+)(?:-(\d+))?$/)
  if (lineSuffix && lineSuffix[1] && !/^[A-Za-z]$/.test(lineSuffix[1])) {
    body = lineSuffix[1]
  }
  const decoded = safeDecodeHref(body)
  if (!decoded || decoded.includes('\0')) return null
  return decoded
}

function buildRevealCommand(targetPath, { isDir = false, platform = process.platform } = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  if (typeof targetPath !== 'string' || !pathMod.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw makeError('absolute path required', 'EINVAL')
  }
  if (platform === 'darwin') {
    if (isDir && !MAC_BUNDLE_RE.test(targetPath)) {
      return { cmd: 'open', args: ['-a', 'Finder', targetPath] }
    }
    return { cmd: 'open', args: ['-R', targetPath] }
  }
  if (platform === 'win32') {
    return isDir
      ? { cmd: 'explorer.exe', args: [targetPath], ignoreExitCode: true }
      : { cmd: 'explorer.exe', args: [`/select,${targetPath}`], ignoreExitCode: true }
  }
  return { cmd: 'xdg-open', args: [isDir ? targetPath : pathMod.dirname(targetPath)] }
}

function runRevealCommand(targetPath, { isDir = false, platform = process.platform, runner } = {}) {
  const spec = buildRevealCommand(targetPath, { isDir, platform })
  if (runner) return Promise.resolve(runner(spec))
  return new Promise((resolve, reject) => {
    execFile(spec.cmd, spec.args, { timeout: 10_000 }, (err) => {
      if (err && !(spec.ignoreExitCode && typeof err.code === 'number')) {
        reject(makeError(err.message || 'reveal failed', err.code || 'EIO'))
        return
      }
      resolve({ ok: true })
    })
  })
}

function relTo(root, abs) {
  if (!root) return abs
  const r = path.relative(root, abs)
  return !r || r.startsWith('..') || path.isAbsolute(r) ? abs : r
}

function resolveRoot(root) {
  if (typeof root !== 'string' || !root.trim()) throw makeError('root required', 'EINVAL')
  const expanded = expandHome(root.trim())
  if (!path.isAbsolute(expanded)) throw makeError('root must be absolute', 'EINVAL')
  return path.resolve(expanded)
}

function holdsRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function resolveRealRoot(root) {
  if (!root) return ''
  return fsp.realpath(root).catch(() => path.resolve(root))
}

function resolveMdPath(root, filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw makeError('path required', 'EINVAL')
  const expanded = expandHome(filePath.trim())
  const abs = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(resolveRoot(root), expanded)
  if (!MD_EXT.has(path.extname(abs).toLowerCase())) {
    throw makeError('only markdown/text files (.md, .markdown, .mdx, .txt)', 'EINVAL')
  }
  return abs
}

async function realpathForWrite(abs) {
  try {
    return await fsp.realpath(abs)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    const parent = path.dirname(abs)
    if (parent === abs) throw e
    const target = path.join(await realpathForWrite(parent), path.basename(abs))
    const entry = await fsp.lstat(target).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (entry?.isSymbolicLink()) throw makeError('unresolved file symlink', 'EINVAL')
    return target
  }
}

async function resolveFileTarget(abs, allowMissing = false) {
  const target = await (allowMissing ? realpathForWrite(abs) : fsp.realpath(abs))
  const ext = path.extname(target).toLowerCase()
  if (!MD_EXT.has(ext) || (ext === '.txt' && path.extname(abs).toLowerCase() !== '.txt')) {
    throw makeError('invalid markdown/text file target', 'EINVAL')
  }
  return target
}

async function readDiskFile(realPath) {
  const st = await fsp.stat(realPath)
  if (!st.isFile()) throw makeError(`not a file: ${realPath}`, 'EINVAL')
  if (st.size > MAX_FILE_BYTES) throw makeError('file too large (max 8 MB)', 'EFBIG')
  const bytes = await fsp.readFile(realPath)
  let content
  let readOnly = null
  try {
    content = strictUtf8.decode(bytes)
  } catch {
    content = bytes.toString('utf8')
    readOnly = 'encoding'
  }
  return { content, hash: hashOf(content), mtimeMs: st.mtimeMs, size: bytes.length, ...(readOnly ? { readOnly } : {}) }
}

async function listMarkdownFiles(rootDir) {
  const out = []
  async function walk(dir, depth) {
    if (depth > LIST_MAX_DEPTH || out.length >= LIST_MAX_FILES) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (out.length >= LIST_MAX_FILES) return
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        await walk(full, depth + 1)
      } else if (
        (e.isFile() || e.isSymbolicLink()) &&
        MD_EXT.has(path.extname(e.name).toLowerCase()) &&
        e.name.toLowerCase() !== 'license.txt'
      ) {
        out.push({ path: full, rel: relTo(rootDir, full), name: e.name })
      }
    }
  }
  await walk(rootDir, 0)
  return out
}

export function createServerCore({ version = '0.4.6', lang = () => 'en', log = () => {}, revealRunner, platform = process.platform } = {}) {
  const sessionId = crypto.randomUUID()
  let disposed = false

  // Per-path async mutex for conflict-safe atomic writes + watcher reads
  const pathLocks = new Map()
  function withPathLock(abs, fn) {
    const prev = pathLocks.get(abs) || Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    pathLocks.set(abs, tail)
    tail.then(() => {
      if (pathLocks.get(abs) === tail) pathLocks.delete(abs)
    })
    return run
  }

  // Self-write suppression: only our latest write per target path is an echo.
  const selfWrites = new Map() // realPath -> { hash, at }
  const lastHash = new Map() // openedAbs -> hash
  const rememberSelfWrite = (realPath, hash) => selfWrites.set(realPath, { hash, at: Date.now() })
  const forgetSelfWrites = (realPath) => selfWrites.delete(realPath)
  const isSelfWrite = (realPath, hash) => {
    const w = selfWrites.get(realPath)
    return !!w && w.hash === hash && Date.now() - w.at < SELF_WRITE_TTL_MS
  }

  // Event ring buffer + long-poll waiters
  let seq = 0
  const events = []
  const waiters = new Set() // { cursor, pathSet, resolve, timer }

  function matchesPaths(ev, pathSet) {
    if (!pathSet || pathSet.size === 0) return true
    return pathSet.has(ev.path)
  }

  function pushEvent(ev) {
    if (disposed) return
    const item = { ...ev, seq: ++seq, at: Date.now() }
    events.push(item)
    if (events.length > EVENT_BUFFER_MAX) events.splice(0, events.length - EVENT_BUFFER_MAX)
    for (const w of [...waiters]) {
      if (item.seq > w.cursor && matchesPaths(item, w.pathSet)) {
        waiters.delete(w)
        clearTimeout(w.timer)
        w.resolve({ sessionId, cursor: seq, events: collectEvents(w.cursor, w.pathSet) })
      }
    }
  }

  function collectEvents(cursor, pathSet) {
    return events.filter((e) => e.seq > cursor && matchesPaths(e, pathSet))
  }

  // Directory watchers: dir -> { watcher, files: Map(watchedPath -> { timer, opened: Set(openedAbs) }) }
  const watchers = new Map()
  // Track which watchedPaths belong to each openedAbs for clean unwatch()
  const watchedByOpened = new Map() // openedAbs -> Set(watchedPath)

  function watchPath(watched, opened) {
    if (disposed) return
    const dir = path.dirname(watched)
    let w = watchers.get(dir)
    if (!w) {
      const files = new Map()
      let watcher
      try {
        watcher = fs.watch(dir, (_ev, name) => {
          if (disposed || !name) return
          const entry = files.get(path.join(dir, name.toString()))
          if (!entry) return
          clearTimeout(entry.timer)
          entry.timer = setTimeout(() => {
            if (disposed) return
            for (const openedAbs of entry.opened) void onFileMaybeChanged(openedAbs)
          }, WATCH_DEBOUNCE_MS)
        })
        watcher.on('error', (err) => log('watch error', dir, err?.message || err))
      } catch {
        return
      }
      w = { watcher, files }
      watchers.set(dir, w)
    }
    let entry = w.files.get(watched)
    if (!entry) {
      entry = { timer: null, opened: new Set() }
      w.files.set(watched, entry)
    }
    entry.opened.add(opened)
    let set = watchedByOpened.get(opened)
    if (!set) watchedByOpened.set(opened, (set = new Set()))
    set.add(watched)
  }

  function watchFile(openedAbs, realPath = openedAbs) {
    for (const p of new Set([openedAbs, realPath])) watchPath(p, openedAbs)
  }

  function unwatchFile(openedAbs) {
    const set = watchedByOpened.get(openedAbs)
    if (!set) return
    watchedByOpened.delete(openedAbs)
    for (const watched of set) {
      const dir = path.dirname(watched)
      const w = watchers.get(dir)
      if (!w) continue
      const entry = w.files.get(watched)
      if (!entry) continue
      entry.opened.delete(openedAbs)
      if (entry.opened.size === 0) {
        clearTimeout(entry.timer)
        w.files.delete(watched)
      }
      if (w.files.size === 0) {
        try {
          w.watcher.close()
        } catch {}
        watchers.delete(dir)
      }
    }
  }

  async function onFileMaybeChanged(openedAbs) {
    if (disposed) return
    let target
    try {
      target = await resolveFileTarget(openedAbs)
    } catch {
      lastHash.delete(openedAbs)
      pushEvent({ type: 'file-removed', path: openedAbs })
      return
    }
    await withPathLock(target, async () => {
      if (disposed) return
      let info
      try {
        info = await readDiskFile(target)
      } catch {
        lastHash.delete(openedAbs)
        pushEvent({ type: 'file-removed', path: openedAbs })
        return
      }
      if (lastHash.get(openedAbs) === info.hash) return
      lastHash.set(openedAbs, info.hash)
      if (isSelfWrite(target, info.hash)) return
      forgetSelfWrites(target)
      const oversized = Buffer.byteLength(info.content, 'utf8') > INLINE_EVENT_MAX_BYTES
      pushEvent({
        type: 'file-changed',
        path: openedAbs,
        hash: info.hash,
        mtimeMs: info.mtimeMs,
        ...(info.readOnly ? { readOnly: info.readOnly } : {}),
        ...(oversized ? { oversized: true } : { content: info.content }),
      })
    })
  }

  // Chunked upload & read sessions
  const uploads = new Map() // uploadId -> { root, path, baseHash, force, totalChunks, chunks, bytes, timer }
  const readBuffers = new Map() // readId -> { content, timer }

  function clearUpload(id) {
    const u = uploads.get(id)
    if (!u) return
    clearTimeout(u.timer)
    uploads.delete(id)
  }

  function clearReadBuffer(id) {
    const r = readBuffers.get(id)
    if (!r) return
    clearTimeout(r.timer)
    readBuffers.delete(id)
  }

  async function performWrite(requestedAbs, content, { baseHash, force = false } = {}) {
    if (typeof content !== 'string') throw makeError('content required', 'EINVAL')
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw makeError('file too large (max 8 MB)', 'EFBIG')
    }
    const target = await resolveFileTarget(requestedAbs, true)
    const out = await withPathLock(target, async () => {
      const newHash = hashOf(content)
      const readDisk = () => readDiskFile(target).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
      const conflictOf = (disk) => {
        if (force || !baseHash) return null
        if (!disk) return { conflict: true, missing: true, diskContent: '', diskHash: null }
        if (disk.hash !== baseHash) {
          const oversized = Buffer.byteLength(disk.content, 'utf8') > INLINE_EVENT_MAX_BYTES
          return {
            conflict: true,
            diskHash: disk.hash,
            ...(oversized ? { oversized: true } : { diskContent: disk.content }),
          }
        }
        return null
      }
      const disk = await readDisk()
      if (disk?.readOnly) return { ok: false, readOnly: disk.readOnly, error: 'not utf-8' }
      if (disk && disk.hash === newHash) return { ok: true, hash: newHash, unchanged: true }
      const c1 = conflictOf(disk)
      if (c1) return { ok: false, ...c1 }

      const tmp = `${target}.rightmd-${process.pid}-${crypto.randomUUID()}.tmp`
      const mode = await fsp.stat(target).then((st) => st.mode & 0o7777, () => null)
      await fsp.writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: mode ?? 0o666 })
      try {
        if (mode !== null) await fsp.chmod(tmp, mode)
        const again = await readDisk()
        const c2 = again?.readOnly
          ? { conflict: true, diskHash: again.hash, ...(Buffer.byteLength(again.content, 'utf8') > INLINE_EVENT_MAX_BYTES ? { oversized: true } : { diskContent: again.content }) }
          : conflictOf(again)
        if (c2) {
          await fsp.rm(tmp, { force: true })
          return { ok: false, ...c2 }
        }
        rememberSelfWrite(target, newHash)
        await fsp.rename(tmp, target)
      } catch (e) {
        await fsp.rm(tmp, { force: true })
        throw e
      }
      return { ok: true, hash: newHash }
    })

    if (out.ok && !out.unchanged) {
      lastHash.set(requestedAbs, out.hash)
      watchFile(requestedAbs, target)
    }
    return out
  }

  // ---- RPC handlers ----
  const handlers = {
    ping() {
      return { ok: true, sessionId, version, lang: lang(), watchedCount: watchedByOpened.size }
    },

    async listFiles(data) {
      const root = resolveRoot(data?.root)
      const st = await fsp.stat(root).catch(() => null)
      if (!st?.isDirectory()) throw makeError(`not a directory: ${root}`, 'ENOTDIR')
      const files = await listMarkdownFiles(root)
      return { root, files }
    },

    async readFile(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveMdPath(root, data?.path)
      let real
      try {
        real = await resolveFileTarget(abs, false)
      } catch (e) {
        if (e.code === 'ENOENT') throw makeError(`not found: ${abs}`, 'ENOENT')
        throw e
      }
      const info = await readDiskFile(real)
      lastHash.set(abs, info.hash)
      watchFile(abs, real)
      const base = {
        path: abs,
        rel: relTo(root, abs),
        name: path.basename(abs),
        hash: info.hash,
        mtimeMs: info.mtimeMs,
        size: info.size,
        ...(info.readOnly ? { readOnly: info.readOnly } : {}),
      }
      if (Buffer.byteLength(info.content, 'utf8') <= INLINE_READ_MAX_BYTES) {
        return { ...base, content: info.content }
      }
      if (readBuffers.size >= MAX_READ_BUFFERS) {
        clearReadBuffer(readBuffers.keys().next().value)
      }
      const readId = crypto.randomUUID()
      const timer = setTimeout(() => clearReadBuffer(readId), SESSION_TTL_MS)
      timer.unref?.()
      readBuffers.set(readId, { content: info.content, timer })
      return { ...base, chunked: true, readId, totalChars: info.content.length }
    },

    readChunk(data) {
      const id = data?.readId
      const entry = typeof id === 'string' ? readBuffers.get(id) : null
      if (!entry) throw makeError('read session expired', 'ENOENT')
      const offset = Math.max(0, Math.floor(Number(data?.offset) || 0))
      const length = Math.min(MAX_CHUNK_CHARS, Math.max(1, Math.floor(Number(data?.length) || 500_000)))
      const chunk = entry.content.slice(offset, offset + length)
      const done = offset + chunk.length >= entry.content.length
      if (done) clearReadBuffer(id)
      return { chunk, offset, done }
    },

    async writeFile(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveMdPath(root, data?.path)
      return performWrite(abs, data?.content, { baseHash: data?.baseHash, force: !!data?.force })
    },

    writeBegin(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveMdPath(root, data?.path)
      const totalChunks = Math.floor(Number(data?.totalChunks))
      if (!Number.isSafeInteger(totalChunks) || totalChunks < 1 || totalChunks > 128) {
        throw makeError('invalid totalChunks (1..128)', 'EINVAL')
      }
      if (uploads.size >= MAX_UPLOADS) throw makeError('too many concurrent uploads', 'EBUSY')
      const uploadId = crypto.randomUUID()
      const timer = setTimeout(() => clearUpload(uploadId), SESSION_TTL_MS)
      timer.unref?.()
      uploads.set(uploadId, {
        path: abs,
        baseHash: data?.baseHash,
        force: !!data?.force,
        totalChunks,
        chunks: new Array(totalChunks),
        received: 0,
        bytes: 0,
        timer,
      })
      return { uploadId }
    },

    writeChunk(data) {
      const u = typeof data?.uploadId === 'string' ? uploads.get(data.uploadId) : null
      if (!u) throw makeError('upload session expired', 'ENOENT')
      const idx = Math.floor(Number(data?.index))
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= u.totalChunks) {
        throw makeError('invalid chunk index', 'EINVAL')
      }
      if (typeof data?.data !== 'string') throw makeError('chunk data required', 'EINVAL')
      const prevBytes = u.chunks[idx] !== undefined ? Buffer.byteLength(u.chunks[idx], 'utf8') : 0
      const nextBytes = u.bytes - prevBytes + Buffer.byteLength(data.data, 'utf8')
      if (nextBytes > MAX_FILE_BYTES) {
        clearUpload(data.uploadId)
        throw makeError('file too large (max 8 MB)', 'EFBIG')
      }
      if (u.chunks[idx] === undefined) u.received += 1
      u.chunks[idx] = data.data
      u.bytes = nextBytes
      return { ok: true, received: u.received }
    },

    async writeCommit(data) {
      const id = data?.uploadId
      const u = typeof id === 'string' ? uploads.get(id) : null
      if (!u) throw makeError('upload session expired', 'ENOENT')
      clearUpload(id)
      if (u.received !== u.totalChunks) {
        throw makeError(`incomplete upload: ${u.received}/${u.totalChunks} chunks`, 'EINVAL')
      }
      return performWrite(u.path, u.chunks.join(''), { baseHash: u.baseHash, force: u.force })
    },

    async createFile(data) {
      const root = resolveRoot(data?.root)
      const realRoot = await resolveRealRoot(root)
      const abs = resolveMdPath(root, data?.path)
      if (!holdsRoot(root, abs)) {
        throw makeError('cannot create file outside workspace root', 'EACCES')
      }
      const existing = await fsp.stat(abs).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
      if (existing) {
        if (!existing.isFile()) throw makeError(`not a file: ${abs}`, 'EINVAL')
        const existingReal = await fsp.realpath(abs).catch(() => null)
        if (!existingReal || !holdsRoot(realRoot, existingReal)) {
          throw makeError('cannot create file outside workspace root', 'EACCES')
        }
        return { path: abs, rel: relTo(root, abs), name: path.basename(abs), created: false }
      }
      const target = await resolveFileTarget(abs, true)
      if (!holdsRoot(realRoot, target)) {
        throw makeError('cannot create file outside workspace root', 'EACCES')
      }
      await fsp.mkdir(path.dirname(target), { recursive: true })
      let created = true
      try {
        await fsp.writeFile(target, '', { encoding: 'utf8', flag: 'wx' })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        const appeared = await fsp.stat(target).catch(() => null)
        if (!appeared?.isFile()) throw makeError(`path is not a file: ${target}`, 'EEXIST')
        created = false
      }
      return { path: abs, rel: relTo(root, abs), name: path.basename(abs), created }
    },

    async resolveLink(data) {
      const rootAbs = data?.root ? resolveRoot(data.root) : ''
      if (typeof data?.base !== 'string' || !data.base.trim()) {
        throw makeError('base file path required', 'EINVAL')
      }
      const rawPath = extractLocalHrefPath(data?.href)
      if (!rawPath) throw makeError('not a local file link', 'EINVAL')

      const baseAbs = path.resolve(expandHome(data.base.trim()))
      const expanded = expandHome(rawPath)
      const candidates = []
      if (path.isAbsolute(expanded)) {
        candidates.push(path.resolve(expanded))
        if (rootAbs && rawPath.startsWith('/') && !/^[A-Za-z]:/.test(rawPath)) {
          const rootRel = path.resolve(rootAbs, rawPath.replace(/^\/+/, ''))
          if (rootRel !== candidates[0]) candidates.push(rootRel)
        }
      } else {
        candidates.push(path.resolve(path.dirname(baseAbs), expanded))
      }

      const realRoot = rootAbs ? await resolveRealRoot(rootAbs) : ''
      for (const cand of candidates) {
        const st = await fsp.stat(cand).catch(() => null)
        if (!st) continue
        const realPath = await fsp.realpath(cand).catch(() => cand)
        const kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other'
        const isMarkdown = kind === 'file' && MD_EXT.has(path.extname(realPath).toLowerCase())
        const inRoot = realRoot ? holdsRoot(realRoot, realPath) : false
        return { exists: true, kind, path: cand, realPath, isMarkdown, inRoot }
      }

      let primary = candidates[0]
      let parentDir = path.dirname(primary)
      let parentExists = (await fsp.stat(parentDir).catch(() => null))?.isDirectory() === true
      if (!parentExists && candidates.length > 1) {
        const altParent = path.dirname(candidates[1])
        if ((await fsp.stat(altParent).catch(() => null))?.isDirectory() === true) {
          primary = candidates[1]
          parentDir = altParent
          parentExists = true
        }
      }
      return {
        exists: false,
        kind: 'missing',
        path: primary,
        parentDir,
        parentExists,
        isMarkdown: MD_EXT.has(path.extname(primary).toLowerCase()),
        inRoot: rootAbs ? holdsRoot(rootAbs, primary) : false,
      }
    },

    async revealPath(data) {
      const info = await handlers.resolveLink(data)
      if (info.exists && (info.kind === 'file' || info.kind === 'dir')) {
        await runRevealCommand(info.realPath, { isDir: info.kind === 'dir', platform, runner: revealRunner })
        return {
          ok: true,
          revealed: 'target',
          kind: info.kind,
          path: info.realPath,
          name: path.basename(info.realPath),
        }
      }
      if (info.parentExists) {
        const realParent = await fsp.realpath(info.parentDir).catch(() => info.parentDir)
        await runRevealCommand(realParent, { isDir: true, platform, runner: revealRunner })
        return {
          ok: true,
          revealed: 'parent',
          kind: 'dir',
          path: realParent,
          name: path.basename(realParent),
          missingPath: info.path,
        }
      }
      throw makeError(`not found: ${info.path}`, 'ENOENT')
    },

    async readAsset(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const base = resolveMdPath(root, data?.base)
      const rawSrc = String(data?.src || '').split(/[?#]/)[0]
      let decoded
      try {
        decoded = decodeURIComponent(rawSrc)
      } catch {
        throw makeError('invalid image path encoding', 'EINVAL')
      }
      if (!decoded) throw makeError('src required', 'EINVAL')
      const requested = path.resolve(path.dirname(base), decoded)
      if (!IMG_MIME[path.extname(requested).toLowerCase()]) throw makeError('not an image', 'EINVAL')
      const real = await fsp.realpath(requested).catch(() => null)
      if (!real) throw makeError('image not found', 'ENOENT')
      // Enforce workspace boundary (or base file's directory if base itself is outside root)
      const realBase = await fsp.realpath(base).catch(() => base)
      const realRoot = root ? await resolveRealRoot(root) : ''
      const boundary = realRoot && holdsRoot(realRoot, realBase) ? realRoot : path.dirname(realBase)
      if (!holdsRoot(boundary, real)) {
        throw makeError('image escapes workspace root', 'EACCES')
      }
      const ext = path.extname(real).toLowerCase()
      const mime = IMG_MIME[ext]
      if (!mime) throw makeError('not an image', 'EINVAL')
      const st = await fsp.stat(real).catch(() => null)
      if (!st?.isFile()) throw makeError('image not found', 'ENOENT')
      if (st.size > MAX_ASSET_BYTES) throw makeError('image too large (max 2.6 MB)', 'EFBIG')
      const buf = await fsp.readFile(real)
      return { mime, base64: buf.toString('base64') }
    },

    async watch(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveMdPath(root, data?.path)
      const real = await resolveFileTarget(abs, false)
      watchFile(abs, real)
      return { ok: true, path: abs }
    },

    unwatch(data) {
      if (typeof data?.path === 'string' && data.path) unwatchFile(path.resolve(expandHome(data.path)))
      return { ok: true }
    },

    pollEvents(data) {
      if (disposed) return { sessionId, cursor: seq, events: [], closing: true }
      const cursor = Math.max(0, Math.floor(Number(data?.cursor) || 0))
      const rawPaths = Array.isArray(data?.paths) ? data.paths.filter((p) => typeof p === 'string' && p) : []
      const pathSet = rawPaths.length ? new Set(rawPaths) : null
      const timeoutMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.floor(Number(data?.timeoutMs) || 25_000)))

      // Client cursor from an earlier backend instance (higher than our current seq):
      // return immediately so client detects sessionId change and catches up.
      if (cursor > seq) return { sessionId, cursor: seq, events: [] }

      const ready = collectEvents(cursor, pathSet)
      if (ready.length > 0) return { sessionId, cursor: seq, events: ready }

      return new Promise((resolve) => {
        if (waiters.size >= MAX_WAITERS) {
          const oldest = waiters.values().next().value
          waiters.delete(oldest)
          clearTimeout(oldest.timer)
          oldest.resolve({ sessionId, cursor: seq, events: [] })
        }
        const entry = {
          cursor,
          pathSet,
          resolve,
          timer: setTimeout(() => {
            waiters.delete(entry)
            resolve({ sessionId, cursor: seq, events: [] })
          }, timeoutMs),
        }
        entry.timer.unref?.()
        waiters.add(entry)
      })
    },
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const w of waiters) {
      clearTimeout(w.timer)
      w.resolve({ sessionId, cursor: seq, events: [], closing: true })
    }
    waiters.clear()
    for (const w of watchers.values()) {
      for (const entry of w.files.values()) clearTimeout(entry.timer)
      try {
        w.watcher.close()
      } catch {}
    }
    watchers.clear()
    watchedByOpened.clear()
    for (const id of [...uploads.keys()]) clearUpload(id)
    for (const id of [...readBuffers.keys()]) clearReadBuffer(id)
  }

  return { sessionId, handlers, dispose }
}

export function activate(t3x) {
  const core = createServerCore({
    version: t3x.version,
    lang: () => t3x.lang(),
    log: (...args) => t3x.log(...args),
  })
  for (const [name, fn] of Object.entries(core.handlers)) {
    t3x.handle(name, fn)
  }
  t3x.log('RightMD background service ready', { version: t3x.version, sessionId: core.sessionId })
  return () => {
    core.dispose()
    t3x.log('RightMD background service stopped')
  }
}
