// "AI 编辑": select text, write one instruction, send it to the chat.
// The popover sits next to the selection, follows scrolling, and refuses to
// submit if the document moved under it or the file has unsaved problems.
import { $, h, toast, MOD } from './dom.js'
import { api } from './api.js'
import { hlKey } from './editor.js'
import { iconClose, iconSend } from './icons.js'
import { app } from './state.js'

export function createQuote(ctx) {
  let ui = null

  function open() {
    if (ui) return ui.input.focus()
    const info = ctx.editor.selection()
    if (!info) return toast('先选中一段文字')

    const { view, from, to, text, lines, heading } = info
    const source = app.path
    const selectedDoc = view.state.doc
    const lifecycle = new AbortController()
    const { signal } = lifecycle
    ctx.locate.cancelPendingClear()
    view.dispatch(view.state.tr.setMeta(hlKey, { from, to, cls: 'rea-hl' }))
    const input = h('textarea', { rows: 2, 'aria-label': '给 Claude 的修改要求', placeholder: '这段要怎么改？' })
    const error = h('div', { class: 'qp-error', role: 'status', hidden: true })
    const addBtn = h('button', { class: 'primary', title: '加入对话 (↵)', onclick: () => submit('insert') }, '加入对话')
    const sendBtn = h(
      'button',
      { class: 'ghost', title: `直接发送 (${MOD}↵)`, onclick: () => submit('send') },
      iconSend(),
      '直接发送',
    )
    const box = h(
      'div',
      { class: 'qp', role: 'dialog', 'aria-label': 'AI 编辑' },
      h(
        'div',
        { class: 'qp-head' },
        h('strong', {}, 'AI 编辑'),
        h(
          'button',
          { class: 'ghost icon', title: '关闭 (Esc)', 'aria-label': '关闭 AI 编辑', onclick: () => close(true) },
          iconClose(),
        ),
      ),
      h(
        'blockquote',
        { class: 'qp-quote' },
        h('div', { class: 'qp-location', title: app.rel }, `${app.name}${lines ? `:${lines}` : ''}`),
        h('div', { class: 'qp-text' }, text.replace(/\s+/g, ' ').slice(0, 240)),
      ),
      input,
      error,
      h(
        'div',
        { class: 'qp-footer' },
        h('span', { class: 'qp-hint' }, '⇧↵ 换行'),
        h('div', { class: 'qp-actions' }, sendBtn, addBtn),
      ),
    )
    ui = { box, input, lifecycle, view }
    document.body.append(box)

    function place() {
      if (view.isDestroyed) return close()
      const range = hlKey.getState(view.state).find()[0]
      const viewportBottom = visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight
      const minTop = Math.max(visualViewport?.offsetTop ?? 0, $('#bar').getBoundingClientRect().bottom) + 8
      box.style.maxHeight = `${Math.max(0, viewportBottom - minTop - 8)}px`
      const start = view.coordsAtPos(range?.from ?? view.state.selection.from)
      const end = view.coordsAtPos(range?.to ?? view.state.selection.to, -1)
      const left = Math.max(12, Math.min(start.left, innerWidth - box.offsetWidth - 12))
      const bottom = viewportBottom - box.offsetHeight - 8
      const top = end.bottom + 8 <= bottom ? end.bottom + 8 : start.top - box.offsetHeight - 8
      box.style.left = `${left}px`
      box.style.top = `${Math.max(minTop, Math.min(top, bottom))}px`
    }

    input.addEventListener('input', () => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(132, input.scrollHeight)}px`
      error.hidden = true
      place()
    })
    box.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
      if (e.target !== input || e.key !== 'Enter' || e.shiftKey) return
      e.preventDefault()
      void submit(e.metaKey || e.ctrlKey ? 'send' : 'insert')
    })
    addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) close() }, { capture: true, signal })
    $('#scroller').addEventListener('scroll', place, { passive: true, signal })
    addEventListener('resize', place, { signal })
    visualViewport?.addEventListener('resize', place, { signal })
    place()
    input.focus({ preventScroll: true })

    function showError(message) {
      error.textContent = message
      error.hidden = false
      if (box.isConnected) place()
    }

    async function submit(mode) {
      if (addBtn.disabled) return
      const prompt = input.value.trim()
      if (mode === 'send' && !prompt) {
        showError('写一句修改要求，或只把选区加入对话。')
        input.focus()
        return
      }
      addBtn.disabled = sendBtn.disabled = true
      box.setAttribute('aria-busy', 'true')
      error.hidden = true
      try {
        if (app.path === source && ctx.editor.hasLocalEdits()) await ctx.files.save({ quiet: true })
        if (signal.aborted) return
        if (!view.state.doc.eq(selectedDoc)) return showError('原文已更新。请重新选择要引用的段落。')
        if (app.pendingDisk || ctx.editor.hasLocalEdits()) {
          showError('先解决当前文件的保存问题，再提交引用。')
          return
        }
        await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, mode })
        toast('引用已加入对话队列', 'ok')
        if (ui?.box === box) close(true)
      } catch (e) {
        showError(`提交失败。${e.message}`)
      } finally {
        addBtn.disabled = sendBtn.disabled = false
        box.removeAttribute('aria-busy')
      }
    }
  }

  function close(refocus = false) {
    if (!ui) return
    const { box, lifecycle, view } = ui
    ui = null
    lifecycle.abort()
    box.remove()
    if (!view.isDestroyed) {
      view.dispatch(view.state.tr.setMeta(hlKey, null))
      if (refocus) view.focus()
    }
  }

  return { open, close }
}
