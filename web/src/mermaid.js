import { t } from './i18n.js'
import { isDark } from './prefs.js'
let previewId = 0
let renderer

async function loadRenderer() {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    theme: isDark() ? 'dark' : 'neutral',
    secure: [...mermaid.mermaidAPI.defaultConfig.secure, 'htmlLabels', 'themeCSS'],
  })
  return mermaid
}

export function renderMermaidPreview(language, source) {
  if (language.trim().toLowerCase() !== 'mermaid') return null
  const placeholder = document.createElement('div')
  placeholder.id = `eic-diagram-${++previewId}`
  placeholder.className = 'mermaid-preview'
  placeholder.setAttribute('aria-live', 'polite')
  placeholder.textContent = source.trim() ? t('mermaid.drawing') : t('mermaid.empty')
  if (!source.trim()) return placeholder

  // Milkdown sanitizes and copies this placeholder into the preview panel.
  // Render into that copy, and ignore results for blocks edited or removed since.
  setTimeout(async () => {
    const panel = document.getElementById(placeholder.id)
    if (!panel) return
    try {
      const mermaid = await (renderer ??= loadRenderer())
      if (!panel.isConnected) return
      const { svg } = await mermaid.render(`${placeholder.id}-svg`, source)
      if (!panel.isConnected) return
      // Display the diagram in image context, which disables SVG scripts and links.
      const diagram = new DOMParser().parseFromString(svg, 'image/svg+xml')
      const viewBox = diagram.documentElement.getAttribute('viewBox')
      const width = Number(viewBox?.trim().split(/[\s,]+/)[2])
      const image = new Image()
      if (width > 0) image.width = Math.ceil(width)
      image.alt = diagram.querySelector('title')?.textContent || t('mermaid.alt')
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      await image.decode()
      if (panel.isConnected) panel.replaceChildren(image)
    } catch {
      panel.classList.add('mermaid-preview-error')
      panel.textContent = t('mermaid.error')
    }
  }, 240)
  return placeholder
}
