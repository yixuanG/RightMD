// Self-contained, container-scoped RightMD Milkdown Crepe editor panel for T3 Code.
// Reuses RightMD's byte-preserving writeback (preserve.js) and SVG icons verbatim,
// with zero global DOM ID collisions and clean teardown on unmount/dispose.
import { Crepe } from '@milkdown/crepe'
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { editorViewCtx, remarkCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { $prose, getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'

import { iconClose, iconCode, iconFiles, iconOutline, iconSend, iconSettings, iconSpark } from '../../../web/src/icons.js'
import { createBlockHandleMenu, defaultBlockHandlePlacement } from '../../../web/src/block-menu.js'
import { addToggleSlashItem, expandDetailsAt, forEachBlock, headingAbove, resetDetails, useDetails, whileSettling } from '../../../web/src/details.js'
import { findHeadingPos, useLinks } from '../../../web/src/links.js'
import { useTableBreaks } from '../../../web/src/table-breaks.js'
import { resetTableWidths, useTableWidths } from '../../../web/src/table-widths.js'
import { buildRightMdToolbar } from '../../../web/src/toolbar-blocks.js'
import { findLocateMatch } from '../../../web/src/locate-match.js'
import { Preserver, codeBlockLines, lineAt, lineDiff, normLine, quoteLines, sourceBlockAt, splitFrontmatter, tableRowLines } from '../../../web/src/preserve.js'
import { languages } from './cm-languages.js'
import { createMermaidRenderer } from './mermaid.js'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = isMac ? '⌘' : 'Ctrl'
const scrollBehavior = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'

const hlKey = new PluginKey('rmd-highlight')

const highlightPlugin = $prose(
  () =>
    new Plugin({
      key: hlKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const meta = tr.getMeta(hlKey)
          if (meta === null) return DecorationSet.empty
          if (meta?.blocks) {
            const cls = meta.cls || 'mir-flash-block'
            return DecorationSet.create(
              tr.doc,
              meta.blocks.map(([from, to]) => Decoration.node(from, to, { class: cls })),
            )
          }
          if (meta) {
            const { from, to, cls } = meta
            if (from >= to) return DecorationSet.empty
            return DecorationSet.create(tr.doc, [Decoration.inline(from, to, { class: cls })])
          }
          return set.map(tr.mapping, tr.doc)
        },
      },
      props: { decorations: (s) => hlKey.getState(s) },
    }),
)

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) {
    if (k != null && k !== false) node.append(k.nodeType ? k : document.createTextNode(k))
  }
  return node
}

function iconPreview() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('width', '15')
  s.setAttribute('height', '15')
  s.innerHTML =
    '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>'
  return s
}

export function computeChangedLineRange(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string' || oldText === newText) return null
  const rows = lineDiff(oldText, newText)
  let newLine = 0
  let addFirst = null
  let addLast = null
  let delFirst = null
  let delLast = null
  for (const r of rows) {
    if (r.t === ' ') {
      newLine += 1
    } else if (r.t === '+') {
      newLine += 1
      if (addFirst === null) addFirst = newLine
      addLast = newLine
    } else if (r.t === '-') {
      const anchor = Math.max(1, newLine + 1)
      if (delFirst === null) delFirst = anchor
      delLast = Math.max(delLast ?? anchor, anchor)
    }
  }
  const first = addFirst ?? delFirst
  const last = addFirst !== null ? addLast : delLast
  if (first === null) return null
  const totalLines = newText.split('\n').length
  const clampedFirst = Math.min(first, totalLines)
  const clampedLast = Math.min(last, totalLines)
  return clampedFirst === clampedLast ? String(clampedFirst) : `${clampedFirst}-${clampedLast}`
}

export function fuzzyScore(q, s) {
  q = q.toLowerCase()
  s = s.toLowerCase()
  let i = 0
  let score = 0
  let last = -1
  for (const c of q) {
    const j = s.indexOf(c, i)
    if (j < 0) return -1
    score += j === last + 1 ? 3 : 1
    last = j
    i = j + 1
  }
  return score - s.length * 0.01
}

export function createEditorPanel({
  host,
  transport,
  composer,
  getT3,
  getPrefs,
  getLang,
  getQuoteTarget,
  getAvailableTargets,
  setQuoteTarget,
  onDetachedToast,
  t,
  onSwitchFile,
  onOpenLinkFile,
  onToggleT3Preview,
  onCloseSurface,
}) {
  const state = {
    crepe: null,
    preserver: null,
    root: '',
    path: '',
    rel: '',
    name: '',
    baseHash: null,
    savedText: '',
    dirty: false,
    saving: false,
    saveTimer: null,
    dirtyTimer: null,
    readOnly: null,
    pendingDisk: null,
    loading: false,
    inflight: null,
    saveAgain: false,
    forceAfter: false,
    opening: null,
    recent: [],
    outlineOpen: false,
    sourceOpen: false,
    disposed: false,
  }

  let quoteUi = null
  let findUi = null
  let modalClose = null
  let locateClearTimer = null
  let locateRun = 0
  let flashAlt = false
  let activeCodeFlashes = []
  let assetBase = ''
  let assetRoot = ''
  let themeObserver = null

  // ---- DOM Shell (completely scoped inside overlayRoot) ----
  const overlayRoot = el('div', {
    class: 'rmd-overlay',
    'data-rightmd-overlay': 'true',
    'data-keybinding-capture': 'true',
  })

  const fnameEl = el('span', { class: 'rmd-fname' }, t('file.open'))
  const dirtyDot = el('span', { class: 'rmd-dirty', title: t('unsaved'), hidden: true })
  const statusEl = el('span', { class: 'rmd-status', role: 'status' })
  const btnFiles = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost rmd-btn-files',
      title: `${t('file.open')} (${MOD}P)`,
      onclick: () => void openPicker(),
    },
    iconFiles(),
    fnameEl,
    dirtyDot,
  )
  const btnQuote = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost rmd-btn-quote',
      title: `${t('ai.edit')} (${MOD}L)`,
      'aria-label': t('ai.edit'),
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => openQuotePopover(),
    },
    iconSpark(),
    el('span', {}, t('ai.edit')),
  )
  const btnOutline = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost icon',
      title: t('outline'),
      'aria-pressed': 'false',
      onclick: () => toggleOutline(),
    },
    iconOutline(),
  )
  const btnSource = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost icon',
      title: t('source.view'),
      'aria-pressed': 'false',
      onclick: () => toggleSource(),
    },
    iconCode(),
  )
  const btnPreview = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost rmd-btn-preview',
      title: t('t3.previewMode'),
      onclick: () => void handleSwitchToT3Preview(),
    },
    iconPreview(),
    el('span', {}, t('t3.previewMode')),
  )
  const btnSettings = el(
    'button',
    {
      type: 'button',
      class: 'rmd-btn ghost icon',
      title: t('settings'),
      'aria-label': t('settings'),
      onclick: () => host.openSettings?.(),
    },
    iconSettings(),
  )

  const headerBar = el(
    'header',
    { class: 'rmd-bar' },
    btnFiles,
    el('div', { class: 'rmd-spacer' }),
    statusEl,
    btnQuote,
    btnOutline,
    btnSource,
    btnPreview,
    btnSettings,
  )
  const bannerEl = el('div', { class: 'rmd-banner', hidden: true })
  const findBarHost = el('div', { class: 'rmd-find-host', hidden: true })
  const outlineEl = el('nav', { class: 'rmd-outline', 'aria-label': t('outline.aria'), hidden: true })
  const editorHost = el('div', { class: 'rmd-editor' })
  const sourceEl = el('pre', { class: 'rmd-source', hidden: true })
  const scrollerEl = el('main', { class: 'rmd-scroller' }, editorHost, sourceEl)
  const bodyEl = el('div', { class: 'rmd-body' }, outlineEl, scrollerEl)
  const toastHost = el('div', { class: 'rmd-toasts', role: 'status' })
  const shellEl = el('div', { class: 'rmd-shell' }, headerBar, bannerEl, findBarHost, bodyEl, toastHost)
  overlayRoot.append(shellEl)

  // ---- Theme & Preferences ----
  function resolveTheme() {
    const p = getPrefs()
    if (p.theme === 'light' || p.theme === 'dark') return p.theme
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  }

  const isDark = () => resolveTheme() === 'dark'

  const mermaid = createMermaidRenderer(getT3, { getLang, isDark, t })

  function applyPrefs() {
    const p = getPrefs()
    const theme = resolveTheme()
    const scheme = p.scheme || 't3'
    const prevTheme = overlayRoot.dataset.theme
    const prevScheme = overlayRoot.dataset.scheme
    overlayRoot.dataset.theme = theme
    overlayRoot.dataset.scheme = scheme
    overlayRoot.dataset.size = p.size || 'medium'
    overlayRoot.dataset.width = p.width || 'standard'
    overlayRoot.style.setProperty('--mir-ai-label', JSON.stringify(t('ai.edit')))
    if (prevTheme !== theme || prevScheme !== scheme) {
      if (state.crepe) {
        try {
          state.crepe.editor.action(setCodeMirrorTheme(theme === 'dark' ? oneDark : []))
        } catch {}
      }
      mermaid.redrawAll()
    }
    refreshLabels()
  }

  function refreshLabels() {
    btnFiles.title = `${state.rel || t('file.open')} · ${t('file.open')} (${MOD}P)`
    btnQuote.title = `${t('ai.edit')} (${MOD}L)`
    btnQuote.setAttribute('aria-label', t('ai.edit'))
    btnQuote.querySelector('span').textContent = t('ai.edit')
    btnOutline.title = t('outline')
    btnSource.title = t('source.view')
    btnPreview.title = t('t3.previewMode')
    btnPreview.querySelector('span').textContent = t('t3.previewMode')
    btnSettings.title = t('settings')
    dirtyDot.title = t('unsaved')
    if (!state.path) fnameEl.textContent = t('file.open')
  }

  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (!state.disposed && getPrefs().theme === 'system') applyPrefs()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
  }

  function toast(msg, kind = '') {
    if (!overlayRoot.isConnected && onDetachedToast) {
      onDetachedToast(msg, kind)
      return
    }
    const item = el('div', { class: `rmd-toast ${kind}` }, msg)
    toastHost.append(item)
    setTimeout(() => item.classList.add('out'), 2200)
    setTimeout(() => item.remove(), 2600)
  }

  function setStatus(text, kind = '') {
    statusEl.textContent = text
    statusEl.className = `rmd-status${kind ? ` ${kind}` : ''}`
  }

  function setDirty(flag) {
    state.dirty = !!flag
    dirtyDot.hidden = !state.dirty
  }

  function showBanner(kids, kind = '') {
    bannerEl.className = `rmd-banner${kind ? ` ${kind}` : ''}`
    bannerEl.replaceChildren(...kids)
    bannerEl.hidden = false
  }

  function hideBanner() {
    bannerEl.hidden = true
  }

  function openModal(title, bodyNode) {
    modalClose?.()
    const trigger = document.activeElement
    const close = () => {
      if (modalClose === close) modalClose = null
      backdrop.remove()
      window.removeEventListener('keydown', onEsc, true)
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    const backdrop = el(
      'div',
      {
        class: 'rmd-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        onclick: (e) => e.target === backdrop && close(),
      },
      el(
        'div',
        { class: 'rmd-modal' },
        el(
          'div',
          { class: 'rmd-modal-head' },
          el('b', {}, title),
          el('button', { type: 'button', class: 'rmd-btn ghost icon', 'aria-label': t('close'), onclick: close }, iconClose()),
        ),
        bodyNode,
      ),
    )
    overlayRoot.append(backdrop)
    window.addEventListener('keydown', onEsc, true)
    modalClose = close
    return close
  }

  // ---- Editor helpers ----
  function ctxGet(slice) {
    return state.crepe.editor.ctx.get(slice)
  }

  function view() {
    return ctxGet(editorViewCtx)
  }

  function output() {
    return state.preserver.output(view().state.doc)
  }

  function hasLocalEdits() {
    if (!state.preserver || !state.crepe || state.loading) return false
    try {
      return output().text !== state.savedText
    } catch {
      return false
    }
  }

  function makePreserver() {
    const serializer = ctxGet(serializerCtx)
    const remark = ctxGet(remarkCtx)
    return new Preserver({
      serialize: (doc) => serializer(doc),
      schema: ctxGet(schemaCtx),
      parse: (md) => remark.runSync(remark.parse(md), md),
      parseRaw: (md) => remark.parse(md),
    })
  }

  function resolveAsset(url) {
    if (!url || /^(https?:|data:|blob:)/i.test(url) || !assetBase) return url
    return transport.readAssetUrl(assetRoot, assetBase, url).catch(() => url)
  }

  const blockMenu = createBlockHandleMenu({
    getView: () => (state.crepe ? view() : null),
    getContainer: () => overlayRoot,
    getScroller: () => scrollerEl,
    t,
    classPrefix: 'rmd',
    positionedInContainer: true,
  })

  async function mountCrepe(body, filePath, rootDir) {
    mermaid.clear()
    blockMenu.destroy()
    if (state.crepe) {
      await state.crepe.destroy().catch(() => {})
      state.crepe = null
    }
    assetBase = filePath
    assetRoot = rootDir
    editorHost.replaceChildren()
    const crepe = new Crepe({
      root: editorHost,
      defaultValue: body,
      features: { [Crepe.Feature.AI]: false, [Crepe.Feature.TopBar]: false },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: t('editor.placeholder'), mode: 'doc' },
        [Crepe.Feature.ImageBlock]: { proxyDomURL: resolveAsset },
        [Crepe.Feature.Latex]: { katexOptions: { output: 'mathml', throwOnError: false } },
        [Crepe.Feature.CodeMirror]: {
          languages,
          renderPreview: (langName, src) => mermaid.renderPreview(langName, src),
          previewLabel: t('mermaid.previewLabel'),
          previewLoading: t('mermaid.drawing'),
          copyText: t('code.copy'),
          searchPlaceholder: t('code.searchLanguage'),
          noResultText: t('code.noLanguage'),
          previewToggleText: (previewOnly) => (previewOnly ? t('mermaid.editSource') : t('mermaid.previewOnly')),
        },
        [Crepe.Feature.BlockEdit]: {
          blockHandle: {
            getPlacement: (deriveCtx) => {
              blockMenu.trackActive(deriveCtx)
              return defaultBlockHandlePlacement(deriveCtx)
            },
          },
          buildMenu: (builder) => addToggleSlashItem(builder, { t }),
        },
        [Crepe.Feature.Toolbar]: {
          buildToolbar: (builder) => {
            buildRightMdToolbar(builder, {
              t,
              quoteIcon: iconSpark().outerHTML,
              onQuote: () => {
                blockMenu.close()
                openQuotePopover()
              },
            })
          },
        },
      },
    })
    useDetails(crepe.editor, { t })
    useTableBreaks(crepe.editor)
    useTableWidths(crepe.editor, {
      getResizeTitle: () => t('table.resizeTitle'),
      getCursorRoot: () => overlayRoot,
    })
    const revealLink = async (target) => {
      const base = state.path || assetBase
      const root = state.root || assetRoot
      if (!base) return
      try {
        const res = await transport.revealPath(root, base, target.raw)
        if (res.revealed === 'parent') toast(t('link.revealedParent'))
        else if (res.kind === 'dir') toast(t('link.openedFolder', { name: res.name }))
        else toast(t('link.revealedFile', { name: res.name }))
      } catch (err) {
        toast(t('link.revealFailed', { msg: err?.message || String(err) }), 'err')
      }
    }
    useLinks(crepe.editor, {
      getCurrentFile: () => state.path || assetBase,
      getRootDir: () => state.root || assetRoot,
      onToast: toast,
      t,
      onJumpAnchor: (target) => {
        if (target.lines) locate('', target.lines)
        else if (target.fragment) jumpToHeading(target.fragment)
      },
      onRevealFile: revealLink,
      onOpenFile: async (target) => {
        const base = state.path || assetBase
        const root = state.root || assetRoot
        if (!base) return
        let info
        try {
          info = await transport.resolveLink(root, base, target.raw)
        } catch (err) {
          toast(t('toast.openFailed', { msg: err?.message || String(err) }), 'err')
          return
        }
        if (!info?.exists) {
          toast(t('link.notFound', { path: target.displayText || target.raw }), 'err')
          return
        }
        if (info.kind === 'dir') {
          await revealLink(target)
          return
        }
        if (info.isMarkdown) {
          if (info.path === state.path) {
            if (target.lines) locate('', target.lines)
            else if (target.fragment) jumpToHeading(target.fragment)
            return
          }
          if (onOpenLinkFile) {
            onOpenLinkFile(info.path, { lines: target.lines, heading: target.fragment, rootDir: root })
          } else {
            const ok = await openFile(root, info.path)
            if (ok && target.lines) requestAnimationFrame(() => locate('', target.lines))
            else if (ok && target.fragment) requestAnimationFrame(() => jumpToHeading(target.fragment))
          }
          return
        }
        if (info.inRoot && onOpenLinkFile) {
          onOpenLinkFile(info.path, { lines: target.lines, rootDir: root })
        } else {
          await revealLink(target)
        }
      },
    })
    crepe.editor.use(highlightPlugin)
    crepe.on((l) => {
      l.updated(() => {
        if (state.loading || state.disposed) return
        scheduleDirtyCheck()
      })
    })
    await crepe.create()
    crepe.editor.action(setCodeMirrorTheme(isDark() ? oneDark : []))
    state.crepe = crepe
    return crepe
  }

  // ---- Selection Extraction (1:1 parity with web/src/editor.js) ----
  function codeLines(out, $from, $to, toIdx, blockAt) {
    const inCode = ($pos) => $pos.parent.type.name === 'code_block'
    const row = ($pos) => $pos.parent.textContent.slice(0, $pos.parentOffset).split('\n').length - 1
    const atEnd = ($pos) => $pos.parentOffset === $pos.parent.content.size
    const same = inCode($from) && inCode($to) && $from.parent === $to.parent
    const find = ($pos) => {
      if (!inCode($pos)) return undefined
      const top = $pos.node(1)
      let nth = 0
      let seen = top === $pos.parent ? 1 : 0
      top.descendants((node) => {
        if (node.type.name !== 'code_block') return true
        if (node === $pos.parent) nth = seen
        seen += 1
        return false
      })
      return codeBlockLines(out, $pos.index(0), $pos.parent.textContent, nth, seen)
    }
    const tableRow = ($pos) => {
      const { range, node, depth } = blockAt($pos)
      if ($pos.depth <= depth || node?.type.name !== 'table') return undefined
      return tableRowLines({ text: out.text, blocks: [range] }, 0, node.childCount)?.[$pos.index(depth)]
    }
    const exact = {}
    const head = find($from)
    if (head) {
      const whole = $from.parentOffset === 0 && (!same || atEnd($to))
      exact.start = whole ? head.open : head.first + row($from)
    } else exact.start = tableRow($from)
    const tail = $to.index(0) === toIdx ? find($to) : undefined
    if (tail) {
      const whole = atEnd($to) && tail.close && (!same || $from.parentOffset === 0)
      const spill = $to.parentOffset > 0 && $to.parent.textContent[$to.parentOffset - 1] === '\n' && !atEnd($to)
      exact.end = whole ? tail.close : tail.first + row($to) - (spill ? 1 : 0)
    } else if ($to.index(0) === toIdx) exact.end = tableRow($to)
    return exact
  }

  function currentSelection() {
    if (!state.crepe || state.loading || state.sourceOpen) return null
    const v = view()
    const { from, to, $from, $to, empty, node } = v.state.selection
    if (empty) return null
    const md = state.crepe.editor.action(getMarkdown({ from, to })).trim()
    const plain = v.state.doc.textBetween(from, to, '\n', ' ').trim()
    const text = md || plain
    if (!text) return null
    const fromIdx = $from.index(0)
    const toIdx = Math.max(
      fromIdx,
      $to.index(0) - ($to.parentOffset === 0 && $to.depth === 1 && $to.index(0) > fromIdx ? 1 : 0),
    )
    const out = output()
    const includesClosingFence = $to.parent.type.name !== 'code_block' || $to.parentOffset === $to.parent.content.size
    const blockAt = ($pos) => sourceBlockAt(out, v.state.doc, $pos, state.preserver.parse)
    const exact = codeLines(out, $from, $to, toIdx, blockAt)
    // A toggle picked as a whole includes its closing tag, which holds no words to match.
    const start = blockAt($from)
    let end = $to.index(0) === toIdx ? blockAt($to) : { range: out.blocks[toIdx] }
    if (node?.type.name === 'details' && start.node === node && start.range) {
      end = start
      exact.start = lineAt(out.text, start.range[0])
      exact.end = lineAt(out.text, start.range[1])
    }
    const lines = quoteLines({ text: out.text, blocks: [start.range, end.range] }, 0, 1, text, includesClosingFence, exact)
    return { from, to, text, lines, heading: headingAbove(v.state.doc, $from), view: v }
  }

  // ---- Outline & Source ----
  function renderOutline() {
    if (!state.outlineOpen || !state.crepe) return
    const v = view()
    const items = []
    forEachBlock(v.state.doc, (n, off) => {
      if (n.type.name === 'heading' && n.textContent.trim()) {
        items.push({ level: n.attrs.level || 1, text: n.textContent, pos: off })
      }
    })
    const min = items.length ? Math.min(...items.map((i) => i.level)) : 1
    outlineEl.replaceChildren(
      el('div', { class: 'rmd-ol-head' }, t('outline')),
      ...(items.length
        ? items.map((it) =>
            el(
              'button',
              {
                type: 'button',
                class: 'rmd-ol-item',
                style: `padding-left:${10 + (it.level - min) * 12}px`,
                title: it.text,
                onclick: () => {
                  if (state.sourceOpen) toggleSource(false)
                  expandDetailsAt(v, it.pos)
                  v.nodeDOM(it.pos)?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' })
                  if (overlayRoot.clientWidth < 640) toggleOutline(false)
                },
              },
              it.text,
            ),
          )
        : [el('div', { class: 'rmd-ol-none' }, t('outline.none'))]),
    )
  }

  function toggleOutline(show = !state.outlineOpen) {
    state.outlineOpen = !!show
    outlineEl.hidden = !state.outlineOpen
    btnOutline.classList.toggle('on', state.outlineOpen)
    btnOutline.setAttribute('aria-pressed', String(state.outlineOpen))
    if (state.outlineOpen) renderOutline()
  }

  function renderSource(text) {
    sourceEl.textContent = text ?? (state.preserver ? output().text : '')
  }

  function toggleSource(show = !state.sourceOpen) {
    state.sourceOpen = !!show
    sourceEl.hidden = !state.sourceOpen
    editorHost.hidden = state.sourceOpen
    btnSource.classList.toggle('on', state.sourceOpen)
    btnSource.setAttribute('aria-pressed', String(state.sourceOpen))
    if (state.sourceOpen) {
      blockMenu.close()
      closeQuotePopover()
      renderSource()
    }
  }

  // ---- Conflict Diff ----
  function showConflictBanner(msg) {
    showBanner(
      [
        el('span', {}, msg),
        el('div', { class: 'rmd-spacer' }),
        el('button', { type: 'button', class: 'rmd-btn secondary', onclick: () => showConflictDiff() }, t('banner.diff')),
        el(
          'button',
          {
            type: 'button',
            class: 'rmd-btn secondary',
            onclick: () => void openFile(state.root, state.path, { keepScroll: true, forceReload: true }),
          },
          t('banner.takeDisk'),
        ),
        el('button', { type: 'button', class: 'rmd-btn primary', onclick: () => void save({ force: true }) }, t('banner.keepMine')),
      ],
      'warn',
    )
  }

  function showConflictDiff() {
    const mine = state.preserver ? output().text : ''
    const disk = state.pendingDisk?.content ?? ''
    const rows = lineDiff(disk, mine)
    const context = 2
    const keep = rows.map(
      (r, i) => r.t !== ' ' || rows.slice(Math.max(0, i - context), i + context + 1).some((x) => x.t !== ' '),
    )
    const pre = el('pre', { class: 'rmd-diff' })
    let gap = false
    rows.forEach((r, i) => {
      if (!keep[i]) {
        if (!gap) pre.append(el('div', { class: 'gap' }, '⋯'))
        gap = true
        return
      }
      gap = false
      pre.append(el('div', { class: r.t === '+' ? 'add' : r.t === '-' ? 'del' : '' }, `${r.t} ${r.s}`))
    })
    openModal(t('banner.diffTitle'), pre)
  }

  // ---- Open / Save / Autosave ----
  function scheduleDirtyCheck() {
    clearTimeout(state.dirtyTimer)
    state.dirtyTimer = setTimeout(() => {
      if (!state.preserver || state.loading || state.disposed) return
      const out = output()
      const d = out.text !== state.savedText
      setDirty(d)
      if (state.sourceOpen) renderSource(out.text)
      renderOutline()
      clearTimeout(state.saveTimer)
      if (d && !state.pendingDisk) {
        state.saveTimer = setTimeout(() => void save({ quiet: true }), 1200)
      }
    }, 120)
  }

  async function save(opts = {}) {
    if (state.inflight) {
      if (opts.force) state.forceAfter = true
      state.saveAgain = true
      return state.inflight
    }
    state.inflight = doSave(opts).finally(() => {
      state.inflight = null
    })
    await state.inflight
    if ((state.saveAgain || state.forceAfter) && !state.disposed) {
      const force = !!state.forceAfter
      state.saveAgain = state.forceAfter = false
      if (!state.pendingDisk || force) return save({ quiet: true, force })
    }
  }

  async function doSave({ quiet = false, force = false } = {}) {
    if (!state.path || !state.preserver || state.loading || state.readOnly || state.disposed) return
    clearTimeout(state.saveTimer)
    const out = output()
    if (out.text === state.savedText && !force) {
      setDirty(false)
      if (!quiet) setStatus(t('status.saved'), 'ok')
      return
    }
    const forPath = state.path
    const forRoot = state.root
    const conflictHash = state.pendingDisk?.hash
    state.saving = true
    setStatus(t('status.saving'))
    try {
      const r = await transport.writeFile(forRoot, forPath, out.text, {
        baseHash: state.baseHash,
        force,
      })
      if (state.disposed || state.path !== forPath) return
      if (r.ok) {
        state.baseHash = r.hash
        state.savedText = out.text
        if (force || !state.pendingDisk || state.pendingDisk.hash === conflictHash) {
          state.pendingDisk = null
          hideBanner()
        }
        setDirty(output().text !== state.savedText)
        setStatus(t('status.saved'), 'ok')
        setTimeout(() => {
          if (!state.disposed && statusEl.textContent === t('status.saved')) setStatus('')
        }, 1500)
      } else if (r.conflict) {
        let diskContent = r.diskContent ?? ''
        if (r.oversized) {
          const full = await transport.readFile(forRoot, forPath).catch(() => null)
          if (full) diskContent = full.content
        }
        state.pendingDisk = { content: diskContent, hash: r.diskHash, missing: !!r.missing }
        showConflictBanner(r.missing ? t('save.blockedMissing') : t('save.blockedChanged'))
        setStatus(t('status.conflict'), 'err')
      } else {
        setStatus(t('status.saveFailed'), 'err')
        toast(t('toast.saveFailed', { msg: r.error || 'write rejected' }), 'err')
      }
    } catch (e) {
      if (state.disposed || state.path !== forPath) return
      setStatus(t('status.saveFailed'), 'err')
      toast(t('toast.saveFailed', { msg: e?.message || String(e) }), 'err')
    } finally {
      state.saving = false
    }
  }

  function openFile(rootDir, filePath, opts = {}) {
    if (state.disposed) return Promise.resolve(false)
    if (state.opening?.path === filePath && state.opening?.root === rootDir && !opts.refresh && !opts.forceReload) {
      return state.opening.promise
    }
    const previous = state.opening?.promise
    const request = { root: rootDir, path: filePath, options: { ...opts } }
    request.promise = Promise.resolve(previous)
      .then(() => (state.opening === request && !state.disposed ? openFileNow(request) : false))
      .catch((e) => {
        if (!state.disposed) toast(t('toast.openFailed', { msg: e?.message || String(e) }), 'err')
        return false
      })
      .finally(() => {
        if (state.opening === request) state.opening = null
      })
    state.opening = request
    return request.promise
  }

  async function openFileNow(request) {
    const { root, path: targetPath, options } = request
    if (options.refresh && state.path !== targetPath) return false
    const file = await transport.readFile(root, targetPath)
    if (state.disposed || state.opening !== request) return false

    const sameFile = state.path === file.path && !!state.crepe
    if (options.refresh && sameFile && !options.forceReload && hasLocalEdits()) {
      state.pendingDisk = { content: file.content, hash: file.hash }
      clearTimeout(state.saveTimer)
      showConflictBanner(t('conflict.unsaved'))
      return false
    }
    if (state.path && !sameFile && (state.saving || hasLocalEdits())) {
      await save({ quiet: true })
      if (state.disposed || state.opening !== request) return false
      if (hasLocalEdits()) {
        toast(t('toast.resolveFirst'), 'err')
        return false
      }
    }

    const prevSaved = sameFile ? state.savedText : null
    const scrollTop = scrollerEl.scrollTop
    if (!options.refresh) {
      blockMenu.close()
      closeQuotePopover()
      closeFindBar()
    }
    clearTimeout(state.dirtyTimer)
    clearTimeout(state.saveTimer)
    clearTimeout(locateClearTimer)
    clearCodeFlashes()
    state.loading = true
    try {
      const body = splitFrontmatter(file.content).body.replace(/\r\n/g, '\n')
      if (sameFile) {
        if (!options.refresh || options.forceReload) {
          resetTableWidths(view())
          resetDetails(view())
        }
        state.crepe.editor.action(replaceAll(body))
      } else {
        await mountCrepe(body, file.path, root)
      }
      state.preserver = state.preserver && sameFile ? state.preserver : makePreserver()
      state.preserver.rebase(file.content, view().state.doc)
      Object.assign(state, {
        root,
        path: file.path,
        rel: file.rel,
        name: file.name,
        baseHash: file.hash,
        savedText: file.content,
        pendingDisk: null,
        readOnly: file.readOnly || null,
      })
      state.crepe.setReadonly(!!file.readOnly)
    } finally {
      state.loading = false
    }

    state.recent = [{ path: file.path, rel: file.rel, name: file.name }, ...state.recent.filter((r) => r.path !== file.path)].slice(0, 20)
    setDirty(false)
    hideBanner()
    if (file.readOnly) showBanner([el('span', {}, t('file.notUtf8'))], 'warn')
    fnameEl.textContent = file.name
    btnFiles.title = `${file.rel} · ${t('file.open')} (${MOD}P)`
    setStatus(state.preserver.isMapped ? '' : t('status.wholeFile'), state.preserver.isMapped ? '' : 'warn')
    transport.setWatchedPaths([file.path])
    scrollerEl.scrollTop = options.keepScroll ? scrollTop : 0
    if (state.sourceOpen) renderSource()
    renderOutline()

    if (options.autoFlash && prevSaved !== null && prevSaved !== file.content) {
      const changedRange = computeChangedLineRange(prevSaved, file.content)
      if (changedRange) {
        requestAnimationFrame(() => locate('', changedRange))
      } else {
        flashSyncedEdge()
      }
    }
    return true
  }

  function flashSyncedEdge() {
    editorHost.classList.remove('synced')
    void editorHost.offsetWidth
    editorHost.classList.add('synced')
  }

  // ---- Locate & Flash (1:1 with web/src/locate.js) ----
  function revealElement(v, target) {
    const scroll = () => target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
    scroll()
    const run = ++locateRun
    const loadingImgs = [...v.dom.querySelectorAll('img')].filter((img) => !img.complete)
    if (!loadingImgs.length) return
    let moved = false
    const stop = () => {
      moved = true
    }
    const inputs = ['wheel', 'touchmove', 'pointerdown']
    for (const ev of inputs) scrollerEl.addEventListener(ev, stop, { passive: true })
    Promise.race([
      Promise.all(
        loadingImgs.map(
          (img) =>
            new Promise((r) => {
              img.addEventListener('load', r, { once: true })
              img.addEventListener('error', r, { once: true })
            }),
        ),
      ),
      new Promise((r) => setTimeout(r, 2500)),
    ]).then(() => {
      for (const ev of inputs) scrollerEl.removeEventListener(ev, stop)
      if (!moved && run === locateRun && !v.isDestroyed && target?.isConnected) scroll()
    })
  }

  function clearCodeFlashes() {
    for (const el of activeCodeFlashes) {
      el.classList?.remove('rmd-cm-flash', 'mir-flash-alt')
    }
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

  function locate(text, lines) {
    if (!state.crepe || state.loading || state.disposed) return false
    if (state.sourceOpen) toggleSource(false)
    closeQuotePopover()
    clearCodeFlashes()
    const v = view()
    const doc = v.state.doc
    const out = lines ? output() : null
    if (lines && out) {
      const [first, last = first] = String(lines).split('-').map(Number)
      const totalRows = out.text.split('\n').length
      if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || first > totalRows) {
        if (!text) {
          toast(t('locate.noLine'))
          return false
        }
      }
    }
    const match = findLocateMatch(doc, { text, lines, out, parse: state.preserver?.parse })
    if (!match) {
      toast(lines && !text ? t('locate.noText') : t('locate.notFound'))
      return false
    }

    flashAlt = !flashAlt
    const altSuffix = flashAlt ? ' mir-flash-alt' : ''
    let meta
    let pos
    let codeLines // first and last line to flash in the code block at `pos`

    if (match.kind === 'inline') {
      meta = { from: match.from, to: match.to, cls: `mir-flash${altSuffix}` }
      pos = match.from
    } else if (match.kind === 'code') {
      meta = { blocks: [[match.pos, match.pos + match.nodeSize]], cls: `mir-flash-block${altSuffix}` }
      pos = match.pos
      codeLines = [match.lineStart, match.lineEnd]
    } else if (match.kind === 'blocks') {
      meta = { blocks: match.blocks, cls: `mir-flash-block${altSuffix}` }
      pos = match.blocks[0][0]
      // If a single line-range hit lands inside a fenced code_block, also flash matching CodeMirror lines
      if (lines && out && match.blocks.length === 1) {
        const node = doc.nodeAt(pos)
        if (node && (node.type.name === 'code_block' || node.type.name === 'codeBlock')) {
          if (match.range) {
            const topLine = lineAt(out.text, match.range[0])
            const [l1, l2 = l1] = String(lines).split('-').map(Number)
            if (Number.isInteger(l1) && Number.isInteger(l2)) codeLines = [l1 - (topLine + 1), l2 - (topLine + 1)]
          }
        }
      }
    }

    clearTimeout(locateClearTimer)
    const opened = expandDetailsAt(v, pos)
    v.dispatch(v.state.tr.setMeta(hlKey, meta))
    // Only now: a mark in a table draws the whole table anew, and the old element is gone.
    const dom = match.kind === 'inline' ? v.domAtPos(pos).node : v.nodeDOM(pos)
    const target = dom?.nodeType === 3 ? dom.parentElement : dom
    const flashLines = codeLines && (() => applyCodeLineFlashes(target, ...codeLines, flashAlt))
    let line = flashLines?.()
    revealElement(v, line || target)
    if (opened && flashLines) {
      const run = locateRun
      whileSettling(
        () => run === locateRun && !v.isDestroyed,
        () => {
          clearCodeFlashes()
          const now = flashLines()
          if (now && now !== line) now.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
          line = now
        },
      )
    }
    locateClearTimer = setTimeout(() => {
      clearCodeFlashes()
      if (!v.isDestroyed) v.dispatch(v.state.tr.setMeta(hlKey, null))
    }, 2500)
    return true
  }

  function jumpToHeading(fragment) {
    if (!state.crepe || state.loading || state.disposed || !fragment) return false
    if (state.sourceOpen) toggleSource(false)
    closeQuotePopover()
    clearCodeFlashes()
    const v = view()
    const hit = findHeadingPos(v.state.doc, fragment)
    if (!hit) {
      toast(t('link.headingNotFound', { heading: fragment }))
      return false
    }
    flashAlt = !flashAlt
    const altSuffix = flashAlt ? ' mir-flash-alt' : ''
    clearTimeout(locateClearTimer)
    expandDetailsAt(v, hit.pos)
    v.dispatch(
      v.state.tr.setMeta(hlKey, {
        blocks: [[hit.pos, hit.pos + hit.node.nodeSize]],
        cls: `mir-flash-block${altSuffix}`,
      }),
    )
    const dom = v.nodeDOM(hit.pos)
    const target = dom?.nodeType === 3 ? dom.parentElement : dom
    revealElement(v, target)
    locateClearTimer = setTimeout(() => {
      clearCodeFlashes()
      if (!v.isDestroyed) v.dispatch(v.state.tr.setMeta(hlKey, null))
    }, 2500)
    return true
  }

  // ---- Quote Popover (⌘L — 1:1 with Claude Code RightMD!) ----
  function closeQuotePopover(refocus = false) {
    if (!quoteUi) return
    const { box, lifecycle, v } = quoteUi
    quoteUi = null
    lifecycle.abort()
    box.remove()
    if (!v.isDestroyed) {
      v.dispatch(v.state.tr.setMeta(hlKey, null))
      if (refocus) v.focus()
    }
  }

  function openQuotePopover() {
    if (quoteUi) return quoteUi.input.focus()
    const info = currentSelection()
    if (!info) return toast(t('quote.selectFirst'))

    const { view: v, from, to, text, lines, heading } = info
    const sourceRoot = state.root
    const sourcePath = state.path
    const sourceRel = state.rel
    const selectedDoc = v.state.doc
    const lifecycle = new AbortController()
    const { signal } = lifecycle

    clearTimeout(locateClearTimer)
    v.dispatch(v.state.tr.setMeta(hlKey, { from, to, cls: 'mir-hl' }))

    const input = el('textarea', {
      rows: 2,
      'aria-label': t('quote.inputAria'),
      placeholder: t('quote.placeholder'),
    })
    const errorEl = el('div', { class: 'rmd-qp-error', role: 'status', hidden: true })
    const addBtn = el(
      'button',
      { type: 'button', class: 'rmd-btn primary', title: `${t('quote.add')} (↵)`, onclick: () => void submitQuote('insert') },
      t('quote.add'),
    )
    const sendBtn = el(
      'button',
      { type: 'button', class: 'rmd-btn ghost', title: `${t('quote.send')} (${MOD}↵)`, onclick: () => void submitQuote('send') },
      iconSend(),
      t('quote.send'),
    )

    let targets = getAvailableTargets?.() || []
    let selectedTarget = getQuoteTarget?.() || targets[0] || null
    if (selectedTarget && selectedTarget.canStage !== false && targets.length > 0) {
      const matched = targets.find((x) => x.threadKey && x.threadKey === selectedTarget.threadKey)
      if (matched) selectedTarget = matched
    }

    const unavailableMessage = (reason) => {
      if (reason === 'deleted') return t('t3.targetUnavailableDeleted')
      if (reason === 'read-only') return t('t3.targetUnavailableReadOnly')
      return t('t3.targetUnavailableClosed')
    }

    let targetBtn = null
    let syncTargetBtn = () => {}
    if (selectedTarget?.isSideChat || targets.length > 1) {
      const formatTarget = (tgt) => {
        if (!tgt?.isSideChat) return { text: `↳ ${t('t3.targetMainChat')}`, full: t('t3.targetMainChat') }
        if (tgt.canStage === false) {
          const reasonLabel =
            tgt.unavailableReason === 'deleted'
              ? t('t3.targetDeleted')
              : tgt.unavailableReason === 'read-only'
                ? t('t3.targetReadOnly')
                : t('t3.targetClosed')
          return { text: `⚠ ${reasonLabel}`, full: reasonLabel }
        }
        const raw = (tgt.title || '').trim()
        const clipped = raw.length > 18 ? `${raw.slice(0, 18)}…` : raw
        const full = raw ? `${t('t3.targetSideChat')} · ${raw}` : t('t3.targetSideChat')
        return { text: `↳ ${clipped ? `${t('t3.targetSideChat')} · ${clipped}` : t('t3.targetSideChat')}`, full }
      }
      targetBtn = el('button', {
        type: 'button',
        class: 'rmd-qp-target',
        onclick: () => {
          if (addBtn.disabled) return
          targets = getAvailableTargets?.() || []
          if (!targets.length) return
          if (selectedTarget?.canStage === false) {
            selectedTarget = targets[0]
          } else if (targets.length >= 2) {
            const curIdx = targets.findIndex((x) => x.threadKey && x.threadKey === selectedTarget?.threadKey)
            selectedTarget = targets[(curIdx + 1) % targets.length]
          } else {
            return
          }
          setQuoteTarget?.(selectedTarget.ref)
          errorEl.hidden = true
          syncTargetBtn()
          if (box.isConnected) place()
        },
      })
      syncTargetBtn = () => {
        const { text: labelText, full } = formatTarget(selectedTarget)
        const unavailable = selectedTarget?.canStage === false
        targetBtn.textContent = labelText
        targetBtn.classList.toggle('side', !!selectedTarget?.isSideChat && !unavailable)
        targetBtn.classList.toggle('warn', unavailable)
        const canCycle = unavailable ? targets.length > 0 : targets.length > 1
        targetBtn.disabled = !canCycle
        targetBtn.title = canCycle ? `${full} · ${t('t3.targetSwitchHint')}` : full
      }
      syncTargetBtn()
    }

    const box = el(
      'div',
      { class: 'rmd-qp', role: 'dialog', 'aria-label': t('ai.edit') },
      el(
        'div',
        { class: 'rmd-qp-head' },
        el('div', { class: 'rmd-qp-head-left' }, el('strong', {}, t('ai.edit')), targetBtn),
        el('button', { type: 'button', class: 'rmd-btn ghost icon', title: `${t('close')} (Esc)`, 'aria-label': t('quote.closeAria'), onclick: () => closeQuotePopover(true) }, iconClose()),
      ),
      el(
        'blockquote',
        { class: 'rmd-qp-quote' },
        el('div', { class: 'rmd-qp-loc', title: sourceRel }, `${state.name}${lines ? `:${lines}` : ''}`),
        el('div', { class: 'rmd-qp-text' }, text.replace(/\s+/g, ' ').slice(0, 240)),
      ),
      input,
      errorEl,
      el(
        'div',
        { class: 'rmd-qp-footer' },
        el('span', { class: 'rmd-qp-hint' }, t('quote.newline')),
        el('div', { class: 'rmd-qp-actions' }, sendBtn, addBtn),
      ),
    )

    quoteUi = { box, input, lifecycle, v }
    overlayRoot.append(box)

    function place() {
      if (v.isDestroyed || !box.isConnected) return closeQuotePopover()
      const rootRect = overlayRoot.getBoundingClientRect()
      const barRect = headerBar.getBoundingClientRect()
      const range = hlKey.getState(v.state)?.find?.()[0]
      const start = v.coordsAtPos(range?.from ?? v.state.selection.from)
      const end = v.coordsAtPos(range?.to ?? v.state.selection.to, -1)
      const minTop = barRect.bottom - rootRect.top + 8
      const maxBottom = rootRect.height - box.offsetHeight - 8
      const relStartLeft = start.left - rootRect.left
      const left = Math.max(10, Math.min(relStartLeft, rootRect.width - box.offsetWidth - 10))
      const below = end.bottom - rootRect.top + 8
      const above = start.top - rootRect.top - box.offsetHeight - 8
      const top = below <= maxBottom ? below : above
      box.style.left = `${left}px`
      box.style.top = `${Math.max(minTop, Math.min(top, maxBottom))}px`
      box.style.maxHeight = `${Math.max(140, rootRect.height - minTop - 12)}px`
    }

    input.addEventListener('input', () => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(132, input.scrollHeight)}px`
      errorEl.hidden = true
      place()
    })

    box.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeQuotePopover(true)
        return
      }
      if (e.target !== input || e.key !== 'Enter' || e.shiftKey) return
      e.preventDefault()
      e.stopPropagation()
      const mod = e.metaKey || e.ctrlKey
      void submitQuote(mod ? 'send' : 'insert')
    })

    overlayRoot.addEventListener(
      'pointerdown',
      (e) => {
        if (!box.contains(e.target)) closeQuotePopover()
      },
      { capture: true, signal },
    )
    scrollerEl.addEventListener('scroll', place, { passive: true, signal })
    window.addEventListener('resize', place, { signal })
    place()
    input.focus({ preventScroll: true })

    function showError(msg) {
      if (!box.isConnected || !overlayRoot.isConnected) {
        toast(msg, 'err')
        return
      }
      errorEl.textContent = msg
      errorEl.hidden = false
      place()
    }

    if (selectedTarget?.canStage === false) {
      showError(unavailableMessage(selectedTarget.unavailableReason))
    }

    function revalidateTarget(candidate) {
      targets = getAvailableTargets?.() || []
      if (!candidate) return null
      if (!candidate.isSideChat) {
        const liveMain = targets.find((x) => !x.isSideChat && (!candidate.threadKey || x.threadKey === candidate.threadKey))
        return liveMain || candidate
      }
      const liveMatch = targets.find((x) => x.threadKey && x.threadKey === candidate.threadKey)
      if (liveMatch) return liveMatch
      const cur = getQuoteTarget?.()
      if (cur && cur.threadKey === candidate.threadKey) return cur
      return { ...candidate, canStage: false, unavailableReason: 'closed', draftTarget: null }
    }

    async function submitQuote(mode) {
      if (addBtn.disabled) return
      const intendedTarget = revalidateTarget(selectedTarget)
      selectedTarget = intendedTarget
      syncTargetBtn()
      if (intendedTarget?.canStage === false) {
        showError(unavailableMessage(intendedTarget.unavailableReason))
        return
      }
      const prompt = input.value.trim()
      if (mode === 'send' && !prompt) {
        showError(t('quote.needInstruction'))
        input.focus()
        return
      }
      addBtn.disabled = sendBtn.disabled = true
      if (targetBtn) targetBtn.disabled = true
      errorEl.hidden = true
      try {
        if (state.path === sourcePath && hasLocalEdits()) await save({ quiet: true })
        if (signal.aborted) return
        if (!v.state.doc.eq(selectedDoc)) return showError(t('quote.stale'))
        if (state.pendingDisk || hasLocalEdits()) return showError(t('quote.resolveFirst'))
        const liveTarget = revalidateTarget(intendedTarget)
        if (liveTarget?.canStage === false) {
          selectedTarget = liveTarget
          syncTargetBtn()
          showError(unavailableMessage(liveTarget.unavailableReason))
          return
        }

        const res = await composer.stageQuote({
          absPath: sourcePath,
          rel: sourceRel,
          sourceRoot,
          text,
          prompt,
          heading,
          lines,
          mode,
          targetThread: liveTarget || undefined,
        })
        if (res.mode === 'target-unavailable') {
          selectedTarget = revalidateTarget(intendedTarget)
          syncTargetBtn()
          showError(unavailableMessage(res.reason))
          return
        }
        if (res.mode === 'removed-before-send') {
          toast(t('t3.sendCancelledRemoved'))
        } else if (res.mode === 'send') {
          toast(res.isSideChat ? t('t3.sentToSideChat') : t('t3.sentToThread'), 'ok')
        } else if (res.mode === 'staged-existing-draft') {
          toast(res.isSideChat ? t('t3.sendSideChatWithDraft') : t('t3.sendWithDraftConfirm'))
        } else if (res.mode === 'staged-no-form') {
          toast(res.isSideChat ? t('t3.sendSideChatNoComposer') : t('t3.sendNoComposer'))
        } else {
          toast(res.isSideChat ? t('t3.addedToSideChat') : t('t3.addedToComposer'), 'ok')
        }
        if (res.ok) {
          setStatus(t('status.delivered'), 'ok')
          setTimeout(() => {
            if (!state.disposed && statusEl.textContent === t('status.delivered')) setStatus('')
          }, 2000)
        }
        if (quoteUi?.box === box) closeQuotePopover(!(res.isSideChat && res.mode === 'send'))
      } catch (err) {
        showError(t('quote.failed', { msg: err?.message || String(err) }))
      } finally {
        addBtn.disabled = sendBtn.disabled = false
        syncTargetBtn()
      }
    }
  }

  // ---- In-editor Find Bar (⌘F) ----
  function closeFindBar(refocus = false) {
    if (!findUi) return
    findUi = null
    findBarHost.hidden = true
    findBarHost.replaceChildren()
    if (state.crepe) {
      const v = view()
      if (!v.isDestroyed) {
        v.dispatch(v.state.tr.setMeta(hlKey, null))
        if (refocus) v.focus()
      }
    }
  }

  function openFindBar() {
    if (!state.crepe || state.sourceOpen) return
    if (findUi) {
      findUi.input.focus()
      findUi.input.select()
      return
    }
    const input = el('input', {
      type: 'search',
      class: 'rmd-find-input',
      placeholder: t('t3.findPlaceholder'),
      'aria-label': t('t3.findPlaceholder'),
    })
    const countEl = el('span', { class: 'rmd-find-count' }, '')
    let matches = []
    let idx = 0

    function search(q) {
      matches = []
      idx = 0
      const needle = q.trim().toLowerCase()
      const v = view()
      if (!needle) {
        countEl.textContent = ''
        v.dispatch(v.state.tr.setMeta(hlKey, null))
        return
      }
      v.state.doc.descendants((node, pos) => {
        if (!node.isText || !node.text) return
        const hay = node.text.toLowerCase()
        let at = 0
        while ((at = hay.indexOf(needle, at)) >= 0) {
          matches.push({ from: pos + at, to: pos + at + needle.length })
          at += needle.length
        }
      })
      jump(0)
    }

    function jump(nextIdx) {
      const v = view()
      if (!matches.length) {
        countEl.textContent = input.value.trim() ? t('t3.findNoMatch') : ''
        v.dispatch(v.state.tr.setMeta(hlKey, null))
        return
      }
      idx = ((nextIdx % matches.length) + matches.length) % matches.length
      countEl.textContent = `${idx + 1} / ${matches.length}`
      const hit = matches[idx]
      expandDetailsAt(v, hit.from)
      v.dispatch(v.state.tr.setMeta(hlKey, { from: hit.from, to: hit.to, cls: 'mir-hl' }))
      const domNode = v.domAtPos(hit.from).node
      const target = domNode.nodeType === 1 ? domNode : domNode.parentElement
      target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
    }

    input.addEventListener('input', () => search(input.value))
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeFindBar(true)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        jump(idx + (e.shiftKey ? -1 : 1))
      }
    })

    const bar = el(
      'div',
      { class: 'rmd-find-bar' },
      input,
      countEl,
      el('button', { type: 'button', class: 'rmd-btn ghost icon', title: t('t3.findPrev'), onclick: () => jump(idx - 1) }, '↑'),
      el('button', { type: 'button', class: 'rmd-btn ghost icon', title: t('t3.findNext'), onclick: () => jump(idx + 1) }, '↓'),
      el('button', { type: 'button', class: 'rmd-btn ghost icon', title: t('close'), onclick: () => closeFindBar(true) }, iconClose()),
    )
    findBarHost.replaceChildren(bar)
    findBarHost.hidden = false
    findUi = { input }
    input.focus()
  }

  // ---- File Picker (⌘P — fuzzy open or create .md file) ----
  async function openPicker(overrideRoot, opts = {}) {
    const rootDir = overrideRoot || state.root
    if (!rootDir) return
    closeQuotePopover()
    const input = el('input', {
      class: 'rmd-pick-input',
      placeholder: t('picker.placeholder'),
      'aria-label': t('picker.aria'),
      spellcheck: 'false',
    })
    const listEl = el('div', { class: 'rmd-pick-list' }, el('div', { class: 'rmd-pick-none' }, t('picker.loading')))
    const errEl = el('div', { class: 'rmd-pick-error', hidden: true })
    const close = openModal(t('file.open'), el('div', { class: 'rmd-picker' }, input, errEl, listEl))
    input.focus()

    let items = null
    let sel = 0
    let busy = false

    async function choose(fileRel, create = false) {
      if (busy) return
      busy = true
      errEl.hidden = true
      try {
        if (hasLocalEdits()) await save({ quiet: true })
        if (hasLocalEdits()) return close()
        let relToOpen = fileRel
        if (create) {
          const created = await transport.createFile(rootDir, fileRel)
          relToOpen = created.rel
        }
        close()
        onSwitchFile?.(relToOpen, { ...opts, rootDir })
      } catch (e) {
        errEl.textContent = t('picker.createFailed', { msg: e?.message || String(e) })
        errEl.hidden = false
      } finally {
        busy = false
      }
    }

    function render() {
      if (!items) return
      const q = input.value.trim()
      const matches = q
        ? items
            .map((it) => [fuzzyScore(q, it.rel), it])
            .filter(([score]) => score >= 0)
            .sort((a, b) => b[0] - a[0])
            .map(([, it]) => it)
        : items
      const shown = matches.slice(0, 60)
      const creatable = /\.(md|markdown|mdx|txt)$/i.test(q) && !items.some((it) => it.rel === q || it.path === q)
      const rows = shown.map((it, i) => {
        const dir = it.rel.slice(0, it.rel.lastIndexOf('/') + 1)
        return el(
          'button',
          {
            type: 'button',
            class: `rmd-pick-item${i === sel ? ' sel' : ''}`,
            title: it.rel,
            onclick: () => void choose(it.rel),
          },
          el('span', { class: 'rmd-pick-name' }, it.name),
          dir ? el('span', { class: 'rmd-pick-rel' }, dir) : null,
        )
      })
      if (creatable) {
        rows.push(
          el(
            'button',
            {
              type: 'button',
              class: `rmd-pick-item create${sel === shown.length ? ' sel' : ''}`,
              onclick: () => void choose(q, true),
            },
            t('picker.create', { name: q }),
          ),
        )
      } else if (!shown.length) {
        rows.push(el('div', { class: 'rmd-pick-none' }, q ? t('picker.noMatch') : t('picker.typeToCreate')))
      }
      listEl.replaceChildren(...rows)
      listEl.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
    }

    input.addEventListener('input', () => {
      sel = 0
      render()
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const options = listEl.querySelectorAll('.rmd-pick-item')
      if (!options.length) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        sel = Math.max(0, Math.min(sel + (e.key === 'ArrowDown' ? 1 : -1), options.length - 1))
        render()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        options[sel]?.click()
      }
    })

    try {
      const listed = await transport.listFiles(rootDir)
      const seen = new Set()
      const merged = []
      for (const r of state.recent) {
        if (r.path.startsWith(rootDir + '/')) {
          seen.add(r.path)
          merged.push({ ...r, recent: true })
        }
      }
      for (const f of listed.files || []) {
        if (!seen.has(f.path)) merged.push(f)
      }
      items = merged
      if (input.isConnected) render()
    } catch (e) {
      listEl.replaceChildren(el('div', { class: 'rmd-pick-none' }, t('picker.readError', { msg: e?.message || String(e) })))
    }
  }

  // ---- External file watch events ----
  const offEvents = transport.onEvent(async (ev) => {
    if (state.disposed) return
    if (ev.type === 'resync') {
      if (state.opening) await state.opening.promise
      if (!state.disposed && state.path && !state.loading) {
        const file = await transport.readFile(state.root, state.path).catch(() => null)
        if (file && file.path === state.path && file.hash !== state.baseHash) {
          await handleExternalChange({ path: file.path, hash: file.hash, content: file.content })
        }
      }
      return
    }
    if (ev.type === 'file-changed' && ev.path === state.path) {
      await handleExternalChange(ev)
    } else if (ev.type === 'file-removed' && ev.path === state.path) {
      state.pendingDisk = { content: '', hash: null, missing: true }
      clearTimeout(state.saveTimer)
      showBanner(
        [
          el('span', {}, t('file.removed')),
          el('div', { class: 'rmd-spacer' }),
          el('button', { type: 'button', class: 'rmd-btn primary', onclick: () => void save({ force: true }) }, t('file.resave')),
        ],
        'warn',
      )
    }
  })

  async function handleExternalChange(ev) {
    if (state.opening && state.opening.path !== ev.path) await state.opening.promise
    if (state.disposed || ev.path !== state.path || ev.hash === state.baseHash) return
    if (!hasLocalEdits() && !state.saving) {
      const autoFlash = getPrefs().autoFlash !== false
      const ok = await openFile(state.root, state.path, { keepScroll: !autoFlash, refresh: true, autoFlash })
      if (ok && state.baseHash === ev.hash) {
        if (!autoFlash) flashSyncedEdge()
        toast(t('toast.synced'))
      }
    } else {
      let diskContent = ev.content
      if (ev.oversized || typeof diskContent !== 'string') {
        const full = await transport.readFile(state.root, state.path).catch(() => null)
        diskContent = full?.content ?? ''
      }
      state.pendingDisk = { content: diskContent, hash: ev.hash }
      clearTimeout(state.saveTimer)
      showConflictBanner(t('conflict.external'))
    }
  }

  // ---- Scoped Keyboard Shortcuts (beats T3's ⌘L / ⌘S / ⌘F / ⌘P inside overlay!) ----
  const onOverlayKeyDown = (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (!mod || e.altKey) return
    const k = e.key.toLowerCase()
    if (k === 's' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      void save()
    } else if (k === 'l' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      openQuotePopover()
    } else if (k === 'p' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      void openPicker()
    } else if (k === 'f' && !e.shiftKey) {
      e.preventDefault()
      e.stopPropagation()
      openFindBar()
    } else if (k === 'w' && !e.shiftKey) {
      // Prevent ⌘W from bubbling to Electron's Close Window while data-keybinding-capture is set;
      // flush dirty edits and close the active right-panel surface tab cleanly.
      e.preventDefault()
      e.stopPropagation()
      void (onCloseSurface ? onCloseSurface() : flushSave())
    }
  }
  overlayRoot.addEventListener('keydown', onOverlayKeyDown, true)

  const onVisibility = () => {
    if (document.hidden && !state.disposed && hasLocalEdits()) void save({ quiet: true })
  }
  document.addEventListener('visibilitychange', onVisibility)

  async function handleSwitchToT3Preview() {
    if (hasLocalEdits()) await save({ quiet: true })
    onToggleT3Preview?.()
  }

  async function flushSave() {
    if (state.disposed) return
    clearTimeout(state.saveTimer)
    if (hasLocalEdits()) await save({ quiet: true })
  }

  function clearWatch() {
    transport.setWatchedPaths([])
  }

  function dispose() {
    if (state.disposed) return
    state.disposed = true
    clearTimeout(state.saveTimer)
    clearTimeout(state.dirtyTimer)
    clearTimeout(locateClearTimer)
    clearCodeFlashes()
    offEvents()
    themeObserver?.disconnect()
    overlayRoot.removeEventListener('keydown', onOverlayKeyDown, true)
    document.removeEventListener('visibilitychange', onVisibility)
    blockMenu.destroy()
    closeQuotePopover()
    closeFindBar()
    modalClose?.()
    mermaid.dispose()
    if (state.crepe) {
      void state.crepe.destroy().catch(() => {})
      state.crepe = null
    }
    overlayRoot.remove()
  }

  applyPrefs()

  return {
    el: overlayRoot,
    state,
    openFile,
    save,
    flushSave,
    locate,
    jumpToHeading,
    openPicker,
    openQuotePopover,
    closeQuotePopover,
    applyPrefs,
    resolveTheme,
    toast,
    clearWatch,
    dispose,
  }
}
