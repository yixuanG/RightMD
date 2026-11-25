// md-bridge: Claude Code mod for rea-md-editor.
// - starts the local bridge server (server/index.mjs) for the session
// - drains the editor's selection-quote queue into the main prompt box
//   ($.prompt.fill) or sends it straight away ($.prompt.submit)
// - a pane beside the chat: bridge status, current file, recent quotes
// - /md <path> opens a file in the editor, /md-locate <text> jumps back to a passage
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BridgeStatus, Delivered } from '../types'

const PANE = 'md-bridge'
const PORT = 4517
const BASE = `http://127.0.0.1:${PORT}`
const NODE = '/Users/mac/.nvm/versions/node/v24.22.3/bin/node'
const SERVER = '/Users/mac/Developer/opensource/rea-md-editor/server/index.mjs'
const H = { 'content-type': 'application/json', 'x-md-bridge': '1' }
const POLL_MS = 600
const BUILD = 'v5'
const TOOL = 'md_bridge_status'

const status = atom(
  { plugin: 'md-bridge', key: 'status' } as const,
  { up: false, root: '', current: '', currentAbs: '', pending: 0 } as BridgeStatus,
  { shape: 'status-1' },
)
const delivered = atom({ plugin: 'md-bridge', key: 'delivered' } as const, [] as Delivered[], {
  shape: 'delivered-1',
})

type Quote = {
  id: number
  source: string
  text: string
  prompt: string
  lines?: string
  heading?: string
  mode: 'insert' | 'send'
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

export function formatQuote(q: Quote): string {
  const a = [`source="${attr(q.source)}"`]
  if (q.heading) a.push(`heading="${attr(q.heading)}"`)
  if (q.lines) a.push(`lines="${attr(q.lines)}"`)
  const body = `<selection_quote ${a.join(' ')}>\n${q.text.replace(/<\/selection_quote>/g, '&lt;/selection_quote>')}\n</selection_quote>`
  return q.prompt ? `${body}\n${q.prompt}` : `${body}\n`
}

function errText(text: string): string {
  try {
    return (JSON.parse(text) as { error?: string }).error ?? text
  } catch {
    return text.slice(0, 200)
  }
}

// The bridge refuses /api calls without its per-instance token, which the server
// writes to ~/.claude/md-bridge/token-<port> (0600). Read it lazily; on a 401 the
// server was restarted with a new token, so read it again and retry once.
let token = ''
async function loadToken($: EngineInterface): Promise<string> {
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const home = env.HOME || '/Users/mac'
  const r = await $.process.run(['cat', `${home}/.claude/md-bridge/token-${PORT}`]).catch(() => null)
  token = r && r.exitCode === 0 ? r.stdout.trim() : ''
  return token
}
type Init = { method?: string; headers?: Record<string, string>; body?: string }
async function bridge($: EngineInterface, p: string, init: Init = {}) {
  const go = (t: string) => $.http.fetch(`${BASE}${p}`, { ...init, headers: { ...(init.headers ?? {}), 'x-md-bridge-token': t } })
  let r = await go(token || (await loadToken($)))
  if (r.status === 401) r = await go(await loadToken($))
  return r
}
const editorUrl = (file: string) => {
  const q = new URLSearchParams()
  if (token) q.set('t', token)
  if (file) q.set('file', file)
  const s = q.toString()
  return `${BASE}/${s ? `?${s}` : ''}`
}

// best effort: tell the bridge what happened, so delivery problems are visible from outside
async function report($: EngineInterface, body: Record<string, unknown>) {
  try {
    await bridge($, `/api/mod-report`, { method: 'POST', headers: H, body: JSON.stringify(body) })
  } catch {}
}

// quotes the prompt box would not take (desktop draws its own composer): they ride
// along with the next prompt the person sends, as context
const parked = new Set<number>()

let spawning = false
let polling = false
let failures = 0

async function ensureServer($: EngineInterface, cwd: string) {
  if (spawning) return
  spawning = true
  const base = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const env = { ...base, MD_BRIDGE_ROOT: cwd, MD_BRIDGE_PORT: String(PORT) }
  void (async () => {
    try {
      const child = $.process.spawn({ argv: [NODE, SERVER], env })
      for await (const { text } of child) $.ui.log(`md-bridge: ${text.trim()}`, { to: 'debug' })
    } catch (err) {
      $.ui.log(`md-bridge: server failed to start: ${String(err)}`, { to: 'debug' })
    } finally {
      spawning = false
    }
  })()
}

async function poll($: EngineInterface, cwd: string) {
  if (polling) return
  polling = true
  try {
    const qr = await bridge($, `/api/quotes?mod=${BUILD}`)
    if (!qr.ok) throw new Error(`quotes ${qr.status}`)
    const { quotes } = JSON.parse(qr.text) as { quotes: Quote[] }
    const st = JSON.parse((await bridge($, `/api/state`)).text) as {
      root: string
      current: string | null
      currentRel: string | null
    }
    failures = 0
    const next: BridgeStatus = {
      up: true,
      root: st.root,
      current: st.currentRel ?? '',
      currentAbs: st.current ?? '',
      pending: quotes.length,
      parked: quotes.filter((q) => parked.has(q.id)).length,
    }
    const prev = await read($, status)
    if (JSON.stringify(prev) !== JSON.stringify(next)) await update($, status, () => next)

    const done: number[] = []
    for (const q of quotes) {
      if (parked.has(q.id)) continue
      const text = formatQuote(q)
      if (q.mode === 'send') {
        void $.prompt.submit({ text })
      } else {
        void report($, { kind: 'try', id: q.id, build: BUILD })
        const box = await $.prompt.read()
        const before = box.text.slice(0, box.cursor)
        const lead = before && !before.endsWith('\n') ? '\n' : ''
        const filled = await $.prompt.fill({ text: lead + text, mode: 'insert' })
        void report($, { kind: 'fill', id: q.id, isFilled: filled.isFilled, refusal: filled.refusal ?? null, boxLen: filled.text.length })
        if (!filled.isFilled && filled.refusal === 'dialog') break // a dialog holds the keys: retry next tick
        if (!filled.isFilled && filled.refusal !== 'unanswered') {
          parked.add(q.id)
          continue
        }
      }
      done.push(q.id)
      await update($, delivered, (list) =>
        [...list, { id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: q.mode, at: Date.now() }].slice(-8),
      )
    }
    if (done.length)
      await bridge($, `/api/quotes/ack`, { method: 'POST', headers: H, body: JSON.stringify({ ids: done }) })
  } catch (err) {
    failures += 1
    void report($, { kind: 'error', error: String(err) })
    const prev = await read($, status)
    if (prev.up) await update($, status, (s) => ({ ...s, up: false }))
    // the bridge died: start it again after a few misses
    if (failures >= 3 && !spawning) {
      failures = 0
      await ensureServer($, cwd)
    }
  } finally {
    polling = false
  }
}

const LOCATE_USAGE =
  '用法：/md-locate <原文>（在当前文件里找）· /md-locate <文件>:<行号或 12-14> · /md-locate <文件> <原文>'
type LocateTarget = { path: string; text: string; lines?: string }
const FILE_ARG = /^(\S+\.(?:md|markdown|mdx|txt))(?::(\d+(?:-\d+)?))?(?:\s+([\s\S]*))?$/i

// "docs/a.md:12-14", "docs/a.md 原文" or just "原文" (in the file the editor shows)
export function parseLocate(args: string, current: string): LocateTarget | null {
  const a = args.trim()
  if (!a) return null
  const m = a.match(FILE_ARG)
  const rest = (m?.[3] ?? '').trim()
  if (m && (m[2] || rest)) return { path: m[1]!, text: rest, lines: m[2] }
  if (!current) return null
  return { path: current, text: a }
}

function locateIn($: EngineInterface, t: LocateTarget) {
  return bridge($, `/api/locate`, { method: 'POST', headers: H, body: JSON.stringify(t) })
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.tool.register({
      name: TOOL,
      description: 'md-bridge diagnostics: the side editor bridge status, quote queue and the last delivery reports. Read-only.',
      isDeferred: true,
    })
    await $.tool.register({
      name: 'md_locate',
      description:
        'Show a passage to the person in the md-bridge side Markdown editor: opens the file there if needed, scrolls to the passage and flashes it. Use after editing a file the person is looking at, to point at what changed. Give `text` (a verbatim excerpt) or `lines` ("12" or "12-14"), or both.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Markdown file, absolute or relative to the session root. Defaults to the file the editor shows.' },
          text: { type: 'string', description: 'A verbatim excerpt of the passage.' },
          lines: { type: 'string', description: 'Line or line range in the file, e.g. "12" or "12-14".' },
        },
      },
      isDeferred: true,
    })
    await $.command.register({ name: 'md', description: '在侧栏 Markdown 编辑器里打开文件：/md <路径>，/md --new <路径> 新建' })
    await $.command.register({ name: 'md-locate', description: '在编辑器里定位并高亮一段原文：/md-locate <原文>' })
    await ensureServer($, e.cwd)
    $.clock.every(POLL_MS, () => poll($, e.cwd))
    return started
  })

  on('tool.run', { tool: 'mcp__md-bridge__md_bridge_status' }, async ($) => {
    const r = await bridge($, `/api/mod-report`).catch((err: unknown) => ({ ok: false, text: String(err) }))
    return { result: JSON.stringify({ build: BUILD, parked: [...parked], bridge: r.ok ? JSON.parse(r.text) : r.text }) }
  })

  // Quotes the box would not take are attached to the person's next prompt.
  on('prompt.submit', async ($, e, next) => {
    const origin = (e as { origin?: { kind?: string } }).origin
    if (origin?.kind === 'plugin' || parked.size === 0) return next(e)
    let quotes: Quote[] = []
    try {
      const qr = await bridge($, `/api/quotes?mod=${BUILD}`)
      quotes = (JSON.parse(qr.text) as { quotes: Quote[] }).quotes.filter((q) => parked.has(q.id))
    } catch {
      return next(e)
    }
    if (!quotes.length) return next(e)
    const ids = quotes.map((q) => q.id)
    const ran = await next({ ...e, context: [...(e.context ?? []), ...quotes.map(formatQuote)] })
    ids.forEach((id) => parked.delete(id))
    void bridge($, `/api/quotes/ack`, { method: 'POST', headers: H, body: JSON.stringify({ ids }) })
    void report($, { kind: 'attached', ids })
    await update($, delivered, (list) =>
      [...list, ...quotes.map((q) => ({ id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: 'attach' as const, at: Date.now() }))].slice(-8),
    )
    return ran
  })

  on('command.run', { command: 'md' }, async ($, e) => {
    let arg = e.args.trim()
    const create = /^--new\s+/.test(arg)
    if (create) arg = arg.replace(/^--new\s+/, '')
    if (arg) {
      let r: { ok: boolean; text: string }
      try {
        r = await bridge($, `/api/current`, { method: 'POST', headers: H, body: JSON.stringify({ path: arg, create }) })
      } catch (err) {
        return { text: `编辑器服务没起来：${String(err)}` }
      }
      if (!r.ok) {
        const msg = errText(r.text)
        return { text: msg.startsWith('not found') ? `没找到 ${arg}。要新建就用 /md --new ${arg}` : `打不开：${msg}` }
      }
    }
    await $.ui.open({ id: PANE, title: 'Markdown 编辑器' })
    // the tokened link stays in the pane; the transcript only gets the bare address
    return { text: arg ? `已在编辑器里打开 ${arg}，点侧栏面板的「打开编辑器」` : `Markdown 编辑器：点侧栏面板的「打开编辑器」（${BASE}）` }
  })

  // /md-locate <原文>            in the file the editor shows
  // /md-locate docs/a.md:12-14   a line range, opening that file if needed
  // /md-locate docs/a.md <原文>  a passage in another file
  on('command.run', { command: 'md-locate' }, async ($, e) => {
    const s = await read($, status)
    const target = parseLocate(e.args, s.currentAbs)
    if (!target) return { text: LOCATE_USAGE }
    const r = await locateIn($, target)
    return { text: r.ok ? `已在 ${target.path === s.currentAbs ? s.current : target.path} 里定位` : `定位失败：${errText(r.text)}` }
  })

  on('tool.run', { tool: 'mcp__md-bridge__md_locate' }, async ($, e) => {
    const input = ((e as { input?: Record<string, unknown> }).input ?? {}) as { path?: string; text?: string; lines?: string }
    const s = await read($, status)
    const path = input.path || s.currentAbs
    if (!path || (!input.text && !input.lines)) return { result: 'need path (or a file open in the editor) and text or lines' }
    const r = await locateIn($, { path, text: input.text ?? '', lines: input.lines })
    return { result: r.ok ? `shown in the editor: ${path}` : `locate failed: ${errText(r.text)}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const s = await read($, status)
    const list = await read($, delivered)
    const url = editorUrl(s.currentAbs)

    return (
      <Box flexDirection="column">
        <Text>
          {s.up ? '● 编辑器服务运行中' : '○ 编辑器服务未连接，正在重试…'}
        </Text>
        {s.up && <Text dimColor>根目录 {s.root}</Text>}
        <Text>{s.current ? `当前文件 ${s.current}` : '还没打开文件：输入 /md <路径>'}</Text>
        <Box flexDirection="row">
          <Link href={url} label="打开编辑器" />
          <Text> </Text>
          <Button onPress={() => void $.process.run(['open', url])}>在浏览器打开</Button>
        </Box>
        {s.pending - (s.parked ?? 0) > 0 && <Text>{s.pending - (s.parked ?? 0)} 条引用等待放进输入框</Text>}
        {(s.parked ?? 0) > 0 && <Text>{s.parked} 条引用会随你下一条消息一起发给 Claude</Text>}
        <Text dimColor>最近的引用</Text>
        {list.length === 0 && <Text dimColor>在编辑器里选中文字，点「AI 编辑」或按 ⌘L</Text>}
        {list
          .slice()
          .reverse()
          .map((d) => (
            <Text key={String(d.id)} dimColor>
              {d.mode === 'send' ? '已发送' : d.mode === 'attach' ? '已随消息附上' : '已放入'} {d.source}
              {d.lines ? `:${d.lines}` : ''} {d.prompt ? `· ${d.prompt.slice(0, 40)}` : ''}
            </Text>
          ))}
      </Box>
    )
  })
}
