// The Markdown side of collapsible `<details>` / `<summary>` blocks: folding the raw HTML
// nodes remark produces into a `details` mdast node, and writing that node back out.
// No ProseMirror and no DOM here; web/src/details.js builds the editor part on top.
//
// How the source looks to remark: `<details>` starts an HTML block (CommonMark type 6)
// that ends at the next blank line. One toggle is therefore usually several siblings,
//
//   html "<details> <summary>Title</summary>" · paragraph · list · html "</details>"
//
// but tags can also share one node: a toggle without blank lines is a single html node, and
// two toggles written back to back meet in "</details>\n<details><summary>B</summary>".
// Milkdown's `remarkHtmlTransformer` runs before this plugin and wraps every block-level
// html node in a paragraph, so both shapes, bare and wrapped, are handled.
//
// Folding never guesses. Whatever does not pair up (an unclosed `<details>`, a `<summary>`
// that is never closed, a summary holding a table) stays raw HTML, exactly as before.

// mdast parents whose children are blocks. `details` and `detailsContent` are our own.
export const DETAILS_CONTAINER_TYPES = ['details', 'detailsContent']
const FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition', 'detailsContent'])

const HAS_TAG = /<\/?(?:details|summary)(?=[\s/>])/i
const ATTRS = `(?:"[^"]*"|'[^']*'|[^"'>])*`
const TAG_AT = new RegExp(`<(/?)(details|summary)(?=[\\s/>])(${ATTRS})>`, 'iy')

export const hasDetailsTag = (text) => typeof text === 'string' && HAS_TAG.test(text)

// ------------------------------------------------------------ scanning

// The details/summary tags in a piece of raw HTML, skipping comments, `code` and fences.
// -> [{ name, close, attrs, start, end }]
export function scanDetailsTags(value) {
  const tags = []
  let i = 0
  while (i < value.length) {
    const ch = value[i]
    if (ch === '<') {
      if (value.startsWith('<!--', i)) {
        const end = value.indexOf('-->', i + 4)
        i = end < 0 ? value.length : end + 3
        continue
      }
      TAG_AT.lastIndex = i
      const m = TAG_AT.exec(value)
      if (m) {
        tags.push({ name: m[2].toLowerCase(), close: m[1] === '/', attrs: m[3], start: i, end: TAG_AT.lastIndex })
        i = TAG_AT.lastIndex
        continue
      }
    } else if (ch === '`' || ch === '~') {
      i = skipCode(value, i)
      continue
    }
    i++
  }
  return tags
}

// Where scanning resumes after the backtick or tilde run at `i`: past the code it opens,
// or just past the run when it opens none. A code span has to close on its own line.
function skipCode(value, i) {
  const ch = value[i]
  let n = 1
  while (value[i + n] === ch) n++
  const lineStart = value.lastIndexOf('\n', i - 1) + 1
  if (n >= 3 && !value.slice(lineStart, i).trim()) {
    const close = new RegExp(`\\n[ \\t]*${ch}{${n},}[ \\t]*(?=\\r?\\n|$)`, 'g')
    close.lastIndex = i + n
    return close.exec(value) ? close.lastIndex : value.length
  }
  if (ch === '~') return i + n
  const lineEnd = value.indexOf('\n', i)
  const stop = lineEnd < 0 ? value.length : lineEnd
  for (let j = i + n; j < stop; ) {
    if (value[j] !== '`') {
      j++
      continue
    }
    let run = 1
    while (value[j + run] === '`') run++
    if (run === n) return j + run
    j += run
  }
  return i + n
}

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>`]+))?/g
const WHOLE_ATTR = new RegExp(`\\s*(${ATTR.source})(?=\\s|$)`, 'y')

// -> { open, attributes }: the `open` flag, and every other attribute as it was written.
export function parseDetailsAttrs(raw) {
  let open = false
  const rest = []
  for (const m of String(raw || '').matchAll(ATTR)) {
    if (m[1].toLowerCase() === 'open') open = true
    else rest.push(m[0])
  }
  return { open, attributes: rest.join(' ') }
}

// Attributes as they may be written into a tag: whole `name` and `name=value` parts, up to
// the first thing that is neither. Pasted HTML can claim any text to be attributes, so no
// event handlers, and nothing that ends the tag, or its HTML block, early.
export function safeDetailsAttrs(raw) {
  const text = String(raw || '')
  const kept = []
  WHOLE_ATTR.lastIndex = 0
  for (let m; (m = WHOLE_ATTR.exec(text)); ) if (!/^on/i.test(m[2])) kept.push(m[1])
  return parseDetailsAttrs(kept.join(' ')).attributes.replace(/\s*[\r\n]\s*/g, ' ').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// The heading level of a summary, 0 for none.
export const summaryLevel = (value) => (Number.isInteger(Number(value)) && value >= 1 && value <= 6 ? Number(value) : 0)

// ------------------------------------------------------------ positions

const lineCount = (s) => s.split('\n').length - 1

// The source point `index` characters into an html node. At the top level the node's value
// is the source slice itself; inside a quote or a list the parser removed a prefix from
// each line, so the column is found from the end of the source line.
function pointIn(html, index, source) {
  const pos = html.position
  if (!pos) return undefined
  if (index <= 0) return { ...pos.start }
  if (index >= html.value.length) return { ...pos.end }
  const before = html.value.slice(0, index)
  const rows = lineCount(before)
  if (!rows) return { line: pos.start.line, column: pos.start.column + index, offset: pos.start.offset + index }
  const col = index - before.lastIndexOf('\n') - 1
  if (isVerbatim(html, source)) return { line: pos.start.line + rows, column: col + 1, offset: pos.start.offset + index }
  if (typeof source !== 'string') return undefined
  let at = pos.start.offset
  for (let n = 0; n < rows; n++) at = source.indexOf('\n', at) + 1
  const end = source.indexOf('\n', at)
  const row = source.slice(at, end < 0 ? source.length : end)
  const prefix = row.length - html.value.split('\n')[rows].length
  return { line: pos.start.line + rows, column: prefix + col + 1, offset: at + prefix + col }
}

const isVerbatim = (html, source) =>
  !!html.position && typeof source === 'string' && source.slice(html.position.start.offset, html.position.end.offset) === html.value

// Move a separately parsed piece of source back to where it came from, or drop its
// positions when there is no exact place to move it to.
function relocate(nodes, origin) {
  const move = (p) => ({
    line: p.line + origin.line - 1,
    column: p.line === 1 ? p.column + origin.column - 1 : p.column,
    offset: p.offset + origin.offset,
  })
  const walk = (node) => {
    if (node.position) {
      if (origin) node.position = { start: move(node.position.start), end: move(node.position.end) }
      else delete node.position
    }
    node.children?.forEach(walk)
  }
  nodes.forEach(walk)
  return nodes
}

// ------------------------------------------------------------ folding

const htmlOf = (node) => {
  if (node?.type === 'html') return node
  if (node?.type === 'paragraph' && node.children?.length === 1 && node.children[0].type === 'html') return node.children[0]
  return null
}

// `parseMarkdown(text)` -> mdast root, run through the same plugins as the document.
export function foldDetailsTree(tree, { source, parseMarkdown }) {
  const walk = (node) => {
    if (!Array.isArray(node.children)) return
    node.children.forEach(walk)
    if (FLOW_PARENTS.has(node.type)) node.children = foldBlocks(node.children, { source, parseMarkdown })
  }
  walk(tree)
  return tree
}

function foldBlocks(children, env) {
  // Flatten into a stream of tags, the raw text between them, and all other blocks.
  const items = []
  let found = false
  for (const node of children) {
    const html = htmlOf(node)
    const tags = html && hasDetailsTag(html.value) ? scanDetailsTags(html.value) : []
    if (!tags.length) {
      items.push({ kind: 'node', node })
      continue
    }
    let at = 0
    const raw = (end) => end > at && items.push({ kind: 'raw', node, html, start: at, end })
    for (const tag of tags) {
      raw(tag.start)
      items.push({ kind: 'tag', node, html, ...tag })
      at = tag.end
      if (tag.name === 'details') found = true
    }
    raw(html.value.length)
  }
  if (!found) return children

  // Pair every `<details>` with the `</details>` that closes it: open index -> close index.
  const pairs = new Map()
  const stack = []
  items.forEach((it, i) => {
    if (it.kind !== 'tag' || it.name !== 'details') return
    if (!it.close) stack.push(i)
    else if (stack.length) pairs.set(stack.pop(), i)
  })
  return pairs.size ? buildBlocks(items, 0, items.length, pairs, env) : children
}

function buildBlocks(items, from, to, pairs, env) {
  const out = []
  let left = null // raw text of one html node that belongs to no toggle: { it, start, end }
  const flush = () => {
    if (left) out.push(...leftover(left, env))
    left = null
  }
  for (let i = from; i < to; i++) {
    const it = items[i]
    if (it.kind === 'node') {
      flush()
      out.push(it.node)
      continue
    }
    if (pairs.has(i)) {
      const close = pairs.get(i)
      const node = buildDetails(items, i, close, pairs, env)
      if (node) {
        flush()
        out.push(node)
        i = close
        continue
      }
      pairs.delete(i) // not a toggle after all: its tags stay as they are
    }
    if (left && left.it.html === it.html && left.end === it.start) left.end = it.end
    else {
      flush()
      left = { it, start: it.start, end: it.end }
    }
  }
  flush()
  return out
}

// What remains of an html node around the toggles in it. Text directly after `</details>`
// is part of that HTML block in CommonMark; it is read as the Markdown it was meant to be.
function leftover({ it, start, end }, env) {
  if (start === 0 && end === it.html.value.length) return [it.node]
  const text = it.html.value.slice(start, end)
  if (!text.trim()) return []
  if (hasOpenFence(text)) {
    const html = { type: 'html', value: text.trim() }
    const position = span(it.html, start + text.length - text.trimStart().length, start + text.trimEnd().length, env.source)
    return [{ type: 'paragraph', children: [html], ...(position && { position }) }]
  }
  // An indented toggle indents its text too, and four columns would read as a code block.
  const indent = commonIndent(text.split('\n').slice(start ? 1 : 0))
  if (indent.length >= 4 || indent.includes('\t')) {
    const flat = text.split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n')
    const nodes = relocate(env.parseMarkdown(flat).children, null)
    if (nodes.length === 1) {
      const lead = text.length - text.trimStart().length
      const position = span(it.html, start + lead, start + text.trimEnd().length, env.source)
      if (position) nodes[0].position = position
    }
    return nodes
  }
  const origin = isVerbatim(it.html, env.source) ? pointIn(it.html, start, env.source) : null
  return relocate(env.parseMarkdown(text).children, origin)
}

// The HTML block ended at a blank line in the middle of a fence, so this is half of one.
function hasOpenFence(text) {
  let open = null
  for (const line of text.split('\n')) {
    const run = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.trimEnd())
    if (!run) continue
    if (!open) open = run[1]
    else if (run[1][0] === open[0] && run[1].length >= open.length && !run[2].trim()) open = null
  }
  return !!open
}

function commonIndent(lines) {
  const leads = lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)[0])
  if (!leads.length) return ''
  return leads.reduce((a, b) => {
    let n = 0
    while (n < a.length && a[n] === b[n]) n++
    return a.slice(0, n)
  })
}

function span(html, start, end, source) {
  const a = pointIn(html, start, source)
  const b = pointIn(html, end, source)
  return a && b ? { start: a, end: b } : undefined
}

function buildDetails(items, o, c, pairs, env) {
  let s = -1
  let e = -1
  for (let i = o + 1; i < c; i++) {
    if (pairs.has(i)) {
      i = pairs.get(i) // a summary inside a nested toggle is that toggle's own
      continue
    }
    const it = items[i]
    if (it.kind !== 'tag' || it.name !== 'summary') continue
    if (!it.close && s < 0) s = i
    else if (it.close && s >= 0) {
      e = i
      break
    }
  }
  if (s >= 0 && e < 0) return null

  let summary = { type: 'detailsSummary', level: 0, attributes: '', children: [] }
  let body
  if (s < 0) body = buildBlocks(items, o + 1, c, pairs, env)
  else {
    const read = readSummary(items.slice(s + 1, e), env)
    if (!read) return null
    summary = { ...summary, ...read, attributes: parseSummaryAttrs(items[s].attrs) }
    const start = pointIn(items[s].html, items[s].start, env.source)
    const end = pointIn(items[e].html, items[e].end, env.source)
    if (start && end) summary.position = { start, end }
    body = [...buildBlocks(items, o + 1, s, pairs, env), ...buildBlocks(items, e + 1, c, pairs, env)]
  }
  const node = {
    type: 'details',
    ...parseDetailsAttrs(items[o].attrs),
    children: [summary, { type: 'detailsContent', children: body }],
  }
  const start = pointIn(items[o].html, items[o].start, env.source)
  const end = pointIn(items[c].html, items[c].end, env.source)
  if (start && end) node.position = { start, end }
  return node
}

const parseSummaryAttrs = (raw) => [...String(raw || '').matchAll(ATTR)].map((m) => m[0]).join(' ')

// The content between the summary tags -> { level, children }, or null when it holds
// blocks a single line cannot show.
function readSummary(items, env) {
  const parts = []
  let level = 0
  for (const it of items) {
    if (it.kind === 'raw') {
      const read = parseSummaryInline(it.html.value.slice(it.start, it.end), env.parseMarkdown)
      if (read.level) level = read.level
      if (read.children.length) parts.push(read.children)
      continue
    }
    if (it.kind !== 'node') return null
    if (it.node.type === 'heading') level = it.node.depth
    else if (it.node.type !== 'paragraph') return null
    if (it.node.children?.length) parts.push(foldInlineHtml(it.node.children))
  }
  if (level && parts.length > 1) return null
  return { level, children: parts.flatMap((p, i) => (i ? [{ type: 'break' }, ...p] : p)) }
}

// Summary text as inline nodes: Markdown, and the plain HTML that means the same.
// `<summary><h3>Title</h3></summary>` is a common way to size a summary, kept as `level`.
export function parseSummaryInline(raw, parseMarkdown) {
  let text = raw.replace(/\s*\r?\n\s*/g, ' ').trim()
  const heading = /^<h([1-6])>((?:(?!<\/?h[1-6]\b)[\s\S])*)<\/h\1\s*>$/i.exec(text)
  const level = heading ? Number(heading[1]) : 0
  if (heading) text = heading[2].trim()
  if (!text) return { level, children: [] }
  text = text.replace(/(?<!`)(`+)(?!`)(?:[^`]|(?!\1(?!`))`)*?(?<!`)\1(?!`)|<code>([^<]+)<\/code>/gi, (all, ticks, code) =>
    ticks ? all : codeSpan(decodeEntities(code)),
  )
  // The bracket keeps "1. Setup" or "# Title" from starting a block, and counts as
  // punctuation, so emphasis right after it opens the way it does at a line start.
  const inline = parseMarkdown(`(${text}`).children[0]?.children
  if (inline?.[0]?.type !== 'text' || inline[0].value[0] !== '(') return { level, children: [{ type: 'text', value: decodeEntities(text) }] }
  inline[0].value = inline[0].value.slice(1)
  if (!inline[0].value) inline.shift()
  return { level, children: foldInlineHtml(relocate(inline, null)) }
}

function codeSpan(value) {
  const runs = (value.match(/`+/g) || []).map((r) => r.length)
  let n = 1
  while (runs.includes(n)) n++
  const pad = /^`|`$|^ .*[^ ].* $/.test(value) ? ' ' : ''
  return '`'.repeat(n) + pad + value + pad + '`'.repeat(n)
}

const INLINE_TAGS = { b: 'strong', strong: 'strong', i: 'emphasis', em: 'emphasis', del: 'delete', s: 'delete', strike: 'delete', a: 'link' }

// Turn `<b>…</b>` and friends among inline siblings into the nodes Markdown has for them.
// A tag with attributes there is no room for, or without its partner, is left as HTML.
function foldInlineHtml(nodes) {
  const out = []
  const open = []
  for (const node of nodes) {
    if (node.children) node.children = foldInlineHtml(node.children)
    const m = node.type === 'html' && /^<(\/?)([a-z][a-z0-9]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>$/i.exec(node.value.trim())
    if (!m) {
      out.push(node)
      continue
    }
    const name = m[2].toLowerCase()
    const attrs = htmlAttrs(m[3])
    const only = (...keys) => Object.keys(attrs).every((k) => keys.includes(k))
    if (!m[1] && name === 'br' && only()) out.push({ type: 'break' })
    else if (!m[1] && name === 'img' && attrs.src && only('src', 'alt', 'title'))
      out.push({ type: 'image', url: attrs.src, alt: attrs.alt || '', title: attrs.title || null })
    else if (!m[1] && INLINE_TAGS[name] && (name === 'a' ? attrs.href && only('href', 'title') : only())) {
      open.push({ name, attrs, at: out.length })
      out.push(node)
    } else if (m[1] && INLINE_TAGS[name]) {
      const k = open.findLastIndex((t) => t.name === name)
      const start = k < 0 ? null : open[k]
      if (!start || start.at === out.length - 1) {
        out.push(node)
        continue
      }
      open.length = k
      const children = out.splice(start.at).slice(1)
      const type = INLINE_TAGS[name]
      const extra = type === 'link' ? { url: start.attrs.href, title: start.attrs.title || null } : type === 'delete' ? {} : { marker: '*' }
      out.push({ type, ...extra, children })
    } else out.push(node)
  }
  return out
}

function htmlAttrs(raw) {
  const attrs = {}
  for (const m of raw.matchAll(ATTR)) attrs[m[1].toLowerCase()] = decodeEntities((m[2] || '').replace(/^(["'])([\s\S]*)\1$/, '$2'))
  return attrs
}

const NAMED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' }
export function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos|nbsp));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()]
    const code = hex ? parseInt(hex, 16) : Number(dec)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all
  })
}

// ------------------------------------------------------------ writing

const escapeCode = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = (s) => escapeCode(String(s ?? '')).replace(/"/g, '&quot;')

const plainText = (nodes) => nodes.map((n) => (n.type === 'text' ? n.value : n.children ? plainText(n.children) : '')).join('')

// GitHub reads what sits between the summary tags as HTML, where `**bold**` would show its
// asterisks, so a summary is written with tags. Characters our own parser would read as
// Markdown become entities, which are right in both readings; ordinary text has none.
function summaryHtml(nodes) {
  const all = plainText(nodes)
  const many = (ch) => all.split(ch).length > 2
  const pairs = new Set(['*', '_', '~', '`'].filter(many))
  if (/\$\$|\$(?=\S)[^$]*[^\s$]\$(?!\d)/.test(all)) pairs.add('$')
  const brackets = /\](?:\(|\[)|\[\^/.test(all)
  const text = (value) =>
    value.replace(/\s*\n\s*/g, ' ').replace(/[&<\\[*_~`$]/g, (ch, i, s) => {
      const next = s.slice(i + 1)
      if (ch === '&') return /^(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(next) ? '&amp;' : ch
      if (ch === '<') return /^[a-z/!?]/i.test(next) ? '&lt;' : ch
      if (ch === '\\') return /^[!-/:-@[-`{-~]/.test(next) ? '&#92;' : ch
      if (ch === '[') return brackets ? '&#91;' : ch
      if (ch === '_' && /[\p{L}\p{N}]/u.test(s[i - 1] || '') && /^[\p{L}\p{N}]/u.test(next)) return ch
      return pairs.has(ch) ? `&#${ch.charCodeAt(0)};` : ch
    })
  const write = (node) => {
    const inner = () => node.children.map(write).join('')
    switch (node.type) {
      case 'text':
        return text(node.value)
      case 'strong':
        return `<strong>${inner()}</strong>`
      case 'emphasis':
        return `<em>${inner()}</em>`
      case 'delete':
        return `<del>${inner()}</del>`
      case 'inlineCode':
        return `<code>${escapeCode(node.value || '')}</code>`
      case 'link':
        return `<a href="${escapeAttr(node.url)}"${node.title ? ` title="${escapeAttr(node.title)}"` : ''}>${inner()}</a>`
      case 'image':
        return `<img src="${escapeAttr(node.url)}" alt="${escapeAttr(node.alt)}"${node.title && node.title !== node.alt ? ` title="${escapeAttr(node.title)}"` : ''}>`
      case 'break':
        return '<br>'
      case 'inlineMath':
        return `$${(node.value || '').replace(/<(?=[a-z/!?])/gi, '< ')}$`
      case 'footnoteReference':
        return `[^${node.label || node.identifier}]`
      case 'html':
        return hasDetailsTag(node.value) ? escapeCode(node.value) : (node.value || '').replace(/\s*\n\s*/g, ' ')
      default:
        return node.children ? inner() : text(node.value || '')
    }
  }
  return nodes.map(write).join('').trim()
}

const withAttrs = (name, attributes) => [name, safeDetailsAttrs(attributes)].filter(Boolean).join(' ')

function writeSummary(node) {
  const inner = summaryHtml(node?.children || [])
  const level = summaryLevel(node?.level)
  const sized = level ? `<h${level}>${inner}</h${level}>` : inner
  return `<${withAttrs('summary', node?.attributes)}>${sized}</summary>`
}

// remark-stringify handlers. The blank lines around the body are what make GitHub and
// every other CommonMark renderer read it as Markdown.
export const detailsHandlers = {
  details(node, _parent, state, info) {
    const exit = state.enter('details')
    const tracker = state.createTracker(info)
    const summary = node.children?.find((c) => c.type === 'detailsSummary')
    const content = node.children?.find((c) => c.type === 'detailsContent')
    let value = tracker.move(`<${withAttrs('details', node.attributes)}${node.open ? ' open' : ''}>\n${writeSummary(summary)}\n\n`)
    if (content?.children?.length) {
      state.bulletLastUsed = undefined // a list in here is not next to a list outside
      const body = state.containerFlow(content, tracker.current())
      if (body.trim()) value += tracker.move(`${body}\n\n`)
    }
    exit()
    return `${value}</details>`
  },
  // Only reached for a stray node; inside `details` they are written above.
  detailsSummary: (node) => writeSummary(node),
  detailsContent: (node, _parent, state, info) => state.containerFlow(node, info),
}

// An HTML block runs on until a blank line, so a toggle always gets one on both sides,
// also in a tight list.
export function detailsJoin(left, right) {
  return left.type === 'details' || right.type === 'details' ? 1 : undefined
}
