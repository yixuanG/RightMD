#!/usr/bin/env node
// Reproducible demo GIF recorder for RightMD.
//
// Starts a throwaway local bridge on an ephemeral port (4530-4588, never the
// editor's own 4517) with a temporary HOME, launches headless Chrome over the
// DevTools protocol in light mode, drives the real editor UI through the core
// workflow (edit by hand -> select + ⌘L + one instruction -> the agent's edit
// syncs live -> md_locate's jump-back flash), and encodes docs/demo.gif with ffmpeg.
//
// One browser page only: the chat app beside it (the chip in the prompt box, its
// hover card) is not in the picture, and is not faked. The agent's side is played
// by this script through the bridge's own API: it takes the quote as the mod would
// and writes the file as the agent would.
//
// The waits look at state (the file on disk, the quote queue, element classes),
// not at interface text, so a reworded string does not break the recording.
//
// Usage:
//   node scripts/record-demo.mjs [--lang en|zh] [--out <file.gif>]
//
// Requirements:
//   - Built web UI in web/dist (`npm run build`)
//   - Google Chrome / Chromium (override with CHROME_PATH)
//   - ffmpeg with palettegen/paletteuse (override with FFMPEG_PATH)
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER, PRODUCT_SLUG } from '../server/product.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST_INDEX = path.join(REPO, 'web/dist/index.html')
const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const LANG = option('--lang', 'en') === 'zh' ? 'zh' : 'en'
const OUTPUT = path.resolve(option('--out', path.join(REPO, 'docs/demo.gif')))

const CAPTIONS = {
  en: [
    'Edit Markdown by hand, it autosaves',
    'Select, ⌘L, one instruction for the agent',
    "The agent's edit shows up live",
    'Jump back to what changed',
  ],
  zh: ['所见即所得，直接改，自动保存', '选中按 ⌘L，写一句要求交给 Agent', 'Agent 的改动实时同步', '改完自动跳回高亮'],
}[LANG]
const END_CARD = {
  en: ['RightMD', 'Point straight. Edit straight.', '100% local · MIT · github.com/yixuanG/rightmd'],
  zh: ['直改 · RightMD', '用户直给，AI 直改', '100% 本地 · MIT · github.com/yixuanG/rightmd'],
}[LANG]

const CHROME =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((p) => existsSync(p))

const FFMPEG =
  process.env.FFMPEG_PATH ||
  ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p)) ||
  'ffmpeg'

const VIEWPORT = { width: 1280, height: 800 }
const GIF_WIDTH = 1120
const FPS = 12
const FRAME_MS = 1000 / FPS

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function die(message) {
  console.error(`record-demo: ${message}`)
  process.exit(1)
}

if (!existsSync(DIST_INDEX)) die('web/dist is missing. Run `npm run build` first.')
if (!CHROME) die('Chrome not found. Set CHROME_PATH to the executable.')

const INITIAL_DOC = `# Webhook Delivery Rollout Plan

## Overview

Background workers deliver signed webhook payloads with exponential backoff and per-endpoint concurrency limits.

## Release Stages

| Stage | Traffic | Error Budget | Window |
| --- | --- | --- | --- |
| Canary | 5% of tenants | < 0.2% | 24 hours |
| Staged | 25% of tenants | < 0.1% | 48 hours |
| General | 100% of tenants | < 0.05% | Ongoing |

## Retry Policy

Failed deliveries use capped exponential backoff with jitter (\`5s -> 30s -> 2m -> 10m\`) and stop after five attempts.

Responses returning \`4xx\` (except \`429\`) are marked permanent failures and archived for replay without retrying.

## Signing & Security

Each request carries an \`X-Webhook-Signature\` HMAC-SHA256 header computed over the timestamp and raw body so receivers can reject replayed payloads older than five minutes.

Rotate signing secrets with a 24-hour dual-key overlap window before revoking the previous secret.

## Rollout Checklist

- Enable circuit breakers for endpoints exceeding five consecutive delivery timeouts.
- Publish queue depth and p95 latency dashboards before expanding past the canary tier.
- Keep legacy synchronous retries enabled until staged traffic stabilizes across regions.

## Post-Launch Verification

Review delivery success rates, signature mismatch counts, and retry queue drain times across all regions for seven days after general availability.

Confirm alert routing triggers within two minutes of any threshold breach before retiring the legacy worker pool.
`

const TYPED_SENTENCE = ' Failed events route to a dead-letter queue.'
const QUOTE_INSTRUCTION = 'Tighten this and add a rollback step'
const AGENT_UPDATED_CHECKLIST = [
  '- Trip circuit breakers after 5 consecutive timeouts and alert on-call.',
  '- Gate each tier on p95 latency and error-rate budgets from canary metrics.',
  '- **Rollback:** set `webhook.async_delivery=false` to drain back to synchronous retries within 60s.',
]

function buildAgentUpdatedDoc(currentContent) {
  const before = [
    '- Enable circuit breakers for endpoints exceeding five consecutive delivery timeouts.',
    '- Publish queue depth and p95 latency dashboards before expanding past the canary tier.',
    '- Keep legacy synchronous retries enabled until staged traffic stabilizes across regions.',
  ].join('\n')
  const after = AGENT_UPDATED_CHECKLIST.join('\n')
  if (!currentContent.includes(before)) {
    throw new Error('expected checklist block not found in saved file')
  }
  return currentContent.replace(before, after)
}

function findChecklistLineRange(docContent) {
  const lines = docContent.split('\n')
  const start = lines.findIndex((line) => line === AGENT_UPDATED_CHECKLIST[0]) + 1
  if (start <= 0) throw new Error('updated checklist not found in document')
  return `${start}-${start + AGENT_UPDATED_CHECKLIST.length - 1}`
}

function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
}

async function waitFor(fn, timeoutMs = 8000, stepMs = 80) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await sleep(stepMs)
  }
  throw new Error('timed out waiting for condition')
}

async function main() {
  const port = 4530 + Math.floor(Math.random() * 29) * 2
  const debugPort = port + 1
  const token = 'demo-' + Math.random().toString(36).slice(2)

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `${PRODUCT_SLUG}-demo-`))
  const root = path.join(tmp, 'workspace')
  const profile = path.join(tmp, 'chrome-profile')
  const fakeHome = path.join(tmp, 'home')
  const framesDir = path.join(tmp, 'frames')
  const docPath = path.join(root, 'rollout-plan.md')

  await Promise.all([
    fs.mkdir(root, { recursive: true }),
    fs.mkdir(profile, { recursive: true }),
    fs.mkdir(fakeHome, { recursive: true }),
    fs.mkdir(framesDir, { recursive: true }),
  ])
  await fs.writeFile(docPath, INITIAL_DOC, 'utf8')

  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    cwd: REPO,
    env: {
      ...process.env,
      HOME: fakeHome,
      [BRIDGE_ENV.port]: String(port),
      [BRIDGE_ENV.root]: root,
      [BRIDGE_ENV.token]: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain', // Keep test cookies out of the system keychain on macOS.
      '--disable-gpu',
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    try {
      chrome.kill('SIGTERM')
    } catch {}
    try {
      server.kill('SIGTERM')
    } catch {}
    await sleep(200)
    try {
      chrome.kill('SIGKILL')
    } catch {}
    try {
      server.kill('SIGKILL')
    } catch {}
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }

  const onSignal = (sig) => {
    void cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143))
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  let ws = null
  let modPoll = null
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on('data', (d) => String(d).includes(`${BRIDGE_ENV_PREFIX}_READY`) && resolve())
      server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))
      server.on('exit', (code) => reject(new Error(`server exited ${code}`)))
    })

    for (let i = 0; i < 60 && !ws; i++) {
      await sleep(150)
      const targets = await fetch(`http://127.0.0.1:${debugPort}/json`)
        .then((r) => r.json())
        .catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) ws = await connectWs(page.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('could not attach to Chrome DevTools target')

    let msgId = 0
    const pending = new Map()
    const consoleErrors = []
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
      }
    }

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })

    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'eval failed')
      }
      return r.result.value
    }

    const apiFetch = async (urlPath, method = 'GET', body) => {
      const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: {
          [BRIDGE_TOKEN_HEADER]: token,
          ...(method !== 'GET' ? { [BRIDGE_WRITE_HEADER]: '1', 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      if (!res.ok) throw new Error(`${method} ${urlPath} failed (${res.status})`)
      return res.json()
    }

    // Play the Claude Code mod's poll: a chat that polls the queue is what makes the
    // editor send a quote to it (with none, the quote goes to the clipboard instead).
    modPoll = setInterval(() => void apiFetch('/api/quotes?mod=demo').catch(() => {}), 1000)
    await apiFetch('/api/quotes?mod=demo')

    await send('Runtime.enable')
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'no-preference' },
      ],
    })

    // Pin the editor's own settings so the recording never depends on this
    // machine's language or theme: the chosen language, light theme, the palette it
    // has beside Claude.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('mir-prefs', JSON.stringify({ theme: 'light', lang: ${JSON.stringify(LANG)}, scheme: 'claude' })) } catch {}`,
    })

    const url = `http://127.0.0.1:${port}/?t=${encodeURIComponent(token)}&file=${encodeURIComponent(docPath)}&harness=claude`
    await send('Page.navigate', { url })

    await waitFor(() =>
      evaluate(`!!document.querySelector('.milkdown .ProseMirror') && document.querySelector('.milkdown').innerText.includes('Webhook Delivery Rollout Plan')`),
    )
    await evaluate(`document.fonts?.ready`)
    // Open the left heading outline rail for balanced framing and document navigation context
    await evaluate(`document.querySelector('#outline').hidden && document.querySelector('#btn-outline').click()`)
    await sleep(300)

    // Inject a subtle, unobtrusive step caption pill positioned in the empty lower-left rail margin
    await evaluate(`(() => {
      const style = document.createElement('style')
      style.textContent = \`
        #mir-demo-caption {
          position: fixed;
          left: 18px;
          bottom: 18px;
          z-index: 95;
          display: inline-flex;
          align-items: center;
          gap: 9px;
          padding: 7px 14px 7px 8px;
          border-radius: 999px;
          background: rgba(31, 35, 41, 0.9);
          color: #ffffff;
          font: 500 13.5px/1.2 -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif;
          letter-spacing: -0.01em;
          box-shadow: 0 6px 20px rgba(31, 35, 41, 0.18), 0 1px 3px rgba(31, 35, 41, 0.12);
          pointer-events: none;
        }
        #mir-demo-caption .step-num {
          width: 21px;
          height: 21px;
          border-radius: 50%;
          background: var(--accent, #c96442);
          color: #ffffff;
          display: inline-grid;
          place-items: center;
          font-size: 12px;
          font-weight: 650;
          flex: none;
        }
      \`
      document.head.append(style)
      const pill = document.createElement('div')
      pill.id = 'mir-demo-caption'
      pill.innerHTML = '<span class="step-num">1</span><span class="step-text"></span>'
      document.body.append(pill)
    })()`)

    const setCaption = (num, text) =>
      evaluate(`(() => {
        const el = document.querySelector('#mir-demo-caption')
        el.querySelector('.step-num').textContent = ${JSON.stringify(String(num))}
        el.querySelector('.step-text').textContent = ${JSON.stringify(text)}
      })()`)

    // Real-time background frame capture loop with exact timestamps for ffmpeg concat
    const frames = []
    let recording = true
    const capturePromise = (async () => {
      let idx = 0
      while (recording) {
        const started = performance.now()
        try {
          const { data } = await send('Page.captureScreenshot', { format: 'png' })
          const file = path.join(framesDir, `f-${String(++idx).padStart(5, '0')}.png`)
          await fs.writeFile(file, Buffer.from(data, 'base64'))
          frames.push({ file, t: started })
        } catch {
          if (!recording) break
        }
        const wait = FRAME_MS - (performance.now() - started)
        if (wait > 4) await sleep(wait)
      }
    })()

    const clickAt = async (x, y) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    }

    const typeSlowly = async (text, delayMs = 42) => {
      for (const ch of text) {
        await send('Input.insertText', { text: ch })
        await sleep(delayMs)
      }
    }

    // ------------------------------------------------------------------
    // Step 1: Edit Markdown in place (WYSIWYG typing + autosave)
    // ------------------------------------------------------------------
    await setCaption(1, CAPTIONS[0])
    await sleep(1500)

    const overviewEnd = await evaluate(`(() => {
      const ps = [...document.querySelectorAll('.milkdown .ProseMirror p')]
      const p = ps.find((el) => el.textContent.includes('per-endpoint concurrency limits.'))
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
      let last = null
      while (walker.nextNode()) last = walker.currentNode
      const range = document.createRange()
      range.setStart(last, last.length)
      range.setEnd(last, last.length)
      const rect = range.getBoundingClientRect()
      return { x: rect.right + 2, y: rect.top + rect.height / 2 }
    })()`)

    await clickAt(overviewEnd.x, overviewEnd.y)
    await sleep(250)
    await typeSlowly(TYPED_SENTENCE, 38)

    // Wait for the real 1.2s autosave: the sentence is on disk and nothing is left unsaved
    await waitFor(async () =>
      (await fs.readFile(docPath, 'utf8')).includes(TYPED_SENTENCE.trim()) &&
      (await evaluate(`!window.__mir.hasLocalEdits() && document.querySelector("#dirty").hidden`)),
    )
    await sleep(1200)

    // ------------------------------------------------------------------
    // Step 2: Select checklist passage -> ⌘L -> type instruction -> insert
    // ------------------------------------------------------------------
    await setCaption(2, CAPTIONS[1])
    await sleep(250)

    // Scroll the checklist into view with room beneath it for the quote popover
    await evaluate(`(() => {
      const h = [...document.querySelectorAll('.milkdown .ProseMirror h2')].find((el) =>
        el.textContent.includes('Rollout Checklist'),
      )
      const scroller = document.querySelector('#scroller')
      const targetTop = h.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 110
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    })()`)
    await sleep(550)

    const dragCoords = await evaluate(`(() => {
      const items = [...document.querySelectorAll('.milkdown .ProseMirror li p')]
      const first = items.find((el) => el.textContent.includes('Enable circuit breakers'))
      const last = items.find((el) => el.textContent.includes('Keep legacy synchronous retries'))
      const getEdge = (el, atEnd) => {
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let node = null
        while (w.nextNode()) {
          if (!atEnd) { node = w.currentNode; break }
          node = w.currentNode
        }
        const r = document.createRange()
        const pos = atEnd ? node.length : 0
        r.setStart(node, pos)
        r.setEnd(node, pos)
        const rect = r.getBoundingClientRect()
        return { x: atEnd ? rect.right + 2 : rect.left - 1, y: rect.top + rect.height / 2 }
      }
      return { start: getEdge(first, false), end: getEdge(last, true) }
    })()`)

    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragCoords.start.x, y: dragCoords.start.y })
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: dragCoords.start.x,
      y: dragCoords.start.y,
      button: 'left',
      clickCount: 1,
    })
    const steps = 8
    for (let i = 1; i <= steps; i++) {
      const x = dragCoords.start.x + ((dragCoords.end.x - dragCoords.start.x) * i) / steps
      const y = dragCoords.start.y + ((dragCoords.end.y - dragCoords.start.y) * i) / steps
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 1 })
      await sleep(25)
    }
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: dragCoords.end.x,
      y: dragCoords.end.y,
      button: 'left',
      clickCount: 1,
    })

    // Pause so the selection + Milkdown floating toolbar ("AI edit") are clearly visible
    await sleep(900)

    // Press ⌘L to open the quote popover
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      modifiers: 4, // Meta on macOS
      key: 'l',
      code: 'KeyL',
      windowsVirtualKeyCode: 76,
    })
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      modifiers: 4,
      key: 'l',
      code: 'KeyL',
      windowsVirtualKeyCode: 76,
    })

    await waitFor(() => evaluate(`!!document.querySelector('.qp textarea')`))
    await sleep(550)

    await typeSlowly(QUOTE_INSTRUCTION, 40)
    await sleep(1500)

    // Confirm insert with Enter ("Add to chat")
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    })
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
    })

    // The popover closes and the quote is in the bridge's queue
    await waitFor(() => evaluate(`!document.querySelector('.qp') && !!document.querySelector('#toasts .toast')`))
    const { quotes } = await waitFor(async () => {
      const queued = await apiFetch('/api/quotes?mod=demo')
      return queued.quotes.some((q) => q.prompt === QUOTE_INSTRUCTION) && queued
    })

    // Play the Claude Code mod: take the quote and acknowledge it, as its poll does
    await sleep(600)
    await apiFetch('/api/quotes/ack', 'POST', { ids: quotes.map((q) => q.id) })
    await waitFor(() => evaluate(`document.querySelector('#status').classList.contains('ok')`))
    await sleep(1400)

    // ------------------------------------------------------------------
    // Step 3: Simulate the agent writing updated Markdown to disk -> live sync
    // ------------------------------------------------------------------
    await setCaption(3, CAPTIONS[2])
    await sleep(300)

    const diskBefore = await fs.readFile(docPath, 'utf8')
    const diskAfter = buildAgentUpdatedDoc(diskBefore)
    await fs.writeFile(docPath, diskAfter, 'utf8')

    await waitFor(() =>
      evaluate(
        `document.querySelector('.milkdown').innerText.includes('webhook.async_delivery=false') && !!document.querySelector('#toasts .toast')`,
      ),
    )
    await sleep(2000)

    // ------------------------------------------------------------------
    // Step 4: Jump back via POST /api/locate -> scroll from top & block flash
    // ------------------------------------------------------------------
    await setCaption(4, CAPTIONS[3])
    // Scroll back to the top so the updated checklist sits off-screen before locate runs
    await evaluate(`document.querySelector('#scroller').scrollTo({ top: 0, behavior: 'smooth' })`)
    await waitFor(() => evaluate(`document.querySelector('#scroller').scrollTop <= 2`))
    await sleep(1000)

    await apiFetch('/api/locate', 'POST', { path: docPath, lines: findChecklistLineRange(diskAfter) })
    await waitFor(() => evaluate(`!!document.querySelector('.mir-flash-block')`))
    await sleep(2100)

    // End card over the editor
    await evaluate(`(() => {
      document.querySelector('#mir-demo-caption')?.remove()
      const card = document.createElement('div')
      card.style.cssText = 'position:fixed;inset:0;z-index:96;display:grid;place-content:center;gap:10px;text-align:center;' +
        'background:color-mix(in srgb, var(--bg, #faf9f5) 92%, transparent);color:var(--fg, #1f1e1d);' +
        "font:500 17px/1.4 -apple-system, BlinkMacSystemFont, 'Helvetica Neue', sans-serif;"
      const [name, line, foot] = ${JSON.stringify(END_CARD)}
      card.innerHTML = '<div style="font-size:40px;font-weight:650;letter-spacing:-0.02em"></div><div></div><div style="opacity:.6;font-size:14px"></div>'
      card.children[0].textContent = name
      card.children[1].textContent = line
      card.children[2].textContent = foot
      document.body.append(card)
    })()`)
    await sleep(2400)

    // Stop capture cleanly
    recording = false
    await capturePromise

    if (consoleErrors.length) {
      throw new Error(`Browser console errors:\n${consoleErrors.join('\n')}`)
    }
    if (frames.length < 10) {
      throw new Error(`Too few frames captured (${frames.length})`)
    }

    // Build ffmpeg concat manifest with exact per-frame durations
    const concatPath = path.join(tmp, 'frames.ffconcat')
    const lines = ['ffconcat version 1.0']
    for (let i = 0; i < frames.length; i++) {
      const nextT = i + 1 < frames.length ? frames[i + 1].t : frames[i].t + FRAME_MS
      const dur = Math.max(0.02, Math.min(0.5, (nextT - frames[i].t) / 1000))
      lines.push(`file '${frames[i].file.replace(/'/g, "'\\''")}'`)
      lines.push(`duration ${dur.toFixed(4)}`)
    }
    lines.push(`file '${frames[frames.length - 1].file.replace(/'/g, "'\\''")}'`)
    await fs.writeFile(concatPath, lines.join('\n') + '\n', 'utf8')

    await fs.mkdir(path.dirname(OUTPUT), { recursive: true })
    const filter = `fps=${FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle`
    execFileSync(
      FFMPEG,
      ['-y', '-f', 'concat', '-safe', '0', '-i', concatPath, '-vf', filter, '-loop', '0', OUTPUT],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )

    const stat = await fs.stat(OUTPUT)
    const durationSec = (frames[frames.length - 1].t - frames[0].t + FRAME_MS) / 1000
    console.log(OUTPUT)
    console.log(
      `frames=${frames.length} duration=${durationSec.toFixed(2)}s width=${GIF_WIDTH}px fps=${FPS} size=${(stat.size / 1024).toFixed(1)}KB`,
    )
  } finally {
    clearInterval(modPoll)
    try {
      ws?.close()
    } catch {}
    await cleanup()
  }
}

main().catch((e) => {
  console.error(e?.stack || e?.message || e)
  process.exit(1)
})
