// Session-only column widths: the arithmetic, and which table keeps them through edits.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, it } from 'node:test'
import { history, undo } from '@milkdown/kit/prose/history'
import { Schema, Slice } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { addColumnAfter, CellSelection, deleteColumn, moveTableColumn, tableNodes } from '@milkdown/kit/prose/tables'

import {
  COLGROUP_ATTR,
  CUSTOM_WIDTHS_ATTR,
  applyColgroupRatios,
  applyTrackerTransaction,
  clearColgroup,
  clearTrackedTableRatios,
  createTrackerState,
  equalRatios,
  findContentTable,
  findInternalDividerIndex,
  formatRatioPercent,
  ratiosDiffer,
  reconcileTableWidths,
  resetTrackerState,
  resizeColumnPair,
  sanitizeRatios,
  setTrackedTableRatios,
} from '../web/src/table-widths.js'

const t = tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: {} })
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    table: { ...t.table, content: 'table_header_row table_row+' },
    table_header_row: { ...t.table_row, content: 'table_header+' },
    table_row: { ...t.table_row, content: 'table_cell+' },
    table_header: { ...t.table_header, content: 'paragraph' },
    table_cell: { ...t.table_cell, content: 'paragraph' },
    text: { group: 'inline' },
  },
})
const para = (text) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
// table('A|B', '1|2', '3|4'): a header row, then body rows
const table = (header, ...rows) =>
  schema.node('table', null, [
    schema.node('table_header_row', null, header.split('|').map((c) => schema.node('table_header', null, [para(c)]))),
    ...rows.map((r) => schema.node('table_row', null, r.split('|').map((c) => schema.node('table_cell', null, [para(c)])))),
  ])

function near(actual, expected, message = '') {
  if (expected === null || !actual) return assert.equal(actual, expected, message)
  assert.equal(actual.length, expected.length, message)
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 1e-4, `${message} column ${i}: ${v}, want ${expected[i]}`))
}

// A document with its tracker; `ratios` resizes the first table.
function open(blocks, ratios) {
  let state = EditorState.create({ doc: schema.node('doc', null, blocks), plugins: [history()] })
  let tracker = createTrackerState(state.doc)
  if (ratios) assert.equal(setTrackedTableRatios(tracker, tracker.tables[0].pos, ratios), true)
  const h = {
    get tracker() {
      return tracker
    },
    get state() {
      return state
    },
    dispatch(tr) {
      const before = state.doc
      state = state.apply(tr)
      tracker = applyTrackerTransaction(tracker, tr, before, state.doc)
    },
    run: (cmd) => assert.equal(cmd(state, h.dispatch), true),
    // An agent rewriting the file: the whole document is swapped.
    rewrite: (...next) => h.dispatch(state.tr.replace(0, state.doc.content.size, new Slice(schema.node('doc', null, next).content, 0, 0))),
    // Caret in header cell `col` of table `nth`.
    header(col, nth = 0) {
      let pos = tracker.tables[nth].pos + 2
      const row = state.doc.nodeAt(tracker.tables[nth].pos).firstChild
      for (let i = 0; i < col; i++) pos += row.child(i).nodeSize
      return pos
    },
    caret: (col) => h.dispatch(state.tr.setSelection(TextSelection.create(state.doc, h.header(col) + 2))),
    move(from, to) {
      const { pos } = tracker.tables[0]
      const node = state.doc.nodeAt(pos)
      let body = pos + 1 + node.firstChild.nodeSize + 1
      for (let i = 0; i < from; i++) body += node.child(1).child(i).nodeSize
      h.dispatch(state.tr.setSelection(CellSelection.create(state.doc, h.header(from), body)))
      h.run(moveTableColumn({ from, to, pos: pos + 1 }))
    },
    is: (want, message) => {
      assert.equal(tracker.tables.length, want.length, message)
      want.forEach((ratios, i) => near(tracker.tables[i].ratios, ratios, `${message}, table ${i}`))
    },
  }
  return h
}

describe('column arithmetic', () => {
  it('sanitizes, compares and formats ratios', () => {
    for (const [bad, cols] of [[[1], 1], [[0.5, 0.5], 3], [[0.5, -0.1], 2], [[NaN, 0.5], 2]]) assert.equal(sanitizeRatios(bad, cols), null)
    near(sanitizeRatios([2, 6], 2), [0.25, 0.75])
    assert.equal(ratiosDiffer([0.5, 0.5], [0.50001, 0.49999]), false)
    assert.equal(ratiosDiffer([0.5, 0.5], [0.51, 0.49]), true)
    assert.equal(formatRatioPercent(1 / 3), '33.3333%')
  })

  it('a drag moves width between two neighbours only, down to the minimum', () => {
    near(resizeColumnPair([0.25, 0.25, 0.5], 0, 100, 1000), [0.35, 0.15, 0.5])
    near(resizeColumnPair([0.5, 0.5], 0, 600, 800, 48), [0.94, 0.06])
    near(resizeColumnPair([0.5, 0.5], 0, -600, 800, 48), [0.06, 0.94])
    // eight columns in 320px: no room for the minimum, still a valid total
    near([resizeColumnPair(equalRatios(8), 2, 100, 320, 48).reduce((a, b) => a + b, 0)], [1])
    for (const [divider, width] of [[-1, 800], [1, 800], [0, 0]]) assert.equal(resizeColumnPair([0.5, 0.5], divider, 10, width), null)
  })

  it('follows headers through reorder, rename, add and delete, and gives up when they are unclear', () => {
    for (const [before, ratios, after, want] of [
      ['ID|Title|Notes', [0.15, 0.35, 0.5], 'Notes|ID|Title', [0.5, 0.15, 0.35]],
      ['ID|Title|Notes', [0.15, 0.35, 0.5], 'ID|Summary|Notes', [0.15, 0.35, 0.5]],
      ['ID|Desc', [0.25, 0.75], 'ID||Desc', [0.5 / 3, 1 / 3, 0.5]],
      ['A|B|C', [0.2, 0.3, 0.5], 'A|C', [2 / 7, 5 / 7]],
      ['|', [0.3, 0.7], '||', null],
      ['A|A', [0.3, 0.7], 'A|A|B', null],
      ['Foo|Bar', [0.3, 0.7], 'Baz|Qux', null],
    ]) near(reconcileTableWidths(before.split('|'), ratios, after.split('|')), want, `${before} -> ${after}`)
  })
})

describe('which table keeps its widths', () => {
  const twin = (...rows) => table('Key|Val', ...rows)

  it('typing in a header keeps them on that table, never on its twin', () => {
    const h = open([twin('a|1'), twin('b|2')], [0.7, 0.3])
    h.dispatch(h.state.tr.insertText('s', h.header(0) + 2 + 'Key'.length))
    h.is([[0.7, 0.3], null], 'twins')
    const blank = open([table('||', '1|2|3')], [0.5, 0.2, 0.3])
    blank.dispatch(blank.state.tr.insertText('H', blank.header(0) + 2))
    blank.is([[0.5, 0.2, 0.3]], 'blank header')
  })

  it('a deleted table takes its widths with it, and undo brings them back', () => {
    const other = table('Name|Type|Default|Desc', 'y|str|""|second')
    const blocks = [para('intro'), table('Name|Type|Desc', 'x|int|first'), other]
    const h = open(blocks, [0.5, 0.2, 0.3])
    const { pos, end } = h.tracker.tables[0]
    h.dispatch(h.state.tr.delete(pos, end))
    h.is([null], 'deleted by hand')
    h.run(undo)
    h.is([[0.5, 0.2, 0.3], null], 'undone')
    h.rewrite(para('intro'), other)
    h.is([null], 'deleted by an agent')

    const empty = open([para('top'), table('|', '|')], [0.7, 0.3])
    empty.dispatch(empty.state.tr.delete(empty.tracker.tables[0].pos, empty.tracker.tables[0].end))
    empty.dispatch(empty.state.tr.insert(empty.state.doc.content.size, table('|', '|')))
    empty.is([null], 'a new empty table does not inherit')
  })

  it('an agent’s rewrite keeps them on the same table, or on none when it is not clear which', () => {
    for (const [name, before, after, want] of [
      ['twin inserted above', [twin('alpha|100', 'beta|200')], [twin('new|0'), twin('alpha!|100', 'beta|200')], [null, [0.7, 0.3]]],
      ['every cell rewritten', [twin('TBD|TBD')], [twin('Alice|done')], [[0.7, 0.3]]],
      ['row added under a blank header', [table('|Plan', 'Price|$10', 'Seats|1')], [table('|Plan', 'Price|$12', 'Seats|1', 'SSO|No')], [[0.7, 0.3]]],
      ['row added under equal headers', [table('M|M', 'CPU|GPU', 'RAM|Disk')], [table('M|M', 'CPU|GPU', 'RAM|SSD', 'Net|IO')], [[0.7, 0.3]]],
      ['three indistinguishable twins', [twin('same|row'), twin('same|row')], [twin('same|row'), twin('same|row'), twin('same|row')], [null, null, null]],
      ['unrelated table with the same header', [twin('old|100'), table('X|Y', 'x|y')], [table('X|Y', 'x|y'), twin('unrelated|999')], [null, null]],
      ['a tie does not fall through to a weaker match', [twin('s1|1', 's2|2', 'w|3')], [twin('s1|1', 'a|x'), twin('s2|2', 'b|y'), twin('w|3', 'c|z')], [null, null, null]],
    ]) {
      const h = open(before, [0.7, 0.3])
      h.rewrite(...after)
      h.is(want, name)
    }
  })

  it('moving, adding and deleting columns carries them, and undo restores them exactly', () => {
    for (const [name, header, body] of [['named', 'A|B|C', 'a|b|c'], ['blank first header', '|B|C', 'a|b|c'], ['equal headers', 'A|A|C', 'a|b|c']]) {
      for (const lead of [[], [para('top')]]) {
        const h = open([...lead, table(header, body)], [0.2, 0.3, 0.5])
        h.move(0, 2)
        h.is([[0.3, 0.5, 0.2]], `${name}: moved`)
        h.run(undo)
        h.is([[0.2, 0.3, 0.5]], `${name}: undone`)
      }
    }
    const h = open([para('top'), table('A|B|C', 'a|b|c')], [0.2, 0.3, 0.5])
    h.caret(1)
    h.run(deleteColumn)
    h.is([[2 / 7, 5 / 7]], 'deleted')
    // Typing on must not push out what undo needs.
    for (let i = 0; i < 15; i++) h.dispatch(h.state.tr.insertText('x', h.header(0) + 3))
    while (h.tracker.tables[0].colCount < 3) h.run(undo)
    h.is([[0.2, 0.3, 0.5]], 'delete undone')
    h.caret(0)
    h.run(addColumnAfter)
    h.is([[0.15, 0.25, 0.225, 0.375]], 'added')
    h.caret(0)
    h.run(deleteColumn)
    h.is([[0.25 / 0.85, 0.225 / 0.85, 0.375 / 0.85]], 'added, then the first deleted')

    const two = open([para('top'), table('A|B', 'a|b')], [0.7, 0.3])
    two.caret(0)
    two.run(deleteColumn)
    two.is([null], 'one column left')
    two.run(undo)
    two.is([[0.7, 0.3]], 'back to two')
  })

  it('a reset clears one table or all', () => {
    const h = open([table('A|B', '1|2'), table('C|D', '3|4')], [0.3, 0.7])
    setTrackedTableRatios(h.tracker, h.tracker.tables[1].pos, [0.4, 0.6])
    clearTrackedTableRatios(h.tracker, h.tracker.tables[0].pos)
    h.is([null, [0.4, 0.6]], 'one')
    resetTrackerState(h.tracker)
    h.is([null, null], 'all')
  })
})

describe('the table on the page', () => {
  it('gets a <colgroup> before its body, and loses it on reset', () => {
    const el = (tag) => ({
      tag, attrs: {}, children: [], style: {}, ownerDocument: { createElement: el },
      getAttribute(k) { return this.attrs[k] ?? null },
      setAttribute(k, v) { this.attrs[k] = String(v) },
      removeAttribute(k) { delete this.attrs[k] },
      hasAttribute(k) { return k in this.attrs },
      get lastElementChild() { return this.children.at(-1) ?? null },
      add(child, at) { child.remove = () => this.children.splice(this.children.indexOf(child), 1); this.children.splice(at, 0, child); return child },
      appendChild(child) { return this.add(child, this.children.length) },
      prepend(child) { this.add(child, 0) },
      insertBefore(child, ref) { return this.add(child, this.children.indexOf(ref)) },
      querySelector(sel) { return this.children.find((c) => (sel.includes('colgroup') ? COLGROUP_ATTR in c.attrs : c.tag === 'tbody')) ?? null },
    })
    const page = el('table')
    const tbody = page.appendChild(el('tbody'))
    for (const ratios of [[0.25, 0.75], [0.2, 0.3, 0.5], [0.4, 0.6]]) {
      assert.equal(applyColgroupRatios(page, ratios), true)
      assert.deepEqual(page.children.map((c) => c.tag), ['colgroup', 'tbody'])
      assert.deepEqual(page.children[0].children.map((c) => c.style.width), ratios.map(formatRatioPercent))
    }
    assert.equal(page.getAttribute(CUSTOM_WIDTHS_ATTR), 'true')
    clearColgroup(page)
    assert.deepEqual([page.children, page.attrs], [[tbody], {}])
  })

  it('resizes at inner dividers only, never in the drag preview', () => {
    const at = (left, width = 1) => ({ tagName: 'TH', getBoundingClientRect: () => ({ left, right: left + width, width }) })
    const tableOf = (...cells) => ({ querySelector: () => ({ querySelector: () => ({ children: cells }) }) })
    const three = tableOf(at(100, 200), at(300, 200), at(500, 200))
    assert.deepEqual([100, 300, 501, 700].map((x) => findInternalDividerIndex(at(x), three)), [-1, 0, 1, -1])
    assert.equal(findInternalDividerIndex(at(700), tableOf(at(100, 600))), -1)
    const content = { closest: () => null }
    assert.equal(findContentTable({ querySelectorAll: () => [{ closest: () => ({}) }, content] }), content)
  })

  it('Crepe still has the table markup this relies on', () => {
    const src = fs.readFileSync(new URL('../node_modules/@milkdown/components/lib/table-block/index.js', import.meta.url), 'utf8')
    for (const token of ['milkdown-table-block', 'table-wrapper', 'drag-preview', 'y-line-drag-handle', 'add-button', 'data-display-type', 'content-dom', 'class: "children"'])
      assert.ok(src.includes(token), token)
  })
})
