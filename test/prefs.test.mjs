import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const legacy = 'eic-prefs'
const current = 'mir-prefs'
const oldPrefs = JSON.stringify({ theme: 'dark', lang: 'zh', scheme: 'codex' })
const newPrefs = JSON.stringify({ theme: 'light', lang: 'en', scheme: 'neutral' })
const index = new URL('../web/index.html', import.meta.url)
const prefs = new URL('../web/src/prefs.js', import.meta.url)

function browser(saved) {
  const values = new Map(Object.entries(saved))
  const globals = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
    sessionStorage: { getItem: () => null },
    location: { search: '' },
    document: { documentElement: { dataset: {} } },
    URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CustomEvent: class {},
    dispatchEvent() {},
  }
  return { globals, values, dataset: globals.document.documentElement.dataset }
}

for (const [name, url, extract] of [
  ['pre-paint script', index, (html) => html.match(/<script>([\s\S]*?)<\/script>/)[1]],
  ['preferences module', prefs, (source) => source.replaceAll(/^export /gm, '')],
]) {
  test(`${name} migrates legacy preferences before applying the theme`, async () => {
    const code = extract(await fs.readFile(url, 'utf8'))
    for (const saved of [undefined, newPrefs]) {
      const { globals, values, dataset } = browser({
        [legacy]: oldPrefs,
        ...(saved === undefined ? {} : { [current]: saved }),
      })
      vm.runInNewContext(code, globals)
      const expected = saved ?? oldPrefs
      assert.equal(values.get(current), expected)
      assert.equal(values.has(legacy), false)
      const { theme, scheme } = JSON.parse(expected)
      assert.deepEqual(dataset, { theme, scheme })
    }
  })
}
