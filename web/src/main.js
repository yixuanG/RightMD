import { Crepe } from '@milkdown/crepe'
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror'
import { editorViewCtx, serializerCtx, schemaCtx, remarkCtx } from '@milkdown/kit/core'
import { replaceAll, getMarkdown, $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import './style.css'
import { Preserver, splitFrontmatter, quoteLines, lineDiff, normLine } from './preserve.js'
import { renderMermaidPreview } from './mermaid.js'

// ---------------------------------------------------------------- api
// The session token rides in an HttpOnly cookie set by the /?t=<token> link the
// md-bridge pane opens; same-origin fetch and EventSource send it on their own.
const H = { 'content-type': 'application/json', 'x-md-bridge': '1' }
let authLost = false
let claimTried = false
let claiming = null
function claimPreviewCookie() {
  if (claimTried) return Promise.resolve(false)
  claiming ??= (async () => {
    for (const wait of [0, 180]) {
      if (wait) await new Promise((r) => setTimeout(r, wait))
      const res = await fetch('/api/preview-claim').catch(() => null)
      if (res?.ok) return true
    }
    claimTried = true
    return false
  })().finally(() => {
    claiming = null
  })
  return claiming
}
function onUnauthorized() {
  if (authLost) return
  authLost = true
  const b = document.getElementById('banner')
  if (b) {
    b.hidden = false
    b.className = 'warn'
    b.textContent = '这个编辑器页面没有授权（服务重启过，或不是从 Claude Code 打开的）。请在 md-bridge 侧栏面板里点「打开编辑器」重新打开。'
  }
}
async function call(p, init) {
  let r = await fetch(p, init)
  if (r.status === 401 && (await claimPreviewCookie())) r = await fetch(p, init)
  const j = await r.json().catch(() => ({}))
  if (r.status === 401) onUnauthorized()
  if (!r.ok) throw Object.assign(new Error(r.status === 401 ? '未授权：请从 md-bridge 面板重新打开编辑器' : j.error || r.statusText), { status: r.status, body: j })
  return j
}
const api = {
  get: (p) => call(p),
  send: (method, p, body) => call(p, { method, headers: H, body: JSON.stringify(body) }),
}

// ---------------------------------------------------------------- dom
const $ = (s, el = document) => el.querySelector(s)
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k))
  return el
}
const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = isMac ? '⌘' : 'Ctrl'
const scrollBehavior = () => matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'

function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg)
  $('#toasts').append(t)
  setTimeout(() => t.classList.add('out'), 2200)
  setTimeout(() => t.remove(), 2600)
}

// ---------------------------------------------------------------- highlight plugin
const hlKey = new PluginKey('rea-highlight')
const highlightPlugin = $prose(
  () =>
    new Plugin({
      key: hlKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const meta = tr.getMeta(hlKey)
          if (meta === null) return DecorationSet.empty
          if (meta?.blocks) {
            return DecorationSet.create(tr.doc, meta.blocks.map(([from, to]) => Decoration.node(from, to, { class: 'rea-flash-block' })))
          }
          if (meta) {
            const { from, to, cls } = meta
            if (from >= to) return DecorationSet.empty
            return DecorationSet.create(tr.doc, [Decoration.inline(from, to, { class: cls })])
          }
          return set.map(tr.mapping, tr.doc)
        },
      },
      props: { decorations: (s) => hlKey.getState(s) },
    }),
)

// ---------------------------------------------------------------- app state
const app = {
  crepe: null,
  preserver: null,
  path: null,
  rel: null,
  name: null,
  baseHash: null,
  savedText: '',
  dirty: false,
  saving: false,
  saveTimer: null,
  pendingDisk: null, // {content, hash} from an external change while dirty, or a 409
  loading: false,
}

const params = new URLSearchParams(location.search)

// ---------------------------------------------------------------- shell
document.body.append(
  h(
    'div',
    { id: 'shell' },
    h(
      'header',
      { id: 'bar' },
      h('button', { class: 'ghost', id: 'btn-files', title: `打开文件 (${MOD}P)`, 'aria-haspopup': 'dialog', onclick: () => openPicker() },
        iconFiles(), h('span', { id: 'fname' }, '打开文件'), h('span', { id: 'dirty', title: '未保存', hidden: true }),
      ),
      h('div', { class: 'spacer' }),
      h('span', { id: 'status', role: 'status' }),
      h('button', { class: 'ghost', id: 'btn-quote', title: `AI 编辑 (${MOD}L)`, 'aria-label': 'AI 编辑', onpointerdown: (e) => e.preventDefault(), onclick: () => openQuoteFromSelection() }, iconSpark(), h('span', {}, 'AI 编辑')),
      h('button', { class: 'ghost icon', id: 'btn-outline', title: '大纲', 'aria-pressed': 'false', 'aria-controls': 'outline', onclick: () => toggleOutline() }, iconOutline()),
      h('button', { class: 'ghost icon', id: 'btn-source', title: '查看源码', 'aria-pressed': 'false', onclick: () => toggleSource() }, iconCode()),
    ),
    h('nav', { id: 'tabs', 'aria-label': '打开的文件', hidden: true }),
    h('div', { id: 'banner', hidden: true }),
    h('div', { id: 'body' }, h('nav', { id: 'outline', 'aria-label': '文档大纲', hidden: true }), h('main', { id: 'scroller' }, h('div', { id: 'editor' }), h('pre', { id: 'source', hidden: true }))),
    h('div', { id: 'empty', hidden: true }),
  ),
  h('div', { id: 'toasts', role: 'status' }),
)

function setStatus(text, kind = '') {
  const s = $('#status')
  s.textContent = text
  s.className = kind
}
function setDirty(d) {
  app.dirty = d
  $('#dirty').hidden = !d
  document.title = `${d ? '● ' : ''}${app.name || 'Markdown'}`
  document.querySelector('#tabs .tab.on')?.classList.toggle('dirty', d)
}

// ---------------------------------------------------------------- editor lifecycle
async function mountEditor(body) {
  if (app.crepe) await app.crepe.destroy()
  $('#editor').innerHTML = ''
  const crepe = new Crepe({
    root: $('#editor'),
    defaultValue: body,
    features: { [Crepe.Feature.AI]: false, [Crepe.Feature.TopBar]: false },
    featureConfigs: {
      [Crepe.Feature.Placeholder]: { text: '输入 / 唤起命令，或直接开始写…', mode: 'doc' },
      [Crepe.Feature.ImageBlock]: { proxyDomURL: resolveAsset },
      [Crepe.Feature.CodeMirror]: {
        renderPreview: renderMermaidPreview,
        previewLabel: '图表预览',
        previewToggleText: (previewOnly) => (previewOnly ? '编辑源码' : '仅看图表'),
      },
      [Crepe.Feature.Toolbar]: {
        buildToolbar: (builder) => {
          builder.addGroup('rea-ai', 'AI').addItem('rea-quote', {
            icon: iconSpark().outerHTML,
            label: 'AI 编辑',
            active: () => false,
            onRun: () => openQuoteFromSelection(),
          })
        },
      },
    },
  })
  crepe.editor.use(highlightPlugin)
  crepe.on((l) => {
    l.updated(() => {
      if (app.loading) return
      scheduleDirtyCheck()
    })
  })
  await crepe.create()
  if (!matchMedia('(prefers-color-scheme: dark)').matches) crepe.editor.action(setCodeMirrorTheme([]))
  app.crepe = crepe
  return crepe
}

function ctxGet(slice) {
  return app.crepe.editor.ctx.get(slice)
}

function makePreserver() {
  const serializer = ctxGet(serializerCtx)
  const remark = ctxGet(remarkCtx)
  return new Preserver({
    serialize: (doc) => serializer(doc),
    schema: ctxGet(schemaCtx),
    // Milkdown's remark plugins read the source from the vfile (file.value), so pass it.
    parse: (md) => remark.runSync(remark.parse(md), md),
    // untransformed tree: keeps positions for blocks the transforms rebuild
    parseRaw: (md) => remark.parse(md),
  })
}

function currentOutput() {
  const view = ctxGet(editorViewCtx)
  return app.preserver.output(view.state.doc)
}

// Live check against the editor's current doc. `app.dirty` lags behind typing by
// Milkdown's ~200ms listener debounce plus our own 120ms, so never trust it for
// decisions that could drop an edit.
function hasLocalEdits() {
  if (!app.preserver || !app.crepe || app.loading) return false
  return currentOutput().text !== app.savedText
}

// Serialize editor mounts. A second request for the same path joins the first,
// and a newer request can skip a mount that has not started yet.
let opening = null
function openFile(path, opts = {}) {
  if (opening?.path === path && !opts.refresh) {
    if (opts.notify) opening.options.notify = true
    return opening.promise
  }
  const previous = opening?.promise
  const request = { path, options: { ...opts } }
  request.promise = Promise.resolve(previous)
    .then(() => opening === request && openFileNow(request))
    .catch((e) => {
      toast(`打不开：${e.message}`, 'err')
      if (!app.path) void showEmpty()
      return false
    })
    .finally(() => { if (opening === request) opening = null })
  opening = request
  return request.promise
}
async function openFileNow(request) {
  const { path, options } = request
  if (options.refresh && app.path !== path) return false
  const file = await api.get(`/api/file?path=${encodeURIComponent(path)}`)
  if (opening !== request) return false
  const sameFile = app.path === file.path && app.crepe
  if (options.refresh && sameFile && hasLocalEdits()) {
    app.pendingDisk = { content: file.content, hash: file.hash }
    clearTimeout(app.saveTimer)
    showConflict('文件在磁盘上被改动了，而你还有没保存的修改。')
    return false
  }
  if (app.path && !sameFile && (app.saving || hasLocalEdits())) {
    await save({ quiet: true })
    if (opening !== request) return false
    if (hasLocalEdits()) {
      toast('先处理当前文件的保存问题，再切换文件。', 'err')
      return false
    }
  }
  const scrollTop = $('#scroller').scrollTop
  if (!options.refresh) closeQuote()
  clearTimeout(dirtyTimer)
  clearTimeout(app.saveTimer)
  hideEmpty()
  app.loading = true
  try {
    const { body } = splitFrontmatter(file.content)
    if (sameFile) app.crepe.editor.action(replaceAll(body))
    else await mountEditor(body)
    app.preserver = app.preserver && sameFile ? app.preserver : makePreserver()
    app.preserver.rebase(file.content, ctxGet(editorViewCtx).state.doc)
    Object.assign(app, { path: file.path, rel: file.rel, name: file.name, baseHash: file.hash, savedText: file.content, pendingDisk: null })
  } finally {
    app.loading = false
  }
  setDirty(false)
  hideBanner()
  $('#fname').textContent = file.name
  $('#btn-files').title = `${file.rel} · 打开文件 (${MOD}P)`
  setStatus(app.preserver.isMapped ? '' : '格式保留：整篇', app.preserver.isMapped ? '' : 'warn')
  const u = new URL(location.href)
  u.searchParams.set('file', file.path)
  history.replaceState(null, '', u)
  connectEvents()
  $('#scroller').scrollTop = options.keepScroll ? scrollTop : 0
  if (!$('#source').hidden) renderSource()
  renderOutline()
  addTab(file)
  if (options.notify && opening === request) {
    await api.send('POST', '/api/current', { path: file.path }).catch(() => {})
  }
  return true
}

// ---------------------------------------------------------------- tabs
// Files opened in this window stay as tabs (kept across reloads). Switching saves
// the current file first; openFile refuses to leave a file it could not save.
app.tabs = (() => {
  try {
    const t = JSON.parse(localStorage.getItem('rea-tabs') || '[]')
    return Array.isArray(t) ? t.filter((x) => x && typeof x.path === 'string').slice(0, 30) : []
  } catch {
    return []
  }
})()
function storeTabs() {
  localStorage.setItem('rea-tabs', JSON.stringify(app.tabs))
}
function addTab(file) {
  const t = { path: file.path, rel: file.rel, name: file.name }
  const i = app.tabs.findIndex((x) => x.path === file.path)
  if (i >= 0) app.tabs[i] = t
  else app.tabs.push(t)
  storeTabs()
  renderTabs()
}
function switchTab(path) {
  return path === app.path ? Promise.resolve(true) : openFile(path, { notify: true })
}
async function closeTab(path) {
  const i = app.tabs.findIndex((x) => x.path === path)
  if (i < 0 || app.tabs.length < 2) return
  if (path === app.path) {
    const next = app.tabs[i + 1] ?? app.tabs[i - 1]
    if (!(await switchTab(next.path)) || app.path === path) return
  }
  app.tabs = app.tabs.filter((t) => t.path !== path)
  storeTabs()
  renderTabs()
  ;($('#tabs .tab.on .tab-name') ?? $('#btn-files')).focus()
}
function renderTabs() {
  const nav = $('#tabs')
  nav.hidden = app.tabs.length < 2
  if (nav.hidden) return
  nav.replaceChildren(
    ...app.tabs.map((t) => {
      const on = t.path === app.path
      return h('div', { class: `tab${on ? ' on' : ''}${on && app.dirty ? ' dirty' : ''}` },
        h('button', { class: 'tab-name', title: t.rel, 'aria-current': on ? 'true' : null, onclick: () => switchTab(t.path), onauxclick: (e) => e.button === 1 && closeTab(t.path) }, t.name),
        h('button', { class: 'tab-x', title: '关闭', 'aria-label': `关闭 ${t.name}`, onclick: () => closeTab(t.path) }, iconClose()),
      )
    }),
  )
  nav.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

// ---------------------------------------------------------------- dirty + save
let dirtyTimer = null
function scheduleDirtyCheck() {
  clearTimeout(dirtyTimer)
  dirtyTimer = setTimeout(() => {
    if (!app.preserver || app.loading) return
    const out = currentOutput()
    const d = out.text !== app.savedText
    setDirty(d)
    if (!$('#source').hidden) renderSource(out.text)
    renderOutline()
    clearTimeout(app.saveTimer)
    if (d && !app.pendingDisk && app.autosave !== false) app.saveTimer = setTimeout(() => save({ quiet: true }), 1200)
  }, 120)
}

// One save at a time. A call made while a save is in flight returns that same
// promise and marks a follow-up, so an edit typed during the request still gets
// written once the request settles.
let inflight = null
async function save(opts = {}) {
  if (inflight) {
    if (opts.force) app.forceAfter = true
    app.saveAgain = true
    return inflight
  }
  inflight = doSave(opts).finally(() => {
    inflight = null
  })
  await inflight
  if (app.saveAgain || app.forceAfter) {
    const force = !!app.forceAfter
    app.saveAgain = app.forceAfter = false
    if (!app.pendingDisk || force) return save({ quiet: true, force })
  }
}

async function doSave({ quiet = false, force = false } = {}) {
  if (!app.path || !app.preserver || app.loading) return
  clearTimeout(app.saveTimer)
  const out = currentOutput()
  if (out.text === app.savedText && !force) {
    setDirty(false)
    if (!quiet) setStatus('已保存', 'ok')
    return
  }
  const forPath = app.path
  const conflictHash = app.pendingDisk?.hash
  app.saving = true
  setStatus('保存中…')
  try {
    const r = await api.send('PUT', '/api/file', { path: forPath, content: out.text, baseHash: app.baseHash, force })
    if (app.path !== forPath) return // switched files meanwhile; don't touch the new file's state
    app.baseHash = r.hash
    app.savedText = out.text
    // only clear the conflict this save actually resolved
    if (force || !app.pendingDisk || app.pendingDisk.hash === conflictHash) {
      app.pendingDisk = null
      hideBanner()
    }
    setDirty(currentOutput().text !== app.savedText)
    setStatus('已保存', 'ok')
    setTimeout(() => $('#status').textContent === '已保存' && setStatus(''), 1500)
  } catch (e) {
    if (app.path !== forPath) return
    if (e.status === 409) {
      app.pendingDisk = { content: e.body.diskContent, hash: e.body.diskHash }
      showConflict(e.body.missing ? '保存被拦下：磁盘上的文件已被删除或移走。' : '保存被拦下：磁盘上的文件在你编辑期间被改过。')
      setStatus('有冲突', 'err')
    } else {
      setStatus('保存失败', 'err')
      toast(`保存失败：${e.message}`, 'err')
    }
  } finally {
    app.saving = false
  }
}

// ---------------------------------------------------------------- external changes
let es = null
let esPath = null
function connectEvents() {
  if (es && esPath === app.path) return
  es?.close()
  esPath = app.path
  es = new EventSource(`/api/events${app.path ? `?path=${encodeURIComponent(app.path)}` : ''}`)
  es.onmessage = (m) => onEvent(JSON.parse(m.data))
  es.onerror = () => {
    // a 401 closes an EventSource for good; ask once so the banner explains why
    if (es.readyState === EventSource.CLOSED) api.get('/api/health').catch(() => {})
    setStatus(authLost ? '未授权' : '连接断开，重连中…', 'warn')
  }
  es.onopen = () => $('#status').textContent.startsWith('连接断开') && setStatus('')
}

async function onEvent(ev) {
  if (ev.type === 'file-changed' && ev.path === app.path) {
    if (opening && opening.path !== ev.path) await opening.promise
    if (ev.path !== app.path || ev.hash === app.baseHash) return
    if (!hasLocalEdits() && !app.saving) {
      await openFile(app.path, { keepScroll: true, refresh: true })
      if (app.baseHash === ev.hash) {
        flashChanged()
        toast('已同步磁盘上的改动')
      }
    } else {
      app.pendingDisk = { content: ev.content, hash: ev.hash }
      clearTimeout(app.saveTimer)
      showConflict('文件在磁盘上被改动了（可能是对话里的 Claude 改的），而你这边还有没保存的修改。')
    }
  } else if (ev.type === 'file-removed' && ev.path === app.path) {
    app.pendingDisk = { content: '', hash: null, missing: true }
    clearTimeout(app.saveTimer)
    showBanner([h('span', {}, '文件已被删除或移走。'), h('div', { class: 'spacer' }), h('button', { class: 'primary', onclick: () => save({ force: true }) }, '用当前内容重新保存')], 'warn')
  } else if (ev.type === 'open' && ev.path !== app.path) {
    openFile(ev.path)
  } else if (ev.type === 'locate') {
    if (ev.path !== app.path || opening) await openFile(ev.path)
    if (ev.path !== app.path || app.loading) return
    requestAnimationFrame(() => {
      if (ev.path === app.path && !app.loading) locate(ev.text, ev.lines)
    })
  } else if (ev.type === 'quote-delivered') {
    setStatus('引用已投递', 'ok')
    setTimeout(() => $('#status').textContent === '引用已投递' && setStatus(''), 2000)
  }
}

function flashChanged() {
  $('#editor').classList.remove('synced')
  void $('#editor').offsetWidth
  $('#editor').classList.add('synced')
}

// ---------------------------------------------------------------- banner / conflict
function showBanner(kids, kind = '') {
  const b = $('#banner')
  b.className = kind
  b.replaceChildren(...kids)
  b.hidden = false
}
function hideBanner() {
  $('#banner').hidden = true
}
function showConflict(msg) {
  showBanner(
    [
      h('span', {}, msg),
      h('div', { class: 'spacer' }),
      h('button', { onclick: () => showDiff() }, '看差异'),
      h('button', { onclick: () => openFile(app.path, { keepScroll: true }) }, '载入磁盘版本'),
      h('button', { class: 'primary', onclick: () => save({ force: true }) }, '用我的覆盖'),
    ],
    'warn',
  )
}
function showDiff() {
  const mine = currentOutput().text
  const disk = app.pendingDisk?.content ?? ''
  const rows = lineDiff(disk, mine)
  const ctx = 2
  const keep = rows.map((r, i) => r.t !== ' ' || rows.slice(Math.max(0, i - ctx), i + ctx + 1).some((x) => x.t !== ' '))
  const pre = h('pre', { class: 'diff' })
  let gap = false
  rows.forEach((r, i) => {
    if (!keep[i]) {
      if (!gap) pre.append(h('div', { class: 'gap' }, '⋯'))
      gap = true
      return
    }
    gap = false
    pre.append(h('div', { class: r.t === '+' ? 'add' : r.t === '-' ? 'del' : '' }, `${r.t} ${r.s}`))
  })
  modal('差异（− 磁盘版本　+ 我的版本）', pre)
}
function modal(title, body) {
  const trigger = document.activeElement
  const close = () => {
    wrap.close()
    wrap.remove()
    trigger?.focus()
  }
  const wrap = h('dialog', {
    class: 'modal-wrap', 'aria-label': title,
    onclick: (e) => e.target === wrap && close(),
    oncancel: (e) => { e.preventDefault(); close() },
  }, h('div', { class: 'modal' },
    h('div', { class: 'modal-head' }, h('b', {}, title), h('button', { class: 'ghost icon', 'aria-label': '关闭', onclick: close }, iconClose())),
    body,
  ))
  document.body.append(wrap)
  wrap.showModal()
  return close
}

// ---------------------------------------------------------------- outline
const narrowPane = matchMedia('(max-width: 700px)')
function toggleOutline(show = $('#outline').hidden) {
  $('#outline').hidden = !show
  $('#btn-outline').classList.toggle('on', show)
  $('#btn-outline').setAttribute('aria-pressed', String(show))
  if (!narrowPane.matches) localStorage.setItem('rea-outline', show ? '1' : '0')
  if (show) renderOutline()
}
function syncOutlinePreference() {
  toggleOutline(!narrowPane.matches && localStorage.getItem('rea-outline') === '1')
}
narrowPane.addEventListener('change', syncOutlinePreference)
function renderOutline() {
  const o = $('#outline')
  if (o.hidden || !app.crepe) return
  const view = ctxGet(editorViewCtx)
  const items = []
  view.state.doc.forEach((n, off) => {
    if (n.type.name === 'heading' && n.textContent.trim()) items.push({ level: n.attrs.level || 1, text: n.textContent, pos: off })
  })
  const min = Math.min(...items.map((i) => i.level))
  o.replaceChildren(
    h('div', { class: 'ol-head' }, '大纲'),
    ...(items.length
      ? items.map((it) =>
          h(
            'button',
            {
              class: 'ol-item',
              style: `padding-left: ${10 + (it.level - min) * 12}px`,
              title: it.text,
              onclick: () => {
                if (!$('#source').hidden) toggleSource()
                view.nodeDOM(it.pos)?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' })
                if (narrowPane.matches) {
                  toggleOutline(false)
                  $('#btn-outline').focus()
                }
              },
            },
            it.text,
          ),
        )
      : [h('div', { class: 'ol-none' }, '没有标题')]),
  )
}

// ---------------------------------------------------------------- source view
function toggleSource() {
  const src = $('#source')
  src.hidden = !src.hidden
  $('#editor').hidden = !src.hidden
  $('#btn-source').classList.toggle('on', !src.hidden)
  $('#btn-source').setAttribute('aria-pressed', String(!src.hidden))
  if (!src.hidden) {
    closeQuote()
    renderSource()
  }
}
function renderSource(text) {
  $('#source').textContent = text ?? (app.preserver ? currentOutput().text : '')
}

// ---------------------------------------------------------------- selection quote (AI 编辑)
function selectionInfo() {
  if (!app.crepe || app.loading || $('#editor').hidden) return null
  const view = ctxGet(editorViewCtx)
  const { from, to, $from, $to, empty } = view.state.selection
  if (empty) return null
  const md = app.crepe.editor.action(getMarkdown({ from, to })).trim()
  const plain = view.state.doc.textBetween(from, to, '\n', ' ').trim()
  const text = md || plain
  if (!text) return null
  const fromIdx = $from.index(0)
  const toIdx = Math.max(fromIdx, $to.index(0) - ($to.parentOffset === 0 && $to.depth === 1 && $to.index(0) > fromIdx ? 1 : 0))
  const out = currentOutput()
  const lines = quoteLines(out, fromIdx, toIdx, text)
  let heading
  const doc = view.state.doc
  for (let i = fromIdx; i >= 0; i--) {
    const n = doc.child(i)
    if (n.type.name === 'heading') {
      heading = `${'#'.repeat(n.attrs.level || 1)} ${n.textContent}`
      break
    }
  }
  return { from, to, text, lines, heading, view }
}

let quoteUi = null
function openQuoteFromSelection() {
  if (quoteUi) return quoteUi.input.focus()
  const info = selectionInfo()
  if (!info) return toast('先选中一段文字')

  const { view, from, to, text, lines, heading } = info
  const source = app.path
  const selectedDoc = view.state.doc
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  clearTimeout(locateTimer)
  view.dispatch(view.state.tr.setMeta(hlKey, { from, to, cls: 'rea-hl' }))
  const input = h('textarea', { rows: 2, 'aria-label': '给 Claude 的修改要求', placeholder: '这段要怎么改？' })
  const error = h('div', { class: 'qp-error', role: 'status', hidden: true })
  const addBtn = h('button', { class: 'primary', title: '加入对话 (↵)', onclick: () => submit('insert') }, '加入对话')
  const sendBtn = h('button', { class: 'ghost', title: `直接发送 (${MOD}↵)`, onclick: () => submit('send') }, iconSend(), '直接发送')
  const box = h('div', { class: 'qp', role: 'dialog', 'aria-label': 'AI 编辑' },
    h('div', { class: 'qp-head' },
      h('strong', {}, 'AI 编辑'),
      h('button', { class: 'ghost icon', title: '关闭 (Esc)', 'aria-label': '关闭 AI 编辑', onclick: () => closeQuote(true) }, iconClose()),
    ),
    h('blockquote', { class: 'qp-quote' },
      h('div', { class: 'qp-location', title: app.rel }, `${app.name}${lines ? `:${lines}` : ''}`),
      h('div', { class: 'qp-text' }, text.replace(/\s+/g, ' ').slice(0, 240)),
    ),
    input, error,
    h('div', { class: 'qp-footer' },
      h('span', { class: 'qp-hint' }, '⇧↵ 换行'),
      h('div', { class: 'qp-actions' }, sendBtn, addBtn),
    ),
  )
  quoteUi = { box, input, lifecycle, view }
  document.body.append(box)

  function place() {
    if (view.isDestroyed) return closeQuote()
    const range = hlKey.getState(view.state).find()[0]
    const viewportBottom = visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight
    const minTop = Math.max(visualViewport?.offsetTop ?? 0, $('#bar').getBoundingClientRect().bottom) + 8
    box.style.maxHeight = `${Math.max(0, viewportBottom - minTop - 8)}px`
    const start = view.coordsAtPos(range?.from ?? view.state.selection.from)
    const end = view.coordsAtPos(range?.to ?? view.state.selection.to, -1)
    const left = Math.max(12, Math.min(start.left, innerWidth - box.offsetWidth - 12))
    const bottom = viewportBottom - box.offsetHeight - 8
    const top = end.bottom + 8 <= bottom ? end.bottom + 8 : start.top - box.offsetHeight - 8
    box.style.left = `${left}px`
    box.style.top = `${Math.max(minTop, Math.min(top, bottom))}px`
  }
  input.addEventListener('input', () => {
    input.style.height = 'auto'
    input.style.height = `${Math.min(132, input.scrollHeight)}px`
    error.hidden = true
    place()
  })
  box.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'Escape') { e.preventDefault(); closeQuote(true) }
    if (e.target !== input || e.key !== 'Enter' || e.shiftKey) return
    e.preventDefault()
    void submit(e.metaKey || e.ctrlKey ? 'send' : 'insert')
  })
  addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) closeQuote() }, { capture: true, signal })
  $('#scroller').addEventListener('scroll', place, { passive: true, signal })
  addEventListener('resize', place, { signal })
  visualViewport?.addEventListener('resize', place, { signal })
  place()
  input.focus({ preventScroll: true })

  function showError(message) {
    error.textContent = message
    error.hidden = false
    if (box.isConnected) place()
  }
  async function submit(mode) {
    if (addBtn.disabled) return
    const prompt = input.value.trim()
    if (mode === 'send' && !prompt) {
      showError('写一句修改要求，或只把选区加入对话。')
      input.focus()
      return
    }
    addBtn.disabled = sendBtn.disabled = true
    box.setAttribute('aria-busy', 'true')
    error.hidden = true
    try {
      if (app.path === source && hasLocalEdits()) await save({ quiet: true })
      if (signal.aborted) return
      if (!view.state.doc.eq(selectedDoc)) return showError('原文已更新。请重新选择要引用的段落。')
      if (app.pendingDisk || hasLocalEdits()) {
        showError('先解决当前文件的保存问题，再提交引用。')
        return
      }
      await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, mode })
      toast('引用已加入对话队列', 'ok')
      if (quoteUi?.box === box) closeQuote(true)
    } catch (e) {
      showError(`提交失败。${e.message}`)
    } finally {
      addBtn.disabled = sendBtn.disabled = false
      box.removeAttribute('aria-busy')
    }
  }
}
function closeQuote(refocus = false) {
  if (!quoteUi) return
  const { box, lifecycle, view } = quoteUi
  quoteUi = null
  lifecycle.abort()
  box.remove()
  if (!view.isDestroyed) {
    view.dispatch(view.state.tr.setMeta(hlKey, null))
    if (refocus) view.focus()
  }
}

// ---------------------------------------------------------------- locate (jump back from chat)
let locateTimer
function locate(text, lines) {
  if (!app.crepe || app.loading) return
  if (!$('#source').hidden) toggleSource()
  closeQuote()
  const view = ctxGet(editorViewCtx)
  const doc = view.state.doc
  const want = (text || '').split('\n').map(normLine).filter(Boolean)
  let hit = null
  if (want.length) {
    const first = want[0].slice(0, 40)
    const last = want[want.length - 1].slice(-40)
    let startPos = null
    doc.descendants((node, pos) => {
      if (hit) return false
      if (!node.isTextblock) return true
      const t = normLine(node.textContent)
      if (startPos === null && t.includes(first)) {
        const off = node.textContent.indexOf(want[0].slice(0, 12))
        startPos = pos + 1 + Math.max(0, off)
      }
      if (startPos !== null && t.includes(last)) {
        const idx = node.textContent.lastIndexOf(want[want.length - 1].slice(-12))
        hit = { from: startPos, to: idx >= 0 ? pos + 1 + idx + Math.min(12, want[want.length - 1].length) : pos + node.nodeSize - 1 }
      }
      return false
    })
  }
  if (hit && hit.to <= hit.from) hit = null
  let meta = hit && { ...hit, cls: 'rea-flash' }
  let target
  if (hit) {
    const node = view.domAtPos(hit.from).node
    target = node.nodeType === 1 ? node : node.parentElement
  } else if (lines) {
    const [first, last = first] = String(lines).split('-').map(Number)
    const out = currentOutput()
    const rows = out.text.split('\n')
    if (first < 1 || last < first || first > rows.length) return toast('文件里没有这个行号')
    const start = first === 1 ? 0 : rows.slice(0, first - 1).join('\n').length + 1
    const end = rows.slice(0, last).join('\n').length
    const blocks = []
    doc.forEach((node, pos, index) => {
      const range = out.blocks[index]
      if (range && range[0] <= end && range[1] > start) blocks.push([pos, pos + node.nodeSize])
    })
    if (blocks.length) {
      meta = { blocks }
      target = view.nodeDOM(blocks[0][0])
    }
  }
  if (!meta) return toast(lines && !text ? '这一行没有可定位的正文' : '找不到这段原文，试试用文件行号定位')
  clearTimeout(locateTimer)
  view.dispatch(view.state.tr.setMeta(hlKey, meta))
  target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
  locateTimer = setTimeout(() => {
    if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(hlKey, null))
  }, 1800)
}

// ---------------------------------------------------------------- picker (⌘P) + empty state
async function loadFileList() {
  const [st, fl] = await Promise.all([api.get('/api/state'), api.get('/api/files')])
  const seen = new Set()
  const items = []
  for (const r of st.recent) seen.add(r.path), items.push({ ...r, recent: true })
  for (const f of fl.files) if (!seen.has(f.path)) items.push(f)
  return { root: fl.root, items }
}
function fuzzy(q, s) {
  q = q.toLowerCase()
  s = s.toLowerCase()
  let i = 0
  let score = 0
  let last = -1
  for (const c of q) {
    const j = s.indexOf(c, i)
    if (j < 0) return -1
    score += j === last + 1 ? 3 : 1
    last = j
    i = j + 1
  }
  return score - s.length * 0.01
}
function fileRow(file, action, selected = false) {
  const directory = file.rel.slice(0, file.rel.lastIndexOf('/') + 1)
  return h('button', { class: `pick-item${selected ? ' sel' : ''}`, title: file.rel, onclick: action },
    h('span', { class: 'pick-name' }, file.name),
    directory && h('span', { class: 'pick-rel' }, directory),
  )
}
async function openPicker() {
  if ($('#file-search')) return $('#file-search').focus()
  closeQuote()
  const input = h('input', { id: 'file-search', placeholder: '搜索文件，或输入新文件的路径', 'aria-label': '搜索文件', spellcheck: 'false', autofocus: true })
  const list = h('div', { class: 'pick-list' }, h('div', { class: 'pick-none', role: 'status' }, '正在读取项目文件…'))
  const error = h('div', { class: 'pick-error', role: 'status', hidden: true })
  const close = modal('打开文件', h('div', { class: 'picker' }, input, error, list))
  let items
  let sel = 0
  let busy = false

  async function choose(path, create = false) {
    if (busy) return
    busy = true
    error.hidden = true
    try {
      if (create) {
        if (hasLocalEdits()) await save({ quiet: true })
        if (hasLocalEdits()) return close()
        const file = await api.send('POST', '/api/current', { path, create: true })
        path = file.path
      }
      if (await switchTab(path) || app.pendingDisk) close()
      else {
        error.textContent = '无法打开文件。请检查当前文件的保存状态或所选路径。'
        error.hidden = false
      }
    } catch (e) {
      error.textContent = `新建失败。${e.message}`
      error.hidden = false
    } finally {
      busy = false
    }
  }
  function render() {
    if (!items) return
    const q = input.value.trim()
    const matches = q
      ? items.map((it) => [fuzzy(q, it.rel), it]).filter(([score]) => score >= 0).sort((a, b) => b[0] - a[0]).map(([, it]) => it)
      : items
    const shown = matches.slice(0, 60)
    const creatable = /\.(md|markdown|mdx|txt)$/i.test(q) && !items.some((it) => it.rel === q || it.path === q)
    list.replaceChildren(
      ...shown.map((it, i) => fileRow(it, () => choose(it.path), i === sel)),
      creatable ? h('button', { class: `pick-item create${sel === shown.length ? ' sel' : ''}`, onclick: () => choose(q, true) }, `新建 ${q}`) : null,
      !shown.length && !creatable ? h('div', { class: 'pick-none', role: 'status' }, q ? '没有匹配的文件' : '输入文件名，例如 notes.md，即可新建。') : null,
    )
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
  }
  input.addEventListener('input', () => { sel = 0; render() })
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    const options = list.querySelectorAll('.pick-item')
    if (!options.length) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      sel = Math.max(0, Math.min(sel + step, options.length - 1))
      render()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      options[sel]?.click()
    }
  })
  try {
    const files = await loadFileList()
    items = files.items
    if (input.isConnected) render()
  } catch (e) {
    list.replaceChildren(h('div', { class: 'pick-none', role: 'status' }, `无法读取文件。${e.message}`))
  }
}
async function showEmpty() {
  $('#body').hidden = true
  const empty = $('#empty')
  const itemsList = h('div', { class: 'empty-list' })
  empty.hidden = false
  empty.replaceChildren(h('div', { class: 'empty-card' },
    h('h1', { class: 'empty-title' }, 'Markdown 编辑器'),
    h('button', { class: 'primary empty-open', onclick: () => openPicker() }, iconFiles(), '打开文件', h('kbd', {}, `${MOD}P`)),
    itemsList,
  ))
  connectEvents()
  const { root, items } = await loadFileList().catch(() => ({ root: '', items: [] }))
  if (empty.hidden || !itemsList.isConnected) return
  const recent = items.filter((item) => item.recent)
  const candidates = recent.length ? recent : items
  if (candidates.length) {
    itemsList.replaceChildren(
      h('h2', { title: root }, recent.length ? '最近文件' : '项目文件'),
      ...candidates.slice(0, 8).map((it) => fileRow(it, () => switchTab(it.path))),
    )
  } else if (!authLost) {
    itemsList.textContent = '在文件选择器里输入路径即可新建。'
  }
}
function hideEmpty() {
  $('#empty').hidden = true
  $('#body').hidden = false
}

// ---------------------------------------------------------------- assets
function resolveAsset(url) {
  if (!url || /^(https?:|data:|blob:)/i.test(url) || !app.path) return url
  return `/api/asset?base=${encodeURIComponent(app.path)}&src=${encodeURIComponent(url)}`
}

// ---------------------------------------------------------------- keys
addEventListener(
  'keydown',
  (e) => {
    if (e.isComposing) return
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (!mod) return
    const k = e.key.toLowerCase()
    if (k === 's') e.preventDefault(), save()
    else if (k === 'p') e.preventDefault(), openPicker()
    else if (k === 'l') e.preventDefault(), openQuoteFromSelection()
  },
  true,
)
addEventListener('beforeunload', () => {
  if (app.dirty) navigator.sendBeacon?.('/api/noop')
})
document.addEventListener('visibilitychange', () => document.hidden && app.dirty && app.autosave !== false && save({ quiet: true }))

// ---------------------------------------------------------------- icons
function svg(d, vb = '0 0 24 24') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', vb)
  s.setAttribute('width', '16')
  s.setAttribute('height', '16')
  s.innerHTML = d
  return s
}
function iconSpark() {
  return svg('<path fill="currentColor" d="M12 2l1.9 5.6L19.5 9.5l-5.6 1.9L12 17l-1.9-5.6L4.5 9.5l5.6-1.9L12 2zm7 11l.9 2.6 2.6.9-2.6.9L19 20l-.9-2.6-2.6-.9 2.6-.9L19 13zM5 15l.7 1.8 1.8.7-1.8.7L5 20l-.7-1.8L2.5 17.5l1.8-.7L5 15z"/>')
}
function iconFiles() {
  return svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M4 6.5A1.5 1.5 0 0 1 5.5 5H10l2 2h6.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/>')
}
function iconOutline() {
  return svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M5 7h14M8 12h11M11 17h8"/>')
}
function iconCode() {
  return svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>')
}
function iconSend() {
  return svg('<path fill="currentColor" d="M3.4 20.4l17.4-7.5a1 1 0 0 0 0-1.8L3.4 3.6a.9.9 0 0 0-1.3 1L4 11l9 1-9 1-1.9 6.4a.9.9 0 0 0 1.3 1z"/>')
}
function iconClose() {
  return svg('<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="m7 7 10 10M17 7 7 17"/>')
}

// ---------------------------------------------------------------- boot
;(async () => {
  syncOutlinePreference()
  const want = params.get('file')
  const current = want || (await api.get('/api/state').catch(() => ({}))).current
  if (current) await openFile(current, { notify: !!want })
  else await showEmpty()
})()

window.__rea = { app, toggleOutline, renderOutline, save, openFile, onEvent, hasLocalEdits, locate, currentOutput, openQuoteFromSelection }
