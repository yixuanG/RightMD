// Server-sent events: external edits, another window opening a file, and
// locate requests from the chat. Our own writes never come back here.
import { $, h, toast } from './dom.js'
import { api, auth } from './api.js'
import { app } from './state.js'
import { setStatus } from './status.js'

export function createEvents(ctx) {
  let source = null
  let sourcePath = null

  function connect() {
    if (source && sourcePath === app.path) return
    source?.close()
    sourcePath = app.path
    source = new EventSource(`/api/events${app.path ? `?path=${encodeURIComponent(app.path)}` : ''}`)
    source.onmessage = (m) => onEvent(JSON.parse(m.data))
    source.onerror = () => {
      // a 401 closes an EventSource for good; ask once so the banner explains why
      if (source.readyState === EventSource.CLOSED) api.get('/api/health').catch(() => {})
      setStatus(auth.lost ? '未授权' : '连接断开，重连中…', 'warn')
    }
    source.onopen = () => $('#status').textContent.startsWith('连接断开') && setStatus('')
  }

  async function onEvent(ev) {
    if (ev.type === 'file-changed' && ev.path === app.path) {
      const pending = ctx.files.opening()
      if (pending && pending.path !== ev.path) await pending.promise
      if (ev.path !== app.path || ev.hash === app.baseHash) return
      if (!ctx.editor.hasLocalEdits() && !app.saving) {
        await ctx.files.openFile(app.path, { keepScroll: true, refresh: true })
        if (app.baseHash === ev.hash) {
          flashChanged()
          toast('已同步磁盘上的改动')
        }
      } else {
        app.pendingDisk = { content: ev.content, hash: ev.hash }
        clearTimeout(app.saveTimer)
        ctx.banner.conflict('文件在磁盘上被改动了（可能是对话里的 Claude 改的），而你这边还有没保存的修改。')
      }
    } else if (ev.type === 'file-removed' && ev.path === app.path) {
      app.pendingDisk = { content: '', hash: null, missing: true }
      clearTimeout(app.saveTimer)
      ctx.banner.show(
        [
          h('span', {}, '文件已被删除或移走。'),
          h('div', { class: 'spacer' }),
          h(
            'button',
            { class: 'primary', onclick: () => ctx.files.save({ force: true }) },
            '用当前内容重新保存',
          ),
        ],
        'warn',
      )
    } else if (ev.type === 'open' && ev.path !== app.path) {
      ctx.files.openFile(ev.path)
    } else if (ev.type === 'locate') {
      if (ev.path !== app.path || ctx.files.opening()) await ctx.files.openFile(ev.path)
      if (ev.path !== app.path || app.loading) return
      requestAnimationFrame(() => {
        if (ev.path === app.path && !app.loading) ctx.locate.locate(ev.text, ev.lines)
      })
    } else if (ev.type === 'quote-delivered') {
      setStatus('引用已投递', 'ok')
      setTimeout(() => $('#status').textContent === '引用已投递' && setStatus(''), 2000)
    }
  }

  function flashChanged() {
    $('#editor').classList.remove('synced')
    void $('#editor').offsetWidth
    $('#editor').classList.add('synced')
  }

  return { connect, handle: onEvent }
}
