// Smart link handling & preview bar for standalone RightMD and the T3 Code extension.
//
// Replaces Milkdown's built-in LinkPreviewTooltip (which only copied raw relative
// hrefs, rendered dead <a target="_blank"> links, had no reveal-in-folder action,
// and refused to show when the editor wasn't focused) while preserving Milkdown's
// LinkEditTooltip, linkTooltipAPI (add/edit/remove), and toolbar link toggle.
import { linkPreviewTooltip, linkTooltipAPI, linkTooltipState } from '@milkdown/kit/component/link-tooltip'
import { TooltipProvider } from '@milkdown/kit/plugin/tooltip'
import { linkSchema } from '@milkdown/kit/preset/commonmark'
import { forEachBlock } from './details.js'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const isWin = typeof navigator !== 'undefined' && /Win/.test(navigator.platform)
const MOD = isMac ? '⌘' : 'Ctrl'

const OS_ROOT_PREFIXES = [
  '/Users/',
  '/home/',
  '/tmp/',
  '/var/',
  '/opt/',
  '/etc/',
  '/Volumes/',
  '/private/',
  '/mnt/',
  '/srv/',
  '/root/',
  '/usr/',
  '/bin/',
  '/Library/',
  '/Applications/',
]

const MD_EXT_RE = /\.(md|markdown|mdx|txt)$/i

// SVG icons matching Crepe's 18px outline aesthetic.
const ICON_DOC =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/></svg>'
const ICON_EXTERNAL =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5"/></svg>'
const ICON_ANCHOR =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="9" x2="19" y2="9"/><line x1="5" y1="15" x2="19" y2="15"/><line x1="10" y1="4" x2="8" y2="20"/><line x1="16" y1="4" x2="14" y2="20"/></svg>'
const ICON_COPY =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'
const ICON_CHECK =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>'
const ICON_FOLDER =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.5h7.5A2.5 2.5 0 0 1 21 9v8.5A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5Z"/></svg>'
const ICON_EDIT =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>'
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14"/><path d="M10 11v6M14 11v6"/></svg>'

export function safeDecodeUri(str) {
  return String(str).replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq)
    } catch {
      return seq
    }
  })
}

function normalizeSlashes(p) {
  return String(p || '').replace(/\\/g, '/')
}

export function dirnamePath(filePath) {
  const p = normalizeSlashes(filePath).replace(/\/+$/, '')
  if (!p) return ''
  const idx = p.lastIndexOf('/')
  if (idx < 0) return ''
  if (idx === 0) return '/'
  if (/^[A-Za-z]:$/.test(p.slice(0, idx))) return `${p.slice(0, idx)}/`
  return p.slice(0, idx)
}

export function normalizePosixPath(p) {
  const s = normalizeSlashes(p)
  const drive = s.match(/^[A-Za-z]:/)?.[0] || ''
  const rest = drive ? s.slice(2) : s
  const abs = rest.startsWith('/')
  const parts = rest.split('/')
  const out = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else if (!abs) out.push('..')
    } else {
      out.push(part)
    }
  }
  const joined = out.join('/')
  if (drive) return `${drive}${abs ? '/' : ''}${joined}`
  return `${abs ? '/' : ''}${joined}` || (abs ? '/' : '.')
}

export function joinAndNormalize(baseDir, relPath) {
  const cleanRel = normalizeSlashes(relPath)
  if (!baseDir) return normalizePosixPath(cleanRel)
  const cleanBase = normalizeSlashes(baseDir).replace(/\/+$/, '')
  return normalizePosixPath(`${cleanBase}/${cleanRel}`)
}

function inferHomePrefix(currentFile, rootDir) {
  for (const candidate of [currentFile, rootDir]) {
    if (!candidate) continue
    const s = normalizeSlashes(candidate)
    const m = s.match(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)(?:\/|$)/)
    if (m) return m[1]
  }
  return ''
}

function parseLineFragment(frag) {
  if (!frag) return null
  const m = String(frag).trim().match(/^L(\d+)(?:-L?(\d+))?$/i)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2] ?? m[1])
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) return null
  return b === a ? String(a) : `${a}-${b}`
}

function parseFileUrl(rawUrl) {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'file:') return null
    if (u.hostname && u.hostname !== 'localhost') return null
    let p = safeDecodeUri(u.pathname)
    // file:///C:/foo -> C:/foo
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1)
    const frag = u.hash ? safeDecodeUri(u.hash.slice(1)) : ''
    return { pathPart: p, fragment: frag }
  } catch {
    return null
  }
}

export function parseHref(rawHref) {
  if (typeof rawHref !== 'string') return { kind: 'empty', raw: '' }
  let raw = rawHref.trim()
  if (!raw) return { kind: 'empty', raw: '' }
  if (raw.startsWith('<') && raw.endsWith('>') && raw.length > 2) raw = raw.slice(1, -1).trim()
  if (!raw) return { kind: 'empty', raw: '' }

  if (raw.startsWith('#')) {
    const fragment = safeDecodeUri(raw.slice(1))
    const lines = parseLineFragment(fragment)
    return {
      kind: 'anchor',
      raw,
      fragment,
      lines,
      displayText: `#${fragment}`,
      copyText: raw,
    }
  }

  const hasWinDrive = /^[A-Za-z]:[\\/]/.test(raw)
  if (!hasWinDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) {
    if (/^(https?|mailto):/i.test(raw)) {
      return {
        kind: 'external',
        raw,
        url: raw,
        displayText: raw,
        copyText: raw,
      }
    }
    if (/^file:/i.test(raw)) {
      const parsed = parseFileUrl(raw)
      if (!parsed || !parsed.pathPart) return { kind: 'unsupported', raw, displayText: raw, copyText: raw }
      const lines = parseLineFragment(parsed.fragment)
      return {
        kind: 'file',
        raw,
        pathPart: parsed.pathPart,
        fragment: lines ? '' : parsed.fragment,
        lines,
        isDirHint: /[\\/]$/.test(parsed.pathPart),
        fromFileUrl: true,
      }
    }
    return { kind: 'unsupported', raw, displayText: raw, copyText: raw }
  }

  const hashIdx = raw.indexOf('#')
  const beforeHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw
  const rawFrag = hashIdx >= 0 ? safeDecodeUri(raw.slice(hashIdx + 1)) : ''
  const qIdx = beforeHash.indexOf('?')
  let body = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash

  let lines = parseLineFragment(rawFrag)
  const suffixMatch = body.match(/^(.*):(\d+)(?:-(\d+))?$/)
  if (suffixMatch && suffixMatch[1] && !/^[A-Za-z]$/.test(suffixMatch[1])) {
    const a = Number(suffixMatch[2])
    const b = Number(suffixMatch[3] ?? suffixMatch[2])
    if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a) {
      body = suffixMatch[1]
      if (!lines) lines = b === a ? String(a) : `${a}-${b}`
    }
  }

  const pathPart = safeDecodeUri(body)
  if (!pathPart) {
    return {
      kind: 'anchor',
      raw,
      fragment: rawFrag,
      lines,
      displayText: raw,
      copyText: raw,
    }
  }

  return {
    kind: 'file',
    raw,
    pathPart,
    fragment: parseLineFragment(rawFrag) ? '' : rawFrag,
    lines,
    isDirHint: /[\\/]$/.test(pathPart),
    fromFileUrl: false,
  }
}

export function resolveLinkTarget(rawHref, { currentFile = '', rootDir = '' } = {}) {
  const parsed = parseHref(rawHref)
  if (parsed.kind !== 'file') return parsed

  const cleanPart = parsed.pathPart
  let absPath = ''
  let fallbackAbsPath = ''

  if (/^~(?:$|[\\/])/.test(cleanPart)) {
    const home = inferHomePrefix(currentFile, rootDir)
    absPath = home ? normalizePosixPath(cleanPart.replace(/^~/, home)) : normalizePosixPath(cleanPart)
  } else if (/^[A-Za-z]:[\\/]/.test(cleanPart)) {
    absPath = normalizePosixPath(cleanPart)
  } else if (cleanPart.startsWith('/')) {
    absPath = normalizePosixPath(cleanPart)
    const cleanRoot = rootDir ? normalizeSlashes(rootDir).replace(/\/+$/, '') : ''
    const looksLikeOsPath =
      parsed.fromFileUrl ||
      (cleanRoot && (absPath === cleanRoot || absPath.startsWith(`${cleanRoot}/`))) ||
      OS_ROOT_PREFIXES.some((prefix) => absPath.startsWith(prefix))
    if (cleanRoot && !looksLikeOsPath) {
      fallbackAbsPath = joinAndNormalize(cleanRoot, cleanPart.replace(/^\/+/, ''))
    }
  } else {
    const baseDir = currentFile ? dirnamePath(currentFile) : normalizeSlashes(rootDir)
    absPath = joinAndNormalize(baseDir, cleanPart)
  }

  const primaryPath = fallbackAbsPath || absPath
  const isMarkdown = !parsed.isDirHint && MD_EXT_RE.test(primaryPath)
  const displayText = safeDecodeUri(parsed.raw)

  return {
    ...parsed,
    absPath,
    fallbackAbsPath,
    copyText: primaryPath,
    displayText,
    isMarkdown,
  }
}

export function slugifyHeading(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, '')
    .replace(/\s+/g, '-')
}

export function findHeadingPos(doc, fragment) {
  if (!doc || !fragment) return null
  const needle = safeDecodeUri(fragment).trim()
  if (!needle) return null
  const needleLower = needle.toLowerCase()
  const needleSlug = slugifyHeading(needle)

  const headings = []
  forEachBlock(doc, (node, pos) => {
    if (node.type.name === 'heading' && node.textContent.trim()) {
      headings.push({ node, pos, text: node.textContent.trim() })
    }
  })

  // 1. Exact case-insensitive text match
  for (const h of headings) {
    if (h.text.toLowerCase() === needleLower) return h
  }

  // 2. GitHub-style slug match (including duplicate -1, -2 suffixes)
  const seen = new Map()
  for (const h of headings) {
    const base = slugifyHeading(h.text)
    const count = seen.get(base) || 0
    seen.set(base, count + 1)
    const slug = count === 0 ? base : `${base}-${count}`
    if (slug === needleLower || slug === needleSlug) return h
  }

  // 3. Normalized-whitespace substring fallback
  const norm = needleLower.replace(/[-_\s]+/g, ' ').trim()
  if (norm) {
    for (const h of headings) {
      const hNorm = h.text.toLowerCase().replace(/[-_\s]+/g, ' ').trim()
      if (hNorm === norm) return h
    }
  }

  return null
}

export async function copyTextToClipboard(text) {
  if (!text) return false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  try {
    if (typeof document === 'undefined' || !document.body) return false
    const active = document.activeElement
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none'
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    ta.remove()
    if (active && typeof active.focus === 'function' && active.isConnected) {
      active.focus({ preventScroll: true })
    }
    return !!ok
  } catch {
    return false
  }
}

function findLinkAtAnchor(ctx, view, anchor) {
  const linkType = linkSchema.mark.type(ctx)
  if (!linkType || !anchor || !view.dom.contains(anchor)) return null
  // Ignore anchors inside CodeMirror or collapsed toggle bodies.
  if (anchor.closest('.cm-editor')) return null
  if (anchor.closest(".rmd-details[data-open='false'] > .rmd-details-content")) return null

  let pos
  try {
    pos = view.posAtDOM(anchor, 0)
  } catch {
    return null
  }
  const { doc } = view.state
  if (pos < 0 || pos > doc.content.size) return null

  const $pos = doc.resolve(pos)
  const parentStart = $pos.start()
  const parentEnd = $pos.end()

  // Locate the link mark around `pos` (checking nodeAfter, nodeBefore, and immediate offset).
  const probePositions = [pos, Math.max(parentStart, pos - 1), Math.min(parentEnd, pos + 1)]
  let foundMark = null
  let hitPos = -1
  for (const p of probePositions) {
    if (p < parentStart || p >= parentEnd) continue
    const n = doc.nodeAt(p)
    const m = n?.marks?.find((mk) => mk.type === linkType)
    if (m) {
      foundMark = m
      hitPos = p
      break
    }
  }
  if (!foundMark) return null

  // Expand across contiguous inline nodes in the same parent sharing the same link href.
  let from = -1
  let to = -1
  let inRun = false
  let done = false
  doc.nodesBetween(parentStart, parentEnd, (node, nodePos) => {
    if (done) return false
    if (!node.isInline) return true
    const same = node.marks.some((mk) => mk.type === linkType && mk.attrs.href === foundMark.attrs.href)
    const nodeEnd = nodePos + node.nodeSize
    if (same) {
      if (!inRun) {
        from = nodePos
        inRun = true
      }
      to = nodeEnd
    } else if (inRun) {
      if (hitPos >= from && hitPos < to) done = true
      else {
        from = -1
        to = -1
        inRun = false
      }
    }
    return false
  })
  if (from < 0 || to <= from) return null
  return { mark: foundMark, from, to, anchor }
}

function revealLabelKey() {
  if (isMac) return 'link.revealFinder'
  if (isWin) return 'link.revealExplorer'
  return 'link.revealFolder'
}

export function useLinks(editor, opts = {}) {
  const {
    getCurrentFile = () => '',
    getRootDir = () => '',
    onOpenFile,
    onRevealFile,
    onJumpAnchor,
    onOpenExternal = (url) => {
      try {
        window.open(url, '_blank', 'noopener,noreferrer')
      } catch {}
    },
    onToast = () => {},
    t = (k) => k,
  } = opts

  function resolve(rawHref) {
    return resolveLinkTarget(rawHref, {
      currentFile: getCurrentFile() || '',
      rootDir: getRootDir() || '',
    })
  }

  async function activateTarget(target, view) {
    if (!target || target.kind === 'empty') return
    if (target.kind === 'unsupported') {
      onToast(t('link.unsupported'), 'err')
      return
    }
    if (target.kind === 'external') {
      onOpenExternal(target.url)
      return
    }
    if (target.kind === 'anchor') {
      onJumpAnchor?.(target, view)
      return
    }
    if (target.kind === 'file') {
      await onOpenFile?.(target, view)
    }
  }

  editor.config((ctx) => {
    let previewView = null

    class SmartLinkPreview {
      constructor(view) {
        this.view = view
        this.hovering = false
        this.hideTimer = null
        this.copyResetTimer = null
        this.downPos = null
        this.active = null // { mark, from, to, anchor, target }

        this.content = document.createElement('div')
        this.content.className = 'milkdown-link-preview rmd-link-preview-host'

        this.bar = document.createElement('div')
        this.bar.className = 'link-preview rmd-link-preview'

        this.openBtn = document.createElement('button')
        this.openBtn.type = 'button'
        this.openBtn.className = 'rmd-link-open'
        this.openIcon = document.createElement('span')
        this.openIcon.className = 'rmd-link-kind-icon'
        this.openLabel = document.createElement('span')
        this.openLabel.className = 'link-display rmd-link-label'
        this.openBtn.append(this.openIcon, this.openLabel)

        this.copyBtn = document.createElement('button')
        this.copyBtn.type = 'button'
        this.copyBtn.className = 'button rmd-link-btn rmd-link-copy'
        this.copyBtn.innerHTML = ICON_COPY

        this.revealBtn = document.createElement('button')
        this.revealBtn.type = 'button'
        this.revealBtn.className = 'button rmd-link-btn rmd-link-reveal'
        this.revealBtn.innerHTML = ICON_FOLDER

        this.sep = document.createElement('span')
        this.sep.className = 'rmd-link-sep'

        this.editBtn = document.createElement('button')
        this.editBtn.type = 'button'
        this.editBtn.className = 'button rmd-link-btn link-edit-button'
        this.editBtn.innerHTML = ICON_EDIT

        this.removeBtn = document.createElement('button')
        this.removeBtn.type = 'button'
        this.removeBtn.className = 'button rmd-link-btn link-remove-button'
        this.removeBtn.innerHTML = ICON_TRASH

        this.bar.append(this.openBtn, this.copyBtn, this.revealBtn, this.sep, this.editBtn, this.removeBtn)
        this.content.append(this.bar)

        // Prevent tooltip clicks from stealing editor focus or mutating selection before action runs.
        this.bar.addEventListener('mousedown', (e) => {
          e.preventDefault()
          e.stopPropagation()
        })

        this.openBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          const cur = this.active
          if (!cur) return
          this.hideNow()
          void activateTarget(cur.target, this.view)
        })

        this.copyBtn.addEventListener('click', async (e) => {
          e.preventDefault()
          e.stopPropagation()
          const cur = this.active
          if (!cur?.target?.copyText) return
          const ok = await copyTextToClipboard(cur.target.copyText)
          if (!ok) {
            onToast(t('link.copyFailed'), 'err')
            return
          }
          this.copyBtn.innerHTML = ICON_CHECK
          this.copyBtn.classList.add('copied')
          clearTimeout(this.copyResetTimer)
          this.copyResetTimer = setTimeout(() => {
            this.copyBtn.innerHTML = ICON_COPY
            this.copyBtn.classList.remove('copied')
          }, 1400)
          onToast(cur.target.kind === 'file' ? t('link.copiedPath') : t('link.copiedUrl'))
        })

        this.revealBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          const cur = this.active
          if (!cur || cur.target.kind !== 'file') return
          this.hideNow()
          void onRevealFile?.(cur.target, this.view)
        })

        this.editBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          const cur = this.active
          if (!cur || !this.view.editable) return
          this.hideNow()
          ctx.get(linkTooltipAPI.key).editLink(cur.mark, cur.from, cur.to)
        })

        this.removeBtn.addEventListener('click', (e) => {
          e.preventDefault()
          e.stopPropagation()
          const cur = this.active
          if (!cur || !this.view.editable) return
          const { from, to } = cur
          this.hideNow()
          ctx.get(linkTooltipAPI.key).removeLink(from, to)
        })

        this.provider = new TooltipProvider({
          debounce: 0,
          offset: 6,
          shift: { padding: 8 },
          content: this.content,
          shouldShow: () => false,
        })
        this.provider.update(view)

        this.onEnterBar = () => {
          this.hovering = true
          clearTimeout(this.hideTimer)
        }
        this.onLeaveBar = () => {
          this.hovering = false
          this.scheduleHide()
        }
        this.provider.element.addEventListener('mouseenter', this.onEnterBar)
        this.provider.element.addEventListener('mouseleave', this.onLeaveBar)

        this.onStateChange = ({ mode }) => {
          if (mode === 'edit') this.hideNow()
        }
        this.stateSlice = ctx.use(linkTooltipState.key)
        this.stateSlice.on(this.onStateChange)

        this.onKeyDown = (e) => {
          if (e.key === 'Escape' && this.active) this.hideNow()
        }
        document.addEventListener('keydown', this.onKeyDown, true)

        this.onScroll = () => {
          if (!this.active || this.hovering) return
          const r = this.active.anchor.getBoundingClientRect()
          if (r.bottom < 0 || r.top > window.innerHeight) this.hideNow()
        }
        this.scrollTarget = view.dom.closest('#scroller, .rmd-scroller') || window
        this.scrollTarget.addEventListener('scroll', this.onScroll, { passive: true })
      }

      renderActive(cur) {
        const { target } = cur
        const editable = this.view.editable

        this.openLabel.textContent = target.displayText || target.raw || ''
        if (target.kind === 'file') {
          this.openIcon.innerHTML = target.isDirHint ? ICON_FOLDER : ICON_DOC
          const actionText = target.isDirHint ? t('link.openFolder') : t('link.openFile')
          const hint = t('link.cmdClickHint', { mod: MOD })
          this.openBtn.title = `${actionText} (${hint})\n${target.copyText}`
          this.openBtn.setAttribute('aria-label', `${actionText}: ${target.displayText}`)
          this.openBtn.disabled = false
          this.copyBtn.title = `${t('link.copyPath')}\n${target.copyText}`
          this.copyBtn.setAttribute('aria-label', t('link.copyPath'))
          this.revealBtn.hidden = !onRevealFile
          const revLabel = t(revealLabelKey())
          this.revealBtn.title = `${revLabel}\n${target.copyText}`
          this.revealBtn.setAttribute('aria-label', revLabel)
        } else if (target.kind === 'external') {
          this.openIcon.innerHTML = ICON_EXTERNAL
          const actionText = t('link.openExternal')
          const hint = t('link.cmdClickHint', { mod: MOD })
          this.openBtn.title = `${actionText} (${hint})\n${target.url}`
          this.openBtn.setAttribute('aria-label', `${actionText}: ${target.url}`)
          this.openBtn.disabled = false
          this.copyBtn.title = t('link.copyUrl')
          this.copyBtn.setAttribute('aria-label', t('link.copyUrl'))
          this.revealBtn.hidden = true
        } else if (target.kind === 'anchor') {
          this.openIcon.innerHTML = ICON_ANCHOR
          const actionText = t('link.jumpAnchor')
          this.openBtn.title = `${actionText}\n${target.displayText}`
          this.openBtn.setAttribute('aria-label', `${actionText}: ${target.displayText}`)
          this.openBtn.disabled = false
          this.copyBtn.title = t('link.copyUrl')
          this.copyBtn.setAttribute('aria-label', t('link.copyUrl'))
          this.revealBtn.hidden = true
        } else {
          this.openIcon.innerHTML = ICON_EXTERNAL
          this.openBtn.title = t('link.unsupported')
          this.openBtn.setAttribute('aria-label', t('link.unsupported'))
          this.openBtn.disabled = true
          this.copyBtn.title = t('link.copyUrl')
          this.copyBtn.setAttribute('aria-label', t('link.copyUrl'))
          this.revealBtn.hidden = true
        }

        this.copyBtn.innerHTML = ICON_COPY
        this.copyBtn.classList.remove('copied')
        clearTimeout(this.copyResetTimer)

        this.sep.hidden = !editable
        this.editBtn.hidden = !editable
        this.removeBtn.hidden = !editable
        this.editBtn.title = t('link.edit')
        this.editBtn.setAttribute('aria-label', t('link.edit'))
        this.removeBtn.title = t('link.remove')
        this.removeBtn.setAttribute('aria-label', t('link.remove'))
      }

      show(found) {
        clearTimeout(this.hideTimer)
        if (this.active && this.active.anchor === found.anchor && this.active.mark.attrs.href === found.mark.attrs.href) {
          this.active.from = found.from
          this.active.to = found.to
          return
        }
        const target = resolve(found.mark.attrs.href || '')
        const next = { ...found, target }
        this.active = next
        this.renderActive(next)
        let lastRect = found.anchor.getBoundingClientRect()
        this.provider.show(
          {
            getBoundingClientRect: () => {
              if (found.anchor.isConnected) lastRect = found.anchor.getBoundingClientRect()
              return lastRect
            },
          },
          this.view,
        )
      }

      scheduleHide() {
        clearTimeout(this.hideTimer)
        this.hideTimer = setTimeout(() => {
          if (!this.hovering) this.hideNow()
        }, 220)
      }

      hideNow() {
        clearTimeout(this.hideTimer)
        clearTimeout(this.copyResetTimer)
        this.hovering = false
        this.active = null
        this.provider.hide()
      }

      update(view, prevState) {
        this.view = view
        if (this.active && (!this.active.anchor.isConnected || view.isDestroyed)) {
          this.hideNow()
          return
        }
        if (this.active && prevState && !prevState.doc.eq(view.state.doc)) {
          this.hideNow()
        }
      }

      destroy() {
        this.hideNow()
        this.provider.element.removeEventListener('mouseenter', this.onEnterBar)
        this.provider.element.removeEventListener('mouseleave', this.onLeaveBar)
        this.stateSlice.off(this.onStateChange)
        document.removeEventListener('keydown', this.onKeyDown, true)
        this.scrollTarget?.removeEventListener('scroll', this.onScroll)
        this.provider.destroy()
        this.content.remove()
      }
    }

    const onMouseMove = (view, event) => {
      if (!previewView || view.isDestroyed) return false
      if (ctx.get(linkTooltipState.key).mode === 'edit') return false
      const anchor = event.target instanceof Element ? event.target.closest('a') : null
      if (!anchor || !view.dom.contains(anchor)) {
        if (previewView.active) previewView.scheduleHide()
        return false
      }
      const found = findLinkAtAnchor(ctx, view, anchor)
      if (found) previewView.show(found)
      else if (previewView.active) previewView.scheduleHide()
      return false
    }

    const onMouseLeave = () => {
      previewView?.scheduleHide()
      return false
    }

    const onMouseDown = (view, event) => {
      if (previewView) {
        previewView.downPos = { x: event.clientX, y: event.clientY }
        const anchor = event.target instanceof Element ? event.target.closest('a') : null
        if (!anchor || !view.dom.contains(anchor)) previewView.hideNow()
      }
      return false
    }

    const onClick = (view, event) => {
      if (event.button !== 0) return false
      const anchor = event.target instanceof Element ? event.target.closest('a') : null
      if (!anchor || !view.dom.contains(anchor)) return false

      // Ignore drag-selections.
      const dragged =
        previewView?.downPos &&
        (event.clientX - previewView.downPos.x) ** 2 + (event.clientY - previewView.downPos.y) ** 2 > 25

      const modPressed = isMac ? event.metaKey : event.ctrlKey
      const readonlyClick = !view.editable && !event.shiftKey && !event.altKey
      if (!modPressed && !readonlyClick) {
        // Prevent browser from accidentally navigating an <a> inside the editor,
        // and open the preview bar right above the clicked link for quick actions.
        event.preventDefault()
        if (!dragged && ctx.get(linkTooltipState.key).mode !== 'edit') {
          const found = findLinkAtAnchor(ctx, view, anchor)
          if (found) previewView?.show(found)
        }
        return false
      }
      if (dragged) return false
      if (readonlyClick && !view.state.selection.empty) return false

      const found = findLinkAtAnchor(ctx, view, anchor)
      if (!found) return false
      event.preventDefault()
      event.stopPropagation()
      previewView?.hideNow()
      const target = resolve(found.mark.attrs.href || '')
      void activateTarget(target, view)
      return true
    }

    ctx.set(linkPreviewTooltip.key, {
      props: {
        handleDOMEvents: {
          mousemove: onMouseMove,
          mouseleave: onMouseLeave,
          mousedown: onMouseDown,
          click: onClick,
        },
      },
      view: (view) => {
        previewView = new SmartLinkPreview(view)
        return previewView
      },
    })
  })
}
