import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const read = (file) => fs.readFile(new URL(file, import.meta.url), 'utf8')
const prefsModule = (await read('../web/src/prefs.js')).replaceAll(/^export /gm, '')
const prePaint = (await read('../web/index.html')).match(/<script>([\s\S]*?)<\/script>/)[1]

// Runs a script against the preferences saved in a browser.
function run(code, saved = {}, { search = '', session = {} } = {}) {
  const values = new Map(Object.entries(saved))
  const store = (map) => ({ getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) })
  const globals = {
    localStorage: store(values),
    sessionStorage: store(new Map(Object.entries(session))),
    location: { search },
    document: { documentElement: { dataset: {} } },
    URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CustomEvent: class {},
    dispatchEvent() {},
  }
  vm.runInNewContext(code, globals)
  return { values, out: globals.out, dataset: { ...globals.document.documentElement.dataset } }
}

for (const [name, code] of [['pre-paint script', prePaint], ['preferences module', prefsModule]]) {
  test(`${name} applies saved preferences, the earlier product’s too, and ignores bad values`, () => {
    const old = JSON.stringify({ theme: 'dark', scheme: 'codex' })
    const now = JSON.stringify({ theme: 'light', scheme: 'neutral', size: 'large', width: 'wide' })
    const migrated = run(code, { 'eic-prefs': old })
    assert.deepEqual(migrated.dataset, { theme: 'dark', scheme: 'codex', size: 'medium', width: 'standard' })
    assert.deepEqual([...migrated.values], [['mir-prefs', old]])
    assert.deepEqual(run(code, { 'eic-prefs': old, 'mir-prefs': now }).dataset, JSON.parse(now))
    const { size, width } = run(code, { 'mir-prefs': '{"size":"bogus","width":"full"}' }).dataset
    assert.deepEqual([size, width], ['medium', 'full'])
  })
}

test('reading preferences survive saving and reloading', () => {
  const { values } = run(`${prefsModule}\nsavePrefs({ size: 'small', width: 'full' })`)
  assert.deepEqual(run(prefsModule, Object.fromEntries(values)).dataset, { theme: 'light', scheme: 'neutral', size: 'small', width: 'full' })
})

test('only a page Claude Code opened, outside a T3 thread, sends quotes to the prompt box', () => {
  const code = `${prefsModule}\nglobalThis.out = JSON.stringify([usesComposer(), t3Thread()])`
  for (const [search, session, want] of [
    ['', {}, [true, '']],
    ['?harness=claude', {}, [true, '']],
    ['?harness=codex-mcp-client', {}, [false, '']],
    ['?harness=claude&thread=mcp%3Aabc-1', {}, [false, 'mcp:abc-1']],
    ['?thread=-rf', {}, [true, '']],
    // a new launch in a reused tab decides for itself; in-page navigation keeps the thread
    ['?t=x', { 'mir-thread': 'abc' }, [true, '']],
    ['?file=a', { 'mir-thread': 'abc' }, [false, 'abc']],
  ]) assert.deepEqual(JSON.parse(run(code, {}, { search, session }).out), want, search)
})
