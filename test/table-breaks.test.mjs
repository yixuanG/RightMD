import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commands,
  config,
  defaultValueCtx,
  editorState,
  editorStateCtx,
  editorViewCtx,
  init,
  keymap,
  keymapCtx,
  parser,
  parserCtx,
  pasteRule,
  prosePluginsCtx,
  remarkCtx,
  schema as schemaPlugin,
  schemaCtx,
  serializer,
  serializerCtx,
} from '@milkdown/kit/core'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import { commonmark, hardbreakFilterNodes } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { Schema } from '@milkdown/kit/prose/model'
import { EditorState, NodeSelection, TextSelection } from '@milkdown/kit/prose/state'
import { unified } from 'unified'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import remarkStringify from 'remark-stringify'

import { findLocateMatch } from '../web/src/locate-match.js'
import { Preserver, normLine, quoteLines } from '../web/src/preserve.js'
import {
  createTableBreakHandler,
  insertTableHardbreak,
  isBrHtmlNode,
  isInsideTableCell,
  transformTableBrTree,
  useTableBreaks,
} from '../web/src/table-breaks.js'

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: { attrs: { level: { default: 1 } }, content: 'inline*', group: 'block' },
    code_block: { content: 'text*', group: 'block', marks: '', code: true },
    table: { content: 'table_header_row table_row+', group: 'block' },
    table_header_row: { content: 'table_header+' },
    table_row: { content: 'table_cell+' },
    table_header: { content: 'paragraph' },
    table_cell: { content: 'paragraph' },
    hardbreak: { inline: true, group: 'inline', selectable: false, leafText: () => '\n' },
    text: { group: 'inline' },
  },
  marks: {
    strong: {},
    em: {},
  },
})

function makeDocWithTable(headerText = 'Col A', cellContent = [schema.text('line 1')]) {
  return schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('outside paragraph')]),
    schema.node('table', null, [
      schema.node('table_header_row', null, [
        schema.node('table_header', null, [schema.node('paragraph', null, [schema.text(headerText)])]),
        schema.node('table_header', null, [schema.node('paragraph', null, [schema.text('Col B')])]),
      ]),
      schema.node('table_row', null, [
        schema.node('table_cell', null, [schema.node('paragraph', null, cellContent)]),
        schema.node('table_cell', null, [schema.node('paragraph', null, [schema.text('right')])]),
      ]),
    ]),
  ])
}

function findPosOf(doc, predicate) {
  let found = null
  doc.descendants((node, pos) => {
    if (found !== null) return false
    if (predicate(node, pos)) {
      found = { node, pos }
      return false
    }
    return true
  })
  return found
}

function makeProcessor() {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(() => transformTableBrTree)
    .use(remarkStringify, {
      handlers: { break: createTableBreakHandler() },
    })
}

// Boots the real Milkdown plugin pipeline (commonmark + gfm + useTableBreaks)
// headlessly in Node without needing a DOM EditorView.
async function createHeadlessMilkdown(md = '') {
  const prevAdd = globalThis.addEventListener
  const prevRemove = globalThis.removeEventListener
  const prevDispatch = globalThis.dispatchEvent
  const bus = new EventTarget()
  if (typeof globalThis.addEventListener !== 'function') {
    globalThis.addEventListener = bus.addEventListener.bind(bus)
    globalThis.removeEventListener = bus.removeEventListener.bind(bus)
    globalThis.dispatchEvent = bus.dispatchEvent.bind(bus)
  }
  try {
    const ctx = new Ctx(new Container(), new Clock())
    const configureList = [(c) => c.set(defaultValueCtx, md)]
    const userPlugins = [...commonmark, ...gfm]
    const fakeEditor = {
      config(fn) {
        configureList.push(fn)
        return fakeEditor
      },
      use(plugin) {
        userPlugins.push(...[plugin].flat())
        return fakeEditor
      },
    }
    useTableBreaks(fakeEditor)
    const configPlugin = config(async (c) => {
      await Promise.all(configureList.map((fn) => Promise.resolve(fn(c))))
    })
    const all = [
      schemaPlugin,
      parser,
      serializer,
      commands,
      keymap,
      pasteRule,
      editorState,
      init(fakeEditor),
      configPlugin,
      ...userPlugins,
    ]
    const handlers = all.map((p) => p(ctx.produce()))
    await Promise.all(handlers.map((h) => h()))
    const parse = ctx.get(parserCtx)
    const serialize = ctx.get(serializerCtx)
    const remark = ctx.get(remarkCtx)
    const pmSchema = ctx.get(schemaCtx)
    let currentState = ctx.get(editorStateCtx)
    const mockView = {
      editable: true,
      get state() {
        return currentState
      },
      set state(next) {
        currentState = next
      },
      dispatch(tr) {
        currentState = currentState.apply(tr)
      },
    }
    ctx.inject(editorViewCtx, mockView)
    const keymapHandlers = ctx.get(keymapCtx).build()
    const plugins = ctx.get(prosePluginsCtx)
    const filterNodes = ctx.get(hardbreakFilterNodes.key)
    const makePreserver = (source, doc) => {
      const p = new Preserver({
        serialize,
        schema: pmSchema,
        parse: (text) => remark.runSync(remark.parse(text), text),
        parseRaw: (text) => remark.parse(text),
      })
      p.rebase(source, doc)
      return p
    }
    return {
      ctx,
      parse,
      serialize,
      remark,
      schema: pmSchema,
      get state() {
        return currentState
      },
      view: mockView,
      keymapHandlers,
      plugins,
      filterNodes,
      makePreserver,
    }
  } finally {
    globalThis.addEventListener = prevAdd
    globalThis.removeEventListener = prevRemove
    globalThis.dispatchEvent = prevDispatch
  }
}

describe('isBrHtmlNode', () => {
  it('matches standard <br> tag variations', () => {
    for (const value of ['<br>', '<br/>', '<br />', '<BR>', '<Br   />', '  <br>  ', '<br >']) {
      assert.equal(isBrHtmlNode({ type: 'html', value }), true, `expected match for ${value}`)
    }
  })

  it('rejects non-br html and non-html nodes', () => {
    assert.equal(isBrHtmlNode({ type: 'html', value: '<b>' }), false)
    assert.equal(isBrHtmlNode({ type: 'html', value: '</br>' }), false)
    assert.equal(isBrHtmlNode({ type: 'html', value: '<br class="x">' }), false)
    assert.equal(isBrHtmlNode({ type: 'inlineCode', value: '<br>' }), false)
    assert.equal(isBrHtmlNode({ type: 'text', value: '<br>' }), false)
    assert.equal(isBrHtmlNode(null), false)
  })
})

describe('transformTableBrTree + createTableBreakHandler (remark round-trip)', () => {
  it('converts <br>/<br/>/<br /> inside body and header cells to break nodes and serializes them back as <br>', () => {
    const md = [
      '| H1<br>Sub | H2 |',
      '| :--- | :--- |',
      '| 1. 一<br>2. 二<br/>3. 三<br />4. **加粗<br>续行** | a<br><br>b |',
      '| `<br>` | <span>keep</span><br>after |',
      '| <br /> | plain |',
      '',
    ].join('\n')

    const proc = makeProcessor()
    const ast = proc.runSync(proc.parse(md), md)
    const rows = ast.children[0].children

    assert.deepEqual(
      rows[0].children[0].children.map((n) => n.type),
      ['text', 'break', 'text'],
    )
    assert.equal(rows[1].children[0].children.filter((n) => n.type === 'break').length, 3)
    const strong = rows[1].children[0].children.find((n) => n.type === 'strong')
    assert.deepEqual(
      strong.children.map((n) => n.type),
      ['text', 'break', 'text'],
    )
    assert.deepEqual(
      rows[1].children[1].children.map((n) => n.type),
      ['text', 'break', 'break', 'text'],
    )
    assert.deepEqual(
      rows[2].children[0].children.map((n) => ({ type: n.type, value: n.value })),
      [{ type: 'inlineCode', value: '<br>' }],
    )
    assert.deepEqual(
      rows[2].children[1].children.map((n) => n.type),
      ['html', 'text', 'html', 'break', 'text'],
    )
    assert.deepEqual(
      rows[3].children[0].children.map((n) => ({ type: n.type, value: n.value })),
      [{ type: 'html', value: '<br />' }],
    )

    const out = proc.stringify(ast)
    assert.match(out, /H1<br>Sub/)
    assert.match(out, /1\. 一<br>2\. 二<br>3\. 三<br>4\. \*\*加粗<br>续行\*\*/)
    assert.match(out, /a<br><br>b/)
    assert.match(out, /`<br>`/)
    assert.match(out, /<span>keep<\/span><br>after/)
  })

  it('does not touch <br> outside tables and preserves standard backslash hardbreaks in paragraphs/blockquotes', () => {
    const md = ['> 第一行\\', '> 第二行', '', '<br />', '', '段落一\\', '段落二', ''].join('\n')

    const proc = makeProcessor()
    const ast = proc.runSync(proc.parse(md), md)
    const out = proc.stringify(ast)
    assert.match(out, /> 第一行\\\n> 第二行/)
    assert.match(out, /段落一\\\n段落二/)
    assert.match(out, /<br \/>/)
  })

  it('createTableBreakHandler emits space in non-table newline-unsafe constructs and delegates to prevBreak', () => {
    const handler = createTableBreakHandler()
    assert.equal(handler({}, null, { stack: ['table', 'tableCell', 'phrasing'] }, {}), '<br>')
    assert.equal(handler({}, null, { stack: ['root', 'paragraph'] }, {}), '\\\n')
    assert.equal(
      handler(
        {},
        null,
        { stack: ['headingAtx'], unsafe: [{ character: '\n', inConstruct: 'headingAtx' }] },
        { before: 'hi' },
      ),
      ' ',
    )
    assert.equal(
      handler(
        {},
        null,
        { stack: ['headingAtx'], unsafe: [{ character: '\n', inConstruct: 'headingAtx' }] },
        { before: 'hi ' },
      ),
      '',
    )
    const custom = createTableBreakHandler(() => 'CUSTOM')
    assert.equal(custom({}, null, { stack: ['tableCell'] }, {}), '<br>')
    assert.equal(custom({}, null, { stack: ['paragraph'] }, {}), 'CUSTOM')
  })
})

describe('insertTableHardbreak (unit)', () => {
  it('inserts hardbreak inside table_cell at middle, end, and consecutively without splitting paragraph', () => {
    const doc = makeDocWithTable('Header', [schema.text('hello world')])
    const cell = findPosOf(doc, (n) => n.type.name === 'table_cell')
    const paraPos = cell.pos + 1

    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, paraPos + 1 + 5),
    })
    assert.equal(isInsideTableCell(state.selection.$from), true)
    assert.equal(
      insertTableHardbreak(state, (tr) => {
        state = state.apply(tr)
      }),
      true,
    )
    let para = findPosOf(state.doc, (n) => n.type.name === 'table_cell').node.firstChild
    assert.equal(para.childCount, 3)
    assert.equal(para.child(0).text, 'hello')
    assert.equal(para.child(1).type.name, 'hardbreak')
    assert.equal(para.child(2).text, ' world')

    const updatedCell = findPosOf(state.doc, (n) => n.type.name === 'table_cell')
    const endOfPara = updatedCell.pos + 1 + updatedCell.node.firstChild.nodeSize - 1
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, endOfPara)))
    assert.equal(
      insertTableHardbreak(state, (tr) => {
        state = state.apply(tr)
      }),
      true,
    )
    assert.equal(
      insertTableHardbreak(state, (tr) => {
        state = state.apply(tr)
      }),
      true,
    )
    const finalCell = findPosOf(state.doc, (n) => n.type.name === 'table_cell').node
    assert.equal(finalCell.childCount, 1)
    para = finalCell.firstChild
    assert.equal(para.child(para.childCount - 2).type.name, 'hardbreak')
    assert.equal(para.child(para.childCount - 1).type.name, 'hardbreak')
  })

  it('inserts hardbreak inside table_header cells and keeps hardbreak unmarked inside bold text', () => {
    const strong = schema.marks.strong.create()
    const doc = makeDocWithTable('Header', [schema.text('bold text', [strong])])
    const header = findPosOf(doc, (n) => n.type.name === 'table_header')
    let state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, header.pos + 2 + 3),
    })
    assert.equal(
      insertTableHardbreak(state, (tr) => {
        state = state.apply(tr)
      }),
      true,
    )
    const hPara = findPosOf(state.doc, (n) => n.type.name === 'table_header').node.firstChild
    assert.equal(hPara.child(0).text, 'Hea')
    assert.equal(hPara.child(1).type.name, 'hardbreak')
    assert.equal(hPara.child(2).text, 'der')

    const cell = findPosOf(state.doc, (n) => n.type.name === 'table_cell')
    const pStart = cell.pos + 2
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pStart + 4, pStart + 5)))
    assert.equal(
      insertTableHardbreak(state, (tr) => {
        state = state.apply(tr)
      }),
      true,
    )
    const cPara = findPosOf(state.doc, (n) => n.type.name === 'table_cell').node.firstChild
    assert.equal(cPara.child(0).text, 'bold')
    assert.equal(cPara.child(1).type.name, 'hardbreak')
    assert.equal(cPara.child(1).marks.length, 0)
    assert.equal(cPara.child(2).text, 'text')
  })

  it('returns false outside tables, and safely consumes cross-cell or read-only table presses without dispatching', () => {
    const doc = makeDocWithTable('H', [schema.text('left')])
    const outsideState = EditorState.create({ doc, selection: TextSelection.create(doc, 3) })
    assert.equal(isInsideTableCell(outsideState.selection.$from), false)
    assert.equal(insertTableHardbreak(outsideState, () => assert.fail('must not dispatch')), false)

    const cells = []
    doc.descendants((n, pos) => {
      if (n.type.name === 'table_cell') cells.push({ n, pos })
    })
    // Cross-cell selection inside table: returns true (consumes key) and never dispatches
    const crossState = EditorState.create({
      doc,
      selection: TextSelection.create(doc, cells[0].pos + 2, cells[1].pos + 3),
    })
    assert.equal(insertTableHardbreak(crossState, () => assert.fail('must not dispatch')), true)

    // Table-boundary selection (outside paragraph into table cell): consumes key and never dispatches
    const boundaryState = EditorState.create({
      doc,
      selection: TextSelection.create(doc, 3, cells[0].pos + 3),
    })
    assert.equal(insertTableHardbreak(boundaryState, () => assert.fail('must not dispatch')), true)

    // Read-only view inside table cell: consumes key and never dispatches
    const insideState = EditorState.create({
      doc,
      selection: TextSelection.create(doc, cells[0].pos + 2),
    })
    assert.equal(
      insertTableHardbreak(insideState, () => assert.fail('must not dispatch'), { editable: false }),
      true,
    )
  })
})

describe('Milkdown integration: useTableBreaks + real serializer + Preserver + keymap chain', () => {
  it('preserves trailing <br>, <br><br>, **b<br>**, and header H<br> across re-serialization and neighboring row edits', async () => {
    const md = [
      '| H<br> | Col B |',
      '| :--- | :--- |',
      '| tail<br> | x<br/>y |',
      '| tail<br><br> | **b<br>** |',
      '| <br><br> | <br /> |',
      '| edit-me | keep |',
      '',
    ].join('\n')

    const env = await createHeadlessMilkdown(md)
    assert.deepEqual(env.filterNodes, ['table', 'code_block'])

    const doc = env.parse(md)
    const preserver = env.makePreserver(md, doc)
    assert.equal(preserver.output(doc).text, md, 'untouched document must round-trip byte-for-byte')

    // Re-serialize the whole doc directly through Milkdown's real serializer
    const ser = env.serialize(doc)
    assert.match(ser, /\|\s*H<br>\s*\|\s*Col B\s*\|/)
    assert.match(ser, /\|\s*tail<br>\s*\|\s*x<br>y\s*\|/)
    assert.match(ser, /\|\s*tail<br><br>\s*\|\s*\*\*b<br>\*\*\s*\|/)
    assert.match(ser, /\|\s*<br><br>\s*\|\s*\|/)

    // Edit the last row so column width widens and forces every row to re-pad via Preserver
    const editCell = findPosOf(doc, (n) => n.type.name === 'table_cell' && n.textContent === 'edit-me')
    let state = env.state
    state = state.apply(
      state.tr.insertText(' with a much wider edited string to force table re-padding', editCell.pos + 2 + 'edit-me'.length),
    )
    const saved = preserver.output(state.doc).text
    assert.match(saved, /\|\s*H<br>\s*\|/)
    assert.match(saved, /\|\s*tail<br>\s*\|/)
    assert.match(saved, /\|\s*tail<br><br>\s*\|\s*\*\*b<br>\*\*\s*\|/)
    assert.match(saved, /\|\s*<br><br>\s*\|\s*\|/)

    // Re-parse the saved markdown and verify all trailing breaks still survive
    const reloaded = env.parse(saved)
    const reserialized = env.serialize(reloaded)
    assert.match(reserialized, /\|\s*H<br>\s*\|/)
    assert.match(reserialized, /\|\s*tail<br>\s*\|/)
    assert.match(reserialized, /\|\s*tail<br><br>\s*\|\s*\*\*b<br>\*\*\s*\|/)
    assert.match(reserialized, /\|\s*<br><br>\s*\|\s*\|/)
  })

  it('keymap chain runs Shift-Enter and Alt-Enter in single cells, blocks cross-cell merges, and preserves non-table Shift-Enter', async () => {
    const md = ['Outside paragraph', '', '| Col A | Col B |', '| :--- | :--- |', '| cell | right |', ''].join('\n')
    const env = await createHeadlessMilkdown(md)
    const { keymapHandlers, view } = env
    const initialState = env.state

    const runKey = (state, keyName, { editable = true } = {}) => {
      view.editable = editable
      view.state = state
      const handled = keymapHandlers[keyName](view.state, (tr) => view.dispatch(tr), view)
      return { handled, state: view.state }
    }

    // 1. Cross-cell TextSelection + Shift-Enter / Alt-Enter: must NOT merge cells or delete text!
    const cells = []
    initialState.doc.descendants((n, pos) => {
      if (n.type.name === 'table_cell') cells.push({ n, pos })
    })
    const crossStart = initialState.apply(
      initialState.tr.setSelection(TextSelection.create(initialState.doc, cells[0].pos + 4, cells[1].pos + 4)),
    )
    const beforeCross = env.serialize(crossStart.doc)
    const afterCrossShift = runKey(crossStart, 'Shift-Enter')
    assert.equal(env.serialize(afterCrossShift.state.doc), beforeCross, 'Shift-Enter on cross-cell selection must not mutate doc')
    const afterCrossAlt = runKey(crossStart, 'Alt-Enter')
    assert.equal(env.serialize(afterCrossAlt.state.doc), beforeCross, 'Alt-Enter on cross-cell selection must not mutate doc')

    // 2. Read-only view inside table cell: neither Shift-Enter nor Alt-Enter mutates doc
    const roStart = initialState.apply(
      initialState.tr.setSelection(TextSelection.create(initialState.doc, cells[0].pos + 4)),
    )
    assert.equal(env.serialize(runKey(roStart, 'Shift-Enter', { editable: false }).state.doc), beforeCross)
    assert.equal(env.serialize(runKey(roStart, 'Alt-Enter', { editable: false }).state.doc), beforeCross)

    // 3. Single cell Shift-Enter at end of cell -> saves trailing <br>, second Alt-Enter -> <br><br>!
    let cellState = initialState.apply(
      initialState.tr.setSelection(TextSelection.create(initialState.doc, cells[0].pos + 2 + 'cell'.length)),
    )
    const r1 = runKey(cellState, 'Shift-Enter')
    assert.equal(r1.handled, true)
    cellState = r1.state
    assert.match(env.serialize(cellState.doc), /\|\s*cell<br>\s*\|\s*right\s*\|/)
    const r2 = runKey(cellState, 'Alt-Enter')
    assert.equal(r2.handled, true)
    cellState = r2.state
    assert.match(env.serialize(cellState.doc), /\|\s*cell<br><br>\s*\|\s*right\s*\|/)

    // 4. Outside-table Shift-Enter still inserts normal Milkdown backslash hardbreak
    const outStart = initialState.apply(
      initialState.tr.setSelection(TextSelection.create(initialState.doc, 1 + 'Outside'.length)),
    )
    const rOut = runKey(outStart, 'Shift-Enter')
    assert.equal(rOut.handled, true)
    assert.match(env.serialize(rOut.state.doc), /Outside\\\n(?:&#x20;|\s)*paragraph/)

    // 5. Non-TextSelection (NodeSelection on table) does not crash or corrupt
    const tablePos = findPosOf(initialState.doc, (n) => n.type.name === 'table').pos
    const nodeSelStart = initialState.apply(
      initialState.tr.setSelection(NodeSelection.create(initialState.doc, tablePos)),
    )
    const rNode = runKey(nodeSelStart, 'Shift-Enter')
    assert.equal(env.serialize(rNode.state.doc), beforeCross)
  })
})

describe('normLine and findLocateMatch with <br> in table cells and literal `<br>`', () => {
  it('normalizes <br> / <br /> to spaces and locates multi-line table cell quotes accurately', () => {
    assert.equal(normLine('第一行<br>第二行<br />第三行'), '第一行 第二行 第三行')
    assert.equal(normLine('1. 后端幕后<br>2. 轻活 vs 重活<br />3. 数据库'), '后端幕后 2. 轻活 vs 重活 3. 数据库')

    const doc = makeDocWithTable('知识点', [
      schema.text('第一行内容'),
      schema.node('hardbreak'),
      schema.text('第二行内容'),
    ])
    const hit = findLocateMatch(doc, {
      text: '| 第一行内容<br>第二行内容 |',
    })
    assert.ok(hit && hit.kind === 'inline')
    assert.equal(doc.textBetween(hit.from, hit.to, '\n'), '第一行内容\n第二行内容')

    const multiColDoc = makeDocWithTable('Col', [
      schema.text('one'),
      schema.node('hardbreak'),
      schema.text('two'),
    ])
    const multiColHit = findLocateMatch(multiColDoc, {
      text: '| one<br>two | right |',
    })
    assert.ok(multiColHit && multiColHit.kind === 'inline')
    assert.equal(multiColDoc.textBetween(multiColHit.from, multiColHit.to, '\n'), 'one\ntwo\nright')
  })

  it('still locates literal `<br>` text in paragraphs, table rows, and code blocks', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Use <br> to break lines')]),
      schema.node('table', null, [
        schema.node('table_header_row', null, [
          schema.node('table_header', null, [schema.node('paragraph', null, [schema.text('Example')])]),
        ]),
        schema.node('table_row', null, [
          schema.node('table_cell', null, [schema.node('paragraph', null, [schema.text('use <br> tag')])]),
        ]),
      ]),
      schema.node('code_block', null, [schema.text('a    b<br>c')]),
    ])

    // 1. Paragraph with inline code `<br>`
    const paraHit = findLocateMatch(doc, { text: 'Use `<br>` to break lines' })
    assert.ok(paraHit && paraHit.kind === 'inline', 'paragraph containing literal `<br>` must locate')
    assert.equal(doc.textBetween(paraHit.from, paraHit.to, '\n'), 'Use <br> to break lines')

    // 2. Table row with inline code `<br>`
    const tableHit = findLocateMatch(doc, { text: '| use `<br>` tag |' })
    assert.ok(tableHit && tableHit.kind === 'inline', 'table row containing literal `<br>` must locate')
    assert.equal(doc.textBetween(tableHit.from, tableHit.to, '\n'), 'use <br> tag')

    // 3. Code block with extra whitespace + literal `<br>`
    const codeHit = findLocateMatch(doc, { text: 'a b<br>c' })
    assert.ok(codeHit && codeHit.kind === 'code', 'code block containing literal <br> must locate')
    assert.equal(codeHit.lineStart, 0)
    assert.equal(codeHit.lineEnd, 0)

    // 4. Standalone `<br>` quote in paragraph, table cell, and code block
    const soloParaDoc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Use <br> to break lines')]),
    ])
    const soloParaHit = findLocateMatch(soloParaDoc, { text: '`<br>`' })
    assert.ok(soloParaHit && soloParaHit.kind === 'inline', 'standalone `<br>` quote must locate in paragraph')
    assert.equal(soloParaDoc.textBetween(soloParaHit.from, soloParaHit.to, '\n'), '<br>')

    const soloCellDoc = makeDocWithTable('Col', [schema.text('use <br> tag')])
    const soloCellHit = findLocateMatch(soloCellDoc, { text: '`<br>`' })
    assert.ok(soloCellHit && soloCellHit.kind === 'inline', 'standalone `<br>` quote must locate in table cell')
    assert.equal(soloCellDoc.textBetween(soloCellHit.from, soloCellHit.to, '\n'), '<br>')

    const soloCodeDoc = schema.node('doc', null, [
      schema.node('code_block', null, [schema.text('first\n<br>\nlast')]),
    ])
    const soloCodeHit = findLocateMatch(soloCodeDoc, { text: '<br>' })
    assert.ok(soloCodeHit && soloCodeHit.kind === 'code', 'standalone <br> line in code block must locate')
    assert.equal(soloCodeHit.lineStart, 1)
    assert.equal(soloCodeHit.lineEnd, 1)

    // 5. Empty-cell `<br />` placeholder row still locates cleanly
    const placeholderDoc = makeDocWithTable('Col', [schema.text('plain')])
    const placeholderHit = findLocateMatch(placeholderDoc, { text: '| plain | <br /> |' })
    assert.ok(placeholderHit && placeholderHit.kind === 'inline', 'row with empty-cell <br /> placeholder must locate')
    assert.equal(placeholderDoc.textBetween(placeholderHit.from, placeholderHit.to, '\n'), 'plain')

    // 6. quoteLines keeps exact line range for standalone `<br>` and `<br>\nfoo` inside an HTML/code block
    const htmlBlock = ['# T', '', '<div>', '<br>', 'foo', '</div>', ''].join('\n')
    const out = { text: htmlBlock, blocks: [[0, 3], [5, htmlBlock.length - 1]] }
    assert.equal(quoteLines(out, 1, 1, '<br>'), '4')
    assert.equal(quoteLines(out, 1, 1, '<br>\nfoo'), '4-5')
  })
})
