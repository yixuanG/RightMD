// `<br>` in table cells: read as line breaks, typed with Shift/Alt+Enter, kept in the file.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { NodeSelection } from '@milkdown/kit/prose/state'

import { findLocateMatch } from '../web/src/locate-match.js'
import { normLine, quoteLines } from '../web/src/preserve.js'
import { createTableBreakHandler, isBrHtmlNode } from '../web/src/table-breaks.js'
import { editor, parseDoc, serialize } from './helpers/milkdown.mjs'

// A row as written, whatever its padding.
const row = (...cells) => new RegExp(`\\|\\s*${cells.map((c) => c.replace(/[*?+()[\]\\]/g, '\\$&')).join('\\s*\\|\\s*')}\\s*\\|`)
const inline = (node) => node.content.content.map((n) => (n.isText ? n.text : n.type.name))

it('tells a <br> tag from everything else', () => {
  for (const value of ['<br>', '<br/>', '<BR />', ' <br> ']) assert.equal(isBrHtmlNode({ type: 'html', value }), true, value)
  for (const node of [{ type: 'html', value: '</br>' }, { type: 'html', value: '<br class="x">' }, { type: 'inlineCode', value: '<br>' }, null])
    assert.equal(isBrHtmlNode(node), false)
})

it('reads every <br> in a table as a line break and keeps it, trailing ones too, when rows are re-padded', () => {
  const md = '| H<br> | Col B |\n| :--- | :--- |\n| tail<br><br> | x<br/>**b<br>** |\n| `<br>` | <span>k</span><br>z |\n| <br><br> | <br /> |\n| edit-me | keep |\n'
  const e = editor(md)
  const cell = (nth) => e.find('table_cell', nth).node.firstChild
  assert.deepEqual(inline(cell(0)), ['tail', 'hardbreak', 'hardbreak'])
  assert.deepEqual(inline(cell(1)), ['x', 'hardbreak', 'b', 'hardbreak'])
  assert.deepEqual(inline(cell(2)), ['<br>'], 'inline code stays code')
  assert.equal(e.out().text, md, 'untouched: byte for byte')

  e.append('edit-me', ' with a much wider text that re-pads every row')
  for (const text of [e.out().text, serialize(parseDoc(e.out().text))]) {
    for (const want of [row('H<br>', 'Col B'), row('tail<br><br>', 'x<br>**b<br>**'), row('`<br>`', '<span>k</span><br>z'), row('<br><br>', '')]) assert.match(text, want)
  }
})

it('leaves breaks outside tables alone', () => {
  const md = '> one\\\n> two\n\n<br />\n\nthree\\\nfour\n'
  const e = editor(md)
  assert.equal(e.out().text, md)
  assert.match(serialize(e.doc), /> one\\\n> two[\s\S]*<br \/>[\s\S]*three\\\nfour/)
  const handler = createTableBreakHandler(() => 'PREVIOUS')
  assert.equal(handler({}, null, { stack: ['table', 'tableCell', 'phrasing'] }, {}), '<br>')
  assert.equal(handler({}, null, { stack: ['paragraph'] }, {}), 'PREVIOUS')
})

it('Shift-Enter and Alt-Enter break a line in one cell and never merge cells', () => {
  const md = 'Outside paragraph\n\n| Col A | Col B |\n| :--- | :--- |\n| cell | right |\n'
  const e = editor(md)
  // Across cells, from outside into a cell, on the whole table, or read-only: nothing changes.
  const spots = [() => e.select(e.at('cell') + 2, e.at('right') + 2), () => e.select(3, e.at('cell') + 2)]
  spots.push(() => e.view.dispatch(e.view.state.tr.setSelection(NodeSelection.create(e.doc, e.find('table').pos))))
  for (const key of ['Shift-Enter', 'Alt-Enter']) {
    for (const [i, spot] of spots.entries()) {
      spot()
      e.press(key)
      assert.equal(e.out().text, md, `${key} at spot ${i}`)
    }
    e.view.editable = false
    e.select(e.at('cell') + 2)
    e.press(key)
    assert.equal(e.out().text, md, `${key} read-only`)
    e.view.editable = true
  }
  e.select(e.at('cell', true))
  assert.equal(e.press('Shift-Enter'), true)
  assert.match(e.out().text, row('cell<br>', 'right'))
  assert.equal(e.press('Alt-Enter'), true)
  assert.match(e.out().text, row('cell<br><br>', 'right'))
  e.select(e.at('Outside', true))
  e.press('Shift-Enter')
  assert.match(e.out().text, /Outside\\\n/)
})

it('locates quotes with <br> in a row and with a literal `<br>` anywhere', () => {
  assert.equal(normLine('第一行<br>第二行<br />第三行'), '第一行 第二行 第三行')
  const e = editor('Use `<br>` to break\n\n| K | V |\n| - | - |\n| 第一行<br>第二行 | right |\n| tag `<br>` here | <br /> |\n\n```\nfirst\na    b<br>c\n```\n')
  const found = (text) => {
    const hit = findLocateMatch(e.doc, { text })
    return hit?.kind === 'code' ? `code ${hit.lineStart}-${hit.lineEnd}` : hit && e.doc.textBetween(hit.from, hit.to, '\n', '\n')
  }
  assert.equal(found('| 第一行<br>第二行 | right |'), '第一行\n第二行\nright')
  assert.equal(found('Use `<br>` to break'), 'Use <br> to break')
  assert.equal(found('| tag `<br>` here | <br /> |'), 'tag <br> here')
  assert.equal(found('a b<br>c'), 'code 1-1')
  const html = '# T\n\n<div>\n<br>\nfoo\n</div>\n'
  assert.equal(quoteLines({ text: html, blocks: [[0, 3], [5, html.length - 1]] }, 1, 1, '<br>\nfoo'), '4-5')
})
