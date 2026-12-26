// Collapsible toggles: `<details>` / `<summary>` as real blocks in the editor. Shared by
// standalone RightMD (web/src/editor.js) and the T3 Code extension
// (t3code/src/web/editor-panel.js). The Markdown reading and writing is in
// web/src/details-markdown.js.
//
// Open or closed on screen is a view matter, separate from `attrs.open` in the document:
// - `attrs.open` mirrors `<details open>` in the source and only sets the starting state.
// - What the person sees lives in `expanded`, keyed by document node. Clicking the chevron
//   changes that and the DOM, never the document, so reading a file cannot make it dirty,
//   start an autosave or add an undo step.
// - ProseMirror replaces node objects on every edit, so a plugin carries the state over to
//   the new ones, also when an agent's edit reloads the whole document.
import { editorViewCtx, remarkCtx, remarkStringifyOptionsCtx } from '@milkdown/kit/core'
import { blockConfig } from '@milkdown/kit/plugin/block'
import { blockContainerTypes } from '@milkdown/kit/preset/commonmark'
import { extendListItemSchemaForTask } from '@milkdown/kit/preset/gfm'
import { Fragment } from '@milkdown/kit/prose/model'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@milkdown/kit/prose/state'
import { $nodeSchema, $prose, $remark, $shortcut, $view } from '@milkdown/kit/utils'

import {
  DETAILS_CONTAINER_TYPES,
  detailsHandlers,
  detailsJoin,
  foldDetailsTree,
  hasDetailsTag,
  safeDetailsAttrs,
  summaryLevel,
} from './details-markdown.js'
import { lcsMatch, pairEdited } from './preserve.js'

// ------------------------------------------------------------ open state

const expanded = new WeakMap() // document node -> is it open on screen

export const isDetailsNode = (node) => node?.type?.name === 'details'

export function isDetailsExpanded(node) {
  return expanded.get(node) ?? !!node?.attrs?.open
}

// A toggle the person just made opens, so there is somewhere to type. The source still
// says plain `<details>`.
export function markDetailsExpanded(node, open = true) {
  expanded.set(node, open)
  return node
}

const detailsKey = new PluginKey('rightmd-details')

function collectDetails(doc) {
  const found = []
  doc.descendants((node, pos) => {
    if (isDetailsNode(node)) found.push({ node, pos })
    return !node.isTextblock
  })
  return found
}

// Give every toggle in the new document the state its predecessor had: the same node,
// then the same place, then (the whole document was swapped) the same summary in order.
function carryExpanded(prev, next, tr) {
  const at = new Map(next.map((e) => [e.pos, e]))
  const kept = new Set(next.filter((e) => expanded.has(e.node)).map((e) => e.node))
  const waiting = new Set(next.filter((e) => !kept.has(e.node)))
  const carry = (from, to) => {
    waiting.delete(to)
    // The source itself changed between `<details>` and `<details open>`: follow it.
    if (from.node.attrs.open === to.node.attrs.open) expanded.set(to.node, isDetailsExpanded(from.node))
  }
  const orphans = prev.filter((e) => {
    if (kept.has(e.node)) return false
    const moved = tr.mapping.mapResult(e.pos, 1)
    const to = moved.deletedAfter ? undefined : at.get(moved.pos)
    if (!to || !waiting.has(to)) return true
    carry(e, to)
    return false
  })
  const fresh = [...waiting]
  if (!orphans.length || !fresh.length) return
  const title = (e) => e.node.firstChild.textContent
  const same = lcsMatch(orphans.map(title), fresh.map(title))
  const pairs = orphans.length === fresh.length ? new Map([...same, ...pairEdited(same, orphans.length, fresh.length)]) : same
  for (const [to, from] of pairs) carry(orphans[from], fresh[to])
}

// The details nodes around a position whose content, not summary, holds it. Outermost first.
function detailsAround($pos) {
  const found = []
  for (let d = 1; d <= $pos.depth; d++)
    if ($pos.node(d).type.name === 'details_content') found.push({ node: $pos.node(d - 1), pos: $pos.before(d - 1) })
  return found
}

const hiddenIn = ($pos) => detailsAround($pos).find((d) => !isDetailsExpanded(d.node))
const summaryEnd = ({ node, pos }) => pos + 1 + node.firstChild.nodeSize - 1

// Input methods type into the page directly, and ProseMirror reads the result back. Over a
// selection that crosses a toggle's edge the browser first tears the toggle's elements
// apart, and text that was never selected goes with them. Delete such a selection through
// the document before that, so the browser only ever inserts at a caret.
function clearAcrossEdge(view) {
  const { selection } = view.state
  const { $from, $to } = selection
  if (!(selection instanceof TextSelection) || $from.sameParent($to)) return false
  const inToggle = ($pos) => inSummary($pos) || detailsAround($pos).length > 0
  if (inToggle($from) || inToggle($to)) view.dispatch(view.state.tr.deleteSelection())
  return false
}

const detailsStatePlugin = $prose(
  () =>
    new Plugin({
      key: detailsKey,
      state: {
        init: (_, state) => collectDetails(state.doc),
        apply(tr, prev) {
          if (!tr.docChanged) return prev
          const next = collectDetails(tr.doc)
          carryExpanded(prev, next, tr)
          return next
        },
      },
      props: {
        handleDOMEvents: {
          compositionstart: clearAcrossEdge,
          beforeinput: (view, e) => /^insert(Text|CompositionText|ReplacementText)$/.test(e.inputType) && clearAcrossEdge(view),
        },
      },
      // Reloading the document maps the caret to wherever fits, which may be the hidden
      // body of the last toggle. Nobody put it there: move it to the summary rather than
      // let the rule below open that toggle.
      appendTransaction(trs, old, state) {
        if (!trs.some((tr) => tr.docChanged) || trs.some((tr) => tr.selectionSet) || hiddenIn(old.selection.$from)) return null
        const { selection } = state
        const hidden = hiddenIn(selection.$from) || hiddenIn(selection.$to)
        if (!hidden || !selection.empty) return null
        return state.tr.setSelection(TextSelection.create(state.doc, summaryEnd(hidden))).setMeta('addToHistory', false)
      },
      view: () => ({
        update(view, before) {
          const { doc, selection } = view.state
          if (doc !== before.doc) syncViews(view)
          // Never leave the caret in text that cannot be seen: undo, find, arrow keys and
          // joins can all put it inside a closed toggle.
          if (doc === before.doc && selection.eq(before.selection)) return
          if (!(selection instanceof TextSelection || selection instanceof NodeSelection)) return
          for (const $pos of [selection.$from, selection.$to]) for (const d of detailsAround($pos)) setExpanded(view, d.pos, true)
        },
      }),
    }),
)

// ProseMirror keeps a node view as it is when the new node only equals the old one, so
// after a document change each view is brought in line with the state of its node.
function syncViews(view) {
  for (const { node, pos } of detailsKey.getState(view.state) || []) viewOf.get(view.nodeDOM(pos))?.sync(node)
}

// Put every toggle back to what its source says, for opening a file from scratch.
export function resetDetails(view) {
  for (const { node } of detailsKey.getState(view.state) || []) expanded.delete(node)
  syncViews(view)
}

function setExpanded(view, pos, open) {
  const node = view?.state?.doc.nodeAt(pos)
  if (!isDetailsNode(node)) return
  expanded.set(node, open)
  viewOf.get(view.nodeDOM?.(pos))?.sync(node)
}

// ------------------------------------------------------------ schema

export const detailsSchema = $nodeSchema('details', () => ({
  group: 'block',
  content: 'details_summary details_content',
  defining: true,
  attrs: {
    open: { default: false, validate: 'boolean' },
    // Any other attributes of the tag, as written, so an edit does not lose them.
    attributes: { default: '', validate: 'string' },
  },
  // `open` on the copied element keeps the body visible wherever it is pasted; the real
  // value travels next to it.
  toDOM: (node) => [
    'details',
    { 'data-type': 'details', 'data-source-open': String(node.attrs.open), 'data-source-attributes': node.attrs.attributes || null, open: '' },
    0,
  ],
  parseDOM: [
    {
      tag: 'details',
      getAttrs: (dom) => ({
        open: dom.dataset.sourceOpen ? dom.dataset.sourceOpen === 'true' : dom.hasAttribute('open'),
        attributes: safeDetailsAttrs(dom.dataset.sourceAttributes),
      }),
    },
  ],
  parseMarkdown: {
    match: ({ type }) => type === 'details',
    runner: (state, node, type) => {
      state.openNode(type, { open: !!node.open, attributes: node.attributes || '' }).next(node.children).closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'details',
    runner: (state, node) => {
      // A selection inside a toggle is cut out with only the half it touches. That is a
      // passage, not a toggle: write the text without the tags around it.
      if (node.childCount === 1) {
        const part = node.firstChild
        if (part.type.name === 'details_summary') state.openNode('paragraph').next(part.content).closeNode()
        else state.next(part.content)
        return
      }
      state.openNode('details', undefined, { open: node.attrs.open, attributes: node.attrs.attributes }).next(node.content).closeNode()
    },
  },
}))

export const detailsSummarySchema = $nodeSchema('details_summary', () => ({
  content: 'inline*',
  defining: true,
  selectable: false,
  attrs: {
    level: { default: 0, validate: 'number' }, // <summary><h3>…</h3></summary>
    attributes: { default: '', validate: 'string' },
  },
  toDOM: (node) => ['summary', { 'data-type': 'details-summary', 'data-level': node.attrs.level || null }, 0],
  parseDOM: [{ tag: 'summary', getAttrs: (dom) => ({ level: summaryLevel(dom.dataset.level) }) }],
  parseMarkdown: {
    match: ({ type }) => type === 'detailsSummary',
    runner: (state, node, type) => {
      state.openNode(type, { level: node.level || 0, attributes: node.attributes || '' }).next(node.children).closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'details_summary',
    runner: (state, node) => {
      state.openNode('detailsSummary', undefined, { level: node.attrs.level, attributes: node.attrs.attributes }).next(node.content).closeNode()
    },
  },
}))

const isEmptyParagraph = (node) => node?.type.name === 'paragraph' && node.content.size === 0

export const detailsContentSchema = $nodeSchema('details_content', () => ({
  content: 'block+',
  defining: true,
  selectable: false,
  toDOM: () => ['div', { 'data-type': 'details-content' }, 0],
  parseDOM: [{ tag: 'div[data-type="details-content"]' }],
  parseMarkdown: {
    match: ({ type }) => type === 'detailsContent',
    runner: (state, node, type) => {
      state.openNode(type).next(node.children).closeNode()
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'details_content',
    // Empty paragraphs at the end are where the caret goes, not content.
    runner: (state, node) => {
      let n = node.childCount
      while (n && isEmptyParagraph(node.child(n - 1))) n--
      const blocks = []
      for (let i = 0; i < n; i++) blocks.push(node.child(i))
      state.openNode('detailsContent').next(Fragment.from(blocks)).closeNode()
    },
  },
}))

// A list item has to start with a paragraph, so `- <details>` gets an empty one in front.
// It is not in the source; leave it out when writing.
function patchListItemSchema(factory) {
  return (ctx) => {
    const spec = factory(ctx)
    const { runner } = spec.toMarkdown
    return {
      ...spec,
      toMarkdown: {
        ...spec.toMarkdown,
        runner: (state, node) => {
          const bare = node.attrs.checked == null && isEmptyParagraph(node.firstChild) && isDetailsNode(node.maybeChild(1))
          runner(state, bare ? node.copy(node.content.cut(node.firstChild.nodeSize)) : node)
        },
      },
    }
  }
}

// ------------------------------------------------------------ Markdown

export const remarkDetailsPlugin = $remark('rightmdDetails', (ctx) => () => (tree, file) => {
  const source = typeof file?.value === 'string' ? file.value : undefined
  if (source !== undefined && !hasDetailsTag(source)) return
  const remark = ctx.get(remarkCtx)
  if (source !== undefined) fillPositions(tree, () => remark.parse(source))
  foldDetailsTree(tree, { source, parseMarkdown: (text) => remark.runSync(remark.parse(text), text) })
})

// Crepe rebuilds some blocks (a lone image, `$$` math) without a source position. The
// lossless writeback falls back to the raw parse for those, which has no folded toggles
// in it, so give them their position back here.
function fillPositions(tree, parse) {
  const blocks = (root) => root.children.filter((n) => n.type !== 'definition')
  const kids = blocks(tree)
  if (kids.every((n) => n.position)) return
  const raw = blocks(parse())
  if (raw.length === kids.length) kids.forEach((n, i) => (n.position ??= raw[i].position))
}

// ------------------------------------------------------------ node views

const viewOf = new WeakMap() // .rmd-details element -> DetailsView

class DetailsView {
  constructor(node, view, getPos) {
    this.node = node
    this.view = view
    this.getPos = getPos
    this.dom = this.contentDOM = document.createElement('div')
    this.dom.className = 'rmd-details'
    this.dom.dataset.type = 'details'
    viewOf.set(this.dom, this)
    this.sync(node)
  }

  sync(node) {
    this.node = node
    this.open = isDetailsExpanded(node)
    const open = String(this.open)
    if (this.dom.dataset.open !== open) this.dom.dataset.open = open
    this.dom.querySelector(':scope > .rmd-details-summary > .rmd-details-toggle')?.setAttribute('aria-expanded', open)
  }

  update(node) {
    if (node.type !== this.node.type) return false
    this.sync(node)
    return true
  }

  setOpen(open) {
    const { view } = this
    const pos = this.getPos()
    if (pos === undefined || open === this.open) return
    setExpanded(view, pos, open)
    if (open) return
    // Closing over the caret would leave it typing into hidden text.
    const { selection } = view.state
    const at = { node: this.node, pos }
    const body = pos + 1 + this.node.firstChild.nodeSize
    const inside = (p) => p > body && p < pos + this.node.nodeSize
    if (inside(selection.from) || inside(selection.to))
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, summaryEnd(at))).setMeta('addToHistory', false))
  }

  ignoreMutation(m) {
    return m.type === 'attributes' && m.target === this.dom
  }
}

const CHEVRON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.75 10.25 8 6 12.25"/></svg>'

class SummaryView {
  constructor(node, view, getPos, t) {
    this.node = node
    this.view = view
    this.t = t
    this.dom = document.createElement('div')
    this.dom.className = 'rmd-details-summary'
    this.dom.dataset.type = 'details-summary'
    this.button = document.createElement('button')
    this.button.type = 'button'
    this.button.className = 'rmd-details-toggle'
    this.button.contentEditable = 'false'
    this.button.innerHTML = CHEVRON
    this.contentDOM = document.createElement('div')
    this.contentDOM.className = 'rmd-details-title'
    this.dom.append(this.button, this.contentDOM)

    const parent = view.state.doc.resolve(getPos()).parent
    this.button.setAttribute('aria-expanded', String(isDetailsExpanded(parent)))
    this.sync()

    // Pressing the chevron must not move the caret or take the focus out of the text.
    this.button.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    this.button.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      this.details?.setOpen(!this.details.open)
    })
    this.dom.addEventListener('mousedown', (e) => {
      this.down = { x: e.clientX, y: e.clientY }
    })
    this.dom.addEventListener('click', (e) => this.onRowClick(e))
  }

  get details() {
    return viewOf.get(this.dom.parentElement)
  }

  // Reading: the whole row is the button. Editing: a click opens a closed toggle, and on an
  // open one only places the caret, since the text is there to be edited.
  onRowClick(e) {
    const { details, down, view } = this
    if (!details || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return
    if (view.editable) {
      if (details.open) return
      details.setOpen(true)
      if (!view.hasFocus()) view.focus()
      return
    }
    if (e.target.closest?.('a[href]')) return
    details.setOpen(!details.open)
  }

  // The labels are read again on each update, so they follow a language switch.
  sync() {
    const label = this.t('details.toggle')
    this.button.title = label
    this.button.setAttribute('aria-label', label)
    this.contentDOM.dataset.placeholder = this.t('details.placeholder')
    this.contentDOM.classList.toggle('is-empty', this.node.content.size === 0)
    if (this.node.attrs.level) this.dom.dataset.level = this.node.attrs.level
    else delete this.dom.dataset.level
  }

  update(node) {
    if (node.type !== this.node.type) return false
    this.node = node
    this.sync()
    return true
  }

  stopEvent(e) {
    return e.target instanceof Node && this.button.contains(e.target)
  }

  ignoreMutation(m) {
    if (m.type === 'selection') return false
    return !this.contentDOM.contains(m.target) || (m.type === 'attributes' && m.target === this.contentDOM)
  }
}

class ContentView {
  constructor() {
    this.dom = this.contentDOM = document.createElement('div')
    this.dom.className = 'rmd-details-content'
    this.dom.dataset.type = 'details-content'
  }
}

// Open whatever hides document position `pos`: every closed toggle whose body it is in, and
// the toggle that starts there. A hit in a summary is already visible and opens nothing.
// Returns whether anything had to open. By position, because the element drawn for it is
// not safe to hold on to: a table, for one, is drawn anew whenever a mark lands in it.
export function expandDetailsAt(view, pos) {
  const { doc } = view.state
  if (pos > doc.content.size) return false
  const closed = [...detailsAround(doc.resolve(pos)), { node: doc.nodeAt(pos), pos }].filter((d) => isDetailsNode(d.node) && !isDetailsExpanded(d.node))
  for (const d of closed) setExpanded(view, d.pos, true)
  return closed.length > 0
}

// Code drawn while hidden lays its lines out again some frames after it shows, and a mark
// on the old lines is gone. Repeat `step` each frame until that is over.
export function whileSettling(alive, step) {
  const until = performance.now() + 1000
  const tick = () => {
    if (!alive() || performance.now() > until) return
    step()
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

// ------------------------------------------------------------ keyboard

const inSummary = ($pos) => $pos.parent.type.name === 'details_summary'

// The toggle a summary position belongs to.
const ownerOf = ($pos) => ({ node: $pos.node(-1), pos: $pos.before(-1) })

// Enter in a summary moves on to the body, taking the text after the caret along.
export function enterFromSummary(state, dispatch, view) {
  if (!(state.selection instanceof TextSelection) || !inSummary(state.selection.$from)) return false
  const tr = state.tr
  if (!state.selection.empty) tr.deleteSelection()
  const $from = tr.selection.$from
  if (!inSummary($from)) return false
  if (!dispatch) return true
  const { node, pos } = ownerOf($from)
  const owner = ownerOf(state.selection.$from)
  markDetailsExpanded(owner.node)
  setExpanded(view, owner.pos, true)
  const tail = $from.parent.content.cut($from.parentOffset)
  const body = pos + 1 + node.firstChild.nodeSize + 1
  if (tail.size) {
    const block = state.schema.nodes.paragraph.create(null, tail)
    const first = node.lastChild.firstChild
    // The waiting empty paragraph of a new toggle takes the text, instead of moving down.
    tr.replaceWith(body, body + (isEmptyParagraph(first) ? first.nodeSize : 0), block)
    tr.delete($from.pos, $from.end())
  }
  const start = tr.mapping.slice(tr.steps.length - (tail.size ? 2 : 0)).map(body, -1)
  tr.setSelection(Selection.near(tr.doc.resolve(start), 1))
  dispatch(tr.scrollIntoView())
  return true
}

// Enter on the empty last line of a body, like leaving a list.
export function enterLeavesContent(state, dispatch) {
  const { $from, empty } = state.selection
  if (!empty || !isEmptyParagraph($from.parent) || $from.depth < 3) return false
  const content = $from.node(-1)
  if (content.type.name !== 'details_content' || content.childCount < 2 || $from.index(-1) !== content.childCount - 1) return false
  if (dispatch) {
    const tr = state.tr.delete($from.before(), $from.after())
    dispatch(paragraphAfter(tr, tr.mapping.map($from.after(-2))).scrollIntoView())
  }
  return true
}

// Mod-Enter leaves the innermost toggle from anywhere in it. A table in between has its own
// Mod-Enter, which leaves the table first.
export function leaveDetails(state, dispatch) {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    const { name } = $from.node(d).type
    if (name === 'table') return false
    if (name !== 'details') continue
    dispatch?.(paragraphAfter(state.tr, $from.after(d)).scrollIntoView())
    return true
  }
  return false
}

function paragraphAfter(tr, pos) {
  tr.insert(pos, tr.doc.type.schema.nodes.paragraph.create())
  return tr.setSelection(TextSelection.create(tr.doc, pos + 1))
}

// Backspace at the start of a summary takes the toggle apart; at the start of the body it
// goes back to the summary, undoing what Enter did.
export function backspaceInDetails(state, dispatch, view) {
  const { $from, empty } = state.selection
  if (!empty || !(state.selection instanceof TextSelection) || $from.parentOffset > 0) return false
  const { schema } = state
  if (inSummary($from)) {
    const { node, pos } = ownerOf($from)
    const blocks = unwrapDetails(node, schema)
    const $pos = state.doc.resolve(pos)
    if (!$pos.parent.canReplace($pos.index(), $pos.index() + 1, Fragment.from(blocks))) return false
    if (dispatch) {
      const tr = state.tr.replaceWith(pos, pos + node.nodeSize, blocks)
      dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView())
    }
    return true
  }
  if ($from.parent.type.name !== 'paragraph' || $from.depth < 3) return false
  const content = $from.node(-1)
  if (content.type.name !== 'details_content' || $from.index(-1) !== 0) return false
  if (dispatch) {
    const tr = state.tr
    const target = $from.before(-1) - 1 // the end of the summary
    if (content.childCount > 1) tr.delete($from.before(), $from.after())
    else tr.delete($from.start(), $from.end())
    tr.insert(target, $from.parent.content)
    dispatch(tr.setSelection(TextSelection.create(tr.doc, target)).scrollIntoView())
  }
  return true
}

// A toggle as ordinary blocks: its summary, then its body.
export function unwrapDetails(node, schema) {
  const [summary, content] = [node.firstChild, node.lastChild]
  const { level } = summary.attrs
  const title =
    level && schema.nodes.heading ? schema.nodes.heading.create({ level }, summary.content) : schema.nodes.paragraph.create(null, summary.content)
  const body = []
  content.forEach((child) => body.push(child))
  return body.length === 1 && isEmptyParagraph(body[0]) ? [title] : [title, ...body]
}

// Shift-Enter in a summary. Milkdown's own command turns a second break in a row into a new
// paragraph, which a summary cannot hold.
export function breakInSummary(state, dispatch) {
  const { $from, $to } = state.selection
  if (!inSummary($from) || $from.parent !== $to.parent || !state.schema.nodes.hardbreak) return false
  dispatch?.(state.tr.replaceSelectionWith(state.schema.nodes.hardbreak.create(), false).scrollIntoView())
  return true
}

// Arrow keys step over a closed body. `dir` is 1 for down and right, -1 for up and left;
// vertical keys act only on the edge line of the block.
export const skipHidden = (dir, vertical) => (state, dispatch, view) => {
  const { $head, empty } = state.selection
  if (!empty || !(state.selection instanceof TextSelection)) return false
  const edge = dir > 0 ? $head.parent.content.size : 0
  if ($head.parentOffset !== edge && !(vertical && view?.endOfTextblock?.(dir > 0 ? 'down' : 'up'))) return false
  let from = dir > 0 ? $head.after() : $head.before()
  let target = null
  let skipped = false
  // Hop over hidden bodies until something on screen turns up.
  for (;;) {
    target = Selection.findFrom(state.doc.resolve(from), dir)
    const hidden = target && hiddenIn(dir > 0 ? target.$from : target.$to)
    if (!hidden) break
    skipped = true
    if (dir < 0) {
      target = TextSelection.create(state.doc, summaryEnd(hidden))
      break
    }
    from = hidden.pos + hidden.node.nodeSize
  }
  if (!skipped) return false
  // Nothing after a closed toggle: stay, rather than let the browser look for a place.
  if (target) dispatch?.(state.tr.setSelection(target).scrollIntoView())
  return true
}

const key = (name, command, priority = 100) => ({ key: name, priority, onRun: () => command })

export const detailsShortcut = $shortcut(() => ({
  Enter: key('Enter', (...args) => enterFromSummary(...args) || enterLeavesContent(...args)),
  'Mod-Enter': key('Mod-Enter', leaveDetails),
  'Shift-Enter': key('Shift-Enter', breakInSummary),
  Backspace: key('Backspace', backspaceInDetails),
  ArrowDown: key('ArrowDown', skipHidden(1, true)),
  ArrowRight: key('ArrowRight', skipHidden(1, false)),
  ArrowUp: key('ArrowUp', skipHidden(-1, true)),
  ArrowLeft: key('ArrowLeft', skipHidden(-1, false)),
}))

// ------------------------------------------------------------ making toggles

// Replace the text block at the caret with an empty, open toggle and start its summary.
export function insertDetails(state, dispatch) {
  const { nodes } = state.schema
  const { $from } = state.selection
  if (!$from.parent.isTextblock || $from.depth < 1) return false
  const node = markDetailsExpanded(nodes.details.createAndFill())
  const at = $from.index(-1)
  if (!$from.node(-1).canReplaceWith(at, at + 1, nodes.details)) return false
  if (dispatch) {
    const pos = $from.before()
    const tr = state.tr.replaceWith(pos, $from.after(), node)
    dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 2)).scrollIntoView())
  }
  return true
}

export const TOGGLE_GLYPH =
  '<path d="M4 4.7v6.6a.6.6 0 0 0 .98.47l4.05-3.3a.6.6 0 0 0 0-.94l-4.05-3.3A.6.6 0 0 0 4 4.7z"/><rect x="12" y="7.1" width="8.5" height="1.8" rx=".9"/><rect x="12" y="12.1" width="8.5" height="1.8" rx=".9"/><rect x="12" y="17.1" width="5.5" height="1.8" rx=".9"/>'
const TOGGLE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">${TOGGLE_GLYPH}</svg>`

// Crepe filters slash items by label only, so the label carries "Toggle" in every language.
export function addToggleSlashItem(groupBuilder, { t }) {
  let group
  try {
    group = groupBuilder.getGroup('advanced')
  } catch {
    group = groupBuilder.addGroup('advanced', 'Advanced')
  }
  group.addItem('toggle', {
    label: t('block.toggleSlash'),
    icon: TOGGLE_ICON,
    onRun: (ctx) => {
      const view = ctx.get(editorViewCtx)
      insertDetails(view.state, view.dispatch.bind(view))
      view.focus()
    },
  })
}

// ------------------------------------------------------------ outline and headings

// Visit the document's blocks in order, going into toggles but not into quotes or lists.
export function forEachBlock(doc, visit) {
  const walk = (parent, start) =>
    parent.forEach((node, offset) => {
      visit(node, start + offset)
      if (isDetailsNode(node)) walk(node.lastChild, start + offset + 1 + node.firstChild.nodeSize + 1)
    })
  walk(doc, 0)
}

// The heading a position sits under, as Markdown, looking inside the toggle first.
export function headingAbove(doc, $pos) {
  const upFrom = (parent, index) => {
    for (let i = index; i >= 0; i--) {
      const node = parent.child(i)
      if (node.type.name === 'heading') return `${'#'.repeat(node.attrs.level || 1)} ${node.textContent}`
    }
    return undefined
  }
  for (let d = $pos.depth; d > 1; d--) {
    const inner = $pos.node(d)
    const found = inner.type.name === 'details_content' && upFrom(inner, Math.min($pos.index(d), inner.childCount - 1))
    if (found) return found
  }
  return upFrom(doc, $pos.index(0))
}

// ------------------------------------------------------------ wiring

export function useDetails(editor, { t = (k) => k } = {}) {
  return editor
    .config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        handlers: { ...(prev?.handlers || {}), ...detailsHandlers },
        join: [...(prev?.join || []), detailsJoin],
      }))
      if (ctx.isInjected(blockContainerTypes.key)) ctx.update(blockContainerTypes.key, (types) => [...types, ...DETAILS_CONTAINER_TYPES])
      if (ctx.isInjected(extendListItemSchemaForTask.key)) ctx.update(extendListItemSchemaForTask.key, patchListItemSchema)
      // The block handle belongs to the toggle, not to its two halves.
      if (ctx.isInjected(blockConfig.key))
        ctx.update(blockConfig.key, (prev) => ({
          ...prev,
          filterNodes: (pos, node) => !/^details_/.test(node.type.name) && prev.filterNodes(pos, node),
        }))
    })
    .use(remarkDetailsPlugin)
    .use(detailsSchema)
    .use(detailsSummarySchema)
    .use(detailsContentSchema)
    .use(detailsStatePlugin)
    .use(detailsShortcut)
    .use($view(detailsSchema.node, () => (node, view, getPos) => new DetailsView(node, view, getPos)))
    .use($view(detailsSummarySchema.node, () => (node, view, getPos) => new SummaryView(node, view, getPos, t)))
    .use($view(detailsContentSchema.node, () => () => new ContentView()))
}
