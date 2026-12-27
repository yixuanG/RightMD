// Transport over t3code-extensions host.server.call <-> t3x.handle.
// Handles chunked writes (>160 KB JSON request limit), chunked reads (>2.4 MB),
// long-poll fs.watch events with backend-restart resync, and blob URL cleanup.

const WRITE_CHUNK_BYTES = 150_000 // safely below t3x 256 KB UTF-8 JSON limit
const READ_CHUNK_CHARS = 900_000
const POLL_TIMEOUT_MS = 28_000 // safely below t3x 50 s RPC timeout

const utf8Bytes = (str) => new TextEncoder().encode(str).length

export function splitUtf8Chunks(text, maxBytes = WRITE_CHUNK_BYTES) {
  if (utf8Bytes(text) <= maxBytes) return [text]
  const chunks = []
  let start = 0
  // Conservative char step (at most 4 UTF-8 bytes per code unit -> step <= maxBytes/3)
  const approxStep = Math.max(4096, Math.floor(maxBytes / 3))
  while (start < text.length) {
    let end = Math.min(text.length, start + approxStep)
    // Avoid splitting a UTF-16 surrogate pair
    if (end < text.length) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    while (end > start + 1 && utf8Bytes(text.slice(start, end)) > maxBytes) {
      end = start + Math.floor((end - start) * 0.75)
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

function base64ToBlob(base64, mime) {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

export function createTransport(host) {
  let alive = true
  let sessionId = null
  let cursor = 0
  let polling = false
  let pollAbort = 0
  const watchedPaths = new Set()
  const listeners = new Set()
  const blobUrls = new Map() // cacheKey -> blobUrl

  async function call(name, data) {
    if (!alive) throw new Error('RightMD extension disposed')
    if (!host.server?.call) throw new Error('Background server unavailable')
    return host.server.call(name, data)
  }

  async function ping() {
    const res = await call('ping', null)
    if (res?.sessionId) sessionId = res.sessionId
    return res
  }

  async function listFiles(root) {
    return call('listFiles', { root })
  }

  async function readFile(root, filePath) {
    const res = await call('readFile', { root, path: filePath })
    if (!res.chunked) return res
    let content = ''
    let offset = 0
    while (true) {
      const part = await call('readChunk', { readId: res.readId, offset, length: READ_CHUNK_CHARS })
      content += part.chunk
      offset += part.chunk.length
      if (part.done) break
    }
    const { chunked: _c, readId: _r, totalChars: _t, ...rest } = res
    return { ...rest, content }
  }

  async function writeFile(root, filePath, content, { baseHash, force = false } = {}) {
    const payload = { root, path: filePath, content, baseHash, force }
    if (utf8Bytes(JSON.stringify(payload)) <= WRITE_CHUNK_BYTES) {
      return call('writeFile', payload)
    }
    const chunks = splitUtf8Chunks(content, WRITE_CHUNK_BYTES)
    const { uploadId } = await call('writeBegin', {
      root,
      path: filePath,
      baseHash,
      force,
      totalChunks: chunks.length,
    })
    for (let i = 0; i < chunks.length; i++) {
      await call('writeChunk', { uploadId, index: i, data: chunks[i] })
    }
    return call('writeCommit', { uploadId })
  }

  async function createFile(root, filePath) {
    return call('createFile', { root, path: filePath })
  }

  async function resolveLink(root, base, href) {
    return call('resolveLink', { root, base, href })
  }

  async function revealPath(root, base, href) {
    return call('revealPath', { root, base, href })
  }

  async function readAssetUrl(root, base, src) {
    const key = `${base}\0${src}`
    if (blobUrls.has(key)) return blobUrls.get(key)
    const res = await call('readAsset', { root, base, src })
    if (!alive) return ''
    const url = URL.createObjectURL(base64ToBlob(res.base64, res.mime))
    // Cap blob cache size to keep memory bounded
    if (blobUrls.size >= 64) {
      const oldestKey = blobUrls.keys().next().value
      URL.revokeObjectURL(blobUrls.get(oldestKey))
      blobUrls.delete(oldestKey)
    }
    blobUrls.set(key, url)
    return url
  }

  function revokeAssets() {
    for (const url of blobUrls.values()) {
      try {
        URL.revokeObjectURL(url)
      } catch {}
    }
    blobUrls.clear()
  }

  function setWatchedPaths(paths) {
    const next = new Set(paths.filter(Boolean))
    for (const p of watchedPaths) {
      if (!next.has(p)) {
        watchedPaths.delete(p)
        void call('unwatch', { path: p }).catch(() => {})
      }
    }
    for (const p of next) {
      if (!watchedPaths.has(p)) {
        watchedPaths.add(p)
        void call('watch', { path: p }).catch(() => {})
      }
    }
    if (watchedPaths.size > 0 && !polling) startPolling()
  }

  function onEvent(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function emit(ev) {
    for (const fn of [...listeners]) {
      try {
        fn(ev)
      } catch (err) {
        console.error('[rightmd] event listener error', err)
      }
    }
  }

  function startPolling() {
    if (polling || !alive) return
    polling = true
    const gen = ++pollAbort
    void (async () => {
      let backoff = 500
      while (alive && polling && gen === pollAbort) {
        if (watchedPaths.size === 0) {
          polling = false
          return
        }
        try {
          const res = await call('pollEvents', {
            cursor,
            timeoutMs: POLL_TIMEOUT_MS,
          })
          if (!alive || gen !== pollAbort) return
          backoff = 500
          if (res?.closing) {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          if (res?.sessionId && sessionId && res.sessionId !== sessionId) {
            sessionId = res.sessionId
            cursor = res.cursor ?? 0
            // Backend restarted: re-watch active files and tell editor to catch up
            for (const p of watchedPaths) void call('watch', { path: p }).catch(() => {})
            emit({ type: 'resync' })
            continue
          }
          if (res?.sessionId) sessionId = res.sessionId
          if (typeof res?.cursor === 'number') cursor = res.cursor
          if (Array.isArray(res?.events)) {
            for (const ev of res.events) emit(ev)
          }
        } catch {
          if (!alive || gen !== pollAbort) return
          await new Promise((r) => setTimeout(r, backoff))
          backoff = Math.min(backoff * 2, 8000)
        }
      }
      polling = false
    })()
  }

  function dispose() {
    alive = false
    polling = false
    pollAbort += 1
    listeners.clear()
    for (const p of watchedPaths) void host.server?.call?.('unwatch', { path: p }).catch(() => {})
    watchedPaths.clear()
    revokeAssets()
  }

  return {
    ping,
    listFiles,
    readFile,
    writeFile,
    createFile,
    resolveLink,
    revealPath,
    readAssetUrl,
    revokeAssets,
    setWatchedPaths,
    onEvent,
    dispose,
  }
}
