// Collapsible `<details>` blocks. The interactive half (chevron, clicks, focus) is
// checked in scripts/smoke.mjs.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getMarkdown, replaceAll } from '@milkdown/kit/utils'

import { convertBlockAt, detectBlockKind } from '../web/src/block-menu.js'
import { scanDetailsTags } from '../web/src/details-markdown.js'
import { addToggleSlashItem, headingAbove, insertDetails, isDetailsExpanded, markDetailsExpanded } from '../web/src/details.js'
import { findLocateMatch } from '../web/src/locate-match.js'
import { normLine, quoteLines, sourceBlockAt } from '../web/src/preserve.js'
import { en, zh } from '../web/src/strings.js'
import { editor, names, parse, parseDoc, schema, serialize } from './helpers/milkdown.mjs'

// A toggle as plain data: [open, summary, [body block types]].
const shape = (node) => [node.attrs.open, node.firstChild.textContent, node.lastChild.content.content.map((n) => (n.type.name === 'details' ? shape(n) : n.type.name))]
const toggles = (doc) => doc.content.content.filter((n) => n.type.name === 'details').map(shape)
const p = ['paragraph']

describe('reading <details>', () => {
  // Every form opens as a toggle, stays mapped to the file, and writes back byte for byte.
  const FORMS = {
    'both tags on one line': ['<details> <summary>AI 怎么得出答案？</summary>\n\n用一段会议记录。\n\n</details>\n', [[false, 'AI 怎么得出答案？', p]]],
    'a line for each tag, open': ['<details open>\n<summary>T</summary>\n\nB\n\n</details>\n', [[true, 'T', p]]],
    'upper case, open="", other attributes': ['<DETAILS class="faq" OPEN="">\n<Summary id="s">T</Summary>\n\nB\n\n</Details>\n', [[true, 'T', p]]],
    'no blank lines': ['<details>\n<summary>T</summary>\nBody\n</details>\n', [[false, 'T', p]]],
    'all on one line': ['<details><summary>T</summary>Body</details>\n', [[false, 'T', p]]],
    'no body': ['<details>\n<summary>Empty</summary>\n</details>\n', [[false, 'Empty', p]]],
    'no summary': ['<details>\n\nBody\n\n</details>\n', [[false, '', p]]],
    'summary over several lines': ['<details>\n<summary>\n\nT **b**\n\n</summary>\n\nBody\n\n</details>\n', [[false, 'T b', p]]],
    'back to back': [
      '<details><summary>A</summary>\n\na\n\n</details>\n<details open><summary>B</summary>\n\nb\n\n</details>\n',
      [[false, 'A', p], [true, 'B', p]],
    ],
    nested: [
      '<details>\n<summary>Outer</summary>\n\nbefore\n\n<details open>\n<summary>Inner</summary>\ninside\n</details>\n\nafter\n\n</details>\n',
      [[false, 'Outer', ['paragraph', [true, 'Inner', p], 'paragraph']]],
    ],
    indented: ['  <details>\n  <summary>T</summary>\n\n  Body\n\n  </details>\n', [[false, 'T', p]]],
    'closing tag right under a table': ['<details><summary>T</summary>\n\n| a | b |\n| - | - |\n| 1 | 2 |\n</details>\n', [[false, 'T', ['table']]]],
    'tags named in code': [
      '<details>\n<summary>Use `<details>` and `</summary>`</summary>\n```html\n</details>\n<details>\n```\n</details>\n',
      [[false, 'Use <details> and </summary>', ['code_block']]],
    ],
    'every kind of block': [
      '<details>\n<summary>All</summary>\n\none\n\n## H\n\n- a\n  - b\n\n1. x\n\n```mermaid\ngraph TD; A-->B\n```\n\n| h<br>h | i |\n| - | - |\n| 1<br>2 | 3 |\n\n> quote\n\nmath $a<b$ and ![alt](p.png)\n\n***\n\nlast\n\n</details>\n',
      [[false, 'All', ['paragraph', 'heading', 'bullet_list', 'ordered_list', 'code_block', 'table', 'blockquote', 'paragraph', 'hr', 'paragraph']]],
    ],
  }

  it('opens every form as a toggle and round-trips it byte for byte', () => {
    for (const [name, [md, want]] of Object.entries(FORMS)) {
      const around = `# Before\n\n${md}\nAfter _this_\n`
      for (const source of [md, around, `---\na: 1\n---\n${md}`, around.replace(/\n/g, '\r\n')]) {
        const e = editor(source)
        assert.deepEqual(toggles(e.doc), want, `${name}: ${JSON.stringify(source)}`)
        assert.equal(e.preserver.isMapped, true, `${name}: ${e.preserver.unmappedReason}`)
        assert.equal(e.out().text, source, name)
      }
      const written = serialize(parseDoc(md))
      assert.deepEqual(toggles(parseDoc(written)), want, `${name}: written out and read back`)
      assert.equal(serialize(parseDoc(written)), written, `${name}: serialization must settle`)
    }
  })

  it('leaves unclosed, inline and quoted-in-code tags as they are', () => {
    for (const md of [
      '<details>\n<summary>T</summary>\n\nBody\n\n## Next\n\nMore\n',
      'Text\n\n</details>\n\nMore\n',
      '<details><summary>T\n\nBody\n\n</details>\n',
      'text <details><summary>x</summary>y</details> more\n',
      '| a |\n| - |\n| <details><summary>x</summary>y</details> |\n',
      '```html\n<details>\n<summary>T</summary>\n\nBody\n\n</details>\n```\n\nUse `<details>` here.\n',
    ]) {
      const e = editor(md)
      assert.equal(e.find('details'), undefined, md)
      assert.equal(e.out().text, md)
    }
    const tags = (html) => scanDetailsTags(html).map((t) => (t.close ? '/' : '') + t.name)
    assert.deepEqual(tags('<!-- <details> --><details title="a > b"><summaryx></details>'), ['details', '/details'])
  })

  it('folds inside quotes and list items', () => {
    for (const [md, holder] of [
      ['> <details>\n> <summary>Q</summary>\n>\n> Body **b**\n>\n> </details>\n>\n> after\n', 'blockquote'],
      ['- <details>\n  <summary>Q</summary>\n\n  Body\n\n  </details>\n- two\n', 'list_item'],
    ]) {
      const e = editor(md)
      assert.deepEqual(toggles(e.find(holder).node), [[false, 'Q', p]])
      assert.equal(e.out().text, md)
      e.append('Body', '!')
      assert.deepEqual(toggles(editor(e.out().text).find(holder).node), [[false, 'Q', p]], 'still a toggle after an edit')
    }
  })

  it('reads formatting in a summary as Markdown and HTML, and writes it as HTML', () => {
    const md = '<details><summary>**b** *i* `c*d` [l](u) ~~x~~ <b>B</b> <code>&lt;c&gt;</code> <a href="v">A</a> &amp; 1 &lt; 2</summary>\n\nx\n\n</details>\n'
    const e = editor(md)
    const marks = []
    e.doc.child(0).firstChild.forEach((n) => n.marks.length && marks.push(`${n.text}:${n.marks[0].type.name}`))
    assert.deepEqual(marks, ['b:strong', 'i:emphasis', 'c*d:inlineCode', 'l:link', 'x:strike_through', 'B:strong', '<c>:inlineCode', 'A:link'])
    assert.match(e.doc.child(0).firstChild.textContent, /& 1 < 2$/)
    assert.equal(e.out().text, md)
    assert.match(serialize(e.doc), /<summary><strong>b<\/strong> <em>i<\/em> <code>c\*d<\/code> <a href="u">l<\/a> <del>x<\/del>/)
    const heading = editor('<details><summary><h3>Big</h3></summary>\n\nB\n\n</details>\n').doc
    assert.equal(heading.child(0).firstChild.attrs.level, 3)
    assert.match(serialize(heading), /<summary><h3>Big<\/h3><\/summary>/)
  })
})

describe('writing <details>', () => {
  it('an edit rewrites its own block only, down through nested toggles', () => {
    const inner = '<details><summary>In **n**</summary>\n\ninner __a__\n\ninner b\n</details>'
    const md = `* odd\n* list\n\n<details class="x"> <summary>Title</summary>\n\n+ keep\n\nchange me\n\n${inner}\n\n| a | b |\n|-|-|\n| 1 | 2 |\n\n</details>\n\ntail __x__\n`
    const e = editor(md)
    e.append('change me', '!')
    assert.equal(e.out().text, md.replace('change me', 'change me!'))
    e.append('inner b', '?')
    // The block next to the closing tag was edited, so it gets its blank line.
    assert.equal(e.out().text, md.replace('change me', 'change me!').replace('inner b\n<', 'inner b?\n\n<'))
    const s = editor(md)
    s.append('Title', ' two')
    assert.equal(s.out().text, md.replace('<details class="x"> <summary>Title', '<details class="x">\n<summary>Title two'))
  })

  it('keeps link definitions and blank lines when blocks come and go', () => {
    const e = editor('<details><summary>T</summary>\n\n__b__\n\n[ref]: http://x.y\n\nc\n\n</details>\n')
    const { node, pos } = e.find('details_content')
    e.view.dispatch(e.view.state.tr.delete(pos + 1, pos + node.nodeSize - 1))
    assert.match(e.out().text, /\[ref\]: http:\/\/x\.y/)
    const tight = editor('<details><summary>T</summary>Body</details>\nright below\n')
    tight.append('Body', ' more')
    tight.append('right below', '!')
    assert.equal(tight.out().text, '<details><summary>T</summary>\n\nBody more\n\n</details>\n\nright below!\n')
    const apart = editor('+ head\n\n<details><summary>T</summary>\n</details>\n[d]: http://x\n\n+ tail\n')
    apart.select(apart.at('T'))
    apart.press('Backspace')
    assert.equal(apart.out().text, '+ head\n\nT\n\n[d]: http://x\n\n+ tail\n')
    // Editing right next to definitions: above the first block, without a body, under the closing tag.
    for (const [md, after, want] of [
      ['<details>\n\n[b]: u\n\n<summary>T</summary>\n\n[a]: http://x.example\n\n  - See [link][a]\n  - two\n\n</details>\n', 'T', '<details>\n<summary>T!</summary>\n\n[b]: u\n\n[a]: http://x.example\n\n  - See [link][a]\n  - two\n\n</details>\n'],
      ['<details><summary>T</summary>\n[a]: http://x\n</details>\n', 'T', '<details>\n<summary>T!</summary>\n\n[a]: http://x\n\n</details>\n'],
      ['<details><summary>T</summary>x</details>\n[a]: http://x\n- item one\n- item two [m][a]\n', 'item one', '<details><summary>T</summary>x</details>\n\n[a]: http://x\n\n- item one!\n- item two [m][a]\n'],
    ]) {
      const d = editor(md)
      d.append(after, '!')
      assert.equal(d.out().text, want)
    }
  })

  it('an edit in a toggle inside a list or quote leaves markers, siblings and the next list alone', () => {
    const quoted = '> intro __x__\n>\n> 1)  <details><summary>T</summary>\n>\n>     body text\n>\n>     - a\n>     + b\n>     </details>\n> 2)  [x] __two__\n'
    for (const md of [
      '- lead item\n- <details><summary>T</summary>\n\n  body text\n\n  </details>\n\n* star one\n* star two\n',
      '-\t__lead__\n-\t<details><summary>T</summary>\n\n\tbody text\n\n\t</details>\n\n\t```js\n\tcode\n\t```\n',
      quoted,
    ].flatMap((md) => [md, md.replace(/\n/g, '\r\n')])) {
      const e = editor(md)
      e.append('body text', '!')
      const out = e.out().text
      assert.equal(out, md.replace('body text', 'body text!'))
      assert.deepEqual(names(editor(out).doc), names(e.doc))
    }
    // Ticking, and new blocks and items, follow the style around them.
    const e = editor('9. [ ] do\n\n   <details><summary>T</summary>x</details>\n10. last\n')
    const { node, pos } = e.find('list_item')
    const para = (text) => schema.nodes.paragraph.create(null, schema.text(text))
    e.view.dispatch(e.view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, checked: true }).insert(pos + node.nodeSize, schema.nodes.list_item.create(null, para('new'))).insert(pos + node.nodeSize - 1, para('more')))
    assert.equal(e.out().text, '9. [x] do\n\n   <details><summary>T</summary>x</details>\n\n   more\n10. new\n11. last\n')
    // Written out whole, two lists in a row still have different markers.
    const whole = editor('-   ```js\n    x\n    ```\n\n* b\n')
    whole.append('x', '!')
    assert.deepEqual(names(parseDoc(whole.out().text)), ['bullet_list', 'bullet_list'])
  })

  it('keeps odd attributes, and lets no pasted ones write HTML or event handlers', () => {
    const e = editor('<details data-url=/a?b=c open title="a > b">\n<summary>T</summary>\n\nx\n\n</details>\n')
    e.append('T', '!')
    assert.match(e.out().text, /^<details data-url=\/a\?b=c title="a &gt; b" open>\n<summary>T!</)
    const paste = (type, dataset) => schema.nodes[type].spec.parseDOM[0].getAttrs({ dataset, hasAttribute: () => false })
    const written = (attributes, level) => serialize(schema.topNodeType.create(null, schema.nodes.details.create({ attributes }, [schema.nodes.details_summary.create({ level }), schema.nodes.details_content.createAndFill()]))).split('\n\n')[0]
    for (const [raw, want] of [
      ['x><img src=q onerror=alert(1)> <script>alert(1)</script', ''],
      ['class="a" ONTOGGLE="x()" id=b onclick=y data-c="<script>\n\n# H" "><script>', 'class="a" id=b data-c="&lt;script&gt; # H"'],
    ]) {
      assert.equal(paste('details', { sourceAttributes: raw }).attributes, want)
      assert.equal(written(raw, 9), `<details${want && ` ${want}`}>\n<summary></summary>`, 'nor does the writer trust them')
    }
    assert.deepEqual(['9', '3', '-1', '2.5', 'x', undefined].map((level) => paste('details_summary', { level }).level), [0, 3, 0, 0, 0, 0])
  })

  it('writes any summary text so that it reads back as the same plain text', () => {
    for (const text of ['', '5 * 3 * 2', '`tick` ~~x~~ _y_', '[a](b)', '</summary> <b>raw</b> a < b', '&amp; AT&T', 'C:\\new\\*x*', '# no', '$a$ and $5', '<!-- c -->']) {
      const e = editor('')
      insertDetails(e.view.state, e.view.dispatch)
      if (text) e.type(text)
      const md = serialize(e.doc)
      assert.deepEqual(toggles(parseDoc(md)), [[false, text, p]], md)
      assert.equal(serialize(parseDoc(md)), md)
    }
  })
})

describe('selections in a toggle', () => {
  const md =
    '# Top\n\n<details> <summary>The **title**</summary>\n\nSame words\n\n## Inner\n\nSame words\n\n- one\n- two\n\n```js\nlet a\nlet b\n```\n\n<details>\n<summary>Deep</summary>\n\nSame words\n\n</details>\n\n</details>\n\nBelow\n'
  const lineOf = (text, nth = 0) => String(md.split('\n').flatMap((l, i) => (l.includes(text) ? [i + 1] : []))[nth])

  it('quotes a passage without its tags, with its own source lines and heading', () => {
    const e = editor(md)
    const out = e.out()
    const cut = (from, to) => getMarkdown({ from, to })(e.ctx).trim()
    const lines = (from, to) => {
      const blocks = [from, to].map((pos) => sourceBlockAt(out, e.doc, e.doc.resolve(pos), parse).range)
      return quoteLines({ text: out.text, blocks }, 0, 1, cut(from, to))
    }
    assert.equal(cut(e.at('The'), e.at('title', true)), 'The **title**')
    assert.equal(cut(e.at('Inner'), e.at('two', true)), '## Inner\n\nSame words\n\n* one\n* two')
    assert.equal(lines(e.at('The'), e.at('title', true)), lineOf('<summary>The'))
    assert.equal(lines(e.at('two'), e.at('two', true)), lineOf('- two'))
    for (const n of [0, 1, 2]) assert.equal(lines(e.at('Same words', false, n), e.at('Same words', true, n)), lineOf('Same words', n))
    assert.equal(headingAbove(e.doc, e.doc.resolve(e.at('Same'))), '# Top')
    assert.equal(headingAbove(e.doc, e.doc.resolve(e.at('two'))), '## Inner')
  })

  it('locates text and line ranges in summaries and bodies', () => {
    const e = editor(md)
    const out = e.out()
    const hit = (opts) => findLocateMatch(e.doc, { out, parse, ...opts })
    const textAt = (m) => e.doc.textBetween(m.from, m.to, '\n')
    assert.equal(textAt(hit({ text: '<details> <summary>The **title**</summary>' })), 'The title')
    for (const n of [0, 1, 2]) assert.equal(hit({ text: 'Same words', lines: lineOf('Same words', n) }).from, e.at('Same words', false, n))
    const block = (lines) => hit({ lines }).blocks.map(([from]) => e.doc.nodeAt(from).type.name)
    assert.deepEqual(block(lineOf('<summary>The')), ['details_summary'])
    assert.deepEqual(block(lineOf('let b')), ['code_block'])
    assert.deepEqual(block(`${lineOf('<details>')}-${lineOf('Below')}`), ['details', 'paragraph'])
    assert.equal(normLine('<details open class="a > b"><summary><b>A</b> &amp; <code>c</code></summary>'), 'A & c')
    assert.equal(normLine('</details>'), '</details>')
  })
})

describe('making toggles and taking them apart', () => {
  it('turns any block into an open toggle, first line on top', () => {
    for (const [md, want] of Object.entries({
      'Plain **bold**': [false, 'Plain bold', p],
      '## Title': [false, 'Title', p],
      '> first\n>\n> ## second': [false, 'first', ['heading']],
      '- a\n  - nested\n- b': [false, 'a', ['bullet_list', 'bullet_list']],
      '```js\nlet a\nlet b\n```': [false, 'let a', ['code_block']],
    })) {
      const e = editor(md)
      assert.equal(convertBlockAt(e.view, 0, 'details'), true)
      assert.deepEqual(shape(e.doc.child(0)), want, md)
      assert.equal(detectBlockKind(e.doc, 0), 'details')
      assert.equal(isDetailsExpanded(e.doc.child(0)), true, 'open on screen')
      assert.match(serialize(e.doc), /^<details>\n<summary>/, 'and plain in the source')
    }
  })

  it('takes a toggle apart into any block without losing text', () => {
    const md = '<details><summary>Sum</summary>\n\npara\n\n## head\n\n- x\n\n```js\ncode1\n```\n\n| t |\n| - |\n| u |\n\n</details>'
    for (const [kind, types] of Object.entries({
      text: ['paragraph', 'paragraph', 'heading', 'bullet_list', 'code_block', 'table'],
      h2: ['heading', 'paragraph', 'heading', 'bullet_list', 'code_block', 'table'],
      bullet_list: ['bullet_list'],
      code_block: ['code_block'],
      blockquote: ['blockquote'],
    })) {
      const e = editor(md)
      assert.equal(convertBlockAt(e.view, 0, kind), true)
      assert.deepEqual(names(e.doc), types, kind)
      for (const w of ['Sum', 'para', 'head', 'x', 'code1', 't', 'u']) assert.ok(e.doc.textContent.includes(w), `${kind} lost ${w}`)
    }
    const e = editor(md)
    for (const half of ['details_summary', 'details_content']) assert.equal(convertBlockAt(e.view, e.find(half).pos, 'text'), false, half)
  })

  it('adds a slash item that both languages find under "toggle"', () => {
    for (const strings of [en, zh]) {
      const items = []
      addToggleSlashItem({ getGroup: () => ({ addItem: (_key, item) => items.push(item) }) }, { t: (k) => strings[k] })
      assert.ok(items[0].label.toLowerCase().includes('toggle'))
      const e = editor('Above\n\n/toggle\n\nBelow')
      e.select(e.at('/toggle', true))
      items[0].onRun(e.ctx)
      e.type('New')
      assert.equal(serialize(e.doc), 'Above\n\n<details>\n<summary>New</summary>\n\n</details>\n\nBelow\n')
    }
  })
})

describe('keys in a toggle', () => {
  const md = 'Before\n\n<details><summary>Title</summary>\n\nBody\n\n</details>\n\nAfter\n'
  const caret = (e) => e.selection.from

  it('Enter splits a summary into the body and Backspace puts it back', () => {
    const e = editor(md)
    e.select(e.at('Title') + 2)
    e.press('Enter')
    assert.deepEqual(shape(e.doc.child(1)), [false, 'Ti', ['paragraph', 'paragraph']])
    assert.equal(caret(e), e.at('tle'))
    assert.equal(isDetailsExpanded(e.doc.child(1)), true)
    e.press('Backspace')
    assert.deepEqual(shape(e.doc.child(1)), [false, 'Title', p])
    e.select(e.at('Title', true))
    e.press('Shift-Enter')
    e.type('x')
    assert.match(e.out().text, /<summary>Title<br>x<\/summary>/)
  })

  it('Enter on the last empty line, and Mod-Enter anywhere, leave the toggle', () => {
    const e = editor(md)
    e.select(e.at('Body', true))
    e.press('Enter')
    e.press('Enter')
    e.type('out')
    assert.equal(e.out().text, md.replace('After', 'out\n\nAfter'))
    for (const text of ['Title', 'Body']) {
      const m = editor(md)
      m.select(m.at(text) + 1)
      m.press('Mod-Enter')
      assert.equal(m.selection.$from.index(0), 2)
      assert.equal(m.doc.child(2).content.size, 0)
    }
  })

  it('Backspace takes a toggle apart from its summary; arrows step over a closed body', () => {
    const e = editor(md)
    for (const key of ['ArrowDown', 'ArrowRight']) {
      e.select(e.at('Title', true))
      assert.equal(e.press(key), true)
      assert.equal(caret(e), e.at('After'), key)
    }
    e.press('ArrowUp')
    assert.equal(caret(e), e.at('Title', true))
    markDetailsExpanded(e.doc.child(1))
    assert.equal(e.press('ArrowRight'), false, 'an open body is walked into')
    e.select(e.at('Title'))
    e.press('Backspace')
    assert.deepEqual(e.doc.content.content.map((n) => n.textContent), ['Before', 'Title', 'Body', 'After'])
  })

  it('no key leaves an invalid document behind', () => {
    const source = '- li\n\n<details><summary>S</summary>\n\n## h\n\n- a\n\n<details open><summary>I</summary>\n\n</details>\n\n</details>\n\nend\n'
    const spots = []
    editor(source).doc.descendants((n, pos) => void (n.isTextblock && spots.push(pos + 1, pos + 1 + n.content.size)))
    for (const key of ['Enter', 'Backspace', 'Delete', 'Mod-Enter', 'Shift-Enter']) {
      for (const from of spots) {
        for (const to of new Set([from, spots.at(-1)])) {
          const e = editor(source)
          e.select(from, to)
          e.press(key) // dispatch checks the document
          parseDoc(serialize(e.doc)).check()
        }
      }
    }
  })
})

it('what is open on screen survives typing and an agent rewriting the file, and never reaches the source', () => {
  const toggle = (summary, open = '') => `<details${open}><summary>${summary}</summary>\n\nbody of ${summary}\n\n</details>\n\n`
  const state = (e) => e.doc.content.content.filter((n) => n.type.name === 'details').map((n) => [n.firstChild.textContent, isDetailsExpanded(n)])
  const source = toggle('A') + toggle('B') + toggle('C', ' open')
  const e = editor(source)
  assert.deepEqual(state(e), [['A', false], ['B', false], ['C', true]])
  markDetailsExpanded(e.doc.child(0))
  markDetailsExpanded(e.doc.child(2), false)
  assert.equal(e.out().text, source)
  e.append('body of A', '!')
  assert.deepEqual(state(e), [['A', true], ['B', false], ['C', false]])
  replaceAll(toggle('New', ' open') + toggle('A') + toggle('B reworded') + toggle('C', ' open'))(e.ctx)
  assert.deepEqual(state(e), [['New', true], ['A', true], ['B reworded', false], ['C', false]])
  // A reload maps the caret into the last, closed toggle: it must not stay where it cannot be seen.
  const r = editor(`Text\n\n${toggle('Last')}`)
  r.select(r.at('Text'))
  replaceAll(`Text edited\n\n${toggle('Last')}`)(r.ctx)
  for (let d = r.selection.$from.depth; d > 0; d--) assert.notEqual(r.selection.$from.node(d).type.name, 'details_content')
  assert.deepEqual(state(r), [['Last', false]])
})
