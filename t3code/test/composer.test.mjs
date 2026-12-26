// Quotes on their way to a chat: staging and removing chips, sending, and keeping what
// belongs to a side chat out of the main one, and the other way round.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { buildReviewComment, clampUtf8, parseLineRange } from '../src/web/composer.js'
import { createEditorPanel } from '../src/web/editor-panel.js'
import { subscribeOpenFile } from '../src/web/overlay.js'
import { attachSlashCommands } from '../src/web/slash.js'
import { isComposableSideThread } from '../src/web/thread.js'
import { FakeElement, MAIN, SIDE, panelStore, setup, tick, token } from './helpers/t3-host.mjs'

const quote = (extra) => ({ absPath: '/repo/docs/plan.md', rel: 'docs/plan.md', sourceRoot: '/repo', text: 'Passage', prompt: 'Fix', lines: '4-6', mode: 'insert', ...extra })
const chip = (id, extra) => ({ id, filePath: 'docs/plan.md', rangeLabel: 'L5', startIndex: 4, endIndex: 4, diff: 'Quoted text', ...extra })
const empty = { prompt: '', reviewComments: [] }

describe('a quote chip', () => {
  it('stays within what T3’s server accepts, whatever is quoted', () => {
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    const bytes = (s) => new TextEncoder().encode(s).length
    const c = buildReviewComment({ rel: `${'docs/'.repeat(500)}a.md`, text: '中文🚀\n'.repeat(9000), heading: `## ${'Heading\nLine '.repeat(40)}`, lines: '42-50' })
    assert.match(`review-comment_${c.id}`, /^review-comment_rightmd-[a-z0-9_-]{1,100}$/i)
    assert.ok(c.filePath.length <= 2048 && c.sectionTitle.length <= 180 && !c.sectionTitle.includes('\n'))
    assert.deepEqual([c.startIndex, c.endIndex, c.rangeLabel, c.text], [41, 49, 'L42 to L50', ''])
    assert.ok(bytes(c.diff) <= 30_000 && !loneSurrogate.test(c.diff))
    for (const limit of [0, 3, 5, 11, 40]) {
      const cut = clampUtf8('🎉'.repeat(30), limit)
      assert.ok(bytes(cut) <= limit && !loneSurrogate.test(cut), `limit ${limit}`)
    }
    assert.deepEqual(['12-18', '20-10', 'bad', undefined].map((l) => Object.values(parseLineRange(l))), [[12, 18], [20, 20], [1, 1], [1, 1]])
  })

  it('is staged with its note, located by its own lines, and removed again', async (t) => {
    const located = []
    const { bridge, store } = setup(t)
    const b = bridge({ onLocate: (x) => located.push(x) })
    const { ok, mode, id } = await b.stageQuote(quote())
    assert.deepEqual([ok, mode], [true, 'insert'])
    const { prompt, reviewComments } = store.get(MAIN)
    assert.deepEqual([prompt.trim(), reviewComments[0].diff], [`${token(reviewComments[0])} Fix`, 'Passage'])
    b.locateChip(reviewComments[0])
    assert.deepEqual([located[0].absPath, located[0].lines, located[0].sourceRoot], ['/repo/docs/plan.md', '4-6', '/repo'])
    b.removeChip(id)
    assert.deepEqual(store.get(MAIN), { prompt: 'Fix', reviewComments: [] })
  })

  it('keeps its note on its own line, however many are added and whatever is typed between', async (t) => {
    const { bridge, store } = setup(t, { drafts: { 'e1:main': { prompt: 'Please fix:  ', reviewComments: [] } } })
    const b = bridge()
    for (const prompt of ['one', '', 'three']) {
      await b.stageQuote(quote({ prompt }))
      store.set(MAIN, { prompt: `${store.get(MAIN).prompt}   ` })
    }
    const [a, c, d] = store.get(MAIN).reviewComments.map(token)
    assert.deepEqual(store.get(MAIN).prompt.trimEnd().split('\n'), ['Please fix:', `${a} one`, c, `${d} three`])
  })
})

describe('sending', () => {
  it('submits a draft of our chips only, and leaves anything else in it for the person', async (t) => {
    for (const [draft, mode, submits] of [
      [empty, 'send', 1],
      [{ prompt: `${token(chip('rightmd-a'))} `, reviewComments: [chip('rightmd-a')] }, 'send', 1],
      [{ prompt: 'typing something', reviewComments: [] }, 'staged-existing-draft', 0],
      [{ prompt: '', reviewComments: [chip('righthtml-a')] }, 'staged-existing-draft', 0],
      [{ ...empty, replyTo: { messageId: 'm' } }, 'staged-existing-draft', 0],
    ]) {
      await t.test(JSON.stringify(draft).slice(0, 60), async (t) => {
        const { bridge, main } = setup(t, { drafts: { 'e1:main': draft } })
        assert.equal((await bridge().stageQuote(quote({ mode: 'send' }))).mode, mode)
        assert.equal(main.form.submits, submits)
      })
    }
  })

  it('never submits the chat the person switched to meanwhile', async (t) => {
    const env = setup(t)
    const sent = env.bridge().stageQuote(quote({ mode: 'send' }))
    const other = { environmentId: 'e1', threadId: 'other' }
    env.thread = { ...env.thread, threadKey: 'e1:other', ref: other, draftTarget: other }
    assert.equal((await sent).mode, 'staged-no-form')
    assert.equal(env.main.form.submits, 0)
  })
})

describe('a side chat', () => {
  // A quote for the side chat, with a main chat draft that must never change.
  const side = (t, options) => {
    const env = setup(t, { drafts: { 'e1:main': { prompt: 'main draft', reviewComments: [] } }, ...options })
    const target = env.sideTarget()
    env.stage = (extra) => env.bridge({ getQuoteTarget: () => target }).stageQuote(quote(extra))
    env.untouched = () => {
      assert.deepEqual(env.store.get(MAIN), { prompt: 'main draft', reviewComments: [] })
      assert.equal(env.main.form.submits, 0)
    }
    return env
  }

  it('gets its own quotes, chips and submits', async (t) => {
    const env = side(t)
    const { mode, isSideChat, id } = await env.stage()
    assert.deepEqual([mode, isSideChat, env.store.get(SIDE).reviewComments.length], ['insert', true, 1])
    env.bridge().removeChip(id, SIDE)
    assert.equal(env.store.get(SIDE).reviewComments.length, 0)
    env.untouched()

    env.store.set(SIDE, empty)
    env.sidePane.remove() // its tab is in the background: sending brings it up first
    const { activateSurface } = env.panel.getState()
    env.panel.setState({ activateSurface: (ref, surface) => (activateSurface(ref, surface), env.root.append(env.sidePane)) })
    assert.equal((await env.stage({ mode: 'send' })).mode, 'send')
    assert.deepEqual([env.side.form.submits, env.panel.activated], [1, ['thread:side-1']])
    env.untouched()
  })

  it('that changes while a send waits for it is not submitted, and the main chat never is instead', async (t) => {
    const gone = { deletedAt: '2026-12-01T00:00:00Z' }
    for (const [name, change, want] of [
      ['its form never shows up', (env) => env.sidePane.remove(), ['staged-no-form', undefined]],
      ['the person types', (env) => env.store.set(SIDE, { prompt: `${env.store.get(SIDE).prompt} more` }), ['staged-existing-draft', undefined]],
      ['the person replies to a message', (env) => env.store.set(SIDE, { replyTo: { messageId: 'm' } }), ['staged-existing-draft', undefined]],
      ['the chip is removed', (env) => env.store.set(SIDE, empty), ['removed-before-send', undefined]],
      ['it is closed', (env) => env.panel.close('thread:side-1'), ['target-unavailable', 'closed']],
      ['it is deleted', (env) => Object.assign(env.shells['e1:side-1'], gone), ['target-unavailable', 'deleted']],
      ['it turns read-only', (env) => Object.assign(env.shells['e1:side-1'], { lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider' }), ['target-unavailable', 'read-only']],
    ]) {
      await t.test(name, async (t) => {
        const env = side(t)
        const sent = env.stage({ mode: 'send' })
        change(env)
        const { mode, reason } = await sent
        assert.deepEqual([mode, reason], want)
        assert.equal(env.side.form.submits, 0)
        env.untouched()
      })
    }
  })

  it('that is closed, deleted or read-only takes nothing', async (t) => {
    const env = side(t)
    for (const unavailableReason of ['closed', 'deleted', 'read-only']) {
      const targetThread = { ...env.sideTarget(), canStage: false, draftTarget: null, unavailableReason }
      for (const mode of ['insert', 'send']) {
        const r = await env.stage({ mode, targetThread })
        assert.deepEqual([r.ok, r.mode, r.reason], [false, 'target-unavailable', unavailableReason])
      }
    }
    env.untouched()
    assert.deepEqual(env.store.get(SIDE), empty)
    assert.equal(isComposableSideThread(env.host, SIDE), true)
    env.shells['e1:side-1'].deletedAt = 'x'
    assert.equal(isComposableSideThread(env.host, SIDE), false)
  })

  it('has its own chip bar, chip clicks and /md command', (t) => {
    const env = setup(t, {
      drafts: {
        'e1:main': { prompt: 'main draft', reviewComments: [chip('rightmd-m')] },
        'e1:side-1': { prompt: '', reviewComments: [chip('rightmd-s'), chip('righthtml-s')] },
      },
    })
    const located = []
    const b = env.bridge({ onLocate: (x) => located.push([x.rel, x.text, x.lines, x.targetThreadRef]) })
    const found = (ref) => ['docs/plan.md', 'Quoted text', '5', ref]
    const bar = b.createChipBarController({ isEnabled: () => true })
    bar.start()
    env.cleanup(() => bar.dispose())
    const [mainBar, sideBar] = env.root.querySelectorAll('[data-rightmd-chip-bar]')
    assert.ok(env.sidePane.contains(sideBar) && !env.sidePane.contains(mainBar))
    const pills = sideBar.querySelectorAll('.rmd-chip-pill')
    assert.equal(pills.length, 1, 'only our own chip')
    pills[0].emit('pointerenter')
    const [remove, locate] = sideBar.querySelectorAll('.rmd-chip-btn')
    locate.click()
    assert.deepEqual(located.splice(0), [found(SIDE)])

    // Chips inside the two editors, as T3's TipTap nodes: ours, RightHTML's, and plain text.
    env.cleanup(b.attachChipClickListener())
    for (const [{ editor }, ref, id] of [[env.side, SIDE, 'rightmd-s'], [env.main, MAIN, 'rightmd-m']]) {
      const [ours, theirs] = [id, 'righthtml-s'].map(() => new FakeElement('span', { 'data-node-view-wrapper': '' }, new FakeElement('button')))
      const text = new FakeElement('span')
      editor.append(ours, theirs, text)
      const nodes = new Map([[ours, id], [theirs, 'righthtml-s']].map(([dom, id], pos) => [pos, { dom, node: { attrs: { contextId: `review-comment_${id}` }, nodeSize: 1 } }]))
      editor.editor = {
        commands: { clearContent() {} },
        view: {
          posAtDOM: (dom) => [...nodes].find(([, n]) => n.dom.contains(dom))?.[0] ?? 9,
          nodeDOM: (pos) => nodes.get(pos)?.dom,
          state: { doc: { nodeAt: (pos) => nodes.get(pos)?.node ?? null, resolve: () => ({}) } },
        },
      }
      assert.equal(env.fire('click', ours.children[0]), false, 'T3 still opens its popover')
      assert.equal(env.fire('click', ours.children[0], { altKey: true }), true)
      env.fire('click', theirs.children[0])
      env.fire('click', text)
      assert.deepEqual(located.splice(0), [found(ref), found(ref)])
    }

    remove.click()
    assert.deepEqual([SIDE, MAIN].map((ref) => env.store.get(ref).reviewComments.map((c) => c.id)), [['righthtml-s'], ['rightmd-m']])

    const commands = []
    env.cleanup(attachSlashCommands(env.host, { isEnabled: () => true, getT3: () => ({ draftStore: env.store }), getThread: () => env.thread, onCommand: (cmd, ctx) => commands.push([cmd.path, ctx.targetThreadRef]) }))
    env.store.set(SIDE, { prompt: '/md docs/side.md' })
    assert.equal(env.fire('keydown', env.side.editor, { key: 'Enter' }), true)
    assert.equal(env.fire('keydown', env.main.editor, { key: 'Enter' }), false, 'an ordinary message is T3’s')
    assert.deepEqual([commands, env.store.get(SIDE).prompt, env.store.get(MAIN).prompt], [[['docs/side.md', SIDE]], '', 'main draft'])
  })
})

describe('the editor in T3’s right panel', () => {
  it('RightMD and RightHTML share one openFile hook, gone with the last of them', () => {
    const store = panelStore()
    const original = store.getState().openFile
    const seen = [[], []]
    const [offA, offB] = seen.map((events) => subscribeOpenFile(store, (e) => events.push([e.callerKey, e.panelKey, e.surface.id])))
    store.getState().openFile(SIDE, 'a.md')
    offA()
    store.getState().openFile(MAIN, 'b.md')
    assert.deepEqual(seen, [[['e1:side-1', 'e1:main', 'file:a.md']], [['e1:side-1', 'e1:main', 'file:a.md'], ['e1:main', 'e1:main', 'file:b.md']]])
    offB()
    assert.equal(store.getState().openFile, original)
  })

  it('quotes go to the chat that opened the file; one that is gone is named, not replaced by the main chat', (t) => {
    const env = setup(t)
    const o = env.overlay()
    const target = () => {
      const { threadKey, canStage, unavailableReason } = o.getQuoteTarget()
      return [threadKey, canStage, unavailableReason ?? null]
    }
    const { openFile, activateSurface } = env.panel.getState()
    openFile(MAIN, 'main.md')
    openFile(SIDE, 'side.md')
    assert.deepEqual(target(), ['e1:side-1', true, null])
    assert.deepEqual(o.getAvailableTargets().map((x) => x.threadKey), ['e1:main', 'e1:side-1'])
    activateSurface(MAIN, 'file:main.md')
    o.sync()
    assert.equal(target()[0], 'e1:main')
    activateSurface(MAIN, 'file:side.md')
    env.panel.close('thread:side-1')
    o.sync()
    assert.deepEqual(target(), ['e1:side-1', false, 'closed'])
    env.shells['e1:side-1'].deletedAt = '2026-12-01T00:00:00Z'
    assert.deepEqual(target(), ['e1:side-1', false, 'deleted'])
    assert.equal(o.setQuoteTarget(MAIN), true)
    assert.deepEqual(target(), ['e1:main', true, null])
  })

  it('a side chat in another worktree opens and locates files there, wherever the quote goes', async (t) => {
    const root = '/repo/.worktrees/side'
    const env = setup(t, { sideRoot: root })
    const o = env.overlay()
    const last = () => (o.sync(), env.opened.at(-1))
    env.panel.getState().openFile(SIDE, 'docs/link.md')
    assert.deepEqual(last(), [root, `${root}/docs/link.md`])
    o.setQuoteTarget(MAIN)
    assert.deepEqual([last(), env.opened.length], [[root, `${root}/docs/link.md`], 1], 'a new destination does not reload the file')
    o.openInRightPanel('docs/plan.md', { targetThreadRef: SIDE })
    assert.deepEqual(last(), [root, `${root}/docs/plan.md`])

    const b = env.bridge({ onLocate: (p) => o.openInRightPanel(p.absPath, p) })
    await b.stageQuote(quote({ absPath: `${root}/docs/quoted.md`, sourceRoot: root, targetThread: { ...env.thread, isSideChat: false, canStage: true } }))
    const [c] = env.store.get(MAIN).reviewComments
    assert.equal(c.filePath, `${root}/docs/quoted.md`, 'the main chat gets the full path')
    b.locateChip(c, MAIN)
    assert.deepEqual(last(), [root, `${root}/docs/quoted.md`])
  })

  it('locating in the file already open goes to the passage once, not to its line', async (t) => {
    const env = setup(t, { surfaces: [{ id: 'file:docs/plan.md', kind: 'file', relativePath: 'docs/plan.md', revealRequestId: 0 }] })
    const o = env.overlay()
    await tick(20)
    assert.deepEqual(env.located, [])
    o.openInRightPanel('/repo/docs/plan.md', { text: 'quoted_field', lines: '12-15' })
    await tick(20)
    o.sync()
    await tick(20)
    assert.equal(env.panel.opened.at(-1).revealLine, 12, 'T3 takes a number')
    assert.deepEqual(env.located, [['quoted_field', '12-15']])
  })

  it('the quote popover adds and sends to the chat it named when clicked, once the file is saved', async (t) => {
    const env = setup(t)
    const staged = []
    let target = env.sideTarget()
    let releaseSave
    let text = '# Title\n\nSelected paragraph'
    const panel = createEditorPanel({
      host: { openSettings() {} },
      transport: { onEvent: () => () => {}, setWatchedPaths() {}, writeFile: () => new Promise((resolve) => (releaseSave = () => resolve({ ok: true, hash: 'h2', mtimeMs: 2 }))) },
      composer: { stageQuote: async (q) => (staged.push([q.mode, q.prompt, q.targetThread.threadKey]), { ok: true, mode: q.mode, id: 'rightmd-1' }) },
      getT3: () => null,
      getPrefs: () => ({ theme: 'light', scheme: 't3' }),
      getLang: () => 'en',
      getQuoteTarget: () => target,
      getAvailableTargets: () => [{ ...env.thread, isSideChat: false, canStage: true }, target],
      setQuoteTarget: () => true,
      t: (k) => k,
    })
    env.cleanup(() => panel.dispose())
    env.root.append(panel.el)
    const parent = { type: { name: 'paragraph' }, content: { size: 18 } }
    const doc = { eq: (other) => other === doc, textBetween: () => 'Selected paragraph', child: () => ({ type: parent.type, textContent: 'Selected paragraph' }) }
    const end = (parentOffset) => ({ index: () => 0, parent, parentOffset, depth: 1 })
    const view = {
      state: { doc, selection: { from: 1, to: 19, empty: false, $from: end(0), $to: end(18) }, tr: { setMeta() { return this } } },
      dispatch() {}, focus() {}, coordsAtPos: () => ({ left: 40, top: 60, bottom: 80 }),
    }
    Object.assign(panel.state, {
      root: '/repo', path: '/repo/README.md', rel: 'README.md', name: 'README.md', savedText: text, baseHash: 'h1',
      preserver: { output: () => ({ text, blocks: [{ start: 1, end: 3 }] }) },
      crepe: { destroy: async () => {}, editor: { ctx: { get: () => view }, action: () => 'Selected paragraph', destroy: async () => {} } },
    })
    const popover = (note, button) => {
      panel.openQuotePopover()
      const pop = panel.el.querySelector('.rmd-qp')
      pop.querySelector('textarea').value = note
      pop.querySelectorAll('button').find(button).click()
      return pop
    }
    const add = (b) => b.classList.contains('primary')
    const send = (b) => b.classList.contains('ghost') && b.textContent.includes('quote.send')

    popover('add it', add)
    await tick(10)
    popover('send it', send)
    await tick(10)
    assert.deepEqual(staged.splice(0), [['insert', 'add it', 'e1:side-1'], ['send', 'send it', 'e1:side-1']])

    text += ' edited'
    const locked = popover('after saving', send)
    await tick(5)
    assert.equal(locked.querySelector('.rmd-qp-target').disabled, true, 'the destination is fixed while saving')
    assert.deepEqual(staged, [])
    releaseSave()
    await tick(10)
    assert.deepEqual(staged.splice(0), [['send', 'after saving', 'e1:side-1']])

    text += ' again'
    const refused = popover('too late', send)
    await tick(5)
    target = { ...target, canStage: false, draftTarget: null, unavailableReason: 'deleted' }
    releaseSave()
    await tick(10)
    assert.deepEqual(staged, [], 'nothing goes to a chat deleted meanwhile')
    assert.equal(refused.querySelector('.rmd-qp-error').textContent, 't3.targetUnavailableDeleted')
  })
})
