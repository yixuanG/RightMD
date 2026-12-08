import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'

import {
  applyBlockType,
  buildRightMdToolbar,
  isBlockTypeActive,
  selectedConvertibleBlocks,
} from '../web/src/toolbar-blocks.js'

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
    code_block: { content: 'text*', group: 'block', code: true },
    table_cell: { content: 'paragraph+', group: 'block' },
    text: { group: 'inline' },
  },
  marks: {
    strong: {},
    em: {},
  },
})

function makeView(doc, from, to = from) {
  let state = EditorState.create({
    doc,
    selection: TextSelection.create(doc, from, to),
  })
  let focused = false
  const view = {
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
  return view
}

const p = (txt, marks) => schema.node('paragraph', null, txt ? [schema.text(txt, marks)] : [])
const h = (level, txt, marks) =>
  schema.node('heading', { id: `h-${level}`, level }, txt ? [schema.text(txt, marks)] : [])

describe('toolbar block-type switching (heading <-> text)', () => {
  it('converts a selected heading (H1–H6) into plain paragraph text while preserving inline marks and selection', () => {
    for (const level of [1, 2, 3, 4, 5, 6]) {
      const strong = schema.marks.strong.create()
      const doc = schema.node('doc', null, [h(level, 'Selected heading', [strong]), p('Untouched body')])
      // Select partial text inside the heading
      const view = makeView(doc, 2, 10)
      assert.equal(isBlockTypeActive(view.state, { type: 'paragraph' }), false)
      assert.equal(isBlockTypeActive(view.state, { type: 'heading', level }), true)

      const ok = applyBlockType(view, { type: 'paragraph' })
      assert.equal(ok, true)
      assert.equal(view.focused, true)
      assert.equal(view.state.doc.child(0).type.name, 'paragraph')
      assert.equal(view.state.doc.child(0).textContent, 'Selected heading')
      assert.equal(view.state.doc.child(0).child(0).marks[0].type.name, 'strong')
      assert.equal(view.state.doc.child(1).type.name, 'paragraph')
      assert.equal(view.state.selection.from, 2)
      assert.equal(view.state.selection.to, 10)
      assert.equal(isBlockTypeActive(view.state, { type: 'paragraph' }), true)
    }
  })

  it('toggles an already-active heading back to plain text when clicking the same H1/H2/H3 button', () => {
    const doc = schema.node('doc', null, [h(2, 'Heading two')])
    const view = makeView(doc, 1, 12)
    assert.equal(isBlockTypeActive(view.state, { type: 'heading', level: 2 }), true)

    assert.equal(applyBlockType(view, { type: 'heading', level: 2 }, { toggle: true }), true)
    assert.equal(view.state.doc.child(0).type.name, 'paragraph')
    assert.equal(isBlockTypeActive(view.state, { type: 'paragraph' }), true)

    // Clicking H2 again promotes it back to H2
    assert.equal(applyBlockType(view, { type: 'heading', level: 2 }, { toggle: true }), true)
    assert.equal(view.state.doc.child(0).type.name, 'heading')
    assert.equal(view.state.doc.child(0).attrs.level, 2)
  })

  it('converts multi-block selections (two headings or heading + paragraph) to plain text and ignores boundary-only next block', () => {
    const doc = schema.node('doc', null, [
      h(3, 'Line one'), // pos 0..10 (text 1..9)
      h(3, 'Line two'), // pos 10..20 (text 11..19)
      h(2, 'Untouched third'), // pos 20..37 (text 21..36)
    ])
    // Selection spans Line one and Line two, stopping at offset 0 of third heading (pos 21)
    const view = makeView(doc, 1, 21)
    const blocks = selectedConvertibleBlocks(view.state)
    assert.equal(blocks.length, 2)

    assert.equal(applyBlockType(view, { type: 'paragraph' }), true)
    assert.equal(view.state.doc.child(0).type.name, 'paragraph')
    assert.equal(view.state.doc.child(1).type.name, 'paragraph')
    assert.equal(view.state.doc.child(2).type.name, 'heading')
    assert.equal(view.state.doc.child(2).attrs.level, 2)
  })

  it('skips code blocks and converts headings inside blockquotes without error', () => {
    const doc = schema.node('doc', null, [
      schema.node('blockquote', null, [h(3, 'Quoted heading')]),
      schema.node('code_block', null, [schema.text('const x = 1')]),
    ])
    // Select across both blockquote heading and code block
    const view = makeView(doc, 2, doc.content.size - 1)
    assert.equal(applyBlockType(view, { type: 'paragraph' }), true)
    assert.equal(view.state.doc.child(0).child(0).type.name, 'paragraph')
    assert.equal(view.state.doc.child(1).type.name, 'code_block')
  })

  it('respects schema constraints when a parent only permits paragraphs (table_cell)', () => {
    const doc = schema.node('doc', null, [schema.node('table_cell', null, [p('Cell text')])])
    const view = makeView(doc, 2, 8)
    assert.equal(applyBlockType(view, { type: 'heading', level: 2 }), false)
    assert.equal(view.state.doc.child(0).child(0).type.name, 'paragraph')
  })

  it('builds toolbar groups in clean DOM order: AI | Block (Text, H1, H2, H3) | Formatting | Function', () => {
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
      ['mir-ai', 'mir-block', 'formatting', 'function'],
    )
    assert.deepEqual(
      groups[1].items.map((i) => i.key),
      ['mir-text', 'mir-h1', 'mir-h2', 'mir-h3'],
    )
  })
})
