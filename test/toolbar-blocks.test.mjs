import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'

import {
  BLOCK_MENU_ITEMS,
  convertBlockAt,
  detectBlockKind,
  isConvertibleBlock,
} from '../web/src/block-menu.js'
import { en, zh } from '../web/src/strings.js'
import { buildRightMdToolbar } from '../web/src/toolbar-blocks.js'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: {
      attrs: { id: { default: '' }, level: { default: 1 } },
      content: 'inline*',
      group: 'block',
    },
    blockquote: { content: 'block+', group: 'block' },
    code_block: {
      attrs: { language: { default: '' } },
      content: 'text*',
      group: 'block',
      marks: '',
      code: true,
    },
    bullet_list: {
      attrs: { spread: { default: false } },
      content: 'list_item+',
      group: 'block',
    },
    ordered_list: {
      attrs: { order: { default: 1 }, spread: { default: false } },
      content: 'list_item+',
      group: 'block',
    },
    list_item: {
      attrs: {
        label: { default: '•' },
        listType: { default: 'bullet' },
        spread: { default: true },
        checked: { default: null },
      },
      content: 'paragraph block*',
    },
    hr: { group: 'block' },
    table_cell: { content: 'paragraph+', group: 'block' },
    text: { group: 'inline' },
  },
  marks: {
    strong: {},
    em: {},
  },
})

function makeView(doc) {
  let state = EditorState.create({
    doc,
    selection: TextSelection.near(doc.resolve(1)),
  })
  let focused = false
  return {
    get state() {
      return state
    },
    dispatch(tr) {
      state = state.apply(tr)
    },
    focus() {
      focused = true
    },
    get focused() {
      return focused
    },
  }
}

const p = (txt, marks) => schema.node('paragraph', null, txt ? [schema.text(txt, marks)] : [])
const h = (level, txt, marks) =>
  schema.node('heading', { id: `h-${level}`, level }, txt ? [schema.text(txt, marks)] : [])
const li = (txt, attrs = {}) => schema.node('list_item', attrs, [p(txt)])

describe('selection toolbar stays inline-focused (no block-type buttons)', () => {
  it('orders groups as AI | Formatting | Function with zero heading/text buttons in selection toolbar', () => {
    const groups = [
      { key: 'formatting', label: 'Formatting', items: [{ key: 'bold', label: 'Bold' }] },
      { key: 'function', label: 'Function', items: [{ key: 'link', label: 'Link' }] },
    ]
    const builder = {
      build: () => groups,
      clear: () => {
        groups.length = 0
        return builder
      },
      addGroup: (key, label) => {
        const g = { key, label, items: [] }
        groups.push(g)
        const inst = {
          addItem: (k, item) => {
            g.items.push({ ...item, key: k })
            return inst
          },
        }
        return inst
      },
    }
    buildRightMdToolbar(builder, {
      t: (k) => k,
      quoteIcon: '<svg/>',
      onQuote: () => {},
    })
    assert.deepEqual(
      groups.map((g) => g.key),
      ['mir-ai', 'formatting', 'function'],
    )
    const allKeys = groups.flatMap((g) => g.items.map((i) => i.key))
    assert.equal(allKeys.includes('mir-text'), false)
    assert.equal(allKeys.includes('mir-h1'), false)
  })
})

describe('left block-handle Turn-into menu (web/src/block-menu.js)', () => {
  it('defines all Notion-style Markdown block items with complete zh/en labels', () => {
    assert.deepEqual(
      BLOCK_MENU_ITEMS.map((i) => i.kind),
      ['text', 'h1', 'h2', 'h3', 'h4', 'bullet_list', 'ordered_list', 'task_list', 'code_block', 'blockquote'],
    )
    for (const item of BLOCK_MENU_ITEMS) {
      assert.ok(zh[item.labelKey], `missing zh string for ${item.labelKey}`)
      assert.ok(en[item.labelKey], `missing en string for ${item.labelKey}`)
      assert.ok(item.icon.includes('<svg'), `missing svg icon for ${item.kind}`)
    }
    assert.ok(zh['block.handleTitle'] && en['block.handleTitle'])
    assert.ok(zh['block.menuAria'] && en['block.menuAria'])
  })

  it('converts any heading (H1–H6) into Text and Text into H1–H4 while preserving inline marks', () => {
    const strong = schema.marks.strong.create()
    for (const level of [1, 2, 3, 4, 5, 6]) {
      const doc = schema.node('doc', null, [h(level, 'Title text', [strong]), p('Body')])
      const view = makeView(doc)
      assert.equal(detectBlockKind(view.state.doc, 0), `h${level}`)
      assert.equal(convertBlockAt(view, 0, 'text'), true)
      assert.equal(view.focused, true)
      assert.equal(view.state.doc.child(0).type.name, 'paragraph')
      assert.equal(view.state.doc.child(0).textContent, 'Title text')
      assert.equal(view.state.doc.child(0).child(0).marks[0].type.name, 'strong')
      assert.equal(detectBlockKind(view.state.doc, 0), 'text')
    }

    for (const target of ['h1', 'h2', 'h3', 'h4']) {
      const doc = schema.node('doc', null, [p('Promote me', [strong])])
      const view = makeView(doc)
      assert.equal(convertBlockAt(view, 0, target), true)
      assert.equal(view.state.doc.child(0).type.name, 'heading')
      assert.equal(view.state.doc.child(0).attrs.level, Number(target[1]))
      assert.equal(view.state.doc.child(0).child(0).marks[0].type.name, 'strong')
      assert.equal(detectBlockKind(view.state.doc, 0), target)
      // Clicking the already-active type is a no-op
      assert.equal(convertBlockAt(view, 0, target), false)
    }
  })

  it('converts between Text/Heading, Bulleted list, Numbered list, To-do list, Quote, and Code', () => {
    const em = schema.marks.em.create()
    const doc = schema.node('doc', null, [h(2, 'Checklist item', [em])])
    const view = makeView(doc)

    // Heading -> Bulleted list
    assert.equal(convertBlockAt(view, 0, 'bullet_list'), true)
    assert.equal(view.state.doc.child(0).type.name, 'bullet_list')
    assert.equal(detectBlockKind(view.state.doc, 0), 'bullet_list')
    assert.equal(view.state.doc.child(0).firstChild.attrs.checked, null)
    assert.equal(view.state.doc.child(0).firstChild.firstChild.child(0).marks[0].type.name, 'em')

    // Bulleted list -> Numbered list
    assert.equal(convertBlockAt(view, 0, 'ordered_list'), true)
    assert.equal(view.state.doc.child(0).type.name, 'ordered_list')
    assert.equal(view.state.doc.child(0).firstChild.attrs.listType, 'ordered')
    assert.equal(view.state.doc.child(0).firstChild.attrs.label, '1.')
    assert.equal(detectBlockKind(view.state.doc, 0), 'ordered_list')

    // Numbered list -> To-do list
    assert.equal(convertBlockAt(view, 0, 'task_list'), true)
    assert.equal(view.state.doc.child(0).type.name, 'bullet_list')
    assert.equal(view.state.doc.child(0).firstChild.attrs.checked, false)
    assert.equal(detectBlockKind(view.state.doc, 0), 'task_list')

    // To-do list -> Quote
    assert.equal(convertBlockAt(view, 0, 'blockquote'), true)
    assert.equal(view.state.doc.child(0).type.name, 'blockquote')
    assert.equal(view.state.doc.child(0).firstChild.type.name, 'paragraph')
    assert.equal(view.state.doc.child(0).firstChild.textContent, 'Checklist item')
    assert.equal(detectBlockKind(view.state.doc, 0), 'blockquote')

    // Quote -> Code block
    assert.equal(convertBlockAt(view, 0, 'code_block'), true)
    assert.equal(view.state.doc.child(0).type.name, 'code_block')
    assert.equal(view.state.doc.child(0).textContent, 'Checklist item')
    assert.equal(detectBlockKind(view.state.doc, 0), 'code_block')

    // Code block -> Text
    assert.equal(convertBlockAt(view, 0, 'text'), true)
    assert.equal(view.state.doc.child(0).type.name, 'paragraph')
    assert.equal(view.state.doc.child(0).textContent, 'Checklist item')
  })

  it('splits a multi-item list cleanly when converting a middle list_item to a heading or toggling task checkbox', () => {
    const list = schema.node('ordered_list', { order: 1, spread: false }, [
      li('First', { listType: 'ordered', label: '1.' }),
      li('Second', { listType: 'ordered', label: '2.' }),
      li('Third', { listType: 'ordered', label: '3.' }),
    ])
    const doc = schema.node('doc', null, [list])
    const view = makeView(doc)

    // Pos of 2nd list_item: 1 (inside ordered_list) + child(0).nodeSize
    const secondItemPos = 1 + list.child(0).nodeSize
    assert.equal(detectBlockKind(view.state.doc, secondItemPos), 'ordered_list')

    assert.equal(convertBlockAt(view, secondItemPos, 'h2'), true)
    assert.equal(view.state.doc.childCount, 3)
    assert.equal(view.state.doc.child(0).type.name, 'ordered_list')
    assert.equal(view.state.doc.child(0).childCount, 1)
    assert.equal(view.state.doc.child(1).type.name, 'heading')
    assert.equal(view.state.doc.child(1).attrs.level, 2)
    assert.equal(view.state.doc.child(1).textContent, 'Second')
    assert.equal(view.state.doc.child(2).type.name, 'ordered_list')
    assert.equal(view.state.doc.child(2).firstChild.attrs.label, '1.')
    assert.equal(view.state.doc.child(2).firstChild.textContent, 'Third')

    // In-place bullet <-> task toggle on a single list_item inside a bullet_list
    const bullets = schema.node('bullet_list', { spread: false }, [li('A'), li('B')])
    const v2 = makeView(schema.node('doc', null, [bullets]))
    const bPos = 1 + bullets.child(0).nodeSize
    assert.equal(convertBlockAt(v2, bPos, 'task_list'), true)
    assert.equal(v2.state.doc.childCount, 1)
    assert.equal(v2.state.doc.child(0).child(0).attrs.checked, null)
    assert.equal(v2.state.doc.child(0).child(1).attrs.checked, false)
    assert.equal(detectBlockKind(v2.state.doc, bPos), 'task_list')
    assert.equal(convertBlockAt(v2, bPos, 'bullet_list'), true)
    assert.equal(v2.state.doc.child(0).child(1).attrs.checked, null)
  })

  it('refuses non-convertible blocks (hr) and schema-disallowed conversions (table_cell)', () => {
    const doc = schema.node('doc', null, [schema.node('hr'), schema.node('table_cell', null, [p('Cell')])])
    const view = makeView(doc)
    assert.equal(isConvertibleBlock(doc.child(0)), false)
    assert.equal(detectBlockKind(doc, 0), null)
    assert.equal(convertBlockAt(view, 0, 'text'), false)

    const cellParagraphPos = doc.child(0).nodeSize + 1
    assert.equal(convertBlockAt(view, cellParagraphPos, 'h2'), false)
    assert.equal(view.state.doc.child(1).firstChild.type.name, 'paragraph')
  })
})
