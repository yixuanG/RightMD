// Opening, tracking and saving the file the editor shows.
//
// - Opening is serialized: a second request for the same path joins the first,
//   and a newer request can skip a mount that has not started yet.
// - Switching files saves first; if the save cannot go through, the switch is
//   refused rather than silently dropping edits.
// - Saves carry the last known hash; a 409 means someone else wrote the file and
//   the conflict bar decides what happens next.
import { $, MOD, toast } from './dom.js'
import { api } from './api.js'
import { splitFrontmatter } from './preserve.js'
import { app } from './state.js'
import { setDirty, setStatus } from './status.js'

export function createFiles(ctx) {
  let opening = null
  let dirtyTimer = null
  let inflight = null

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
        if (!app.path) void ctx.empty.show()
        return false
      })
      .finally(() => {
        if (opening === request) opening = null
      })
    opening = request
    return request.promise
  }

  async function openFileNow(request) {
    const { path, options } = request
    if (options.refresh && app.path !== path) return false
    const file = await api.get(`/api/file?path=${encodeURIComponent(path)}`)
    if (opening !== request) return false
    const sameFile = app.path === file.path && app.crepe
    if (options.refresh && sameFile && ctx.editor.hasLocalEdits()) {
      app.pendingDisk = { content: file.content, hash: file.hash }
      clearTimeout(app.saveTimer)
      ctx.banner.conflict('文件在磁盘上被改动了，而你还有没保存的修改。')
      return false
    }
    if (app.path && !sameFile && (app.saving || ctx.editor.hasLocalEdits())) {
      await save({ quiet: true })
      if (opening !== request) return false
      if (ctx.editor.hasLocalEdits()) {
        toast('先处理当前文件的保存问题，再切换文件。', 'err')
        return false
      }
    }
    const scrollTop = $('#scroller').scrollTop
    if (!options.refresh) ctx.quote.close()
    clearTimeout(dirtyTimer)
    clearTimeout(app.saveTimer)
    ctx.empty.hide()
    app.loading = true
    try {
      const { body } = splitFrontmatter(file.content)
      if (sameFile) ctx.editor.replace(body)
      else await ctx.editor.mount(body)
      app.preserver = app.preserver && sameFile ? app.preserver : ctx.editor.makePreserver()
      app.preserver.rebase(file.content, ctx.editor.view().state.doc)
      Object.assign(app, {
        path: file.path,
        rel: file.rel,
        name: file.name,
        baseHash: file.hash,
        savedText: file.content,
        pendingDisk: null,
      })
    } finally {
      app.loading = false
    }
    setDirty(false)
    ctx.banner.hide()
    $('#fname').textContent = file.name
    $('#btn-files').title = `${file.rel} · 打开文件 (${MOD}P)`
    setStatus(app.preserver.isMapped ? '' : '格式保留：整篇', app.preserver.isMapped ? '' : 'warn')
    const u = new URL(location.href)
    u.searchParams.set('file', file.path)
    history.replaceState(null, '', u)
    ctx.events.connect()
    $('#scroller').scrollTop = options.keepScroll ? scrollTop : 0
    if (!$('#source').hidden) ctx.source.render()
    ctx.outline.render()
    ctx.tabs.add(file)
    if (options.notify && opening === request) {
      await api.send('POST', '/api/current', { path: file.path }).catch(() => {})
    }
    return true
  }

  function scheduleDirtyCheck() {
    clearTimeout(dirtyTimer)
    dirtyTimer = setTimeout(() => {
      if (!app.preserver || app.loading) return
      const out = ctx.editor.output()
      const d = out.text !== app.savedText
      setDirty(d)
      if (!$('#source').hidden) ctx.source.render(out.text)
      ctx.outline.render()
      clearTimeout(app.saveTimer)
      if (d && !app.pendingDisk && app.autosave !== false) app.saveTimer = setTimeout(() => save({ quiet: true }), 1200)
    }, 120)
  }

  // One save at a time. A call made while a save is in flight returns that same
  // promise and marks a follow-up, so an edit typed during the request still gets
  // written once the request settles.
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
    const out = ctx.editor.output()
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
      const r = await api.send('PUT', '/api/file', {
        path: forPath,
        content: out.text,
        baseHash: app.baseHash,
        force,
      })
      if (app.path !== forPath) return // switched files meanwhile; don't touch the new file's state
      app.baseHash = r.hash
      app.savedText = out.text
      // only clear the conflict this save actually resolved
      if (force || !app.pendingDisk || app.pendingDisk.hash === conflictHash) {
        app.pendingDisk = null
        ctx.banner.hide()
      }
      setDirty(ctx.editor.output().text !== app.savedText)
      setStatus('已保存', 'ok')
      setTimeout(() => $('#status').textContent === '已保存' && setStatus(''), 1500)
    } catch (e) {
      if (app.path !== forPath) return
      if (e.status === 409) {
        app.pendingDisk = { content: e.body.diskContent, hash: e.body.diskHash }
        ctx.banner.conflict(
          e.body.missing ? '保存被拦下：磁盘上的文件已被删除或移走。' : '保存被拦下：磁盘上的文件在你编辑期间被改过。',
        )
        setStatus('有冲突', 'err')
      } else {
        setStatus('保存失败', 'err')
        toast(`保存失败：${e.message}`, 'err')
      }
    } finally {
      app.saving = false
    }
  }

  return {
    openFile,
    save,
    scheduleDirtyCheck,
    // The in-flight open, if any: events.js waits for it before deciding whether
    // a file-changed event belongs to the file on screen.
    opening: () => opening,
  }
}
