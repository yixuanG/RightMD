// Milkdown/Crepe lifecycle, the highlight decoration used by quote + locate,
// and the lossless writeback (preserve.js) that keeps untouched blocks byte-exact.
import { Crepe } from '@milkdown/crepe'
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { editorViewCtx, remarkCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { $prose, getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'

import { $ , toast } from './dom.js'
import { api } from './api.js'
import { iconSpark } from './icons.js'
import { createBlockHandleMenu, defaultBlockHandlePlacement } from './block-menu.js'
import { addToggleSlashItem, headingAbove, resetDetails, useDetails } from './details.js'
import { useLinks } from './links.js'
import { useTableBreaks } from './table-breaks.js'
import { resetTableWidths, useTableWidths } from './table-widths.js'
import { buildRightMdToolbar } from './toolbar-blocks.js'
import { renderMermaidPreview } from './mermaid.js'
import { Preserver, codeBlockLines, lineAt, quoteLines, sourceBlockAt, tableRowLines } from './preserve.js'
import { app } from './state.js'
import { t } from './i18n.js'
import { isDark } from './prefs.js'

export const hlKey = new PluginKey('mir-highlight')

// Code blocks: Crepe's own dark theme in dark mode, CodeMirror's plain one in light.
const codeTheme = () => (isDark() ? oneDark : [])
addEventListener('mir-theme', () => app.crepe?.editor.action(setCodeMirrorTheme(codeTheme())))

// One decoration slot: an inline range (quote selection) or a set of whole
// blocks (locate by line range), cleared by dispatching meta = null.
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

export function createEditor(ctx) {
  function ctxGet(slice) {
    return app.crepe.editor.ctx.get(slice)
  }
  const view = () => ctxGet(editorViewCtx)

  // The file the mounted document belongs to. Images resolve against it as they are drawn,
  // which is during mount, before app.path moves to the new file.
  let assetBase = ''
  const blockMenu = createBlockHandleMenu({
    getView: () => (app.crepe ? view() : null),
    getContainer: () => document.body,
    getScroller: () => $('#scroller'),
    t,
    classPrefix: 'mir',
    positionedInContainer: false,
  })

  function resolveAsset(url) {
    if (!url || /^(https?:|data:|blob:)/i.test(url) || !assetBase) return url
    return `/api/asset?base=${encodeURIComponent(assetBase)}&src=${encodeURIComponent(url)}`
  }

  async function mount(body, path) {
    blockMenu.destroy()
    if (app.crepe) await app.crepe.destroy()
    assetBase = path
    $('#editor').innerHTML = ''
    const crepe = new Crepe({
      root: $('#editor'),
      defaultValue: body,
      features: { [Crepe.Feature.AI]: false, [Crepe.Feature.TopBar]: false },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: t('editor.placeholder'), mode: 'doc' },
        [Crepe.Feature.ImageBlock]: { proxyDomURL: resolveAsset },
        [Crepe.Feature.CodeMirror]: {
          renderPreview: renderMermaidPreview,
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
                ctx.quote.open()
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
    })
    const revealLink = async (target) => {
      const base = app.path || assetBase
      if (!base) return
      try {
        const res = await api.send('POST', '/api/reveal', { base, href: target.raw })
        if (res.revealed === 'parent') toast(t('link.revealedParent'))
        else if (res.kind === 'dir') toast(t('link.openedFolder', { name: res.name }))
        else toast(t('link.revealedFile', { name: res.name }))
      } catch (err) {
        toast(t('link.revealFailed', { msg: err?.message || String(err) }), 'err')
      }
    }
    useLinks(crepe.editor, {
      getCurrentFile: () => app.path || assetBase,
      getRootDir: () => app.root || '',
      onToast: toast,
      t,
      onJumpAnchor: (target) => {
        if (target.lines) ctx.locate.locate('', target.lines)
        else if (target.fragment) ctx.locate.jumpToHeading(target.fragment)
      },
      onRevealFile: revealLink,
      onOpenFile: async (target) => {
        const base = app.path || assetBase
        if (!base) return
        let info
        try {
          info = await api.send('POST', '/api/link-resolve', { base, href: target.raw })
        } catch (err) {
          toast(t('toast.openFailed', { msg: err?.message || String(err) }), 'err')
          return
        }
        if (!info?.exists) {
          toast(t('link.notFound', { path: target.displayText || target.raw }), 'err')
          return
        }
        if (info.kind === 'dir' || !info.isMarkdown) {
          await revealLink(target)
          return
        }
        if (info.path === app.path) {
          if (target.lines) ctx.locate.locate('', target.lines)
          else if (target.fragment) ctx.locate.jumpToHeading(target.fragment)
          return
        }
        const ok = await ctx.files.openFile(info.path, { notify: true })
        if (!ok) return
        if (target.lines) requestAnimationFrame(() => ctx.locate.locate('', target.lines))
        else if (target.fragment) requestAnimationFrame(() => ctx.locate.jumpToHeading(target.fragment))
      },
    })
    crepe.editor.use(highlightPlugin)
    crepe.on((l) => {
      l.updated(() => {
        if (app.loading) return
        ctx.files.scheduleDirtyCheck()
      })
    })
    await crepe.create()
    crepe.editor.action(setCodeMirrorTheme(codeTheme()))
    app.crepe = crepe
    return crepe
  }

  function replace(body, { resetWidths = false } = {}) {
    if (resetWidths && app.crepe) {
      resetTableWidths(view())
      resetDetails(view())
    }
    app.crepe.editor.action(replaceAll(body))
  }

  function makePreserver() {
    const serializer = ctxGet(serializerCtx)
    const remark = ctxGet(remarkCtx)
    return new Preserver({
      serialize: (doc) => serializer(doc),
      schema: ctxGet(schemaCtx),
      // Milkdown's remark plugins read the source from the vfile (file.value), so pass it.
      parse: (md) => remark.runSync(remark.parse(md), md),
      // untransformed tree: keeps positions for blocks the transforms rebuild
      parseRaw: (md) => remark.parse(md),
    })
  }

  function output() {
    return app.preserver.output(view().state.doc)
  }

  // Live check against the editor's current doc. `app.dirty` lags behind typing by
  // Milkdown's ~200ms listener debounce plus our own 120ms, so never trust it for
  // decisions that could drop an edit.
  function hasLocalEdits() {
    if (!app.preserver || !app.crepe || app.loading) return false
    return output().text !== app.savedText
  }

  // The selection as a quote: markdown text, the source line range, the heading
  // it sits under, and the ProseMirror view to decorate.
  function selection() {
    if (!app.crepe || app.loading || $('#editor').hidden) return null
    const v = view()
    const { from, to, $from, $to, empty, node } = v.state.selection
    if (empty) return null
    const md = app.crepe.editor.action(getMarkdown({ from, to })).trim()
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
    const blockAt = ($pos) => sourceBlockAt(out, v.state.doc, $pos, app.preserver.parse)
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

  // Code is kept verbatim, so an end of the selection inside a code block has an
  // exact source line. The fences count only when the selection takes the block
  // whole or runs past it on that side. A table row has an exact line as well.
  function codeLines(out, $from, $to, toIdx, blockAt) {
    const inCode = ($pos) => $pos.parent.type.name === 'code_block'
    const row = ($pos) => $pos.parent.textContent.slice(0, $pos.parentOffset).split('\n').length - 1
    const atEnd = ($pos) => $pos.parentOffset === $pos.parent.content.size
    const same = inCode($from) && inCode($to) && $from.parent === $to.parent
    const find = ($pos) => {
      if (!inCode($pos)) return undefined
      const top = $pos.node(1)
      let nth = 0
      // descendants() skips the node itself, which is the block when it is top-level
      let seen = top === $pos.parent ? 1 : 0
      top.descendants((node) => {
        if (node.type.name !== 'code_block') return true
        if (node === $pos.parent) nth = seen
        seen++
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
      // An end just after a line break has not entered the next line.
      const spill = $to.parentOffset > 0 && $to.parent.textContent[$to.parentOffset - 1] === '\n' && !atEnd($to)
      exact.end = whole ? tail.close : tail.first + row($to) - (spill ? 1 : 0)
    } else if ($to.index(0) === toIdx) exact.end = tableRow($to)
    return exact
  }

  function clearHighlight() {
    if (!app.crepe) return
    const v = view()
    if (!v.isDestroyed) v.dispatch(v.state.tr.setMeta(hlKey, null))
  }

  return { mount, replace, makePreserver, ctxGet, view, output, hasLocalEdits, selection, clearHighlight }
}
