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
    const qr = await $.http.fetch(`${BASE}/api/quotes`)
    if (!qr.ok) throw new Error(`quotes ${qr.status}`)
    const { quotes } = JSON.parse(qr.text) as { quotes: Quote[] }
    const st = JSON.parse((await $.http.fetch(`${BASE}/api/state`)).text) as {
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
    }
    const prev = await read($, status)
    if (JSON.stringify(prev) !== JSON.stringify(next)) await update($, status, () => next)

    const done: number[] = []
    for (const q of quotes) {
      const text = formatQuote(q)
      if (q.mode === 'send') {
        void $.prompt.submit({ text })
      } else {
        const box = await $.prompt.read()
        const before = box.text.slice(0, box.cursor)
        const lead = before && !before.endsWith('\n') ? '\n' : ''
        const filled = await $.prompt.fill({ text: lead + text, mode: 'insert' })
        // a dialog holds the keys or no box yet: leave it queued, retry next tick
        if (!filled.isFilled && filled.refusal !== 'unanswered') break
      }
      done.push(q.id)
      await update($, delivered, (list) =>
        [...list, { id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: q.mode, at: Date.now() }].slice(-8),
      )
    }
    if (done.length)
      await $.http.fetch(`${BASE}/api/quotes/ack`, { method: 'POST', headers: H, body: JSON.stringify({ ids: done }) })
  } catch {
    failures += 1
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

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'md', description: '在侧栏 Markdown 编辑器里打开文件：/md <路径>，/md --new <路径> 新建' })
    await $.command.register({ name: 'md-locate', description: '在编辑器里定位并高亮一段原文：/md-locate <原文>' })
    await ensureServer($, e.cwd)
    $.clock.every(POLL_MS, () => poll($, e.cwd))
    return started
  })

  on('command.run', { command: 'md' }, async ($, e) => {
    let arg = e.args.trim()
    const create = /^--new\s+/.test(arg)
    if (create) arg = arg.replace(/^--new\s+/, '')
    if (arg) {
      let r: { ok: boolean; text: string }
      try {
        r = await $.http.fetch(`${BASE}/api/current`, { method: 'POST', headers: H, body: JSON.stringify({ path: arg, create }) })
      } catch (err) {
        return { text: `编辑器服务没起来：${String(err)}` }
      }
      if (!r.ok) {
        const msg = errText(r.text)
        return { text: msg.startsWith('not found') ? `没找到 ${arg}。要新建就用 /md --new ${arg}` : `打不开：${msg}` }
      }
    }
    await $.ui.open({ id: PANE, title: 'Markdown 编辑器' })
    return { text: arg ? `已在编辑器里打开 ${arg}：${BASE}/` : `Markdown 编辑器：${BASE}/` }
  })

  on('command.run', { command: 'md-locate' }, async ($, e) => {
    const s = await read($, status)
    const text = e.args.trim()
    if (!s.currentAbs || !text) return { text: '用法：/md-locate <要定位的原文>（在当前打开的文件里找）' }
    const r = await $.http.fetch(`${BASE}/api/locate`, { method: 'POST', headers: H, body: JSON.stringify({ path: s.currentAbs, text }) })
    return { text: r.ok ? `已在 ${s.current} 里定位` : `定位失败：${errText(r.text)}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const s = await read($, status)
    const list = await read($, delivered)
    const url = s.currentAbs ? `${BASE}/?file=${encodeURIComponent(s.currentAbs)}` : `${BASE}/`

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
        {s.pending > 0 && <Text>{s.pending} 条引用等待放进输入框</Text>}
        <Text dimColor>最近的引用</Text>
        {list.length === 0 && <Text dimColor>在编辑器里选中文字，点「AI 编辑」或按 ⌘L</Text>}
        {list
          .slice()
          .reverse()
          .map((d) => (
            <Text key={String(d.id)} dimColor>
              {d.mode === 'send' ? '已发送' : '已放入'} {d.source}
              {d.lines ? `:${d.lines}` : ''} {d.prompt ? `· ${d.prompt.slice(0, 40)}` : ''}
            </Text>
          ))}
      </Box>
    )
  })
}
