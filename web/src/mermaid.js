import { t } from './i18n.js'
import { isDark } from './prefs.js'
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', sans-serif"
const LIGHT = {
  darkMode: false,
  background: '#f1efe7',
  primaryColor: '#faf9f5',
  primaryTextColor: '#1f1e1d',
  primaryBorderColor: '#b56e52',
  secondaryColor: '#f1efe7',
  tertiaryColor: '#eae6dc',
  lineColor: '#757168',
  textColor: '#1f1e1d',
  mainBkg: '#faf9f5',
  noteBkgColor: '#f5ebd6',
  noteBorderColor: '#c9a66b',
  noteTextColor: '#1f1e1d',
  fontFamily: FONT,
}
const DARK = {
  darkMode: true,
  background: '#2b2a26',
  primaryColor: '#35332e',
  primaryTextColor: '#eceae4',
  primaryBorderColor: '#c47a5e',
  secondaryColor: '#262521',
  tertiaryColor: '#3d3b34',
  lineColor: '#9c988e',
  textColor: '#eceae4',
  mainBkg: '#35332e',
  noteBkgColor: '#3d3524',
  noteBorderColor: '#b58a3b',
  noteTextColor: '#eceae4',
  fontFamily: FONT,
}

let previewId = 0
let renderer

async function loadRenderer() {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    // Warm nodes on the editor's own surfaces, matching style.css.
    theme: 'base',
    themeVariables: isDark() ? DARK : LIGHT,
    secure: [...mermaid.mermaidAPI.defaultConfig.secure, 'htmlLabels', 'themeCSS'],
  })
  return mermaid
}

// Diagrams on the page, by placeholder id, so a theme change can redraw them.
const sources = new Map()

addEventListener('eic-theme', () => {
  renderer = undefined
  for (const [id, source] of sources) {
    const panel = document.getElementById(id)
    if (panel?.isConnected) draw(panel, id, source)
    else sources.delete(id)
  }
})

async function draw(panel, id, source) {
  try {
    const mermaid = await (renderer ??= loadRenderer())
    if (!panel.isConnected) return
    const { svg } = await mermaid.render(`${id}-svg`, source)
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
    if (panel.isConnected) {
      panel.classList.remove('mermaid-preview-error')
      panel.replaceChildren(image)
    }
  } catch {
    panel.classList.add('mermaid-preview-error')
    panel.textContent = t('mermaid.error')
  }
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
  setTimeout(() => {
    const panel = document.getElementById(placeholder.id)
    if (!panel) return
    sources.set(placeholder.id, source)
    draw(panel, placeholder.id, source)
  }, 240)
  return placeholder
}
