// External-change detection.
// One fs.watch per directory; a debounce per file; every change is compared with
// the hash we last saw, and our own writes are ignored so they do not echo back.
import fs from 'node:fs'
import path from 'node:path'

import { isSelfWrite, sseClients, state } from './store.mjs'
import { readFile } from './files.mjs'
import { resolveFilePath } from './paths.mjs'

const watchers = new Map() // dir -> {watcher, files: Map(abs -> timer)}

export function watchFile(abs) {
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

export function broadcast(event, onlyPath) {
  const data = `data: ${JSON.stringify(event)}\n\n`
  for (const c of sseClients) {
    if (onlyPath && c.path && c.path !== onlyPath) continue
    c.res.write(data)
  }
}
