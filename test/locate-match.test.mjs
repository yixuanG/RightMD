// Finding a quoted passage in the document.
import assert from 'node:assert/strict'
import { it } from 'node:test'

import { findLocateMatch, findNormalizedSpan } from '../web/src/locate-match.js'
import { editor, parse } from './helpers/milkdown.mjs'

it('maps a quote to its span across Markdown punctuation, whitespace and CJK', () => {
  for (const [raw, quote, want] of [
    ['请把 foo_bar_baz 字段改为 snake_case 风格。', '`foo_bar_baz` 字段', 'foo_bar_baz 字段'],
    ['Alpha   **beta_gamma**   delta', 'Alpha beta_gamma', 'Alpha   **beta_gamma'],
    ['# handle_click(event)', '# handle_click', '# handle_click'],
  ]) {
    const span = findNormalizedSpan(raw, quote)
    assert.equal(raw.slice(span.start, span.end), want)
  }
})

it('finds inline text, repeated text by its line, table rows and code lines', () => {
  const md = 'Before ![i](p.png)target_field after\n\nIntro TBD marker\n\nMiddle\n\nFinal TBD marker\n\n| Name | Status |\n| --- | --- |\n| `alpha_service` | ready |\n\n```js\nconst a = 1\nconst target_var = 2\nreturn target_var\n```\n'
  const e = editor(md)
  const hit = (text, lines) => findLocateMatch(e.doc, { text, lines, out: e.out(), parse })
  assert.deepEqual([hit('`target_field`').from, hit('`target_field`').to], [e.at('target_field'), e.at('target_field', true)])
  assert.equal(hit('TBD marker', '3').from, e.at('TBD marker'))
  assert.equal(hit('TBD marker', '7').from, e.at('TBD marker', false, 1))
  const row = hit('| Name | Status |\n| --- | --- |\n| `alpha_service` | ready |')
  assert.deepEqual([row.from, row.to], [e.at('Name'), e.at('ready', true)])
  const code = hit('```js\nconst target_var = 2\nreturn target_var\n```')
  assert.deepEqual([code.kind, code.lineStart, code.lineEnd], ['code', 1, 2])
})
