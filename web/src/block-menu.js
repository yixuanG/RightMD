// Notion-style "Turn into" block-type menu attached to Milkdown Crepe's left
// 6-dot block handle (⠿). Shared by both the standalone web editor
// (web/src/editor.js) and the T3 Code extension (t3code/src/web/editor-panel.js).
//
// Clicking the 6-dot handle without dragging opens a compact vertical menu to
// convert the block between Text, Heading 1–4, Bulleted list, Numbered list,
// To-do list, Toggle, Code, and Quote; dragging the handle continues to reorder blocks
// natively via Milkdown's BlockProvider.
import { Fragment } from '@milkdown/kit/prose/model'
import { TextSelection } from '@milkdown/kit/prose/state'

import { TOGGLE_GLYPH, markDetailsExpanded, unwrapDetails } from './details.js'

const svg = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`

const glyph = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${inner}</svg>`

const H_GLYPH = '<path d="M3.2 5.5h1.85v5.3h5.35V5.5h1.85v13h-1.85v-5.9H5.05v5.9H3.2v-13z"/>'

export const BLOCK_MENU_ITEMS = [
  {
    kind: 'text',
    labelKey: 'block.text',
    icon: glyph(
      '<path d="M5.5 6.2c0-.55.45-1 1-1h11c.55 0 1 .45 1 1v1.7a.85.85 0 0 1-1.7 0v-.85h-3.9v10.2h1.35a.85.85 0 0 1 0 1.7h-4.5a.85.85 0 0 1 0-1.7h1.35V7.05H7.2v.85a.85.85 0 0 1-1.7 0V6.2z"/>',
    ),
  },
  {
    kind: 'h1',
    labelKey: 'block.h1',
    icon: glyph(`${H_GLYPH}<path d="M17.3 18.5v-7.6l-2.05 1.25v-1.65l2.25-1.4h1.65v9.4H17.3z"/>`),
  },
  {
    kind: 'h2',
    labelKey: 'block.h2',
    icon: glyph(
      `${H_GLYPH}<path d="M14.7 18.5v-1.35l3.35-3.25c.7-.68 1.02-1.15 1.02-1.78 0-.75-.52-1.25-1.35-1.25-.82 0-1.38.52-1.45 1.42h-1.68c.08-1.78 1.38-2.92 3.18-2.92 1.85 0 3.05 1.1 3.05 2.68 0 1.02-.5 1.82-1.55 2.82l-2.18 2.08h3.88v1.55H14.7z"/>`,
    ),
  },
  {
    kind: 'h3',
    labelKey: 'block.h3',
    icon: glyph(
      `${H_GLYPH}<path d="M17.65 18.7c-1.88 0-3.15-1-3.25-2.68h1.68c.1.78.7 1.25 1.57 1.25.92 0 1.58-.52 1.58-1.32 0-.82-.62-1.32-1.7-1.32h-.85v-1.38h.85c.92 0 1.45-.48 1.45-1.22 0-.72-.52-1.2-1.32-1.2-.82 0-1.35.48-1.42 1.18h-1.65c.08-1.6 1.32-2.65 3.1-2.65 1.8 0 2.98 1 2.98 2.48 0 1-.58 1.72-1.48 1.98 1.08.28 1.75 1.05 1.75 2.18 0 1.6-1.35 2.7-3.29 2.7z"/>`,
    ),
  },
  {
    kind: 'h4',
    labelKey: 'block.h4',
    icon: glyph(
      `${H_GLYPH}<path d="M18.35 18.5v-2.05h-4.05v-1.42l3.82-5.93h1.93v5.85h1.2v1.5h-1.2v2.05h-1.7zm-2.38-3.55h2.38v-3.75l-2.38 3.75z"/>`,
    ),
  },
  {
    kind: 'bullet_list',
    labelKey: 'block.bulletList',
    icon: svg(
      '<circle cx="5" cy="7" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="17" r="1.2" fill="currentColor" stroke="none"/><line x1="9.5" y1="7" x2="19.5" y2="7"/><line x1="9.5" y1="12" x2="19.5" y2="12"/><line x1="9.5" y1="17" x2="19.5" y2="17"/>',
    ),
  },
  {
    kind: 'ordered_list',
    labelKey: 'block.orderedList',
    icon: svg(
      '<path d="M4.2 8.5h2.2M5.3 8.5V4.8l-1.1.8"/><path d="M4 13.8c.2-.6.8-1 1.4-1 .7 0 1.2.4 1.2 1 0 .4-.2.8-.8 1.2l-1.8 1.5h2.8"/><line x1="10" y1="7" x2="19.5" y2="7"/><line x1="10" y1="12" x2="19.5" y2="12"/><line x1="10" y1="17" x2="19.5" y2="17"/>',
    ),
  },
  {
    kind: 'task_list',
    labelKey: 'block.taskList',
    icon: svg(
      '<rect x="3.5" y="4.5" width="5" height="5" rx="1.1"/><path d="M4.9 7l.9.9 1.7-1.9"/><rect x="3.5" y="14.5" width="5" height="5" rx="1.1"/><line x1="11.5" y1="7" x2="20" y2="7"/><line x1="11.5" y1="12" x2="20" y2="12"/><line x1="11.5" y1="17" x2="20" y2="17"/>',
    ),
  },
  {
    kind: 'details',
    labelKey: 'block.toggle',
    icon: glyph(TOGGLE_GLYPH),
  },
  {
    kind: 'code_block',
    labelKey: 'block.code',
    icon: svg('<polyline points="8 7 3.5 12 8 17"/><polyline points="16 7 20.5 12 16 17"/><line x1="13.5" y1="5.5" x2="10.5" y2="18.5"/>'),
  },
  {
    kind: 'blockquote',
    labelKey: 'block.quote',
    icon: glyph(
      '<path d="M7.4 17.5c.55 0 1.04-.3 1.28-.8l1.42-2.85c.14-.28.22-.6.22-.92V8.2c0-.66-.54-1.2-1.2-1.2H5.2C4.54 7 4 7.54 4 8.2v3.9c0 .66.54 1.2 1.2 1.2h2.1L6.25 15.4c-.46.92.21 2.1 1.15 2.1zm10 0c.55 0 1.04-.3 1.28-.8l1.42-2.85c.14-.28.22-.6.22-.92V8.2c0-.66-.54-1.2-1.2-1.2H15.2c-.66 0-1.2.54-1.2 1.2v3.9c0 .66.54 1.2 1.2 1.2h2.1l-1.05 2.1c-.46.92.21 2.1 1.15 2.1z"/>',
    ),
  },
]

const ICON_CHECK = svg('<polyline points="5 12.5 10 17.5 19.5 7"/>')

const CONVERTIBLE_TYPES = new Set([
  'paragraph',
  'heading',
  'code_block',
  'blockquote',
  'bullet_list',
  'ordered_list',
  'list_item',
  'details',
])

export function isConvertibleBlock(node) {
  return !!node && CONVERTIBLE_TYPES.has(node.type?.name)
}

export function detectBlockKind(doc, pos) {
  if (!doc || typeof pos !== 'number' || pos < 0 || pos >= doc.content.size) return null
  const node = doc.nodeAt(pos)
  if (!node) return null
  const name = node.type.name
  if (name === 'paragraph') return 'text'
  if (name === 'heading') return `h${Number(node.attrs?.level) || 1}`
  if (name === 'code_block') return 'code_block'
  if (name === 'blockquote') return 'blockquote'
  if (name === 'details') return 'details'
  if (name === 'ordered_list') return 'ordered_list'
  if (name === 'bullet_list') {
    const first = node.firstChild
    return first?.attrs?.checked != null ? 'task_list' : 'bullet_list'
  }
  if (name === 'list_item') {
    if (node.attrs?.checked != null) return 'task_list'
    const $pos = doc.resolve(pos)
    return $pos.parent?.type?.name === 'ordered_list' ? 'ordered_list' : 'bullet_list'
  }
  return null
}

function pickAttrs(nodeType, desired) {
  const specAttrs = nodeType?.spec?.attrs
  if (!specAttrs) return null
  const out = {}
  for (const [k, v] of Object.entries(desired)) {
    if (Object.hasOwn(specAttrs, k)) out[k] = v
  }
  return out
}

function makeHeading(schema, level, content, existingId = '') {
  const headingType = schema.nodes.heading
  if (!headingType) return null
  const attrs = pickAttrs(headingType, { id: typeof existingId === 'string' ? existingId : '', level })
  return headingType.create(attrs, content)
}

function makeParagraph(schema, content) {
  const paragraphType = schema.nodes.paragraph
  if (!paragraphType) return null
  return paragraphType.create(null, content)
}

function makeListItem(schema, blocks, { listType = 'bullet', label = '•', checked = null, spread = true } = {}) {
  const listItemType = schema.nodes.list_item
  if (!listItemType) return null
  const normalized = blocks.length ? blocks : [makeParagraph(schema, Fragment.empty)]
  // Milkdown list_item requires its first child to be a paragraph (`paragraph block*`)
  const first = normalized[0]
  const children =
    first.type.name === 'paragraph'
      ? normalized
      : [makeParagraph(schema, first.isTextblock ? first.content : Fragment.empty), ...normalized.slice(1)]
  const attrs = pickAttrs(listItemType, { label, listType, spread, checked })
  return listItemType.create(attrs, children)
}

function makeList(schema, targetKind, itemBlocksList, spread = false) {
  const isOrdered = targetKind === 'ordered_list'
  const isTask = targetKind === 'task_list'
  const listNodeType = isOrdered ? schema.nodes.ordered_list : schema.nodes.bullet_list
  if (!listNodeType || !schema.nodes.list_item) return null
  const items = itemBlocksList.map((entry, idx) => {
    const blocks = Array.isArray(entry) ? entry : entry.blocks
    const prevChecked = !Array.isArray(entry) && entry.checked != null ? entry.checked : false
    return makeListItem(schema, blocks, {
      listType: isOrdered ? 'ordered' : 'bullet',
      label: isOrdered ? `${idx + 1}.` : '•',
      checked: isTask ? prevChecked : null,
      spread: true,
    })
  })
  const listAttrs = pickAttrs(listNodeType, isOrdered ? { order: 1, spread } : { spread })
  return listNodeType.create(listAttrs, items)
}

function cloneListWithItems(schema, templateList, items) {
  const isOrdered = templateList.type.name === 'ordered_list'
  const mapped = items.map((item, idx) => {
    const attrs = pickAttrs(item.type, {
      ...item.attrs,
      listType: isOrdered ? 'ordered' : 'bullet',
      label: isOrdered ? `${idx + 1}.` : item.attrs?.label || '•',
      checked: isOrdered ? null : (item.attrs?.checked ?? null),
    })
    return item.type.create(attrs, item.content)
  })
  const listAttrs = pickAttrs(
    templateList.type,
    isOrdered ? { order: templateList.attrs?.order ?? 1, spread: templateList.attrs?.spread ?? false } : { spread: templateList.attrs?.spread ?? false },
  )
  return templateList.type.create(listAttrs, mapped)
}

// Lines of plain text in a block, however deep they sit.
function textLines(node) {
  if (node.isTextblock) return node.textBetween(0, node.content.size, '', (leaf) => (leaf.type.name === 'hardbreak' ? '\n' : leaf.attrs?.value || '')).split('\n')
  const lines = []
  node.forEach((child) => lines.push(...textLines(child)))
  return lines
}

// A toggle's blocks as list entries: a line of text each, lists it holds joined in, and
// anything else (code, a table, a quote) kept whole under the entry before it.
function toggleListEntries(blocks, schema) {
  const entries = []
  for (const block of blocks) {
    if (block.type.name === 'paragraph' || block.type.name === 'heading') entries.push({ blocks: [makeParagraph(schema, block.content)], checked: null })
    else if (block.type.name === 'bullet_list' || block.type.name === 'ordered_list') entries.push(...extractSourceParts(block, schema).listEntries)
    else entries[entries.length - 1].blocks.push(block)
  }
  return entries
}

// Split a block into a toggle's summary and body: its first line, and everything after it.
function toDetails(node, schema) {
  const { details, details_summary: summaryType, details_content: contentType } = schema.nodes
  if (!details || !summaryType || !contentType) return null
  const name = node.type.name
  const isLine = (n) => n?.type.name === 'paragraph' || n?.type.name === 'heading'
  const childrenOf = (n) => {
    const kids = []
    n.forEach((child) => kids.push(child))
    return kids
  }
  let title = Fragment.empty
  let rest = []
  if (isLine(node)) title = node.content
  else if (name === 'code_block') {
    const [first, ...lines] = node.textContent.split('\n')
    if (first) title = Fragment.from(schema.text(first))
    if (lines.length) rest = [node.type.create(node.attrs, lines.join('\n') ? schema.text(lines.join('\n')) : null)]
  } else {
    // A quote or list item gives up its first line; a list gives up its first item's.
    const isList = name === 'bullet_list' || name === 'ordered_list'
    const kids = childrenOf(isList ? node.firstChild : node)
    if (isLine(kids[0])) title = kids.shift().content
    rest = kids
    if (isList && node.childCount > 1) rest.push(cloneListWithItems(schema, node, childrenOf(node).slice(1)))
  }
  const body = rest.length ? rest : [makeParagraph(schema, Fragment.empty)]
  return markDetailsExpanded(details.create(null, [summaryType.create(null, title), contentType.create(null, body)]))
}

// Extract normalized content from a source node so it can be rebuilt as any targetKind.
function extractSourceParts(node, schema) {
  const name = node.type.name
  if (name === 'paragraph' || name === 'heading') {
    const existingId = name === 'heading' ? node.attrs?.id || '' : ''
    return {
      inlineFragments: [node.content],
      blocks: [makeParagraph(schema, node.content)],
      listEntries: [{ blocks: [makeParagraph(schema, node.content)], checked: null }],
      plainLines: [node.textContent],
      existingId,
    }
  }
  if (name === 'code_block') {
    const rawLines = (node.textContent || '').replace(/\r\n/g, '\n').split('\n')
    const blocks = rawLines.map((line) => makeParagraph(schema, line ? Fragment.from(schema.text(line)) : Fragment.empty))
    const nonEmpty = rawLines.filter((l) => l.length > 0)
    const listLines = nonEmpty.length ? nonEmpty : ['']
    const joined = nonEmpty.join(' ')
    return {
      inlineFragments: [joined ? Fragment.from(schema.text(joined)) : Fragment.empty],
      blocks,
      listEntries: listLines.map((line) => ({
        blocks: [makeParagraph(schema, line ? Fragment.from(schema.text(line)) : Fragment.empty)],
        checked: null,
      })),
      plainLines: rawLines,
      existingId: '',
    }
  }
  if (name === 'details') {
    const blocks = unwrapDetails(node, schema)
    return {
      inlineFragments: [node.firstChild.content],
      blocks,
      listEntries: toggleListEntries(blocks, schema),
      plainLines: blocks.flatMap(textLines),
      existingId: '',
    }
  }
  if (name === 'blockquote') {
    const blocks = []
    const inlineFragments = []
    const plainLines = []
    node.forEach((child) => {
      if (child.type.name === 'heading' || child.type.name === 'paragraph') {
        blocks.push(makeParagraph(schema, child.content))
        inlineFragments.push(child.content)
        plainLines.push(child.textContent)
      } else if (child.type.name === 'code_block') {
        const lines = (child.textContent || '').split('\n')
        for (const l of lines) {
          const frag = l ? Fragment.from(schema.text(l)) : Fragment.empty
          blocks.push(makeParagraph(schema, frag))
          inlineFragments.push(frag)
          plainLines.push(l)
        }
      } else {
        blocks.push(child)
        plainLines.push(child.textContent)
      }
    })
    return {
      inlineFragments: inlineFragments.length ? inlineFragments : [Fragment.empty],
      blocks: blocks.length ? blocks : [makeParagraph(schema, Fragment.empty)],
      listEntries: (blocks.length ? blocks : [makeParagraph(schema, Fragment.empty)]).map((b) => ({
        blocks: [b],
        checked: null,
      })),
      plainLines: plainLines.length ? plainLines : [''],
      existingId: '',
    }
  }
  if (name === 'bullet_list' || name === 'ordered_list' || name === 'list_item') {
    const items = name === 'list_item' ? [node] : []
    if (name !== 'list_item') node.forEach((child) => items.push(child))
    const blocks = []
    const inlineFragments = []
    const listEntries = []
    const plainLines = []
    for (const item of items) {
      const itemBlocks = []
      item.forEach((child) => {
        if (child.type.name === 'heading') {
          const p = makeParagraph(schema, child.content)
          blocks.push(p)
          itemBlocks.push(p)
          inlineFragments.push(child.content)
        } else if (child.type.name === 'paragraph') {
          blocks.push(child)
          itemBlocks.push(child)
          inlineFragments.push(child.content)
        } else {
          blocks.push(child)
          itemBlocks.push(child)
        }
      })
      listEntries.push({
        blocks: itemBlocks.length ? itemBlocks : [makeParagraph(schema, Fragment.empty)],
        checked: item.attrs?.checked ?? null,
      })
      plainLines.push(item.textContent)
    }
    return {
      inlineFragments: inlineFragments.length ? inlineFragments : [Fragment.empty],
      blocks: blocks.length ? blocks : [makeParagraph(schema, Fragment.empty)],
      listEntries: listEntries.length ? listEntries : [{ blocks: [makeParagraph(schema, Fragment.empty)], checked: null }],
      plainLines: plainLines.length ? plainLines : [''],
      existingId: '',
    }
  }
  return null
}

function buildTargetNodes(schema, sourceNode, targetKind) {
  if (targetKind === 'details') {
    const toggle = toDetails(sourceNode, schema)
    return toggle ? [toggle] : null
  }
  const parts = extractSourceParts(sourceNode, schema)
  if (!parts) return null

  if (targetKind === 'text') {
    return parts.blocks
  }
  const hMatch = /^h([1-6])$/.exec(targetKind)
  if (hMatch) {
    const level = Number(hMatch[1])
    if (sourceNode.type.name === 'paragraph' || sourceNode.type.name === 'heading' || sourceNode.type.name === 'code_block') {
      const h = makeHeading(schema, level, parts.inlineFragments[0], parts.existingId)
      return h ? [h] : null
    }
    if (sourceNode.type.name === 'details') {
      // The summary was the title of what follows; only it becomes the heading.
      const h = makeHeading(schema, level, parts.inlineFragments[0])
      return h ? [h, ...parts.blocks.slice(1)] : null
    }
    const out = []
    for (const b of parts.blocks) {
      if (b.type.name === 'paragraph' || b.type.name === 'heading') {
        const h = makeHeading(schema, level, b.content)
        if (h) out.push(h)
      } else {
        out.push(b)
      }
    }
    return out.length ? out : null
  }
  if (targetKind === 'bullet_list' || targetKind === 'ordered_list' || targetKind === 'task_list') {
    const spread = sourceNode.attrs?.spread ?? false
    const list = makeList(schema, targetKind, parts.listEntries, spread)
    return list ? [list] : null
  }
  if (targetKind === 'blockquote') {
    const bqType = schema.nodes.blockquote
    if (!bqType) return null
    return [bqType.create(null, parts.blocks)]
  }
  if (targetKind === 'code_block') {
    const cbType = schema.nodes.code_block
    if (!cbType) return null
    const text = parts.plainLines.join('\n')
    const attrs = pickAttrs(cbType, { language: '' })
    return [cbType.create(attrs, text ? schema.text(text) : null)]
  }
  return null
}

function canParentAcceptAll(parent, index, nodes) {
  if (!nodes?.length) return false
  // Validate via ProseMirror's contentMatch against replacing index..index+1
  for (const n of nodes) {
    if (!parent.canReplaceWith(index, index + 1, n.type)) return false
  }
  return true
}

// Convert the block at ProseMirror position `pos` into `targetKind`.
// Returns true if the document changed, false if already that kind or unsupported.
export function convertBlockAt(view, pos, targetKind) {
  if (!view?.state?.doc) return false
  const { state } = view
  const { doc, schema } = state
  if (typeof pos !== 'number' || pos < 0 || pos >= doc.content.size) return false
  const node = doc.nodeAt(pos)
  if (!isConvertibleBlock(node)) return false

  const currentKind = detectBlockKind(doc, pos)
  if (currentKind === targetKind) return false

  const $pos = doc.resolve(pos)
  const tr = state.tr

  // Special case 1: single list_item inside a parent bullet_list / ordered_list
  if (node.type.name === 'list_item' && ($pos.parent.type.name === 'bullet_list' || $pos.parent.type.name === 'ordered_list')) {
    const parentList = $pos.parent
    const parentPos = $pos.before($pos.depth)
    const $parentPos = doc.resolve(parentPos)
    const itemIndex = $pos.index($pos.depth)

    // In-place toggle between bullet_list and task_list on a single item inside bullet_list
    if (parentList.type.name === 'bullet_list' && (targetKind === 'bullet_list' || targetKind === 'task_list')) {
      const nextAttrs = pickAttrs(node.type, {
        ...node.attrs,
        listType: 'bullet',
        label: '•',
        checked: targetKind === 'task_list' ? false : null,
      })
      tr.setNodeMarkup(pos, null, nextAttrs)
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos + 2, tr.doc.content.size))))
      view.dispatch(tr.scrollIntoView())
      view.focus?.()
      return true
    }

    const converted = buildTargetNodes(schema, node, targetKind)
    if (!converted?.length) return false

    const beforeItems = []
    const afterItems = []
    parentList.forEach((child, _off, idx) => {
      if (idx < itemIndex) beforeItems.push(child)
      else if (idx > itemIndex) afterItems.push(child)
    })

    const replacement = []
    let cursorPos = parentPos + 1
    if (beforeItems.length) {
      const beforeList = cloneListWithItems(schema, parentList, beforeItems)
      replacement.push(beforeList)
      cursorPos += beforeList.nodeSize
    }
    replacement.push(...converted)
    if (afterItems.length) {
      replacement.push(cloneListWithItems(schema, parentList, afterItems))
    }

    if (!canParentAcceptAll($parentPos.parent, $parentPos.index(), replacement)) return false
    tr.replaceWith(parentPos, parentPos + parentList.nodeSize, Fragment.from(replacement))
    const safeCursor = Math.min(Math.max(1, cursorPos), tr.doc.content.size)
    tr.setSelection(TextSelection.near(tr.doc.resolve(safeCursor)))
    view.dispatch(tr.scrollIntoView())
    view.focus?.()
    return true
  }

  // General case: top-level (or nested) paragraph / heading / code_block / blockquote / list
  const targetNodes = buildTargetNodes(schema, node, targetKind)
  if (!targetNodes?.length) return false
  if (!canParentAcceptAll($pos.parent, $pos.index(), targetNodes)) return false

  tr.replaceWith(pos, pos + node.nodeSize, Fragment.from(targetNodes))
  const safeCursor = Math.min(Math.max(1, pos + 1), tr.doc.content.size)
  tr.setSelection(TextSelection.near(tr.doc.resolve(safeCursor)))
  view.dispatch(tr.scrollIntoView())
  view.focus?.()
  return true
}

// Preserves Milkdown Crepe's default vertical alignment for the left block handle.
export function defaultBlockHandlePlacement({ active, blockDom }) {
  if (active.node.type.name === 'heading') return 'left'
  let totalDescendant = 0
  active.node.descendants((node) => {
    totalDescendant += node.childCount
  })
  const dom = active.el
  const domRect = dom.getBoundingClientRect()
  const handleRect = blockDom.getBoundingClientRect()
  const style = window.getComputedStyle(dom)
  const paddingTop = Number.parseInt(style.paddingTop, 10) || 0
  const paddingBottom = Number.parseInt(style.paddingBottom, 10) || 0
  const height = domRect.height - paddingTop - paddingBottom
  const handleHeight = handleRect.height
  return totalDescendant > 2 || handleHeight < height ? 'left-start' : 'left'
}

// Attaches the Notion-style Turn-into popover menu to Crepe's 6-dot block handle (⠿).
// `container`: element to mount the menu inside (e.g. `.rmd-overlay` in T3 Code,
// or `document.body` in standalone RightMD).
// `classPrefix`: 'rmd' (T3 Code scoped) or 'mir' (standalone).
export function createBlockHandleMenu({
  getView,
  getContainer,
  getScroller,
  t,
  classPrefix = 'mir',
  positionedInContainer = false,
}) {
  let lastActive = null // { pos, node, el }
  let boundBlockDom = null
  let boundDragBtn = null
  let handleAbort = null
  let downState = null
  let openState = null // { menuEl, targetPos, triggerBtn, blockDom, lifecycle, focusIdx, buttons }

  const menuCls = `${classPrefix}-block-menu`
  const itemCls = `${classPrefix}-block-menu-item`

  function close() {
    if (!openState) return
    const { menuEl, triggerBtn, blockDom, lifecycle } = openState
    openState = null
    lifecycle.abort()
    menuEl.remove()
    triggerBtn?.classList.remove('active')
    triggerBtn?.setAttribute('aria-expanded', 'false')
    if (blockDom) delete blockDom.dataset.menuOpen
  }

  function updateHoverIndex(nextIdx) {
    if (!openState) return
    const { buttons } = openState
    if (!buttons.length) return
    const clamped = ((nextIdx % buttons.length) + buttons.length) % buttons.length
    openState.focusIdx = clamped
    buttons.forEach((btn, idx) => btn.classList.toggle('is-focus', idx === clamped))
    buttons[clamped]?.scrollIntoView?.({ block: 'nearest' })
  }

  function positionMenu(menuEl, anchorRect) {
    const container = getContainer()
    const pad = 8
    const menuRect = menuEl.getBoundingClientRect()
    if (positionedInContainer && container) {
      const hostRect = container.getBoundingClientRect()
      const maxH = Math.max(120, hostRect.height - pad * 2)
      menuEl.style.maxHeight = `${maxH}px`
      const actualH = Math.min(menuRect.height || 320, maxH)
      const actualW = menuRect.width || 216
      let left = anchorRect.left - hostRect.left
      left = Math.max(pad, Math.min(left, hostRect.width - actualW - pad))
      const belowTop = anchorRect.bottom - hostRect.top + 6
      const aboveTop = anchorRect.top - hostRect.top - actualH - 6
      let top = belowTop + actualH <= hostRect.height - pad ? belowTop : aboveTop >= pad ? aboveTop : Math.max(pad, hostRect.height - actualH - pad)
      menuEl.style.left = `${Math.round(left)}px`
      menuEl.style.top = `${Math.round(top)}px`
      return
    }
    const vw = window.innerWidth
    const vh = window.innerHeight
    const maxH = Math.max(120, vh - pad * 2)
    menuEl.style.maxHeight = `${maxH}px`
    const actualH = Math.min(menuRect.height || 320, maxH)
    const actualW = menuRect.width || 216
    let left = anchorRect.left
    left = Math.max(pad, Math.min(left, vw - actualW - pad))
    const belowTop = anchorRect.bottom + 6
    const aboveTop = anchorRect.top - actualH - 6
    let top = belowTop + actualH <= vh - pad ? belowTop : aboveTop >= pad ? aboveTop : Math.max(pad, vh - actualH - pad)
    menuEl.style.left = `${Math.round(left)}px`
    menuEl.style.top = `${Math.round(top)}px`
  }

  function openFor(targetPos, triggerBtn, blockDom) {
    const view = getView()
    const container = getContainer()
    if (!view || !view.editable || !container) return false
    const doc = view.state.doc
    if (typeof targetPos !== 'number' || targetPos < 0 || targetPos >= doc.content.size) return false
    const node = doc.nodeAt(targetPos)
    if (!isConvertibleBlock(node)) return false

    const wasSame = openState && openState.targetPos === targetPos
    close()
    if (wasSame) return false

    const currentKind = detectBlockKind(doc, targetPos)
    const menuEl = document.createElement('div')
    menuEl.className = menuCls
    menuEl.setAttribute('role', 'menu')
    menuEl.setAttribute('aria-label', t('block.menuAria'))
    menuEl.addEventListener('pointerdown', (e) => e.preventDefault())

    const buttons = []
    let activeIdx = 0

    for (let i = 0; i < BLOCK_MENU_ITEMS.length; i++) {
      const item = BLOCK_MENU_ITEMS[i]
      const isCurrent = currentKind === item.kind
      if (isCurrent) activeIdx = i

      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `${itemCls}${isCurrent ? ' is-current' : ''}`
      btn.setAttribute('role', 'menuitemradio')
      btn.setAttribute('aria-checked', String(isCurrent))
      btn.dataset.blockKind = item.kind

      const iconWrap = document.createElement('span')
      iconWrap.className = `${itemCls}-icon`
      iconWrap.innerHTML = item.icon

      const labelWrap = document.createElement('span')
      labelWrap.className = `${itemCls}-label`
      labelWrap.textContent = t(item.labelKey)

      btn.append(iconWrap, labelWrap)

      if (isCurrent) {
        const checkWrap = document.createElement('span')
        checkWrap.className = `${itemCls}-check`
        checkWrap.innerHTML = ICON_CHECK
        btn.append(checkWrap)
      }

      btn.addEventListener('pointerenter', () => updateHoverIndex(i))
      btn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const v = getView()
        const pos = openState?.targetPos
        close()
        if (v && typeof pos === 'number') {
          convertBlockAt(v, pos, item.kind)
        }
      })

      buttons.push(btn)
      menuEl.append(btn)
    }

    container.append(menuEl)
    positionMenu(menuEl, triggerBtn.getBoundingClientRect())

    const lifecycle = new AbortController()
    const { signal } = lifecycle

    const onOutsidePointer = (e) => {
      const target = e.target
      if (!(target instanceof Node)) return
      if (menuEl.contains(target) || triggerBtn.contains(target)) return
      close()
    }
    const onKeyDown = (e) => {
      if (!openState) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
        getView()?.focus?.()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        e.stopPropagation()
        updateHoverIndex(openState.focusIdx + 1)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        updateHoverIndex(openState.focusIdx - 1)
      } else if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        updateHoverIndex(0)
      } else if (e.key === 'End') {
        e.preventDefault()
        e.stopPropagation()
        updateHoverIndex(buttons.length - 1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        e.stopPropagation()
        buttons[openState.focusIdx]?.click()
      }
    }
    const onScrollOrResize = () => close()

    document.addEventListener('pointerdown', onOutsidePointer, { capture: true, signal })
    window.addEventListener('keydown', onKeyDown, { capture: true, signal })
    window.addEventListener('resize', onScrollOrResize, { passive: true, signal })
    getScroller?.()?.addEventListener('scroll', onScrollOrResize, { passive: true, signal })

    triggerBtn.classList.add('active')
    triggerBtn.setAttribute('aria-expanded', 'true')
    if (blockDom) blockDom.dataset.menuOpen = 'true'

    openState = { menuEl, targetPos, triggerBtn, blockDom, lifecycle, focusIdx: activeIdx, buttons }
    updateHoverIndex(activeIdx)
    return true
  }

  function bindHandle(blockDom) {
    if (!blockDom) return
    const items = blockDom.querySelectorAll('.operation-item')
    const dragBtn = items[1]
    if (!dragBtn) return

    // Always keep localized tooltip fresh on re-hover / language switch
    const title = t('block.handleTitle')
    if (dragBtn.title !== title) dragBtn.title = title

    if (boundBlockDom === blockDom && boundDragBtn === dragBtn) return
    handleAbort?.abort()
    handleAbort = new AbortController()
    const { signal } = handleAbort
    boundBlockDom = blockDom
    boundDragBtn = dragBtn

    dragBtn.dataset.blockMenuTrigger = 'true'
    dragBtn.setAttribute('role', 'button')
    dragBtn.setAttribute('aria-haspopup', 'menu')
    dragBtn.setAttribute('aria-expanded', 'false')

    dragBtn.addEventListener(
      'mousedown',
      (e) => {
        if (e.button !== 0) return
        downState = {
          x: e.clientX,
          y: e.clientY,
          dragged: false,
          pos: lastActive?.pos ?? null,
        }
      },
      { capture: true, signal },
    )

    blockDom.addEventListener(
      'dragstart',
      () => {
        if (downState) downState.dragged = true
        close()
      },
      { capture: true, signal },
    )

    dragBtn.addEventListener(
      'click',
      (e) => {
        if (e.button !== 0) return
        const snap = downState
        downState = null
        if (snap?.dragged) return
        if (snap && Math.hypot(e.clientX - snap.x, e.clientY - snap.y) >= 6) return
        const pos = snap?.pos ?? lastActive?.pos
        if (typeof pos !== 'number') return
        e.preventDefault()
        e.stopPropagation()
        openFor(pos, dragBtn, blockDom)
      },
      { signal },
    )
  }

  function trackActive({ active, blockDom }) {
    if (active?.$pos && active?.node) {
      lastActive = { pos: active.$pos.pos, node: active.node, el: active.el }
    }
    bindHandle(blockDom)
  }

  function destroy() {
    close()
    handleAbort?.abort()
    handleAbort = null
    boundBlockDom = null
    boundDragBtn = null
    lastActive = null
    downState = null
  }

  return {
    trackActive,
    openFor,
    close,
    destroy,
    get isOpen() {
      return !!openState
    },
  }
}
