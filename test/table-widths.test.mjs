import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Schema, Slice } from '@milkdown/kit/prose/model'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { history, undo } from '@milkdown/kit/prose/history'
import { addColumnAfter, CellSelection, deleteColumn, moveTableColumn, tableNodes } from '@milkdown/kit/prose/tables'

import { strings } from '../web/src/strings.js'
import {
  COLGROUP_ATTR,
  CUSTOM_WIDTHS_ATTR,
  MIN_COL_WIDTH_PX,
  applyColgroupRatios,
  applyTrackerTransaction,
  clearColgroup,
  clearTrackedTableRatios,
  collectDocTables,
  createTrackerState,
  equalRatios,
  extractTableHeaders,
  findContentTable,
  findInternalDividerIndex,
  formatRatioPercent,
  hashHeaders,
  normalizeHeaderText,
  ratiosDiffer,
  reconcileFullReplace,
  reconcileTableWidths,
  resetTrackerState,
  resizeColumnPair,
  sanitizeRatios,
  setTrackedTableRatios,
} from '../web/src/table-widths.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const tNodes = tableNodes({
  tableGroup: 'block',
  cellContent: 'paragraph',
  cellAttributes: {},
})

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    table: { ...tNodes.table, content: 'table_header_row table_row+' },
    table_header_row: { ...tNodes.table_row, content: 'table_header+' },
    table_row: { ...tNodes.table_row, content: 'table_cell+' },
    table_header: { ...tNodes.table_header, content: 'paragraph' },
    table_cell: { ...tNodes.table_cell, content: 'paragraph' },
    text: { group: 'inline' },
  },
})

function makeTable(headers, bodyRows = [['v1', 'v2']]) {
  const mkCell = (type, text) =>
    schema.node(type, null, [schema.node('paragraph', null, text ? [schema.text(text)] : [])])
  const headerRow = schema.node(
    'table_header_row',
    null,
    headers.map((h) => mkCell('table_header', h)),
  )
  const rows = bodyRows.map((r) =>
    schema.node(
      'table_row',
      null,
      r.map((c) => mkCell('table_cell', c)),
    ),
  )
  return schema.node('table', null, [headerRow, ...rows])
}

function makeDoc(blocks) {
  return schema.node('doc', null, blocks)
}

function makeStateWithTracker(blocks) {
  let state = EditorState.create({ doc: makeDoc(blocks), plugins: [history()] })
  let tracker = createTrackerState(state.doc)
  return {
    get state() {
      return state
    },
    get tracker() {
      return tracker
    },
    dispatch(tr) {
      const prevDoc = state.doc
      state = state.apply(tr)
      tracker = applyTrackerTransaction(tracker, tr, prevDoc, state.doc)
    },
    run(cmd) {
      let ran = false
      cmd(state, (tr) => {
        ran = true
        this.dispatch(tr)
      })
      return ran
    },
    replaceAllDoc(newBlocks) {
      const nextDoc = makeDoc(newBlocks)
      const tr = state.tr.replace(0, state.doc.content.size, new Slice(nextDoc.content, 0, 0))
      this.dispatch(tr)
    },
  }
}

function assertNear(actual, expected, eps = 1e-4, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg ? `${msg}: ` : ''}expected ${actual} to be within ${eps} of ${expected}`,
  )
}

describe('table-widths pure math & formatting', () => {
  it('normalizes headers and computes deterministic hashes', () => {
    assert.equal(normalizeHeaderText('  Name \n  Role  '), 'Name Role')
    assert.equal(normalizeHeaderText(null), '')

    const h1 = hashHeaders(['Name', 'Role'])
    const h2 = hashHeaders(['  Name  ', 'Role'])
    const h3 = hashHeaders(['Role', 'Name'])
    assert.equal(h1, h2)
    assert.notEqual(h1, h3)
  })

  it('extracts headers from a ProseMirror table node', () => {
    const tbl = makeTable(['  Col A ', 'Col\nB'], [['1', '2']])
    assert.deepEqual(extractTableHeaders(tbl), ['Col A', 'Col B'])
    assert.deepEqual(extractTableHeaders(null), [])
  })

  it('sanitizes, compares, and formats ratios cleanly', () => {
    assert.equal(sanitizeRatios([1], 1), null)
    assert.equal(sanitizeRatios([0.5, 0.5], 3), null)
    assert.equal(sanitizeRatios([0.5, -0.1], 2), null)
    assert.equal(sanitizeRatios([NaN, 0.5], 2), null)

    const norm = sanitizeRatios([2, 6], 2)
    assertNear(norm[0], 0.25)
    assertNear(norm[1], 0.75)

    assert.deepEqual(equalRatios(4), [0.25, 0.25, 0.25, 0.25])
    assert.equal(ratiosDiffer([0.5, 0.5], [0.5, 0.5]), false)
    assert.equal(ratiosDiffer([0.5, 0.5], [0.50001, 0.49999]), false)
    assert.equal(ratiosDiffer([0.5, 0.5], [0.51, 0.49]), true)
    assert.equal(formatRatioPercent(0.25), '25.0000%')
    assert.equal(formatRatioPercent(1 / 3), '33.3333%')
  })

  it('pair-resizes adjacent columns while keeping total width at 100% and non-adjacent columns untouched', () => {
    const start = [0.25, 0.25, 0.5]
    const next = resizeColumnPair(start, 0, 100, 1000, MIN_COL_WIDTH_PX)
    assertNear(next[0], 0.35)
    assertNear(next[1], 0.15)
    assertNear(next[2], 0.5)
    assertNear(next.reduce((a, b) => a + b, 0), 1.0)
  })

  it('clamps column drag to MIN_COL_WIDTH_PX and degrades safely in narrow multi-column panels', () => {
    const clampedRight = resizeColumnPair([0.5, 0.5], 0, 600, 800, 48)
    assertNear(clampedRight[0], 0.94)
    assertNear(clampedRight[1], 0.06)

    const clampedLeft = resizeColumnPair([0.5, 0.5], 0, -600, 800, 48)
    assertNear(clampedLeft[0], 0.06)
    assertNear(clampedLeft[1], 0.94)

    const cramped = resizeColumnPair(equalRatios(8), 2, 100, 320, 48)
    assert.ok(cramped)
    assertNear(cramped[2], 0.15)
    assertNear(cramped[3], 0.1)
    assertNear(cramped.reduce((a, b) => a + b, 0), 1.0)

    assert.equal(resizeColumnPair([0.5, 0.5], -1, 10, 800), null)
    assert.equal(resizeColumnPair([0.5, 0.5], 1, 10, 800), null)
    assert.equal(resizeColumnPair([0.5, 0.5], 0, 10, 0), null)
  })
})

describe('table-widths header reconciliation', () => {
  it('preserves widths on pure column reorder, rename, add, and delete', () => {
    const reordered = reconcileTableWidths(['ID', 'Title', 'Notes'], [0.15, 0.35, 0.5], ['Notes', 'ID', 'Title'])
    assertNear(reordered[0], 0.5)
    assertNear(reordered[1], 0.15)
    assertNear(reordered[2], 0.35)

    const renamed = reconcileTableWidths(['ID', 'Title', 'Notes'], [0.15, 0.35, 0.5], ['ID', 'Summary', 'Notes'])
    assertNear(renamed[0], 0.15)
    assertNear(renamed[1], 0.35)
    assertNear(renamed[2], 0.5)

    const added = reconcileTableWidths(['ID', 'Desc'], [0.25, 0.75], ['ID', '', 'Desc'])
    assertNear(added[0], (0.25 / 1.0) * (2 / 3))
    assertNear(added[1], 1 / 3)
    assertNear(added[2], (0.75 / 1.0) * (2 / 3))

    const deleted = reconcileTableWidths(['A', 'B', 'C'], [0.2, 0.3, 0.5], ['A', 'C'])
    assertNear(deleted[0], 0.2 / 0.7)
    assertNear(deleted[1], 0.5 / 0.7)
  })

  it('falls back to null when headers are duplicate, empty, or unrelated', () => {
    assert.equal(reconcileTableWidths(['', ''], [0.3, 0.7], ['', '', '']), null)
    assert.equal(reconcileTableWidths(['A', 'A'], [0.3, 0.7], ['A', 'A', 'B']), null)
    assert.equal(reconcileTableWidths(['Foo', 'Bar'], [0.3, 0.7], ['Baz', 'Qux']), null)
    assert.equal(reconcileTableWidths(['A', 'B', 'C'], [0.2, 0.3, 0.5], ['X', 'Y']), null)
  })
})

describe('ProseMirror position tracker & full-replace reconciliation (Opus regression suite)', () => {
  it('Finding #1a: resizing first of two Key|Val twins and typing in its header NEVER jumps widths to the untouched twin', () => {
    const h = makeStateWithTracker([
      makeTable(['Key', 'Val'], [['a', '1']]),
      makeTable(['Key', 'Val'], [['b', '2']]),
    ])
    const firstPos = h.tracker.tables[0].pos
    assert.equal(setTrackedTableRatios(h.tracker, firstPos, [0.7, 0.3]), true)

    // Type one letter into first table's first header cell ("Key" -> "Keys")
    // Offset: table(+1) -> table_header_row(+1) -> table_header(+1) -> paragraph(+1) = +4
    const headerTextPos = firstPos + 4 + 'Key'.length
    h.dispatch(h.state.tr.insertText('s', headerTextPos))

    assert.equal(h.tracker.tables.length, 2)
    assert.deepEqual(h.tracker.tables[0].headers, ['Keys', 'Val'])
    assertNear(h.tracker.tables[0].ratios[0], 0.7, 1e-4, 'first table keeps its resized widths')
    assertNear(h.tracker.tables[0].ratios[1], 0.3)
    assert.equal(h.tracker.tables[1].ratios, null, 'untouched second twin must remain default')
  })

  it('Finding #1b & #1c: deleting resized Name|Type|Desc never steals untouched Name|Type|Default|Desc, and Cmd+Z restores original widths cleanly', () => {
    const h = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('intro')]),
      makeTable(['Name', 'Type', 'Desc'], [['x', 'int', 'first']]),
      makeTable(['Name', 'Type', 'Default', 'Desc'], [['y', 'str', '""', 'second']]),
    ])
    const first = h.tracker.tables[0]
    assert.equal(setTrackedTableRatios(h.tracker, first.pos, [0.5, 0.2, 0.3]), true)

    // Delete first table completely
    h.dispatch(h.state.tr.delete(first.pos, first.end))
    assert.equal(h.tracker.tables.length, 1)
    assert.deepEqual(h.tracker.tables[0].headers, ['Name', 'Type', 'Default', 'Desc'])
    assert.equal(h.tracker.tables[0].ratios, null, 'untouched table must NOT steal deleted table widths')

    // Undo deletion (Cmd+Z) -> restored table recovers exact widths; second table stays untouched
    assert.equal(h.run(undo), true)
    assert.equal(h.tracker.tables.length, 2)
    assert.deepEqual(h.tracker.tables[0].headers, ['Name', 'Type', 'Desc'])
    assertNear(h.tracker.tables[0].ratios[0], 0.5)
    assertNear(h.tracker.tables[0].ratios[1], 0.2)
    assertNear(h.tracker.tables[0].ratios[2], 0.3)
    assert.equal(h.tracker.tables[1].ratios, null, 'second table stays untouched after Cmd+Z')
  })

  it('Finding #1d: AI replaceAll inserting a same-header table above the resized table keeps widths on the original table', () => {
    const h = makeStateWithTracker([
      makeTable(['Key', 'Val'], [['alpha', '100'], ['beta', '200']]),
    ])
    assert.equal(setTrackedTableRatios(h.tracker, h.tracker.tables[0].pos, [0.75, 0.25]), true)

    // External AI edit inserts a new Key|Val table above the resized one
    h.replaceAllDoc([
      makeTable(['Key', 'Val'], [['inserted', '999']]),
      makeTable(['Key', 'Val'], [['alpha', '100'], ['beta', '200']]),
    ])
    assert.equal(h.tracker.tables.length, 2)
    assert.equal(h.tracker.tables[0].ratios, null, 'newly inserted table above must stay default')
    assertNear(h.tracker.tables[1].ratios[0], 0.75, 1e-4, 'original resized table keeps widths')
    assertNear(h.tracker.tables[1].ratios[1], 0.25)

    // Even if AI ALSO edits a cell in the resized table while inserting another twin above
    h.replaceAllDoc([
      makeTable(['Key', 'Val'], [['brand-new', '0']]),
      makeTable(['Key', 'Val'], [['inserted', '999']]),
      makeTable(['Key', 'Val'], [['alpha-edited', '100'], ['beta', '200']]),
    ])
    assert.equal(h.tracker.tables[0].ratios, null)
    assert.equal(h.tracker.tables[1].ratios, null)
    assertNear(h.tracker.tables[2].ratios[0], 0.75, 1e-4, 'body-row similarity keeps widths on edited original')
  })

  it('Finding #1e: ambiguous identical twins (identical headers AND body) on replaceAll fall back safely instead of jumping', () => {
    const oldDoc = makeDoc([
      makeTable(['K', 'V'], [['same', 'row']]),
      makeTable(['K', 'V'], [['same', 'row']]),
    ])
    const state0 = createTrackerState(oldDoc)
    setTrackedTableRatios(state0, state0.tables[0].pos, [0.7, 0.3])

    // AI inserts a 3rd completely identical copy (now 3 indistinguishable twins)
    const nextDoc = makeDoc([
      makeTable(['K', 'V'], [['same', 'row']]),
      makeTable(['K', 'V'], [['same', 'row']]),
      makeTable(['K', 'V'], [['same', 'row']]),
    ])
    const res = reconcileFullReplace(state0.tables, state0.dormant, collectDocTables(nextDoc))
    assert.equal(res.tables.every((t) => t.ratios === null), true, 'ambiguous identical twins must fail safely to default')
  })

  it('Finding #1f: deleting resized table during replaceAll does NOT steal an existing untouched overlapping-header table', () => {
    const h = makeStateWithTracker([
      makeTable(['Name', 'Type', 'Desc'], [['a', 'int', 'descA']]),
      makeTable(['Name', 'Type', 'Default', 'Desc'], [['b', 'str', '""', 'descB']]),
    ])
    setTrackedTableRatios(h.tracker, h.tracker.tables[0].pos, [0.5, 0.2, 0.3])

    h.replaceAllDoc([
      makeTable(['Name', 'Type', 'Default', 'Desc'], [['b', 'str', '""', 'descB']]),
    ])
    assert.equal(h.tracker.tables.length, 1)
    assert.equal(h.tracker.tables[0].ratios, null, 'untouched surviving table keeps default widths across replaceAll')
  })

  it('Finding #2: typing into headers of a blank-header or partially-blank-header table preserves resized widths', () => {
    const h = makeStateWithTracker([
      makeTable(['', '', ''], [['1', '2', '3']]),
      makeTable(['', 'X'], [['a', 'b']]),
    ])
    const t0 = h.tracker.tables[0]
    const t1 = h.tracker.tables[1]
    setTrackedTableRatios(h.tracker, t0.pos, [0.5, 0.2, 0.3])
    setTrackedTableRatios(h.tracker, t1.pos, [0.25, 0.75])

    // Type 'H' inside first blank header cell's paragraph (table+1 -> row+1 -> cell+1 -> para+1 = +4)
    h.dispatch(h.state.tr.insertText('H', t0.pos + 4))
    assert.deepEqual(h.tracker.tables[0].headers, ['H', '', ''])
    assertNear(h.tracker.tables[0].ratios[0], 0.5)
    assertNear(h.tracker.tables[0].ratios[1], 0.2)
    assertNear(h.tracker.tables[0].ratios[2], 0.3)

    // Edit 'X' -> 'XY' in second table (['', 'X'])
    const t1Now = h.tracker.tables[1]
    // Find pos of 'X' inside t1Now
    let xPos = -1
    h.state.doc.nodesBetween(t1Now.pos, t1Now.end, (node, pos) => {
      if (node.isText && node.text === 'X') xPos = pos + 1
    })
    assert.ok(xPos > 0)
    h.dispatch(h.state.tr.insertText('Y', xPos))
    assert.deepEqual(h.tracker.tables[1].headers, ['', 'XY'])
    assertNear(h.tracker.tables[1].ratios[0], 0.25)
    assertNear(h.tracker.tables[1].ratios[1], 0.75)
  })

  it('Finding #9 & moveTableColumn: deleting a column and pressing Cmd+Z restores EXACT original widths, and column reorder permutes widths', () => {
    const h = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('top')]),
      makeTable(['A', 'B', 'C'], [['a1', 'b1', 'c1']]),
    ])
    const t0 = h.tracker.tables[0]
    setTrackedTableRatios(h.tracker, t0.pos, [0.2, 0.3, 0.5])

    // Reorder column 2 ('C') to position 0 via prosemirror-tables moveTableColumn
    // (mirrors Milkdown Crepe's selectColCommand + moveColCommand sequence).
    let cCellPos = -1
    let c1CellPos = -1
    h.state.doc.descendants((node, pos) => {
      if (node.type.name === 'table_header' && node.textContent === 'C') cCellPos = pos
      if (node.type.name === 'table_cell' && node.textContent === 'c1') c1CellPos = pos
    })
    assert.ok(cCellPos >= 0 && c1CellPos >= 0)
    h.dispatch(h.state.tr.setSelection(CellSelection.create(h.state.doc, cCellPos, c1CellPos)))
    assert.equal(h.run(moveTableColumn({ from: 2, to: 0, pos: t0.pos + 1 })), true)
    assert.deepEqual(h.tracker.tables[0].headers, ['C', 'A', 'B'])
    assertNear(h.tracker.tables[0].ratios[0], 0.5)
    assertNear(h.tracker.tables[0].ratios[1], 0.2)
    assertNear(h.tracker.tables[0].ratios[2], 0.3)

    // Undo column reorder -> back to A, B, C with exact [0.2, 0.3, 0.5]
    assert.equal(h.run(undo), true)
    assert.deepEqual(h.tracker.tables[0].headers, ['A', 'B', 'C'])
    assertNear(h.tracker.tables[0].ratios[0], 0.2)
    assertNear(h.tracker.tables[0].ratios[1], 0.3)
    assertNear(h.tracker.tables[0].ratios[2], 0.5)

    // Place selection in column B ('B') and delete column B via prosemirror-tables deleteColumn
    let bPos = -1
    h.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'B') bPos = pos
    })
    h.dispatch(h.state.tr.setSelection(TextSelection.create(h.state.doc, bPos)))
    assert.equal(h.run(deleteColumn), true)
    assert.deepEqual(h.tracker.tables[0].headers, ['A', 'C'])
    assertNear(h.tracker.tables[0].ratios[0], 0.2 / 0.7)
    assertNear(h.tracker.tables[0].ratios[1], 0.5 / 0.7)

    // Undo column deletion -> MUST restore EXACT [0.2, 0.3, 0.5] (not drifted [0.19, 0.33, 0.48]!)
    assert.equal(h.run(undo), true)
    assert.deepEqual(h.tracker.tables[0].headers, ['A', 'B', 'C'])
    assertNear(h.tracker.tables[0].ratios[0], 0.2, 1e-6, 'col A exact undo')
    assertNear(h.tracker.tables[0].ratios[1], 0.3, 1e-6, 'col B exact undo')
    assertNear(h.tracker.tables[0].ratios[2], 0.5, 1e-6, 'col C exact undo')

    // Adding a column reconciles proportionally, and undo restores exact [0.2, 0.3, 0.5]
    assert.equal(h.run(addColumnAfter), true)
    assert.equal(h.tracker.tables[0].colCount, 4)
    assert.equal(h.run(undo), true)
    assertNear(h.tracker.tables[0].ratios[0], 0.2, 1e-6)
    assertNear(h.tracker.tables[0].ratios[1], 0.3, 1e-6)
    assertNear(h.tracker.tables[0].ratios[2], 0.5, 1e-6)
  })

  it('clears individual tables on double-click reset and clears entire session on resetTrackerState', () => {
    const h = makeStateWithTracker([
      makeTable(['A', 'B'], [['1', '2']]),
      makeTable(['C', 'D'], [['3', '4']]),
    ])
    setTrackedTableRatios(h.tracker, h.tracker.tables[0].pos, [0.3, 0.7])
    setTrackedTableRatios(h.tracker, h.tracker.tables[1].pos, [0.4, 0.6])

    clearTrackedTableRatios(h.tracker, h.tracker.tables[0].pos)
    assert.equal(h.tracker.tables[0].ratios, null)
    assertNear(h.tracker.tables[1].ratios[0], 0.4)

    resetTrackerState(h.tracker)
    assert.equal(h.tracker.tables[1].ratios, null)
    assert.equal(h.tracker.dormant.length, 0)
  })

  it('Round 2 Finding A: AI cell edit and row append on blank-header and duplicate-header tables preserve custom widths', () => {
    // Common `| | Plan A | Plan B |` blank first header layout
    const blank = makeStateWithTracker([
      makeTable(['', 'Plan A', 'Plan B'], [
        ['Price', '$10', '$20'],
        ['Seats', '1', '5'],
      ]),
    ])
    setTrackedTableRatios(blank.tracker, blank.tracker.tables[0].pos, [0.5, 0.1667, 0.3333])

    // AI edits one cell on disk (replaceAll)
    blank.replaceAllDoc([
      makeTable(['', 'Plan A', 'Plan B'], [
        ['Price', '$12', '$20'],
        ['Seats', '1', '5'],
      ]),
    ])
    assertNear(blank.tracker.tables[0].ratios[0], 0.5, 1e-3, 'blank-header cell edit keeps col 0')
    assertNear(blank.tracker.tables[0].ratios[1], 0.1667, 1e-3, 'blank-header cell edit keeps col 1')
    assertNear(blank.tracker.tables[0].ratios[2], 0.3333, 1e-3, 'blank-header cell edit keeps col 2')

    // AI appends a row on disk (replaceAll)
    blank.replaceAllDoc([
      makeTable(['', 'Plan A', 'Plan B'], [
        ['Price', '$12', '$20'],
        ['Seats', '1', '5'],
        ['SSO', 'No', 'Yes'],
      ]),
    ])
    assertNear(blank.tracker.tables[0].ratios[0], 0.5, 1e-3, 'blank-header row append keeps col 0')
    assertNear(blank.tracker.tables[0].ratios[2], 0.3333, 1e-3, 'blank-header row append keeps col 2')

    // Duplicate headers `| Metric | Metric | Notes |`
    const dup = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('heading')]),
      makeTable(['Metric', 'Metric', 'Notes'], [
        ['CPU', 'GPU', 'ok'],
        ['RAM', 'Disk', 'ok'],
      ]),
    ])
    setTrackedTableRatios(dup.tracker, dup.tracker.tables[0].pos, [0.2, 0.3, 0.5])
    dup.replaceAllDoc([
      schema.node('paragraph', null, [schema.text('heading')]),
      makeTable(['Metric', 'Metric', 'Notes'], [
        ['CPU', 'GPU', 'updated'],
        ['RAM', 'Disk', 'ok'],
        ['Net', 'IO', 'new'],
      ]),
    ])
    assertNear(dup.tracker.tables[0].ratios[0], 0.2)
    assertNear(dup.tracker.tables[0].ratios[1], 0.3)
    assertNear(dup.tracker.tables[0].ratios[2], 0.5)
  })

  it('Round 2 Finding B: MoveCol moves widths with columns on blank-header and duplicate-header tables (both multi-block and single-table docs)', () => {
    const moveCol0To2 = (h) => {
      const t = h.tracker.tables[0]
      let firstHeaderPos = -1
      let firstBodyPos = -1
      const headerRow = h.state.doc.nodeAt(t.pos).firstChild
      const bodyRow = h.state.doc.nodeAt(t.pos).child(1)
      firstHeaderPos = t.pos + 1 + 1 // table(+1) -> header_row(+1) -> first header cell
      firstBodyPos = t.pos + 1 + headerRow.nodeSize + 1 // table(+1) -> after header_row -> body_row(+1) -> first body cell
      assert.ok(bodyRow)
      h.dispatch(h.state.tr.setSelection(CellSelection.create(h.state.doc, firstHeaderPos, firstBodyPos)))
      assert.equal(h.run(moveTableColumn({ from: 0, to: 2, pos: t.pos + 1 })), true)
    }

    // 1) Multi-block doc with blank first header
    const multiBlank = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('top')]),
      makeTable(['', 'Plan A', 'Plan B'], [['Price', '$10', '$20']]),
    ])
    setTrackedTableRatios(multiBlank.tracker, multiBlank.tracker.tables[0].pos, [0.5, 0.1667, 0.3333])
    moveCol0To2(multiBlank)
    assert.deepEqual(multiBlank.tracker.tables[0].headers, ['Plan A', 'Plan B', ''])
    assertNear(multiBlank.tracker.tables[0].ratios[0], 0.1667, 1e-3)
    assertNear(multiBlank.tracker.tables[0].ratios[1], 0.3333, 1e-3)
    assertNear(multiBlank.tracker.tables[0].ratios[2], 0.5, 1e-3)

    // 2) Single-table-only doc with blank first header (0..doc.content.size replace)
    const singleBlank = makeStateWithTracker([
      makeTable(['', 'Plan A', 'Plan B'], [['Price', '$10', '$20']]),
    ])
    setTrackedTableRatios(singleBlank.tracker, singleBlank.tracker.tables[0].pos, [0.5, 0.1667, 0.3333])
    moveCol0To2(singleBlank)
    assert.deepEqual(singleBlank.tracker.tables[0].headers, ['Plan A', 'Plan B', ''])
    assertNear(singleBlank.tracker.tables[0].ratios[0], 0.1667, 1e-3)
    assertNear(singleBlank.tracker.tables[0].ratios[1], 0.3333, 1e-3)
    assertNear(singleBlank.tracker.tables[0].ratios[2], 0.5, 1e-3)

    // 3) Single-table-only doc with duplicate headers (distinct body columns)
    const singleDup = makeStateWithTracker([
      makeTable(['Dup', 'Dup', 'Unique'], [['c0', 'c1', 'c2']]),
    ])
    setTrackedTableRatios(singleDup.tracker, singleDup.tracker.tables[0].pos, [0.5, 0.2, 0.3])
    moveCol0To2(singleDup)
    assert.deepEqual(singleDup.tracker.tables[0].headers, ['Dup', 'Unique', 'Dup'])
    assertNear(singleDup.tracker.tables[0].ratios[0], 0.2, 1e-3)
    assertNear(singleDup.tracker.tables[0].ratios[1], 0.3, 1e-3)
    assertNear(singleDup.tracker.tables[0].ratios[2], 0.5, 1e-3)
  })

  it('Round 2 Finding C: blank-header column add/delete preserves proportions and Cmd+Z restores exact widths (including 2-col -> 1-col -> 2-col)', () => {
    // 1) Completely blank 3-column table: add column, then undo
    const blank3 = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('doc')]),
      makeTable(['', '', ''], [['', '', '']]),
    ])
    const t0 = blank3.tracker.tables[0]
    setTrackedTableRatios(blank3.tracker, t0.pos, [0.5, 0.2, 0.3])

    // Select first header cell paragraph (table+1 -> row+1 -> cell+1 -> para+1 = +4) and add column after it
    blank3.dispatch(blank3.state.tr.setSelection(TextSelection.create(blank3.state.doc, t0.pos + 4)))
    assert.equal(blank3.run(addColumnAfter), true)
    assert.equal(blank3.tracker.tables[0].colCount, 4)
    assert.ok(blank3.tracker.tables[0].ratios, 'positional mapping preserves proportions even on blank headers')
    assertNear(blank3.tracker.tables[0].ratios[0], 0.5 * 0.75, 1e-4)
    assertNear(blank3.tracker.tables[0].ratios[1], 0.25, 1e-4)
    assertNear(blank3.tracker.tables[0].ratios[2], 0.2 * 0.75, 1e-4)
    assertNear(blank3.tracker.tables[0].ratios[3], 0.3 * 0.75, 1e-4)

    // Undo restores exact [0.5, 0.2, 0.3]
    assert.equal(blank3.run(undo), true)
    assert.equal(blank3.tracker.tables[0].colCount, 3)
    assertNear(blank3.tracker.tables[0].ratios[0], 0.5, 1e-6)
    assertNear(blank3.tracker.tables[0].ratios[1], 0.2, 1e-6)
    assertNear(blank3.tracker.tables[0].ratios[2], 0.3, 1e-6)

    // 2) Deleting 1 column from a 2-column table (leaving 1 column -> null ratios), then Cmd+Z restores exact widths!
    const twoCol = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('doc')]),
      makeTable(['Col1', 'Col2'], [['a', 'b']]),
    ])
    const t2 = twoCol.tracker.tables[0]
    setTrackedTableRatios(twoCol.tracker, t2.pos, [0.7, 0.3])
    twoCol.dispatch(twoCol.state.tr.setSelection(TextSelection.create(twoCol.state.doc, t2.pos + 4)))
    assert.equal(twoCol.run(deleteColumn), true)
    assert.equal(twoCol.tracker.tables[0].colCount, 1)
    assert.equal(twoCol.tracker.tables[0].ratios, null)

    // Undo returns to 2 columns -> restores exact [0.7, 0.3] from retained snapshots!
    assert.equal(twoCol.run(undo), true)
    assert.equal(twoCol.tracker.tables[0].colCount, 2)
    assertNear(twoCol.tracker.tables[0].ratios[0], 0.7, 1e-6)
    assertNear(twoCol.tracker.tables[0].ratios[1], 0.3, 1e-6)
  })

  it('Round 2 Finding F & Round 3 Finding 1: full body rewrite on same 1-to-1 table keeps widths; moved/added unrelated same-header table and ties do NOT steal widths', () => {
    // 1) Round 3 Finding 1: AI rewrites every body cell of the same single table (TBD -> Alice/done/shipped)
    const rewrite = makeStateWithTracker([
      makeTable(['Name', 'State', 'Note'], [['TBD', 'TBD', 'TBD']]),
    ])
    setTrackedTableRatios(rewrite.tracker, rewrite.tracker.tables[0].pos, [0.5, 1 / 6, 1 / 3])
    rewrite.replaceAllDoc([
      makeTable(['Name', 'State', 'Note'], [['Alice', 'done', 'shipped']]),
    ])
    assertNear(rewrite.tracker.tables[0].ratios[0], 0.5, 1e-4, 'full body rewrite keeps col 0')
    assertNear(rewrite.tracker.tables[0].ratios[1], 1 / 6, 1e-4, 'full body rewrite keeps col 1')
    assertNear(rewrite.tracker.tables[0].ratios[2], 1 / 3, 1e-4, 'full body rewrite keeps col 2')

    // 2) Deleted resized Key|Val at index 0 + unrelated new Key|Val added at index 1 after another table
    const moved = makeStateWithTracker([
      makeTable(['Key', 'Val'], [['old_a', '100'], ['old_b', '200']]),
      makeTable(['Other', 'Col'], [['x', 'y']]),
    ])
    setTrackedTableRatios(moved.tracker, moved.tracker.tables[0].pos, [0.7, 0.3])
    moved.replaceAllDoc([
      makeTable(['Other', 'Col'], [['x', 'y']]),
      makeTable(['Key', 'Val'], [['completely_new', '999'], ['other', '888']]),
    ])
    assert.equal(moved.tracker.tables[0].ratios, null)
    assert.equal(moved.tracker.tables[1].ratios, null, 'unrelated same-header table at new index must stay equal-width')

    // 3) Tie at best score must block fallthrough to a weaker match
    const oldDoc = makeDoc([
      makeTable(['Key', 'Val'], [['shared1', '1'], ['shared2', '2'], ['weak', '3']]),
    ])
    const state0 = createTrackerState(oldDoc)
    setTrackedTableRatios(state0, state0.tables[0].pos, [0.7, 0.3])

    // new0 and new1 tie with score 12 (1 matching row + 2 cells); new2 has weaker score 11
    const nextDoc = makeDoc([
      makeTable(['Key', 'Val'], [['shared1', '1'], ['diffA', 'x']]),
      makeTable(['Key', 'Val'], [['shared2', '2'], ['diffB', 'y']]),
      makeTable(['Key', 'Val'], [['weak', '3'], ['diffC', 'z']]),
    ])
    const res = reconcileFullReplace(state0.tables, state0.dormant, collectDocTables(nextDoc))
    assert.equal(
      res.tables.every((t) => t.ratios === null),
      true,
      'tied top matches must block fallthrough to weaker pair',
    )
  })

  it('Round 3 Findings 2, 3, 4: blank-header add+delete uses live mapping (no stale snapshot), new empty table does not inherit deleted empty table widths, and Cmd+Z after ambiguous MoveCol restores widths', () => {
    // Finding 2: blank 3-col [0.5, 1/6, 1/3] -> add col after col 1 -> delete col 0 -> must give [0.2, 0.4, 0.4] (144/288/288), NOT stale [0.5, 1/6, 1/3]!
    const blankAddDel = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('doc')]),
      makeTable(['', '', ''], [['', '', '']]),
    ])
    const bt0 = blankAddDel.tracker.tables[0]
    setTrackedTableRatios(blankAddDel.tracker, bt0.pos, [0.5, 1 / 6, 1 / 3])

    // Select col 1 (second header cell) and add column after it
    const hdrRow = blankAddDel.state.doc.nodeAt(bt0.pos).firstChild
    const col1ParaPos = bt0.pos + 1 + 1 + hdrRow.child(0).nodeSize + 2
    blankAddDel.dispatch(blankAddDel.state.tr.setSelection(TextSelection.create(blankAddDel.state.doc, col1ParaPos)))
    assert.equal(blankAddDel.run(addColumnAfter), true)
    assert.equal(blankAddDel.tracker.tables[0].colCount, 4)

    // Delete wide col 0 -> surviving cols [1/6 * 0.75, 0.25, 1/3 * 0.75] = [0.125, 0.25, 0.25] -> normalized [0.2, 0.4, 0.4]!
    const btNow = blankAddDel.tracker.tables[0]
    blankAddDel.dispatch(blankAddDel.state.tr.setSelection(TextSelection.create(blankAddDel.state.doc, btNow.pos + 4)))
    assert.equal(blankAddDel.run(deleteColumn), true)
    assert.equal(blankAddDel.tracker.tables[0].colCount, 3)
    assertNear(blankAddDel.tracker.tables[0].ratios[0], 0.2, 1e-4, 'narrow col keeps proportional 20% (not deleted col 50%)')
    assertNear(blankAddDel.tracker.tables[0].ratios[1], 0.4, 1e-4)
    assertNear(blankAddDel.tracker.tables[0].ratios[2], 0.4, 1e-4)

    // Finding 3: delete resized empty table, then insert brand-new empty table -> MUST NOT inherit old widths (whereas Cmd+Z DOES)
    const emptyIns = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('top')]),
      makeTable(['', ''], [['', '']]),
    ])
    const et0 = emptyIns.tracker.tables[0]
    setTrackedTableRatios(emptyIns.tracker, et0.pos, [0.7, 0.3])
    emptyIns.dispatch(emptyIns.state.tr.delete(et0.pos, et0.end))
    assert.equal(emptyIns.tracker.tables.length, 0)
    // Insert fresh empty table (non-history transaction, like `/table`)
    emptyIns.dispatch(emptyIns.state.tr.insert(emptyIns.state.doc.content.size, makeTable(['', ''], [['', '']])))
    assert.equal(emptyIns.tracker.tables.length, 1)
    assert.equal(emptyIns.tracker.tables[0].ratios, null, 'freshly inserted empty table must start untouched')

    // Finding 4: ambiguous MoveCol on K|K|Z (identical cols 0 & 1) resets to default, and Cmd+Z restores exact widths!
    const ambig = makeStateWithTracker([
      schema.node('paragraph', null, [schema.text('top')]),
      makeTable(['K', 'K', 'Z'], [['same', 'same', 'other']]),
    ])
    const at0 = ambig.tracker.tables[0]
    setTrackedTableRatios(ambig.tracker, at0.pos, [0.5, 0.2, 0.3])
    const aHdr = ambig.state.doc.nodeAt(at0.pos).firstChild
    const aBody = ambig.state.doc.nodeAt(at0.pos).child(1)
    const col1HdrPos = at0.pos + 1 + 1 + aHdr.child(0).nodeSize
    const col1BodyPos = at0.pos + 1 + aHdr.nodeSize + 1 + aBody.child(0).nodeSize
    ambig.dispatch(ambig.state.tr.setSelection(CellSelection.create(ambig.state.doc, col1HdrPos, col1BodyPos)))
    assert.equal(ambig.run(moveTableColumn({ from: 1, to: 2, pos: at0.pos + 1 })), true)
    assert.equal(ambig.tracker.tables[0].ratios, null, 'ambiguous MoveCol falls back to default')
    // Cmd+Z restores exact [0.5, 0.2, 0.3]!
    assert.equal(ambig.run(undo), true)
    assertNear(ambig.tracker.tables[0].ratios[0], 0.5, 1e-6)
    assertNear(ambig.tracker.tables[0].ratios[1], 0.2, 1e-6)
    assertNear(ambig.tracker.tables[0].ratios[2], 0.3, 1e-6)
  })

  it('Round 4 & 5 regression: typing 15+ characters in either a body cell OR a header cell after deleting a column does not evict the pre-delete snapshot before Cmd+Z', () => {
    for (const targetPrefix of ['Alice', 'Owner']) {
      const h = makeStateWithTracker([
        schema.node('paragraph', null, [schema.text('top')]),
        makeTable(['Role', 'Owner', 'Desc'], [['Lead', 'Alice', 'Note']]),
      ])
      const t0 = h.tracker.tables[0]
      setTrackedTableRatios(h.tracker, t0.pos, [0.5, 1 / 6, 1 / 3])

      // Delete column 0 ('Role')
      h.dispatch(h.state.tr.setSelection(TextSelection.create(h.state.doc, t0.pos + 4)))
      assert.equal(h.run(deleteColumn), true)
      assert.deepEqual(h.tracker.tables[0].headers, ['Owner', 'Desc'])

      // Type 15 separate character transactions into either body cell ('Alice') or header cell ('Owner')
      for (let i = 0; i < 15; i++) {
        let targetEnd = -1
        h.state.doc.descendants((node, pos) => {
          if (node.isText && node.text.startsWith(targetPrefix)) targetEnd = pos + node.text.length
        })
        assert.ok(targetEnd > 0)
        h.dispatch(h.state.tr.insertText('x', targetEnd))
      }

      // Undo typing group, then undo column delete -> MUST restore exact [0.5, 1/6, 1/3]
      let guard = 0
      while (h.tracker.tables[0].colCount < 3 && guard++ < 20) {
        assert.equal(h.run(undo), true)
      }
      assert.deepEqual(h.tracker.tables[0].headers, ['Role', 'Owner', 'Desc'])
      assertNear(h.tracker.tables[0].ratios[0], 0.5, 1e-6, `${targetPrefix}: col 0 exact undo`)
      assertNear(h.tracker.tables[0].ratios[1], 1 / 6, 1e-6, `${targetPrefix}: col 1 exact undo`)
      assertNear(h.tracker.tables[0].ratios[2], 1 / 3, 1e-6, `${targetPrefix}: col 2 exact undo`)
    }
  })
})

describe('table-widths DOM helpers & Milkdown Crepe contract', () => {
  function makeMockNode(tag, attrs = {}) {
    return {
      tagName: tag.toUpperCase(),
      attrs: new Map(Object.entries(attrs)),
      children: [],
      style: {},
      parentNode: null,
      ownerDocument: null,
      getAttribute(k) {
        return this.attrs.has(k) ? this.attrs.get(k) : null
      },
      setAttribute(k, v) {
        this.attrs.set(k, String(v))
      },
      removeAttribute(k) {
        this.attrs.delete(k)
      },
      hasAttribute(k) {
        return this.attrs.has(k)
      },
      appendChild(child) {
        child.parentNode = this
        child.ownerDocument = this.ownerDocument
        this.children.push(child)
        return child
      },
      prepend(child) {
        child.parentNode = this
        child.ownerDocument = this.ownerDocument
        this.children.unshift(child)
      },
      insertBefore(child, ref) {
        child.parentNode = this
        child.ownerDocument = this.ownerDocument
        const idx = this.children.indexOf(ref)
        if (idx < 0) this.children.push(child)
        else this.children.splice(idx, 0, child)
        return child
      },
      remove() {
        if (!this.parentNode) return
        const idx = this.parentNode.children.indexOf(this)
        if (idx >= 0) this.parentNode.children.splice(idx, 1)
        this.parentNode = null
      },
      get lastElementChild() {
        return this.children[this.children.length - 1] || null
      },
      querySelector(sel) {
        if (sel === `:scope > colgroup[${COLGROUP_ATTR}="true"]`) {
          return this.children.find((c) => c.tagName === 'COLGROUP' && c.getAttribute(COLGROUP_ATTR) === 'true') || null
        }
        if (sel === ':scope > tbody' || sel === ':scope > tbody.content-dom' || sel === 'tbody') {
          return this.children.find((c) => c.tagName === 'TBODY') || null
        }
        if (sel === 'tr') {
          return this.children.find((c) => c.tagName === 'TR') || null
        }
        return null
      },
      closest() {
        return null
      },
    }
  }

  it('inserts <colgroup> strictly before <tbody> and cleans it up cleanly on reset', () => {
    const doc = { createElement: (tag) => Object.assign(makeMockNode(tag), { ownerDocument: doc }) }
    const table = Object.assign(makeMockNode('table'), { ownerDocument: doc })
    const tbody = Object.assign(makeMockNode('tbody'), { ownerDocument: doc })
    table.appendChild(tbody)

    assert.equal(applyColgroupRatios(table, [0.25, 0.75]), true)
    assert.equal(table.children.length, 2)
    assert.equal(table.children[0].tagName, 'COLGROUP')
    assert.equal(table.children[1], tbody)
    assert.equal(table.getAttribute(CUSTOM_WIDTHS_ATTR), 'true')
    assert.equal(table.children[0].children[0].style.width, '25.0000%')
    assert.equal(table.children[0].children[1].style.width, '75.0000%')

    assert.equal(applyColgroupRatios(table, [0.2, 0.3, 0.5]), true)
    assert.equal(table.children[0].children.length, 3)
    assert.equal(applyColgroupRatios(table, [0.4, 0.6]), true)
    assert.equal(table.children[0].children.length, 2)

    clearColgroup(table)
    assert.equal(table.children.length, 1)
    assert.equal(table.children[0], tbody)
    assert.equal(table.hasAttribute(CUSTOM_WIDTHS_ATTR), false)
  })

  it('detects internal dividers only and ignores outer table edges and 1-column tables', () => {
    const makeTableWithCols = (rects) => {
      const tr = {
        tagName: 'TR',
        children: rects.map(([left, right]) => ({
          tagName: 'TH',
          getBoundingClientRect: () => ({ left, right, width: right - left }),
        })),
      }
      const tbody = { tagName: 'TBODY', querySelector: (s) => (s === 'tr' ? tr : null) }
      return { querySelector: () => tbody }
    }
    const makeYHandle = (left) => ({ getBoundingClientRect: () => ({ left, width: 1 }) })

    const table3 = makeTableWithCols([
      [100, 300],
      [300, 500],
      [500, 700],
    ])
    assert.equal(findInternalDividerIndex(makeYHandle(100), table3), -1)
    assert.equal(findInternalDividerIndex(makeYHandle(300), table3), 0)
    assert.equal(findInternalDividerIndex(makeYHandle(501), table3), 1)
    assert.equal(findInternalDividerIndex(makeYHandle(700), table3), -1)

    const table1 = makeTableWithCols([[100, 700]])
    assert.equal(findInternalDividerIndex(makeYHandle(700), table1), -1)

    const previewTbl = { closest: (s) => (s === '.drag-preview' ? {} : null) }
    const contentTbl = { closest: () => null }
    const fakeBlock = { querySelectorAll: () => [previewTbl, contentTbl] }
    assert.equal(findContentTable(fakeBlock), contentTbl)
  })

  it('pins Milkdown Crepe table-block DOM selectors & i18n keys against upstream upgrades', () => {
    const crepeTableBlockPath = path.join(ROOT, 'node_modules/@milkdown/components/lib/table-block/index.js')
    const src = fs.readFileSync(crepeTableBlockPath, 'utf8')
    for (const token of [
      'milkdown-table-block',
      'table-wrapper',
      'drag-preview',
      'y-line-drag-handle',
      'add-button',
      'data-display-type',
      'content-dom',
      'class: "children"',
    ]) {
      assert.ok(src.includes(token), `Milkdown Crepe table-block missing expected contract token: ${token}`)
    }
    assert.ok(strings.zh['table.resizeTitle'], 'zh table.resizeTitle string missing')
    assert.ok(strings.en['table.resizeTitle'], 'en table.resizeTitle string missing')
  })
})
