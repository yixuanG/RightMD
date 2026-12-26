// Block-level lossless writeback.
// Milkdown re-serializes the whole document with remark-stringify, which rewrites
// list markers, emphasis marks, blank lines, tables... To keep diffs minimal we map
// each top-level ProseMirror node to its original source slice (via the mdast
// positions of the same remark processor), and on save emit the original slice for
// every block whose serialization did not change. Only edited/new blocks are
// re-serialized. Unchanged documents round-trip byte-for-byte.
//
// A `<details>` toggle is one top-level block that can hold a whole page, so an edited one
// is taken apart the same way: its summary and each block of its body keep their source
// unless they changed. So is a quote or a list around a toggle, down to the blocks in it.
import { decodeEntities, hasDetailsTag, scanDetailsTags } from './details-markdown.js'

// The body part is optional so an empty block (`---` directly followed by `---`) closes at once.
const FM = /^(---\r?\n(?:[\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/

// A leading BOM travels with the frontmatter prefix, so the body handed to the
// parser and the body we slice from share the same offsets.
export function splitFrontmatter(src) {
  const bom = src.charCodeAt(0) === 0xfeff ? '﻿' : ''
  const rest = bom ? src.slice(1) : src
  const m = rest.match(FM)
  const fm = bom + (m ? m[1] : '')
  return { fm, body: src.slice(fm.length) }
}

export function topNodes(doc) {
  const nodes = []
  doc.forEach((n) => nodes.push(n))
  while (nodes.length && nodes[nodes.length - 1].type.name === 'paragraph' && nodes[nodes.length - 1].content.size === 0)
    nodes.pop()
  return nodes
}

const isEmptyParagraph = (n) => n.type.name === 'paragraph' && n.content.size === 0

const isToggle = (n) => n.type.name === 'details'
const isList = (n) => /^(?:bullet|ordered)_list$/.test(n.type.name)

function hasToggle(node) {
  let found = isToggle(node)
  node.descendants((n) => !(found ||= isToggle(n)))
  return found
}

// The blocks in a container, without the empty paragraphs the writer leaves out: any at the
// end, and the one a list item is given when it starts with something else.
function blocksIn(node) {
  const nodes = []
  node.forEach((n) => nodes.push(n))
  while (nodes.length && isEmptyParagraph(nodes[nodes.length - 1])) nodes.pop()
  if (node.type.name === 'list_item' && node.attrs.checked == null && nodes.length > 1 && isEmptyParagraph(nodes[0]) && nodes[1].type !== nodes[0].type)
    nodes.shift()
  return nodes
}
const bodyBlocks = (details) => blocksIn(details.lastChild)

// Link definitions are not editor blocks: they live in the gaps between those.
const mdBlocks = (md) => md.children.filter((k) => k.type !== 'definition')

const EDITOR_TYPE = { paragraph: 'paragraph', heading: 'heading', code: 'code_block', table: 'table', thematicBreak: 'hr', blockquote: 'blockquote', details: 'details' }

// Whether the mdast blocks `mds` are the editor's `nodes`, containers down to their blocks.
const fits = (mds, nodes) => mds.length === nodes.length && mds.every((md, i) => fitsNode(md, nodes[i]))

function fitsNode(md, node) {
  const { name } = node.type
  if (md.type === 'list') {
    if (name !== (md.ordered ? 'ordered_list' : 'bullet_list') || md.children.length !== node.childCount) return false
    return md.children.every((item, i) => (item.checked ?? null) === (node.child(i).attrs.checked ?? null) && fits(mdBlocks(item), blocksIn(node.child(i))))
  }
  if ((EDITOR_TYPE[md.type] ?? name) !== name) return false
  if (md.type === 'details') return fits(mdBlocks(md.children[1]), bodyBlocks(node))
  return md.type !== 'blockquote' || fits(mdBlocks(md), blocksIn(node))
}

// Where the parts of a toggle sit in the text `md`, its mdast node, was parsed from:
// { summary: [start, end] | null, kids: [{ md, node, range }] }. Null when the source and
// the editor's `node` do not line up block for block.
function detailsParts(md, node) {
  const range = (n) => (n?.position ? [n.position.start.offset, n.position.end.offset] : null)
  const summary = range(md.children[0])
  const nodes = bodyBlocks(node)
  const mds = mdBlocks(md.children[1])
  if (mds.length !== nodes.length) return null
  const kids = mds.map((k, i) => ({ md: k, node: nodes[i], range: range(k) }))
  let at = summary ? summary[1] : 0
  for (const { range: r } of kids) {
    if (!r || r[0] < at) return null
    at = r[1]
  }
  return { summary, kids }
}

// The toggle that `text` consists of, as mdast, or null when it is anything else.
function parseDetails(parse, text) {
  try {
    const kids = parse(text).children
    return kids.length === 1 && kids[0].type === 'details' ? kids[0] : null
  } catch {
    return null
  }
}

// Longest common subsequence over block strings -> Map(curIndex -> baseIndex)
export function lcsMatch(a, b) {
  const n = a.length
  const m = b.length
  const match = new Map()
  // trim common prefix / suffix first: the usual edit touches one block
  let p = 0
  while (p < n && p < m && a[p] === b[p]) match.set(p, p), p++
  let s = 0
  while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) match.set(m - 1 - s, n - 1 - s), s++
  const A = a.slice(p, n - s)
  const B = b.slice(p, m - s)
  if (!A.length || !B.length) return match
  if (A.length * B.length > 4_000_000) return match
  const W = B.length + 1
  const dp = new Uint32Array((A.length + 1) * W)
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--)
      dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1])
  let i = 0
  let j = 0
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) match.set(j + p, i + p), i++, j++
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++
    else j++
  }
  return match
}

export class Preserver {
  constructor({ serialize, schema, parse, parseRaw }) {
    this.serialize = serialize
    this.schema = schema
    this.parse = parse
    this.parseRaw = parseRaw
    this.rebase('', null)
  }

  serNode(node) {
    try {
      return this.serialize(this.schema.topNodeType.create(null, [node])).replace(/\s+$/, '')
    } catch {
      return node.textContent
    }
  }

  // `source` is the full file text the editor was loaded from; `doc` the PM doc it produced.
  rebase(source, doc) {
    this.source = source
    const { fm, body } = splitFrontmatter(source)
    this.fm = fm
    this.origFm = fm
    this.body = body
    this.baseNodes = doc ? topNodes(doc) : []
    this.base = this.baseNodes.map((n) => this.serNode(n))
    this.ranges = null
    if (!doc) return
    try {
      // Candidates, best first: the transformed tree (what the editor was built
      // from), then the raw parse. Crepe's transforms create some blocks without a
      // source position (a standalone image becomes `image-block`), which the raw
      // tree still has. Definitions are never editor blocks; they live in gaps.
      const cands = this.candidates(body)
      const kids = cands.find((c) => c.length === this.base.length)
      if (kids) this.ranges = kids.map((k) => [k.position.start.offset, k.position.end.offset])
      else
        this.unmappedReason = `block count mismatch: ${cands.map((c) => `mdast ${c.length} [${c.map((k) => k.type).join(',')}]`).join(' / ')} vs editor ${this.base.length}`
    } catch (err) {
      this.ranges = null
      this.unmappedReason = `parse failed: ${err?.message || err}`
    }
    if (!this.ranges) console.warn('[rightmd] block mapping off:', this.unmappedReason)
  }

  // The top-level blocks of `body` with a source position, by each way of parsing it. The
  // raw parse shows a toggle as its separate pieces of HTML, so with one in the file its
  // count could only match by accident.
  candidates(body) {
    const pick = (tree) => (tree?.children || []).filter((k) => k.position && k.type !== 'definition')
    const kids = pick(this.parse(body))
    if (!this.parseRaw || kids.some((k) => k.type === 'details')) return [kids]
    return [kids, pick(this.parseRaw(body))]
  }

  get isMapped() {
    return !!this.ranges
  }

  // Does `body` still parse to `n` top-level blocks (counted the way rebase does)?
  sameShape(body, n) {
    try {
      return this.candidates(body).some((kids) => kids.length === n)
    } catch {
      return true // can't check: keep the spliced output rather than rewrite everything
    }
  }

  // Whole-document serialization, blocks joined by a blank line.
  plain(fm, cur, nodes) {
    let out = ''
    const blocks = []
    let marker = ''
    cur.forEach((piece, j) => {
      // Two lists of a kind next to each other are told apart by their markers alone.
      if (j && isList(nodes[j]) && nodes[j].type === nodes[j - 1].type && markerOf(piece) === marker) piece = withMarker(piece, OTHER_MARKER[marker])
      marker = markerOf(piece)
      // an empty paragraph serializes to '': keep its index, add no blank lines
      if (!piece) return blocks.push([fm.length + out.length, fm.length + out.length])
      if (out) out += '\n\n'
      blocks.push([fm.length + out.length, fm.length + out.length + piece.length])
      out += piece
    })
    if (out) out += '\n'
    return { text: fm + out, blocks, preserved: false }
  }

  setFrontmatter(fm) {
    this.fm = fm
  }

  // -> { text, blocks: [[start, end]] (offsets into text, one per top-level node), preserved }
  output(doc) {
    const curNodes = topNodes(doc)
    const cur = curNodes.map((n) => this.serNode(n))
    const fm = this.fm
    const unchanged = cur.length === this.base.length && cur.every((s, i) => s === this.base[i])

    if (unchanged && fm === this.origFm) {
      const blocks = this.ranges
        ? this.ranges.map(([s, e]) => [s + fm.length, e + fm.length])
        : approxBlocks(this.source, fm.length, cur)
      return { text: this.source, blocks, preserved: true }
    }

    if (!this.ranges) return this.plain(fm, cur, curNodes)

    const merge = (i, j) =>
      this.mergeBlock(this.body.slice(...this.ranges[i]), this.baseNodes[i], curNodes[j], this.base[i], cur[j], leadAt(this.body, this.ranges[i][0]))
    const { out, blocks: at } = splice(this.body, this.ranges, this.base, cur, merge)
    const blocks = at.map(([s, e]) => [s + fm.length, e + fm.length])
    // Splicing original slices next to fresh ones can change structure (an
    // unclosed fence swallowing a new table, an indented list absorbing a sibling).
    // If the result no longer parses to the editor's block count, write the plain
    // serialization instead of a file whose structure differs from what you see.
    if (!this.sameShape(out, cur.length)) return this.plain(fm, cur, curNodes)
    return { text: fm + out, blocks, preserved: false }
  }

  // The blocks in `text`; none when it cannot be read, which then lines up with nothing.
  blocks(text) {
    try {
      return mdBlocks(this.parse(text))
    } catch {
      return []
    }
  }

  // The text of an edited block, keeping as much of its original source as still applies.
  // `lead` is the indentation in front of its first line.
  mergeBlock(orig, baseNode, curNode, baseSer, curSer, lead = '') {
    const same = baseNode.type === curNode.type
    if (!same || !(hasToggle(baseNode) || hasToggle(curNode))) return mergeLines(orig, baseSer, curSer, lead)
    // Taking a block apart is about its lines; a file with CRLF gets them back at the end.
    const crlf = orig.includes('\r\n') && !/(?:^|[^\r])\n/.test(orig)
    const src = crlf ? orig.replace(/\r\n/g, '\n') : orig
    const out = isToggle(curNode)
      ? this.mergeDetails(src, baseNode, curNode) ?? this.keepDefinitions(src, curSer)
      : (isList(curNode) ? this.mergeList(src, baseNode, curNode, lead) : this.mergeQuote(src, baseNode, curNode, lead)) ??
        this.keepDefinitions(src, indentRest(withMarker(curSer, markerOf(src)), lead))
    return crlf ? out.replace(/\n/g, '\r\n') : out
  }

  // A block inside a container. An empty paragraph between others is written as it would be
  // by the serializer, which only knows from its neighbours that it has to be.
  serKid(node) {
    return this.serNode(node) || (isEmptyParagraph(node) ? '<br />' : '')
  }

  // Link definitions are not editor blocks, so a container written out afresh has none;
  // other parts of the file may use them.
  keepDefinitions(orig, curSer) {
    const kept = []
    const collect = (text) => {
      const visit = (n) => {
        // One written against a tag is part of that tag's HTML for the raw parser.
        const tags = n.type === 'html' ? scanDetailsTags(n.value) : []
        if (n.type === 'definition') kept.push(text.slice(n.position.start.offset, n.position.end.offset))
        else if (tags.length) collect([...tags, { start: n.value.length }].map((tag, i) => n.value.slice(tags[i - 1]?.end ?? 0, tag.start)).join('\n\n'))
        else n.children?.forEach(visit)
      }
      visit(this.parseRaw(text))
    }
    if (this.parseRaw) collect(orig)
    if (!kept.length) return curSer
    const close = /<\/details>$/.exec(curSer)
    return `${curSer.slice(0, close?.index).trimEnd()}\n\n${kept.join('\n')}${close ? '\n\n</details>' : ''}`
  }

  // An edited toggle, block by block. Null when its parts cannot be told apart in the
  // source; then it is written out afresh.
  mergeDetails(orig, baseNode, curNode) {
    const md = parseDetails(this.parse, orig)
    const parts = md && detailsParts(md, baseNode)
    const nodes = bodyBlocks(curNode)
    if (!parts?.kids.length || !nodes.length) return null
    const { kids, summary } = parts
    const start = kids[0].range[0] - leadAt(orig, kids[0].range[0]).length
    const end = kids[kids.length - 1].range[1]
    // The tags alone, to tell whether the summary or the attributes were edited.
    const shell = (n) => this.serNode(n.copy(n.content.cut(0, n.firstChild.nodeSize).addToEnd(n.lastChild.type.createAndFill())))
    const base = kids.map((k) => this.serKid(k.node))
    const cur = nodes.map((n) => this.serKid(n))
    let head = orig.slice(0, start)
    if (shell(baseNode) !== shell(curNode)) {
      // What sits between the tags and the first block is no block itself: link definitions.
      const opened = scanDetailsTags(orig)[0].end
      const between = summary ? [orig.slice(opened, summary[0]), orig.slice(summary[1], start)] : [orig.slice(opened, start)]
      const above = [shell(curNode).replace(/\s*<\/details>$/, ''), ...between.map((text) => text.trim()).filter(Boolean)]
      head = `${above.join('\n\n')}\n\n`
    }
    let tail = orig.slice(end)
    // Next to the tags, text is Markdown only across a blank line. Leave the source as it
    // is where nothing changed, and add the line where something did.
    if (cur[0] !== base[0] && !BLANK_LINE.test(head)) head = `${head.trimEnd()}\n\n`
    if (cur[cur.length - 1] !== base[base.length - 1] && !BLANK_LINE.test(tail)) tail = `\n\n${tail.trimStart()}`
    const ranges = kids.map((k) => [k.range[0] - start, k.range[1] - start])
    const merge = (i, j) => this.mergeBlock(orig.slice(...kids[i].range), kids[i].node, nodes[j], base[i], cur[j], leadAt(orig, kids[i].range[0]))
    const out = head + splice(orig.slice(start, end), ranges, base, cur, merge).out.trimEnd() + tail
    const check = parseDetails(this.parse, out)
    return check && detailsParts(check, curNode) && fitsNode(check, curNode) ? out : null
  }

  // An edited quote: the text inside it, with the `>` of each line put back.
  mergeQuote(orig, baseNode, curNode, lead) {
    const inside = quoteLinesOf(orig, lead)
    const text = this.mergeInside(inside.text, blocksIn(baseNode), blocksIn(curNode))
    return text === null ? null : inside.wrap(text)
  }

  // An edited list, item by item: items that stay keep their source, edited ones all but the
  // blocks that changed, and new ones get the marker of their neighbours.
  mergeList(orig, baseNode, curNode, lead) {
    if (!baseNode.sameMarkup(curNode)) return null
    const src = lead + orig
    const mds = this.blocks(src)
    if (!mds[0]?.position || !fits(mds, [baseNode])) return null
    const [md] = mds
    const items = md.children.map((item) => ({ text: src.slice(item.position.start.offset, item.position.end.offset), column: item.position.start.column - 1, item }))
    const alone = (list) => list.content.content.map((item) => this.serNode(list.type.create(list.attrs, item)))
    const [base, cur] = [alone(baseNode), alone(curNode)]
    const match = lcsMatch(base, cur)
    const pair = pairEdited(match, base.length, cur.length)
    const between = (i) => src.slice(md.children[i - 1].position.end.offset, md.children[i].position.start.offset)
    const number = (text) => Number(/^\d+/.exec(text)?.[0])
    const counting = md.ordered && items.every((it, i) => number(it.text) === number(items[0].text) + i)
    let out = ''
    let prev = -2
    for (let j = 0; j < cur.length; j++) {
      const i = match.get(j) ?? pair.get(j)
      const like = items[Math.min(i ?? j, items.length - 1)]
      const lines = itemLinesOf(like.text, like.column, like.item.checked != null)
      if (!lines) return null
      const fresh = () => lines.wrap(itemLinesOf(cur[j], 0).text, true)
      let piece
      if (match.has(j)) piece = like.text
      else if (i === undefined) piece = fresh()
      else piece = this.mergeItem(lines, baseNode.child(i), curNode.child(j)) ?? this.keepDefinitions(like.text, fresh())
      if (counting) piece = renumber(piece, number(items[0].text) + j)
      const loose = items.length > 1 ? BLANK_LINE.test(between(1)) : curNode.attrs.spread
      if (j) out += i !== undefined && prev === i - 1 ? between(i) : `${loose ? '\n\n' : '\n'}${' '.repeat(like.column)}`
      out += piece
      prev = i ?? -2
    }
    return fits(this.blocks(lead + out), [curNode]) ? out : null
  }

  // An edited list item, or null when it has to be written afresh. `lines` is its source.
  mergeItem(lines, baseItem, curItem) {
    const kids = blocksIn(curItem)
    // A nested list right under the text of a tight item must not make the list a loose one.
    const joint = (j) => (!curItem.attrs.spread && isList(kids[j]) && kids[j - 1].type.name === 'paragraph' ? '\n' : '\n\n')
    const text = this.mergeInside(lines.text, blocksIn(baseItem), kids, joint)
    return text === null ? null : lines.wrap(text, false, curItem.attrs.checked)
  }

  // The text inside a quote or list item, with `baseNodes` edited into `curNodes`. Null when
  // the blocks in it do not line up with the editor's.
  mergeInside(text, baseNodes, curNodes, joint) {
    const mds = this.blocks(text)
    if (!mds.every((k) => k.position) || !fits(mds, baseNodes)) return null
    const ranges = mds.map((k) => [k.position.start.offset, k.position.end.offset])
    // With no block left there is nothing to put the definitions between.
    if (!curNodes.length && ranges.reduceRight((t, [from, to]) => t.slice(0, from) + t.slice(to), text).trim()) return null
    const base = baseNodes.map((n) => this.serKid(n))
    const cur = curNodes.map((n) => this.serKid(n))
    const merge = (i, j) => this.mergeBlock(text.slice(...ranges[i]), baseNodes[i], curNodes[j], base[i], cur[j], leadAt(text, ranges[i][0]))
    const out = splice(text, ranges, base, cur, merge, joint).out.trimEnd() + text.slice(text.trimEnd().length)
    return fits(this.blocks(out), curNodes) ? out : null
  }
}

// ------------------------------------------------------------ text inside a container

// The indentation in front of offset `at`, or '' when there is more than that on its line.
function leadAt(text, at) {
  const lead = text.slice(text.lastIndexOf('\n', at - 1) + 1, at)
  return lead.trim() ? '' : lead
}

// Every line of `text` but the first, which has its own, behind `lead`.
const indentRest = (text, lead) => (lead ? text.replace(/\n(?=[^\n])/g, `\n${lead}`) : text)

// Takes the indentation of `line` up to column `to` off, `at` being the column it starts in.
// A tab reaching further leaves the rest of itself as spaces. -> [taken off, what is left]
function cutIndent(line, to, at = 0) {
  let i = 0
  for (; at < to && /[ \t]/.test(line[i] || ''); i++) at += line[i] === '\t' ? 4 - (at % 4) : 1
  return [line.slice(0, i), ' '.repeat(Math.max(0, at - to)) + line.slice(i)]
}

// The lines of a container as [mark, text] pairs: `text` reads as a document of its own, and
// `wrap` puts an edited version of it back. A line that is still there keeps its source; any
// other gets `next` in front, or `first` when it is the first.
function linesOf(orig, pairs, first, next) {
  const source = orig.split('\n')
  const texts = pairs.map(([, text]) => text)
  const wrap = (text, all = false, mark = first) => {
    const lines = text.split('\n')
    const same = all ? new Map() : lcsMatch(texts, lines)
    return lines
      .map((line, j) => {
        const i = same.get(j)
        if (i !== undefined && !i === !j && (i || mark === first)) return source[i]
        return line.trim() ? `${j ? next : mark}${line}` : (j ? next : mark).trimEnd()
      })
      .join('\n')
  }
  return { text: texts.join('\n'), wrap }
}

function quoteLinesOf(orig, lead) {
  const pairs = orig.split('\n').map((line, i) => {
    const mark = /^ {0,3}>/.exec(line)?.[0]
    if (!mark) return ['', line] // a line of a paragraph can go without
    const at = mark.length + (i ? 0 : lead.length)
    const [space, text] = cutIndent(line.slice(mark.length), at + 1, at)
    return [mark + space, text]
  })
  const next = pairs.find(([mark, text], i) => i && mark && !mark.endsWith('\t') && text.trim())
  return linesOf(orig, pairs, pairs[0][0], next?.[0] ?? `${lead}> `)
}

// `orig` starts at its marker, in column `column`. Null when it is no list item.
function itemLinesOf(orig, column, task = false) {
  const marker = /^(?:[-*+]|\d{1,9}[.)])/.exec(orig)?.[0]
  if (!marker) return null
  const [line, ...others] = orig.split('\n')
  const at = column + marker.length
  const rest = line.slice(marker.length)
  // The text starts after up to four columns of space. More than that is code inside the
  // item, and a marker can also be alone on its line.
  let to = at
  for (const ch of /^[ \t]*/.exec(rest)[0]) to += ch === '\t' ? 4 - (to % 4) : 1
  if (!rest.trim() || to - at > 4) to = at + 1
  let [space, text] = cutIndent(rest, to, at)
  let box = ''
  if (task) {
    box = /^\[[ xX]\][ \t]+/.exec(text)?.[0]
    if (!box) return null
    text = text.slice(box.length)
  }
  const pairs = [[marker + space + box, text], ...others.map((l) => cutIndent(l, to))]
  // Indent new lines with tabs only where a line of the item shows how many it takes.
  const tabs = pairs.find(([mark], i) => i && mark.includes('\t') && others[i - 1] === mark + pairs[i][1])
  const { text: inside, wrap } = linesOf(orig, pairs, pairs[0][0], tabs?.[0] ?? ' '.repeat(to))
  const boxFor = (checked) => (checked == null ? '' : /[xX]/.test(box) === checked && box ? box : `[${checked ? 'x' : ' '}] `)
  return {
    text: inside,
    // Written afresh, the text has its checkbox in it already.
    wrap: (next, all, checked) => wrap(next, all, `${marker}${space || ' '}${all ? '' : boxFor(checked)}`),
  }
}

// The marker of a list: its bullet, or what follows the number. '' for anything else.
const markerOf = (text) => /^\s*(?:([-*+])|\d{1,9}([.)]))(?=\s|$)/.exec(text)?.slice(1).find(Boolean) ?? ''

// A list as the serializer writes it, where nothing but its own items starts in column 0,
// with `marker` for all of those.
const withMarker = (list, marker) => (marker ? list.replace(/^(\d*)[-*+.)](?=\s|$)/gm, (_, n) => n + marker) : list)

// `item` as number `n` of its list. Its text stays in the column its other lines are at.
function renumber(item, n) {
  const was = /^\d+/.exec(item)[0]
  if (Number(was) === n) return item
  const wider = String(n).length - was.length
  const text = item.slice(was.length)
  if (wider > 0) return n + indentRest(text, ' '.repeat(wider))
  return n + text.replace(/^[.)]/, (dot) => dot + ' '.repeat(-wider))
}

const OTHER_MARKER = { '*': '-', '-': '*', '.': ')', ')': '.' }
const BLANK_LINE = /\n[ \t]*\r?\n/
const CLOSES_TOGGLE = /<\/details>\s*$/i

// Write blocks `cur` over the source `body`, whose blocks `base` sit at ranges `R`:
// unchanged blocks keep their slice, edited ones go through `merge(baseIndex, curIndex)`,
// and `joint(curIndex)` is what goes in front of a block that has no gap to reuse.
// -> { out, blocks: [[start, end]] }
function splice(body, R, base, cur, merge, joint = () => '\n\n') {
  const match = lcsMatch(base, cur)
  const pair = pairEdited(match, base.length, cur.length)
  let out = ''
  const blocks = []
  let prevBase = -2
  // Gap k is the source text before base block k (k = R.length: after the last).
  // Gaps can hold things the editor doesn't show as blocks (link reference
  // definitions, HTML comments); track which ones we emit so none are lost.
  const emitted = new Set()
  const gap = (k) => (k === 0 ? body.slice(0, R[0][0]) : k === R.length ? body.slice(R[k - 1][1]) : body.slice(R[k - 1][1], R[k][0]))
  // `</details>` closes itself, so what comes next may sit right below it. When something
  // else took the toggle's place, that would run on from its last line.
  const gapAfter = (k) => {
    const text = gap(k)
    const replaced = CLOSES_TOGGLE.test(body.slice(...R[k - 1])) && !CLOSES_TOGGLE.test(out)
    const apart = /^[ \t]*\r?\n[ \t]*\r?\n/.test(text) || (k === R.length && !text.trim())
    return replaced && !apart ? `\n\n${text.replace(/^\s*\n|^\s+/, '')}` : text
  }
  // A block's first line is indented by the gap in front of it, the others by themselves.
  const lead = (i) => (i === undefined ? '' : leadAt(body, R[i][0]))
  for (let j = 0; j < cur.length; j++) {
    const i = match.has(j) ? match.get(j) : pair.get(j)
    let sep
    if (j === 0) sep = i === 0 ? (emitted.add(0), gap(0)) : lead(i)
    else if (i !== undefined && prevBase === i - 1) sep = (emitted.add(i), gapAfter(i))
    else sep = joint(j) + lead(i)
    let piece
    if (i === undefined) piece = cur[j]
    else if (match.has(j)) piece = body.slice(R[i][0], R[i][1])
    else {
      piece = merge(i, j)
      // `</details>` ends its HTML block only at a blank line: text written right below
      // it would not be read as Markdown anywhere else. A link definition in between stays.
      if (j && !BLANK_LINE.test(sep) && CLOSES_TOGGLE.test(out)) sep = `\n\n${sep.trim() && `${sep.trim()}\n\n`}${lead(i)}`
    }
    out += sep
    blocks.push([out.length, out.length + piece.length])
    out += piece
    prevBase = i === undefined ? -2 : i
  }
  if (cur.length) {
    const j = cur.length - 1
    const last = match.has(j) ? match.get(j) : pair.get(j)
    const keepTail = last !== undefined && last === base.length - 1
    if (keepTail) emitted.add(R.length)
    const lost = []
    if (R.length)
      for (let k = 0; k <= R.length; k++) {
        if (emitted.has(k)) continue
        const t = gap(k).trim()
        if (t) lost.push(t)
      }
    if (lost.length) out += '\n\n' + lost.join('\n\n')
    out += !keepTail ? '\n' : lost.length ? gap(R.length) : gapAfter(R.length)
  }
  return { out, blocks }
}

// Pair each edited block with the original block it replaced: inside every gap
// between LCS anchors, unmatched current blocks take the unmatched base blocks
// in order. -> Map(curIndex -> baseIndex) for edited (not identical) blocks.
export function pairEdited(match, nBase, nCur) {
  const pair = new Map()
  let pb = -1
  let pc = -1
  const flush = (bEnd, cEnd) => {
    const k = Math.min(bEnd - pb - 1, cEnd - pc - 1)
    for (let t = 1; t <= k; t++) pair.set(pc + t, pb + t)
  }
  for (let j = 0; j < nCur; j++) {
    if (!match.has(j)) continue
    const i = match.get(j)
    flush(i, j)
    pb = i
    pc = j
  }
  flush(nBase, nCur)
  return pair
}

const PREFIX = /^[ \t]*(?:(?:[*+-]|\d+[.)]|>)[ \t]+(?:\[[ xX]\][ \t]+)?)*/
const FENCE = /^[ \t>]*(?:```|~~~)/m
const CHECK = /\[[ xX]\]/
// prefix with the task checkbox state blanked, for matching
const normPrefix = (p) => p.replace(/\[[xX]\]/g, '[ ]')
// original prefix carrying the checkbox state of the serialized one
const withCheck = (op, cp) => {
  const c = cp.match(CHECK)
  return c && CHECK.test(op) ? op.replace(CHECK, c[0]) : op
}

// The toggle tags in a line, '' when it is blank and 'text' when it has none.
const tagsOf = (line) =>
  line.replace(/^[ \t>]+/, '').trim() ? (line.match(/<\/?(?:details|summary)\b/gi)?.join('').toLowerCase() ?? 'text') : ''

// Re-serialize an edited block line by line: lines whose serialization did not
// change keep their original bytes, changed lines keep the original indent and
// list/quote marker. Falls back to the plain serialization when the original and
// its serialization don't line up 1:1, behind `lead`, the indentation of the original.
export function mergeLines(orig, baseSer, curSer, lead = '') {
  const afresh = indentRest(curSer, lead)
  // Code blocks serialize their body verbatim: use the editor's exact text.
  if (FENCE.test(orig) || FENCE.test(curSer)) return afresh
  const O = orig.split('\n')
  const B = baseSer.split('\n')
  const C = curSer.split('\n')
  if (O.length !== B.length) return afresh
  // Toggle tags can be laid out in several ways that take the same number of lines.
  if (hasDetailsTag(orig) && O.some((o, i) => tagsOf(o) !== tagsOf(B[i]))) return afresh
  const m = lcsMatch(B, C) // C index -> B index
  const pair = pairEdited(m, B.length, C.length)
  // serialized prefix -> original prefix, learned from every original line, so a
  // new list item gets the same bullet as its siblings (a different bullet char
  // would start a new list in CommonMark). Keys ignore the task checkbox state so
  // ticking an item keeps its bullet.
  const learned = new Map()
  B.forEach((b, i) => {
    const bp = b.match(PREFIX)[0]
    if (bp && !learned.has(normPrefix(bp))) learned.set(normPrefix(bp), O[i].match(PREFIX)[0])
  })
  return C.map((line, j) => {
    if (m.has(j)) return O[m.get(j)]
    const cp = line.match(PREFIX)[0]
    if (!cp) return line
    if (pair.has(j)) {
      const i = pair.get(j)
      const bp = B[i].match(PREFIX)[0]
      if (normPrefix(bp) === normPrefix(cp)) return withCheck(O[i].match(PREFIX)[0], cp) + line.slice(cp.length)
    }
    const op = learned.get(normPrefix(cp))
    return op === undefined ? line : withCheck(op, cp) + line.slice(cp.length)
  }).join('\n')
}

function approxBlocks(text, start, pieces) {
  const blocks = []
  let at = start
  for (const p of pieces) {
    const probe = p.split('\n').find((l) => l.trim()) || p
    const idx = text.indexOf(probe.trim().slice(0, 40), at)
    const s = idx >= 0 ? idx : at
    blocks.push([s, Math.min(text.length, s + p.length)])
    at = s + 1
  }
  return blocks
}

export function lineAt(text, offset) {
  let n = 1
  const end = Math.min(offset, text.length)
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

const MARKER = /^\s*(?:[#>]+|[*+-](?:\s+\[[ xX]\])?|\d+[.)]|\|)\s*/
// Tags that stand for a line break or a block, not for words: a match looks through them.
const LAYOUT_TAG = `<br\\s*\\/?\\s*>|<\\/?(?:details|summary)(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>`
const LAYOUT_TAG_RE = new RegExp(LAYOUT_TAG, 'gi')
export const LAYOUT_TAG_AT = new RegExp(`^(?:${LAYOUT_TAG})`, 'i')
// Formatting a summary writes in HTML where other text uses Markdown marks.
const SUMMARY_FORMAT_RE = /<\/?(?:strong|b|em|i|del|s|strike|code|a|h[1-6])(?=[\s>])[^>]*>/gi
export const normLine = (l) => {
  const line = /<\/?summary[\s>]/i.test(l) ? decodeEntities(l.replace(SUMMARY_FORMAT_RE, '')) : l
  const stripped = line
    .replace(MARKER, '')
    .replace(/[*_`~|\\]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const words = stripped.replace(LAYOUT_TAG_RE, ' ').replace(/\s+/g, ' ').trim()
  // A line of nothing but tags can still be what someone is looking for.
  return words || stripped
}
const isToggleTags = (norm) => hasDetailsTag(norm) && !norm.replace(LAYOUT_TAG_RE, '').trim()

// The source block a position is in: { range, node, depth }, `range` being offsets into
// out.text. For a position in a toggle that is the summary or the block of the body it is
// in, as deep as toggles go, and the whole toggle when its parts have no exact place.
export function sourceBlockAt(out, doc, $pos, parse) {
  const top = $pos.index(0)
  let block = { range: out.blocks[top], node: top < out.blocks.length ? doc.child(top) : null, depth: 1 }
  if (block.node?.type.name !== 'details' || !parse) return block
  const [base] = block.range
  let md = parseDetails(parse, out.text.slice(...block.range))
  while (md?.type === 'details' && $pos.depth >= block.depth) {
    const parts = detailsParts(md, block.node)
    if (!parts) break
    const at = ([s, e]) => [base + s, base + e]
    if ($pos.index(block.depth) === 0) {
      if (!parts.summary) break
      return { range: at(parts.summary), node: block.node.firstChild, depth: block.depth + 1 }
    }
    const kid = $pos.depth > block.depth ? parts.kids[$pos.index(block.depth + 1)] : null
    if (!kid) break
    block = { range: at(kid.range), node: kid.node, depth: block.depth + 2 }
    md = kid.md
  }
  return block
}

// The parts of the toggle at block `idx` and position `pos`: [{ from, to, range, node }],
// summary first, or null when they have no exact place in the source.
export function detailsSourceParts(text, range, node, pos, parse) {
  const md = parse && parseDetails(parse, text.slice(...range))
  return md ? placeParts(md, range[0], node, pos) : null
}

function placeParts(md, base, node, pos) {
  const parts = detailsParts(md, node)
  if (!parts?.summary) return null
  const place = (from, n, [s, e]) => ({ from, to: from + n.nodeSize, node: n, range: [base + s, base + e] })
  const summary = place(pos + 1, node.firstChild, parts.summary)
  let at = summary.to + 1
  const body = parts.kids.map((k) => {
    const part = place(at, k.node, k.range)
    at = part.to
    // A toggle in a toggle comes with its own parts, from the same parse.
    if (k.md.type === 'details') part.parts = placeParts(k.md, base, k.node, part.from)
    return part
  })
  return [summary, ...body]
}

// Source lines of the `nth` fenced code block inside block `idx`, when its body
// is `code`: { open, first, close } (close is 0 for an unclosed fence). List and
// quote markers in front of a line, and indentation the parser strips, are allowed.
export function codeBlockLines(out, idx, code, nth = 0, total = undefined) {
  const range = out.blocks[idx]
  if (!range) return undefined
  const rows = out.text.slice(range[0], range[1]).replace(/\r\n/g, '\n').split('\n')
  const top = lineAt(out.text, range[0])
  const OPEN = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*[\s>]*(`{3,}|~{3,})/
  const fences = []
  for (let i = 0; i < rows.length; i++) {
    const fence = OPEN.exec(rows[i])
    if (!fence) continue
    const closing = new RegExp('^[\\s>]*' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
    let j = i + 1
    while (j < rows.length && !closing.test(rows[j])) j++
    fences.push([i, j])
    i = j
  }
  // The caller counts every code block. One written without fences, or a line
  // that only looks like a fence, would shift the count: no exact answer then.
  if ((total !== undefined && fences.length !== total) || !fences[nth]) return undefined
  const [i, j] = fences[nth]
  const closed = j < rows.length
  const body = rows.slice(i + 1, j)
  if (!closed) while (body.length && !body[body.length - 1].trim()) body.pop()
  const want = code.replace(/\r\n/g, '\n').split('\n')
  const empty = code === '' && !body.length
  if (!empty && (body.length !== want.length || !body.every((row, n) => row.trimEnd().endsWith(want[n].trimEnd())))) return undefined
  return { open: top + i, first: top + i + 1, close: closed ? top + j : 0 }
}

// Source line of each row of the table that is block `idx`, or undefined when
// the block is not a table of `rows` rows.
export function tableRowLines(out, idx, rows) {
  const range = out.blocks[idx]
  if (!range) return undefined
  const top = lineAt(out.text, range[0])
  const lines = out.text.slice(range[0], range[1]).replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')
  if (lines.length !== rows + 1 || !/^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[1] ?? '') || lines.some((line) => !line.includes('|'))) return undefined
  return lines.map((_, i) => top + i).filter((_, i) => i !== 1)
}

const TABLE_RULE = /^\s*\|[\s:|-]*-[\s:|-]*$/

// Narrow a block range to the lines that actually contain the quote. `exact`
// carries line numbers the caller already knows (an end inside a code block).
export function quoteLines(out, fromIdx, toIdx, quoteMd, includesClosingFence = true, exact = {}) {
  const b = out.blocks
  if (!b[fromIdx] || !b[toIdx]) return undefined
  let s = b[fromIdx][0]
  let e = Math.max(s, b[toIdx][1] - 1)
  const selected = quoteMd.split('\n')
  // Milkdown closes an open code block when serializing a partial selection.
  if (!includesClosingFence && /^\s*(?:`{3,}|~{3,})\s*$/.test(selected.at(-1))) selected.pop()
  // A selection inside a table is serialized with a delimiter row of its own.
  const norms = selected.filter((line) => !TABLE_RULE.test(line)).map(normLine).filter(Boolean)
  // One across a toggle's edge is serialized with tags around it that were not selected.
  const words = norms.filter((n) => !isToggleTags(n))
  const qs = words.length ? words : norms
  if (qs.length) {
    const first = qs[0].slice(0, 24)
    const last = qs[qs.length - 1].slice(-24)
    const region = out.text.slice(s, e + 1)
    let off = 0
    let a = -1
    let z = -1
    for (const line of region.split('\n')) {
      const n = normLine(line)
      if (a < 0 && n && n.includes(first)) a = off
      if (a >= 0 && n && n.includes(last)) z = off
      off += line.length + 1
    }
    if (a >= 0) s = s + a
    if (z >= 0 && z >= a) {
      e = b[fromIdx][0] + z
      // Lines of marks alone (a closing code fence) match no words, so the quote's own
      // trailing ones are counted and the range taken that many such lines further.
      const marks = (line) => line.trim() && !normLine(line)
      const raw = selected.filter((line) => line.trim())
      let owed = 0
      while (owed < raw.length && marks(raw[raw.length - 1 - owed])) owed++
      const rest = region.slice(z).split('\n')
      let at = z
      for (let i = 1; i < rest.length && owed > 0; i++) {
        at += rest[i - 1].length + 1
        if (!rest[i].trim()) continue
        if (!marks(rest[i])) break
        e = b[fromIdx][0] + at
        owed--
      }
    }
  }
  const l1 = exact.start ?? lineAt(out.text, s)
  const l2 = Math.max(l1, exact.end ?? lineAt(out.text, e))
  return l1 === l2 ? `${l1}` : `${l1}-${l2}`
}

// Plain line diff for the conflict dialog.
export function lineDiff(a, b) {
  const A = a.split('\n')
  const B = b.split('\n')
  const m = lcsMatch(A, B) // B index -> A index
  const rows = []
  let i = 0
  for (let j = 0; j < B.length; j++) {
    const k = m.get(j)
    if (k === undefined) {
      rows.push({ t: '+', s: B[j] })
      continue
    }
    while (i < k) rows.push({ t: '-', s: A[i++] })
    rows.push({ t: ' ', s: B[j] })
    i = k + 1
  }
  while (i < A.length) rows.push({ t: '-', s: A[i++] })
  return rows
}
