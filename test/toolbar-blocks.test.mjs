// The selection toolbar's groups, and the left block handle's "Turn into" menu.
import assert from 'node:assert/strict'
import { it } from 'node:test'

import { BLOCK_MENU_ITEMS, convertBlockAt, detectBlockKind, isConvertibleBlock } from '../web/src/block-menu.js'
import { en, zh } from '../web/src/strings.js'
import { buildRightMdToolbar } from '../web/src/toolbar-blocks.js'
import { editor, names, serialize } from './helpers/milkdown.mjs'

it('the selection toolbar is AI | Formatting | Function, with no block-type buttons', () => {
  let groups = [{ key: 'formatting', items: [{ key: 'bold' }] }, { key: 'function', items: [{ key: 'link' }] }]
  const builder = {
    build: () => groups,
    clear: () => ((groups = []), builder),
    addGroup(key) {
      const group = { key, items: [] }
      groups.push(group)
      const api = { addItem: (k) => (group.items.push({ key: k }), api) }
      return api
    },
  }
  buildRightMdToolbar(builder, { t: (k) => k, quoteIcon: '<svg/>', onQuote: () => {} })
  assert.deepEqual(groups.map((g) => g.key), ['mir-ai', 'formatting', 'function'])
  assert.equal(groups.flatMap((g) => g.items).some(({ key }) => /^mir-(text|h\d)$/.test(key)), false)
})

it('the block menu offers every Markdown block, labelled in both languages', () => {
  assert.deepEqual(
    BLOCK_MENU_ITEMS.map((i) => i.kind),
    ['text', 'h1', 'h2', 'h3', 'h4', 'bullet_list', 'ordered_list', 'task_list', 'details', 'code_block', 'blockquote'],
  )
  for (const { kind, labelKey, icon } of BLOCK_MENU_ITEMS) assert.ok(zh[labelKey] && en[labelKey] && icon.includes('<svg'), kind)
})

it('turns a block into every other kind and back, keeping its text and marks', () => {
  const written = {
    text: '*Item*\n', h1: '# *Item*\n', h4: '#### *Item*\n', bullet_list: '* *Item*\n', ordered_list: '1. *Item*\n',
    task_list: '* [ ] *Item*\n', blockquote: '> *Item*\n',
  }
  const e = editor('###### *Item*\n\nBody\n')
  assert.equal(detectBlockKind(e.doc, 0), 'h6')
  for (const kind of [...Object.keys(written), 'h2', ...Object.keys(written).reverse()]) {
    assert.equal(convertBlockAt(e.view, 0, kind), true, kind)
    assert.equal(detectBlockKind(e.doc, 0), kind)
    assert.equal(convertBlockAt(e.view, 0, kind), false, `${kind} already`)
    if (written[kind]) assert.equal(serialize(e.doc), `${written[kind]}\nBody\n`)
  }
  assert.equal(convertBlockAt(e.view, 0, 'code_block'), true)
  assert.equal(serialize(e.doc), '```\nItem\n```\n\nBody\n')
})

it('turning one list item into something else splits or edits its list in place', () => {
  const e = editor('1. First\n2. Second\n3. Third\n')
  assert.equal(convertBlockAt(e.view, e.find('list_item', 1).pos, 'h2'), true)
  assert.deepEqual(names(e.doc), ['ordered_list', 'heading', 'ordered_list'])
  assert.deepEqual(e.doc.content.content.map((n) => n.textContent), ['First', 'Second', 'Third'])

  const task = editor('- A\n- B\n')
  const checked = () => task.doc.child(0).content.content.map((item) => item.attrs.checked)
  const { pos } = task.find('list_item', 1)
  assert.equal(convertBlockAt(task.view, pos, 'task_list'), true)
  assert.deepEqual(checked(), [null, false])
  assert.equal(convertBlockAt(task.view, pos, 'bullet_list'), true)
  assert.deepEqual(checked(), [null, null])
})

it('refuses a rule and a paragraph inside a table cell', () => {
  const e = editor('***\n\n| a |\n| - |\n| b |\n')
  assert.equal(isConvertibleBlock(e.doc.child(0)), false)
  assert.equal(detectBlockKind(e.doc, 0), null)
  assert.equal(convertBlockAt(e.view, 0, 'text'), false)
  assert.equal(convertBlockAt(e.view, e.find('table_cell').pos + 1, 'h2'), false)
})
