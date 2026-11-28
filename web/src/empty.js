// No file open yet: a card with the open button and the most recent files.
import { $, h, MOD } from './dom.js'
import { auth } from './api.js'
import { iconFiles } from './icons.js'

export function createEmpty(ctx) {
  async function show() {
    $('#body').hidden = true
    const empty = $('#empty')
    const itemsList = h('div', { class: 'empty-list' })
    empty.hidden = false
    empty.replaceChildren(
      h(
        'div',
        { class: 'empty-card' },
        h('h1', { class: 'empty-title' }, 'Markdown 编辑器'),
        h('button', { class: 'primary empty-open', onclick: () => ctx.picker.open() }, iconFiles(), '打开文件', h('kbd', {}, `${MOD}P`)),
        itemsList,
      ),
    )
    ctx.events.connect()
    const { root, items } = await ctx.picker.loadFileList().catch(() => ({ root: '', items: [] }))
    if (empty.hidden || !itemsList.isConnected) return
    const recent = items.filter((item) => item.recent)
    const candidates = recent.length ? recent : items
    if (candidates.length) {
      itemsList.replaceChildren(
        h('h2', { title: root }, recent.length ? '最近文件' : '项目文件'),
        ...candidates.slice(0, 8).map((it) => ctx.picker.fileRow(it, () => ctx.tabs.switchTo(it.path))),
      )
    } else if (!auth.lost) {
      itemsList.textContent = '在文件选择器里输入路径即可新建。'
    }
  }

  function hide() {
    $('#empty').hidden = true
    $('#body').hidden = false
  }

  return { show, hide }
}
