// Pure passage-to-ProseMirror locate matcher shared by standalone RightMD
// (web/src/locate.js) and the T3 Code RightMD extension (t3code/src/web/editor-panel.js).
//
// Handles:
// - Exact normalized-to-raw offset mapping (preserving _, *, `, ~, |, \, NBSP, extra spaces)
// - Inline non-text leaf nodes (images, hard_break) via textOffsetToPmPos
// - Duplicate text disambiguation using source line ranges
// - Markdown table rows (stripping delimiter rows & splitting cells on |)
// - CodeMirror code_block line-level matching (where PM inline decorations are invisible)
// - <details>/<summary> tags around a passage, and passages inside a toggle by source line
import { LAYOUT_TAG_AT, detailsSourceParts, normLine } from './preserve.js'

const MARKER = /^\s*(?:[#>]+|[*+-](?:\s+\[[ xX]\])?|\d+[.)]|\|)\s*/
const STRIP_CHAR_RE = /[*_`~|\\]/
const TABLE_RULE = /^\s*\|?[\s:|-]*-[\s:|-]*$/
const FENCE_LINE = /^\s*(?:`{3,}|~{3,})[\w-]*\s*$/

function normalizeWithMap(raw, stripMarker = false, stripTags = true) {
  let start = 0
  if (stripMarker) {
    const m = MARKER.exec(raw)
    if (m) start = m[0].length
  }
  let norm = ''
  const starts = []
  const ends = []
  let i = start
  while (i < raw.length) {
    const ch = raw[i]
    if (stripTags && ch === '<') {
      const tag = LAYOUT_TAG_AT.exec(raw.slice(i))
      if (tag) {
        const wsStart = i
        i += tag[0].length
        while (i < raw.length && /\s/.test(raw[i])) i++
        if (norm.length > 0 && norm[norm.length - 1] !== ' ') {
          norm += ' '
          starts.push(wsStart)
          ends.push(i)
        }
        continue
      }
    }
    if (STRIP_CHAR_RE.test(ch)) {
      i++
      continue
    }
    if (/\s/.test(ch)) {
      const wsStart = i
      while (i < raw.length && /\s/.test(raw[i])) i++
      if (norm.length > 0 && norm[norm.length - 1] !== ' ') {
        norm += ' '
        starts.push(wsStart)
        ends.push(i)
      }
      continue
    }
    norm += ch
    starts.push(i)
    ends.push(i + 1)
    i++
  }
  while (norm.length > 0 && norm[norm.length - 1] === ' ') {
    norm = norm.slice(0, -1)
    starts.pop()
    ends.pop()
  }
  return { norm, starts, ends }
}

// Finds `needle` (already normalized by normLine or raw text) inside `rawText`,
// returning exact raw character offsets `{ start, end }` or `null`.
export function findNormalizedSpan(rawText, needle, { fromEnd = false, rawNeedle = '' } = {}) {
  if (typeof rawText !== 'string' || !rawText) return null
  const trimmedRaw = typeof rawNeedle === 'string' && rawNeedle.trim() ? rawNeedle.trim() : String(needle || '').trim()
  if (trimmedRaw) {
    const exactAt = fromEnd ? rawText.lastIndexOf(trimmedRaw) : rawText.indexOf(trimmedRaw)
    if (exactAt >= 0) return { start: exactAt, end: exactAt + trimmedRaw.length }
  }
  const want = normLine(String(needle || ''))
  if (!want) return null

  // `want` still has its tags only when it is nothing but tags; look for those literally.
  const stripTags = !LAYOUT_TAG_AT.test(want)
  for (const stripMarker of [false, true]) {
    const { norm, starts, ends } = normalizeWithMap(rawText, stripMarker, stripTags)
    const at = fromEnd ? norm.lastIndexOf(want) : norm.indexOf(want)
    if (at >= 0) {
      return { start: starts[at], end: ends[at + want.length - 1] }
    }
  }
  return null
}

// Maps a character offset in `node.textContent` to an exact ProseMirror position
// inside `node` (handling inline non-text leaf nodes like images or hard_break).
export function textOffsetToPmPos(node, blockPos, targetOffset, isEnd = false) {
  const minPos = blockPos + 1
  const maxPos = blockPos + node.nodeSize - 1
  if (typeof node.forEach !== 'function') {
    return Math.min(Math.max(minPos + targetOffset, minPos), maxPos)
  }
  let seen = 0
  let result = null
  node.forEach((child, childOffset) => {
    if (result !== null) return
    const childPos = blockPos + 1 + childOffset
    if (child.isText) {
      const len = child.text.length
      const hit = isEnd ? targetOffset <= seen + len : targetOffset < seen + len
      if (hit && targetOffset >= seen) {
        result = childPos + (targetOffset - seen)
        return
      }
      seen += len
    } else {
      const len = (child.textContent || '').length
      if (len > 0) {
        const hit = isEnd ? targetOffset <= seen + len : targetOffset < seen + len
        if (hit && targetOffset >= seen) {
          result = isEnd ? childPos + child.nodeSize : childPos
          return
        }
        seen += len
      }
    }
  })
  if (result === null) return maxPos
  return Math.min(Math.max(result, minPos), maxPos)
}

// The blocks a source line range covers: [{ from, to, range }], `range` being offsets into
// out.text. Inside a toggle these are the blocks of its body, given `parse`.
function linesToBlocks(doc, lines, out, parse) {
  if (!lines || !out?.text || !out?.blocks) return null
  const [first, last = first] = String(lines).split('-').map(Number)
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) return null
  const rows = out.text.split('\n')
  if (first > rows.length) return null
  const clampedLast = Math.min(last, rows.length)
  const start = first === 1 ? 0 : rows.slice(0, first - 1).join('\n').length + 1
  const end = rows.slice(0, clampedLast).join('\n').length
  const covers = ([s, e]) => s <= end && e > start
  const narrow = (block, parts) => {
    const hits = parts?.filter((p) => covers(p.range))
    if (!hits?.length || hits.length === parts.length) return [block]
    return hits.flatMap((p) => narrow(p, p.parts))
  }
  const blocks = []
  let closest = null
  let closestDist = Infinity
  doc.forEach((node, pos, index) => {
    const range = out.blocks[index]
    if (!range) return
    const block = { from: pos, to: pos + node.nodeSize, range }
    if (covers(range)) {
      const parts = node.type?.name === 'details' ? detailsSourceParts(out.text, range, node, pos, parse) : null
      blocks.push(...narrow(block, parts))
    } else {
      const dist = range[1] <= start ? start - range[1] : range[0] - end
      if (dist < closestDist) {
        closestDist = dist
        closest = block
      }
    }
  })
  if (blocks.length) return blocks
  return closest ? [closest] : null
}

export function linesToBlockRanges(doc, lines, out, parse) {
  return linesToBlocks(doc, lines, out, parse)?.map((b) => [b.from, b.to]) ?? null
}

function isCodeBlockNode(node) {
  const name = node?.type?.name || ''
  return name === 'code_block' || name === 'codeBlock'
}

function prepareWantLines(text) {
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const nonFence = rawLines.filter((l) => !FENCE_LINE.test(l) && !TABLE_RULE.test(l))
  const sourceLines = nonFence.some((l) => normLine(l)) ? nonFence : rawLines
  const items = []
  for (const raw of sourceLines) {
    const norm = normLine(raw)
    if (norm) items.push({ raw, norm })
  }
  return items
}

function prepareTableCellLines(text) {
  const rawLines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  if (!rawLines.some((l) => l.includes('|'))) return []
  const items = []
  for (const line of rawLines) {
    if (TABLE_RULE.test(line)) continue
    for (const part of line.split('|')) {
      const norm = normLine(part)
      if (norm) items.push({ raw: part, norm })
    }
  }
  return items
}

function matchSpanInTextblock(tb, item, fromEnd = false) {
  const span = findNormalizedSpan(tb.raw, item.norm, { fromEnd, rawNeedle: item.raw })
  if (span) return span
  // Fallback for long lines whose middle was lightly edited: anchor on 40-char edge
  if (item.norm.length > 40) {
    const edge = fromEnd ? item.norm.slice(-40) : item.norm.slice(0, 40)
    return findNormalizedSpan(tb.raw, edge, { fromEnd })
  }
  return null
}

function matchInCodeBlock(tb, wantItems) {
  const codeLines = tb.raw.replace(/\r\n/g, '\n').split('\n')
  const results = []
  const first = wantItems[0]
  const last = wantItems[wantItems.length - 1]
  for (let i = 0; i < codeLines.length; i++) {
    if (!findNormalizedSpan(codeLines[i], first.norm, { rawNeedle: first.raw })) continue
    if (wantItems.length === 1) {
      results.push({
        kind: 'code',
        from: tb.pos,
        to: tb.pos + tb.node.nodeSize,
        pos: tb.pos,
        nodeSize: tb.node.nodeSize,
        lineStart: i,
        lineEnd: i,
      })
      continue
    }
    // Find earliest line >= i that finishes matching wantItems in order
    let w = 1
    let endLine = -1
    for (let j = i + 1; j < codeLines.length; j++) {
      if (findNormalizedSpan(codeLines[j], wantItems[w].norm, { rawNeedle: wantItems[w].raw })) {
        w++
        if (w === wantItems.length) {
          endLine = j
          break
        }
      }
    }
    if (endLine < 0) {
      for (let j = i; j < codeLines.length; j++) {
        if (findNormalizedSpan(codeLines[j], last.norm, { fromEnd: true, rawNeedle: last.raw })) {
          endLine = j
          break
        }
      }
    }
    if (endLine >= i) {
      results.push({
        kind: 'code',
        from: tb.pos,
        to: tb.pos + tb.node.nodeSize,
        pos: tb.pos,
        nodeSize: tb.node.nodeSize,
        lineStart: i,
        lineEnd: endLine,
      })
    }
  }
  return results
}

function collectCandidates(textblocks, wantItems) {
  const candidates = []
  if (!wantItems.length) return candidates

  // 1. Code blocks (line-level match)
  for (const tb of textblocks) {
    if (!tb.isCode) continue
    candidates.push(...matchInCodeBlock(tb, wantItems))
  }

  // 2. Non-code textblocks
  const plain = textblocks.filter((tb) => !tb.isCode)
  const first = wantItems[0]
  const last = wantItems[wantItems.length - 1]

  if (wantItems.length === 1) {
    for (const tb of plain) {
      const span = matchSpanInTextblock(tb, first, false)
      if (!span) continue
      const from = textOffsetToPmPos(tb.node, tb.pos, span.start, false)
      const to = textOffsetToPmPos(tb.node, tb.pos, span.end, true)
      if (to > from) candidates.push({ kind: 'inline', from, to })
    }
    return candidates
  }

  // Multi-line across consecutive plain textblocks
  for (let i = 0; i < plain.length; i++) {
    const startSpan = matchSpanInTextblock(plain[i], first, false)
    if (!startSpan) continue
    const from = textOffsetToPmPos(plain[i].node, plain[i].pos, startSpan.start, false)

    // Check if the entire multi-line quote lives inside a single textblock (e.g. soft/hard breaks)
    const sameEndSpan = matchSpanInTextblock(plain[i], last, true)
    if (sameEndSpan && sameEndSpan.end > startSpan.start) {
      const to = textOffsetToPmPos(plain[i].node, plain[i].pos, sameEndSpan.end, true)
      if (to > from) candidates.push({ kind: 'inline', from, to })
    }

    // Or spans multiple textblocks
    const maxLookahead = Math.min(plain.length, i + wantItems.length + 8)
    for (let j = i + 1; j < maxLookahead; j++) {
      const endSpan = matchSpanInTextblock(plain[j], last, true)
      if (!endSpan) continue
      const to = textOffsetToPmPos(plain[j].node, plain[j].pos, endSpan.end, true)
      if (to > from) {
        candidates.push({ kind: 'inline', from, to })
        break
      }
    }
  }
  return candidates
}

function pickBestCandidate(candidates, preferredBlocks) {
  if (!candidates.length) return null
  if (!preferredBlocks?.length) {
    return candidates.reduce((best, cur) => {
      if (!best) return cur
      // Prefer tighter span when starting at the same position
      if (cur.from === best.from && cur.to < best.to) return cur
      return best
    }, null)
  }
  const prefFrom = preferredBlocks[0][0]
  const prefTo = preferredBlocks[preferredBlocks.length - 1][1]
  const distOf = (c) => {
    if (c.from < prefTo && c.to > prefFrom) return 0
    return Math.min(Math.abs(c.from - prefFrom), Math.abs(c.to - prefTo))
  }
  let best = candidates[0]
  let bestDist = distOf(best)
  for (let i = 1; i < candidates.length; i++) {
    const c = candidates[i]
    const d = distOf(c)
    if (d < bestDist || (d === bestDist && c.to - c.from < best.to - best.from)) {
      best = c
      bestDist = d
    }
  }
  return best
}

// `parse` turns Markdown into mdast the way the editor does; with it, line ranges reach the
// blocks inside a toggle. A block match also carries the first block's source `range`.
export function findLocateMatch(doc, { text = '', lines = undefined, out = null, parse = undefined } = {}) {
  const lineBlocks = lines ? linesToBlocks(doc, lines, out, parse) : null
  const preferredBlocks = lineBlocks?.map((b) => [b.from, b.to]) ?? null
  const textblocks = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    textblocks.push({ node, pos, isCode: isCodeBlockNode(node), raw: node.textContent || '' })
    return false
  })

  const wantItems = prepareWantLines(text)
  if (wantItems.length) {
    let candidates = collectCandidates(textblocks, wantItems)
    if (!candidates.length) {
      const tableItems = prepareTableCellLines(text)
      if (tableItems.length) candidates = collectCandidates(textblocks, tableItems)
    }
    const best = pickBestCandidate(candidates, preferredBlocks)
    if (best) return best
  }

  if (preferredBlocks?.length) {
    return { kind: 'blocks', blocks: preferredBlocks, range: lineBlocks[0].range }
  }
  return null
}
