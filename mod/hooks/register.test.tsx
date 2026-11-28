import { expect, mock, test } from 'claude-code/testing'
import { parseLocate } from './register'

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
  const res = await $.tool.run({ tool: 'mcp__edit-in-claude__md_locate', path: 'mod/README.md', text: 'Mermaid 图表' })
  expect(res).toEqual({ result: 'shown in the editor: mod/README.md' })
  expect(located).toEqual({ path: 'mod/README.md', text: 'Mermaid 图表' })
})
