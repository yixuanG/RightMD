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

// Each cut has its own document, so the Chinese cut is Chinese throughout. `find` holds
// the passages the recorder looks for in the page, in the cut's language.
const CONTENT = {
  en: {
    doc: `# Webhook Delivery Rollout Plan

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
`,
    typed: ' Failed events go to a DLQ.',
    // the first ⌘L: one paragraph of the retry policy
    retry: {
      instruction: 'Also retry 408 timeouts',
      before: 'Responses returning `4xx` (except `429`) are marked permanent failures and archived for replay without retrying.',
      after: 'Responses returning `4xx` are marked permanent failures and archived for replay, except `408` and `429`, which retry on the normal backoff.',
    },
    // the second ⌘L: the checklist
    instruction: 'Tighten this and add a rollback step',
    before: [
      '- Enable circuit breakers for endpoints exceeding five consecutive delivery timeouts.',
      '- Publish queue depth and p95 latency dashboards before expanding past the canary tier.',
      '- Keep legacy synchronous retries enabled until staged traffic stabilizes across regions.',
    ],
    after: [
      '- Trip circuit breakers after 5 consecutive timeouts and alert on-call.',
      '- Gate each tier on p95 latency and error-rate budgets from canary metrics.',
      '- **Rollback:** set `webhook.async_delivery=false` to drain back to synchronous retries within 60s.',
    ],
    find: {
      title: 'Webhook Delivery Rollout Plan',
      overview: 'per-endpoint concurrency limits.',
      retryHeading: 'Retry Policy',
      retry: 'Responses returning',
      retryChanged: 'which retry on the normal backoff',
      checklist: 'Rollout Checklist',
      first: 'Enable circuit breakers',
      last: 'Keep legacy synchronous retries',
      changed: ['Trip circuit breakers', 'Gate each tier', 'Rollback:'],
    },
  },
  zh: {
    doc: `# Webhook 投递上线计划

## 概述

后台 worker 以指数退避投递签名的 webhook 负载，每次投递的结果都写入审计日志，并按端点限制并发。

## 发布阶段

| 阶段 | 流量 | 错误预算 | 观察期 |
| --- | --- | --- | --- |
| 金丝雀 | 5% 租户 | < 0.2% | 24 小时 |
| 分批 | 25% 租户 | < 0.1% | 48 小时 |
| 全量 | 100% 租户 | < 0.05% | 持续 |

## 重试策略

投递失败按带抖动的指数退避重试（\`5s -> 30s -> 2m -> 10m\`），最多五次。

返回 \`4xx\`（\`429\` 除外）的请求记为永久失败，归档待重放，不再重试。

## 签名与安全

每个请求带 \`X-Webhook-Signature\` 头，用 HMAC-SHA256 对时间戳和原始请求体签名，接收方据此拒绝超过五分钟的重放请求。

轮换签名密钥时，新旧密钥并行 24 小时，再吊销旧密钥。

## 上线检查清单

- 端点连续五次投递超时，即对该端点启用熔断。
- 扩大到金丝雀以外之前，先上线队列深度和 p95 延迟看板。
- 各区域分批流量稳定之前，保留旧的同步重试。

## 上线后验证

全量上线后连续七天，检查各区域的投递成功率、签名不匹配次数和重试队列排空时间。

确认任一阈值被突破后两分钟内告警能送达，再下线旧的 worker 池。
`,
    // typed through an input method: a word at a time
    typed: ['失败', '事件', '转入', '死信', '队列', '。'],
    retry: {
      instruction: ['4', '0', '8', ' ', '超时', '也要', '重试'],
      before: '返回 `4xx`（`429` 除外）的请求记为永久失败，归档待重放，不再重试。',
      after: '返回 `4xx` 的请求记为永久失败，归档待重放；`408` 和 `429` 除外，按正常退避重试。',
    },
    instruction: ['精简', '一下', '，', '再加', '一条', '回滚', '步骤'],
    before: [
      '- 端点连续五次投递超时，即对该端点启用熔断。',
      '- 扩大到金丝雀以外之前，先上线队列深度和 p95 延迟看板。',
      '- 各区域分批流量稳定之前，保留旧的同步重试。',
    ],
    after: [
      '- 连续 5 次超时即熔断，并通知值班。',
      '- 每一档都以金丝雀的 p95 延迟和错误率预算为准入门槛。',
      '- **回滚：** 设置 `webhook.async_delivery=false`，60 秒内切回同步重试。',
    ],
    find: {
      title: 'Webhook 投递上线计划',
      overview: '并按端点限制并发。',
      retryHeading: '重试策略',
      retry: '的请求记为永久失败',
      retryChanged: '按正常退避重试',
      checklist: '上线检查清单',
      first: '端点连续五次投递超时',
      last: '保留旧的同步重试',
      changed: ['连续 5 次超时', '每一档都以', '回滚：'],
    },
  },
}[LANG]
const INITIAL_DOC = CONTENT.doc
const text = (t) => (Array.isArray(t) ? t.join('') : t)
const TYPED_SENTENCE = CONTENT.typed
const RETRY = CONTENT.retry
const INSTRUCTION = CONTENT.instruction
const CHECKLIST_BEFORE = CONTENT.before
const CHECKLIST_AFTER = CONTENT.after
const FIND = CONTENT.find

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
      // the editor's toasts on this frame, so the step caption can make room for them
      const o = frame().getBoundingClientRect()
      const toasts = [...ed().document.querySelectorAll('#toasts .toast:not(.out)')].map((el) => {
        const r = el.getBoundingClientRect()
        return [+(r.left + o.left).toFixed(1), +(r.top + o.top).toFixed(1), +r.width.toFixed(1), +r.height.toFixed(1)]
      })
      return { toasts, caret: __demo.caret() }
    },
    // Where the editor's text caret stands on this frame, [x, y, h] in stage px, or null
    // when there is none (no focus, a selection, the chat has the keys). The browser's
    // own caret blinks on the wall clock, which the stepped frames would turn into
    // flicker; the recorder hides it and the composition draws this one.
    caret() {
      const w = ed()
      const d = w.document
      if (!document.hasFocus() || document.activeElement !== frame()) return null
      const a = d.activeElement
      const o = frame().getBoundingClientRect()
      const out = (x, y, h) => [+(x + o.left).toFixed(2), +(y + o.top).toFixed(2), +h.toFixed(2)]
      if (a && a.tagName === 'TEXTAREA') {
        if (a.selectionStart !== a.selectionEnd) return null
        // a hidden copy of the textarea, laid out alike, with a marker at the caret
        const cs = w.getComputedStyle(a)
        const m = d.createElement('div')
        for (const k of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'textIndent', 'tabSize', 'fontFeatureSettings'])
          m.style[k] = cs[k]
        Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px', height: 'auto' })
        m.textContent = a.value.slice(0, a.selectionStart)
        const mk = d.createElement('span')
        mk.textContent = '\u200b'
        m.append(mk)
        d.body.append(m)
        const r = a.getBoundingClientRect()
        const x = r.left + parseFloat(cs.borderLeftWidth) + mk.offsetLeft - a.scrollLeft
        const y = r.top + parseFloat(cs.borderTopWidth) + mk.offsetTop - a.scrollTop
        const fs = parseFloat(cs.fontSize)
        const lh = mk.offsetHeight
        m.remove()
        return out(x, y + (lh - fs * 1.2) / 2, fs * 1.2)
      }
      if (!a || !a.classList.contains('ProseMirror')) return null
      const sel = w.getSelection()
      if (!sel.rangeCount || !sel.isCollapsed) return null
      const rg = sel.getRangeAt(0)
      let rc = [...rg.getClientRects()].find((r) => r.height > 0)
      let x = rc ? rc.left : 0
      if (!rc && rg.startContainer.nodeType === 3 && rg.startOffset > 0) {
        // at the very end of a text node: the right edge of the character before it
        const prev = d.createRange()
        prev.setStart(rg.startContainer, rg.startOffset - 1)
        prev.setEnd(rg.startContainer, rg.startOffset)
        rc = [...prev.getClientRects()].pop()
        x = rc ? rc.right : 0
      }
      if (!rc || !rc.height) return null
      return out(x, rc.top, rc.height)
    },
    busy: () => tweens.length > 0,
    // Everything on screen an edge of the picture must not cut: each line of text,
    // clipped to what its scroll containers show, and each boxed element (bubbles,
    // chips, cards, the popover, toasts, block handles, table rows, the toolbars).
    ink() {
      const out = []
      const fr = frame().getBoundingClientRect()
      const BOXES = '.me, .tool, .card, .pill, #box, .chip, #send, header, .milkdown-block-handle, .milkdown-toolbar, .qp, .toast, tr, hr, img, pre, #status, .mir-flash-block'
      for (const [d, o] of [[document, { left: 0, top: 0 }], [ed().document, fr]]) {
        const win = d.defaultView
        const clipOf = (node) => {
          let c = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 }
          for (let el = node.nodeType === 1 ? node.parentElement : node.parentElement; el && el !== d.documentElement; el = el.parentElement) {
            const cs = win.getComputedStyle(el)
            if (cs.overflow !== 'visible' || cs.overflowY !== 'visible') {
              const r = el.getBoundingClientRect()
              c = { l: Math.max(c.l, r.left), t: Math.max(c.t, r.top), r: Math.min(c.r, r.right), b: Math.min(c.b, r.bottom) }
            }
          }
          return c
        }
        const visible = (el) => {
          for (let e = el; e && e !== d.documentElement; e = e.parentElement) {
            const cs = win.getComputedStyle(e)
            if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false
          }
          return true
        }
        const add = (r, c) => {
          const l = Math.max(r.left, c.l), t = Math.max(r.top, c.t), rr = Math.min(r.right, c.r), b = Math.min(r.bottom, c.b)
          if (rr - l > 0.5 && b - t > 0.5) out.push({ x: l + o.left, y: t + o.top, w: rr - l, h: b - t })
        }
        const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT)
        const range = d.createRange()
        while (walker.nextNode()) {
          const n = walker.currentNode
          if (!n.textContent.trim() || !visible(n.parentElement)) continue
          const c = clipOf(n)
          range.selectNodeContents(n)
          for (const r of range.getClientRects()) add(r, c)
        }
        for (const el of d.querySelectorAll(BOXES)) {
          if (!visible(el)) continue
          add(el.getBoundingClientRect(), clipOf(el))
        }
      }
      // whole blocks of the document: better in or out, though a cut between lines is
      // allowed when nothing else fits
      const ed2 = ed().document
      const sc = ed2.querySelector('#scroller').getBoundingClientRect()
      for (const el of ed2.querySelectorAll('.ProseMirror > *')) {
        const r = el.getBoundingClientRect()
        const t = Math.max(r.top, sc.top), b = Math.min(r.bottom, sc.bottom)
        if (b - t > 0.5) out.push({ x: r.left + fr.left, y: t + fr.top, w: r.width, h: b - t, soft: true })
      }
      return out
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
// Framing a hold. The camera may only rest where no edge of the picture cuts
// anything: each edge falls in a gap between lines and boxes, on the line between
// the two panels, or on the stage's own edge. The recorder knows the layout, so it
// picks each hold's pose here and writes it to timeline.json.
// ---------------------------------------------------------------------------

// Ink that is partly in view, partly out: what an edge would cut.
function cutsAt(l, t, W, H, ink) {
  const cut = []
  for (const r of ink) {
    if (r.x >= l + W || r.x + r.w <= l || r.y >= t + H || r.y + r.h <= t) continue
    if (r.x >= l - 0.75 && r.x + r.w <= l + W + 0.75 && r.y >= t - 0.75 && r.y + r.h <= t + H + 0.75) continue
    cut.push(r)
  }
  return cut
}

// The smallest zoom in [zMin, zMax] whose view stays inside `region` (x0..x1), holds
// `target`, and cuts nothing; among those, the one that centres the target best.
function frameHold(name, target, ink, { region, zMin, zMax }) {
  let best = null
  const steps = (lo, hi, step) => {
    const out = []
    for (let v = lo; v < hi; v += step) out.push(v)
    out.push(hi)
    return out
  }
  for (let z = zMin; z <= zMax + 1e-9; z += 0.004) {
    const W = STAGE.width / z
    const H = STAGE.height / z
    const lLo = Math.max(region[0], target.x + target.w - W)
    const lHi = Math.min(region[1] - W, target.x)
    const tLo = Math.max(0, target.y + target.h - H)
    const tHi = Math.min(STAGE.height - H, target.y)
    if (lLo > lHi + 0.01 || tLo > tHi + 0.01) continue
    // keep a little air above and below what an edge frames (not past the stage; the
    // panels' sides are edges of their own)
    const pad = (r, m) => {
      const y = Math.max(0, r.y - m)
      return { ...r, y, h: Math.min(STAGE.height, r.y + r.h + m) - y }
    }
    const near = ink.map((r) => (r.soft ? r : pad(r, 6))).filter((r) => r.x < lHi + W && r.x + r.w > lLo && r.y < tHi + H && r.y + r.h > tLo)
    for (const l of steps(lLo, Math.max(lLo, lHi), 2)) {
      for (const t of steps(tLo, Math.max(tLo, tHi), 1)) {
        const cuts = cutsAt(l, t, W, H, near)
        const hard = cuts.filter((r) => !r.soft)
        const cost =
          hard.length * 1e4 +
          (cuts.length - hard.length) * 2000 +
          (z - zMin) * 300 +
          Math.abs(t + H / 2 - (target.y + target.h / 2)) * 0.4 +
          Math.abs(l + W / 2 - (target.x + target.w / 2)) * 0.1
        if (!best || cost < best.cost) best = { cost, z, l, t, W, H, cuts: hard, soft: cuts.length - hard.length }
      }
    }
  }
  if (!best) throw new Error(`no framing for ${name}`)
  const pose = {
    zoom: +best.z.toFixed(4),
    x: +((best.l + best.W / 2) / STAGE.width).toFixed(5),
    y: +((best.t + best.H / 2) / STAGE.height).toFixed(5),
    view: { x: +best.l.toFixed(1), y: +best.t.toFixed(1), w: +best.W.toFixed(1), h: +best.H.toFixed(1) },
  }
  if (best.soft) pose.softCuts = best.soft
  if (best.cuts.length) {
    console.warn(`\nfootage: ${name}: every framing cuts something; least: ${best.cuts.length} at`, best.cuts.map((r) => `${r.x.toFixed(0)},${r.y.toFixed(0)} ${r.w.toFixed(0)}x${r.h.toFixed(0)}`).join('; '))
    pose.cuts = best.cuts.length
  }
  return pose
}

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
      // a wheel event scrolls at once, so the recorder's per-frame wheel steps are the motion
      '--disable-smooth-scrolling',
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
        { name: 'prefers-color-scheme', value: 'dark' },
        { name: 'prefers-reduced-motion', value: 'no-preference' },
      ],
    })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK })
    // The editor's own settings, pinned: language, T3 dark obsidian palette.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('mir-prefs', JSON.stringify({ theme: 'dark', lang: ${JSON.stringify(LANG)}, scheme: 'codex' })) } catch {}`,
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
        return !!(d && d.querySelector('.milkdown .ProseMirror') && d.querySelector('.milkdown').innerText.includes(${JSON.stringify(FIND.title)}))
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
    // The browser's caret blinks on the wall clock: hidden here, drawn by the composition
    // from the position logged each frame (__demo.caret). Also align the editor's dark
    // surface, selection highlight and flash glow with T3 Code's obsidian dark theme.
    const DEMO_DARK_CSS = `
      :root[data-scheme='codex'][data-theme='dark'] {
        --bg: #0c0d11;
        --bg-soft: #12141b;
        --surface-low: #101218;
        --line: rgba(255, 255, 255, 0.08);
        --line-strong: rgba(255, 255, 255, 0.14);
        --fg: #eef2f8;
        --fg-2: #9ba4b5;
        --fg-3: #646e7f;
        --accent: #38bdf8;
        --accent-soft: rgba(56, 189, 248, 0.16);
        --hover: #1d212c;
        --selected: #284266;
        --secondary: #1e222d;
        --inline-code: #bae6fd;
        --inline-area: #161b26;
        --hl: rgba(56, 189, 248, 0.24);
        --flash: rgba(56, 189, 248, 0.22);
        --ok: #34d399;
      }
      .ProseMirror, .qp textarea { caret-color: transparent !important; }
      .ProseMirror ::selection, .ProseMirror::selection { background: #29466e !important; color: #f8fafc !important; }
      .milkdown .milkdown-toolbar {
        background: #151822 !important;
        border: 1px solid rgba(255, 255, 255, 0.13) !important;
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.6) !important;
      }
      .milkdown .milkdown-toolbar .toolbar-item { color: #cbd5e1 !important; }
      .milkdown .milkdown-toolbar .toolbar-item svg { fill: currentColor !important; }
      .milkdown .milkdown-toolbar .toolbar-item.active {
        background: rgba(56, 189, 248, 0.18) !important;
        color: #7dd3fc !important;
      }
      .milkdown .milkdown-toolbar .toolbar-item[data-toolbar-item='mir-quote'] {
        background: rgba(56, 189, 248, 0.18) !important;
        color: #f1f5f9 !important;
        border: 1px solid rgba(56, 189, 248, 0.34) !important;
      }
      .milkdown .milkdown-toolbar .toolbar-item[data-toolbar-item='mir-quote'] svg { color: #38bdf8 !important; fill: #38bdf8 !important; }
      .qp {
        background: #13161f !important;
        border-color: rgba(56, 189, 248, 0.32) !important;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255,255,255,0.04) inset !important;
      }
      .mir-flash-block {
        outline: 1.5px solid #38bdf8 !important;
        box-shadow: 0 0 24px rgba(56, 189, 248, 0.28), inset 0 0 0 1px rgba(125, 211, 252, 0.28) !important;
        border-radius: 6px !important;
      }
    `
    await inEditor(`(d.head.append(Object.assign(d.createElement('style'), { textContent: ${JSON.stringify(DEMO_DARK_CSS)} })), true)`)
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const caretColor = await inEditor(`w.getComputedStyle(d.querySelector('.ProseMirror')).color`)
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
      poses: {}, // per hold: the camera pose picked by frameHold()
      toasts: [], // [frame, x, y, w, h] for each editor toast on screen
      caret: [], // per frame: [x, y, h] of the editor's text caret in stage px, or null
      caretColor,
      quotes: [], // the quotes as the chat staged them: { n, lines }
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
      const { toasts, caret } = await evaluate(`__demo.tick(${(f * FRAME_MS).toFixed(3)})`)
      for (const r of toasts) timeline.toasts.push([f, ...r])
      timeline.caret.push(caret)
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
    // `side`: clear a toast by stepping left rather than rising (when what would sit
    // under a risen caption matters more than the chat's prompt box)
    const caption = (n, side = false) => timeline.captions.push({ f, n, ...(side ? { side: true } : {}) })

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
    // Key by key at a human rhythm: a little variation, a beat longer after a space or
    // a stop, now and then a short hesitation. An array is typed through an input
    // method: each item is one commit (a word), with the pause a word takes.
    const type = async (what, base = 5) => {
      const parts = Array.isArray(what) ? what : [...what]
      for (const ch of parts) {
        input('Input.insertText', { text: ch })
        const word = Array.isArray(what) && ch.length > 1
        let n = base * (word ? 2.4 : 1) + (rand() - 0.5) * base * 0.5
        if (ch === ' ') n += base * 0.35
        if (/[.,;:!?，。；：]$/.test(ch)) n += base * 0.9
        if (rand() < 0.06) n += base * 0.8
        await hold(Math.max(2, Math.round(n)))
      }
    }
    const CMD_L = { key: 'l', code: 'KeyL', vk: 76, modifiers: 4 }
    const ENTER = { key: 'Enter', code: 'Enter', vk: 13 }
    const editorRect = (sel, pick = '') =>
      inEditor(`(() => { const el = ${pick || `d.querySelector(${JSON.stringify(sel)})`}; return el ? __demo.rect(el.getBoundingClientRect()) : null })()`)
    const hostRect = (sel) => evaluate(`__demo.rect(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(), false)`)

    // A hold's pose: what the camera must hold, inside one panel, nothing cut.
    const EDITOR = [STAGE.chatWidth, STAGE.width]
    const CHAT = [0, STAGE.chatWidth]
    const pointerInk = () => ({ x: cursor.x - 2, y: cursor.y - 2, w: 21, h: 30 })
    // where the editor's toasts appear (bottom centre of the editor), kept clear of edges
    const toastZone = async () => {
      const o = await evaluate(`__demo.rect(document.querySelector('#editor').getBoundingClientRect(), false)`)
      return { x: o.x + o.w / 2 - 170, y: STAGE.height - 58, w: 340, h: 46 }
    }
    const poseFor = async (name, target, region, zoom, more = []) => {
      const ink = [...(await evaluate('__demo.ink()')), pointerInk(), ...more]
      const zMin = Math.max(zoom, STAGE.width / (region[1] - region[0]))
      // a panel-wide bar counts from the panel's edge
      const x0 = Math.max(target.x, region[0])
      const x1 = Math.min(target.x + target.w, region[1])
      timeline.poses[name] = frameHold(name, { ...target, x: x0, w: x1 - x0 }, ink, { region, zMin, zMax: zMin + 0.4 })
      return ink
    }
    const wheel = async (dy, n) => {
      let sent = 0
      for (let i = 1; i <= n; i++) {
        const to = Math.round(dy * easeInOut(i / n))
        if (to !== sent) input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cursor.x, y: cursor.y, deltaX: 0, deltaY: to - sent })
        sent = to
        await frame()
      }
    }

    // ======================================================================
    // Beat 1: the whole frame, still; then the pointer comes in.
    // ======================================================================
    caption(1)
    mark('beat1')
    await hold(22)
    const overviewP = `[...d.querySelectorAll('.milkdown .ProseMirror p')].find((el) => el.textContent.includes(${JSON.stringify(FIND.overview)}))`
    const pEnd = await inEditor(`__demo.textEdge(${overviewP}, true)`)
    mark('enter')
    await moveTo(pEnd.x, pEnd.y, 34)
    await hold(6)

    // ======================================================================
    // Beat 2: click into the paragraph, push in, type at a person's pace; the unsaved
    // dot comes up by the file name, then the real autosave: Saving…, Saved.
    // ======================================================================
    mark('beat2')
    mark('typingPush')
    await click()
    // the pointer steps off the line so the words it types stay in view
    await moveTo(pEnd.x + 30, pEnd.y + 46, 22)
    // typing starts as the push lands
    await hold(Math.max(0, CAM.pushFrames - 5 - 22))
    await type(TYPED_SENTENCE, LANG === 'zh' ? 5 : 4)
    mark('typed')
    await until('autosave', async () =>
      (await fs.readFile(docPath, 'utf8')).includes(text(TYPED_SENTENCE).trim()) &&
      (await inEditor(`!w.__mir.hasLocalEdits() && d.querySelector('#dirty').hidden && d.querySelector('#status').classList.contains('ok')`)),
    )
    mark('saved')
    timeline.rects.typing = await inEditor(`__demo.union([__demo.rect(${overviewP}.getBoundingClientRect()), __demo.rect(d.querySelector('#status').parentElement.getBoundingClientRect())])`)
    await poseFor('typing', timeline.rects.typing, EDITOR, CAM.editorZoom)
    await hold(28)
    mark('typingPull')

    // ======================================================================
    // Beat 3: two rounds of select, ⌘L, an instruction, ↵. Each quote becomes a chip
    // in the chat; the second waits beside the first, and both go in one message.
    // ======================================================================
    const items = `[...d.querySelectorAll('.milkdown .ProseMirror li p')]`
    const firstItem = `${items}.find((el) => el.textContent.includes(${JSON.stringify(FIND.first)}))`
    const lastItem = `${items}.find((el) => el.textContent.includes(${JSON.stringify(FIND.last)}))`
    const retryP = `[...d.querySelectorAll('.milkdown .ProseMirror p')].find((el) => el.textContent.includes(${JSON.stringify(FIND.retry)}))`
    // scroll so a heading sits in the upper part, with room for the popover under its
    // passage; the page scrolls while the camera pulls back
    const scrollToHeading = (heading, dur) =>
      inEditor(`(() => {
        const h = [...d.querySelectorAll('.milkdown .ProseMirror h2')].find((el) => el.textContent.includes(${JSON.stringify(heading)}))
        const sc = d.querySelector('#scroller')
        __demo.scroll(sc, h.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 150, ${dur})
      })()`)
    const quoteRound = async (n, fromEl, toEl, instruction, dragFrames) => {
      const dragFrom = await inEditor(`__demo.textEdge(${fromEl}, false)`)
      const dragTo = await inEditor(`__demo.textEdge(${toEl}, true)`)
      dragFrom.x -= 1
      // the camera pushes in while the pointer travels to the passage
      mark(`push${n}`)
      await moveTo(dragFrom.x, dragFrom.y, CAM.pushFrames)
      await hold(6)
      // a real drag: press, travel, release
      timeline.clicks.push({ f, x: cursor.x, y: cursor.y, drag: true })
      cursor.down = true
      mouse('mousePressed', { clickCount: 1 })
      await hold(3)
      {
        const x0 = cursor.x
        const y0 = cursor.y
        for (let i = 1; i <= dragFrames; i++) {
          const p = easeInOut(i / dragFrames)
          cursor.x = x0 + (dragTo.x - x0) * p
          cursor.y = y0 + (dragTo.y - y0) * p
          mouse('mouseMoved')
          await frame()
        }
      }
      await hold(3)
      cursor.down = false
      mouse('mouseReleased', { clickCount: 1 })
      mark(`selected${n}`)
      await hold(16)
      // the selection toolbar is up now; the framing must hold it too
      const toolbarInk = (await evaluate('__demo.ink()')).filter((r) => r.y < dragFrom.y)
      await press(CMD_L, ['⌘', 'L'])
      await until('quote popover', () => inEditor(`!!d.querySelector('.qp textarea')`))
      mark(`popover${n}`)
      await hold(10)
      await type(instruction, LANG === 'zh' ? 3.8 : 3.0)
      timeline.rects[`sel${n}`] = await inEditor(`__demo.union([__demo.rect(${fromEl}.getBoundingClientRect()), __demo.rect(${toEl}.getBoundingClientRect()), __demo.rect(d.querySelector('.qp').getBoundingClientRect())])`)
      await poseFor(`sel${n}`, timeline.rects[`sel${n}`], EDITOR, CAM.editorZoom, [...toolbarInk, await toastZone()])
      mark(`typed${n}`)
      await hold(24)
      await press(ENTER, ['↵'])
      mark(`enter${n}`)
      await until('quote sent', () => inEditor(`!d.querySelector('.qp') && !!d.querySelector('#toasts .toast')`))
      const prompt = text(instruction)
      const queued = await (async () => {
        for (let i = 0; i < 120; i++) {
          const q = await apiFetch('/api/quotes?mod=demo')
          const hit = q.quotes.find((x) => x.prompt === prompt)
          if (hit) return { all: q.quotes, hit }
          await frame()
        }
        throw new Error('quote never reached the queue')
      })()
      // Play the mod: take the quote, write the chip into the box, acknowledge it.
      await hold(8)
      const q = queued.hit
      const num = await evaluate(`chat.stage(${JSON.stringify({ name: path.basename(q.source || docPath), lines: q.lines || '', text: q.text || '', prompt: q.prompt })})`)
      if (num !== n) throw new Error(`chip ${n} came out as ${num}`)
      mark(`chip${n}`)
      await apiFetch('/api/quotes/ack', 'POST', { ids: queued.all.map((x) => x.id) })
      timeline.quotes.push({ n, lines: q.lines, source: path.basename(q.source || docPath) })
    }

    mark('beat3')
    caption(2)
    await scrollToHeading(FIND.retryHeading, 560)
    await hold(28)
    await quoteRound(1, retryP, retryP, RETRY.instruction, 28)
    // Out to the whole frame as chip 1 lands in the chat, and down to the checklist.
    mark('pull1')
    caption(3)
    await hold(6)
    await scrollToHeading(FIND.checklist, 660)
    await hold(30)
    await quoteRound(2, firstItem, lastItem, INSTRUCTION, 40)
    await hold(14)

    // pan to the chat, the pointer goes with it to the band: one pill, then the other
    mark('pan')
    caption(4)
    const pills = await evaluate(`[...document.querySelectorAll('#band .pill')].map((el) => __demo.rect(el.getBoundingClientRect(), false))`)
    const at = (r) => [r.x + r.w * 0.55, r.y + r.h * 0.6]
    await moveTo(...at(pills[0]), CAM.panFrames + 2)
    await evaluate(`chat.hover(1)`)
    await frame()
    mark('hover1')
    await hold(34)
    await moveTo(...at(pills[1]), 14)
    await evaluate(`chat.hover(2)`)
    await frame()
    mark('hover2')
    await hold(6)
    timeline.rects.chat = await evaluate(`__demo.union([__demo.rect(document.querySelector('#band').getBoundingClientRect(), false), __demo.rect(document.querySelector('#box').getBoundingClientRect(), false)])`)
    await poseFor('chat', timeline.rects.chat, CHAT, 1)
    await hold(34)
    const sendBtn = await hostRect('#send')
    await evaluate(`chat.hover(0)`)
    await moveTo(sendBtn.x + sendBtn.w / 2, sendBtn.y + sendBtn.h / 2, 22)
    await hold(4)
    await click()
    await until('sent', () => evaluate(`chat.sent`), 5)
    mark('sent')
    // The quotes have left the editor; a selection would otherwise sit over whatever
    // text the agent's edit puts there.
    await inEditor(`(w.getSelection()?.removeAllRanges(), true)`)

    // ======================================================================
    // Beat 4: the agent edits both places; the edit lands live, and md_locate takes
    // the person to each change in turn.
    // ======================================================================
    await hold(4)
    mark('beat4')
    // the prompt box is empty now; the edits landing in the editor are what to see
    caption(5, true)
    await evaluate(`chat.typing()`)
    // over the editor, low and to the right: clear of the passages the locates will show
    await moveTo(1150, 744, 36)
    await hold(12)
    // the agent's edit: the file on disk changes, the editor follows
    const before = await fs.readFile(docPath, 'utf8')
    if (!before.includes(CHECKLIST_BEFORE.join('\n'))) throw new Error('expected checklist block not found in saved file')
    if (!before.includes(RETRY.before)) throw new Error('expected retry paragraph not found in saved file')
    const after = before.replace(RETRY.before, RETRY.after).replace(CHECKLIST_BEFORE.join('\n'), CHECKLIST_AFTER.join('\n'))
    await fs.writeFile(docPath, after, 'utf8')
    const lines = after.split('\n')
    const retryLine = String(lines.indexOf(RETRY.after) + 1)
    const start = lines.indexOf(CHECKLIST_AFTER[0]) + 1
    const range = `${start}-${start + CHECKLIST_AFTER.length - 1}`
    await until('live update', () => inEditor(`d.querySelector('.milkdown').innerText.includes('webhook.async_delivery=false') && d.querySelector('.milkdown').innerText.includes(${JSON.stringify(FIND.retryChanged)})`), 300)
    mark('updated')
    await evaluate(`chat.reply(${JSON.stringify([retryLine, range])})`)
    await hold(34)
    // Locate each changed passage in turn with auto-flash.
    const locate = async (n, lines, flashed) => {
      await apiFetch('/api/locate', 'POST', { path: docPath, lines })
      // the flash on this change (the last one may still be fading elsewhere)
      await until('locate flash', () => inEditor(`[...d.querySelectorAll('.mir-flash-block')].some((el) => el.textContent.includes(${JSON.stringify(flashed)}))`), 120)
      mark(`locate${n}`)
      await until('locate scroll', async () => !(await evaluate('__demo.busy()')), 120)
      mark(`settled${n}`)
    }
    await locate(1, retryLine, FIND.retryChanged)
    const retryChangedP = `[...d.querySelectorAll('.milkdown .ProseMirror p')].find((el) => el.textContent.includes(${JSON.stringify(FIND.retryChanged)}))`
    timeline.rects.locate1 = await inEditor(`__demo.rect(${retryChangedP}.getBoundingClientRect())`)
    await hold(46)
    await locate(2, range, FIND.changed[0])
    timeline.markers.locatePush = Math.max(timeline.markers.locate2, f - 8)
    // a hand at rest still moves a pixel or two; the editor re-reads what is under it
    cursor.x += 2
    cursor.y += 1
    mouse('mouseMoved')
    const changed = `[...d.querySelectorAll('.milkdown .ProseMirror li')].filter((el) => ${JSON.stringify(FIND.changed)}.some((s) => el.textContent.includes(s)))`
    timeline.rects.locate = await inEditor(`__demo.union(${changed}.map((el) => __demo.rect(el.getBoundingClientRect())))`)
    if (timeline.rects.locate.x == null) throw new Error('changed items not found after the edit')
    await poseFor('locate', timeline.rects.locate, EDITOR, CAM.editorZoom, [await toastZone()])
    await hold(CAM.pushFrames - 8 + 54)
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
