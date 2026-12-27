#!/usr/bin/env node
// End-to-end smoke test: starts a throwaway bridge, opens the real editor in headless
// Chrome over the DevTools protocol, and checks what the unit tests cannot see: that the
// page is wired up, and what real mouse and keyboard input does in it. Not part of CI,
// since it needs a Chrome install.
//
//   npm run smoke
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX, PRODUCT_SLUG } from '../server/product.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHROME =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((p) => existsSync(p))
if (!CHROME) {
  console.error('smoke: Chrome not found. Set CHROME_PATH to the executable.')
  process.exit(1)
}

const FILES = {
  'notes.md': '# Notes\n\nFirst paragraph.\n\n## Section\n\nSecond paragraph here.\n',
  'other.md': '# Other\n\nAnother file.\n',
  'legacy.md': Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]), // Latin-1, not UTF-8
  'quotes.md': '---\na: 1\n---\n# H\n\nIntro\n\n```js\nl1\nl2\n```\n\n- item\n\n  ```js\n  n1\n  n2\n  ```\n\n| Name | State |\n| ---- | ----- |\n| Al | Active |\n| Bo | Pending |\n'.replace(/\n/g, '\r\n'),
  'table.md':
    '# Table\n\n| Role<br>Sub | Owner | Description |\n| :--- | :--- | :--- |\n| Lead | tail<br> | Long text with https://example.com/very/long/unbreakable/url/segment |\n| QA | right | Verifies locate and resize |\n',
  'details.md':
    '# Toggles\n\n<details> <summary>First one</summary>\n\nHidden words.\n\n</details>\n\n<details open>\n<summary>Open one</summary>\n\n<details>\n<summary>Nested</summary>\n\nDeep passage here.\n\n</details>\n\n</details>\n\nBetween.\n\n<details><summary>Code inside</summary>\n\n```js\nfirst()\nlast()\n```\n\n</details>\n\n<details><summary>Table inside</summary>\n\n| Key | Value |\n| --- | --- |\n| one | Table words |\n\n</details>\n\nLast line.\n',
  'outline-links.md':
    '# 通用篇大纲\n\n| 讲次 | 题目 | 主要内容 |\n| --- | --- | --- |\n| 开场 | [没人通知你的那次提拔](通用篇/00-没人通知你的那次提拔.md#背景) | 相对路径跳转与复制完整路径 |\n| 1 | [缺失文件](通用篇/99-不存在.md) | 缺失文件提示 |\n\n跳到[隐藏章节](#折叠内标题)。\n\n<details><summary>展开</summary>\n\n## 折叠内标题\n\n正文内容。\n\n</details>\n',
  '通用篇/00-没人通知你的那次提拔.md':
    '# 没人通知你的那次提拔\n\n引言。\n\n## 背景\n\n用了两年为什么还不放心。\n',
}

// What the checks use inside the page.
const IN_PAGE = `window.T = {
  get view() { return __mir.app.crepe.editor.action((ctx) => ctx.get('editorView')) },
  text: () => __mir.app.preserver.output(T.view.state.doc).text,
  pos(text) { let at = -1; T.view.state.doc.descendants((n, p) => { if (at < 0 && n.isText && n.text.includes(text)) at = p + n.text.indexOf(text) }); return at },
  select(from, to = from) { const { state } = T.view; T.view.focus(); T.view.dispatch(state.tr.setSelection(state.selection.constructor.create(state.doc, from, to))) },
  center(el) { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 } },
  table: () => [...document.querySelectorAll('#editor .ProseMirror table.children')].find((t) => !t.closest('.drag-preview')),
  widths: () => [...T.table().querySelectorAll('tbody tr:first-child > *')].map((c) => Math.round(c.getBoundingClientRect().width)),
  toggles: () => [...document.querySelectorAll('#editor .ProseMirror .rmd-details')],
  toggle: (title) => T.toggles().find((d) => d.querySelector('.rmd-details-title').textContent.startsWith(title)),
  open: () => T.toggles().filter((d) => d.dataset.open === 'true').map((d) => d.querySelector('.rmd-details-title').textContent),
  flash: () => ['.rmd-cm-flash', '.mir-flash', '.mir-flash-block'].map((c) => document.querySelector('#editor ' + c)).find(Boolean),
  // Locates from below the fold, so the passage has to be scrolled to.
  locateFar(text) { document.querySelector('#editor').style.marginTop = '3000px'; document.querySelector('#scroller').scrollTop = 0; __mir.locate(text, '') },
  flashed(text) { const r = T.flash()?.getBoundingClientRect(); return T.flash()?.textContent === text && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight },
}; 0`

async function openPage(profile) {
  // Chrome picks a free port and writes it here.
  const portFile = path.join(profile, 'DevToolsActivePort')
  let targets
  for (const end = Date.now() + 15_000; !targets?.length; await sleep(50)) {
    if (Date.now() > end) throw new Error('no DevTools target')
    const [port] = (await fs.readFile(portFile, 'utf8').catch(() => '')).split('\n')
    if (port) targets = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json(), () => [])).filter((t) => t.type === 'page')
  }
  const ws = new WebSocket(targets[0].webSocketDebuggerUrl)
  await once(ws, 'open')
  const pending = new Map()
  const errors = []
  ws.onmessage = ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data)
    if (id) {
      const { resolve, reject } = pending.get(id)
      pending.delete(id)
      error ? reject(new Error(error.message)) : resolve(result)
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') errors.push(params.args.map((a) => a.value ?? a.description).join(' '))
    else if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
  }
  let last = 0
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++last, { resolve, reject })
      ws.send(JSON.stringify({ id: last, method, params }))
    })
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
    return r.result.value
  }
  // The expression's value as soon as it is truthy; fails when it never is.
  const waitFor = async (expression, ms = 4000) => {
    const value = await evaluate(`new Promise((done) => {
      const end = Date.now() + ${ms}
      const look = () => { let v; try { v = (${expression}) } catch {} v || Date.now() > end ? done(v instanceof Node || v) : setTimeout(look, 20) }
      look()
    })`)
    if (!value) throw new Error(`never true: ${expression}`)
    return value
  }
  const mouse = (type, point, extra = {}) => send('Input.dispatchMouseEvent', { type, ...point, ...extra })
  const hover = async ({ x, y }) => {
    await mouse('mouseMoved', { x: x + 4, y: y + 3 })
    await mouse('mouseMoved', { x, y })
  }
  const down = (point, clickCount = 1) => mouse('mousePressed', point, { button: 'left', buttons: 1, clickCount })
  const up = (point, clickCount = 1) => mouse('mouseReleased', point, { button: 'left', buttons: 0, clickCount })
  return {
    send, evaluate, waitFor, errors, hover, down, up,
    dragTo: (point) => mouse('mouseMoved', point, { button: 'left', buttons: 1 }),
    async click(point, clicks = 1) {
      await hover(point)
      for (let n = 1; n <= clicks; n++) {
        await down(point, n)
        await up(point, n)
      }
    },
    async press(key, keyCode, modifiers = 0) {
      const event = { key, code: key, windowsVirtualKeyCode: keyCode, modifiers }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    },
    type: (text) => send('Input.insertText', { text }),
  }
}

async function runChecks({ page, check, root, origin }) {
  const { send, evaluate, waitFor, hover, down, up, dragTo, click, press, type } = page
  const open = (name, options = '') => evaluate(`__mir.openFile(${JSON.stringify(path.join(root, name))}${options}).then(() => 0)`)
  const el = (selector) => `document.querySelector(${JSON.stringify(selector)})`

  await check('boots with the file from the address', async () => {
    await waitFor(`document.querySelector('.milkdown')?.innerText.includes('First paragraph') && __mir.save && __mir.locate`, 15_000)
  })
  await evaluate(IN_PAGE)

  await check('source, outline, files, tabs', async () => {
    await evaluate(`${el('#btn-source')}.click()`)
    await waitFor(`${el('#source')}.textContent.includes('# Notes')`)
    await evaluate(`${el('#btn-source')}.click(); ${el('#btn-outline')}.click()`)
    await waitFor(`document.querySelectorAll('.ol-item').length === 2`)
    await evaluate(`${el('#btn-outline')}.click(); ${el('#btn-files')}.click()`)
    await waitFor(el('#file-search'))
    await evaluate(`${el('dialog.modal-wrap')}.close()`)
    await open('other.md')
    await waitFor(`${el('#fname')}.textContent === 'other.md' && document.querySelectorAll('.tab').length === 2`)
  })

  await check('text size and page width', async () => {
    const look = `(() => { const p = ${el('.milkdown .ProseMirror p')}; return [getComputedStyle(p).fontSize, ${el('#editor')}.clientWidth === ${el('#scroller')}.clientWidth] })()`
    const pick = (row, n) => evaluate(`${el('.settings-pop')} || ${el('#btn-settings')}.click(); document.querySelectorAll('[aria-labelledby="set-${row}"] button')[${n}].click()`)
    await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false })
    assert.deepEqual(await evaluate(look), ['15px', false])
    await pick('size', 2)
    await pick('width', 2)
    await waitFor(`JSON.stringify(${look}) === '["17px",true]'`)
    await pick('size', 1)
    await pick('width', 0)
    await evaluate(`${el('#btn-settings')}.click()`)
    await send('Emulation.clearDeviceMetricsOverride')
  })

  await check('a file that is not UTF-8 is read-only', async () => {
    const editable = (yes) => `${el('.milkdown .ProseMirror')}.getAttribute('contenteditable') === '${yes}' && ${el('#banner')}.hidden === ${yes}`
    await open('legacy.md')
    await waitFor(editable(false))
    await open('notes.md')
    await waitFor(editable(true))
  })

  await check('locate flashes the passage', async () => {
    await evaluate(`__mir.locate('Second paragraph here.', '')`)
    assert.equal(await waitFor(`${el('.mir-flash')}?.textContent`), 'Second paragraph here.')
  })

  await check('a CRLF file stays as it is, and quotes name their own lines', async () => {
    await open('quotes.md')
    assert.equal(await evaluate(`T.text() === __mir.app.savedText && T.text().includes('\\r\\n')`), true)
    const lines = await evaluate(`[['Intro', 'l1'], ['l2', 'l2'], ['n2', 'n2'], ['Pending', 'Pending']].map(([from, to]) => {
      T.select(T.pos(from), T.pos(to) + to.length)
      dispatchEvent(new KeyboardEvent('keydown', { key: 'l', metaKey: true, ctrlKey: true }))
      const location = ${el('.qp-location')}
      location.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      return location.textContent
    })`)
    assert.deepEqual(lines, ['quotes.md:6-9', 'quotes.md:10', 'quotes.md:17', 'quotes.md:23'])
  })

  await check('<br> in a table: shown as breaks, typed with Shift and Alt+Enter, kept', async () => {
    await open('table.md')
    await waitFor(`T.table()?.querySelectorAll('br[data-type="hardbreak"]').length === 2`)
    await evaluate(`T.select(T.pos('QA') + 1, T.pos('right') + 2)`)
    await press('Enter', 13, 8)
    assert.equal(await evaluate(`T.text() === __mir.app.savedText`), true, 'a selection across cells is left alone')
    await evaluate(`T.select(T.pos('right') + 5)`)
    await press('Enter', 13, 8)
    await type('two, much wider than before')
    await press('Enter', 13, 1)
    await type('three')
    const text = await evaluate(`T.text()`)
    for (const want of ['right<br>two, much wider than before<br>three', 'Role<br>Sub', 'tail<br>']) assert.ok(text.includes(want), text)
    await evaluate(`__mir.save()`)
  })

  await check('dragging a column divider: widths only, Escape cancels, locate keeps them, double-click resets', async () => {
    const divider = async () => {
      const at = await evaluate(`(() => { const r = T.table().querySelector('tbody tr:first-child > *').getBoundingClientRect(); return { x: r.right, y: r.top + r.height / 2 + 8 } })()`)
      await hover(at)
      return waitFor(`(() => { const h = ${el('.milkdown-table-block [data-role="y-line-drag-handle"]')}; const r = h.getBoundingClientRect(); return h.dataset.show === 'true' && h.dataset.rmdResize === 'true' && Math.abs(r.left - ${at.x}) < 6 && { x: r.left + r.width / 2, y: r.top + Math.max(24, r.height / 2) } })()`)
    }
    const widths = () => evaluate(`T.widths()`)
    const near = (want) => `T.widths().every((w, i) => Math.abs(w - ${JSON.stringify(want)}[i]) <= 3)`
    const start = await widths()
    const before = await evaluate(`T.text()`)
    let at = await divider()
    await down(at)
    await dragTo({ x: at.x + 50, y: at.y })
    await dragTo({ x: at.x + 100, y: at.y })
    await up({ x: at.x + 100, y: at.y })
    const dragged = [start[0] + 100, start[1] - 100, start[2]]
    await waitFor(near(dragged)).catch(async () => assert.deepEqual(await widths(), dragged))
    assert.deepEqual(await evaluate(`[T.text(), __mir.app.dirty]`), [before, false], 'the file does not change')

    at = await divider()
    await down(at)
    await dragTo({ x: at.x - 60, y: at.y })
    await waitFor(`!(${near(dragged)})`)
    await press('Escape', 27)
    await up({ x: at.x - 60, y: at.y })
    await waitFor(near(dragged))
    await evaluate(`T.locateFar('Verifies locate and resize')`)
    await waitFor(`T.flashed('Verifies locate and resize')`)
    assert.equal(await evaluate(near(dragged)), true)

    await click(await divider(), 2)
    await waitFor(`${near(start)} && !T.table().querySelector('colgroup')`)
  })

  await check('toggles: the chevron opens and closes, and leaves the file alone', async () => {
    await open('details.md')
    await waitFor(`T.toggles().length === 5`)
    assert.deepEqual(await evaluate(`T.open()`), ['Open one'])
    assert.equal(await evaluate(`T.toggle('First').querySelector('.rmd-details-content').getClientRects().length`), 0)
    await evaluate(`window.__doc = T.view.state.doc; 0`)
    const chevron = `T.toggle('First').querySelector('.rmd-details-toggle')`
    const at = await evaluate(`T.center(${chevron})`)
    for (const want of ['true', 'false', 'true']) {
      await click(at)
      await waitFor(`${chevron}.getAttribute('aria-expanded') === '${want}' && T.toggle('First').dataset.open === '${want}'`)
    }
    assert.deepEqual(await evaluate(`[T.view.state.doc === __doc, T.text() === __mir.app.savedText]`), [true, true])
  })

  const details = path.join(root, 'details.md')
  await check('toggles: an agent’s edit keeps what is open open', async () => {
    await fs.writeFile(details, FILES['details.md'].replace('Between.', 'Between, edited.'))
    await waitFor(`T.text().includes('Between, edited.')`)
    assert.deepEqual(await evaluate(`T.open()`), ['First one', 'Open one'])
  })

  await check('toggles: locate opens what hides a passage, and only that', async () => {
    await open('details.md', ', { refresh: false }')
    await waitFor(`T.open().join() === 'Open one'`)
    for (const [text, opened] of [
      ['Deep passage here.', ['Open one', 'Nested']],
      ['last()', ['Open one', 'Nested', 'Code inside']],
      ['Table words', ['Open one', 'Nested', 'Code inside', 'Table inside']],
    ]) {
      await evaluate(`T.locateFar(${JSON.stringify(text)})`)
      await waitFor(`T.flashed(${JSON.stringify(text)})`)
      assert.deepEqual(await evaluate(`T.open()`), opened)
    }
    await evaluate(`${el('#editor')}.style.marginTop = ''`)
  })

  await check('toggles: /toggle makes one, the block handle turns a paragraph into one and back', async () => {
    await evaluate(`T.select(T.pos('Between') + 'Between, edited.'.length)`)
    await press('Enter', 13)
    await type('/toggle')
    await waitFor(`document.querySelectorAll('.milkdown-slash-menu [data-index]').length === 1`)
    await press('Enter', 13)
    await waitFor(`T.view.state.selection.$from.parent.type.name === 'details_summary'`)
    await type('New one')
    await press('Enter', 13)
    await type('Its body')
    await press('Enter', 13)
    await press('Enter', 13)
    await type('Outside')
    const written = (await fs.readFile(details, 'utf8')).replace('Between, edited.\n', 'Between, edited.\n\n<details>\n<summary>New one</summary>\n\nIts body\n\n</details>\n\nOutside\n')
    assert.equal(await evaluate(`T.text()`), written)

    const block = `[...document.querySelectorAll('#editor .ProseMirror > *')].find((e) => e.textContent === 'Outside')`
    for (const [kind, done] of [['details', `T.toggle('Outside')?.dataset.open === 'true'`], ['text', `!T.toggle('Outside') && T.text() === ${JSON.stringify(written)}`]]) {
      const at = await evaluate(`T.center(${block})`)
      await hover(at)
      const item = `document.querySelectorAll('.milkdown-block-handle .operation-item')[1]`
      await waitFor(`${el('.milkdown-block-handle')}.dataset.show !== 'false' && Math.abs(${item}.getBoundingClientRect().top - ${block}.getBoundingClientRect().top) < 24`)
      await click(await evaluate(`T.center(${item})`))
      await waitFor(el(`[data-block-kind="${kind}"]`))
      await click(await evaluate(`T.center(${el(`[data-block-kind="${kind}"]`)})`))
      await waitFor(done)
    }
  })

  // Input methods write to the page directly, which only a real browser shows.
  await check('toggles: composing over a selection that ends in a summary keeps the body', async () => {
    await evaluate(`T.select(T.pos('Its body') + 8, T.pos('Code inside') + 5)`)
    await send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
    await type('你')
    await waitFor(`T.view.state.doc.textContent.includes('你inside')`)
    assert.equal(await evaluate(`T.view.state.doc.textContent.includes('last()')`), true)
  })

  await check('links: hover without focus, copy full path, open local doc + #heading, and same-doc anchor', async () => {
    const outlinePath = path.join(root, 'outline-links.md')
    const targetPath = path.join(root, '通用篇/00-没人通知你的那次提拔.md')
    const btnCenter = (sel) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    await evaluate(`__mir.openFile(${JSON.stringify(outlinePath)})`)
    await waitFor(`__mir.app.path === ${JSON.stringify(outlinePath)} && document.querySelector('#editor .ProseMirror a')`)

    // Blur editor on purpose — tooltip must still show on hover!
    await evaluate(`document.activeElement?.blur?.(); window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (s) => { window.__copied = s } } })`)
    const linkCenter = await evaluate(`T.center([...document.querySelectorAll('#editor .ProseMirror a')].find((a) => a.textContent.includes('没人通知你的那次提拔')))`)
    await hover(linkCenter)
    await waitFor(`document.querySelector('.rmd-link-preview-host')?.dataset.show === 'true'`)
    assert.equal(await evaluate(`Boolean(document.querySelector('.rmd-link-reveal') && !document.querySelector('.rmd-link-reveal').hidden)`), true)

    // Copy button copies resolved full absolute path
    await click(await btnCenter('.rmd-link-copy'))
    await waitFor(`window.__copied === ${JSON.stringify(targetPath)}`)

    // Missing file link shows error toast without leaving the document
    const missingCenter = await evaluate(`T.center([...document.querySelectorAll('#editor .ProseMirror a')].find((a) => a.textContent.includes('缺失文件')))`)
    await hover(missingCenter)
    await waitFor(`document.querySelector('.rmd-link-label')?.textContent.includes('99-不存在.md')`)
    await click(await btnCenter('.rmd-link-open'))
    await waitFor(`document.querySelector('.toast.err') && __mir.app.path === ${JSON.stringify(outlinePath)}`)

    // Same-doc #heading anchor opens collapsed toggle and flashes heading
    const anchorCenter = await evaluate(`T.center([...document.querySelectorAll('#editor .ProseMirror a')].find((a) => a.textContent.includes('隐藏章节')))`)
    await hover(anchorCenter)
    await waitFor(`document.querySelector('.rmd-link-label')?.textContent === '#折叠内标题'`)
    await click(await btnCenter('.rmd-link-open'))
    await waitFor(`T.toggle('展开')?.dataset.open === 'true' && T.flash()?.textContent === '折叠内标题'`)

    // Clicking local file link in tooltip opens the target file and jumps to #背景
    const linkCenter2 = await evaluate(`T.center([...document.querySelectorAll('#editor .ProseMirror a')].find((a) => a.textContent.includes('没人通知你的那次提拔')))`)
    await hover(linkCenter2)
    await waitFor(`document.querySelector('.rmd-link-label')?.textContent.includes('00-没人通知你的那次提拔.md')`)
    await click(await btnCenter('.rmd-link-open'))
    await waitFor(`__mir.app.path === ${JSON.stringify(targetPath)} && T.flash()?.textContent === '背景'`)
  })

  await check('the address lets another browser in', async () => {
    const res = await fetch(await waitFor(`new URL(location.href).searchParams.get('t') && location.href`), { redirect: 'manual' })
    assert.equal(res.status, 302)
    const cookie = res.headers.getSetCookie()[0].split(';')[0]
    assert.equal((await fetch(`${origin}/api/state`, { headers: { cookie } })).status, 200)
  })
}

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `${PRODUCT_SLUG}-smoke-`)))
const root = path.join(temp, 'root')
const profile = path.join(temp, 'chrome')
for (const [name, text] of Object.entries(FILES)) {
  const full = path.join(root, name)
  await fs.mkdir(path.dirname(full), { recursive: true })
  await fs.writeFile(full, text)
}
const port = await freePort()
const token = 'smoke-' + Math.random().toString(36).slice(2)
const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
  cwd: REPO,
  env: { ...process.env, HOME: root, [BRIDGE_ENV.port]: String(port), [BRIDGE_ENV.root]: root, [BRIDGE_ENV.token]: token },
  stdio: ['ignore', 'pipe', 'inherit'],
})
const chrome = spawn(
  CHROME,
  [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--use-mock-keychain', // Keep test cookies out of the system keychain on macOS.
    '--disable-gpu', 'about:blank',
  ],
  { stdio: 'ignore' },
)

const failed = []
async function check(name, run) {
  try {
    await run()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed.push(name)
    console.log(`FAIL ${name}\n     ${String(error.message).replaceAll('\n', '\n     ')}`)
  }
}

try {
  const [ready] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit').then(([code]) => [`server exited ${code}`])])
  assert.match(String(ready), new RegExp(`${BRIDGE_ENV_PREFIX}_READY`))
  const page = await openPage(profile)
  const origin = `http://localhost:${port}`
  await page.send('Runtime.enable')
  await page.send('Page.enable')
  // Scrolling jumps instead of gliding, so nothing waits for it.
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.send('Page.navigate', { url: `${origin}/?t=${token}&file=${path.join(root, 'notes.md')}` })
  await runChecks({ page, check, root, origin })
  await check('no errors in the console', () => assert.deepEqual(page.errors, []))
} catch (error) {
  failed.push('setup')
  console.error(error.message)
} finally {
  const stopped = [chrome, server].filter((p) => p.exitCode === null).map((p) => once(p, 'exit'))
  chrome.kill()
  server.kill()
  await Promise.race([Promise.all(stopped), sleep(3000)])
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
console.log(failed.length ? `\nsmoke failed: ${failed.join('; ')}` : '\nsmoke ok')
process.exit(failed.length ? 1 : 0)
