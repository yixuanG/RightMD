// rea-md-editor local bridge.
// Listens on 127.0.0.1 only. Serves the built editor, reads/writes markdown files
// with conflict detection, pushes external changes over SSE, and keeps a queue of
// selection quotes that the Claude Code mod drains into the main prompt box.
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.resolve(HERE, '../web/dist')
const PORT = Number(process.env.MD_BRIDGE_PORT || 4517)
const HOST = '127.0.0.1'
let ROOT = path.resolve(process.env.MD_BRIDGE_ROOT || process.cwd())
const MD_EXT = new Set(['.md', '.markdown', '.mdx', '.txt'])
const SELF_WRITE_TTL = 15_000
const MAX_BYTES = 8 * 1024 * 1024
const KEEP_ALIVE = process.argv.includes('--keep-alive')

export const hashOf = (text) => crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16)

// ---------- session token ----------
// Every /api call must prove it came from this machine's user: the mod reads the
// token from a 0600 file and sends it as a header; the browser gets it once through
// the /?t=<token> link and keeps it as an HttpOnly, SameSite=Strict cookie.
const TOKEN = process.env.MD_BRIDGE_TOKEN || crypto.randomBytes(24).toString('base64url')
const COOKIE = `mdb_${PORT}`
export const tokenFile = (port = PORT, home = process.env.HOME || os.homedir()) =>
  path.join(home, '.claude', 'md-bridge', `token-${port}`)
function tokenOk(given) {
  const a = Buffer.from(String(given || ''))
  const b = Buffer.from(TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
function cookieToken(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))
  return m ? m[1] : ''
}
const authed = (req) => tokenOk(req.headers['x-md-bridge-token']) || tokenOk(cookieToken(req))
const sessionCookie = () => `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`
async function writeTokenFile() {
  const file = tokenFile()
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(tmp, `${TOKEN}\n`, { mode: 0o600 })
  await fsp.rename(tmp, file)
}

// ---------- state ----------
const state = {
  current: null, // absolute path of the file the mod asked to show
  recent: [], // absolute paths, newest first
  quotes: [], // pending selection quotes for the mod
  quoteSeq: 0,
  selfWrites: new Map(), // absPath -> [{hash, at}]
  lastHash: new Map(), // absPath -> hash last seen by any client
  previewArmUntil: 0, // one-time window for the Desktop Preview pane to receive the cookie
}
const sseClients = new Set() // {res, path|null}

function resolvePath(p) {
  if (!p || typeof p !== 'string') throw httpError(400, 'path required')
  const abs = path.resolve(ROOT, p.replace(/^~(?=$|\/)/, process.env.HOME || '~'))
  if (!MD_EXT.has(path.extname(abs).toLowerCase())) throw httpError(400, 'only markdown/text files')
  return abs
}
async function realpathForWrite(abs) {
  try {
    return await fsp.realpath(abs)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    const parent = path.dirname(abs)
    if (parent === abs) throw e
    // Resolve existing ancestors even when the surrounding directory was deleted.
    const target = path.join(await realpathForWrite(parent), path.basename(abs))
    const entry = await fsp.lstat(target).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (entry?.isSymbolicLink()) throw httpError(400, 'unresolved file symlink')
    return target
  }
}
async function resolveFilePath(abs, allowMissing = false) {
  const target = await (allowMissing ? realpathForWrite(abs) : fsp.realpath(abs))
  const ext = path.extname(target).toLowerCase()
  if (!MD_EXT.has(ext) || (ext === '.txt' && path.extname(abs).toLowerCase() !== '.txt')) {
    throw httpError(400, 'invalid markdown/text file target')
  }
  return target
}
function httpError(status, message, extra) {
  return Object.assign(new Error(message), { status, extra })
}
function rememberSelfWrite(abs, hash) {
  const now = Date.now()
  const list = (state.selfWrites.get(abs) || []).filter((w) => now - w.at < SELF_WRITE_TTL)
  list.push({ hash, at: now })
  state.selfWrites.set(abs, list.slice(-10))
}
function isSelfWrite(abs, hash) {
  const now = Date.now()
  return (state.selfWrites.get(abs) || []).some((w) => w.hash === hash && now - w.at < SELF_WRITE_TTL)
}
// Serialize bridge writes per path so two PUTs can't interleave check and swap.
const pathLocks = new Map() // absPath -> tail promise
function withPathLock(abs, fn) {
  const prev = pathLocks.get(abs) || Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => {})
  pathLocks.set(abs, tail)
  tail.then(() => pathLocks.get(abs) === tail && pathLocks.delete(abs))
  return run
}
function touchRecent(abs) {
  state.recent = [abs, ...state.recent.filter((p) => p !== abs)].slice(0, 20)
}
function rel(abs) {
  const r = path.relative(ROOT, abs)
  return r.startsWith('..') ? abs : r
}

async function readFile(abs) {
  const st = await fsp.stat(abs)
  if (st.size > MAX_BYTES) throw httpError(413, 'file too large')
  const content = await fsp.readFile(abs, 'utf8')
  return { content, hash: hashOf(content), mtimeMs: st.mtimeMs }
}

// ---------- file watching ----------
const watchers = new Map() // dir -> {watcher, files: Map(abs -> timer)}
function watchFile(abs) {
  const dir = path.dirname(abs)
  let w = watchers.get(dir)
  if (!w) {
    const files = new Map()
    let watcher
    try {
      watcher = fs.watch(dir, (_ev, name) => {
        if (!name) return
        const target = path.join(dir, name.toString())
        if (!files.has(target)) return
        clearTimeout(files.get(target))
        files.set(target, setTimeout(() => onFileMaybeChanged(target), 250))
      })
    } catch {
      return
    }
    w = { watcher, files }
    watchers.set(dir, w)
  }
  if (!w.files.has(abs)) w.files.set(abs, null)
}
async function onFileMaybeChanged(abs) {
  let info, target
  try {
    target = await resolveFilePath(abs)
    info = await readFile(target)
  } catch {
    broadcast({ type: 'file-removed', path: abs }, abs)
    return
  }
  if (state.lastHash.get(abs) === info.hash) return
  if (isSelfWrite(target, info.hash)) {
    state.lastHash.set(abs, info.hash)
    return
  }
  state.lastHash.set(abs, info.hash)
  broadcast({ type: 'file-changed', path: abs, ...info }, abs)
}

function broadcast(event, onlyPath) {
  const data = `data: ${JSON.stringify(event)}\n\n`
  for (const c of sseClients) {
    if (onlyPath && c.path && c.path !== onlyPath) continue
    c.res.write(data)
  }
}

// ---------- http helpers ----------
function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body)
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(isJson ? JSON.stringify(body) : body)
}
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX_BYTES) throw httpError(413, 'body too large')
    chunks.push(c)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    throw httpError(400, 'invalid json')
  }
}
// Guard against DNS rebinding and cross-site requests: the Host must be ours, and
// state-changing calls must carry a custom header (forces a CORS preflight we never answer).
function guard(req, mutating) {
  const host = (req.headers.host || '').toLowerCase()
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) throw httpError(403, 'bad host')
  if (mutating && req.headers['x-md-bridge'] !== '1') throw httpError(403, 'missing x-md-bridge header')
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
}
async function serveStatic(req, res, pathname, extraHeaders = {}) {
  let file = path.join(DIST, decodeURIComponent(pathname))
  const relative = path.relative(DIST, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return send(res, 403, 'forbidden')
  try {
    const st = await fsp.stat(file)
    if (st.isDirectory()) file = path.join(file, 'index.html')
  } catch {
    file = path.join(DIST, 'index.html')
  }
  try {
    const buf = await fsp.readFile(file)
    send(res, 200, buf, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', ...extraHeaders })
  } catch {
    send(res, 503, 'editor not built: run `npm run build`')
  }
}

async function listMarkdown(dir, depth = 0, out = []) {
  if (depth > 4 || out.length > 500) return out
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await listMarkdown(p, depth + 1, out)
    else if (MD_EXT.has(path.extname(e.name).toLowerCase()) && e.name.toLowerCase() !== 'license.txt') out.push(p)
  }
  return out
}

// ---------- routes ----------
async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`)
  const p = url.pathname
  // Asset error responses get the same headers as successful ones.
  if (p === '/api/asset') {
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    res.setHeader('x-content-type-options', 'nosniff')
  }
  const isApi = p.startsWith('/api/')
  const mutating = isApi && req.method !== 'GET' && req.method !== 'HEAD'
  guard(req, mutating)
  if (!isApi) {
    // /?t=<token>: trade the link's token for a cookie, then drop it from the address bar
    const t = url.searchParams.get('t')
    if (t !== null) {
      if (!tokenOk(t)) return send(res, 401, '编辑器链接已失效：在 Claude Code 的 md-bridge 面板里重新打开')
      url.searchParams.delete('t')
      return send(res, 302, '', {
        location: url.pathname + url.search,
        'set-cookie': sessionCookie(),
      })
    }
    const site = req.headers['sec-fetch-site']
    if (
      p === '/' &&
      !authed(req) &&
      state.previewArmUntil > Date.now() &&
      req.headers['sec-fetch-dest'] === 'document' &&
      (site === 'none' || site === 'same-origin')
    ) {
      state.previewArmUntil = 0
      return serveStatic(req, res, p, { 'set-cookie': sessionCookie() })
    }
    return serveStatic(req, res, p)
  }
  if (p === '/api/preview-claim' && req.method === 'GET') {
    if (authed(req)) return send(res, 204, '')
    if (state.previewArmUntil > Date.now() && req.headers['sec-fetch-site'] === 'same-origin') {
      state.previewArmUntil = 0
      return send(res, 204, '', { 'set-cookie': sessionCookie() })
    }
    throw httpError(401, 'session token required')
  }
  if (!authed(req)) throw httpError(401, 'session token required')

  if (p === '/api/preview-arm' && req.method === 'POST') {
    state.previewArmUntil = Date.now() + 15_000
    return send(res, 200, { ok: true })
  }

  if (p === '/api/health') return send(res, 200, { ok: true, root: ROOT, pid: process.pid, quotes: state.quotes.length })

  if (p === '/api/state' && req.method === 'GET') {
    return send(res, 200, {
      root: ROOT,
      current: state.current,
      currentRel: state.current && rel(state.current),
      recent: state.recent.map((a) => ({ path: a, rel: rel(a), name: path.basename(a) })),
    })
  }

  if (p === '/api/root' && req.method === 'POST') {
    const body = await readBody(req)
    const dir = path.resolve(String(body.root || ''))
    const st = await fsp.stat(dir).catch(() => null)
    if (!st?.isDirectory()) throw httpError(400, 'not a directory')
    ROOT = dir
    broadcast({ type: 'root', root: ROOT })
    return send(res, 200, { root: ROOT })
  }

  if (p === '/api/current' && req.method === 'POST') {
    const body = await readBody(req)
    const abs = resolvePath(body.path)
    const exists = await fsp.stat(abs).then((s) => s.isFile()).catch(() => false)
    if (!exists) {
      if (!body.create) throw httpError(404, `not found: ${abs}`)
      await fsp.mkdir(path.dirname(abs), { recursive: true })
      await fsp.writeFile(abs, '', 'utf8')
    }
    state.current = abs
    touchRecent(abs)
    broadcast({ type: 'open', path: abs, rel: rel(abs) })
    return send(res, 200, { path: abs, rel: rel(abs) })
  }

  if (p === '/api/files' && req.method === 'GET') {
    const files = await listMarkdown(ROOT)
    return send(res, 200, { root: ROOT, files: files.map((a) => ({ path: a, rel: rel(a), name: path.basename(a) })) })
  }

  if (p === '/api/file' && req.method === 'GET') {
    const abs = resolvePath(url.searchParams.get('path'))
    const info = await resolveFilePath(abs).then(readFile).catch((e) => {
      throw e.status ? e : httpError(404, `not found: ${abs}`)
    })
    state.lastHash.set(abs, info.hash)
    touchRecent(abs)
    watchFile(abs)
    return send(res, 200, { path: abs, rel: rel(abs), name: path.basename(abs), ...info })
  }

  if (p === '/api/file' && req.method === 'PUT') {
    const body = await readBody(req)
    const requested = resolvePath(body.path)
    if (typeof body.content !== 'string') throw httpError(400, 'content required')
    const abs = await resolveFilePath(requested, true)
    return withPathLock(abs, async () => {
      const newHash = hashOf(body.content)
      // Only a missing file counts as absent; any other read error aborts the write.
      const readDisk = () => readFile(abs).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
      const conflict = (disk) => {
        if (body.force || !body.baseHash) return null
        if (!disk) return { error: 'conflict', missing: true, diskContent: '', diskHash: null }
        if (disk.hash !== body.baseHash) return { error: 'conflict', diskContent: disk.content, diskHash: disk.hash }
        return null
      }
      const disk = await readDisk()
      if (disk && disk.hash === newHash) return send(res, 200, { hash: newHash, unchanged: true })
      const c1 = conflict(disk)
      if (c1) return send(res, 409, c1)
      const tmp = `${abs}.md-bridge-${process.pid}-${crypto.randomUUID()}.tmp`
      await fsp.writeFile(tmp, body.content, { encoding: 'utf8', flag: 'wx' })
      try {
        // Re-check right before the swap to shrink the window for an external write.
        const c2 = conflict(await readDisk())
        if (c2) {
          await fsp.rm(tmp, { force: true })
          return send(res, 409, c2)
        }
        rememberSelfWrite(abs, newHash)
        await fsp.rename(tmp, abs)
      } catch (e) {
        await fsp.rm(tmp, { force: true })
        throw e
      }
      state.lastHash.set(requested, newHash)
      watchFile(requested)
      return send(res, 200, { hash: newHash })
    })
  }

  if (p === '/api/events' && req.method === 'GET') {
    const only = url.searchParams.get('path')
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    res.write(`data: ${JSON.stringify({ type: 'hello', current: state.current })}\n\n`)
    const client = { res, path: only ? resolvePath(only) : null }
    sseClients.add(client)
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
    req.on('close', () => {
      clearInterval(ping)
      sseClients.delete(client)
    })
    return
  }

  if (p === '/api/quote' && req.method === 'POST') {
    const body = await readBody(req)
    if (typeof body.text !== 'string' || !body.text.trim()) throw httpError(400, 'text required')
    const q = {
      id: ++state.quoteSeq,
      at: Date.now(),
      source: body.source ? rel(resolvePath(body.source)) : 'untitled.md',
      text: body.text,
      prompt: typeof body.prompt === 'string' ? body.prompt : '',
      lines: typeof body.lines === 'string' ? body.lines : undefined,
      heading: typeof body.heading === 'string' ? body.heading : undefined,
      mode: body.mode === 'send' ? 'send' : 'insert',
    }
    state.quotes.push(q)
    state.quotes = state.quotes.slice(-50)
    broadcast({ type: 'quote-queued', id: q.id })
    return send(res, 200, { id: q.id, queued: state.quotes.length })
  }

  if (p === '/api/quotes' && req.method === 'GET') {
    state.lastPollAt = Date.now()
    state.pollCount = (state.pollCount || 0) + 1
    state.pollFrom = url.searchParams.get('mod') || 'unknown'
    return send(res, 200, { quotes: state.quotes })
  }

  // the mod reports what happened when it tried to deliver a quote
  if (p === '/api/mod-report' && req.method === 'POST') {
    const body = await readBody(req)
    state.modReports = [...(state.modReports || []), { at: Date.now(), ...body }].slice(-20)
    return send(res, 200, { ok: true })
  }
  if (p === '/api/mod-report' && req.method === 'GET') return send(res, 200, { reports: state.modReports || [], lastPollAt: state.lastPollAt ?? null, pollCount: state.pollCount || 0, pollFrom: state.pollFrom ?? null })

  if (p === '/api/quotes/ack' && req.method === 'POST') {
    const body = await readBody(req)
    const ids = new Set(Array.isArray(body.ids) ? body.ids : [])
    state.quotes = state.quotes.filter((q) => !ids.has(q.id))
    broadcast({ type: 'quote-delivered', ids: [...ids] })
    return send(res, 200, { remaining: state.quotes.length })
  }

  if (p === '/api/asset' && req.method === 'GET') {
    const base = resolvePath(url.searchParams.get('base'))
    const src = decodeURIComponent(String(url.searchParams.get('src') || '').split(/[?#]/)[0])
    const requested = path.resolve(path.dirname(base), src)
    const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.avif': 'image/avif' }
    if (!IMG[path.extname(requested).toLowerCase()]) throw httpError(400, 'not an image')
    const abs = await fsp.realpath(requested).catch(() => null)
    if (!abs) throw httpError(404, 'image not found')
    const ext = path.extname(abs).toLowerCase()
    if (!IMG[ext]) throw httpError(400, 'not an image')
    const buf = await fsp.readFile(abs).catch(() => null)
    if (!buf) throw httpError(404, 'image not found')
    if (ext === '.svg') res.setHeader('content-disposition', 'inline')
    return send(res, 200, buf, { 'content-type': IMG[ext], 'cache-control': 'max-age=60' })
  }

  if (p === '/api/noop') return send(res, 204, '')

  if (p === '/api/locate' && req.method === 'POST') {
    const body = await readBody(req)
    const abs = resolvePath(body.path)
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text && !body.lines) throw httpError(400, 'text or lines required')
    if (body.lines != null && !/^\d+(-\d+)?$/.test(String(body.lines))) throw httpError(400, 'lines must look like 12 or 12-14')
    const isFile = await fsp.stat(abs).then((s) => s.isFile()).catch(() => false)
    if (!isFile) throw httpError(404, `not found: ${rel(abs)}`)
    if (state.current !== abs) {
      state.current = abs
      touchRecent(abs)
      broadcast({ type: 'open', path: abs, rel: rel(abs) })
    }
    broadcast({ type: 'locate', path: abs, text: String(body.text || ''), lines: body.lines })
    return send(res, 200, { ok: true })
  }

  throw httpError(404, 'no such route')
}

async function attachExisting() {
  const tok = (await fsp.readFile(tokenFile(), 'utf8').catch(() => '')).trim()
  if (tok) {
    const headers = { 'content-type': 'application/json', 'x-md-bridge': '1', 'x-md-bridge-token': tok }
    await fetch(`http://${HOST}:${PORT}/api/root`, { method: 'POST', headers, body: JSON.stringify({ root: ROOT }) }).catch(() => {})
    await fetch(`http://${HOST}:${PORT}/api/preview-arm`, { method: 'POST', headers, body: '{}' }).catch(() => {})
  }
  console.log(`MD_BRIDGE_ATTACHED http://${HOST}:${PORT} root=${ROOT}`)
  const timer = setInterval(async () => {
    const alive = await fetch(`http://${HOST}:${PORT}/`).then((r) => r.status < 500, () => false)
    if (!alive) {
      clearInterval(timer)
      start()
    }
  }, 3000)
}

async function readRawBody(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX_BYTES) throw httpError(413, 'body too large')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

// When Desktop Preview starts `md-editor` while the mod already owns 4517, Preview
// assigns a free `process.env.PORT` (e.g. 4518). Serve the editor there with its own
// strict session cookie and relay authenticated /api + SSE calls to the 4517 bridge.
function startRelay(relayPort) {
  const relayCookie = `mdb_${relayPort}`
  const relayToken = crypto.randomBytes(24).toString('base64url')
  const makeCookie = () => `${relayCookie}=${relayToken}; Path=/; HttpOnly; SameSite=Strict`
  let armUntil = Date.now() + 15_000
  let bridgeTok = ''
  const loadBridgeTok = async () => {
    bridgeTok = (await fsp.readFile(tokenFile(), 'utf8').catch(() => '')).trim()
    return bridgeTok
  }
  const relayAuthed = (req) => {
    const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${relayCookie}=([^;]+)`))
    const a = Buffer.from(m ? m[1] : '')
    const b = Buffer.from(relayToken)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }
  const forward = async (req, res) => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readRawBody(req)
    const once = (tok) =>
      new Promise((resolve, reject) => {
        const headers = { host: `${HOST}:${PORT}`, 'x-md-bridge-token': tok }
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
        if (req.headers['x-md-bridge']) headers['x-md-bridge'] = req.headers['x-md-bridge']
        if (body.length) headers['content-length'] = String(body.length)
        const up = http.request({ host: HOST, port: PORT, method: req.method, path: req.url, headers }, (upRes) => resolve({ up, upRes }))
        up.on('error', reject)
        up.end(body)
      })
    let { up, upRes } = await once(bridgeTok || (await loadBridgeTok()))
    if (upRes.statusCode === 401) {
      upRes.resume()
      ;({ up, upRes } = await once(await loadBridgeTok()))
    }
    const outHeaders = { ...upRes.headers }
    delete outHeaders['set-cookie']
    res.writeHead(upRes.statusCode || 502, outHeaders)
    upRes.pipe(res)
    req.on('close', () => up.destroy())
  }
  const relay = http.createServer((req, res) => {
    ;(async () => {
      const url = new URL(req.url, `http://${HOST}:${relayPort}`)
      const p = url.pathname
      const isApi = p.startsWith('/api/')
      const mutating = isApi && req.method !== 'GET' && req.method !== 'HEAD'
      const host = (req.headers.host || '').toLowerCase()
      if (host !== `127.0.0.1:${relayPort}` && host !== `localhost:${relayPort}`) throw httpError(403, 'bad host')
      if (mutating && req.headers['x-md-bridge'] !== '1') throw httpError(403, 'missing x-md-bridge header')
      if (!isApi) {
        const site = req.headers['sec-fetch-site']
        if (p === '/' && !relayAuthed(req) && armUntil > Date.now() && req.headers['sec-fetch-dest'] === 'document' && (site === 'none' || site === 'same-origin')) {
          armUntil = 0
          return serveStatic(req, res, p, { 'set-cookie': makeCookie() })
        }
        return serveStatic(req, res, p)
      }
      if (p === '/api/preview-claim' && req.method === 'GET') {
        if (relayAuthed(req)) return send(res, 204, '')
        if (armUntil > Date.now() && req.headers['sec-fetch-site'] === 'same-origin') {
          armUntil = 0
          return send(res, 204, '', { 'set-cookie': makeCookie() })
        }
        throw httpError(401, 'session token required')
      }
      if (!relayAuthed(req)) throw httpError(401, 'session token required')
      await forward(req, res)
    })().catch((e) => {
      if (!res.headersSent) send(res, e.status || 502, { error: e.message })
      else res.end()
    })
  })
  relay.listen(relayPort, HOST, async () => {
    const tok = await loadBridgeTok()
    if (tok) {
      await fetch(`http://${HOST}:${PORT}/api/root`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-md-bridge': '1', 'x-md-bridge-token': tok },
        body: JSON.stringify({ root: ROOT }),
      }).catch(() => {})
    }
    console.log(`MD_BRIDGE_RELAY http://${HOST}:${relayPort} -> http://${HOST}:${PORT} root=${ROOT}`)
  })
  return relay
}

export function start() {
  const assignedPort = Number(process.env.PORT || 0)
  if (KEEP_ALIVE && assignedPort && assignedPort !== PORT) return startRelay(assignedPort)
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) send(res, e.status || 500, { error: e.message, ...(e.extra || {}) })
      else res.end()
    })
  })
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      if (KEEP_ALIVE) {
        void attachExisting()
        return
      }
      console.log(`MD_BRIDGE_ALREADY_RUNNING http://${HOST}:${PORT}`)
      process.exit(0)
    }
    throw e
  })
  server.listen(PORT, HOST, () => {
    if (KEEP_ALIVE) state.previewArmUntil = Date.now() + 15_000
    // only the server that owns the port writes the token file
    writeTokenFile().then(
      () => console.log(`MD_BRIDGE_READY http://${HOST}:${PORT} root=${ROOT}`),
      (e) => {
        console.error(`MD_BRIDGE_TOKEN_FAILED ${e.message}`)
        process.exit(1)
      },
    )
  })
  return server
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start()
