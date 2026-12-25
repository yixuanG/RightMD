// Session-only, proportional Markdown table column resizing shared by standalone
// RightMD (web/src/editor.js) and the T3 Code RightMD extension
// (t3code/src/web/editor-panel.js).
//
// Design invariants:
// - Never mutates ProseMirror doc attrs or Markdown output (zero undo pollution,
//   zero dirty-state / autosave churn, Preserver stays 100% byte-exact).
// - Injects `<colgroup data-rightmd-colgroup="true">` into Crepe's `<table class="children">`
//   BEFORE `<tbody class="content-dom">`, outside ProseMirror's contentDOM so
//   TableNodeView.ignoreMutation ignores it and Vue never touches it.
// - Untouched tables stay untouched (no `<colgroup>` injected).
// - Tracks table identity through ProseMirror `tr.mapping` on local edits (so
//   widths never jump onto untouched tables or vanish when editing blank/duplicate
//   headers), maps local column add/delete via header-cell positions, retains
//   snapshots & dormant entries for exact `Cmd+Z` restoration without stealing
//   surviving tables, and uses header + body-content matching for full `replaceAll`
//   external refreshes.
// - Reuses Crepe's internal `y-line-drag-handle` below its top `.add-button` (`+`):
//   drag to pair-resize adjacent columns (total stays 100%), Esc cancels,
//   double-click resets the table back to default equal widths.
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'

export const MIN_COL_WIDTH_PX = 48
export const MIN_STORED_RATIO = 0.02
export const MAX_DORMANT_ENTRIES = 32
export const MAX_SNAPSHOTS_PER_TABLE = 8
export const DRAG_THRESHOLD_PX = 2
export const RATIO_EPSILON = 1e-4
export const COLGROUP_ATTR = 'data-rightmd-colgroup'
export const CUSTOM_WIDTHS_ATTR = 'data-rmd-custom-widths'

export const tableWidthsPluginKey = new PluginKey('rightmd-table-widths')

let nextTableUid = 1
const nodeSnapshotCache = new WeakMap()

function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
}

export function normalizeHeaderText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Fast deterministic FNV-1a 32-bit hash for table header/body fingerprints.
function fnv1a(str) {
  let hash = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function hashHeaders(headers) {
  const joined = (Array.isArray(headers) ? headers : []).map(normalizeHeaderText).join('\u001f')
  return fnv1a(joined)
}

export function extractTableHeaders(tableNode) {
  const firstRow = tableNode?.firstChild
  if (!firstRow) return []
  const headers = []
  firstRow.forEach((cell) => {
    headers.push(normalizeHeaderText(cell.textContent))
  })
  return headers
}

function getCachedNodeData(tableNode) {
  if (tableNode && typeof tableNode === 'object') {
    const cached = nodeSnapshotCache.get(tableNode)
    if (cached) return cached
  }

  const headers = []
  const bodyRows = []
  const bodyCells = new Set()
  const colColumns = []

  if (tableNode && typeof tableNode.forEach === 'function') {
    let rowIdx = 0
    tableNode.forEach((row) => {
      const cells = []
      if (typeof row.forEach === 'function') {
        row.forEach((cell, _off, colIdx) => {
          const txt = normalizeHeaderText(cell.textContent)
          cells.push(txt)
          if (!colColumns[colIdx]) colColumns[colIdx] = []
          colColumns[colIdx].push(txt)
        })
      }
      if (rowIdx === 0) {
        headers.push(...cells)
      } else {
        bodyRows.push(cells.join('\u001f'))
        for (const c of cells) if (c) bodyCells.add(c)
      }
      rowIdx++
    })
  } else {
    headers.push(...extractTableHeaders(tableNode))
  }

  const headerHash = hashHeaders(headers)
  const bodyHash = fnv1a(bodyRows.join('\u001e'))
  const colSignatures = headers.map((_, c) => fnv1a((colColumns[c] || []).join('\u001e')))

  const data = {
    nodeSize: tableNode?.nodeSize || 0,
    headers,
    headerHash,
    colCount: headers.length,
    bodyRows,
    bodyHash,
    fullHash: `${headerHash}:${bodyHash}`,
    bodyCells,
    colSignatures,
  }
  if (tableNode && typeof tableNode === 'object') {
    nodeSnapshotCache.set(tableNode, data)
  }
  return data
}

export function extractTableSnapshot(tableNode, pos = 0, tableIndex = 0) {
  const data = getCachedNodeData(tableNode)
  return {
    pos,
    end: pos + data.nodeSize,
    tableIndex,
    headers: data.headers,
    headerHash: data.headerHash,
    colCount: data.colCount,
    bodyRows: data.bodyRows,
    bodyHash: data.bodyHash,
    fullHash: data.fullHash,
    bodyCells: data.bodyCells,
    colSignatures: data.colSignatures,
  }
}

export function collectDocTables(doc) {
  const tables = []
  if (!doc || typeof doc.descendants !== 'function') return tables
  doc.descendants((node, pos) => {
    if (node.type?.name === 'table') {
      tables.push(extractTableSnapshot(node, pos, tables.length))
      return false
    }
    return true
  })
  return tables
}

export function sanitizeRatios(ratios, colCount) {
  if (!Array.isArray(ratios) || !Number.isInteger(colCount) || colCount < 2) return null
  if (ratios.length !== colCount) return null
  const minFloor = Math.min(MIN_STORED_RATIO, 0.5 / colCount)
  const cleaned = []
  let sum = 0
  for (let i = 0; i < colCount; i++) {
    const v = Number(ratios[i])
    if (!Number.isFinite(v) || v <= 0) return null
    const clamped = Math.max(minFloor, v)
    cleaned.push(clamped)
    sum += clamped
  }
  if (!Number.isFinite(sum) || sum <= 0) return null
  return cleaned.map((v) => v / sum)
}

export function equalRatios(colCount) {
  if (!Number.isInteger(colCount) || colCount < 1) return []
  const share = 1 / colCount
  return Array.from({ length: colCount }, () => share)
}

export function ratiosDiffer(a, b, eps = RATIO_EPSILON) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return true
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > eps) return true
  }
  return false
}

export function formatRatioPercent(ratio) {
  const pct = Math.max(0, Number(ratio) * 100)
  return `${(Math.round(pct * 10000) / 10000).toFixed(4)}%`
}

// Pair-resize adjacent columns `dividerIndex` and `dividerIndex + 1`, keeping total
// width at 100% and enforcing a pixel minimum width (safely scaled down if the
// container is narrower than `colCount * minColPx`).
export function resizeColumnPair(ratios, dividerIndex, deltaPx, tableWidthPx, minColPx = MIN_COL_WIDTH_PX) {
  if (!Array.isArray(ratios) || ratios.length < 2) return null
  if (!Number.isInteger(dividerIndex) || dividerIndex < 0 || dividerIndex >= ratios.length - 1) return null
  if (!Number.isFinite(deltaPx) || !Number.isFinite(tableWidthPx) || tableWidthPx <= 0) return null

  const safe = sanitizeRatios(ratios, ratios.length)
  if (!safe) return null

  const left = safe[dividerIndex]
  const right = safe[dividerIndex + 1]
  const pairSum = left + right
  if (pairSum <= 0) return null

  const minRatio = Math.min(Math.max(0, minColPx) / tableWidthPx, pairSum * 0.4)
  const deltaRatio = deltaPx / tableWidthPx
  const nextLeft = Math.min(Math.max(left + deltaRatio, minRatio), pairSum - minRatio)
  const nextRight = pairSum - nextLeft

  const next = safe.slice()
  next[dividerIndex] = nextLeft
  next[dividerIndex + 1] = nextRight

  let total = 0
  for (let i = 0; i < next.length; i++) total += next[i]
  return total > 0 ? next.map((v) => v / total) : next
}

function permuteByUniqueKeys(prevKeys, prevRatios, nextKeys) {
  if (!Array.isArray(prevKeys) || !Array.isArray(nextKeys) || prevKeys.length !== nextKeys.length) return null
  const prevCounts = new Map()
  const nextCounts = new Map()
  for (const k of prevKeys) if (k) prevCounts.set(k, (prevCounts.get(k) || 0) + 1)
  for (const k of nextKeys) if (k) nextCounts.set(k, (nextCounts.get(k) || 0) + 1)

  const prevIndex = new Map()
  prevKeys.forEach((k, idx) => {
    if (k && prevCounts.get(k) === 1) prevIndex.set(k, idx)
  })

  const out = new Array(nextKeys.length)
  for (let i = 0; i < nextKeys.length; i++) {
    const k = nextKeys[i]
    if (!k || nextCounts.get(k) !== 1 || !prevIndex.has(k)) return null
    out[i] = prevRatios[prevIndex.get(k)]
  }
  return sanitizeRatios(out, nextKeys.length)
}

// Reconcile previously resized column widths when a table's columns are reordered,
// added, deleted, or a single header is renamed in place. Returns null when headers
// cannot be matched unambiguously (safe fallback to default equal widths).
export function reconcileTableWidths(prevHeaders, prevRatios, nextHeaders, { sameTableIndex = false } = {}) {
  if (!Array.isArray(prevHeaders) || !Array.isArray(nextHeaders)) return null
  if (prevHeaders.length < 2 || nextHeaders.length < 2) return null
  const safePrev = sanitizeRatios(prevRatios, prevHeaders.length)
  if (!safePrev) return null

  const prev = prevHeaders.map(normalizeHeaderText)
  const next = nextHeaders.map(normalizeHeaderText)

  // 1. Exact match in order
  if (prev.length === next.length && prev.every((h, i) => h === next[i])) {
    return safePrev
  }

  // 2. Same column count: check pure column reorder OR single header renamed in place.
  if (prev.length === next.length) {
    const permuted = permuteByUniqueKeys(prev, safePrev, next)
    if (permuted) return permuted

    let samePosCount = 0
    let sameNonEmptyPos = 0
    for (let i = 0; i < next.length; i++) {
      if (prev[i] === next[i]) {
        samePosCount++
        if (prev[i]) sameNonEmptyPos++
      }
    }
    if (samePosCount === next.length - 1 && sameNonEmptyPos >= 1) {
      return safePrev
    }
  }

  // 3. Column added / deleted / mixed edit: match unambiguous non-empty headers.
  const prevCounts = new Map()
  const nextCounts = new Map()
  for (const h of prev) if (h) prevCounts.set(h, (prevCounts.get(h) || 0) + 1)
  for (const h of next) if (h) nextCounts.set(h, (nextCounts.get(h) || 0) + 1)

  const prevUniqueIndex = new Map()
  prev.forEach((h, idx) => {
    if (h && prevCounts.get(h) === 1) prevUniqueIndex.set(h, idx)
  })

  const matched = new Map() // nextIdx -> prevIdx
  for (let i = 0; i < next.length; i++) {
    const h = next[i]
    if (h && nextCounts.get(h) === 1 && prevUniqueIndex.has(h)) {
      matched.set(i, prevUniqueIndex.get(h))
    }
  }

  const minLen = Math.min(prev.length, next.length)
  const requiredMatches = Math.ceil(minLen / 2)
  const confident =
    matched.size >= requiredMatches &&
    (matched.size >= 2 || (minLen === 2 && matched.size === 1 && sameTableIndex))
  if (!confident) return null

  return scaleMatchedColumns(safePrev, next.length, matched)
}

function scaleMatchedColumns(prevRatios, nextColCount, nextToPrevMap) {
  if (nextColCount < 2 || !nextToPrevMap.size) return null
  const unmatchedCount = nextColCount - nextToPrevMap.size
  if (unmatchedCount === 0) {
    const surviving = []
    for (let i = 0; i < nextColCount; i++) surviving.push(prevRatios[nextToPrevMap.get(i)])
    return sanitizeRatios(surviving, nextColCount)
  }

  const newColShare = 1 / nextColCount
  const remainingShare = 1 - unmatchedCount * newColShare
  let matchedPrevSum = 0
  for (const prevIdx of nextToPrevMap.values()) matchedPrevSum += prevRatios[prevIdx]
  if (matchedPrevSum <= 0 || remainingShare <= 0) return null

  const out = new Array(nextColCount)
  for (let i = 0; i < nextColCount; i++) {
    if (nextToPrevMap.has(i)) {
      out[i] = (prevRatios[nextToPrevMap.get(i)] / matchedPrevSum) * remainingShare
    } else {
      out[i] = newColShare
    }
  }
  return sanitizeRatios(out, nextColCount)
}

// For local column add/delete transactions, map surviving header cells directly
// through `tr.mapping` so blank-header and duplicate-header tables keep exact
// per-column proportions without relying on header text.
function reconcileColumnsByMapping(tr, oldDoc, newDoc, oldEntry, nextSnap) {
  if (!tr || !oldDoc || !newDoc || !oldEntry?.ratios || nextSnap.colCount < 2) return null
  const oldTable = oldDoc.nodeAt(oldEntry.pos)
  const newTable = newDoc.nodeAt(nextSnap.pos)
  const oldRow = oldTable?.firstChild
  const newRow = newTable?.firstChild
  if (!oldRow || !newRow || oldRow.childCount !== oldEntry.ratios.length || newRow.childCount !== nextSnap.colCount) {
    return null
  }

  const newCellRanges = []
  const newRowStart = nextSnap.pos + 1
  newRow.forEach((cell, offset, colIdx) => {
    const start = newRowStart + 1 + offset
    newCellRanges.push({ colIdx, start, end: start + cell.nodeSize })
  })

  const nextToPrev = new Map()
  const oldRowStart = oldEntry.pos + 1
  oldRow.forEach((cell, offset, oldColIdx) => {
    if (cell.nodeSize <= 1) return
    const oldCellStart = oldRowStart + 1 + offset
    const mapped = tr.mapping.mapResult(oldCellStart + 1, 1)
    if (mapped.deleted) return
    const hit = newCellRanges.find((r) => r.start < mapped.pos && mapped.pos < r.end)
    if (hit && !nextToPrev.has(hit.colIdx)) {
      nextToPrev.set(hit.colIdx, oldColIdx)
    }
  })

  if (!nextToPrev.size) return null
  return scaleMatchedColumns(oldEntry.ratios, nextSnap.colCount, nextToPrev)
}

function isHistoryTransaction(tr) {
  return tr?.getMeta?.('history$') != null
}

function recordSnapshot(snapshots, snap, ratios) {
  const list = Array.isArray(snapshots) ? snapshots.slice() : []
  if (!snap?.headerHash || !ratios) return list
  const last = list[list.length - 1]
  if (last && last.colCount === snap.colCount && !ratiosDiffer(last.ratios, ratios)) {
    list.pop()
  }
  const idx = list.findIndex(
    (s) =>
      s.colCount === snap.colCount &&
      s.headerHash === snap.headerHash &&
      (s.fullHash === snap.fullHash || !ratiosDiffer(s.ratios, ratios)),
  )
  if (idx >= 0) list.splice(idx, 1)
  list.push({
    fullHash: snap.fullHash,
    headerHash: snap.headerHash,
    colCount: snap.colCount,
    ratios: ratios.slice(),
  })
  while (list.length > MAX_SNAPSHOTS_PER_TABLE) list.shift()
  return list
}

function findSnapshotRatios(snapshots, nextSnap) {
  if (!Array.isArray(snapshots) || !snapshots.length || nextSnap.colCount < 2) return null
  for (let i = snapshots.length - 1; i >= 0; i--) {
    const s = snapshots[i]
    if (s.fullHash === nextSnap.fullHash && s.colCount === nextSnap.colCount) {
      return sanitizeRatios(s.ratios, nextSnap.colCount)
    }
  }
  for (let i = snapshots.length - 1; i >= 0; i--) {
    const s = snapshots[i]
    if (s.headerHash === nextSnap.headerHash && s.colCount === nextSnap.colCount) {
      return sanitizeRatios(s.ratios, nextSnap.colCount)
    }
  }
  return null
}

function carrySameTableWidths(
  oldEntry,
  nextSnap,
  { isInPlaceReplace = false, isHistory = false, tr = null, oldDoc = null, newDoc = null } = {},
) {
  const uid = oldEntry?.uid ?? nextTableUid++
  const hasSnapshots = Array.isArray(oldEntry?.snapshots) && oldEntry.snapshots.length > 0
  if (!oldEntry || (!oldEntry.ratios && !hasSnapshots)) {
    return { ...nextSnap, uid, ratios: null, snapshots: null }
  }

  // Always preserve existing snapshots (and current ratios if non-null) so Cmd+Z
  // restores exact widths even after passing through an unmatched, ambiguous, or 1-column state.
  const snapshots = oldEntry.ratios
    ? recordSnapshot(oldEntry.snapshots, oldEntry, oldEntry.ratios)
    : oldEntry.snapshots.slice()

  // If the table currently had null ratios (e.g. deleted down to 1 column or reset after
  // an ambiguous column move), restore the exact saved snapshot ONLY on a history (undo/redo)
  // transaction; otherwise keep snapshots dormant on the table.
  if (!oldEntry.ratios) {
    if (isHistory) {
      const restored = findSnapshotRatios(snapshots, nextSnap)
      if (restored) {
        return {
          ...nextSnap,
          uid,
          ratios: restored,
          snapshots: recordSnapshot(snapshots, nextSnap, restored),
        }
      }
    }
    return { ...nextSnap, uid, ratios: null, snapshots }
  }

  // Same column count on the SAME table:
  // 1) On history undo/redo when structure changed (e.g. returning from a column move),
  //    try full-column signatures first, then header permutation.
  // 2) For forward in-place replacements (MoveCol/MoveRow) where neither could disambiguate:
  //    if row multiset is identical it's MoveRow (keep widths); otherwise ambiguous MoveCol -> default.
  // 3) Otherwise (cell edit, header edit, row append, replaceAll with same headers): keep widths verbatim!
  if (oldEntry.colCount === nextSnap.colCount) {
    const byColSig = permuteByUniqueKeys(oldEntry.colSignatures, oldEntry.ratios, nextSnap.colSignatures)
    if (byColSig) {
      return {
        ...nextSnap,
        uid,
        ratios: byColSig,
        snapshots: recordSnapshot(snapshots, nextSnap, byColSig),
      }
    }
    const byHeaders = permuteByUniqueKeys(oldEntry.headers, oldEntry.ratios, nextSnap.headers)
    if (byHeaders) {
      return {
        ...nextSnap,
        uid,
        ratios: byHeaders,
        snapshots: recordSnapshot(snapshots, nextSnap, byHeaders),
      }
    }
    if (isInPlaceReplace) {
      const prevSortedRows = oldEntry.bodyRows.slice().sort().join('\u001e')
      const nextSortedRows = nextSnap.bodyRows.slice().sort().join('\u001e')
      if (oldEntry.headerHash === nextSnap.headerHash && prevSortedRows === nextSortedRows) {
        return {
          ...nextSnap,
          uid,
          ratios: oldEntry.ratios.slice(),
          snapshots: recordSnapshot(snapshots, nextSnap, oldEntry.ratios),
        }
      }
      // Ambiguous MoveCol with identical columns -> safe default (keep snapshots for Cmd+Z).
      return { ...nextSnap, uid, ratios: null, snapshots }
    }
    return {
      ...nextSnap,
      uid,
      ratios: oldEntry.ratios.slice(),
      snapshots: recordSnapshot(snapshots, nextSnap, oldEntry.ratios),
    }
  }

  // Column count changed (add / delete / undo of add or delete):
  // Restore exact saved snapshot ONLY on history transactions (Cmd+Z / Cmd+Shift+Z),
  // so forward add+delete on blank-header tables never hits a stale snapshot.
  if (isHistory) {
    const restored = findSnapshotRatios(snapshots, nextSnap)
    if (restored) {
      return {
        ...nextSnap,
        uid,
        ratios: restored,
        snapshots: recordSnapshot(snapshots, nextSnap, restored),
      }
    }
  }

  // Prefer direct ProseMirror header-cell mapping for local edits (works even on blank/duplicate headers).
  const byMapping = reconcileColumnsByMapping(tr, oldDoc, newDoc, oldEntry, nextSnap)
  const reconciled =
    byMapping ||
    reconcileTableWidths(oldEntry.headers, oldEntry.ratios, nextSnap.headers, {
      sameTableIndex: true,
    })
  return {
    ...nextSnap,
    uid,
    ratios: reconciled,
    snapshots: reconciled ? recordSnapshot(snapshots, nextSnap, reconciled) : snapshots,
  }
}

function countRowOverlap(rowsA, rowsB) {
  if (!rowsA.length || !rowsB.length) return 0
  const counts = new Map()
  for (const r of rowsA) if (r) counts.set(r, (counts.get(r) || 0) + 1)
  let hits = 0
  for (const r of rowsB) {
    const c = counts.get(r) || 0
    if (c > 0) {
      counts.set(r, c - 1)
      hits++
    }
  }
  return hits
}

function countCellOverlap(cellsA, cellsB) {
  if (!cellsA?.size || !cellsB?.size) return 0
  let hits = 0
  for (const c of cellsA) if (cellsB.has(c)) hits++
  return hits
}

function pushDormant(dormant, entry) {
  if (!entry?.ratios) return dormant
  const next = dormant.slice()
  next.push({
    headers: entry.headers.slice(),
    headerHash: entry.headerHash,
    colCount: entry.colCount,
    bodyRows: entry.bodyRows.slice(),
    bodyHash: entry.bodyHash,
    fullHash: entry.fullHash,
    bodyCells: new Set(entry.bodyCells || []),
    colSignatures: (entry.colSignatures || []).slice(),
    ratios: entry.ratios.slice(),
    snapshots: Array.isArray(entry.snapshots)
      ? entry.snapshots.slice()
      : recordSnapshot(null, entry, entry.ratios),
  })
  while (next.length > MAX_DORMANT_ENTRIES) next.shift()
  return next
}

function reviveDormantExact(dormant, snap) {
  for (let i = dormant.length - 1; i >= 0; i--) {
    const d = dormant[i]
    if (d.fullHash === snap.fullHash && d.colCount === snap.colCount) {
      const nextDormant = dormant.slice()
      nextDormant.splice(i, 1)
      return {
        dormant: nextDormant,
        entry: {
          ...snap,
          uid: nextTableUid++,
          ratios: d.ratios.slice(),
          snapshots: Array.isArray(d.snapshots)
            ? d.snapshots.slice()
            : recordSnapshot(null, snap, d.ratios),
        },
      }
    }
  }
  return null
}

function isFullDocumentReplace(tr, oldDoc) {
  if (!tr?.docChanged || !oldDoc) return false
  const size = oldDoc.content.size
  if (size === 0) return false
  return tr.steps.some((step) => step.from === 0 && step.to === size)
}

function sameRatiosAll(entries) {
  if (entries.length <= 1) return true
  const first = entries[0].ratios
  for (let i = 1; i < entries.length; i++) {
    const cur = entries[i].ratios
    if (first === null && cur === null) continue
    if (first === null || cur === null) return false
    if (ratiosDiffer(first, cur)) return false
  }
  return true
}

// Reconcile tables across a full-document `replaceAll(body)` (e.g. external AI edit,
// or a single-table-only doc where MoveCol/MoveRow replaces 0..doc.content.size).
// Matches BOTH resized AND untouched old tables so untouched tables claim themselves
// and deleted resized tables can never steal an untouched table's slot.
export function reconcileFullReplace(oldTables, prevDormant, newTables) {
  const matchedOld = new Set()
  const matchedNew = new Set()
  const nextByIndex = new Map() // newTableIndex -> TrackedTable
  let dormant = prevDormant.slice()

  // Pass 1: Exact fullHash (headers + body) match across ALL old tables (resized + untouched).
  const oldByFull = new Map()
  const newByFull = new Map()
  oldTables.forEach((t, idx) => {
    if (!oldByFull.has(t.fullHash)) oldByFull.set(t.fullHash, [])
    oldByFull.get(t.fullHash).push(idx)
  })
  newTables.forEach((t, idx) => {
    if (!newByFull.has(t.fullHash)) newByFull.set(t.fullHash, [])
    newByFull.get(t.fullHash).push(idx)
  })
  const ambiguousFullHashes = new Set()
  for (const [fullHash, oldIdxs] of oldByFull) {
    const newIdxs = newByFull.get(fullHash)
    if (!newIdxs) continue
    if (oldIdxs.length === newIdxs.length) {
      for (let k = 0; k < oldIdxs.length; k++) {
        const oi = oldIdxs[k]
        const ni = newIdxs[k]
        matchedOld.add(oi)
        matchedNew.add(ni)
        nextByIndex.set(ni, carrySameTableWidths(oldTables[oi], newTables[ni]))
      }
    } else if (sameRatiosAll(oldIdxs.map((oi) => oldTables[oi]))) {
      const count = Math.min(oldIdxs.length, newIdxs.length)
      for (let k = 0; k < count; k++) {
        const oi = oldIdxs[k]
        const ni = newIdxs[k]
        matchedOld.add(oi)
        matchedNew.add(ni)
        nextByIndex.set(ni, carrySameTableWidths(oldTables[oi], newTables[ni]))
      }
    } else {
      // Ambiguous identical twins with differing widths -> do NOT guess;
      // fail safely to default and never revive onto a sibling.
      ambiguousFullHashes.add(fullHash)
    }
  }

  // Pass 2: Exact headerHash match among remaining unmatched tables (e.g. AI edited a cell
  // or appended a row, or single-table doc MoveCol with blank/duplicate headers).
  const oldByHeader = new Map()
  const newByHeader = new Map()
  oldTables.forEach((t, idx) => {
    if (matchedOld.has(idx)) return
    if (!oldByHeader.has(t.headerHash)) oldByHeader.set(t.headerHash, [])
    oldByHeader.get(t.headerHash).push(idx)
  })
  newTables.forEach((t, idx) => {
    if (matchedNew.has(idx)) return
    if (!newByHeader.has(t.headerHash)) newByHeader.set(t.headerHash, [])
    newByHeader.get(t.headerHash).push(idx)
  })
  for (const [headerHash, oldIdxs] of oldByHeader) {
    const newIdxs = newByHeader.get(headerHash)
    if (!newIdxs) continue
    if (oldIdxs.length === 1 && newIdxs.length === 1) {
      const oi = oldIdxs[0]
      const ni = newIdxs[0]
      const oldT = oldTables[oi]
      const newT = newTables[ni]
      if (oldT.colCount === newT.colCount) {
        // Keep widths when an AI rewrites every body cell of the same 1-to-1 table
        // at the same document position and table count; otherwise require body overlap
        // so deleting a table and inserting an unrelated same-header table elsewhere
        // does not transfer widths.
        const samePlaceAndCount =
          oldTables.length === newTables.length && oldT.tableIndex === newT.tableIndex
        const bothHaveBody = oldT.bodyCells.size > 0 && newT.bodyCells.size > 0
        const overlap = countCellOverlap(oldT.bodyCells, newT.bodyCells)
        if (samePlaceAndCount || !bothHaveBody || overlap > 0) {
          matchedOld.add(oi)
          matchedNew.add(ni)
          nextByIndex.set(ni, carrySameTableWidths(oldT, newT))
        }
      }
      continue
    }

    // Multiple unmatched tables share the same headers: disambiguate strictly by
    // score-band body similarity and block tied tables from falling through to weaker pairs.
    const pairs = []
    for (const oi of oldIdxs) {
      for (const ni of newIdxs) {
        if (oldTables[oi].colCount !== newTables[ni].colCount) continue
        const rowScore = countRowOverlap(oldTables[oi].bodyRows, newTables[ni].bodyRows)
        const cellScore = countCellOverlap(oldTables[oi].bodyCells, newTables[ni].bodyCells)
        const score = rowScore * 10 + cellScore
        if (score > 0) pairs.push({ oi, ni, score })
      }
    }
    pairs.sort((a, b) => b.score - a.score)
    const usedOld = new Set()
    const usedNew = new Set()
    const blockedOld = new Set()
    const blockedNew = new Set()

    let idx = 0
    while (idx < pairs.length) {
      const bandScore = pairs[idx].score
      const band = []
      while (idx < pairs.length && pairs[idx].score === bandScore) {
        const p = pairs[idx++]
        if (!usedOld.has(p.oi) && !usedNew.has(p.ni) && !blockedOld.has(p.oi) && !blockedNew.has(p.ni)) {
          band.push(p)
        }
      }
      if (!band.length) continue
      const oldBandCount = new Map()
      const newBandCount = new Map()
      for (const p of band) {
        oldBandCount.set(p.oi, (oldBandCount.get(p.oi) || 0) + 1)
        newBandCount.set(p.ni, (newBandCount.get(p.ni) || 0) + 1)
      }
      for (const p of band) {
        if (oldBandCount.get(p.oi) > 1 || newBandCount.get(p.ni) > 1) {
          blockedOld.add(p.oi)
          blockedNew.add(p.ni)
        }
      }
      for (const p of band) {
        if (blockedOld.has(p.oi) || blockedNew.has(p.ni) || usedOld.has(p.oi) || usedNew.has(p.ni)) continue
        usedOld.add(p.oi)
        usedNew.add(p.ni)
        matchedOld.add(p.oi)
        matchedNew.add(p.ni)
        nextByIndex.set(p.ni, carrySameTableWidths(oldTables[p.oi], newTables[p.ni]))
      }
    }
  }

  // Pass 3: Header / column-signature reconciliation (col added/deleted/reordered/renamed)
  // ONLY between remaining unmatched resized old tables and remaining unmatched new tables.
  const reconcileCandidates = []
  for (let oi = 0; oi < oldTables.length; oi++) {
    if (matchedOld.has(oi) || !oldTables[oi].ratios) continue
    const oldT = oldTables[oi]
    for (let ni = 0; ni < newTables.length; ni++) {
      if (matchedNew.has(ni) || newTables[ni].colCount < 2) continue
      const newT = newTables[ni]
      if (oldT.headerHash === newT.headerHash) continue

      // First try exact column-signature permutation (handles MoveCol on single-table
      // docs with blank or duplicate headers accurately!).
      let reconciled =
        oldT.colCount === newT.colCount
          ? permuteByUniqueKeys(oldT.colSignatures, oldT.ratios, newT.colSignatures)
          : null
      if (!reconciled) {
        const sameTableIndex = oldT.tableIndex === newT.tableIndex
        reconciled = reconcileTableWidths(oldT.headers, oldT.ratios, newT.headers, { sameTableIndex })
      }
      if (!reconciled) continue
      const overlap = countCellOverlap(oldT.bodyCells, newT.bodyCells)
      const bothHaveBody = oldT.bodyCells.size > 0 && newT.bodyCells.size > 0
      if (bothHaveBody && overlap === 0) continue
      const dist = Math.abs(oldT.tableIndex - newT.tableIndex)
      reconcileCandidates.push({ oi, ni, reconciled, overlap, dist })
    }
  }
  reconcileCandidates.sort((a, b) => b.overlap - a.overlap || a.dist - b.dist || a.ni - b.ni)
  for (const c of reconcileCandidates) {
    if (matchedOld.has(c.oi) || matchedNew.has(c.ni)) continue
    matchedOld.add(c.oi)
    matchedNew.add(c.ni)
    const oldT = oldTables[c.oi]
    const snapshots = recordSnapshot(oldT.snapshots, oldT, oldT.ratios)
    const finalRatios = c.reconciled
    nextByIndex.set(c.ni, {
      ...newTables[c.ni],
      uid: oldT.uid ?? nextTableUid++,
      ratios: finalRatios,
      snapshots: recordSnapshot(snapshots, newTables[c.ni], finalRatios),
    })
  }

  // Pass 4: First try reviving unmatched new non-empty tables ONLY from previously-dormant
  // entries (never empty template tables and never tables just unmatched/ambiguous in this
  // same replaceAll), then move deleted non-ambiguous resized old tables into dormant.
  const nextTables = newTables.map((snap, ni) => {
    if (nextByIndex.has(ni)) return nextByIndex.get(ni)
    if (!ambiguousFullHashes.has(snap.fullHash) && snap.bodyCells.size > 0) {
      const revived = reviveDormantExact(dormant, snap)
      if (revived) {
        dormant = revived.dormant
        return revived.entry
      }
    }
    return { ...snap, uid: nextTableUid++, ratios: null, snapshots: null }
  })

  for (let oi = 0; oi < oldTables.length; oi++) {
    if (!matchedOld.has(oi) && oldTables[oi].ratios && !ambiguousFullHashes.has(oldTables[oi].fullHash)) {
      dormant = pushDormant(dormant, oldTables[oi])
    }
  }

  return { tables: nextTables, dormant }
}

// Track tables across a ProseMirror transaction using `tr.mapping` for local edits
// and `reconcileFullReplace` for `replaceAll`.
export function createTrackerState(doc) {
  return {
    tables: collectDocTables(doc).map((snap) => ({ ...snap, uid: nextTableUid++, ratios: null, snapshots: null })),
    dormant: [],
  }
}

export function applyTrackerTransaction(prevState, tr, oldDoc, newDoc) {
  if (!tr.docChanged) return prevState

  const isHistory = isHistoryTransaction(tr)
  const newTables = collectDocTables(newDoc)
  if (isFullDocumentReplace(tr, oldDoc)) {
    // Special case: single-table-only doc where MoveCol / MoveRow replaces 0..doc.content.size.
    if (prevState.tables.length === 1 && newTables.length === 1) {
      const oldT = prevState.tables[0]
      const newT = newTables[0]
      if (oldT.colCount === newT.colCount) {
        if (!oldT.ratios && isHistory && Array.isArray(oldT.snapshots) && oldT.snapshots.length > 0) {
          const restored = findSnapshotRatios(oldT.snapshots, newT)
          if (restored) {
            return {
              tables: [
                {
                  ...newT,
                  uid: oldT.uid,
                  ratios: restored,
                  snapshots: recordSnapshot(oldT.snapshots, newT, restored),
                },
              ],
              dormant: prevState.dormant.slice(),
            }
          }
        }
        if (oldT.ratios) {
          const byColSig = permuteByUniqueKeys(oldT.colSignatures, oldT.ratios, newT.colSignatures)
          if (byColSig) {
            return {
              tables: [
                {
                  ...newT,
                  uid: oldT.uid,
                  ratios: byColSig,
                  snapshots: recordSnapshot(recordSnapshot(oldT.snapshots, oldT, oldT.ratios), newT, byColSig),
                },
              ],
              dormant: prevState.dormant.slice(),
            }
          }
        }
      }
    }
    return reconcileFullReplace(prevState.tables, prevState.dormant, newTables)
  }

  const newByPos = new Map()
  for (const t of newTables) newByPos.set(t.pos, t)

  const matchedOld = new Set()
  const matchedNewPos = new Set()
  const nextByPos = new Map()

  // Step 1A: Direct surviving tables mapped via an interior position (pos + 1).
  prevState.tables.forEach((oldT, oi) => {
    if (oldT.end <= oldT.pos + 1) return
    const inside = tr.mapping.mapResult(oldT.pos + 1, 1)
    if (inside.deleted) return
    let newT = newByPos.get(inside.pos - 1)
    if (!newT) {
      newT = newTables.find((t) => t.pos < inside.pos && inside.pos < t.end) || null
    }
    if (newT && !matchedNewPos.has(newT.pos)) {
      matchedOld.add(oi)
      matchedNewPos.add(newT.pos)
      nextByPos.set(newT.pos, carrySameTableWidths(oldT, newT, { isHistory, tr, oldDoc, newDoc }))
    }
  })

  // Step 1B: In-place single-table replacement (e.g. prosemirror-tables moveColumn / moveRow).
  prevState.tables.forEach((oldT, oi) => {
    if (matchedOld.has(oi)) return
    const mappedStart = tr.mapping.map(oldT.pos, -1)
    const mappedEnd = tr.mapping.map(oldT.end, 1)
    if (mappedEnd <= mappedStart) return
    const newT = newByPos.get(mappedStart)
    if (newT && newT.end === mappedEnd && !matchedNewPos.has(newT.pos)) {
      matchedOld.add(oi)
      matchedNewPos.add(newT.pos)
      nextByPos.set(newT.pos, carrySameTableWidths(oldT, newT, { isInPlaceReplace: true, isHistory }))
    }
  })

  // Step 1C: Deleted resized tables move to dormant (NEVER attach to surviving tables).
  let dormant = prevState.dormant.slice()
  prevState.tables.forEach((oldT, oi) => {
    if (!matchedOld.has(oi) && oldT.ratios) {
      dormant = pushDormant(dormant, oldT)
    }
  })

  // Step 1D: Brand-new tables revive a dormant match ONLY on history undo/redo (Cmd+Z),
  // so inserting a fresh empty table via `/table` after deleting a resized empty table
  // always starts untouched.
  const nextTables = newTables.map((snap) => {
    if (nextByPos.has(snap.pos)) return nextByPos.get(snap.pos)
    if (isHistory) {
      const revived = reviveDormantExact(dormant, snap)
      if (revived) {
        dormant = revived.dormant
        return revived.entry
      }
    }
    return { ...snap, uid: nextTableUid++, ratios: null, snapshots: null }
  })

  return { tables: nextTables, dormant }
}

export function setTrackedTableRatios(trackerState, tablePosOrUid, ratios, { byUid = false } = {}) {
  const idx = trackerState.tables.findIndex((t) => (byUid ? t.uid === tablePosOrUid : t.pos === tablePosOrUid))
  if (idx < 0) return false
  const entry = trackerState.tables[idx]
  const safe = sanitizeRatios(ratios, entry.colCount)
  if (!safe) return false
  entry.ratios = safe
  // A fresh manual drag becomes the new baseline snapshot for this table.
  entry.snapshots = recordSnapshot(null, entry, safe)
  return true
}

export function clearTrackedTableRatios(trackerState, tablePosOrUid, { byUid = false } = {}) {
  const idx = trackerState.tables.findIndex((t) => (byUid ? t.uid === tablePosOrUid : t.pos === tablePosOrUid))
  if (idx < 0) return false
  trackerState.tables[idx].ratios = null
  trackerState.tables[idx].snapshots = null
  return true
}

export function resetTrackerState(trackerState) {
  for (const t of trackerState.tables) {
    t.ratios = null
    t.snapshots = null
  }
  trackerState.dormant = []
}

// ---- DOM helpers ----

export function findContentTable(blockDom) {
  if (!blockDom || typeof blockDom.querySelectorAll !== 'function') return null
  const tables = blockDom.querySelectorAll('table.children')
  for (const tbl of tables) {
    if (!tbl.closest('.drag-preview')) return tbl
  }
  return null
}

export function findYLineHandle(blockDom) {
  if (!blockDom || typeof blockDom.querySelector !== 'function') return null
  return blockDom.querySelector('[data-role="y-line-drag-handle"]')
}

export function findDragPreview(blockDom) {
  if (!blockDom || typeof blockDom.querySelector !== 'function') return null
  return blockDom.querySelector('.drag-preview')
}

function getHeaderRowCells(tableEl) {
  const tbody = tableEl?.querySelector(':scope > tbody.content-dom') || tableEl?.querySelector('tbody')
  const firstRow = tbody?.querySelector('tr')
  if (!firstRow) return []
  return Array.from(firstRow.children).filter((el) => el.tagName === 'TH' || el.tagName === 'TD')
}

export function findInternalDividerIndex(yHandle, tableEl) {
  if (!yHandle || !tableEl) return -1
  const cells = getHeaderRowCells(tableEl)
  if (cells.length < 2) return -1
  const yRect = yHandle.getBoundingClientRect()
  const lineX = yRect.left + yRect.width / 2
  const tolerance = Math.max(6, yRect.width + 4)

  let bestIdx = -1
  let bestDist = Infinity
  for (let i = 0; i < cells.length - 1; i++) {
    const borderX = cells[i].getBoundingClientRect().right
    const dist = Math.abs(lineX - borderX)
    if (dist <= tolerance && dist < bestDist) {
      bestDist = dist
      bestIdx = i
    }
  }
  return bestIdx
}

export function measureCurrentRatios(tableEl) {
  const cells = getHeaderRowCells(tableEl)
  if (cells.length < 2) return null
  const widths = cells.map((cell) => cell.getBoundingClientRect().width)
  const total = widths.reduce((acc, w) => acc + w, 0)
  if (!Number.isFinite(total) || total <= 0) return equalRatios(cells.length)
  return sanitizeRatios(
    widths.map((w) => Math.max(1, w) / total),
    cells.length,
  )
}

export function applyColgroupRatios(tableEl, ratios, { markCustom = true } = {}) {
  if (!tableEl) return false
  const colCount = Array.isArray(ratios) ? ratios.length : 0
  const safe = sanitizeRatios(ratios, colCount)
  if (!safe) {
    clearColgroup(tableEl)
    return false
  }
  const doc = tableEl.ownerDocument
  let colgroup = tableEl.querySelector(`:scope > colgroup[${COLGROUP_ATTR}="true"]`)
  if (!colgroup) {
    colgroup = doc.createElement('colgroup')
    colgroup.setAttribute(COLGROUP_ATTR, 'true')
    const tbody = tableEl.querySelector(':scope > tbody')
    if (tbody) tableEl.insertBefore(colgroup, tbody)
    else tableEl.prepend(colgroup)
  }

  while (colgroup.children.length > safe.length) {
    colgroup.lastElementChild.remove()
  }
  while (colgroup.children.length < safe.length) {
    colgroup.appendChild(doc.createElement('col'))
  }
  for (let i = 0; i < safe.length; i++) {
    const targetWidth = formatRatioPercent(safe[i])
    const col = colgroup.children[i]
    if (col.style.width !== targetWidth) col.style.width = targetWidth
  }
  if (markCustom) tableEl.setAttribute(CUSTOM_WIDTHS_ATTR, 'true')
  return true
}

export function clearColgroup(tableEl) {
  if (!tableEl) return
  const colgroup = tableEl.querySelector(`:scope > colgroup[${COLGROUP_ATTR}="true"]`)
  if (colgroup) colgroup.remove()
  tableEl.removeAttribute(CUSTOM_WIDTHS_ATTR)
}

function syncRowDragPreviewColgroup(previewEl, ratios) {
  if (!previewEl) return
  const previewTable = previewEl.querySelector('table')
  if (!previewTable) return
  if (previewEl.dataset.show === 'true' && previewEl.dataset.direction === 'vertical' && ratios) {
    applyColgroupRatios(previewTable, ratios, { markCustom: false })
  } else {
    clearColgroup(previewTable)
  }
}

// ---- ProseMirror / Milkdown plugin ----

export function resetTableWidths(view) {
  const pluginState = view ? tableWidthsPluginKey.getState(view.state) : null
  if (typeof pluginState?.reset === 'function') {
    pluginState.reset()
    return true
  }
  return false
}

export function createTableWidthsPlugin({ getResizeTitle, getCursorRoot } = {}) {
  return $prose(() => {
    let resetImpl = null
    return new Plugin({
      key: tableWidthsPluginKey,
      state: {
        init(_config, editorState) {
          const tracker = createTrackerState(editorState.doc)
          return {
            tracker,
            reset: () => {
              resetTrackerState(tracker)
              resetImpl?.()
            },
          }
        },
        apply(tr, prev, oldState, newState) {
          if (!tr.docChanged) return prev
          const tracker = applyTrackerTransaction(prev.tracker, tr, oldState.doc, newState.doc)
          return {
            tracker,
            reset: () => {
              resetTrackerState(tracker)
              resetImpl?.()
            },
          }
        },
      },
      view(editorView) {
        const bindings = new Map() // blockDom -> binding
        let activeDrag = null

        const getTracker = () => tableWidthsPluginKey.getState(editorView.state)?.tracker

        const resolveCursorRoot = () => {
          const custom = typeof getCursorRoot === 'function' ? getCursorRoot(editorView) : null
          if (custom) return custom
          return editorView.dom.closest?.('.rmd-overlay') || editorView.dom.ownerDocument?.documentElement || null
        }

        const setResizingCursor = (active) => {
          const root = resolveCursorRoot()
          if (!root) return
          if (active) root.setAttribute('data-rmd-col-resizing', 'true')
          else root.removeAttribute('data-rmd-col-resizing')
        }

        const updateHandleState = (binding) => {
          const { yHandle, tableEl } = binding
          if (!yHandle || !tableEl) return
          if (activeDrag && activeDrag.binding === binding) return
          const visible = yHandle.dataset.show === 'true'
          const isTool = yHandle.dataset.displayType === 'tool'
          const editable = !!editorView.editable
          const dividerIndex = visible && isTool && editable ? findInternalDividerIndex(yHandle, tableEl) : -1
          const resizable = dividerIndex >= 0
          const nextFlag = resizable ? 'true' : 'false'
          if (yHandle.dataset.rmdResize !== nextFlag) {
            yHandle.dataset.rmdResize = nextFlag
          }
          if (resizable) {
            const tip = typeof getResizeTitle === 'function' ? getResizeTitle() : ''
            if (tip && yHandle.getAttribute('title') !== tip) yHandle.setAttribute('title', tip)
          } else if (yHandle.hasAttribute('title')) {
            yHandle.removeAttribute('title')
          }
        }

        const finishDrag = ({ commit, revert }) => {
          if (!activeDrag) return
          const drag = activeDrag
          activeDrag = null
          const win = editorView.dom.ownerDocument?.defaultView || window
          win.removeEventListener('pointermove', drag.onMove, true)
          win.removeEventListener('pointerup', drag.onUp, true)
          win.removeEventListener('pointercancel', drag.onCancel, true)
          win.removeEventListener('keydown', drag.onKeyDown, true)
          win.removeEventListener('blur', drag.onBlur)
          try {
            if (drag.captured && drag.yHandle.hasPointerCapture?.(drag.pointerId)) {
              drag.yHandle.releasePointerCapture(drag.pointerId)
            }
          } catch {}
          delete drag.yHandle.dataset.rmdResizing
          delete drag.blockDom.dataset.rmdResizing
          setResizingCursor(false)

          const restorePreDrag = () => {
            if (drag.hadCustomBefore && drag.prevRatiosBefore) {
              applyColgroupRatios(drag.tableEl, drag.prevRatiosBefore)
              drag.binding.hasCustom = true
              drag.binding.currentRatios = drag.prevRatiosBefore
            } else {
              clearColgroup(drag.tableEl)
              drag.binding.hasCustom = false
              drag.binding.currentRatios = null
            }
            if (drag.startYHandleLeft != null) {
              drag.yHandle.style.left = `${drag.startYHandleLeft}px`
            }
            if (drag.tableEl.isConnected) {
              const h = drag.tableEl.getBoundingClientRect().height
              if (h > 0) drag.yHandle.style.height = `${h}px`
            }
          }

          if (revert) {
            restorePreDrag()
          } else if (commit && drag.moved && drag.currentRatios && drag.tableEl.isConnected) {
            const tracker = getTracker()
            const tableEntry = tracker?.tables.find((t) => t.uid === drag.tableUid) || null
            const changed = ratiosDiffer(drag.startRatios, drag.currentRatios)

            if (!changed && !drag.hadCustomBefore) {
              clearColgroup(drag.tableEl)
              drag.binding.hasCustom = false
              drag.binding.currentRatios = null
            } else if (!changed && drag.hadCustomBefore) {
              applyColgroupRatios(drag.tableEl, drag.prevRatiosBefore || drag.currentRatios)
              drag.binding.hasCustom = true
              drag.binding.currentRatios = drag.prevRatiosBefore || drag.currentRatios
            } else if (
              tracker &&
              tableEntry &&
              tableEntry.colCount === drag.currentRatios.length &&
              setTrackedTableRatios(tracker, tableEntry.uid, drag.currentRatios, { byUid: true })
            ) {
              applyColgroupRatios(drag.tableEl, tableEntry.ratios)
              drag.binding.hasCustom = true
              drag.binding.currentRatios = tableEntry.ratios
            } else {
              syncAllTables(editorView)
              return
            }
          }

          syncRowDragPreviewColgroup(drag.binding.previewEl, drag.binding.currentRatios)
          updateHandleState(drag.binding)
        }

        const transferActiveDrag = (newBinding) => {
          if (!activeDrag) return
          const drag = activeDrag
          const oldYHandle = drag.yHandle
          const oldBlockDom = drag.blockDom

          // Release capture & clean active flags on the old handle (which may either
          // be detached or now reused by a newly inserted table above!).
          try {
            if (drag.captured && oldYHandle.hasPointerCapture?.(drag.pointerId)) {
              oldYHandle.releasePointerCapture(drag.pointerId)
            }
          } catch {}
          delete oldYHandle.dataset.rmdResizing
          delete oldBlockDom.dataset.rmdResizing
          if (oldYHandle.isConnected) {
            oldYHandle.dataset.show = 'false'
            oldYHandle.dataset.rmdResize = 'false'
          }

          drag.binding = newBinding
          drag.blockDom = newBinding.blockDom
          drag.tableEl = newBinding.tableEl
          drag.yHandle = newBinding.yHandle
          drag.captured = false

          if (drag.moved && drag.currentRatios) {
            applyColgroupRatios(newBinding.tableEl, drag.currentRatios)
            newBinding.hasCustom = true
            newBinding.currentRatios = drag.currentRatios
          } else if (drag.hadCustomBefore && drag.prevRatiosBefore) {
            applyColgroupRatios(newBinding.tableEl, drag.prevRatiosBefore)
            newBinding.hasCustom = true
            newBinding.currentRatios = drag.prevRatiosBefore
          }

          const newYHandle = newBinding.yHandle
          newYHandle.dataset.displayType = 'tool'
          newYHandle.dataset.show = 'true'
          newYHandle.dataset.rmdResize = 'true'
          newYHandle.dataset.rmdResizing = 'true'
          newBinding.blockDom.dataset.rmdResizing = 'true'

          const cells = getHeaderRowCells(newBinding.tableEl)
          const borderCell = cells[drag.dividerIndex]
          const offsetParent = newYHandle.offsetParent
          if (borderCell && offsetParent) {
            const borderX = borderCell.getBoundingClientRect().right
            const parentLeft = offsetParent.getBoundingClientRect().left
            const liveLeft = borderX - parentLeft
            newYHandle.style.left = `${liveLeft}px`
            const appliedShift =
              (drag.currentRatios[drag.dividerIndex] - drag.startRatios[drag.dividerIndex]) * drag.tableWidth
            drag.startYHandleLeft = liveLeft - appliedShift
            drag.startBorderX = borderX - appliedShift
          }
          const h = newBinding.tableEl.getBoundingClientRect().height
          if (h > 0) newYHandle.style.height = `${h}px`

          try {
            if (typeof newYHandle.setPointerCapture === 'function' && drag.pointerId != null) {
              newYHandle.setPointerCapture(drag.pointerId)
              drag.captured = true
            }
          } catch {}
        }

        const bindBlock = (blockDom, tableEl, yHandle) => {
          const previewEl = findDragPreview(blockDom)
          const binding = {
            blockDom,
            tableEl,
            yHandle,
            previewEl,
            tableUid: -1,
            tablePos: -1,
            colCount: 0,
            hasCustom: false,
            currentRatios: null,
            observer: null,
            previewObserver: null,
            resizeObserver: null,
            lastTableWidth: tableEl.getBoundingClientRect().width,
            cleanup: null,
          }

          const isAddButtonTarget = (target) =>
            target instanceof Element && !!target.closest('.add-button')

          const isIgnoredButton = (e) =>
            e.button !== 0 || e.isPrimary === false || (isMacPlatform() && e.ctrlKey)

          const onPointerDown = (e) => {
            if (!editorView.editable) return
            if (isIgnoredButton(e) || isAddButtonTarget(e.target)) return
            if (yHandle.dataset.show !== 'true' || yHandle.dataset.displayType !== 'tool') return
            const dividerIndex = findInternalDividerIndex(yHandle, tableEl)
            if (dividerIndex < 0) return

            e.preventDefault()
            e.stopPropagation()

            if (activeDrag) finishDrag({ commit: false, revert: true })

            const tableRect = tableEl.getBoundingClientRect()
            if (!tableRect.width || tableRect.width <= 0) return

            const startRatios =
              (binding.hasCustom && binding.currentRatios ? sanitizeRatios(binding.currentRatios, binding.colCount) : null) ||
              measureCurrentRatios(tableEl)
            if (!startRatios || dividerIndex >= startRatios.length - 1) return

            const headerCells = getHeaderRowCells(tableEl)
            const startBorderX = headerCells[dividerIndex]?.getBoundingClientRect().right ?? null
            const parsedLeft = Number.parseFloat(yHandle.style.left)
            const startYHandleLeft = Number.isFinite(parsedLeft) ? parsedLeft : null
            const win = editorView.dom.ownerDocument?.defaultView || window

            let captured = false
            try {
              if (typeof yHandle.setPointerCapture === 'function' && e.pointerId != null) {
                yHandle.setPointerCapture(e.pointerId)
                captured = true
              }
            } catch {}

            yHandle.dataset.rmdResizing = 'true'
            blockDom.dataset.rmdResizing = 'true'
            setResizingCursor(true)

            const drag = {
              binding,
              blockDom,
              tableEl,
              yHandle,
              tableUid: binding.tableUid,
              tablePos: binding.tablePos,
              pointerId: e.pointerId,
              captured,
              dividerIndex,
              startX: e.clientX,
              tableWidth: tableRect.width,
              startRatios,
              hadCustomBefore: binding.hasCustom,
              prevRatiosBefore: binding.currentRatios ? binding.currentRatios.slice() : null,
              startBorderX,
              startYHandleLeft,
              currentRatios: startRatios,
              moved: false,
              onMove: null,
              onUp: null,
              onCancel: null,
              onKeyDown: null,
              onBlur: null,
            }

            drag.onMove = (moveEvent) => {
              if (!activeDrag || activeDrag !== drag) return
              if (drag.pointerId != null && moveEvent.pointerId != null && moveEvent.pointerId !== drag.pointerId) return
              if (!drag.tableEl.isConnected) {
                finishDrag({ commit: false, revert: false })
                return
              }
              if (typeof moveEvent.buttons === 'number' && (moveEvent.buttons & 1) === 0) {
                finishDrag({ commit: true, revert: false })
                return
              }
              const deltaX = moveEvent.clientX - drag.startX
              if (!drag.moved && Math.abs(deltaX) < DRAG_THRESHOLD_PX) return
              drag.moved = true
              moveEvent.preventDefault()

              const nextRatios = resizeColumnPair(
                drag.startRatios,
                drag.dividerIndex,
                deltaX,
                drag.tableWidth,
                MIN_COL_WIDTH_PX,
              )
              if (!nextRatios) return
              drag.currentRatios = nextRatios
              applyColgroupRatios(drag.tableEl, nextRatios)
              drag.yHandle.dataset.show = 'true'

              if (drag.startYHandleLeft != null) {
                const liveCells = getHeaderRowCells(drag.tableEl)
                const liveBorderX = liveCells[drag.dividerIndex]?.getBoundingClientRect().right
                const fallbackShift =
                  (nextRatios[drag.dividerIndex] - drag.startRatios[drag.dividerIndex]) * drag.tableWidth
                const actualShift =
                  drag.startBorderX != null && Number.isFinite(liveBorderX)
                    ? liveBorderX - drag.startBorderX
                    : fallbackShift
                drag.yHandle.style.left = `${drag.startYHandleLeft + actualShift}px`
              }
              const nextHeight = drag.tableEl.getBoundingClientRect().height
              if (nextHeight > 0) drag.yHandle.style.height = `${nextHeight}px`
            }

            drag.onUp = (upEvent) => {
              if (!activeDrag || activeDrag !== drag) return
              if (drag.pointerId != null && upEvent.pointerId != null && upEvent.pointerId !== drag.pointerId) return
              finishDrag({ commit: true, revert: false })
            }

            drag.onCancel = (cancelEvent) => {
              if (!activeDrag || activeDrag !== drag) return
              if (drag.pointerId != null && cancelEvent.pointerId != null && cancelEvent.pointerId !== drag.pointerId) return
              finishDrag({ commit: false, revert: true })
            }

            drag.onKeyDown = (keyEvent) => {
              if (!activeDrag || activeDrag !== drag) return
              if (keyEvent.key === 'Escape') {
                keyEvent.preventDefault()
                keyEvent.stopPropagation()
                finishDrag({ commit: false, revert: true })
              }
            }

            drag.onBlur = () => {
              if (!activeDrag || activeDrag !== drag) return
              finishDrag({ commit: true, revert: false })
            }

            activeDrag = drag
            win.addEventListener('pointermove', drag.onMove, true)
            win.addEventListener('pointerup', drag.onUp, true)
            win.addEventListener('pointercancel', drag.onCancel, true)
            win.addEventListener('keydown', drag.onKeyDown, true)
            win.addEventListener('blur', drag.onBlur)
          }

          const onMouseDown = (e) => {
            if (!editorView.editable) return
            if (isIgnoredButton(e) || isAddButtonTarget(e.target)) return
            if (yHandle.dataset.rmdResize !== 'true' && yHandle.dataset.rmdResizing !== 'true') return
            e.preventDefault()
            e.stopPropagation()
          }

          const onClick = (e) => {
            if (!editorView.editable) return
            if (isAddButtonTarget(e.target)) return
            if (yHandle.dataset.rmdResize !== 'true' && yHandle.dataset.rmdResizing !== 'true') return
            e.preventDefault()
            e.stopPropagation()
          }

          const onDblClick = (e) => {
            if (!editorView.editable) return
            if (isAddButtonTarget(e.target)) return
            if (yHandle.dataset.show !== 'true' || yHandle.dataset.displayType !== 'tool') return
            const dividerIndex = findInternalDividerIndex(yHandle, tableEl)
            if (dividerIndex < 0) return

            e.preventDefault()
            e.stopPropagation()
            if (activeDrag) finishDrag({ commit: false, revert: false })

            clearColgroup(tableEl)
            binding.hasCustom = false
            binding.currentRatios = null
            const tracker = getTracker()
            if (tracker && binding.tableUid >= 0) clearTrackedTableRatios(tracker, binding.tableUid, { byUid: true })
            syncRowDragPreviewColgroup(previewEl, null)
            yHandle.dataset.show = 'false'
            updateHandleState(binding)
          }

          yHandle.addEventListener('pointerdown', onPointerDown)
          yHandle.addEventListener('mousedown', onMouseDown)
          yHandle.addEventListener('click', onClick)
          yHandle.addEventListener('dblclick', onDblClick)

          if (typeof MutationObserver !== 'undefined') {
            const observer = new MutationObserver(() => updateHandleState(binding))
            observer.observe(yHandle, {
              attributes: true,
              attributeFilter: ['style', 'data-show', 'data-display-type'],
            })
            binding.observer = observer

            if (previewEl) {
              const previewObserver = new MutationObserver(() => {
                syncRowDragPreviewColgroup(previewEl, binding.currentRatios)
              })
              previewObserver.observe(previewEl, {
                attributes: true,
                attributeFilter: ['data-show', 'data-direction'],
              })
              binding.previewObserver = previewObserver
            }
          }

          if (typeof ResizeObserver !== 'undefined') {
            const resizeObserver = new ResizeObserver((entries) => {
              const width = entries[0]?.contentRect?.width ?? tableEl.getBoundingClientRect().width
              const prev = binding.lastTableWidth
              binding.lastTableWidth = width
              if (activeDrag && activeDrag.binding === binding) return
              if (Math.abs(width - prev) > 1 && yHandle.dataset.show === 'true' && yHandle.dataset.displayType === 'tool') {
                yHandle.dataset.show = 'false'
                updateHandleState(binding)
              }
            })
            resizeObserver.observe(tableEl)
            binding.resizeObserver = resizeObserver
          }

          binding.cleanup = () => {
            if (activeDrag && activeDrag.binding === binding) {
              finishDrag({ commit: false, revert: false })
            }
            binding.observer?.disconnect()
            binding.previewObserver?.disconnect()
            binding.resizeObserver?.disconnect()
            yHandle.removeEventListener('pointerdown', onPointerDown)
            yHandle.removeEventListener('mousedown', onMouseDown)
            yHandle.removeEventListener('click', onClick)
            yHandle.removeEventListener('dblclick', onDblClick)
            delete yHandle.dataset.rmdResize
            delete yHandle.dataset.rmdResizing
            delete blockDom.dataset.rmdResizing
            if (yHandle.hasAttribute('title')) yHandle.removeAttribute('title')
          }

          updateHandleState(binding)
          bindings.set(blockDom, binding)
          return binding
        }

        const syncAllTables = (view) => {
          const tracker = getTracker()
          if (!tracker) return

          // Phase 1: Collect live (entry, binding) pairs for all tables currently in the doc.
          const liveBlocks = new Set()
          const livePairs = []

          for (const entry of tracker.tables) {
            let blockDom = null
            try {
              blockDom = view.nodeDOM(entry.pos)
            } catch {
              blockDom = null
            }
            if (!(blockDom instanceof HTMLElement)) continue
            const tableEl = findContentTable(blockDom)
            const yHandle = findYLineHandle(blockDom)
            if (!tableEl || !yHandle) continue

            liveBlocks.add(blockDom)
            let binding = bindings.get(blockDom)
            if (!binding || binding.tableEl !== tableEl || binding.yHandle !== yHandle) {
              binding?.cleanup()
              binding = bindBlock(blockDom, tableEl, yHandle)
            }
            binding.tableUid = entry.uid
            binding.tablePos = entry.pos
            binding.colCount = entry.colCount
            livePairs.push({ entry, binding })
          }

          // Phase 2: Resolve active drag strictly by `entry.uid` (order-independent!).
          // Handles both TableNodeView recreation (locate flash) AND DOM node reuse when
          // another table is inserted above the dragged table mid-drag.
          if (activeDrag) {
            const dragPair = livePairs.find((p) => p.entry.uid === activeDrag.tableUid) || null
            if (!dragPair || dragPair.entry.colCount !== activeDrag.startRatios.length) {
              finishDrag({ commit: false, revert: false })
            } else {
              if (dragPair.binding !== activeDrag.binding) {
                transferActiveDrag(dragPair.binding)
              }
              activeDrag.tablePos = dragPair.entry.pos
            }
          }

          // Phase 3: Sync `<colgroup>` onto every non-actively-dragged table.
          for (const { entry, binding } of livePairs) {
            if (activeDrag && activeDrag.binding === binding) continue
            if (entry.ratios) {
              applyColgroupRatios(binding.tableEl, entry.ratios)
              binding.hasCustom = true
              binding.currentRatios = entry.ratios
              syncRowDragPreviewColgroup(binding.previewEl, entry.ratios)
            } else {
              if (binding.hasCustom || binding.tableEl.hasAttribute(CUSTOM_WIDTHS_ATTR)) {
                clearColgroup(binding.tableEl)
                syncRowDragPreviewColgroup(binding.previewEl, null)
              }
              binding.hasCustom = false
              binding.currentRatios = null
            }
            updateHandleState(binding)
          }

          // Phase 4: Prune detached / destroyed TableNodeViews promptly.
          for (const [blockDom, binding] of bindings) {
            if (!liveBlocks.has(blockDom) || !blockDom.isConnected) {
              binding.cleanup()
              bindings.delete(blockDom)
            }
          }
        }

        resetImpl = () => {
          if (activeDrag) finishDrag({ commit: false, revert: false })
          for (const binding of bindings.values()) {
            clearColgroup(binding.tableEl)
            syncRowDragPreviewColgroup(binding.previewEl, null)
            binding.hasCustom = false
            binding.currentRatios = null
            updateHandleState(binding)
          }
        }

        syncAllTables(editorView)

        return {
          update(view) {
            syncAllTables(view)
          },
          destroy() {
            resetImpl = null
            if (activeDrag) finishDrag({ commit: false, revert: false })
            for (const binding of bindings.values()) binding.cleanup()
            bindings.clear()
            setResizingCursor(false)
          },
        }
      },
    })
  })
}

export function useTableWidths(editor, options = {}) {
  return editor.use(createTableWidthsPlugin(options))
}
