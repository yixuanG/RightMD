// edit-in-claude: Claude Code mod for edit-in-claude.
// - starts the local bridge server (server/index.mjs) for the session
// - drains the editor's selection-quote queue into the main prompt box
//   ($.prompt.fill) or sends it straight away ($.prompt.submit). The box gets a
//   short reference like ‹docs/plan.md:12-14›; the quoted passage itself is
//   attached as context when the prompt carrying that reference is sent.
// - a pane beside the chat: bridge status, current file, recent quotes
// - /md <path> opens a file in the editor, /md-locate <text> jumps back to a passage
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BridgeStatus, Delivered, Staged } from '../types'

const PLUGIN = 'edit-in-claude'
const PANE = 'edit-in-claude'
const PORT = 4517
const BASE = `http://127.0.0.1:${PORT}`
const H = { 'content-type': 'application/json', 'x-edit-in-claude': '1' }
const POLL_MS = 600
const BUILD = 'v7'
const TOOL = 'md_status'
const EDITABLE_FILE = /\.(md|markdown|mdx|txt)$/i

const status = atom(
  { plugin: 'edit-in-claude', key: 'status' } as const,
  { up: false, root: '', current: '', currentAbs: '', pending: 0 } as BridgeStatus,
  { shape: 'status-1' },
)
const delivered = atom({ plugin: 'edit-in-claude', key: 'delivered' } as const, [] as Delivered[], {
  shape: 'delivered-1',
})
// References put in the prompt box, waiting for the prompt that carries them.
// Kept in session state so a mod reload does not lose a quote already shown.
const staged = atom({ plugin: 'edit-in-claude', key: 'staged' } as const, [] as Staged[], { shape: 'staged-1' })
const STAGED_MAX = 20
const STAGED_TTL = 24 * 60 * 60 * 1000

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

// With `ref`, the quote is the context behind a reference in the prompt: it
// names the reference and leaves the instruction to the prompt itself.
export function formatQuote(q: Quote, ref?: string): string {
  const a = [`source="${attr(q.source)}"`]
  if (q.heading) a.push(`heading="${attr(q.heading)}"`)
  if (q.lines) a.push(`lines="${attr(q.lines)}"`)
  if (ref) a.push(`ref="${attr(ref)}"`)
  const body = `<selection_quote ${a.join(' ')}>\n${q.text.replace(/<\/selection_quote>/g, '&lt;/selection_quote>')}\n</selection_quote>`
  if (ref) return body
  return q.prompt ? `${body}\n${q.prompt}` : `${body}\n`
}

// The short form the prompt box shows: ‹path:lines›, numbered when the same
// passage is already waiting in the box.
export function quoteRef(q: Pick<Quote, 'source' | 'lines'>, taken: readonly string[] = []): string {
  const base = q.lines ? `${q.source}:${q.lines}` : q.source
  let ref = `‹${base}›`
  for (let n = 2; taken.includes(ref); n++) ref = `‹${base} #${n}›`
  return ref
}

async function stage($: EngineInterface, ref: string, quote: string) {
  const now = Date.now()
  await update($, staged, (list) =>
    [...list.filter((s) => now - s.at < STAGED_TTL), { ref, quote, at: now }].slice(-STAGED_MAX),
  )
}

function errText(text: string): string {
  try {
    return (JSON.parse(text) as { error?: string }).error ?? text
  } catch {
    return text.slice(0, 200)
  }
}

// The bridge refuses /api calls without its per-instance token, which the server
// writes to ~/.claude/edit-in-claude/token-<port> (0600). Read it lazily; on a 401 the
// server was restarted with a new token, so read it again and retry once.
let token = ''
async function loadToken($: EngineInterface): Promise<string> {
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const home = env.HOME
  if (!home) return ''
  const r = await $.process.run(['cat', `${home}/.claude/edit-in-claude/token-${PORT}`]).catch(() => null)
  const loaded = r?.exitCode === 0 ? r.stdout.trim() : ''
  if (loaded && token && loaded !== token) {
    parked.clear()
    pendingAck.clear()
  }
  if (loaded) token = loaded
  return loaded
}
type Init = { method?: string; headers?: Record<string, string>; body?: string }
async function bridge($: EngineInterface, p: string, init: Init = {}) {
  const go = (t: string) => $.http.fetch(`${BASE}${p}`, { ...init, headers: { ...(init.headers ?? {}), 'x-edit-in-claude-token': t } })
  const sentToken = token || (await loadToken($))
  const r = await go(sentToken)
  if (r.status !== 401) return r
  const refreshed = await loadToken($)
  // Acknowledgements refer to IDs in the previous instance's queue.
  if (!refreshed || (p === '/api/quotes/ack' && refreshed !== sentToken)) return r
  return go(refreshed)
}
const editorUrl = (file: string) => {
  const q = new URLSearchParams()
  if (token) q.set('t', token)
  if (file) q.set('file', file)
  const s = q.toString()
  return `http://localhost:${PORT}/${s ? `?${s}` : ''}`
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
const pendingAck = new Set<number>()
let acknowledging = false

async function flushAcks($: EngineInterface) {
  if (acknowledging || !pendingAck.size) return
  acknowledging = true
  const ids = [...pendingAck]
  try {
    const r = await bridge($, '/api/quotes/ack', { method: 'POST', headers: H, body: JSON.stringify({ ids }) })
    if (r.ok) ids.forEach((id) => { pendingAck.delete(id); parked.delete(id) })
  } catch {
    // Delivery already succeeded; retry only the acknowledgement on the next poll.
  } finally {
    acknowledging = false
  }
}

let spawning = false
let polling = false
let failures = 0
let launch: { node: string; server: string } | null = null
let launchError = ''

// Where the bridge lives is machine-specific, so it is resolved at runtime:
//   1. EDIT_IN_CLAUDE_SERVER from the session environment
//   2. ~/.claude/edit-in-claude/config.json, written by `npm run install-mod`
// EDIT_IN_CLAUDE_NODE overrides the node binary in either case.
export async function resolveLaunch($: EngineInterface): Promise<{ node: string; server: string } | null> {
  if (launch) return launch
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  if (env.EDIT_IN_CLAUDE_SERVER) {
    launch = { node: env.EDIT_IN_CLAUDE_NODE || 'node', server: env.EDIT_IN_CLAUDE_SERVER }
    return launch
  }
  const home = env.HOME || '~'
  const r = await $.process.run(['cat', `${home}/.claude/edit-in-claude/config.json`]).catch(() => null)
  if (r?.exitCode === 0) {
    try {
      const cfg = JSON.parse(r.stdout) as { server?: string; node?: string }
      if (cfg.server) {
        launch = { node: env.EDIT_IN_CLAUDE_NODE || cfg.node || 'node', server: cfg.server }
        return launch
      }
    } catch {}
  }
  launchError = `没有找到编辑器服务。先在仓库里运行 npm run install-mod，或设置 EDIT_IN_CLAUDE_SERVER=${home}/path/to/server/index.mjs`
  $.ui.log(`edit-in-claude: ${launchError}`, { to: 'debug' })
  return null
}

async function ensureServer($: EngineInterface, cwd: string) {
  if (spawning) return
  spawning = true
  const target = await resolveLaunch($)
  if (!target) {
    spawning = false
    return
  }
  const base = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const env = { ...base, EDIT_IN_CLAUDE_ROOT: cwd, EDIT_IN_CLAUDE_PORT: String(PORT) }
  void (async () => {
    try {
      const child = $.process.spawn({ argv: [target.node, target.server], env })
      for await (const { text } of child) $.ui.log(`edit-in-claude: ${text.trim()}`, { to: 'debug' })
    } catch (err) {
      $.ui.log(`edit-in-claude: server failed to start: ${String(err)}`, { to: 'debug' })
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
      parked: quotes.filter((q) => parked.has(q.id) && !pendingAck.has(q.id)).length,
    }
    const prev = await read($, status)
    if (JSON.stringify(prev) !== JSON.stringify(next)) await update($, status, () => next)

    for (const q of quotes) {
      if (parked.has(q.id) || pendingAck.has(q.id)) continue
      const ref = quoteRef(q, (await read($, staged)).map((s) => s.ref))
      const text = q.prompt ? `${ref} ${q.prompt}` : `${ref} `
      if (q.mode === 'send') {
        // Staged first: our own prompt.submit hook attaches it on the way out.
        await stage($, ref, formatQuote(q, ref))
        const result = await $.prompt.submit({ text: text.trimEnd() })
        if (result.drop !== undefined) {
          await update($, staged, (list) => list.filter((s) => s.ref !== ref))
          parked.add(q.id)
          void report($, { kind: 'send-refused', id: q.id })
          continue
        }
      } else {
        void report($, { kind: 'try', id: q.id, build: BUILD })
        const box = await $.prompt.read()
        const before = box.text.slice(0, box.cursor)
        const lead = before && !/\s$/.test(before) ? ' ' : ''
        const filled = await $.prompt.fill({ text: lead + text, mode: 'insert' })
        if (filled.isFilled) await stage($, ref, formatQuote(q, ref))
        void report($, { kind: 'fill', id: q.id, isFilled: filled.isFilled, refusal: filled.refusal ?? null, boxLen: filled.text.length })
        if (!filled.isFilled && filled.refusal === 'dialog') break // a dialog holds the keys: retry next tick
        if (!filled.isFilled) {
          parked.add(q.id)
          continue
        }
      }
      pendingAck.add(q.id)
      await update($, delivered, (list) =>
        [...list, { id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: q.mode, at: Date.now() }].slice(-8),
      )
    }
    await flushAcks($)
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
  '用法 /md-locate <原文> · /md-locate <文件>:12-14 · /md-locate <文件> <原文>（路径有空格时加双引号）'
type LocateTarget = { path: string; text: string; lines?: string }
const FILE_ARG = /^(?:"([^"\n]+\.(?:md|markdown|mdx|txt))"|(\S+\.(?:md|markdown|mdx|txt)))(?::(\d+(?:-\d+)?))?(?:\s+([\s\S]*))?$/i

// "docs/a.md:12-14", "docs/a.md 原文" or just "原文" (in the file the editor shows)
export function parseLocate(args: string, current: string): LocateTarget | null {
  const a = args.trim()
  if (!a) return null
  const m = a.match(FILE_ARG)
  const rest = (m?.[4] ?? '').trim()
  const file = m?.[1] ?? m?.[2]
  const lines = m?.[3]
  if (file && (lines || rest)) return { path: file, text: rest, lines }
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
      description: 'edit-in-claude diagnostics: the side editor bridge status, quote queue and the last delivery reports. Read-only.',
      isDeferred: true,
    })
    await $.tool.register({
      name: 'md_locate',
      description:
        'Show a passage to the person in the edit-in-claude side Markdown editor: opens the file there if needed, scrolls to the passage and flashes it. Use after editing a file the person is looking at, to point at what changed. Give `text` (a verbatim excerpt) or `lines` ("12" or "12-14"), or both.',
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

  on('tool.run', { tool: 'mcp__edit-in-claude__md_status' }, async ($) => {
    const r = await bridge($, `/api/mod-report`).catch((err: unknown) => ({ ok: false, text: String(err) }))
    return { result: JSON.stringify({ build: BUILD, parked: [...parked], bridge: r.ok ? JSON.parse(r.text) : r.text }) }
  })

  // Quotes the box would not take are attached to the person's next prompt.
  on('prompt.submit', async ($, e, next) => {
    const origin = e.origin
    const ours = origin?.kind === 'plugin' && origin.name === PLUGIN
    if (e.isMeta || (origin && !ours && !['composer', 'sdk', 'bridge'].includes(origin.kind))) return next(e)

    // References the person kept in the prompt bring their quote along.
    const hits = (await read($, staged)).filter((s) => e.text.includes(s.ref))
    const withRefs = hits.length ? { ...e, context: [...(e.context ?? []), ...hits.map((s) => s.quote)] } : e
    const unstage = async () => {
      if (hits.length) await update($, staged, (list) => list.filter((s) => !hits.some((h) => h.ref === s.ref)))
    }

    let quotes: Quote[] = []
    if (parked.size && !ours) {
      try {
        const qr = await bridge($, `/api/quotes?mod=${BUILD}`)
        quotes = (JSON.parse(qr.text) as { quotes: Quote[] }).quotes.filter((q) => parked.has(q.id) && !pendingAck.has(q.id))
      } catch {}
    }
    if (!quotes.length) {
      const ran = await next(withRefs)
      if (ran.drop === undefined) await unstage()
      return ran
    }
    const ids = quotes.map((q) => q.id)
    // 'unanswered' fills may already have landed in the person's draft.
    const extra = quotes.map((q) => formatQuote(q)).filter((text) => !e.text.includes(text.trimEnd()))
    const ran = await next(extra.length ? { ...withRefs, context: [...(withRefs.context ?? []), ...extra] } : withRefs)
    if (ran.drop !== undefined) return ran
    await unstage()
    ids.forEach((id) => pendingAck.add(id))
    void flushAcks($)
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
        return { text: launchError || `编辑器服务没起来：${String(err)}` }
      }
      if (!r.ok) {
        const msg = errText(r.text)
        return { text: msg.startsWith('not found') ? `没找到 ${arg}。要新建就用 /md --new ${arg}` : `打不开：${msg}` }
      }
    }
    await $.ui.open({ id: PANE, title: 'Markdown 编辑器' })
    return { text: arg ? `已选中 ${arg}。点侧栏的「打开编辑器」继续。` : '点侧栏的「打开编辑器」选文件。' }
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

  on('tool.run', { tool: 'mcp__edit-in-claude__md_locate' }, async ($, e) => {
    const raw = e as { path?: string; text?: string; lines?: string; input?: { path?: string; text?: string; lines?: string } }
    const input = raw.input ?? raw
    const s = await read($, status)
    const path = input.path || s.currentAbs
    if (!path || (!input.text && !input.lines)) return { result: 'need path (or a file open in the editor) and text or lines' }
    const r = await locateIn($, { path, text: input.text ?? '', lines: input.lines })
    return { result: r.ok ? `shown in the editor: ${path}` : `locate failed: ${errText(r.text)}` }
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool, input, isRunning, isErrored, isInterrupted } = e.props
    if (e.surface !== 'desktop' || isRunning || isErrored || isInterrupted || (tool !== 'Write' && tool !== 'Edit')) return next(e)
    const file = (input as { file_path?: unknown } | null)?.file_path
    if (typeof file !== 'string' || !EDITABLE_FILE.test(file)) return next(e)
    const s = await read($, status)
    if (!s.up) return next(e)
    const { Box, Text, Link } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        <Text><Link href={editorUrl(file)} label="在 Markdown 编辑器打开" /></Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const s = await read($, status)
    const list = await read($, delivered)
    const url = editorUrl(s.currentAbs)

    return (
      <Box flexDirection="column">
        <Text>
          {s.up ? '● 编辑器服务运行中' : launchError ? `○ ${launchError}` : '○ 编辑器服务未连接，正在重试…'}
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
