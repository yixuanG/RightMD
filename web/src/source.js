// Read-only Markdown source view, with the same text the editor would save.
import { $ } from './dom.js'
import { app } from './state.js'

export function createSource(ctx) {
  function toggle() {
    const src = $('#source')
    src.hidden = !src.hidden
    $('#editor').hidden = !src.hidden
    $('#btn-source').classList.toggle('on', !src.hidden)
    $('#btn-source').setAttribute('aria-pressed', String(!src.hidden))
    if (!src.hidden) {
      ctx.quote.close()
      render()
    }
  }

  function render(text) {
    $('#source').textContent = text ?? (app.preserver ? ctx.editor.output().text : '')
  }

  return { toggle, render }
}
