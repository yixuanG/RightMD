// The static page frame: title bar, tab strip, banner slot, editor area,
// outline rail, empty state and toast layer. Feature modules fill these in.
import { $, h, MOD } from './dom.js'
import { iconCode, iconFiles, iconOutline, iconSpark } from './icons.js'

export function buildShell(ctx) {
  document.body.append(
    h(
      'div',
      { id: 'shell' },
      h(
        'header',
        { id: 'bar' },
        h(
          'button',
          {
            class: 'ghost',
            id: 'btn-files',
            title: `打开文件 (${MOD}P)`,
            'aria-haspopup': 'dialog',
            onclick: () => ctx.picker.open(),
          },
          iconFiles(),
          h('span', { id: 'fname' }, '打开文件'),
          h('span', { id: 'dirty', title: '未保存', hidden: true }),
        ),
        h('div', { class: 'spacer' }),
        h('span', { id: 'status', role: 'status' }),
        h(
          'button',
          {
            class: 'ghost',
            id: 'btn-quote',
            title: `AI 编辑 (${MOD}L)`,
            'aria-label': 'AI 编辑',
            onpointerdown: (e) => e.preventDefault(),
            onclick: () => ctx.quote.open(),
          },
          iconSpark(),
          h('span', {}, 'AI 编辑'),
        ),
        h(
          'button',
          {
            class: 'ghost icon',
            id: 'btn-outline',
            title: '大纲',
            'aria-pressed': 'false',
            'aria-controls': 'outline',
            onclick: () => ctx.outline.toggle(),
          },
          iconOutline(),
        ),
        h(
          'button',
          {
            class: 'ghost icon',
            id: 'btn-source',
            title: '查看源码',
            'aria-pressed': 'false',
            onclick: () => ctx.source.toggle(),
          },
          iconCode(),
        ),
      ),
      h('nav', { id: 'tabs', 'aria-label': '打开的文件', hidden: true }),
      h('div', { id: 'banner', hidden: true }),
      h(
        'div',
        { id: 'body' },
        h('nav', { id: 'outline', 'aria-label': '文档大纲', hidden: true }),
        h('main', { id: 'scroller' }, h('div', { id: 'editor' }), h('pre', { id: 'source', hidden: true })),
      ),
      h('div', { id: 'empty', hidden: true }),
    ),
    h('div', { id: 'toasts', role: 'status' }),
  )
  return { $, root: $('#shell') }
}
