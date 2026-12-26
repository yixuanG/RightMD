// The real Milkdown pipeline (commonmark, gfm, toggles, table breaks) without a DOM.
// It boots once per test file; editor(md) then opens a document in it.
import assert from 'node:assert/strict'
import {
  commands,
  config,
  editorState,
  editorStateCtx,
  editorViewCtx,
  init,
  keymap,
  keymapCtx,
  parser,
  parserCtx,
  pasteRule,
  remarkCtx,
  schema as schemaPlugin,
  schemaCtx,
  serializer,
  serializerCtx,
} from '@milkdown/kit/core'
import { Clock, Container, Ctx } from '@milkdown/kit/ctx'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { EditorState, TextSelection } from '@milkdown/kit/prose/state'
import { $node, $remark } from '@milkdown/kit/utils'
import remarkMath from 'remark-math'

import { useDetails } from '../../web/src/details.js'
import { Preserver, splitFrontmatter } from '../../web/src/preserve.js'
import { en } from '../../web/src/strings.js'
import { useTableBreaks } from '../../web/src/table-breaks.js'

// Crepe's own inline math node pulls in KaTeX and Vue; this is the same mapping.
const mathRemark = $remark('testMath', () => remarkMath)
const mathInline = $node('math_inline', () => ({
  group: 'inline',
  inline: true,
  atom: true,
  attrs: { value: { default: '' } },
  toDOM: () => ['span'],
  parseMarkdown: { match: (n) => n.type === 'inlineMath', runner: (s, n, type) => void s.addNode(type, { value: n.value }) },
  toMarkdown: { match: (n) => n.type.name === 'math_inline', runner: (s, n) => void s.addNode('inlineMath', undefined, n.attrs.value) },
}))

async function boot() {
  // Milkdown's plugins wait for each other through global events, which Node has none of.
  const bus = new EventTarget()
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[k] ??= bus[k].bind(bus)
  const ctx = new Ctx(new Container(), new Clock())
  const configs = []
  const plugins = [...commonmark, ...gfm, mathRemark, mathInline].flat()
  const fake = { config: (fn) => (configs.push(fn), fake), use: (p) => (plugins.push(...[p].flat()), fake) }
  useDetails(fake, { t: (k) => en[k] })
  useTableBreaks(fake)
  const setup = config(async (c) => void (await Promise.all(configs.map((fn) => fn(c)))))
  const all = [schemaPlugin, parser, serializer, commands, keymap, pasteRule, editorState, init(fake), setup, ...plugins]
  await Promise.all(all.map((p) => p(ctx.produce())).map((run) => run()))
  ctx.inject(editorViewCtx, {})
  return ctx
}

const ctx = await boot()
const remark = ctx.get(remarkCtx)
const { plugins } = ctx.get(editorStateCtx)
const keys = ctx.get(keymapCtx).build()

export const schema = ctx.get(schemaCtx)
export const parseDoc = ctx.get(parserCtx)
export const serialize = ctx.get(serializerCtx)
export const parse = (text) => remark.runSync(remark.parse(text), text)

// Opens `source` as the app does: front matter aside, CRLF as LF in the document.
// Actions run through `e.ctx` act on the editor opened last.
export function editor(source = '') {
  const body = splitFrontmatter(source.replace(/\r\n/g, '\n')).body
  let state = EditorState.create({ schema, doc: parseDoc(body), plugins })
  const view = {
    editable: true,
    get state() {
      return state
    },
    dispatch(tr) {
      state = state.applyTransaction(tr).state
      state.doc.check()
    },
    focus() {},
    nodeDOM: () => null,
    endOfTextblock: (dir) => state.selection.$head.parentOffset === (/^(up|left|backward)$/.test(dir) ? 0 : state.selection.$head.parent.content.size),
  }
  ctx.set(editorViewCtx, view)
  const preserver = new Preserver({ serialize, schema, parse, parseRaw: (text) => remark.parse(text) })
  preserver.rebase(source, state.doc)
  return {
    ctx,
    view,
    preserver,
    get doc() {
      return state.doc
    },
    get selection() {
      return state.selection
    },
    out: () => preserver.output(state.doc),
    press: (key) => keys[key](state, view.dispatch, view),
    // Position of the first character of the nth text holding `text`, or just past its last.
    at(text, end = false, nth = 0) {
      const hits = []
      state.doc.descendants((n, p) => void (n.isText && n.text.includes(text) && hits.push(p + n.text.indexOf(text) + (end ? text.length : 0))))
      assert.ok(hits.length > nth, `no text ${text}`)
      return hits[nth]
    },
    select: (from, to = from) => view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, from, to))),
    type: (text) => view.dispatch(state.tr.insertText(text)),
    find(name, nth = 0) {
      const hits = []
      state.doc.descendants((node, pos) => void (node.type.name === name && hits.push({ node, pos })))
      return hits[nth]
    },
    // Types `text` right behind `after`.
    append(after, text) {
      this.select(this.at(after, true))
      this.type(text)
    },
  }
}

export const names = (node) => node.content.content.map((n) => n.type.name)
