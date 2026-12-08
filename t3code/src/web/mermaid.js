// Mermaid diagram previews inside RightMD, delegating to T3 Code's built-in
// `pele` renderer (lazy-*.js) so zero extra 4.5 MB Mermaid bundle is shipped.
// Strictly sanitizes rendered SVG with an element & attribute allowlist so
// malicious Markdown diagrams can never inject scripts, HTML, styles, or external fetches.

const ALLOWED_SVG_TAGS = new Set([
  'svg', 'g', 'defs', 'symbol', 'title', 'desc',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath',
  'marker', 'clipPath', 'mask', 'pattern',
  'linearGradient', 'radialGradient', 'stop',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer',
  'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap',
  'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
  'feSpecularLighting', 'feTile', 'feTurbulence',
])

// Lowercase allowlist of safe SVG presentation & geometry attributes.
// Deliberately excludes href, xlink:href, src, srcset, style, on*.
const ALLOWED_SVG_ATTRS = new Set([
  'id', 'class', 'xmlns', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy', 'd', 'points', 'transform', 'preserveaspectratio',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'opacity', 'color', 'visibility', 'display', 'overflow', 'vector-effect', 'shape-rendering',
  'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'word-spacing',
  'text-anchor', 'dominant-baseline', 'alignment-baseline', 'text-decoration', 'xml:space',
  'markerwidth', 'markerheight', 'markerunits', 'refx', 'refy', 'orient',
  'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'clip-rule', 'mask', 'filter',
  'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform',
  'patternunits', 'patterntransform', 'spreadmethod',
  'stddeviation', 'in', 'in2', 'result', 'mode', 'operator', 'k1', 'k2', 'k3', 'k4',
  'flood-color', 'flood-opacity', 'values', 'type', 'radius', 'scale',
  'role', 'aria-label', 'aria-labelledby', 'aria-hidden', 'aria-roledescription',
])

const URL_REF_ATTRS = new Set([
  'fill', 'stroke', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask', 'filter',
])

const INTERNAL_URL_RE = /^url\(\s*#[\w:-]+\s*\)$/i
const DANGEROUS_VAL_RE = /(?:javascript|vbscript|data)\s*:|expression\s*\(|@import/i
const SAFE_STYLE_PROP_RE =
  /^(?:--_[a-z0-9-]+|max-width|height|color|font|font-family|font-size|font-weight|font-style|text-decoration|letter-spacing|word-spacing|direction|text-transform|fill|fill-opacity|stroke|stroke-width|stroke-dasharray|stroke-dashoffset|stroke-linecap|stroke-linejoin|stroke-opacity|opacity|rx|ry)$/i
const UNSAFE_STYLE_VAL_RE = /url\s*\(|@import|expression\s*\(|(?:javascript|vbscript|data)\s*:|\\/i

function sanitizeInlineStyle(raw) {
  const safe = []
  for (const part of String(raw || '').split(';')) {
    const idx = part.indexOf(':')
    if (idx <= 0) continue
    const prop = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (!prop || !val) continue
    if (!SAFE_STYLE_PROP_RE.test(prop) || UNSAFE_STYLE_VAL_RE.test(val)) continue
    safe.push(`${prop}:${val}`)
  }
  return safe.join(';')
}

function isSafeAttrValue(name, value) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return true
  if (DANGEROUS_VAL_RE.test(trimmed)) return false
  if (/url\s*\(/i.test(trimmed)) {
    return URL_REF_ATTRS.has(name) && INTERNAL_URL_RE.test(trimmed)
  }
  return true
}

function sanitizeAttrs(el) {
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase()
    if (name === 'style') {
      const cleaned = sanitizeInlineStyle(attr.value)
      if (cleaned) el.setAttribute('style', cleaned)
      else el.removeAttribute(attr.name)
      continue
    }
    if (name.startsWith('on') || !ALLOWED_SVG_ATTRS.has(name) || !isSafeAttrValue(name, attr.value)) {
      el.removeAttribute(attr.name)
    }
  }
}

export function sanitizeSvgToFragment(svgString, { Parser = globalThis.DOMParser, doc: hostDoc = globalThis.document } = {}) {
  if (!Parser || !hostDoc) return null
  const parser = new Parser()
  const parsed = parser.parseFromString(String(svgString || ''), 'image/svg+xml')
  const svg = parsed.documentElement
  if (!svg || svg.tagName.toLowerCase() !== 'svg' || parsed.querySelector('parsererror')) {
    return null
  }

  // Case-insensitive lookup map preserving canonical SVG tag casing
  const allowedLower = new Set([...ALLOWED_SVG_TAGS].map((t) => t.toLowerCase()))

  const cleanNode = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 1) {
        const tag = child.tagName.toLowerCase()
        if (!allowedLower.has(tag)) {
          child.remove()
          continue
        }
        sanitizeAttrs(child)
        cleanNode(child)
      } else if (child.nodeType === 8 || child.nodeType === 7) {
        // Drop comments and processing instructions
        child.remove()
      }
    }
  }

  // Also sanitize attributes on root <svg>
  sanitizeAttrs(svg)
  cleanNode(svg)

  const frag = hostDoc.createDocumentFragment()
  frag.append(hostDoc.importNode(svg, true))
  return frag
}

export function createMermaidRenderer(getT3, { getLang, isDark, t }) {
  let seq = 0
  let disposed = false
  const mounted = new Map() // id -> { panel, source, handle }
  const pendingTimers = new Set()

  async function draw(panel, id, source) {
    if (disposed) return
    const prev = mounted.get(id)
    try {
      prev?.handle?.destroy?.()
    } catch {}
    if (!panel.isConnected) {
      mounted.delete(id)
      return
    }
    try {
      const t3 = typeof getT3 === 'function' ? getT3() : getT3
      const pele = await t3?.getPele?.()
      if (disposed || !panel.isConnected) return
      if (!pele) {
        panel.classList.add('mermaid-preview-error')
        panel.textContent = t('mermaid.error')
        return
      }
      if (typeof pele.renderAsync === 'function') {
        const res = await pele.renderAsync(source, {
          links: false,
          images: false,
        })
        if (disposed || !panel.isConnected) return
        const svg = typeof res === 'string' ? res : res?.svg
        const frag = typeof svg === 'string' && svg.includes('<svg') ? sanitizeSvgToFragment(svg) : null
        if (frag) {
          panel.classList.remove('mermaid-preview-error')
          panel.replaceChildren(frag)
          mounted.set(id, { panel, source, handle: null })
          return
        }
      }
      if (typeof pele.mountAsync === 'function') {
        panel.replaceChildren()
        const handle = await pele.mountAsync(panel, source, {
          links: false,
          images: false,
          zoom: false,
          sanitize: (svgStr) => sanitizeSvgToFragment(svgStr) ?? document.createDocumentFragment(),
        })
        if (disposed || !panel.isConnected) {
          handle?.destroy?.()
          return
        }
        panel.classList.remove('mermaid-preview-error')
        mounted.set(id, { panel, source, handle })
        return
      }
      throw new Error('unsupported pele API')
    } catch {
      if (disposed || !panel.isConnected) return
      panel.classList.add('mermaid-preview-error')
      panel.textContent = t('mermaid.error')
    }
  }

  function renderPreview(language, source) {
    if (disposed || String(language || '').trim().toLowerCase() !== 'mermaid') return null
    const id = `rmd-diagram-${++seq}`
    const placeholder = document.createElement('div')
    placeholder.id = id
    placeholder.className = 'mermaid-preview'
    placeholder.setAttribute('aria-live', 'polite')
    placeholder.textContent = source.trim() ? t('mermaid.drawing') : t('mermaid.empty')
    if (!source.trim()) return placeholder

    const timer = setTimeout(() => {
      pendingTimers.delete(timer)
      if (disposed) return
      // Milkdown clones/sanitizes the placeholder into the actual DOM
      const panel = document.getElementById(id)
      if (!panel) return
      mounted.set(id, { panel, source, handle: null })
      void draw(panel, id, source)
    }, 220)
    pendingTimers.add(timer)
    return placeholder
  }

  function redrawAll() {
    if (disposed) return
    for (const [id, entry] of [...mounted]) {
      const panel = document.getElementById(id)
      if (panel?.isConnected) void draw(panel, id, entry.source)
      else {
        try {
          entry.handle?.destroy?.()
        } catch {}
        mounted.delete(id)
      }
    }
  }

  function clear() {
    for (const timer of pendingTimers) clearTimeout(timer)
    pendingTimers.clear()
    for (const entry of mounted.values()) {
      try {
        entry.handle?.destroy?.()
      } catch {}
    }
    mounted.clear()
  }

  function dispose() {
    disposed = true
    clear()
  }

  return { renderPreview, redrawAll, clear, dispose, getLang, isDark }
}
