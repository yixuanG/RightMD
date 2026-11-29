// The settings menu behind the gear button: light/dark, colour scheme and
// interface language. Appearance and scheme repaint at once and leave the menu
// open, so choices can be compared (code blocks and Mermaid diagrams redraw on
// the 'mir-theme' event). A language change reloads the page, after saving.
import { $, h, toast } from './dom.js'
import { iconSettings } from './icons.js'
import { t } from './i18n.js'
import { applyTheme, prefs, savePrefs } from './prefs.js'
import { app } from './state.js'

export function createSettings(ctx) {
  const button = $('#btn-settings')
  let pop = null

  async function reloadSaved() {
    if (app.pendingDisk) return toast(t('toast.resolveFirst'), 'err')
    if (app.dirty) await ctx.files.save({ quiet: true })
    if (app.dirty || app.pendingDisk) return toast(t('toast.resolveFirst'), 'err')
    location.reload()
  }

  function setTheme(theme) {
    if (theme === prefs.theme) return
    savePrefs({ theme })
    applyTheme()
  }

  function setScheme(scheme) {
    if (scheme === prefs.scheme) return
    savePrefs({ scheme })
    applyTheme()
  }

  function setLang(lang) {
    if (lang === prefs.lang) return
    savePrefs({ lang })
    reloadSaved()
  }

  // A row of mutually exclusive choices, read by screen readers as radio buttons.
  // Picking marks the choice in place; only `closes` rows dismiss the menu.
  function segment(label, value, options, onPick, closes = false) {
    return h(
      'div',
      { class: 'set-row' },
      h('span', { class: 'set-label', id: `set-${label}` }, t(`settings.${label}`)),
      h(
        'div',
        { class: 'seg', role: 'radiogroup', 'aria-labelledby': `set-${label}` },
        options.map(([v, text]) =>
          h(
            'button',
            {
              class: v === value ? 'on' : '',
              role: 'radio',
              'aria-checked': String(v === value),
              onclick: (e) => {
                if (closes) close()
                else mark(e.currentTarget)
                onPick(v)
              },
            },
            text,
          ),
        ),
      ),
    )
  }

  function mark(button) {
    for (const b of button.parentElement.children) {
      b.classList.toggle('on', b === button)
      b.setAttribute('aria-checked', String(b === button))
    }
  }

  function open() {
    if (pop) return close()
    pop = h(
      'div',
      { class: 'settings-pop', role: 'dialog', 'aria-label': t('settings') },
      segment('theme', prefs.theme, [
        ['system', t('settings.system')],
        ['light', t('settings.light')],
        ['dark', t('settings.dark')],
      ], setTheme),
      // Brand names stay as they are in both languages.
      segment('scheme', prefs.scheme, [
        ['auto', t('settings.auto')],
        ['neutral', t('settings.neutral')],
        ['claude', 'Claude'],
        ['codex', 'Codex'],
      ], setScheme),
      // Language names are shown in their own language, so either can be found.
      segment('language', prefs.lang, [
        ['system', t('settings.system')],
        ['zh', '中文'],
        ['en', 'English'],
      ], setLang, true),
    )
    document.body.append(pop)
    const r = button.getBoundingClientRect()
    pop.style.top = `${r.bottom + 6}px`
    pop.style.right = `${Math.max(8, innerWidth - r.right)}px`
    button.setAttribute('aria-expanded', 'true')
    pop.querySelector('.seg button.on')?.focus()
    setTimeout(() => addEventListener('pointerdown', outside, true))
    addEventListener('keydown', onKey, true)
  }

  function close() {
    if (!pop) return
    pop.remove()
    pop = null
    button.setAttribute('aria-expanded', 'false')
    removeEventListener('pointerdown', outside, true)
    removeEventListener('keydown', onKey, true)
  }

  const outside = (e) => !pop?.contains(e.target) && !button.contains(e.target) && close()
  const onKey = (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    close()
    button.focus()
  }

  button.addEventListener('click', open)
  return { open, close }
}

export const settingsButton = () =>
  h(
    'button',
    {
      class: 'ghost icon',
      id: 'btn-settings',
      title: t('settings'),
      'aria-label': t('settings'),
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
    },
    iconSettings(),
  )
