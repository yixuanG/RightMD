// In-memory state of one bridge process. Nothing here touches the network;
// routes, watchers and the relay all mutate this module.
import path from 'node:path'

import { COMPOSER_POLL_TTL, QUOTE_LIMIT, QUOTE_TTL, ROOT, SELF_WRITE_TTL } from './config.mjs'
import { holdsRoot } from './workspace.mjs'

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
  lastComposerPollAt: null,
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

export function forgetSelfWrites(abs) {
  state.selfWrites.delete(abs)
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

const quoteHistory = new Map() // ref -> { quote, pending }
// Every reference handed out by this bridge. A reference is never given to a second
// passage, even after its quote left the history: a pasted old reference must come back
// as "not found", not as some other text at the same lines.
const usedRefs = new Set()
const USED_REFS_LIMIT = 5000

function pruneQuoteHistory(now = Date.now()) {
  for (const [ref, { quote }] of quoteHistory) {
    if (now - quote.at >= QUOTE_TTL) quoteHistory.delete(ref)
  }
}

export function enqueueQuote(quote) {
  const now = Date.now()
  pruneQuoteHistory(now)
  const base = quote.lines ? `${quote.source}:${quote.lines}` : quote.source
  let ref = `‹${base}›`
  for (let n = 2; usedRefs.has(ref); n++) ref = `‹${base} #${n}›`
  usedRefs.add(ref)
  if (usedRefs.size > USED_REFS_LIMIT) usedRefs.delete(usedRefs.values().next().value)
  const q = { id: ++state.quoteSeq, at: now, ...quote, root: getRoot(), ref }
  quoteHistory.set(ref, { quote: q, pending: true })
  if (quoteHistory.size > QUOTE_LIMIT) quoteHistory.delete(quoteHistory.keys().next().value)
  if (q.mode !== 'clipboard') state.quotes = [...state.quotes, q].slice(-QUOTE_LIMIT)
  return q
}

export function quoteByRef(ref, root) {
  pruneQuoteHistory()
  const entry = quoteHistory.get(ref)
  if (entry && holdsRoot(root, entry.quote.root)) return entry.quote
}

export function pendingQuotes(root, { take = false } = {}) {
  pruneQuoteHistory()
  const quotes = []
  for (const entry of quoteHistory.values()) {
    if (!entry.pending || !holdsRoot(root, entry.quote.root)) continue
    quotes.push(entry.quote)
    if (take) entry.pending = false
  }
  return quotes
}

export function ackQuotes(ids) {
  state.quotes = state.quotes.filter((q) => !ids.has(q.id))
  for (const entry of quoteHistory.values()) {
    if (ids.has(entry.quote.id) && entry.quote.mode !== 'clipboard') entry.pending = false
  }
}

export const composerActive = () =>
  state.lastComposerPollAt !== null && Date.now() - state.lastComposerPollAt < COMPOSER_POLL_TTL

export function recordReport(body) {
  state.modReports = [...state.modReports, { at: Date.now(), ...body }].slice(-20)
}
