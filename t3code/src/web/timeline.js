// Chat <-> Editor 1:1 bridges:
// 1. Capture clicks on .md links in replies to preserve full line ranges (:12-14 / #L12-L14)
//    since T3's openFile() only carries a single revealLine.
// 2. Inject crisp "Open in RightMD" / "Locate edit" buttons on completed file_change
//    tool rows for Markdown/text files.
// 3. Watch threadState turnItems so newly completed file_change items on the active
//    file automatically flash the edited passage (newStr).

const EDITABLE_RE = /\.(md|markdown|mdx|txt)$/i
const TRUNCATED_SUFFIX_RE = /\r?\n…\s*output truncated for transport\s*$/

export function cleanTransportText(str) {
  if (typeof str !== 'string') return ''
  return str.replace(TRUNCATED_SUFFIX_RE, '')
}

export function parseLinkRange(hrefOrText) {
  const s = String(hrefOrText || '').trim()
  if (!s) return null
  const mHash = /#L(\d+)(?:-L?(\d+))?/i.exec(s)
  if (mHash && mHash[2]) return `${mHash[1]}-${mHash[2]}`
  const mColon = /\.(?:md|markdown|mdx|txt):(\d+)(?::\d+)?-(\d+)(?::\d+)?/i.exec(s)
  if (mColon) return `${mColon[1]}-${mColon[2]}`
  return null
}

// Parses a reply link href (including file:// URLs and percent-encoded paths) into
// { pathHint, lines } or null if it is not a Markdown/text multi-line range link.
export function extractLinkTarget(hrefOrText) {
  const raw = String(hrefOrText || '').trim()
  if (!raw) return null
  const lines = parseLinkRange(raw)
  if (!lines) return null

  const noScheme = raw.replace(/^file:\/\/(?:localhost)?/i, '')
  const beforeQueryHash = noScheme.split(/[?#]/)[0]
  const pathWithoutLine = beforeQueryHash.replace(/:(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/, '')
  let decoded = pathWithoutLine
  try {
    decoded = decodeURIComponent(pathWithoutLine)
  } catch {}
  const normalized = decoded.replace(/\\/g, '/').trim()
  if (!EDITABLE_RE.test(normalized)) return null
  return { pathHint: normalized.toLowerCase(), lines }
}

export function extractFileChangesFromThreadState(stateVal) {
  const map = new Map() // itemId -> { id, files: [{ fileName, newStr, oldStr }], status }
  const data = stateVal?.value?.data?.value ?? stateVal?.data?.value ?? null
  if (!data) return map
  const lists = [data.visibleTurnItems, data.turnItems].filter(Array.isArray)
  for (const list of lists) {
    for (const raw of list) {
      const item = raw?.item ?? raw
      if (!item || item.type !== 'file_change') continue
      const id = item.id || raw?.id
      if (!id) continue

      const files = []
      if (Array.isArray(item.changes) && item.changes.length > 0) {
        for (const ch of item.changes) {
          const fileName = ch?.path || ch?.fileName || ch?.filePath || ''
          if (!fileName || !EDITABLE_RE.test(fileName)) continue
          files.push({
            fileName,
            newStr: cleanTransportText(ch?.newStr || item.newStr || ''),
            oldStr: cleanTransportText(ch?.oldStr || item.oldStr || ''),
          })
        }
      } else {
        const fileName = item.fileName || item.path || item.filePath || ''
        if (fileName && EDITABLE_RE.test(fileName)) {
          files.push({
            fileName,
            newStr: cleanTransportText(item.newStr || ''),
            oldStr: cleanTransportText(item.oldStr || ''),
          })
        }
      }

      if (files.length === 0) continue
      const primary = files[0]
      map.set(id, {
        id,
        fileName: primary.fileName,
        newStr: primary.newStr,
        oldStr: primary.oldStr,
        files,
        status: item.status || 'completed',
      })
    }
  }
  return map
}

export function matchPendingRange(pending, relOrAbs) {
  if (!pending) return false
  const norm = String(relOrAbs || '').replace(/\\/g, '/').toLowerCase()
  const hint = pending.pathHint
  if (!hint) return false
  if (hint === norm || hint.endsWith(`/${norm}`) || norm.endsWith(`/${hint}`)) return true
  // Only match by bare filename if the hint itself had no directory segments
  if (!hint.includes('/')) {
    return norm.split('/').pop() === hint
  }
  return false
}

export function createTimelineBridge(
  host,
  { getThread, isActive = () => true, onOpenAndLocate, onAutoFollowChange, isAutoFlashEnabled, t },
) {
  // Pending line range from a clicked reply link (consumed once when RightMD reveals that file)
  let pendingRange = null // { pathHint, lines, at }
  let seenCompleted = new Set()
  let lastThreadKey = null
  let unsubThread = null
  let observer = null
  let currentItems = new Map()
  let scanTimer = null
  let alive = true

  function consumePendingRange(relOrAbs) {
    if (!pendingRange) return null
    if (Date.now() - pendingRange.at > 4000) {
      pendingRange = null
      return null
    }
    if (!matchPendingRange(pendingRange, relOrAbs)) return null
    const lines = pendingRange.lines
    pendingRange = null
    return lines
  }

  // 1. Capture-phase click listener to salvage endLine from :12-14 / #L12-L14 links
  const onLinkClick = (e) => {
    if (!isActive()) return
    const target = e.target
    if (!(target instanceof Element)) return
    const link = target.closest('a, [data-markdown-copy], button')
    if (!link || link.closest('.rmd-overlay')) return
    const href = link.getAttribute('href') || link.getAttribute('data-markdown-copy') || link.textContent || ''
    const parsed = extractLinkTarget(href)
    if (!parsed) return
    pendingRange = { ...parsed, at: Date.now() }
  }
  window.addEventListener('click', onLinkClick, true)

  // 2. Inject "RightMD" / "Locate edit" buttons onto file_change rows in the chat timeline
  function clearInjectedButtons() {
    if (typeof document === 'undefined') return
    for (const btn of document.querySelectorAll('.rmd-timeline-btn')) btn.remove()
  }

  function injectButtons() {
    if (!alive || typeof document === 'undefined') return
    if (!isActive() || currentItems.size === 0) {
      clearInjectedButtons()
      return
    }
    const rows = document.querySelectorAll('[data-work-entry-id][data-v2-item-type="file_change"]')
    for (const row of rows) {
      if (row.closest('[data-side-chat-pane]')) continue
      const entryId = row.getAttribute('data-work-entry-id')
      const info = entryId ? currentItems.get(entryId) : null
      if (!info) continue
      let btn = row.querySelector('.rmd-timeline-btn')
      if (!btn) {
        btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'rmd-timeline-btn'
        // Anchor inline inside T3's collapsible header row ([role="button"]) so it doesn't wrap underneath
        const hostEl = row.querySelector('[role="button"]') || row.firstElementChild || row
        hostEl.append(btn)
      }
      const nextLabel = info.newStr ? `⌖ ${t('t3.locateChange')}` : t('t3.openRightMd')
      if (btn.textContent !== nextLabel) btn.textContent = nextLabel
      const nextTitle = `${t('t3.openRightMd')}: ${info.fileName}`
      if (btn.title !== nextTitle) btn.title = nextTitle
      btn.onclick = (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        onOpenAndLocate?.({ fileName: info.fileName, text: info.newStr || '' })
      }
    }
  }

  function scheduleInject() {
    clearTimeout(scanTimer)
    scanTimer = setTimeout(injectButtons, 120)
  }

  function syncThreadSubscription() {
    if (!alive) return
    const thread = isActive() ? getThread() : null
    const key = thread?.threadKey || null
    if (key === lastThreadKey) return
    lastThreadKey = key
    unsubThread?.()
    unsubThread = null
    seenCompleted = new Set()
    currentItems = new Map()
    clearInjectedButtons()

    if (!thread?.ref || !host.t3?.atoms?.threadState) return
    try {
      const atom = host.t3.atoms.threadState(thread.ref.environmentId, thread.ref.threadId)
      const readAndSync = (initial) => {
        if (!alive || !isActive()) return
        try {
          const val = host.t3.get(atom)
          const items = extractFileChangesFromThreadState(val)
          currentItems = items
          for (const [id, item] of items) {
            if (item.status === 'completed' || item.status === 'succeeded' || !item.status) {
              if (!seenCompleted.has(id)) {
                seenCompleted.add(id)
                if (!initial && isAutoFlashEnabled?.()) {
                  for (const f of item.files) {
                    if (f.newStr) onAutoFollowChange?.({ fileName: f.fileName, newStr: f.newStr })
                  }
                }
              }
            }
          }
          scheduleInject()
        } catch {}
      }
      readAndSync(true)
      unsubThread = host.t3.subscribe(atom, () => readAndSync(false))
    } catch {}
  }

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver((records) => {
      if (!isActive() || currentItems.size === 0) return
      for (const r of records) {
        const target = r.target
        if (target instanceof Element) {
          if (target.closest('.rmd-overlay, .rmd-chip-bar, .rmd-timeline-btn')) continue
        }
        scheduleInject()
        return
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }

  function dispose() {
    alive = false
    clearTimeout(scanTimer)
    window.removeEventListener('click', onLinkClick, true)
    unsubThread?.()
    unsubThread = null
    observer?.disconnect()
    observer = null
    clearInjectedButtons()
  }

  return {
    consumePendingRange,
    syncThreadSubscription,
    refreshLabels: injectButtons,
    dispose,
  }
}
