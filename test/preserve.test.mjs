// Writing back only what was edited, and naming the source lines of a selection.
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { lcsMatch, pairEdited, mergeLines, lineDiff, quoteLines, codeBlockLines, tableRowLines, splitFrontmatter } from '../web/src/preserve.js'
import { editor } from './helpers/milkdown.mjs'

test('a file is written back byte for byte, and an edit changes only its own lines', () => {
  const body = '# T #\n\n* odd\n+ mixed\n    * nested\n\nSome __bold__ and _it_\\\nnext\n\n1)  one\n2)  two\n\n| a | b |\n|-|:-:|\n| 1 | 2 |\n\n```js\nlet a\n```\n\n[ref]: http://x.y\n\n<div>\nraw\n</div>\n\n---\n\nedit me\n\nend'
  const wrap = [(s) => s, (s) => `${s}\n`, (s) => `---\ntitle: x\n---\n${s}\n`, (s) => `\uFEFF${s}\n`, (s) => `---\na: 1\n---\n${s}\n`.replace(/\n/g, '\r\n')]
  for (const [i, make] of wrap.entries()) {
    const source = make(body)
    const e = editor(source)
    assert.equal(e.preserver.isMapped, true, `${i}: ${e.preserver.unmappedReason}`)
    assert.equal(e.out().text, source, `untouched ${i}`)
    e.append('edit me', '!')
    assert.equal(e.out().text, source.replace('edit me', 'edit me!'), `edited ${i}`)
  }
})

test('an indented block keeps its indentation, on every line', () => {
  const code = editor('  ```py\n  def f():\n    return 1\n  ```\n')
  code.append('return 1', '2')
  assert.equal(code.out().text, '  ```py\n  def f():\n    return 12\n  ```\n')
  const list = editor('gone\n\n  - a\n  - b\n')
  list.view.dispatch(list.view.state.tr.delete(0, 6))
  assert.equal(list.out().text, '  - a\n  - b\n')
})

test('pairEdited pairs edited blocks between unchanged ones and leaves inserted ones alone', () => {
  const pairs = (base, cur) => [...pairEdited(lcsMatch(base, cur), base.length, cur.length)]
  assert.deepEqual(pairs(['a', 'b', 'c', 'd'], ['a', 'B', 'c', 'd']), [[1, 1]])
  assert.deepEqual(pairs(['a', 'c'], ['a', 'new', 'c']), [])
  assert.deepEqual(pairs(['a', 'b', 'z'], ['a', 'B1', 'B2', 'z']), [[1, 1]])
})

test('mergeLines keeps the file’s own markers and untouched lines', () => {
  const code = '```python\ndef f():\n    x = 2\n```'
  for (const [name, orig, baseSer, curSer, want] of [
    ['untouched nested line', '* 一\n* 二\n    * 嵌套', '* 一\n* 二\n  * 嵌套', '* 一\n* 二（改）\n  * 嵌套', '* 一\n* 二（改）\n    * 嵌套'],
    ['edited bullet', '- one\n- two', '* one\n* two', '* one\n* two!', '- one\n- two!'],
    ['ordered', '1)  first\n2)  second', '1. first\n2. second', '1. first\n2. second x', '1)  first\n2)  second x'],
    ['quote', '>  quoted', '> quoted', '> quoted!', '>  quoted!'],
    ['line counts differ', '* a\n\n* b', '* a\n* b', '* a\n* b!', '* a\n* b!'],
    ['new item', '- a\n- b', '* a\n* b', '* a\n* b\n* c', '- a\n- b\n- c'],
    ['new nested item', '* a\n    * b', '* a\n  * b', '* a\n  * b\n  * c', '* a\n    * b\n    * c'],
    ['new unprefixed line', '- a', '* a', '* a\n\n  more', '- a\n\n  more'],
    ['ticked task', '- [ ] a\n- [ ] b', '* [ ] a\n* [ ] b', '* [ ] a\n* [x] b', '- [ ] a\n- [x] b'],
    ['code verbatim', '```python\ndef f():\n```', '```python\ndef f():\n```', code, code],
  ]) assert.equal(mergeLines(orig, baseSer, curSer), want, name)
})

test('lineDiff marks additions and deletions', () => {
  const rows = lineDiff('x\ny\nz', 'x\nY\nz')
  assert.deepEqual(rows.map((r) => r.t + r.s), [' x', '+Y', '-y', ' z'])
})

test('splitFrontmatter keeps a BOM and the front matter in the prefix', () => {
  for (const [fm, body] of [
    ['\uFEFF', '# 标题\n\n正文\n'],
    ['\uFEFF---\ntitle: x\n---\n', '# H\n'],
    ['---\n---\n', '正文\n\n---\n\n更多\n'],
    ['', '# H\n\n---\n\nx\n'],
  ]) assert.deepEqual(splitFrontmatter(fm + body), { fm, body })
})

test('quoteLines counts the closing fence of a code block the selection ends with', () => {
  for (const eol of ['\n', '\r\n']) {
    for (const tail of ['', eol]) {
      const lines = ['# T', '', 'intro words', '', '```js', 'const a = 1', '```', '', '```mermaid', 'graph TD', 'A-->B', '```']
      const text = lines.join(eol) + tail
      const at = (n) => lines.slice(0, n - 1).join(eol).length + (n > 1 ? eol.length : 0)
      // one block from "intro words" to the end of the file
      const out = { text, blocks: [[at(3), text.length]] }
      const quote = lines.slice(2).join('\n')
      assert.equal(quoteLines(out, 0, 0, quote), '3-12', JSON.stringify([eol, tail]))
      // a selection that stops inside the diagram does not reach the fence
      const partial = quote.replace('A-->B', 'A-') // The serializer still closes its fence.
      assert.equal(quoteLines(out, 0, 0, partial, false), '3-11')
    }
  }
})

test('codeBlockLines finds the fences and the first code line of a block', () => {
  const text = '# T\n\n```js\nconst a = 1\nconst b = 2\n```\n\ntail\n'
  const out = { text, blocks: [[0, 3], [5, 38], [40, 44]] }
  assert.equal(text.slice(5, 38), '```js\nconst a = 1\nconst b = 2\n```')
  assert.deepEqual(codeBlockLines(out, 1, 'const a = 1\nconst b = 2'), { open: 3, first: 4, close: 6 })
  assert.equal(codeBlockLines(out, 1, 'something else'), undefined)
  assert.equal(codeBlockLines(out, 2, 'tail'), undefined)
  const open = { text: '```\nx\n', blocks: [[0, 6]] }
  assert.deepEqual(codeBlockLines(open, 0, 'x'), { open: 1, first: 2, close: 0 })
})

test('quoteLines takes exact lines over the ones it would guess', () => {
  const text = '```js\nconst a = 1\nconst b = 2\nconst c = 3\n```\n'
  const out = { text, blocks: [[0, text.length - 1]] }
  // The serializer wraps a partial selection in fences of its own.
  assert.equal(quoteLines(out, 0, 0, '```js\nconst b = 2\n```', false, { start: 3, end: 3 }), '3')
  assert.equal(quoteLines(out, 0, 0, '```js\nconst c = 3\n```', true, { start: 4, end: 4 }), '4')
})

test('quoteLines keeps a selection inside a table to its own rows', () => {
  const text = 'intro\n\n| Color | Fruit |\n| ----- | ----- |\n| Red | Apple |\n| Blue | Plum |\n'
  const out = { text, blocks: [[0, 5], [7, text.length - 1]] }
  assert.equal(quoteLines(out, 1, 1, '| Color |\n| ----- |'), '3')
  assert.equal(quoteLines(out, 1, 1, '| Apple |\n| ----- |'), '5')
  assert.equal(quoteLines(out, 1, 1, text.slice(7).trim()), '3-6')
})

test('codeBlockLines reads fences behind list and quote markers and stripped indentation', () => {
  const block = (text) => ({ text, blocks: [[0, text.length]] })
  assert.deepEqual(codeBlockLines(block('- item\n\n  ```js\n  a\n  b\n  ```\n'), 0, 'a\nb'), { open: 3, first: 4, close: 6 })
  assert.deepEqual(codeBlockLines(block('> ```js\n> a\n> b\n> ```\n'), 0, 'a\nb'), { open: 1, first: 2, close: 4 })
  assert.deepEqual(codeBlockLines(block('  ~~~\n  a\n\n  b\n  ~~~\n'), 0, 'a\n\nb'), { open: 1, first: 2, close: 5 })
  assert.deepEqual(codeBlockLines(block('````\n```\nx\n```\n````\n'), 0, '```\nx\n```'), { open: 1, first: 2, close: 5 })
  assert.deepEqual(codeBlockLines(block('```js\r\na\r\nb\r\n```\r\n'), 0, 'a\nb'), { open: 1, first: 2, close: 4 })
  const two = block('- one\n  ```\n  a\n  ```\n- two\n  ```\n  b\n  ```\n')
  assert.deepEqual(codeBlockLines(two, 0, 'b', 1), { open: 6, first: 7, close: 8 })
  assert.equal(codeBlockLines(two, 0, 'b', 0), undefined)
  assert.deepEqual(codeBlockLines(block('```\n```\n'), 0, ''), { open: 1, first: 2, close: 2 })
})

test('tableRowLines gives each row its line and skips the delimiter row', () => {
  const text = 'intro\n\n| N | S |\n|:--|--:|\n| A | Active |\n| B | Active |\n'
  const out = { text, blocks: [[0, 5], [7, text.length - 1]] }
  assert.deepEqual(tableRowLines(out, 1, 3), [3, 5, 6])
  assert.equal(tableRowLines(out, 1, 4), undefined)
  assert.equal(tableRowLines(out, 0, 1), undefined)
})

test('codeBlockLines gives no answer when the block count and the fences disagree', () => {
  const text = '- a\n\n      ind = 1\n\n- b\n  ```js\n  same = 1\n  ```\n- c\n  ```js\n  same = 1\n  ```\n'
  const out = { text, blocks: [[0, text.length]] }
  assert.equal(codeBlockLines(out, 0, 'same = 1', 1, 3), undefined)
  assert.deepEqual(codeBlockLines(out, 0, 'same = 1', 1, 2), { open: 10, first: 11, close: 12 })
})
