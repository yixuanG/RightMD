// The settings menu behind the gear button: color theme and interface language.
// A theme change repaints at once; code blocks and Mermaid diagrams pick their
// colors when they are created, so a document holding any is reloaded (after
// saving). A language change always reloads, after saving.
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
    if (document.querySelector('.milkdown .cm-editor')) reloadSaved()
  }

  function setLang(lang) {
    if (lang === prefs.lang) return
    savePrefs({ lang })
    reloadSaved()
  }

  // A row of mutually exclusive choices, read by screen readers as radio buttons.
  function segment(label, value, options, onPick) {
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
              onclick: () => {
                close()
                onPick(v)
              },
            },
            text,
          ),
        ),
      ),
    )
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
      // Language names are shown in their own language, so either can be found.
      segment('language', prefs.lang, [
        ['system', t('settings.system')],
        ['zh', '中文'],
        ['en', 'English'],
      ], setLang),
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
