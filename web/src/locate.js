// Jump back to a passage: /md-locate from the mod, or the locate event from
// another window. Matches the excerpt block by block, falling back to a line
// range mapped through the preserver's block table.
import { $, scrollBehavior, toast } from './dom.js'
import { hlKey } from './editor.js'
import { findLocateMatch } from './locate-match.js'
import { lineAt } from './preserve.js'
import { app } from './state.js'
import { t } from './i18n.js'

// Resolves once every image has loaded or failed, or after `ms`.
function settled(images, ms) {
  const each = images.map(
    (img) =>
      new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true })
        img.addEventListener('error', resolve, { once: true })
      }),
  )
  return Promise.race([Promise.all(each), new Promise((resolve) => setTimeout(resolve, ms))])
}

export function createLocate(ctx) {
  let clearTimer
  let latest = 0
  let flashAlt = false
  let activeCodeFlashes = []

  function clearCodeFlashes() {
    for (const el of activeCodeFlashes) el.classList?.remove('rmd-cm-flash', 'mir-flash-alt')
    activeCodeFlashes = []
  }

  function applyCodeLineFlashes(blockDom, lineStart, lineEnd, alt) {
    if (!blockDom || typeof blockDom.querySelectorAll !== 'function') return null
    const cmLines = blockDom.querySelectorAll('.cm-content > .cm-line')
    if (!cmLines.length) return null
    const start = Math.max(0, Math.min(lineStart, cmLines.length - 1))
    const end = Math.max(start, Math.min(lineEnd, cmLines.length - 1))
    for (let i = start; i <= end; i++) {
      cmLines[i].classList.add('rmd-cm-flash')
      if (alt) cmLines[i].classList.add('mir-flash-alt')
      activeCodeFlashes.push(cmLines[i])
    }
    return cmLines[start] || null
  }

  function cancelPendingClear() {
    clearTimeout(clearTimer)
    clearCodeFlashes()
  }

  // Scrolls `target` to the middle. Images still loading (a file that was just opened)
  // push it down when they arrive, so it scrolls again then, unless the person has
  // scrolled or another locate has come since.
  function reveal(view, target) {
    const scroll = () => target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
    scroll()
    const run = ++latest
    const loading = [...view.dom.querySelectorAll('img')].filter((img) => !img.complete)
    if (!loading.length) return
    let moved = false
    const stop = () => {
      moved = true
    }
    const sc = $('#scroller')
    const inputs = ['wheel', 'touchmove', 'pointerdown']
    for (const type of inputs) sc.addEventListener(type, stop, { passive: true })
    addEventListener('keydown', stop)
    settled(loading, 3000).then(() => {
      for (const type of inputs) sc.removeEventListener(type, stop)
      removeEventListener('keydown', stop)
      if (!moved && run === latest && !view.isDestroyed && target?.isConnected) scroll()
    })
  }

  function locate(text, lines) {
    if (!app.crepe || app.loading) return
    if (!$('#source').hidden) ctx.source.toggle()
    ctx.quote.close()
    clearCodeFlashes()
    const view = ctx.editor.view()
    const doc = view.state.doc
    const out = lines ? ctx.editor.output() : null
    if (lines && out) {
      const [first, last = first] = String(lines).split('-').map(Number)
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || first > out.text.split('\n').length) {
        if (!text) return toast(t('locate.noLine'))
      }
    }
    const match = findLocateMatch(doc, { text, lines, out })
    if (!match) return toast(lines && !text ? t('locate.noText') : t('locate.notFound'))

    flashAlt = !flashAlt
    const altSuffix = flashAlt ? ' mir-flash-alt' : ''
    let meta
    let target
    if (match.kind === 'inline') {
      meta = { from: match.from, to: match.to, cls: `mir-flash${altSuffix}` }
      const node = view.domAtPos(match.from).node
      target = node.nodeType === 1 ? node : node.parentElement
    } else if (match.kind === 'code') {
      meta = { blocks: [[match.pos, match.pos + match.nodeSize]], cls: `mir-flash-block${altSuffix}` }
      const blockDom = view.nodeDOM(match.pos)
      target = applyCodeLineFlashes(blockDom, match.lineStart, match.lineEnd, flashAlt) || blockDom
    } else if (match.kind === 'blocks') {
      meta = { blocks: match.blocks, cls: `mir-flash-block${altSuffix}` }
      const firstBlockPos = match.blocks[0][0]
      const blockDom = view.nodeDOM(firstBlockPos)
      target = blockDom
      if (lines && out && match.blocks.length === 1) {
        const node = doc.nodeAt(firstBlockPos)
        if (node && (node.type.name === 'code_block' || node.type.name === 'codeBlock')) {
          let blockIdx = -1
          doc.forEach((_n, pos, index) => {
            if (pos === firstBlockPos) blockIdx = index
          })
          const range = blockIdx >= 0 ? out.blocks[blockIdx] : null
          if (range) {
            const topLine = lineAt(out.text, range[0])
            const [l1, l2 = l1] = String(lines).split('-').map(Number)
            if (Number.isInteger(l1) && Number.isInteger(l2)) {
              const lineTarget = applyCodeLineFlashes(blockDom, l1 - (topLine + 1), l2 - (topLine + 1), flashAlt)
              if (lineTarget) target = lineTarget
            }
          }
        }
      }
    }
    clearTimeout(clearTimer)
    view.dispatch(view.state.tr.setMeta(hlKey, meta))
    reveal(view, target)
    clearTimer = setTimeout(() => {
      clearCodeFlashes()
      if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(hlKey, null))
    }, 2500)
  }

  return { locate, cancelPendingClear }
}
