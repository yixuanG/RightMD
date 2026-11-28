// In-memory state of one bridge process. Nothing here touches the network;
// routes, watchers and the relay all mutate this module.
import path from 'node:path'

import { ROOT, SELF_WRITE_TTL } from './config.mjs'

export const state = {
  root: ROOT,
  current: null, // absolute path of the file the editor shows
  recent: [], // absolute paths, newest first
  quotes: [], // pending selection quotes for the mod
  quoteSeq: 0,
  selfWrites: new Map(), // absPath -> [{hash, at}]
  lastHash: new Map(), // absPath -> hash last seen by any client
  previewArmUntil: 0, // one-time window for the Desktop Preview pane to receive the cookie
  modReports: [],
  lastPollAt: null,
  pollCount: 0,
  pollFrom: null,
}

export const sseClients = new Set() // {res, path|null}

export const getRoot = () => state.root
export const setRoot = (dir) => {
  state.root = dir
}

// Relative to the workspace root; absolute when outside it.
export function rel(abs) {
  const r = path.relative(state.root, abs)
  return r.startsWith('..') ? abs : r
}

export function touchRecent(abs) {
  state.recent = [abs, ...state.recent.filter((p) => p !== abs)].slice(0, 20)
}

export function rememberSelfWrite(abs, hash) {
  const now = Date.now()
  const list = (state.selfWrites.get(abs) || []).filter((w) => now - w.at < SELF_WRITE_TTL)
  list.push({ hash, at: now })
  state.selfWrites.set(abs, list.slice(-10))
}

export function isSelfWrite(abs, hash) {
  const now = Date.now()
  return (state.selfWrites.get(abs) || []).some((w) => w.hash === hash && now - w.at < SELF_WRITE_TTL)
}

// Serialize bridge writes per path so two PUTs cannot interleave check and swap.
const pathLocks = new Map() // absPath -> tail promise
export function withPathLock(abs, fn) {
  const prev = pathLocks.get(abs) || Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => {})
  pathLocks.set(abs, tail)
  tail.then(() => pathLocks.get(abs) === tail && pathLocks.delete(abs))
  return run
}

export function enqueueQuote(quote) {
  const q = { id: ++state.quoteSeq, at: Date.now(), ...quote }
  state.quotes.push(q)
  state.quotes = state.quotes.slice(-50)
  return q
}

export function ackQuotes(ids) {
  state.quotes = state.quotes.filter((q) => !ids.has(q.id))
}

export function recordReport(body) {
  state.modReports = [...state.modReports, { at: Date.now(), ...body }].slice(-20)
}
