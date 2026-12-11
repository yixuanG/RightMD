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
import {
  collectAssetUrls,
  discoverT3Internals,
  isRendererModuleCandidate,
  resetDiscoveryCache,
} from '../src/web/discover.js'
import { computeChangedLineRange, createEditorPanel } from '../src/web/editor-panel.js'
import { createTranslator } from '../src/web/i18n.js'
import { sanitizeSvgToFragment } from '../src/web/mermaid.js'
import { createOverlayManager, isEditableSurface, subscribeOpenFile } from '../src/web/overlay.js'
import { findLocateMatch, findNormalizedSpan } from '../../web/src/locate-match.js'
import { attachSlashCommands, parseSlashCommand } from '../src/web/slash.js'
import {
  isComposableSideThread,
  makeThreadKey,
  parseThreadKey,
  resolveFileAbs,
  resolveThreadContext,
  toRelativePath,
} from '../src/web/thread.js'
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

  it('pairs each chip with its own note on a separate line across multiple Add-to-chat quotes (never scrambles chips and notes)', async () => {
    // Reproduces real T3 Code draftStore.addReviewComment behavior:
    // - When insertAtCaret !== false, T3's TipTap insertion handler inserts at a stale React
    //   cursor (`staleCaret`), which after Quote 1's `setPrompt` stays right after chip 1
    //   (before note 1), cramming chips 1/2/3 together and pushing notes 3/2/1 to the end.
    // - When insertAtCaret === false, T3 appends cleanly at prompt.length via HY() with no
    //   leading space after `\n`.
    const recordedOptions = []
    let staleCaret = 0
    const state = {
      draft: { prompt: '', reviewComments: [] },
      getComposerDraft() {
        return state.draft
      },
      addReviewComment(_target, comment, opts = {}) {
        recordedOptions.push(opts)
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        const cur = state.draft.prompt
        const useCaret = opts.appendReference !== false && opts.insertAtCaret !== false
        let nextPrompt
        if (useCaret) {
          const pos = Math.max(0, Math.min(cur.length, staleCaret))
          const lead = pos > 0 && !/\s/.test(cur[pos - 1]) ? ' ' : ''
          const ins = `${lead}${token} `
          nextPrompt = `${cur.slice(0, pos)}${ins}${cur.slice(pos)}`
          staleCaret = pos + ins.length
        } else {
          const lead = cur.length > 0 && !/\s/.test(cur[cur.length - 1]) ? ' ' : ''
          nextPrompt = `${cur}${lead}${token} `
        }
        state.draft = {
          ...state.draft,
          prompt: nextPrompt,
          reviewComments: [...state.draft.reviewComments.filter((c) => c.id !== comment.id), comment],
        }
      },
      setPrompt(_target, prompt) {
        // Real T3 Code setPrompt updates Zustand without advancing TipTap's React cursor state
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

    const q1 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'First passage',
      prompt: '批注1',
      lines: '1-2',
      mode: 'insert',
    })
    const q2 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'Second passage',
      prompt: '批注2',
      lines: '10',
      mode: 'insert',
    })
    const q3 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'Third passage',
      prompt: '批注3',
      lines: '25-28',
      mode: 'insert',
    })

    // Must always use insertAtCaret: false so stale TipTap cursor never jams chips together
    assert.deepEqual(recordedOptions, [
      { appendReference: true, insertAtCaret: false },
      { appendReference: true, insertAtCaret: false },
      { appendReference: true, insertAtCaret: false },
    ])

    assert.equal(state.draft.reviewComments.length, 3)
    const lines = state.draft.prompt.trimEnd().split('\n')
    assert.equal(lines.length, 3, `expected 3 lines, got: ${JSON.stringify(state.draft.prompt)}`)
    assert.equal(lines[0], `[doc.md L1 to L2](t3-context://v1/review-comment/review-comment_${q1.id}) 批注1`)
    assert.equal(lines[1], `[doc.md L10](t3-context://v1/review-comment/review-comment_${q2.id}) 批注2`)
    assert.equal(lines[2], `[doc.md L25 to L28](t3-context://v1/review-comment/review-comment_${q3.id}) 批注3`)

    // Adding a quote without note, then a quote with trailing newline+spaces, never creates blank lines
    const q4 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'Fourth passage',
      prompt: '',
      lines: '30',
      mode: 'insert',
    })
    state.setPrompt({ environmentId: 'e1', threadId: 't1' }, `${state.draft.prompt}\n   `)
    const q5 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'Fifth passage',
      prompt: '批注5',
      lines: '40',
      mode: 'insert',
    })
    const allLines = state.draft.prompt.trimEnd().split('\n')
    assert.equal(allLines.length, 5, `expected 5 lines without extra blank lines, got: ${JSON.stringify(state.draft.prompt)}`)
    assert.equal(allLines[3], `[doc.md L30](t3-context://v1/review-comment/review-comment_${q4.id})`)
    assert.equal(allLines[4], `[doc.md L40](t3-context://v1/review-comment/review-comment_${q5.id}) 批注5`)

    // Whitespace-only prompt is cleared before the first quote; pre-existing user text gets a newline separator
    state.setPrompt({ environmentId: 'e1', threadId: 't1' }, '   ')
    const qWs = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'After whitespace',
      prompt: '批注A',
      lines: '50',
      mode: 'insert',
    })
    assert.equal(
      state.draft.prompt,
      `[doc.md L50](t3-context://v1/review-comment/review-comment_${qWs.id}) 批注A `,
    )

    state.setPrompt({ environmentId: 'e1', threadId: 't1' }, '请修改以下两处：  ')
    const qPre1 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'First after intro',
      prompt: '批注B',
      lines: '60',
      mode: 'insert',
    })
    const qPre2 = await bridge.stageQuote({
      absPath: '/repo/doc.md',
      rel: 'doc.md',
      text: 'Second after intro',
      prompt: '批注C',
      lines: '70',
      mode: 'insert',
    })
    assert.deepEqual(state.draft.prompt.trimEnd().split('\n'), [
      '请修改以下两处：',
      `[doc.md L60](t3-context://v1/review-comment/review-comment_${qPre1.id}) 批注B`,
      `[doc.md L70](t3-context://v1/review-comment/review-comment_${qPre2.id}) 批注C`,
    ])
  })
})

describe('side-chat routing: subscribeOpenFile, overlay origin tracking, and isolated side-chat staging/sending', () => {
  function makeMultiThreadDraftStore(initialByKey = {}) {
    const drafts = new Map()
    for (const [k, v] of Object.entries(initialByKey)) {
      drafts.set(k, { prompt: '', reviewComments: [], ...v, reviewComments: [...(v.reviewComments || [])] })
    }
    const keyOf = (t) => (typeof t === 'string' ? t : `${t.environmentId}:${t.threadId}`)
    const ensure = (t) => {
      const k = keyOf(t)
      if (!drafts.has(k)) drafts.set(k, { prompt: '', reviewComments: [] })
      return k
    }
    const state = {
      getComposerDraft(target) {
        return drafts.get(keyOf(target)) ?? { prompt: '', reviewComments: [] }
      },
      addReviewComment(target, comment) {
        const k = ensure(target)
        const d = drafts.get(k)
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        drafts.set(k, {
          ...d,
          prompt: d.prompt ? `${d.prompt} ${token} ` : `${token} `,
          reviewComments: [...d.reviewComments.filter((c) => c.id !== comment.id), comment],
        })
      },
      removeReviewComment(target, id) {
        const k = ensure(target)
        const d = drafts.get(k)
        drafts.set(k, {
          ...d,
          prompt: d.prompt
            .replace(new RegExp(`\\[[^\\]]*\\]\\(t3-context://v1/review-comment/review-comment_${id}\\)\\s*`, 'g'), '')
            .trim(),
          reviewComments: d.reviewComments.filter((c) => c.id !== id),
        })
      },
      setPrompt(target, prompt) {
        const k = ensure(target)
        drafts.set(k, { ...drafts.get(k), prompt })
      },
    }
    return { getState: () => state, subscribe: () => () => {}, drafts }
  }

  function makeMockRightPanelStore({ mainKey, sideRedirects = {}, initialSurfaces = [] }) {
    let revealSeq = 0
    const listeners = new Set()
    const openedCalls = []
    const activatedCalls = []
    let state = {
      byThreadKey: {
        [mainKey]: {
          isOpen: true,
          activeSurfaceId: initialSurfaces[0]?.id ?? null,
          surfaces: [...initialSurfaces],
        },
      },
      userActionRevisionByThreadKey: { [mainKey]: 0 },
      openFile(callerRef, relativePath, revealLine) {
        openedCalls.push({ callerRef, relativePath, revealLine })
        const callerKey = makeThreadKey(callerRef)
        const panelKey = sideRedirects[callerKey] ?? callerKey
        const cur = state.byThreadKey[panelKey] ?? { isOpen: true, activeSurfaceId: null, surfaces: [] }
        const id = `file:${relativePath}`
        const surf = {
          id,
          kind: 'file',
          relativePath,
          revealLine: typeof revealLine === 'number' && Number.isFinite(revealLine) ? Math.max(1, Math.trunc(revealLine)) : null,
          revealRequestId: ++revealSeq,
        }
        const exists = cur.surfaces.some((s) => s.id === id)
        const surfaces = exists ? cur.surfaces.map((s) => (s.id === id ? surf : s)) : [...cur.surfaces, surf]
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { isOpen: true, activeSurfaceId: id, surfaces } },
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [panelKey]: (state.userActionRevisionByThreadKey[panelKey] ?? 0) + 1,
          },
        }
        for (const fn of listeners) fn(state)
      },
      activateSurface(panelRef, surfaceId) {
        activatedCalls.push({ panelRef, surfaceId })
        const panelKey = makeThreadKey(panelRef)
        const cur = state.byThreadKey[panelKey]
        if (!cur || !cur.surfaces.some((s) => s.id === surfaceId)) return
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { ...cur, isOpen: true, activeSurfaceId: surfaceId } },
        }
        for (const fn of listeners) fn(state)
      },
      closeSurface(panelRef, surfaceId) {
        const panelKey = makeThreadKey(panelRef)
        const cur = state.byThreadKey[panelKey]
        if (!cur) return
        const surfaces = cur.surfaces.filter((s) => s.id !== surfaceId)
        const activeSurfaceId = cur.activeSurfaceId === surfaceId ? surfaces[0]?.id ?? null : cur.activeSurfaceId
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { ...cur, surfaces, activeSurfaceId } },
        }
        for (const fn of listeners) fn(state)
      },
    }
    return {
      getState: () => state,
      setState: (partial) => {
        state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
      },
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      openedCalls,
      activatedCalls,
    }
  }

  function makeMockHost(shellsByKey = {}) {
    return {
      t3: {
        atoms: {
          threads: {
            threadShellAtom: (ref) => makeThreadKey(ref),
          },
        },
        get: (atomKey) => shellsByKey[atomKey] ?? null,
      },
    }
  }

  it('subscribeOpenFile shares one hook across extensions, captures side-chat callerRef, and unwraps cleanly', () => {
    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    const store = makeMockRightPanelStore({
      mainKey: 'e1:main',
      sideRedirects: { 'e1:side-1': 'e1:main' },
      initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
    })
    const origOpenFile = store.getState().openFile

    const eventsA = []
    const eventsB = []
    const unsubA = subscribeOpenFile(store, (ev) => eventsA.push(ev))
    const wrappedFn = store.getState().openFile
    assert.notEqual(wrappedFn, origOpenFile)

    // Second subscriber (e.g. RightHTML) must reuse the exact same wrapper
    const unsubB = subscribeOpenFile(store, (ev) => eventsB.push(ev))
    assert.equal(store.getState().openFile, wrappedFn)

    store.getState().openFile(sideRef, 'docs/plan.md', 14)
    assert.equal(eventsA.length, 1)
    assert.equal(eventsB.length, 1)
    assert.equal(eventsA[0].callerKey, 'e1:side-1')
    assert.equal(eventsA[0].panelKey, 'e1:main')
    assert.equal(eventsA[0].surface.id, 'file:docs/plan.md')

    // Disposing first subscriber keeps second subscriber active
    unsubA()
    assert.equal(store.getState().openFile, wrappedFn)
    store.getState().openFile(mainRef, 'docs/plan.md')
    assert.equal(eventsA.length, 1)
    assert.equal(eventsB.length, 2)
    assert.equal(eventsB[1].callerKey, 'e1:main')

    // Disposing last subscriber cleanly restores original openFile
    unsubB()
    assert.equal(store.getState().openFile, origOpenFile)
  })

  it('isComposableSideThread rejects read-only provider subagents and deleted threads', () => {
    const host = makeMockHost({
      'e1:side-1': { title: 'Design side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      'e1:sub-user': { title: 'Interactive subagent', lineage: { relationshipToParent: 'subagent' }, creationSource: 'user', deletedAt: null },
      'e1:sub-ro': { title: 'Read-only provider subagent', lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider', deletedAt: null },
      'e1:deleted': { title: 'Deleted side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: '2026-12-01T00:00:00Z' },
    })
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'side-1' }), true)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'sub-user' }), true)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'sub-ro' }), false)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'deleted' }), false)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'hydrating' }), true)
  })

  it('overlay retains closed/deleted/read-only side origins without silent main fallback and passes numeric revealLine', () => {
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const roSubRef = { environmentId: 'e1', threadId: 'sub-ro' }
      const deletedRef = { environmentId: 'e1', threadId: 'side-del' }
      const host = makeMockHost({
        'e1:main': { title: 'Main conversation', deletedAt: null },
        'e1:side-1': { title: 'Side review', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        'e1:sub-ro': { title: 'Provider subagent', lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider', deletedAt: null },
        'e1:side-del': { title: 'Deleted side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: '2026-12-01T00:00:00Z' },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main', 'e1:sub-ro': 'e1:main', 'e1:side-del': 'e1:main' },
        initialSurfaces: [
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
          { id: 'thread:sub-ro', kind: 'thread', threadId: 'sub-ro' },
          { id: 'thread:side-del', kind: 'thread', threadId: 'side-del' },
        ],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main conversation',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: { el: { parentElement: null, remove() {} }, flushSave: async () => {}, clearWatch() {} },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      // 1. Open from composable side chat -> quote target routes to side-1
      rightPanelStore.getState().openFile(sideRef, 'docs/plan.md')
      const target1 = overlay.getQuoteTarget()
      assert.equal(target1.isSideChat, true)
      assert.equal(target1.canStage, true)
      assert.equal(target1.unavailableReason, null)
      assert.equal(target1.threadKey, 'e1:side-1')
      assert.equal(target1.sideSurfaceId, 'thread:side-1')
      assert.equal(target1.title, 'Side review')

      // Available targets include main + composable side chat, excluding read-only/deleted threads
      const available = overlay.getAvailableTargets()
      assert.deepEqual(
        available.map((x) => x.threadKey),
        ['e1:main', 'e1:side-1'],
      )

      // 2. Manual switch to main & back to side chat works
      assert.equal(overlay.setQuoteTarget(mainRef), true)
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.setQuoteTarget(sideRef), true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      // 3. Re-opening same file from main thread resets target back to main
      rightPanelStore.getState().openFile(mainRef, 'docs/plan.md')
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      // 4. Opening from read-only provider subagent or deleted side chat retains origin & blocks staging (NEVER silently falls back to main!)
      rightPanelStore.getState().openFile(roSubRef, 'docs/ro.md')
      const roTarget = overlay.getQuoteTarget()
      assert.equal(roTarget.isSideChat, true)
      assert.equal(roTarget.canStage, false)
      assert.equal(roTarget.unavailableReason, 'read-only')
      assert.equal(roTarget.draftTarget, null)

      rightPanelStore.getState().openFile(deletedRef, 'docs/del.md')
      const delTarget = overlay.getQuoteTarget()
      assert.equal(delTarget.isSideChat, true)
      assert.equal(delTarget.canStage, false)
      assert.equal(delTarget.unavailableReason, 'deleted')
      assert.equal(delTarget.draftTarget, null)

      // 5. openInRightPanel passes numeric revealLine and preserves explicit side target
      overlay.openInRightPanel('/repo/docs/spec.md', { lines: '12-18', targetThreadRef: sideRef })
      const lastOpen = rightPanelStore.openedCalls.at(-1)
      assert.deepEqual(lastOpen.callerRef, mainRef)
      assert.equal(lastOpen.relativePath, 'docs/spec.md')
      assert.equal(lastOpen.revealLine, 12)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')
      assert.equal(overlay.getQuoteTarget().canStage, true)

      // 6. Closing the side-chat tab retains file origin as closed (NEVER silently reroutes to main!)
      rightPanelStore.getState().closeSurface(mainRef, 'thread:side-1')
      overlay.sync()
      const closedTarget = overlay.getQuoteTarget()
      assert.equal(closedTarget.isSideChat, true)
      assert.equal(closedTarget.threadKey, 'e1:side-1')
      assert.equal(closedTarget.canStage, false)
      assert.equal(closedTarget.unavailableReason, 'closed')
      assert.equal(closedTarget.draftTarget, null)

      // 7. Explicitly choosing Main conversation unlocks staging to main
      assert.equal(overlay.setQuoteTarget(mainRef), true)
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.getQuoteTarget().canStage, true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('stageQuote refuses closed/deleted/read-only targets with zero writes or submits', async () => {
    const mainRef = { environmentId: 'e1', threadId: 'main' }
    let mainSubmitCount = 0
    const mainForm = { isConnected: true, requestSubmit: () => { mainSubmitCount += 1 } }
    const mainHost = { isConnected: true, querySelector: () => mainForm, closest: () => null }
    const draftStore = makeMultiThreadDraftStore({ 'e1:main': { prompt: '', reviewComments: [] } })

    for (const reason of ['closed', 'deleted', 'read-only']) {
      const blockedTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: { environmentId: 'e1', threadId: 'side-1' },
        draftTarget: null,
        isSideChat: true,
        canStage: false,
        unavailableReason: reason,
        title: 'Side chat',
      }
      const bridge = createComposerBridge(
        { dom: { composer: () => mainHost } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef }),
          getQuoteTarget: () => blockedTarget,
          t: (k) => k,
        },
      )
      for (const mode of ['insert', 'send']) {
        const res = await bridge.stageQuote({
          absPath: '/repo/docs/spec.md',
          rel: 'docs/spec.md',
          text: 'Blocked text',
          prompt: 'Edit this',
          lines: '3',
          mode,
        })
        assert.equal(res.ok, false)
        assert.equal(res.mode, 'target-unavailable')
        assert.equal(res.reason, reason)
        assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, '')
        assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)
        assert.equal(mainSubmitCount, 0)
      }
    }
  })

  it('click fallback never claims a main-thread file when main and side opens race before rAF', () => {
    const origRaf = globalThis.requestAnimationFrame
    const origWin = globalThis.window
    const origElem = globalThis.Element
    const listeners = new Map()
    globalThis.requestAnimationFrame = () => 1 // keep deferred so we control sync() timing explicitly
    class FakeElement {}
    globalThis.Element = FakeElement
    globalThis.window = {
      addEventListener(type, fn) {
        listeners.set(type, fn)
      },
      removeEventListener(type) {
        listeners.delete(type)
      },
    }
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const host = makeMockHost({
        'e1:main': { title: 'Main', deletedAt: null },
        'e1:side-1': { title: 'Side 1', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: { el: { parentElement: null, remove() {} }, flushSave: async () => {}, clearWatch() {} },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      // 1. Open file A from main thread (sync not yet run!)
      rightPanelStore.getState().openFile(mainRef, 'docs/main-only.md')

      // 2. Simulate click inside side-chat pane + side-chat opening file B BEFORE next rAF
      const sidePane = Object.assign(new FakeElement(), {
        getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      })
      const clickedEl = Object.assign(new FakeElement(), {
        closest: (sel) => (sel === '[data-side-chat-pane]' ? sidePane : null),
      })
      listeners.get('click')?.({ target: clickedEl })
      rightPanelStore.getState().openFile(sideRef, 'docs/side-only.md')

      // 3. Now animation frame runs sync()
      overlay.sync()
      assert.equal(overlay.getQuoteTarget().isSideChat, true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      // 4. Switching back to file A must STILL route to main, never side-1!
      rightPanelStore.getState().activateSurface(mainRef, 'file:docs/main-only.md')
      overlay.sync()
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.window = origWin
      globalThis.Element = origElem
    }
  })

  it('cross-worktree side chats resolve workspace root independently of quote destination', () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = () => 1
    const fakeContainer = {
      children: [],
      classList: { add() {}, remove() {} },
      append() {},
      querySelector: () => null,
    }
    const fakePanel = {
      closest: () => null,
      querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null),
    }
    globalThis.document = {
      querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [fakePanel] : []),
    }
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side worktree', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const openedInEditor = []
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      // 1. openInRightPanel for relative path from cross-worktree side chat resolves against /worktrees/side
      overlay.openInRightPanel('docs/plan.md', { targetThreadRef: sideRef })
      const lastOpen = rightPanelStore.openedCalls.at(-1)
      assert.equal(lastOpen.relativePath, '/worktrees/side/docs/plan.md')
      overlay.sync()
      assert.deepEqual(openedInEditor.at(-1), { root: '/worktrees/side', absPath: '/worktrees/side/docs/plan.md' })

      // 2. Opening a relative file directly from T3's side-chat link resolves against /worktrees/side
      rightPanelStore.getState().openFile(sideRef, 'docs/from-link.md')
      overlay.sync()
      assert.deepEqual(openedInEditor.at(-1), { root: '/worktrees/side', absPath: '/worktrees/side/docs/from-link.md' })
      const openCountBeforeSwitch = openedInEditor.length

      // 3. Explicitly switching quote destination to Main MUST NOT switch/reload the file to /repo!
      assert.equal(overlay.setQuoteTarget(mainRef), true)
      overlay.sync()
      assert.equal(openedInEditor.length, openCountBeforeSwitch)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      // 4. resolveThreadContext resolves side subagent worktreePath independently for slash/picker/locate
      const sideCtx = resolveThreadContext(host, { rightPanelStore }, {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        projectId: 'p1',
        fallbackCwd: '/repo',
      })
      assert.equal(sideCtx.cwd, '/worktrees/side')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('stageQuote routes insert, send, and remove strictly to side chat without ever leaking to or submitting main thread', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    let mainSubmitCount = 0
    let sideSubmitCount = 0
    let sidePaneMounted = false

    const mainForm = {
      isConnected: true,
      requestSubmit: () => {
        mainSubmitCount += 1
      },
    }
    const mainComposerHost = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? mainForm : null),
      closest: () => null,
    }
    const sideForm = {
      isConnected: true,
      requestSubmit: () => {
        sideSubmitCount += 1
      },
    }
    const sideEditor = { isConnected: true }
    const sideComposerHost = {
      isConnected: true,
      querySelector: (sel) => {
        if (sel.includes('form')) return sideForm
        if (sel.includes('composer-editor')) return sideEditor
        return null
      },
      closest: () => null,
    }
    const sidePaneEl = {
      getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      querySelector: (sel) => {
        if (sel.includes('composer-host')) return sideComposerHost
        if (sel.includes('form')) return sideForm
        return null
      },
      contains: () => true,
    }

    globalThis.document = {
      querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' && sidePaneMounted ? [sidePaneEl] : []),
    }

    try {
      // Main thread already has unrelated user draft text; side chat is clean!
      const draftStore = makeMultiThreadDraftStore({
        'e1:main': { prompt: 'Unrelated main draft', reviewComments: [] },
        'e1:side-1': { prompt: '', reviewComments: [] },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        initialSurfaces: [
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
          { id: 'file:docs/plan.md', kind: 'file', relativePath: 'docs/plan.md' },
        ],
      })
      // When activateSurface('thread:side-1') is called, simulate side chat mounting on next tick
      const origActivate = rightPanelStore.getState().activateSurface
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              sidePaneMounted = true
            }, 5)
          }
        },
      })

      const sideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        parentRef: mainRef,
        parentThreadKey: 'e1:main',
        sideSurfaceId: 'thread:side-1',
        title: 'Side topic',
      }
      const located = []
      const bridge = createComposerBridge(
        { dom: { composer: () => mainComposerHost } },
        {
          getT3: () => ({ draftStore, rightPanelStore }),
          getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef }),
          getQuoteTarget: () => sideTarget,
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )

      // 1. Insert mode -> writes ONLY to side-1 draft; main draft untouched
      const rInsert = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Side paragraph',
        prompt: 'Tighten this',
        lines: '4-6',
        mode: 'insert',
      })
      assert.equal(rInsert.mode, 'insert')
      assert.equal(rInsert.isSideChat, true)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, 'Unrelated main draft')
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 1)
      assert.match(draftStore.getState().getComposerDraft(sideRef).prompt, /Tighten this/)

      // locateChip forwards sideRef; removeChip(id, sideRef) removes from side-1 only
      bridge.locateChip(draftStore.getState().getComposerDraft(sideRef).reviewComments[0], sideRef)
      assert.deepEqual(located[0].targetThreadRef, sideRef)
      bridge.removeChip(rInsert.id, sideRef)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 0)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, 'Unrelated main draft')
      // Clear remaining instruction text in side-1 before testing clean send mode
      draftStore.getState().setPrompt(sideRef, '')

      // 2. Send mode while side pane is unmounted -> activates side tab, submits side form, NEVER main form!
      const rSend = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Second passage',
        prompt: 'Rewrite now',
        lines: '8',
        mode: 'send',
      })
      assert.equal(rSend.mode, 'send')
      assert.equal(rSend.isSideChat, true)
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)
      assert.equal(rightPanelStore.activatedCalls.length, 1)
      assert.equal(rightPanelStore.activatedCalls[0].surfaceId, 'thread:side-1')
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)

      // 3. Send mode when side chat has unrelated draft -> stages without submitting either form
      draftStore.getState().setPrompt(sideRef, 'Existing unsent side chat text')
      const rExisting = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Third passage',
        prompt: 'Check this',
        lines: '10',
        mode: 'send',
      })
      assert.equal(rExisting.mode, 'staged-existing-draft')
      assert.equal(rExisting.isSideChat, true)
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      // 4. Send mode when side chat form never mounts -> staged-no-form, NEVER falls back to main form!
      sidePaneMounted = false
      draftStore.getState().setPrompt(sideRef, '')
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      rightPanelStore.setState({ activateSurface: () => {} })
      const rNoForm = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Fourth passage',
        prompt: 'Try send',
        lines: '12',
        mode: 'send',
        targetThread: { ...sideTarget, sideSurfaceId: 'thread:side-1' },
      })
      assert.equal(rNoForm.mode, 'staged-no-form')
      assert.equal(rNoForm.isSideChat, true)
      assert.equal(mainSubmitCount, 0)
      assert.equal(sideSubmitCount, 1)

      // 5. Draft edited during side-composer mount wait -> refuses auto-submit (staged-existing-draft)
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      sidePaneMounted = false
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              draftStore.getState().setPrompt(sideRef, `${cur.prompt} EXTRA USER TEXT`)
              sidePaneMounted = true
            }, 5)
          }
        },
      })
      const rMutated = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Fifth passage',
        prompt: 'Rewrite',
        lines: '15',
        mode: 'send',
      })
      assert.equal(rMutated.ok, true)
      assert.equal(rMutated.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      // 6. Staged quote removed during mount wait -> reports removed-before-send (distinct from staged-no-form)
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      sidePaneMounted = false
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              for (const c of [...cur.reviewComments]) {
                draftStore.getState().removeReviewComment(sideRef, c.id)
              }
              sidePaneMounted = true
            }, 5)
          }
        },
      })
      const rRemoved = await bridge.stageQuote({
        absPath: '/repo/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Sixth passage',
        prompt: 'Rewrite',
        lines: '18',
        mode: 'send',
      })
      assert.equal(rRemoved.ok, false)
      assert.equal(rRemoved.mode, 'removed-before-send')
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      // 7. Cross-worktree quote to main embeds absolute path so reload + locate finds side worktree copy
      const rCross = await bridge.stageQuote({
        absPath: '/worktrees/side/docs/plan.md',
        rel: 'docs/plan.md',
        text: 'Cross worktree',
        prompt: 'Inspect',
        lines: '20',
        mode: 'insert',
        targetThread: { threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, cwd: '/repo', isSideChat: false, canStage: true },
      })
      assert.equal(rCross.ok, true)
      const mainChip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === rCross.id)
      assert.equal(mainChip.filePath, '/worktrees/side/docs/plan.md')
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('wiring boundaries: side-chat chip bar remove/locate, ⌥-click, and /md slash commands stay scoped to side chat', () => {
    const origWin = globalThis.window
    const origDoc = globalThis.document
    const origElem = globalThis.Element
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    class FakeElement {
      constructor(tag = 'div') {
        this.nodeType = 1
        this.tagName = tag.toUpperCase()
        this.children = []
        this.parentElement = null
        this.attrs = new Map()
        this.listeners = new Map()
        this.className = ''
        this.textContent = ''
        this.title = ''
        this.type = ''
        this.onclick = null
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)) }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null }
      hasAttribute(k) { return this.attrs.has(k) }
      addEventListener(t, fn) {
        if (!this.listeners.has(t)) this.listeners.set(t, [])
        this.listeners.get(t).push(fn)
      }
      dispatch(t, ev = {}) {
        for (const fn of this.listeners.get(t) || []) fn(ev)
        if (t === 'click' && typeof this.onclick === 'function') this.onclick(ev)
      }
      get nextElementSibling() {
        if (!this.parentElement) return null
        const i = this.parentElement.children.indexOf(this)
        return i >= 0 ? this.parentElement.children[i + 1] ?? null : null
      }
      append(...nodes) {
        for (const n of nodes) {
          if (n.parentElement) n.remove()
          n.parentElement = this
          this.children.push(n)
        }
      }
      insertBefore(node, ref) {
        if (node.parentElement) node.remove()
        node.parentElement = this
        const idx = this.children.indexOf(ref)
        if (idx >= 0) this.children.splice(idx, 0, node)
        else this.children.push(node)
      }
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentElement = null
        this.children = []
        this.append(...nodes)
      }
      remove() {
        if (!this.parentElement) return
        const idx = this.parentElement.children.indexOf(this)
        if (idx >= 0) this.parentElement.children.splice(idx, 1)
        this.parentElement = null
      }
      matches(sel) {
        if (sel === '[data-side-chat-pane]') return this.hasAttribute('data-side-chat-pane')
        if (sel === '[data-slot="composer-host"]') return this.getAttribute('data-slot') === 'composer-host'
        if (sel === '[data-testid="composer-editor"]') return this.getAttribute('data-testid') === 'composer-editor'
        if (sel === 'form[data-chat-composer-form="true"]') return this.tagName === 'FORM' && this.getAttribute('data-chat-composer-form') === 'true'
        if (sel === '[data-node-view-wrapper]') return this.hasAttribute('data-node-view-wrapper')
        if (sel.includes('[data-context-chip]')) {
          return (
            this.hasAttribute('data-node-view-wrapper') ||
            this.hasAttribute('data-composer-context-reference') ||
            this.hasAttribute('data-context-chip') ||
            this.tagName === 'BUTTON'
          )
        }
        return false
      }
      contains(node) {
        let cur = node
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      }
      closest(sel) {
        let cur = this
        while (cur) {
          if (cur.matches(sel)) return cur
          cur = cur.parentElement
        }
        return null
      }
      querySelector(sel) {
        for (const c of this.children) {
          if (c.matches(sel)) return c
          const deep = c.querySelector(sel)
          if (deep) return deep
        }
        return null
      }
      findAll(pred, out = []) {
        for (const c of this.children) {
          if (pred(c)) out.push(c)
          c.findAll(pred, out)
        }
        return out
      }
    }

    const winListeners = new Map()
    globalThis.Element = FakeElement
    globalThis.window = {
      addEventListener(t, fn) {
        if (!winListeners.has(t)) winListeners.set(t, new Set())
        winListeners.get(t).add(fn)
      },
      removeEventListener(t, fn) {
        winListeners.get(t)?.delete(fn)
      },
    }

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    const sidePane = new FakeElement('div')
    sidePane.setAttribute('data-side-chat-pane', 'side-1')
    const sideHostWrap = new FakeElement('div')
    const sideComposerHost = new FakeElement('div')
    sideComposerHost.setAttribute('data-slot', 'composer-host')
    const sideEditor = new FakeElement('div')
    sideEditor.setAttribute('data-testid', 'composer-editor')
    const sideChipNode = new FakeElement('span')
    sideChipNode.setAttribute('data-context-chip', 'true')
    sideEditor.append(sideChipNode)
    sideEditor.editor = {
      commands: { clearContent() {} },
      view: {
        posAtDOM: () => 1,
        state: {
          doc: {
            nodeAt: () => ({ attrs: { contextId: 'review-comment_rightmd-sidechip1' } }),
            resolve: () => ({ nodeBefore: null, nodeAfter: null }),
          },
        },
      },
    }
    sideComposerHost.append(sideEditor)
    sideHostWrap.append(sideComposerHost)
    sidePane.append(sideHostWrap)

    globalThis.document = {
      createElement: (tag) => new FakeElement(tag),
      querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' ? [sidePane] : []),
    }

    try {
      const draftStore = makeMultiThreadDraftStore({
        'e1:main': { prompt: 'Keep main draft', reviewComments: [{ id: 'rightmd-main1', filePath: 'README.md', rangeLabel: 'L1', diff: 'Main' }] },
        'e1:side-1': {
          prompt: '/md docs/side.md',
          reviewComments: [{ id: 'rightmd-sidechip1', filePath: 'docs/side.md', rangeLabel: 'L5', startIndex: 4, endIndex: 4, diff: 'Side text' }],
        },
      })
      const located = []
      const slashCmds = []
      const mainThread = { threadKey: 'e1:main', environmentId: 'e1', threadId: 'main', ref: mainRef, draftTarget: mainRef }
      const bridge = createComposerBridge(
        { dom: { composer: () => null } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => mainThread,
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )

      // 1. Chip bar mounts in side pane, Locate forwards sideRef, Remove deletes ONLY side chip
      const chipBar = bridge.createChipBarController({ isEnabled: () => true })
      chipBar.start()
      const sideBar = sideHostWrap.children.find((c) => c.hasAttribute('data-rightmd-chip-bar'))
      assert.ok(sideBar, 'chip bar should mount before side-chat composer-host')
      const pills = sideBar.findAll((el) => el.className.includes('rmd-chip-pill'))
      assert.equal(pills.length, 1)
      pills[0].dispatch('pointerenter')
      const cardBtns = sideBar.findAll((el) => el.className.includes('rmd-chip-btn'))
      assert.equal(cardBtns.length, 2)
      // Locate button
      cardBtns[1].dispatch('click')
      assert.equal(located.length, 1)
      assert.deepEqual(located[0].targetThreadRef, sideRef)
      assert.equal(located[0].rel, 'docs/side.md')

      // 2. Plain-click & ⌥-click inside side-chat composer editor locate with sideRef
      const offClick = bridge.attachChipClickListener()
      let plainPrevented = false
      for (const fn of winListeners.get('click') || []) {
        fn({
          button: 0,
          altKey: false,
          target: sideChipNode,
          preventDefault() { plainPrevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(plainPrevented, false)
      assert.equal(located.length, 2)
      assert.deepEqual(located[1].targetThreadRef, sideRef)

      let prevented = false
      for (const fn of winListeners.get('click') || []) {
        fn({
          button: 0,
          altKey: true,
          target: sideChipNode,
          preventDefault() { prevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(prevented, true)
      assert.equal(located.length, 3)
      assert.deepEqual(located[2].targetThreadRef, sideRef)
      offClick()

      // Remove button deletes ONLY side-1 chip, leaving main draft untouched
      cardBtns[0].dispatch('click')
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 0)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 1)
      chipBar.dispose()

      // 3. Slash command /md in side-chat composer clears ONLY side-1 draft and passes sideRef
      draftStore.getState().setPrompt(sideRef, '/md docs/side.md')
      const offSlash = attachSlashCommands(
        { dom: { composer: () => null } },
        {
          isEnabled: () => true,
          getT3: () => ({ draftStore }),
          getThread: () => mainThread,
          onCommand: (cmd, ctx) => slashCmds.push({ cmd, ctx }),
        },
      )
      let slashPrevented = false
      for (const fn of winListeners.get('keydown') || []) {
        fn({
          key: 'Enter',
          shiftKey: false,
          altKey: false,
          metaKey: false,
          ctrlKey: false,
          isComposing: false,
          keyCode: 13,
          target: sideEditor,
          preventDefault() { slashPrevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(slashPrevented, true)
      assert.equal(slashCmds.length, 1)
      assert.deepEqual(slashCmds[0].cmd, { kind: 'open', path: 'docs/side.md', create: false })
      assert.deepEqual(slashCmds[0].ctx.targetThreadRef, sideRef)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).prompt, '')
      assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, 'Keep main draft')
      offSlash()
    } finally {
      globalThis.window = origWin
      globalThis.document = origDoc
      globalThis.Element = origElem
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('discoverT3Internals excludes worker assets and refreshes candidates when slot mount joins an incomplete in-flight scan', async () => {
    const origPerf = globalThis.performance
    const origLoc = globalThis.location
    resetDiscoveryCache()

    assert.equal(isRendererModuleCandidate('/assets/binaryPreview.worker-C4xcNrsd.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/worker-CQO5F3xf.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/docxWorker-JFQixB6U.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/ElectronManagedAuthShell-Be2geGEz.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/lazy-CZgRs7VP.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/diffRendering-DymrpUg7.js'), true)
    assert.equal(isRendererModuleCandidate('/assets/collapsible-DDFZ63O2.js'), true)

    const fakeDraftStore = {
      getState: () => ({
        addReviewComment() {},
        removeReviewComment() {},
        setPrompt() {},
        getComposerDraft() {},
      }),
      subscribe: () => () => {},
    }
    const fakeRightPanelStore = {
      getState: () => ({ openFile() {}, openBrowser() {}, byThreadKey: {} }),
      subscribe: () => () => {},
    }
    const fakeProjects = { projectAtom() {}, projectsAtom: {} }

    const resources = [
      { name: 't3code://app/assets/renamedChunkA-111.js', initiatorType: 'script', decodedBodySize: 2_500_000 },
      { name: 't3code://app/assets/binaryPreview.worker-C4xcNrsd.js', initiatorType: 'script', decodedBodySize: 200_000 },
      { name: 't3code://app/assets/otherFetch-999.js', initiatorType: 'other', decodedBodySize: 900_000 },
    ]
    globalThis.location = { href: 't3code://app/', origin: 't3code://app' }
    globalThis.performance = {
      getEntriesByType: (type) => (type === 'resource' ? resources : []),
    }

    assert.deepEqual(
      collectAssetUrls('').filter(isRendererModuleCandidate),
      ['/assets/renamedChunkA-111.js'],
    )

    const imported = []
    let releaseFirstChunk
    const firstChunkGate = new Promise((r) => { releaseFirstChunk = r })
    const importModule = async (url) => {
      imported.push(url)
      if (url === '/assets/renamedChunkA-111.js') {
        await firstChunkGate
        return { draftExport: fakeDraftStore }
      }
      if (url === '/assets/renamedChunkB-222.js') {
        return { rp: fakeRightPanelStore, proj: fakeProjects }
      }
      throw new Error('404')
    }

    try {
      // 1. Early scan starts BEFORE renamedChunkB appears in resource timing
      const p1 = discoverT3Internals({ importModule, useCache: true })
      // 2. Chunk B arrives, then slot mount joins the in-flight promise
      resources.push({ name: 't3code://app/assets/renamedChunkB-222.js', initiatorType: 'script', decodedBodySize: 1_200_000 })
      const p2 = discoverT3Internals({ importModule, useCache: true })
      assert.equal(p2, p1, 'concurrent callers share the in-flight discovery promise')
      releaseFirstChunk()

      const res = await p2
      assert.equal(res.draftStore, fakeDraftStore)
      assert.equal(res.rightPanelStore, fakeRightPanelStore)
      assert.equal(res.projectsAtoms, fakeProjects)
      assert.equal(res.diagnostics.hasDraftStore, true)
      assert.equal(res.diagnostics.hasRightPanelStore, true)
      assert.equal(res.diagnostics.hasProjectsAtoms, true)
      assert.equal(imported.some((u) => u.includes('worker') || u.includes('otherFetch')), false)
    } finally {
      resetDiscoveryCache()
      globalThis.performance = origPerf
      globalThis.location = origLoc
    }
  })

  it('Round 2 regressions: real quote popover Add/Send to side chat and post-save target deletion revalidation', async () => {
    const origWin = globalThis.window
    const origDoc = globalThis.document
    const origElem = globalThis.Element
    const origHtmlElem = globalThis.HTMLElement
    const origMo = globalThis.MutationObserver

    class FakeClassList {
      constructor(el) { this.el = el; this.set = new Set() }
      sync() { this.el._className = [...this.set].join(' ') }
      add(...cs) { for (const c of cs) if (c) this.set.add(c); this.sync() }
      remove(...cs) { for (const c of cs) this.set.delete(c); this.sync() }
      toggle(c, force) {
        const on = force === undefined ? !this.set.has(c) : !!force
        if (on) this.set.add(c)
        else this.set.delete(c)
        this.sync()
        return on
      }
      contains(c) { return this.set.has(c) }
    }
    class FakeNode {
      constructor(tag = 'div') {
        this.nodeType = 1
        this.tagName = tag.toUpperCase()
        this.children = []
        this.parentElement = null
        this.attrs = new Map()
        this.listeners = new Map()
        this.dataset = {}
        this.style = { setProperty() {}, removeProperty() {} }
        this.classList = new FakeClassList(this)
        this._className = ''
        this.textContent = ''
        this.value = ''
        this.hidden = false
        this.disabled = false
        this.title = ''
        this.type = ''
        this.onclick = null
        this.offsetWidth = 200
        this.offsetHeight = 120
        this.scrollHeight = 40
        this.clientWidth = 500
        this.clientHeight = 600
      }
      get className() { return this._className }
      set className(v) {
        this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean))
        this.classList.sync()
      }
      get isConnected() {
        let cur = this
        while (cur) {
          if (cur === docRoot) return true
          cur = cur.parentElement
        }
        return false
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)) }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null }
      removeAttribute(k) { this.attrs.delete(k) }
      addEventListener(t, fn) {
        if (!this.listeners.has(t)) this.listeners.set(t, [])
        this.listeners.get(t).push(fn)
      }
      removeEventListener(t, fn) {
        const list = this.listeners.get(t)
        if (list) this.listeners.set(t, list.filter((x) => x !== fn))
      }
      append(...nodes) {
        for (const n of nodes) {
          if (n == null || n === false) continue
          if (typeof n === 'string' || typeof n === 'number') {
            this.textContent += String(n)
            continue
          }
          if (n.parentElement) n.remove()
          n.parentElement = this
          this.children.push(n)
        }
      }
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentElement = null
        this.children = []
        this.append(...nodes)
      }
      remove() {
        if (!this.parentElement) return
        const idx = this.parentElement.children.indexOf(this)
        if (idx >= 0) this.parentElement.children.splice(idx, 1)
        this.parentElement = null
      }
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      }
      focus() {}
      click() {
        for (const fn of this.listeners.get('click') || []) fn({ target: this, preventDefault() {}, stopPropagation() {} })
        if (typeof this.onclick === 'function') this.onclick({ target: this, preventDefault() {}, stopPropagation() {} })
      }
      getBoundingClientRect() { return { left: 20, top: 20, right: 420, bottom: 520, width: 400, height: 500 } }
      querySelector(sel) {
        return this.findAll((el) => el.matches(sel))[0] ?? null
      }
      querySelectorAll(sel) {
        return this.findAll((el) => el.matches(sel))
      }
      matches(sel) {
        if (sel.startsWith('.')) return this.classList.contains(sel.slice(1))
        return this.tagName.toLowerCase() === sel.toLowerCase()
      }
      findAll(pred, out = []) {
        for (const c of this.children) {
          if (pred(c)) out.push(c)
          c.findAll(pred, out)
        }
        return out
      }
    }

    const docRoot = new FakeNode('html')
    globalThis.Element = FakeNode
    globalThis.HTMLElement = FakeNode
    globalThis.MutationObserver = undefined
    globalThis.window = { addEventListener() {}, removeEventListener() {} }
    globalThis.document = {
      documentElement: docRoot,
      body: docRoot,
      activeElement: null,
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (_ns, tag) => new FakeNode(tag),
      createTextNode: (txt) => String(txt),
      addEventListener() {},
      removeEventListener() {},
    }

    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const mainTarget = { threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, isSideChat: false, canStage: true, title: 'Main' }
      let sideAlive = true
      let sideDeleted = false
      const liveSideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        canStage: true,
        unavailableReason: null,
        title: 'Side review',
      }
      const deletedSideTarget = {
        ...liveSideTarget,
        canStage: false,
        unavailableReason: 'deleted',
        draftTarget: null,
      }

      const stageCalls = []
      let releaseWrite = null
      let docText = '# Title\n\nSelected paragraph'
      const panel = createEditorPanel({
        host: { openSettings() {} },
        transport: {
          onEvent: () => () => {},
          setWatchedPaths() {},
          writeFile: () =>
            new Promise((resolve) => {
              releaseWrite = () => resolve({ ok: true, hash: 'h2', mtimeMs: 2 })
            }),
        },
        composer: {
          stageQuote: async (args) => {
            stageCalls.push(args)
            return { ok: true, mode: args.mode, id: 'rightmd-1', isSideChat: !!args.targetThread?.isSideChat }
          },
        },
        getT3: () => null,
        getPrefs: () => ({ theme: 'light', scheme: 't3' }),
        getLang: () => 'en',
        getQuoteTarget: () => (sideAlive ? liveSideTarget : deletedSideTarget),
        getAvailableTargets: () => (sideAlive ? [mainTarget, liveSideTarget] : [mainTarget]),
        setQuoteTarget: () => true,
        t: (k) => k,
      })
      docRoot.append(panel.el)

      const fakeDoc = {
        eq: (other) => other === fakeDoc,
        textBetween: () => 'Selected paragraph',
        child: () => ({ type: { name: 'paragraph' }, textContent: 'Selected paragraph' }),
      }
      const fakeView = {
        isDestroyed: false,
        state: {
          doc: fakeDoc,
          selection: {
            from: 1,
            to: 19,
            empty: false,
            $from: { index: () => 0, parent: { type: { name: 'paragraph' }, content: { size: 18 } }, parentOffset: 0, depth: 1 },
            $to: { index: () => 0, parent: { type: { name: 'paragraph' }, content: { size: 18 } }, parentOffset: 18, depth: 1 },
          },
          tr: { setMeta() { return this } },
        },
        dispatch() {},
        focus() {},
        coordsAtPos: () => ({ left: 40, top: 60, bottom: 80 }),
      }
      panel.state.root = '/repo'
      panel.state.path = '/repo/README.md'
      panel.state.rel = 'README.md'
      panel.state.name = 'README.md'
      panel.state.savedText = docText
      panel.state.baseHash = 'h1'
      panel.state.preserver = { output: () => ({ text: docText, blocks: [{ start: 1, end: 3 }] }) }
      panel.state.crepe = {
        destroy: async () => {},
        editor: {
          ctx: { get: () => fakeView },
          action: () => 'Selected paragraph',
          destroy: async () => {},
        },
      }

      // 1. Real Add & Send buttons on side-chat target succeed without throwing ReferenceError
      panel.openQuotePopover()
      const qp1 = panel.el.querySelector('.rmd-qp')
      assert.ok(qp1)
      const addBtn1 = qp1.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('primary'))[0]
      addBtn1.click()
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(stageCalls.length, 1)
      assert.equal(stageCalls[0].mode, 'insert')
      assert.equal(stageCalls[0].targetThread.threadKey, 'e1:side-1')

      panel.openQuotePopover()
      const qp2 = panel.el.querySelector('.rmd-qp')
      const input2 = qp2.querySelector('textarea')
      input2.value = 'Tighten phrasing'
      const sendBtn2 = qp2.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtn2.click()
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(stageCalls.length, 2)
      assert.equal(stageCalls[1].mode, 'send')
      assert.equal(stageCalls[1].targetThread.threadKey, 'e1:side-1')

      // 1b. Clicking destination pill while dirty-file Save is in flight MUST NOT redirect Send to Main!
      docText = '# Title\n\nSelected paragraph (v1)'
      panel.openQuotePopover()
      const qpLock = panel.el.querySelector('.rmd-qp')
      const inputLock = qpLock.querySelector('textarea')
      inputLock.value = 'Keep side target'
      const targetPillLock = qpLock.querySelector('.rmd-qp-target')
      const sendBtnLock = qpLock.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtnLock.click()
      await new Promise((r) => setTimeout(r, 5))
      assert.equal(targetPillLock.disabled, true, 'target button should lock during in-flight save')
      targetPillLock.click()
      releaseWrite()
      releaseWrite = null
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(stageCalls.length, 3)
      assert.equal(stageCalls[2].targetThread.threadKey, 'e1:side-1', 'in-flight Send must stay on Side Chat')
      assert.equal(stageCalls[2].sourceRoot, '/repo')

      // 2. Side chat deleted WHILE dirty-file Save is in flight -> post-save revalidation blocks staging!
      docText = '# Title\n\nSelected paragraph (edited)'
      panel.openQuotePopover()
      const qp3 = panel.el.querySelector('.rmd-qp')
      const input3 = qp3.querySelector('textarea')
      input3.value = 'Review this'
      const sendBtn3 = qp3.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtn3.click()
      await new Promise((r) => setTimeout(r, 5))
      assert.equal(typeof releaseWrite, 'function', 'dirty file should pause in writeFile')
      // Delete side chat while save is paused
      sideAlive = false
      sideDeleted = true
      releaseWrite()
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(sideDeleted, true)
      assert.equal(stageCalls.length, 3, 'must NOT call stageQuote after side chat was deleted during Save')
      const errEl3 = qp3.querySelector('.rmd-qp-error')
      assert.equal(errEl3.hidden, false)
      assert.equal(errEl3.textContent, 't3.targetUnavailableDeleted')
      const targetPill3 = qp3.querySelector('.rmd-qp-target')
      assert.equal(targetPill3.classList.contains('warn'), true)

      panel.dispose()
    } finally {
      globalThis.window = origWin
      globalThis.document = origDoc
      globalThis.Element = origElem
      globalThis.HTMLElement = origHtmlElem
      globalThis.MutationObserver = origMo
    }
  })

  it('Round 2 regressions: main-chat switch during wait, replyTo mutation, pre-existing tab root lock, and 101+ open tab retention', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    try {
      // A. Switching main chat during two-frame wait MUST NOT submit the newly mounted main chat's unrelated draft
      const mainA = { environmentId: 'e1', threadId: 'main-a' }
      const mainB = { environmentId: 'e1', threadId: 'main-b' }
      let activeMain = { threadKey: 'e1:main-a', ref: mainA, draftTarget: mainA }
      let submitA = 0
      let submitB = 0
      const formA = { isConnected: true, requestSubmit: () => { submitA += 1 } }
      const formB = { isConnected: true, requestSubmit: () => { submitB += 1 } }
      const hostA = { isConnected: true, querySelector: () => formA, closest: () => null }
      const hostB = { isConnected: true, querySelector: () => formB, closest: () => null }
      let currentHost = hostA
      const draftStore = makeMultiThreadDraftStore({
        'e1:main-a': { prompt: '', reviewComments: [] },
        'e1:main-b': { prompt: 'Unrelated draft in chat B', reviewComments: [] },
      })
      const bridgeMain = createComposerBridge(
        { dom: { composer: () => currentHost } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => activeMain,
          t: (k) => k,
        },
      )
      const pMainSwitch = bridgeMain.stageQuote({
        absPath: '/repo/a.md',
        rel: 'a.md',
        text: 'Passage',
        prompt: 'Fix',
        lines: '1',
        mode: 'send',
      })
      // Switch to mainB before the two-frame wait completes
      activeMain = { threadKey: 'e1:main-b', ref: mainB, draftTarget: mainB }
      formA.isConnected = false
      currentHost = hostB
      const rMainSwitch = await pMainSwitch
      assert.equal(rMainSwitch.mode, 'staged-no-form')
      assert.equal(submitA, 0)
      assert.equal(submitB, 0)

      // B. replyTo context present before send OR added while side composer mounts blocks auto-submit
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      let sideSubmitCount = 0
      let sideMounted = false
      const sideForm = { isConnected: true, requestSubmit: () => { sideSubmitCount += 1 } }
      const sideEditor = { isConnected: true }
      const sideHost = {
        isConnected: true,
        querySelector: (sel) => (sel.includes('form') ? sideForm : sel.includes('composer-editor') ? sideEditor : null),
        closest: () => null,
      }
      const sidePane = {
        getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
        querySelector: (sel) => (sel.includes('composer-host') ? sideHost : sideForm),
        contains: () => true,
      }
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' && sideMounted ? [sidePane] : []),
      }
      const rpStore = makeMockRightPanelStore({
        mainKey: 'e1:main-a',
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const origAct = rpStore.getState().activateSurface
      rpStore.setState({
        activateSurface(panelRef, surfaceId) {
          origAct(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              draftStore.drafts.set('e1:side-1', { ...cur, replyTo: { kind: 'reply', messageId: 'm-99' } })
              sideMounted = true
            }, 5)
          }
        },
      })
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [], replyTo: null })
      const sideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        parentRef: mainA,
        parentThreadKey: 'e1:main-a',
        sideSurfaceId: 'thread:side-1',
      }
      const bridgeSide = createComposerBridge(
        { dom: { composer: () => hostA } },
        {
          getT3: () => ({ draftStore, rightPanelStore: rpStore }),
          getThread: () => ({ threadKey: 'e1:main-a', ref: mainA, draftTarget: mainA }),
          getQuoteTarget: () => sideTarget,
          t: (k) => k,
        },
      )
      const rReplyDuringWait = await bridgeSide.stageQuote({
        absPath: '/repo/a.md',
        rel: 'a.md',
        text: 'Side quote',
        prompt: 'Polish',
        lines: '2',
        mode: 'send',
      })
      assert.equal(rReplyDuringWait.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 0)

      // Existing replyTo before staging also refuses auto-submit
      const rExistingReply = await bridgeSide.stageQuote({
        absPath: '/repo/a.md',
        rel: 'a.md',
        text: 'Side quote 2',
        prompt: 'Polish 2',
        lines: '3',
        mode: 'send',
      })
      assert.equal(rExistingReply.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 0)

      // C. Pre-existing open file tab before extension init keeps /repo root when quote target switches to cross-worktree side chat
      const fakeContainer = { children: [], classList: { add() {}, remove() {} }, append() {}, querySelector: () => null }
      const fakePanel = { closest: () => null, querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null) }
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [fakePanel] : []),
      }
      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side WT', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const preExistingStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [
          { id: 'file:index.md', kind: 'file', relativePath: 'index.md', revealRequestId: 1 },
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
        ],
      })
      const openedInEditor = []
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore: preExistingStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()
      assert.deepEqual(openedInEditor, [{ root: '/repo', absPath: '/repo/index.md' }])
      assert.equal(overlay.setQuoteTarget(sideRef), true)
      overlay.sync()
      assert.equal(openedInEditor.length, 1, 'switching quote target on a pre-existing tab must NEVER reload from side worktree')
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      // D. Opening 105 side-origin file tabs MUST NOT evict the oldest still-open tab when side chat closes
      for (let i = 1; i <= 105; i += 1) {
        preExistingStore.getState().openFile(sideRef, `docs/tab-${i}.md`)
      }
      preExistingStore.getState().closeSurface(mainRef, 'thread:side-1')
      preExistingStore.getState().activateSurface(mainRef, 'file:docs/tab-1.md')
      overlay.sync()
      const oldestTarget = overlay.getQuoteTarget()
      assert.equal(oldestTarget.isSideChat, true)
      assert.equal(oldestTarget.threadKey, 'e1:side-1')
      assert.equal(oldestTarget.canStage, false)
      assert.equal(oldestTarget.unavailableReason, 'closed')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('Round 3 regressions: stale side form blocked on close/delete/read-only during wait, and Locate preserves sourceRoot', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    let sideSubmitCount = 0
    const sideForm = { isConnected: true, requestSubmit: () => { sideSubmitCount += 1 } }
    const sideEditor = { isConnected: true }
    const sideHost = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? sideForm : sel.includes('composer-editor') ? sideEditor : null),
      closest: () => null,
    }
    const sidePane = {
      getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      querySelector: (sel) => (sel.includes('composer-host') ? sideHost : sideForm),
      contains: () => true,
    }
    const fakeContainer = { children: [], classList: { add() {}, remove() {} }, append() {}, querySelector: () => null }
    const fakePanel = { closest: () => null, querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null) }
    globalThis.document = {
      querySelectorAll: (sel) => {
        if (sel === '[data-side-chat-pane]') return [sidePane]
        if (sel === '[data-workspace-area="panel"]') return [fakePanel]
        return []
      },
    }

    try {
      // 1. Stale side-chat form still mounted in DOM MUST NOT submit if side chat closes (including deleting parent panel entry), deletes, or becomes read-only during wait
      for (const modeCase of ['closed', 'panel-deleted', 'deleted', 'read-only']) {
        const shells = {
          'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
          'e1:side-1': { title: 'Side 1', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        }
        const host = makeMockHost(shells)
        const draftStore = makeMultiThreadDraftStore({ 'e1:side-1': { prompt: '', reviewComments: [] } })
        const rpStore = makeMockRightPanelStore({
          mainKey: 'e1:main',
          initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
        })
        const sideTarget = {
          threadKey: 'e1:side-1',
          environmentId: 'e1',
          threadId: 'side-1',
          ref: sideRef,
          draftTarget: sideRef,
          isSideChat: true,
          canStage: true,
          parentRef: mainRef,
          parentThreadKey: 'e1:main',
          sideSurfaceId: 'thread:side-1',
          cwd: '/worktrees/side',
        }
        const bridge = createComposerBridge(
          { ...host, dom: { composer: () => null } },
          {
            getT3: () => ({ draftStore, rightPanelStore: rpStore }),
            getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, cwd: '/repo' }),
            getQuoteTarget: () => sideTarget,
            t: (k) => k,
          },
        )
        const pending = bridge.stageQuote({
          absPath: '/worktrees/side/nested/doc.md',
          rel: 'nested/doc.md',
          sourceRoot: '/worktrees/side',
          text: 'Text',
          prompt: 'Send now',
          lines: '4',
          mode: 'send',
        })
        if (modeCase === 'closed') {
          rpStore.getState().closeSurface(mainRef, 'thread:side-1')
        } else if (modeCase === 'panel-deleted') {
          rpStore.setState({ byThreadKey: {} })
        } else if (modeCase === 'deleted') {
          shells['e1:side-1'] = { ...shells['e1:side-1'], deletedAt: '2026-12-09T00:00:00Z' }
        } else {
          shells['e1:side-1'] = { ...shells['e1:side-1'], lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider' }
        }
        const res = await pending
        assert.equal(res.ok, false, `expected blocked send for ${modeCase}`)
        assert.equal(res.mode, 'target-unavailable')
        assert.equal(res.reason, modeCase === 'panel-deleted' ? 'closed' : modeCase)
        assert.equal(sideSubmitCount, 0, `stale side form must never submit when ${modeCase}`)
      }

      // 2. Locate preserves sourceRoot when a nested side-worktree file was quoted to Main Chat
      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side WT', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const draftStore = makeMultiThreadDraftStore({ 'e1:main': { prompt: '', reviewComments: [] } })
      const rpStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const openedInEditor = []
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore: rpStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()
      const locatePayloads = []
      const bridge = createComposerBridge(
        { ...host, dom: { composer: () => null } },
        {
          getT3: () => ({ draftStore, rightPanelStore: rpStore }),
          getThread: () => mainThread,
          onLocate: (payload) => {
            locatePayloads.push(payload)
            overlay.openInRightPanel(payload.absPath, {
              text: payload.text,
              lines: payload.lines,
              targetThreadRef: payload.targetThreadRef,
              sourceRoot: payload.sourceRoot || mainThread.cwd,
            })
          },
          t: (k) => k,
        },
      )
      const staged = await bridge.stageQuote({
        absPath: '/worktrees/side/nested/doc.md',
        rel: 'nested/doc.md',
        sourceRoot: '/worktrees/side',
        text: 'Nested text',
        prompt: 'Check',
        lines: '9',
        mode: 'insert',
        targetThread: { ...mainThread, isSideChat: false, canStage: true },
      })
      const chip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === staged.id)
      bridge.locateChip(chip, mainRef)
      overlay.sync()
      assert.equal(locatePayloads.length, 1)
      assert.equal(locatePayloads[0].sourceRoot, '/worktrees/side')
      assert.deepEqual(openedInEditor.at(-1), {
        root: '/worktrees/side',
        absPath: '/worktrees/side/nested/doc.md',
      })

      // 3. Round 4 regression: worktree nested INSIDE main checkout (/repo/.worktrees/side) NEVER duplicates .worktrees/side
      const stagedNested = await bridge.stageQuote({
        absPath: '/repo/.worktrees/side/nested/plan.md',
        rel: 'nested/plan.md',
        sourceRoot: '/repo/.worktrees/side',
        text: 'Nested WT text',
        prompt: 'Inspect nested WT',
        lines: '12',
        mode: 'insert',
        targetThread: { ...mainThread, isSideChat: false, canStage: true },
      })
      const nestedChip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === stagedNested.id)
      assert.equal(nestedChip.filePath, '/repo/.worktrees/side/nested/plan.md')
      bridge.locateChip(nestedChip, mainRef)
      overlay.sync()
      assert.equal(rpStore.openedCalls.at(-1).relativePath, '/repo/.worktrees/side/nested/plan.md')
      assert.deepEqual(openedInEditor.at(-1), {
        root: '/repo/.worktrees/side',
        absPath: '/repo/.worktrees/side/nested/plan.md',
      })
      overlay.dispose()

      // 4. Round 5 regressions:
      //    (a) native side-chat open of relative `.worktrees/side/nested/app.md` resolves against side worktree (NOT /repo)
      //    (b) after closing side tab & reactivating overlay, persisted main-chat Locate preserves saved `/repo/.worktrees/side` root
      const origSS = globalThis.sessionStorage
      const ssStore = new Map()
      globalThis.sessionStorage = {
        getItem: (k) => (ssStore.has(k) ? ssStore.get(k) : null),
        setItem: (k, v) => ssStore.set(k, String(v)),
        removeItem: (k) => ssStore.delete(k),
      }
      try {
        const nestedHost = makeMockHost({
          'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
          'e1:side-1': { title: 'Nested WT', worktreePath: '/repo/.worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        })
        const nestedStore = makeMockRightPanelStore({
          mainKey: 'e1:main',
          sideRedirects: { 'e1:side-1': 'e1:main' },
          initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
        })
        const openedR5 = []
        const mkOverlay = () =>
          createOverlayManager({
            host: nestedHost,
            editorPanel: {
              el: { parentElement: null, remove() {} },
              state: { loading: false },
              openFile: async (root, absPath) => {
                openedR5.push({ root, absPath })
                return true
              },
              locate() {},
              flushSave: async () => {},
              clearWatch() {},
            },
            getT3: () => ({ rightPanelStore: nestedStore }),
            getThread: () => mainThread,
            t: (k) => k,
          })

        const ov1 = mkOverlay()
        ov1.start()
        // (a) Side chat opens its own relative path `.worktrees/side/nested/app.md`
        nestedStore.getState().openFile(sideRef, '.worktrees/side/nested/app.md')
        ov1.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/.worktrees/side/nested/app.md',
        })

        // (b) Open nested/plan.md from side-1, close side-1, reactivate overlay, then locate from persisted main quote
        nestedStore.getState().openFile(sideRef, 'nested/plan.md')
        ov1.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/plan.md',
        })
        nestedStore.getState().closeSurface(mainRef, 'thread:side-1')
        ov1.sync()
        ov1.dispose()

        const ov2 = mkOverlay()
        ov2.start()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/plan.md',
        })
        // Persisted main-chat Locate falls back to sourceRoot '/repo' (inferred) when side tab is closed -> MUST preserve '/repo/.worktrees/side'
        ov2.openInRightPanel('/repo/.worktrees/side/nested/plan.md', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo',
          sourceRootInferred: true,
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/plan.md',
        })

        // Round 6 regression: explicit recorded sourceRoot '/repo' MUST NOT be overridden by an unrelated deeper saved tab root
        ov2.openInRightPanel('/repo/.worktrees/side/deep/other.md', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo/.worktrees/side/deep',
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side/deep',
          absPath: '/repo/.worktrees/side/deep/other.md',
        })
        ov2.openInRightPanel('/repo/.worktrees/side/deep/from-main.md', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo',
          sourceRootInferred: false,
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo',
          absPath: '/repo/.worktrees/side/deep/from-main.md',
        })
        ov2.dispose()
      } finally {
        globalThis.sessionStorage = origSS
      }
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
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
