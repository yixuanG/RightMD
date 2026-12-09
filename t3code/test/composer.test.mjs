import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildReviewComment,
  clampUtf8,
  createComposerBridge,
  parseLineRange,
} from '../src/web/composer.js'
import { computeChangedLineRange } from '../src/web/editor-panel.js'
import { createTranslator } from '../src/web/i18n.js'
import { sanitizeSvgToFragment } from '../src/web/mermaid.js'
import { createOverlayManager, isEditableSurface } from '../src/web/overlay.js'
import { findLocateMatch, findNormalizedSpan } from '../../web/src/locate-match.js'
import { parseSlashCommand } from '../src/web/slash.js'
import { parseThreadKey, resolveFileAbs, toRelativePath } from '../src/web/thread.js'
import {
  cleanTransportText,
  extractFileChangesFromThreadState,
  extractLinkTarget,
  matchPendingRange,
  parseLinkRange,
} from '../src/web/timeline.js'
import { splitUtf8Chunks } from '../src/web/transport.js'

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'web')

const enc = new TextEncoder()
const hasLoneSurrogate = (s) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('composer: buildReviewComment & clampUtf8', () => {
  it('enforces T3 server ReviewCommentContextRecord bounds and invariants', () => {
    const hugeDiff = '中文段落🚀测试内容\n'.repeat(4000)
    const hugePath = `${'docs/'.repeat(500)}spec.md`
    const hugeHeading = `## ${'Heading\nLine '.repeat(40)}`

    const rec = buildReviewComment({
      rel: hugePath,
      text: hugeDiff,
      heading: hugeHeading,
      lines: '42-50',
    })

    assert.match(rec.id, /^rightmd-[a-z0-9_-]+$/i)
    assert.ok(`review-comment_${rec.id}`.length <= 128)
    assert.match(`review-comment_${rec.id}`, /^[a-z0-9_-]+$/i)
    assert.ok(rec.sectionId.length > 0 && rec.sectionId.length <= 255)
    assert.ok(rec.sectionTitle.length > 0 && rec.sectionTitle.length <= 180)
    assert.ok(!rec.sectionTitle.includes('\n'))
    assert.ok(rec.filePath.length > 0 && rec.filePath.length <= 2048)
    assert.equal(rec.startIndex, 41)
    assert.equal(rec.endIndex, 49)
    assert.ok(rec.endIndex >= rec.startIndex)
    assert.equal(rec.rangeLabel, 'L42 to L50')
    assert.equal(rec.text, '')
    assert.ok(rec.diff.length <= 30_000)
    assert.ok(enc.encode(rec.diff).length <= 30_000)
    assert.equal(hasLoneSurrogate(rec.diff), false)
    assert.equal(rec.fenceLanguage, 'markdown')
  })

  it('handles single-line, reversed, or missing line ranges safely', () => {
    assert.deepEqual(parseLineRange('12'), { startLine: 12, endLine: 12 })
    assert.deepEqual(parseLineRange('12-18'), { startLine: 12, endLine: 18 })
    assert.deepEqual(parseLineRange('20-10'), { startLine: 20, endLine: 20 })
    assert.deepEqual(parseLineRange(undefined), { startLine: 1, endLine: 1 })
    assert.deepEqual(parseLineRange('bad'), { startLine: 1, endLine: 1 })

    const single = buildReviewComment({ rel: 'README.md', text: 'hello', lines: '7' })
    assert.equal(single.rangeLabel, 'L7')
    assert.equal(single.startIndex, 6)
    assert.equal(single.endIndex, 6)
  })

  it('clampUtf8 never exceeds maxBytes and never splits UTF-16 surrogate pairs', () => {
    const emojis = '🎉'.repeat(30)
    for (const limit of [0, 3, 4, 5, 8, 11, 20, 40]) {
      const out = clampUtf8(emojis, limit)
      assert.ok(enc.encode(out).length <= limit, `limit=${limit} actual=${enc.encode(out).length}`)
      assert.equal(hasLoneSurrogate(out), false, `lone surrogate at limit=${limit}`)
    }
    assert.equal(clampUtf8('short', 100), 'short')
  })
})

describe('transport: splitUtf8Chunks', () => {
  it('splits large UTF-8 / CJK / emoji content without data loss or lone surrogates', () => {
    const sample = `${'Hello 你好 🚀✨\n'.repeat(1200)}END`
    const chunks = splitUtf8Chunks(sample, 10_000)
    assert.ok(chunks.length > 1)
    for (const c of chunks) {
      assert.ok(enc.encode(c).length <= 10_000)
      assert.equal(hasLoneSurrogate(c), false)
    }
    assert.equal(chunks.join(''), sample)
  })
})

describe('slash, timeline, thread, overlay & diff helpers', () => {
  it('parses /md and /md-locate commands accurately', () => {
    assert.deepEqual(parseSlashCommand('/md'), { kind: 'open', path: '', create: false })
    assert.deepEqual(parseSlashCommand('/md README.md'), { kind: 'open', path: 'README.md', create: false })
    assert.deepEqual(parseSlashCommand('/md "docs/my spec.md"'), { kind: 'open', path: 'docs/my spec.md', create: false })
    assert.deepEqual(parseSlashCommand('/md --new notes/todo.md'), { kind: 'open', path: 'notes/todo.md', create: true })
    assert.deepEqual(parseSlashCommand('/md --status'), { kind: 'status' })
    assert.deepEqual(parseSlashCommand('/md-locate'), { kind: 'locate-usage' })
    assert.deepEqual(parseSlashCommand('/md-locate docs/spec.md:12-18'), {
      kind: 'locate',
      path: 'docs/spec.md',
      text: '',
      lines: '12-18',
    })
    assert.deepEqual(parseSlashCommand('/md-locate "a b.md":5 hello world'), {
      kind: 'locate',
      path: 'a b.md',
      text: 'hello world',
      lines: '5',
    })
    assert.deepEqual(parseSlashCommand('/md-locate find this sentence'), {
      kind: 'locate',
      path: '',
      text: 'find this sentence',
      lines: undefined,
    })
    assert.equal(parseSlashCommand('/markdown foo.md'), null)
    assert.equal(parseSlashCommand('hello /md'), null)
  })

  it('extracts multi-line ranges from file:// URLs, percent-encoded paths, and avoids basename collisions', () => {
    assert.equal(parseLinkRange('file:///repo/README.md#L12-L18'), '12-18')
    assert.equal(parseLinkRange('docs/spec.md#L3-9'), '3-9')
    assert.equal(parseLinkRange('docs/spec.md:22-27'), '22-27')
    assert.equal(parseLinkRange('docs/spec.md#L12'), null)
    assert.equal(parseLinkRange('docs/spec.md'), null)

    const t1 = extractLinkTarget('file:///Users/mac/repo/docs/my%20spec.md#L10-L20')
    assert.deepEqual(t1, { pathHint: '/users/mac/repo/docs/my spec.md', lines: '10-20' })
    assert.equal(matchPendingRange(t1, 'docs/my spec.md'), true)
    assert.equal(matchPendingRange(t1, 'other/my spec.md'), false)

    const t2 = extractLinkTarget('file:///Users/mac/repo/a/README.md:5-9')
    assert.deepEqual(t2, { pathHint: '/users/mac/repo/a/readme.md', lines: '5-9' })
    assert.equal(matchPendingRange(t2, 'a/README.md'), true)
    assert.equal(matchPendingRange(t2, 'b/README.md'), false)

    const t3 = extractLinkTarget('README.md#L2-L4')
    assert.deepEqual(t3, { pathHint: 'readme.md', lines: '2-4' })
    assert.equal(matchPendingRange(t3, 'docs/README.md'), true)
  })

  it('extracts multi-file file_change items and strips T3 transport truncation suffix', () => {
    assert.equal(cleanTransportText('hello\nworld\n… output truncated for transport'), 'hello\nworld')
    assert.equal(cleanTransportText('exact text'), 'exact text')

    const stateVal = {
      value: {
        data: {
          value: {
            turnItems: [
              {
                id: 'item-1',
                type: 'file_change',
                status: 'completed',
                changes: [
                  { path: 'src/app.ts', newStr: 'const x = 1' },
                  { path: 'docs/plan.md', newStr: 'Updated section\n… output truncated for transport' },
                ],
              },
              {
                id: 'item-2',
                type: 'file_change',
                status: 'completed',
                fileName: 'src/only-code.ts',
                newStr: 'noop',
              },
            ],
          },
        },
      },
    }
    const map = extractFileChangesFromThreadState(stateVal)
    assert.equal(map.size, 1)
    assert.equal(map.has('item-2'), false)
    const entry = map.get('item-1')
    assert.equal(entry.fileName, 'docs/plan.md')
    assert.equal(entry.newStr, 'Updated section')
    assert.equal(entry.files.length, 1)
  })

  it('computes changed line ranges for auto-flash', () => {
    assert.equal(computeChangedLineRange('a\nb\nc\n', 'a\nb\nc\n'), null)
    assert.equal(computeChangedLineRange('a\nb\nc\n', 'a\nB\nC\n'), '2-3')
    assert.equal(computeChangedLineRange('a\nb\nc\n', 'a\nc\n'), '2')
    assert.equal(computeChangedLineRange('a\nb\n', 'a\nb\nnew line\n'), '3')
  })

  it('parses threadKey, relative paths, and editable surfaces', () => {
    assert.deepEqual(parseThreadKey('env-1:thread-abc'), { environmentId: 'env-1', threadId: 'thread-abc' })
    assert.deepEqual(parseThreadKey('env-1:a:b:c'), { environmentId: 'env-1', threadId: 'a:b:c' })
    assert.equal(parseThreadKey('invalid'), null)

    assert.equal(resolveFileAbs('/repo/work', 'docs/a.md'), '/repo/work/docs/a.md')
    assert.equal(resolveFileAbs('/repo/work/', './docs/a.md'), '/repo/work/docs/a.md')
    assert.equal(resolveFileAbs('/repo/work', '/abs/a.md'), '/abs/a.md')
    assert.equal(toRelativePath('/repo/work', '/repo/work/docs/a.md'), 'docs/a.md')

    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'README.md' }), true)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'notes.mdx' }), true)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'todo.TXT' }), true)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'index.ts' }), false)
    assert.equal(isEditableSurface({ kind: 'browser', url: 'http://localhost' }), false)
  })
})

describe('composer: createComposerBridge stageQuote lifecycle', () => {
  function makeMockStore(initial = { prompt: '', reviewComments: [] }) {
    const state = {
      draft: { ...initial, reviewComments: [...(initial.reviewComments || [])] },
      getComposerDraft() {
        return state.draft
      },
      addReviewComment(_target, comment) {
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        state.draft = {
          ...state.draft,
          prompt: state.draft.prompt ? `${state.draft.prompt} ${token} ` : `${token} `,
          reviewComments: [...state.draft.reviewComments.filter((c) => c.id !== comment.id), comment],
        }
      },
      removeReviewComment(_target, id) {
        state.draft = {
          ...state.draft,
          prompt: state.draft.prompt
            .replace(new RegExp(`\\[[^\\]]*\\]\\(t3-context://v1/review-comment/review-comment_${id}\\)\\s*`, 'g'), '')
            .trim(),
          reviewComments: state.draft.reviewComments.filter((c) => c.id !== id),
        }
      },
      setPrompt(_target, prompt) {
        state.draft = { ...state.draft, prompt }
      },
    }
    return { getState: () => state, subscribe: () => () => {} }
  }

  it('stages a native review-comment chip + instruction in insert mode', async () => {
    const store = makeMockStore()
    const located = []
    const bridge = createComposerBridge(
      { dom: { composer: () => null } },
      {
        getT3: () => ({ draftStore: store }),
        getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
        onLocate: (x) => located.push(x),
        t: (k) => k,
      },
    )

    const res = await bridge.stageQuote({
      absPath: '/repo/README.md',
      rel: 'README.md',
      text: 'Selected paragraph',
      prompt: 'Tighten this wording',
      heading: '## Intro',
      lines: '10-12',
      mode: 'insert',
    })

    assert.equal(res.ok, true)
    assert.equal(res.mode, 'insert')
    const draft = store.getState().draft
    assert.equal(draft.reviewComments.length, 1)
    assert.equal(draft.reviewComments[0].diff, 'Selected paragraph')
    assert.match(draft.prompt, /t3-context:\/\/v1\/review-comment\/review-comment_rightmd-/)
    assert.match(draft.prompt, /Tighten this wording/)

    // Locate uses stored metadata
    bridge.locateChip(draft.reviewComments[0])
    assert.equal(located.length, 1)
    assert.equal(located[0].absPath, '/repo/README.md')
    assert.equal(located[0].lines, '10-12')

    // Remove deletes chip & token
    bridge.removeChip(res.id)
    assert.equal(store.getState().draft.reviewComments.length, 0)
  })

  it('does NOT auto-submit when unrelated draft text exists, but DOES submit when only RightMD chips exist', async () => {
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
    let submitCount = 0
    const fakeForm = { requestSubmit: () => { submitCount += 1 } }
    const fakeComposer = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? fakeForm : null),
      closest: () => null,
    }
    try {
      // Case 1: unrelated user draft text -> stages without submitting
      const store1 = makeMockStore({ prompt: 'User was typing something else', reviewComments: [] })
      const b1 = createComposerBridge(
        { dom: { composer: () => fakeComposer } },
        {
          getT3: () => ({ draftStore: store1 }),
          getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
          t: (k) => k,
        },
      )
      const r1 = await b1.stageQuote({
        absPath: '/repo/a.md',
        rel: 'a.md',
        text: 'foo',
        prompt: 'rewrite',
        lines: '1',
        mode: 'send',
      })
      assert.equal(r1.mode, 'staged-existing-draft')
      assert.equal(submitCount, 0)

      // Case 2: only an earlier RightMD chip is staged -> allowed to submit
      const store2 = makeMockStore({
        prompt: '[a.md L1](t3-context://v1/review-comment/review-comment_rightmd-abc123) ',
        reviewComments: [{ id: 'rightmd-abc123', filePath: 'a.md' }],
      })
      const b2 = createComposerBridge(
        { dom: { composer: () => fakeComposer } },
        {
          getT3: () => ({ draftStore: store2 }),
          getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
          t: (k) => k,
        },
      )
      const r2 = await b2.stageQuote({
        absPath: '/repo/a.md',
        rel: 'a.md',
        text: 'bar',
        prompt: 'fix both',
        lines: '2',
        mode: 'send',
      })
      assert.equal(r2.mode, 'send')
      assert.equal(submitCount, 1)
    } finally {
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('splices instruction immediately after chip when inserted mid-prompt at caret', async () => {
    // Simulate T3's caret-aware addReviewComment inserting the chip between "Before" and "after"
    const state = {
      draft: { prompt: 'Before after', reviewComments: [] },
      getComposerDraft() { return state.draft },
      addReviewComment(_target, comment) {
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        state.draft = {
          ...state.draft,
          prompt: `Before ${token} after`,
          reviewComments: [...state.draft.reviewComments, comment],
        }
      },
      setPrompt(_target, prompt) {
        state.draft = { ...state.draft, prompt }
      },
    }
    const bridge = createComposerBridge(
      { dom: { composer: () => null } },
      {
        getT3: () => ({ draftStore: { getState: () => state, subscribe: () => () => {} } }),
        getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
        t: (k) => k,
      },
    )

    const res = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'middle quote',
      prompt: 'make concise',
      lines: '3-5',
      mode: 'insert',
    })
    assert.equal(
      state.draft.prompt,
      `Before [doc.md L3 to L5](t3-context://v1/review-comment/review-comment_${res.id}) make concise after`,
    )
  })
})

describe('mermaid: sanitizeSvgToFragment strict SVG allowlist', () => {
  function makeMockNode(tagName, attrs = {}, children = []) {
    const node = {
      nodeType: 1,
      tagName,
      parentNode: null,
      attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
      childNodes: [],
      removeAttribute(name) {
        this.attributes = this.attributes.filter((a) => a.name !== name)
      },
      setAttribute(name, value) {
        const hit = this.attributes.find((a) => a.name === name)
        if (hit) hit.value = String(value)
        else this.attributes.push({ name, value: String(value) })
      },
      remove() {
        if (!this.parentNode) return
        const idx = this.parentNode.childNodes.indexOf(this)
        if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
        this.parentNode = null
      },
    }
    for (const c of children) {
      c.parentNode = node
      node.childNodes.push(c)
    }
    return node
  }

  it('strips foreignObject, style tags, a, image, animate, script, on* handlers, and unsafe inline styles while preserving pele theme vars', () => {
    const svg = makeMockNode(
      'svg',
      {
        viewBox: '0 0 100 100',
        onload: 'alert(1)',
        style: '--_bg:var(--pele-bg,#fff);--_fg:var(--pele-fg,#1f1f1f);background:url(https://evil);color:var(--_fg)',
      },
      [
        makeMockNode('script', {}, []),
        makeMockNode('foreignObject', {}, [makeMockNode('img', { src: 'x', onerror: 'alert(1)' })]),
        makeMockNode('style', {}, []),
        makeMockNode('a', { href: 'javascript:alert(1)' }, [makeMockNode('text', {}, [])]),
        makeMockNode('image', { href: 'https://tracker.invalid/px.png' }),
        makeMockNode('animate', { attributeName: 'href', values: 'javascript:alert(1)' }),
        makeMockNode('g', { id: 'ok', onclick: 'evil()', style: 'background:url(https://evil)' }, [
          makeMockNode('path', {
            d: 'M0 0 L10 10',
            'marker-end': 'url(#arrow-1)',
            fill: 'url(https://evil.invalid/#x)',
            stroke: 'var(--pele-line)',
            style: 'rx:var(--_r);fill:#f9f',
          }),
        ]),
      ],
    )
    class MockParser {
      parseFromString() {
        return { documentElement: svg, querySelector: () => null }
      }
    }
    const mockDoc = {
      createDocumentFragment() {
        const items = []
        return { items, append(n) { items.push(n) } }
      },
      importNode(n) {
        return n
      },
    }

    const frag = sanitizeSvgToFragment('<svg/>', { Parser: MockParser, doc: mockDoc })
    assert.ok(frag)
    const root = frag.items[0]
    assert.deepEqual(
      root.attributes.map((a) => [a.name, a.value]),
      [
        ['viewBox', '0 0 100 100'],
        ['style', '--_bg:var(--pele-bg,#fff);--_fg:var(--pele-fg,#1f1f1f);color:var(--_fg)'],
      ],
    )
    assert.equal(root.childNodes.length, 1)
    assert.equal(root.childNodes[0].tagName, 'g')
    assert.deepEqual(
      root.childNodes[0].attributes.map((a) => a.name),
      ['id'],
    )
    const pathNode = root.childNodes[0].childNodes[0]
    assert.equal(pathNode.tagName, 'path')
    assert.deepEqual(
      pathNode.attributes.map((a) => [a.name, a.value]),
      [
        ['d', 'M0 0 L10 10'],
        ['marker-end', 'url(#arrow-1)'],
        ['stroke', 'var(--pele-line)'],
        ['style', 'rx:var(--_r);fill:#f9f'],
      ],
    )
  })
})

describe('i18n: every t() key in t3code/src/web exists in both zh and en', () => {
  it('resolves every referenced translation key in zh and en', async () => {
    const tZh = createTranslator(() => 'zh')
    const tEn = createTranslator(() => 'en')
    const used = new Set()
    for (const f of await fs.readdir(WEB_DIR)) {
      if (!f.endsWith('.js') || f === 'i18n.js') continue
      const text = await fs.readFile(path.join(WEB_DIR, f), 'utf8')
      for (const m of text.matchAll(/\bt\(\s*['`]([\w.]+)['`]/g)) used.add(m[1])
    }
    assert.ok(used.size > 30, 'expected >30 i18n keys in t3code/src/web')
    const missingZh = [...used].filter((k) => tZh(k) === k)
    const missingEn = [...used].filter((k) => tEn(k) === k)
    assert.deepEqual(missingZh, [], `missing zh keys: ${missingZh.join(', ')}`)
    assert.deepEqual(missingEn, [], `missing en keys: ${missingEn.join(', ')}`)
  })
})

describe('locate-match: pinpoint normalized span, disambiguation, tables & code blocks', () => {
  function makeTextNode(text) {
    return { isText: true, text, textContent: text, nodeSize: text.length }
  }
  function makeLeafNode(name = 'image') {
    return { isText: false, type: { name }, textContent: '', nodeSize: 1 }
  }
  function makeTextblock(name, children) {
    const kids = typeof children === 'string' ? [makeTextNode(children)] : children
    const textContent = kids.map((k) => k.textContent || '').join('')
    const contentSize = kids.reduce((sum, k) => sum + k.nodeSize, 0)
    return {
      isTextblock: true,
      type: { name },
      textContent,
      nodeSize: contentSize + 2,
      forEach(fn) {
        let off = 0
        for (let i = 0; i < kids.length; i++) {
          fn(kids[i], off, i)
          off += kids[i].nodeSize
        }
      },
    }
  }
  function makeDoc(topBlocks) {
    // Each topBlock is either a textblock or a wrapper { isTextblock: false, type, children }
    function measure(n) {
      if (n.isTextblock) return n.nodeSize
      const inner = n.children.reduce((s, c) => s + measure(c), 0)
      n.nodeSize = inner + 2
      return n.nodeSize
    }
    for (const b of topBlocks) measure(b)
    function walk(nodes, basePos, fn) {
      let pos = basePos
      for (const n of nodes) {
        const cont = fn(n, pos)
        if (cont !== false && !n.isTextblock && n.children) {
          walk(n.children, pos + 1, fn)
        }
        pos += n.nodeSize
      }
    }
    return {
      descendants(fn) {
        walk(topBlocks, 0, fn)
      },
      forEach(fn) {
        let pos = 0
        for (let i = 0; i < topBlocks.length; i++) {
          fn(topBlocks[i], pos, i)
          pos += topBlocks[i].nodeSize
        }
      },
    }
  }

  it('maps normalized spans accurately across underscores, markdown punctuation, whitespace, and CJK', () => {
    const raw = '请把 foo_bar_baz 字段改为 snake_case 风格。'
    const span = findNormalizedSpan(raw, '`foo_bar_baz` 字段')
    assert.ok(span)
    assert.equal(raw.slice(span.start, span.end), 'foo_bar_baz 字段')

    const spaced = 'Alpha   **beta_gamma**   delta'
    const span2 = findNormalizedSpan(spaced, 'Alpha beta_gamma')
    assert.ok(span2)
    assert.equal(spaced.slice(span2.start, span2.end), 'Alpha   **beta_gamma')

    const codeLine = '# handle_click(event)'
    const span3 = findNormalizedSpan(codeLine, '# handle_click')
    assert.ok(span3)
    assert.equal(codeLine.slice(span3.start, span3.end), '# handle_click')
  })

  it('computes exact ProseMirror positions across inline non-text leaf nodes (image/hard_break)', () => {
    const p = makeTextblock('paragraph', [makeTextNode('Before '), makeLeafNode('image'), makeTextNode('target_field after')])
    const doc = makeDoc([p])
    const hit = findLocateMatch(doc, { text: '`target_field`' })
    assert.equal(hit?.kind, 'inline')
    // blockPos=0 -> content starts at 1; 'Before ' (7) + image (1) = 8 -> 'target_field' starts at 9, len 12 -> 21
    assert.equal(hit.from, 9)
    assert.equal(hit.to, 21)
  })

  it('disambiguates repeated text using source line ranges', () => {
    const p1 = makeTextblock('paragraph', 'Intro section with TBD marker')
    const p2 = makeTextblock('paragraph', 'Middle unrelated paragraph')
    const p3 = makeTextblock('paragraph', 'Final section with TBD marker')
    const doc = makeDoc([p1, p2, p3])
    const src = 'Intro section with TBD marker\n\nMiddle unrelated paragraph\n\nFinal section with TBD marker'
    const out = {
      text: src,
      blocks: [
        [0, 29],
        [31, 57],
        [59, 88],
      ],
    }
    const firstHit = findLocateMatch(doc, { text: 'TBD marker', lines: '1', out })
    const thirdHit = findLocateMatch(doc, { text: 'TBD marker', lines: '5', out })
    assert.equal(firstHit?.kind, 'inline')
    assert.equal(thirdHit?.kind, 'inline')
    assert.ok(thirdHit.from > p1.nodeSize + p2.nodeSize, 'expected match in 3rd paragraph')
    assert.ok(firstHit.to < p1.nodeSize, 'expected match in 1st paragraph')
  })

  it('matches Markdown table rows across cell textblocks while ignoring delimiter rows', () => {
    const table = {
      isTextblock: false,
      type: { name: 'table' },
      children: [
        makeTextblock('paragraph', 'Name'),
        makeTextblock('paragraph', 'Status'),
        makeTextblock('paragraph', 'alpha_service'),
        makeTextblock('paragraph', 'ready'),
      ],
    }
    const doc = makeDoc([table])
    const hit = findLocateMatch(doc, {
      text: '| Name | Status |\n| --- | --- |\n| `alpha_service` | ready |',
    })
    assert.equal(hit?.kind, 'inline')
    assert.ok(hit.to > hit.from)
  })

  it('matches fenced code_block quotes at exact 0-based line indices', () => {
    const cb = makeTextblock('code_block', 'const a = 1\nconst target_var = 2\nreturn target_var')
    const doc = makeDoc([makeTextblock('paragraph', 'Lead'), cb])
    const hit = findLocateMatch(doc, {
      text: '```js\nconst target_var = 2\nreturn target_var\n```',
    })
    assert.equal(hit?.kind, 'code')
    assert.equal(hit.lineStart, 1)
    assert.equal(hit.lineEnd, 2)
  })
})

describe('overlay & composer: numeric revealLine, pendingLocate priority & plain-click chip locate', () => {
  it('passes numeric revealLine and prioritizes pendingLocate over revealChanged when file is already open', async () => {
    const origDoc = globalThis.document
    const origRaf = globalThis.requestAnimationFrame
    const origCancelRaf = globalThis.cancelAnimationFrame
    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    globalThis.cancelAnimationFrame = () => {}

    const flushRaf = async () => {
      for (let i = 0; i < 6 && rafQueue.length; i++) {
        const batch = rafQueue.splice(0)
        for (const cb of batch) cb()
        await Promise.resolve()
      }
    }

    const fakeClassList = () => ({ add() {}, remove() {}, toggle() {} })
    const overlayEl = { parentElement: null, remove() { this.parentElement = null } }
    const container = {
      children: [],
      classList: fakeClassList(),
      append(node) {
        node.parentElement = container
        if (!this.children.includes(node)) this.children.push(node)
      },
    }
    const panel = {
      closest: () => null,
      querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? container : null),
    }
    globalThis.document = {
      body: {},
      querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [panel] : []),
    }

    const openFileCalls = []
    const surface = { id: 's1', kind: 'file', relativePath: 'docs/spec.md', revealRequestId: 1, revealLine: null }
    const rightPanelStore = {
      getState: () => ({
        byThreadKey: { 'e1:t1': { isOpen: true, activeSurfaceId: 's1', surfaces: [surface] } },
        openFile(ref, rel, lineArg) {
          openFileCalls.push({ ref, rel, lineArg })
          surface.revealLine = lineArg ?? null
          surface.revealRequestId += 1
        },
      }),
      subscribe: () => () => {},
    }

    const locateCalls = []
    const editorPanel = {
      el: overlayEl,
      state: { loading: false },
      openFile: async () => true,
      flushSave: async () => {},
      clearWatch() {},
      locate(text, lines) {
        locateCalls.push({ text, lines })
        return true
      },
    }

    try {
      const overlay = createOverlayManager({
        editorPanel,
        getT3: () => ({ rightPanelStore }),
        getThread: () => ({
          ref: { environmentId: 'e1', threadId: 't1' },
          threadKey: 'e1:t1',
          cwd: '/repo',
          isLocal: true,
        }),
        t: (k) => k,
      })

      // Initial mount opens docs/spec.md
      overlay.sync()
      await flushRaf()
      assert.equal(locateCalls.length, 0)

      // Now click a citation chip for the ALREADY-OPEN file
      overlay.openInRightPanel('/repo/docs/spec.md', { text: 'quoted_field', lines: '12-15' })
      await flushRaf()

      assert.equal(openFileCalls.length, 1)
      assert.equal(openFileCalls[0].lineArg, 12, 'openFile must receive numeric revealLine, not { line } object')
      assert.deepEqual(locateCalls, [{ text: 'quoted_field', lines: '12-15' }])

      // Calling sync() again with the same revealRequestId must not fire a redundant line-only locate
      overlay.sync()
      await flushRaf()
      assert.equal(locateCalls.length, 1)

      overlay.dispose()
    } finally {
      globalThis.document = origDoc
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancelRaf
    }
  })

  it('locates on plain-click and Alt-click for RightMD composer chips, ignoring plain text and RightHTML chips', () => {
    const origWin = globalThis.window
    const origEl = globalThis.Element
    class MockEl {
      constructor({ attrs = {}, text = '', parent = null, editor = null } = {}) {
        this.attrs = attrs
        this.textContent = text
        this.parent = parent
        this.editor = editor
        this.children = []
        if (parent) parent.children.push(this)
      }
      getAttribute(k) {
        return this.attrs[k] ?? null
      }
      matches(sel) {
        return sel.split(',').some((part) => {
          const s = part.trim()
          if (s === 'button') return this.attrs.tag === 'button'
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s)
          if (!m) return false
          return m[2] !== undefined ? this.attrs[m[1]] === m[2] : m[1] in this.attrs
        })
      }
      closest(sel) {
        let cur = this
        while (cur) {
          if (cur.matches(sel)) return cur
          cur = cur.parent
        }
        return null
      }
      contains(other) {
        let cur = other
        while (cur) {
          if (cur === this) return true
          cur = cur.parent
        }
        return false
      }
    }

    const listeners = []
    globalThis.Element = MockEl
    globalThis.window = {
      addEventListener: (type, fn) => listeners.push({ type, fn }),
      removeEventListener: (type, fn) => {
        const idx = listeners.findIndex((l) => l.type === type && l.fn === fn)
        if (idx >= 0) listeners.splice(idx, 1)
      },
    }

    try {
      const comment = {
        id: 'rightmd-abc',
        filePath: 'docs/a.md',
        rangeLabel: 'L10',
        startIndex: 9,
        endIndex: 9,
        diff: 'quoted phrase',
      }
      const rhtComment = { id: 'righthtml-xyz', filePath: 'index.html', rangeLabel: 'L4', diff: '<h1>Hi</h1>' }
      const store = {
        getState: () => ({
          getComposerDraft: () => ({ reviewComments: [comment, rhtComment] }),
        }),
      }
      const located = []
      const bridge = createComposerBridge(
        { t3: { atoms: { threadState: () => ({}) }, get: () => ({ value: { data: { value: { messages: [] } } } }) } },
        {
          getT3: () => ({ draftStore: store }),
          getThread: () => ({ ref: { environmentId: 'e1', threadId: 't1' }, draftTarget: 'e1:t1' }),
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )
      const detach = bridge.attachChipClickListener()

      const rmdNode = { attrs: { contextId: 'review-comment_rightmd-abc' }, nodeSize: 1 }
      const rhtNode = { attrs: { contextId: 'review-comment_righthtml-xyz' }, nodeSize: 1 }
      let rmdWrap
      let rhtWrap
      const view = {
        state: {
          doc: {
            nodeAt: (pos) => (pos === 2 ? rmdNode : pos === 5 ? rhtNode : null),
            resolve: (pos) => ({ nodeAfter: pos === 2 ? rmdNode : null, nodeBefore: null }),
          },
        },
        posAtDOM: (el) => (el === rmdWrap || rmdWrap.contains(el) ? 2 : el === rhtWrap || rhtWrap.contains(el) ? 5 : 0),
        nodeDOM: (pos) => (pos === 2 ? rmdWrap : pos === 5 ? rhtWrap : null),
      }
      const editorEl = new MockEl({ attrs: { 'data-testid': 'composer-editor' }, editor: { view } })
      const plainSpan = new MockEl({ attrs: { tag: 'span' }, text: 'hello', parent: editorEl })
      rmdWrap = new MockEl({ attrs: { 'data-node-view-wrapper': '' }, parent: editorEl })
      const rmdBtn = new MockEl({ attrs: { tag: 'button' }, text: 'docs/a.md L10', parent: rmdWrap })
      rhtWrap = new MockEl({ attrs: { 'data-node-view-wrapper': '' }, parent: editorEl })
      const rhtBtn = new MockEl({ attrs: { tag: 'button' }, text: 'index.html L4', parent: rhtWrap })

      const dispatchClick = (target, opts = {}) => {
        let prevented = false
        let stopped = false
        const ev = {
          button: 0,
          altKey: false,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          target,
          preventDefault: () => { prevented = true },
          stopImmediatePropagation: () => { stopped = true },
          ...opts,
        }
        for (const l of listeners) if (l.type === 'click') l.fn(ev)
        return { prevented, stopped }
      }

      // 1. Plain click on RightMD chip locates WITHOUT blocking T3's popover
      const r1 = dispatchClick(rmdBtn)
      assert.equal(located.length, 1)
      assert.equal(located[0].rel, 'docs/a.md')
      assert.equal(located[0].text, 'quoted phrase')
      assert.equal(r1.prevented, false)

      // 2. Alt-click on RightMD chip locates AND prevents popover
      const r2 = dispatchClick(rmdBtn, { altKey: true })
      assert.equal(located.length, 2)
      assert.equal(r2.prevented, true)
      assert.equal(r2.stopped, true)

      // 3. Plain text click in composer does nothing
      dispatchClick(plainSpan)
      assert.equal(located.length, 2)

      // 4. Clicking RightHTML chip is ignored by RightMD
      dispatchClick(rhtBtn)
      assert.equal(located.length, 2)

      detach()
    } finally {
      globalThis.window = origWin
      globalThis.Element = origEl
    }
  })

  it('ships 3-pulse blinking flash keyframes and reduced-motion fallback in dist/styles.css', async () => {
    const css = await fs.readFile(path.resolve(WEB_DIR, '..', '..', 'dist', 'styles.css'), 'utf8')
    assert.ok(css.includes('@keyframes rmd-flash-a'), 'missing rmd-flash-a')
    assert.ok(css.includes('@keyframes rmd-flash-b'), 'missing rmd-flash-b')
    assert.ok(css.includes('@keyframes rmd-flash-block-a'), 'missing rmd-flash-block-a')
    assert.ok(css.includes('.mir-flash-alt'), 'missing mir-flash-alt restart class')
    assert.ok(css.includes('.rmd-cm-flash'), 'missing CodeMirror code-block line flash rule')
    assert.ok(css.includes('prefers-reduced-motion'), 'missing prefers-reduced-motion fallback')
  })
})
