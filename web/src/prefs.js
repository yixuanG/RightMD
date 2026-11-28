// Viewer preferences: color theme and interface language. They live in this
// browser only (localStorage), and every read and write survives a blocked or
// empty storage. index.html applies the theme before first paint with the same
// key, so the page never flashes the wrong colors.
const KEY = 'eic-prefs'
const THEMES = ['system', 'light', 'dark']
const LANGS = ['system', 'zh', 'en']

function load() {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) || '{}')
    return {
      theme: THEMES.includes(p.theme) ? p.theme : 'system',
      lang: LANGS.includes(p.lang) ? p.lang : 'system',
    }
  } catch {
    return { theme: 'system', lang: 'system' }
  }
}

export const prefs = load()

export function savePrefs(next) {
  Object.assign(prefs, next)
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {}
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')

// The theme in effect: 'light' or 'dark', written to <html data-theme>. A change
// is announced as the window event 'eic-theme', so parts that paint their own
// colors (code blocks, Mermaid diagrams) can redraw.
export function applyTheme() {
  const theme = prefs.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : prefs.theme
  const changed = document.documentElement.dataset.theme !== theme
  document.documentElement.dataset.theme = theme
  if (changed) dispatchEvent(new CustomEvent('eic-theme', { detail: theme }))
  return theme
}

export const isDark = () => document.documentElement.dataset.theme === 'dark'

systemDark.addEventListener('change', () => prefs.theme === 'system' && applyTheme())
applyTheme()
