// Floating selection toolbar builder shared by both the standalone web editor
// (web/src/editor.js) and the T3 Code extension (t3code/src/web/editor-panel.js).
//
// Adds block-type switching (Text / H1 / H2 / H3) right beside AI edit so users
// can turn any selected heading (H1–H6) back into plain paragraph text or promote
// text to a heading, and reorders groups cleanly in DOM order (AI | Block | Inline
// formatting | Function) with zero CSS `order` hacks or trailing dividers.
import { keymapRef } from '@milkdown/crepe/feature/toolbar'
import { editorViewCtx } from '@milkdown/kit/core'
import { headingKeymap, paragraphKeymap } from '@milkdown/kit/preset/commonmark'

const svg = (paths) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${paths}</svg>`

export const ICON_TEXT = svg(
  '<path d="M5.5 6.5a1 1 0 0 1 1-1h11a1 1 0 1 1 0 2H13v10a1 1 0 1 1-2 0v-10H6.5a1 1 0 0 1-1-1z"/>',
)
const H_PATH = '<path d="M3 6h1.9v5.1h5.2V6H12v12h-1.9v-5.1H4.9V18H3V6z"/>'
export const ICON_H1 = svg(`${H_PATH}<path d="M17.2 18v-7.4l-2 1.2v-1.7l2.2-1.4H19V18h-1.8z"/>`)
export const ICON_H2 = svg(
  `${H_PATH}<path d="M14.6 18v-1.4l3.5-3.3c.7-.6 1-1.1 1-1.7 0-.7-.5-1.2-1.3-1.2-.8 0-1.4.5-1.5 1.4h-1.7c.1-1.8 1.4-2.9 3.2-2.9 1.9 0 3.1 1.1 3.1 2.7 0 1-.5 1.8-1.6 2.8l-2.2 2h3.9V18h-6.4z"/>`,
)
export const ICON_H3 = svg(
  `${H_PATH}<path d="M17.7 18.2c-1.9 0-3.2-1-3.3-2.7h1.7c.1.8.7 1.3 1.6 1.3.9 0 1.6-.5 1.6-1.3 0-.8-.6-1.3-1.7-1.3h-.9v-1.4h.9c.9 0 1.4-.5 1.4-1.2 0-.7-.5-1.2-1.3-1.2-.8 0-1.3.5-1.4 1.2h-1.7c.1-1.6 1.3-2.7 3.1-2.7 1.8 0 3 1 3 2.5 0 1-.6 1.7-1.5 2 1.1.3 1.8 1.1 1.8 2.2 0 1.6-1.4 2.6-3.3 2.6z"/>`,
)

// Collect every paragraph / heading node touched by the current selection,
// skipping boundary-only touches where zero characters of a sibling block were selected.
export function selectedConvertibleBlocks(state) {
  const paragraphType = state.schema.nodes.paragraph
  const headingType = state.schema.nodes.heading
  if (!paragraphType && !headingType) return []
  const seen = new Set()
  const blocks = []
  const ranges = state.selection.ranges?.length ? state.selection.ranges : [{ $from: state.selection.$from, $to: state.selection.$to }]
  for (const range of ranges) {
    const from = range.$from.pos
    const to = range.$to.pos
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type !== paragraphType && node.type !== headingType) return
      if (seen.has(pos)) return false
      if (from < to) {
        const contentStart = pos + 1
        const contentEnd = pos + node.nodeSize - 1
        // Selection ended at offset 0 of a following block (0 chars selected inside it).
        if (contentStart === to && from < pos) return false
        // Selection started at the end of a preceding block (0 chars selected inside it).
        if (contentEnd === from && to > pos + node.nodeSize) return false
      }
      seen.add(pos)
      blocks.push({ node, pos })
      return false
    })
  }
  return blocks
}

export function isBlockTypeActive(state, target) {
  const blocks = selectedConvertibleBlocks(state)
  if (!blocks.length) return false
  if (target.type === 'paragraph') {
    return blocks.every(({ node }) => node.type.name === 'paragraph')
  }
  if (target.type === 'heading') {
    return blocks.every(({ node }) => node.type.name === 'heading' && Number(node.attrs?.level) === target.level)
  }
  return false
}

// Convert all selected paragraph/heading blocks to `target` (`{ type: 'paragraph' }`
// or `{ type: 'heading', level }`). When `toggle: true` and every selected block is
// already the requested heading level, toggles back to plain paragraph text.
export function applyBlockType(view, target, { toggle = false } = {}) {
  const { state } = view
  const paragraphType = state.schema.nodes.paragraph
  const headingType = state.schema.nodes.heading
  const blocks = selectedConvertibleBlocks(state)
  if (!blocks.length) return false

  const effective =
    toggle && target.type === 'heading' && isBlockTypeActive(state, target)
      ? { type: 'paragraph' }
      : target

  const nodeType = effective.type === 'paragraph' ? paragraphType : headingType
  if (!nodeType) return false

  const tr = state.tr
  let changed = false
  for (const { node, pos } of blocks) {
    if (
      node.type === nodeType &&
      (effective.type === 'paragraph' || Number(node.attrs?.level) === effective.level)
    ) {
      continue
    }
    const $pos = tr.doc.resolve(pos)
    if (!$pos.parent.canReplaceWith($pos.index(), $pos.index() + 1, nodeType)) continue
    const attrs =
      effective.type === 'heading'
        ? { id: typeof node.attrs?.id === 'string' ? node.attrs.id : '', level: effective.level }
        : null
    tr.setNodeMarkup(pos, nodeType, attrs, node.marks)
    changed = true
  }
  if (!changed) return false
  view.dispatch(tr.scrollIntoView())
  view.focus?.()
  return true
}

export function buildRightMdToolbar(builder, { t, quoteIcon, onQuote }) {
  const existing = builder.build().map((g) => ({
    key: g.key,
    label: g.label,
    items: [...g.items],
  }))
  builder.clear()

  builder.addGroup('mir-ai', 'AI').addItem('mir-quote', {
    icon: quoteIcon,
    label: t('ai.edit'),
    active: () => false,
    onRun: () => onQuote(),
  })

  const blockGroup = builder.addGroup('mir-block', 'Block')
  blockGroup
    .addItem('mir-text', {
      icon: ICON_TEXT,
      label: t('toolbar.text'),
      keymap: keymapRef(paragraphKeymap.key, 'TurnIntoText'),
      active: (ctx) => isBlockTypeActive(ctx.get(editorViewCtx).state, { type: 'paragraph' }),
      onRun: (ctx) => applyBlockType(ctx.get(editorViewCtx), { type: 'paragraph' }),
    })
    .addItem('mir-h1', {
      icon: ICON_H1,
      label: t('toolbar.h1'),
      keymap: keymapRef(headingKeymap.key, 'TurnIntoH1'),
      active: (ctx) => isBlockTypeActive(ctx.get(editorViewCtx).state, { type: 'heading', level: 1 }),
      onRun: (ctx) => applyBlockType(ctx.get(editorViewCtx), { type: 'heading', level: 1 }, { toggle: true }),
    })
    .addItem('mir-h2', {
      icon: ICON_H2,
      label: t('toolbar.h2'),
      keymap: keymapRef(headingKeymap.key, 'TurnIntoH2'),
      active: (ctx) => isBlockTypeActive(ctx.get(editorViewCtx).state, { type: 'heading', level: 2 }),
      onRun: (ctx) => applyBlockType(ctx.get(editorViewCtx), { type: 'heading', level: 2 }, { toggle: true }),
    })
    .addItem('mir-h3', {
      icon: ICON_H3,
      label: t('toolbar.h3'),
      keymap: keymapRef(headingKeymap.key, 'TurnIntoH3'),
      active: (ctx) => isBlockTypeActive(ctx.get(editorViewCtx).state, { type: 'heading', level: 3 }),
      onRun: (ctx) => applyBlockType(ctx.get(editorViewCtx), { type: 'heading', level: 3 }, { toggle: true }),
    })

  for (const g of existing) {
    if (!g.items.length) continue
    const group = builder.addGroup(g.key, g.label)
    for (const item of g.items) group.addItem(item.key, item)
  }
}
