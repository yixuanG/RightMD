import { expect, mock, test } from 'claude-code/testing'
import { parseLocate, quoteRef } from './register'

const toolRow = {
  plugin: 'edit-in-claude',
  surface: 'desktop',
  component: 'ToolUse',
  requestId: 'markdown-write',
  props: {
    tool_use_id: 'markdown-write',
    tool: 'Write',
    input: { file_path: '/workspace/设计 方案.md' },
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
  },
} as const

test('successful Markdown writes add a clickable desktop editor link', async ($, on) => {
  on('state.get', () => ({
    value: {
      version: 1,
      value: { shape: 'status-1', value: { up: true, root: '/workspace', current: '', currentAbs: '', pending: 0 } },
    },
  }))
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>Original tool output</Text>
  })

  const row = await $.ui.mount(toolRow)
  expect(await row.find({ type: 'Text', text: 'Original tool output' })).toBeTruthy()
  const link = await row.find({ type: 'Link' })
  expect(link?.props.label).toBe('在 Markdown 编辑器打开')
  const target = new URL(String(link?.props.href))
  expect(target.hostname).toBe('localhost')
  expect(target.searchParams.get('file')).toBe(toolRow.props.input.file_path)
  await row.unmount()

  const failed = await $.ui.mount({ ...toolRow, props: { ...toolRow.props, isErrored: true } })
  expect(await failed.find({ type: 'Link' })).toBe(undefined)
  await failed.unmount()
})

test('locate accepts a quoted path with a line range or excerpt', () => {
  expect(parseLocate('"docs/设计 方案.md":12-14', '')).toEqual({ path: 'docs/设计 方案.md', text: '', lines: '12-14' })
  expect(parseLocate('"docs/设计 方案.md" 引用原文', '')).toEqual({ path: 'docs/设计 方案.md', text: '引用原文', lines: undefined })
})

test('a refused direct send stays queued and is acknowledged after the next typed prompt', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 1, source: 'sample.md', text: 'selected passage', prompt: 'Tighten this', lines: '12', mode: 'send' }
  let waiting = true
  let attachments: readonly string[] = []
  let typed = false
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/sample.md', currentRel: 'sample.md' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.submit', (_, e) => {
    if (!typed) return { drop: 'not accepted' }
    attachments = e.context ?? []
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(waiting).toBe(true)

  typed = true
  await $.prompt.submit({ text: 'Use this selection.', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(attachments).toEqual(['<selection_quote source="sample.md" lines="12">\nselected passage\n</selection_quote>\nTighten this'])
  expect(waiting).toBe(false)
})

test('md_locate tool forwards top-level path and text arguments to /api/locate', async ($, on) => {
  let located: Record<string, unknown> | null = null
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    if (new URL(e.url).pathname === '/api/locate' && typeof e.init?.body === 'string') {
      located = JSON.parse(e.init.body) as Record<string, unknown>
    }
    return { value: { status: 200, ok: true, headers: {}, text: '{"ok":true}' } }
  })
  const res = await $.tool.run({ tool: 'mcp__edit-in-claude__md_locate', tool_use_id: 'locate-1', path: 'mod/README.md', text: 'Mermaid 图表' })
  expect(res).toEqual({ result: 'shown in the editor: mod/README.md' })
  expect(located).toEqual({ path: 'mod/README.md', text: 'Mermaid 图表' })
})

test('quote references are short and numbered when the same passage repeats', () => {
  expect(quoteRef({ source: 'docs/plan.md', lines: '12-14' })).toBe('‹docs/plan.md:12-14›')
  expect(quoteRef({ source: 'notes.md' })).toBe('‹notes.md›')
  expect(quoteRef({ source: 'a.md', lines: '3' }, ['‹a.md:3›'])).toBe('‹a.md:3 #2›')
})

test('an inserted quote shows a reference and is attached when that prompt is sent', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 7, source: 'README.zh-CN.md', heading: '## 解决什么问题', text: '## 解决什么问题', prompt: '字体不要用仿宋', lines: '13', mode: 'insert' }
  let waiting = true
  let box = ''
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/README.zh-CN.md', currentRel: 'README.zh-CN.md' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_, e) => {
    box += e.text
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(box).toBe('‹README.zh-CN.md:13› 字体不要用仿宋')
  expect(waiting).toBe(false)

  await $.prompt.submit({ text: box, wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([
    '<selection_quote source="README.zh-CN.md" heading="## 解决什么问题" lines="13" ref="‹README.zh-CN.md:13›">\n## 解决什么问题\n</selection_quote>',
  ])

  // Sent once: the same reference typed again brings nothing along.
  await $.prompt.submit({ text: box, wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[1]).toEqual([])
})

test('a reference deleted from the prompt leaves its quote out', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 8, source: 'a.md', text: 'passage', prompt: '', lines: '2', mode: 'insert' }
  let waiting = true
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/a.md', currentRel: 'a.md' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', () => ({ isFilled: true }))
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  await $.prompt.submit({ text: 'never mind', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([])
})

test('a direct send carries the whole quote and stages nothing', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 9, source: 'b.md', text: 'passage', prompt: 'Fix it', lines: '4', mode: 'send' }
  let waiting = true
  const sent: { text: string; context: readonly string[] }[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/b.md', currentRel: 'b.md' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.submit', (_, e) => {
    sent.push({ text: e.text, context: e.context ?? [] })
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(waiting).toBe(false)
  expect(sent[0]?.text).toBe('<selection_quote source="b.md" lines="4">\npassage\n</selection_quote>\nFix it')
})

test('an expired staged quote is not attached', async ($, on) => {
  const clock = mock.clock(on)
  const old = [{ ref: '‹a.md:1›', quote: 'stale passage', at: Date.now() - 25 * 3600 * 1000 }]
  on('state.get', () => ({ value: { version: 1, value: { shape: 'staged-1', value: old } } }))
  let context: readonly string[] = ['unset']
  on('prompt.submit', (_, e) => {
    context = e.context ?? []
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({ text: '‹a.md:1› inspect', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(context).toEqual([])
})

