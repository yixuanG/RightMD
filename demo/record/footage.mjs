#!/usr/bin/env node
// Records the footage the demo video is cut from: the real RightMD editor beside a
// generic chat, stepped one frame at a time at 60 fps.
//
// A throwaway bridge (ports 4530-4588, never the editor's own 4517, temporary HOME)
// serves the real editor. Headless Chrome loads one page at the bridge's origin: the
// chat on the left (demo/record/chat.mjs, answered by the recorder itself) and the
// editor in an iframe on the right. The recorder drives it with real mouse and key
// events and plays the agent's side through the bridge API, as the old GIF script did.
//
// Time is the recorder's, not the wall clock's, so motion is smooth whatever a
// screenshot costs:
//   - JavaScript runs on a stepped clock, advanced 1/60 s per frame: setTimeout,
//     setInterval, requestAnimationFrame, performance.now and Date are replaced in
//     both documents once recording starts (timers, autosave and toasts fire on the
//     frame they would at 60 fps);
//   - every CSS animation and transition is paused when it starts and seeked to the
//     frame's time before each screenshot;
//   - smooth scrolls (the locate jump) are replaced by a scroll stepped per frame.
//
// The cursor, its clicks and the keycaps are not in the screenshots. Their positions
// and times go into timeline.json, and the Remotion composition draws them inside the
// camera layer, exactly where the events were sent.
//
// Output: demo/public/<lang>/frames/*.jpg and demo/public/<lang>/timeline.json
// Usage:  node demo/record/footage.mjs [--lang en|zh] [--still out.png]
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER, PRODUCT_SLUG } from '../../server/product.mjs'
import story from '../story.json' with { type: 'json' }
import { chatHtml } from './chat.mjs'

const DEMO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(DEMO, '..')
const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const LANG = option('--lang', 'en') === 'zh' ? 'zh' : 'en'
const STILL = option('--still', '')
const OUT = path.join(DEMO, 'public', LANG)

const { fps: FPS, stage: STAGE, deviceScaleFactor: DSF, camera: CAM } = story
const FRAME_MS = 1000 / FPS

const CHROME =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((p) => existsSync(p))

const die = (message) => {
  console.error(`footage: ${message}`)
  process.exit(1)
}
if (!existsSync(path.join(REPO, 'web/dist/index.html'))) die('web/dist is missing. Run `npm run build` in the repo root first.')
if (!CHROME) die('Chrome not found. Set CHROME_PATH to the executable.')

// ---------------------------------------------------------------------------
// The story's content: the document, what is typed, what the agent writes.
// ---------------------------------------------------------------------------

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
const INSTRUCTION = { en: 'Tighten this and add a rollback step', zh: '精简一下，再加一条回滚步骤' }[LANG]
const CHECKLIST_BEFORE = [
  '- Enable circuit breakers for endpoints exceeding five consecutive delivery timeouts.',
  '- Publish queue depth and p95 latency dashboards before expanding past the canary tier.',
  '- Keep legacy synchronous retries enabled until staged traffic stabilizes across regions.',
]
const CHECKLIST_AFTER = [
  '- Trip circuit breakers after 5 consecutive timeouts and alert on-call.',
  '- Gate each tier on p95 latency and error-rate budgets from canary metrics.',
  '- **Rollback:** set `webhook.async_delivery=false` to drain back to synchronous retries within 60s.',
]

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Deterministic jitter, so two runs type with the same rhythm.
function rng(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = rng(7)

// Cursor travel: accelerates, decelerates, overshoots by a hair along the way it
// came and settles back. Never constant speed.
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
function travel(t) {
  const main = 0.84
  if (t < main) return easeInOut(t / main) * 1.012
  const s = (t - main) / (1 - main)
  return 1.012 - 0.012 * (1 - (1 - s) ** 2)
}
const travelFrames = (dist) => Math.round(Math.min(52, Math.max(24, 20 + dist / 22)))

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
}

// ---------------------------------------------------------------------------
// The stepped clock, installed in every document before its own scripts run. Until
// engaged it passes everything to the real functions (the page loads in real time);
// once engaged, time moves only when the recorder calls advance().
// ---------------------------------------------------------------------------

const CLOCK = String.raw`(() => {
  const b = (fn) => fn.bind(window)
  const real = { setTimeout: b(setTimeout), clearTimeout: b(clearTimeout), setInterval: b(setInterval), clearInterval: b(clearInterval), raf: b(requestAnimationFrame), caf: b(cancelAnimationFrame), now: performance.now.bind(performance), Date }
  let engaged = false, now = 0, base = 0, epoch = 0, seq = 1
  const timers = new Map(), rafs = new Map(), realIds = new Map()
  const run = (fn, args) => { try { typeof fn === 'function' ? fn(...args) : (0, eval)(String(fn)) } catch (e) { reportError(e) } }
  const add = (fn, ms, args, every) => { const id = seq++; timers.set(id, { at: now + Math.max(0, +ms || 0), fn, args, every: every ? Math.max(1, +ms || 0) : 0, seq: id }); return id }
  window.setTimeout = (fn, ms, ...args) => { if (!engaged) { const id = seq++; realIds.set(id, real.setTimeout(() => { realIds.delete(id); run(fn, args) }, ms)); return id } return add(fn, ms, args, false) }
  window.setInterval = (fn, ms, ...args) => { if (!engaged) { const id = seq++; realIds.set(id, real.setInterval(() => run(fn, args), ms)); return id } return add(fn, ms, args, true) }
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); if (realIds.has(id)) { real.clearTimeout(realIds.get(id)); real.clearInterval(realIds.get(id)); realIds.delete(id) } }
  window.requestAnimationFrame = (cb) => { if (!engaged) return real.raf(cb); const id = seq++; rafs.set(id, cb); return id }
  window.cancelAnimationFrame = (id) => { rafs.delete(id); real.caf(id) }
  performance.now = () => (engaged ? base + now : real.now())
  class FakeDate extends real.Date {
    constructor(...a) { a.length ? super(...a) : super(engaged ? epoch + now : real.Date.now()) }
    static now() { return engaged ? epoch + now : real.Date.now() }
  }
  window.Date = FakeDate
  window.__clock = {
    engage() { if (engaged) return; base = real.now(); epoch = real.Date.now(); now = 0; engaged = true },
    advance(ms) {
      const until = now + ms
      for (;;) {
        let next = null
        for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq))) next = t
        if (!next) break
        const id = [...timers].find(([, t]) => t === next)[0]
        now = Math.max(now, next.at)
        if (next.every) { next.at += next.every; next.seq = seq++ } else timers.delete(id)
        run(next.fn, next.args)
      }
      now = until
      const cbs = [...rafs.values()]
      rafs.clear()
      for (const cb of cbs) run(cb, [base + now])
    },
  }
})()`

// ---------------------------------------------------------------------------
// In-page helpers (host document; the editor iframe is same-origin)
// ---------------------------------------------------------------------------

const PAGE_HELPERS = String.raw`(() => {
  const frame = () => document.querySelector('#editor')
  const ed = () => frame().contentWindow
  const docs = () => [document, ed().document]
  const tweens = []
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
  let now = 0
  window.__demo = {
    ed,
    // Steps every animation, transition and scroll to the frame's time.
    tick(t) {
      now = t
      for (let i = tweens.length - 1; i >= 0; i--) {
        const w = tweens[i]
        const p = Math.min(1, (t - w.t0) / w.dur)
        w.el.scrollTop = w.from + (w.to - w.from) * ease(p)
        if (p >= 1) tweens.splice(i, 1)
      }
      for (const d of docs()) {
        for (const a of d.getAnimations()) {
          if (a.__t0 === undefined) {
            a.__t0 = t
            try { a.pause() } catch {}
          }
          const local = t - a.__t0
          const end = a.effect ? a.effect.getComputedTiming().endTime : 0
          if (end !== Infinity && local >= end) { try { a.finish() } catch {} }
          else a.currentTime = local
        }
      }
    },
    scroll(el, to, dur) {
      const from = el.scrollTop
      const max = el.scrollHeight - el.clientHeight
      to = Math.max(0, Math.min(max, to))
      if (Math.abs(to - from) < 1) return
      dur = dur || Math.min(900, Math.max(380, Math.abs(to - from) * 1.1))
      for (let i = tweens.length - 1; i >= 0; i--) if (tweens[i].el === el) tweens.splice(i, 1)
      tweens.push({ el, from, to, t0: now, dur })
    },
    // A rect in stage coordinates (the host page's), for an element in the editor.
    rect(r, inEditor = true) {
      const o = inEditor ? frame().getBoundingClientRect() : { left: 0, top: 0 }
      return { x: r.left + o.left, y: r.top + o.top, w: r.width, h: r.height }
    },
    union(rs) {
      const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
      const x2 = Math.max(...rs.map((r) => r.x + r.w)), y2 = Math.max(...rs.map((r) => r.y + r.h))
      return { x, y, w: x2 - x, h: y2 - y }
    },
    // A caret position at the start or end of an element's text, in stage coordinates.
    textEdge(el, atEnd) {
      const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let node = null
      while (w.nextNode()) { if (!atEnd) { node = w.currentNode; break } node = w.currentNode }
      const r = el.ownerDocument.createRange()
      const pos = atEnd ? node.length : 0
      r.setStart(node, pos); r.setEnd(node, pos)
      const rc = __demo.rect(r.getBoundingClientRect())
      return { x: rc.x + (atEnd ? 1 : 0), y: rc.y + rc.h / 2 }
    },
    patchScroll() {
      const w = ed()
      const orig = w.Element.prototype.scrollIntoView
      w.Element.prototype.scrollIntoView = function (opts) {
        if (opts && typeof opts === 'object' && opts.behavior === 'smooth') {
          const sc = w.document.querySelector('#scroller')
          const from = sc.scrollTop
          orig.call(this, { ...opts, behavior: 'instant' })
          const to = sc.scrollTop
          sc.scrollTop = from
          __demo.scroll(sc, to)
          return
        }
        return orig.call(this, opts)
      }
    },
  }
})()`

// ---------------------------------------------------------------------------

async function main() {
  const port = 4530 + Math.floor(Math.random() * 29) * 2
  const debugPort = port + 1
  const token = 'demo-' + Math.random().toString(36).slice(2)

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `${PRODUCT_SLUG}-footage-`))
  const root = path.join(tmp, 'workspace')
  const profile = path.join(tmp, 'chrome-profile')
  const fakeHome = path.join(tmp, 'home')
  const docPath = path.join(root, 'rollout-plan.md')
  await Promise.all([root, profile, fakeHome].map((d) => fs.mkdir(d, { recursive: true })))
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
      `--window-size=${STAGE.width},${STAGE.height}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--font-render-hinting=none',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    for (const p of [chrome, server]) try { p.kill('SIGTERM') } catch {}
    await sleep(200)
    for (const p of [chrome, server]) try { p.kill('SIGKILL') } catch {}
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
  const onSignal = (sig) => void cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143))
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
      const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json()).catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) ws = await connectWs(page.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('could not attach to Chrome DevTools target')

    // --- CDP plumbing -----------------------------------------------------
    let msgId = 0
    const pending = new Map()
    const listeners = new Map()
    const consoleErrors = []
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
      }
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params)
    }
    const on = (method, fn) => listeners.set(method, [...(listeners.get(method) ?? []), fn])
    const once = (method) =>
      new Promise((resolve) => {
        const fn = (p) => {
          listeners.set(method, (listeners.get(method) ?? []).filter((f) => f !== fn))
          resolve(p)
        }
        on(method, fn)
      })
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
    // An expression run in the editor's window: `w` is its window, `d` its document.
    const inEditor = (body) => evaluate(`(() => { const w = __demo.ed(); const d = w.document; return (${body}) })()`)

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

    // A chat that polls the queue is what makes the editor send a quote to it.
    modPoll = setInterval(() => void apiFetch('/api/quotes?mod=demo').catch(() => {}), 1000)
    await apiFetch('/api/quotes?mod=demo')

    // --- Page setup -------------------------------------------------------
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', {
      width: STAGE.width,
      height: STAGE.height,
      deviceScaleFactor: DSF,
      mobile: false,
    })
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [
        { name: 'prefers-color-scheme', value: 'light' },
        { name: 'prefers-reduced-motion', value: 'no-preference' },
      ],
    })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK })
    // The editor's own settings, pinned: language, light theme, the warm palette.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('mir-prefs', JSON.stringify({ theme: 'light', lang: ${JSON.stringify(LANG)}, scheme: 'claude' })) } catch {}`,
    })

    // The host page lives at the bridge's origin; the recorder answers it.
    const origin = `http://127.0.0.1:${port}`
    const hostUrl = `${origin}/__demo/host.html`
    const editorSrc = `/?t=${encodeURIComponent(token)}&file=${encodeURIComponent(docPath)}&harness=claude`
    const hostHtml = chatHtml(LANG, editorSrc, STAGE)
    await send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/__demo/*` }] })
    on('Fetch.requestPaused', (p) => {
      void send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(hostHtml).toString('base64'),
      })
    })
    await send('Page.navigate', { url: hostUrl })

    const deadline = Date.now() + 15000
    for (;;) {
      const ready = await evaluate(`(() => {
        const f = document.querySelector('#editor'); const d = f && f.contentDocument
        return !!(d && d.querySelector('.milkdown .ProseMirror') && d.querySelector('.milkdown').innerText.includes('Webhook Delivery Rollout Plan'))
      })()`).catch(() => false)
      if (ready) break
      if (Date.now() > deadline) throw new Error('editor did not load' + (consoleErrors.length ? ':\n' + consoleErrors.join('\n') : ''))
      await sleep(100)
    }
    await evaluate(PAGE_HELPERS)
    await inEditor(`d.fonts.ready.then(() => true)`)
    await evaluate(`document.fonts.ready.then(() => true)`)
    await evaluate(`__demo.patchScroll()`)
    // no spellcheck squiggles in the picture
    await inEditor(`(d.body.spellcheck = false, d.querySelector('.ProseMirror').spellcheck = false, true)`)
    await sleep(400)

    if (STILL) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      await fs.writeFile(path.resolve(STILL), Buffer.from(data, 'base64'))
      console.log(path.resolve(STILL))
      return
    }

    // --- Frame clock --------------------------------------------------------
    await fs.rm(OUT, { recursive: true, force: true })
    await fs.mkdir(path.join(OUT, 'frames'), { recursive: true })

    await evaluate('__clock.engage(); __demo.ed().__clock.engage()')

    const timeline = {
      lang: LANG,
      fps: FPS,
      stage: STAGE,
      deviceScaleFactor: DSF,
      frames: [], // per frame: index of the image file
      cursor: [], // per frame: [x, y, down] in stage px, or null while off stage
      clicks: [],
      keys: [],
      captions: [],
      markers: {},
      rects: {},
    }
    const cursor = { x: STAGE.width * 0.9, y: STAGE.height + 40, down: false, shown: true }
    let f = 0
    let lastHash = ''
    let fileIndex = -1
    const writes = new Set()
    const write = (file, buf) => {
      const p = fs.writeFile(file, buf).finally(() => writes.delete(p))
      writes.add(p)
    }

    // Input waits for the page to handle it, which needs time to move: send it, let
    // the frame advance, and collect the acknowledgement with the frame.
    const inputs = new Set()
    const input = (method, params) => {
      const p = send(method, params)
      inputs.add(p)
      p.catch(() => {}).finally(() => inputs.delete(p))
      return p
    }
    const DEBUG = !!process.env.FOOTAGE_DEBUG
    const dbg = (m) => DEBUG && process.stderr.write(`[f${f}] ${m}\n`)
    const frame = async () => {
      if (inputs.size) await Promise.all([...inputs])
      dbg("clock")
      await evaluate(`__clock.advance(${FRAME_MS}); __demo.ed().__clock.advance(${FRAME_MS})`)
      dbg("tick")
      await evaluate(`__demo.tick(${(f * FRAME_MS).toFixed(3)})`)
      dbg("shot")
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true })
      const hash = createHash('sha1').update(data).digest('hex')
      if (hash !== lastHash) {
        fileIndex++
        lastHash = hash
        write(path.join(OUT, 'frames', `${String(fileIndex).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'))
      }
      timeline.frames.push(fileIndex)
      timeline.cursor.push(cursor.shown ? [+cursor.x.toFixed(2), +cursor.y.toFixed(2), cursor.down ? 1 : 0] : null)
      f++
      if (writes.size > 24) await Promise.race(writes)
      if (f % 60 === 0) process.stdout.write(`\r${LANG}: ${f} frames`)
    }
    const hold = async (n) => {
      for (let i = 0; i < n; i++) await frame()
    }
    const until = async (label, cond, max = 600) => {
      for (let i = 0; i < max; i++) {
        if (await cond()) return
        await frame()
      }
      throw new Error(`timed out waiting for ${label}`)
    }
    const mark = (name) => (timeline.markers[name] = f)
    const caption = (n) => timeline.captions.push({ f, n })

    const mouse = (type, extra = {}) =>
      input('Input.dispatchMouseEvent', {
        type,
        x: cursor.x,
        y: cursor.y,
        button: cursor.down || type !== 'mouseMoved' ? 'left' : 'none',
        buttons: cursor.down ? 1 : 0,
        ...extra,
      })

    // Glide the pointer to (x, y) on an eased, slightly curved path, one event a frame.
    const moveTo = async (x, y, frames) => {
      const x0 = cursor.x
      const y0 = cursor.y
      const dist = Math.hypot(x - x0, y - y0)
      const n = frames ?? travelFrames(dist)
      // a gentle bow to one side, as a wrist draws it
      const bow = Math.min(40, dist * 0.08)
      const nx = dist ? -(y - y0) / dist : 0
      const ny = dist ? (x - x0) / dist : 0
      for (let i = 1; i <= n; i++) {
        const p = travel(i / n)
        const arc = Math.sin(Math.min(1, p) * Math.PI) * bow
        cursor.x = x0 + (x - x0) * p + nx * arc
        cursor.y = y0 + (y - y0) * p + ny * arc
        if (i === n) {
          cursor.x = x
          cursor.y = y
        }
        mouse('mouseMoved')
        await frame()
      }
    }
    const click = async () => {
      timeline.clicks.push({ f, x: cursor.x, y: cursor.y })
      cursor.down = true
      mouse('mousePressed', { clickCount: 1 })
      await hold(4)
      cursor.down = false
      mouse('mouseReleased', { clickCount: 1 })
      await frame()
    }
    const key = (k) => ({
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.vk,
      modifiers: k.modifiers ?? 0,
    })
    const press = async (k, caps) => {
      timeline.keys.push({ f, caps })
      input('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key(k) })
      await frame()
      await frame()
      input('Input.dispatchKeyEvent', { type: 'keyUp', ...key(k) })
      await frame()
    }
    // Key by key at a human rhythm: a little variation, a beat longer after a space.
    const type = async (text, base = 3.2) => {
      for (const ch of text) {
        input('Input.insertText', { text: ch })
        const n = Math.max(2, Math.round(base + (rand() - 0.5) * 2.4 + (ch === ' ' ? 1.2 : 0)))
        await hold(n)
      }
    }
    const editorRect = (sel, pick = '') =>
      inEditor(`(() => { const el = ${pick || `d.querySelector(${JSON.stringify(sel)})`}; return el ? __demo.rect(el.getBoundingClientRect()) : null })()`)
    const hostRect = (sel) => evaluate(`__demo.rect(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(), false)`)

    // ======================================================================
    // Beat 1: the whole frame, the cursor comes in.
    // ======================================================================
    caption(1)
    mark('beat1')
    await hold(14)
    const overviewP = `[...d.querySelectorAll('.milkdown .ProseMirror p')].find((el) => el.textContent.includes('per-endpoint concurrency limits.'))`
    const pEnd = await inEditor(`__demo.textEdge(${overviewP}, true)`)
    mark('enter')
    await moveTo(pEnd.x, pEnd.y, 78)
    await hold(18)

    // ======================================================================
    // Beat 2: click into the paragraph, push in, type, autosave, pull back.
    // ======================================================================
    mark('beat2')
    mark('typingPush')
    await click()
    // the pointer steps off the line so the words it types stay in view
    await moveTo(pEnd.x + 30, pEnd.y + 46, 26)
    await hold(Math.max(0, CAM.pushFrames + 6 - 27 - 5))
    await type(TYPED_SENTENCE)
    mark('typed')
    timeline.rects.typing = await inEditor(`__demo.union([__demo.rect(${overviewP}.getBoundingClientRect()), __demo.rect(d.querySelector('#status').parentElement.getBoundingClientRect())])`)
    // the real autosave: on disk, nothing left unsaved, the status says so
    await until('autosave', async () =>
      (await fs.readFile(docPath, 'utf8')).includes(TYPED_SENTENCE.trim()) &&
      (await inEditor(`!w.__mir.hasLocalEdits() && d.querySelector('#dirty').hidden && d.querySelector('#status').classList.contains('ok')`)),
    )
    mark('saved')
    await hold(48)
    mark('typingPull')
    await hold(CAM.pullFrames + 4)

    // ======================================================================
    // Beat 3: select the checklist, ⌘L, one instruction, then to the chat.
    // ======================================================================
    mark('beat3')
    caption(2)
    const items = `[...d.querySelectorAll('.milkdown .ProseMirror li p')]`
    const firstItem = `${items}.find((el) => el.textContent.includes('Enable circuit breakers'))`
    const lastItem = `${items}.find((el) => el.textContent.includes('Keep legacy synchronous retries'))`
    // scroll so the checklist sits in the upper part, with room for the popover under it
    await inEditor(`(() => {
      const h = [...d.querySelectorAll('.milkdown .ProseMirror h2')].find((el) => el.textContent.includes('Rollout Checklist'))
      const sc = d.querySelector('#scroller')
      __demo.scroll(sc, h.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 150, 700)
    })()`)
    await hold(44)
    const dragFrom = await inEditor(`__demo.textEdge(${firstItem}, false)`)
    const dragTo = await inEditor(`__demo.textEdge(${lastItem}, true)`)
    dragFrom.x -= 1
    await moveTo(dragFrom.x, dragFrom.y, 40)
    await hold(4)
    mark('climaxPush')
    await hold(CAM.pushFrames + 4)

    // a real drag: press, travel, release
    timeline.clicks.push({ f, x: cursor.x, y: cursor.y, drag: true })
    cursor.down = true
    mouse('mousePressed', { clickCount: 1 })
    await hold(3)
    {
      const x0 = cursor.x
      const y0 = cursor.y
      const n = 50
      for (let i = 1; i <= n; i++) {
        const p = easeInOut(i / n)
        cursor.x = x0 + (dragTo.x - x0) * p
        cursor.y = y0 + (dragTo.y - y0) * p
        mouse('mouseMoved')
        await frame()
      }
    }
    await hold(3)
    cursor.down = false
    mouse('mouseReleased', { clickCount: 1 })
    mark('selected')
    await hold(26)

    await press({ key: 'l', code: 'KeyL', vk: 76, modifiers: 4 }, ['⌘', 'L'])
    await until('quote popover', () => inEditor(`!!d.querySelector('.qp textarea')`))
    mark('popover')
    await hold(20)
    await type(INSTRUCTION, LANG === 'zh' ? 5 : 3.2)
    timeline.rects.climax = await inEditor(`__demo.union([__demo.rect(${firstItem}.getBoundingClientRect()), __demo.rect(${lastItem}.getBoundingClientRect()), __demo.rect(d.querySelector('.qp').getBoundingClientRect())])`)
    await hold(30)
    await press({ key: 'Enter', code: 'Enter', vk: 13 }, ['↵'])
    await until('quote sent', () => inEditor(`!d.querySelector('.qp') && !!d.querySelector('#toasts .toast')`))
    const queued = await (async () => {
      for (let i = 0; i < 120; i++) {
        const q = await apiFetch('/api/quotes?mod=demo')
        const hit = q.quotes.find((x) => x.prompt === INSTRUCTION)
        if (hit) return { all: q.quotes, hit }
        await frame()
      }
      throw new Error('quote never reached the queue')
    })()
    // Play the mod: take the quote, write the chip into the box, acknowledge it.
    await hold(10)
    const q = queued.hit
    await evaluate(`chat.stage(${JSON.stringify({ name: path.basename(q.source || docPath), lines: q.lines || '', text: q.text || '', prompt: q.prompt })})`)
    mark('chip')
    await apiFetch('/api/quotes/ack', 'POST', { ids: queued.all.map((x) => x.id) })
    timeline.quote = { lines: q.lines, source: path.basename(q.source || docPath) }
    await hold(24)

    // pan to the chat, the pointer goes with it to the chip on the band
    mark('pan')
    const pill = await hostRect('#band .pill')
    await moveTo(pill.x + pill.w * 0.55, pill.y + pill.h * 0.6, CAM.panFrames + 2)
    await evaluate(`chat.hover(true)`)
    await frame()
    mark('hover')
    await hold(6)
    timeline.rects.chat = await evaluate(`__demo.union([__demo.rect(document.querySelector('#band').getBoundingClientRect(), false), __demo.rect(document.querySelector('#box').getBoundingClientRect(), false)])`)
    await hold(84)
    const sendBtn = await hostRect('#send')
    await evaluate(`chat.hover(false)`)
    await moveTo(sendBtn.x + sendBtn.w / 2, sendBtn.y + sendBtn.h / 2, 30)
    await hold(6)
    await click()
    await until('sent', () => evaluate(`chat.sent`), 5)
    mark('sent')

    // ======================================================================
    // Beat 4: the agent's edit lands live, then md_locate's flash.
    // ======================================================================
    await hold(10)
    mark('beat4')
    caption(3)
    await hold(8)
    await evaluate(`chat.typing()`)
    await hold(40)
    // the agent's edit: the file on disk changes, the editor follows
    const before = await fs.readFile(docPath, 'utf8')
    if (!before.includes(CHECKLIST_BEFORE.join('\n'))) throw new Error('expected checklist block not found in saved file')
    const after = before.replace(CHECKLIST_BEFORE.join('\n'), CHECKLIST_AFTER.join('\n'))
    await fs.writeFile(docPath, after, 'utf8')
    const lines = after.split('\n')
    const start = lines.indexOf(CHECKLIST_AFTER[0]) + 1
    const range = `${start}-${start + CHECKLIST_AFTER.length - 1}`
    await until('live update', () => inEditor(`d.querySelector('.milkdown').innerText.includes('webhook.async_delivery=false')`), 300)
    mark('updated')
    await evaluate(`chat.reply(${JSON.stringify(range)})`)
    await hold(54)
    caption(4)
    // the camera starts in a beat before the flash, so the flash plays on the hold
    mark('locatePush')
    await hold(20)
    await apiFetch('/api/locate', 'POST', { path: docPath, lines: range })
    await until('locate flash', () => inEditor(`!!d.querySelector('.mir-flash-block')`), 120)
    mark('locate')
    await hold(CAM.pushFrames - 20 + 96)
    // measured once the locate scroll has settled: where the camera lands
    const rollback = `[...d.querySelectorAll('.milkdown .ProseMirror li p')].find((el) => el.textContent.includes('Rollback:'))`
    timeline.rects.rollback = await inEditor(`__demo.rect(${rollback}.getBoundingClientRect())`)
    mark('end')

    process.stdout.write('\n')
    await Promise.all(writes)
    if (consoleErrors.length) throw new Error(`Browser console errors:\n${consoleErrors.join('\n')}`)
    await fs.writeFile(path.join(OUT, 'timeline.json'), JSON.stringify(timeline) + '\n')
    console.log(`${LANG}: ${f} frames (${(f / FPS).toFixed(2)} s), ${fileIndex + 1} distinct images -> ${path.relative(REPO, OUT)}`)
  } finally {
    clearInterval(modPoll)
    try { ws?.close() } catch {}
    await cleanup()
  }
}

main().catch((e) => {
  console.error(e?.stack || e?.message || e)
  process.exit(1)
})
