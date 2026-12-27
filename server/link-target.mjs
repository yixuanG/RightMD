// Safe local link resolution and OS file-manager reveal for Markdown links.
// Resolves relative, workspace-root-relative, ~/ and file:// links against an
// open document's path. Never executes files or macOS .app bundles: files and
// bundles are revealed in their parent folder, regular directories are opened
// in the system file manager.
import { execFile } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { MD_EXT } from './config.mjs'
import { holdsRoot } from './workspace.mjs'

const MAC_BUNDLE_RE = /\.(app|pkg|mpkg|prefpane|workflow|action|scptd|bundle|framework|kext|plugin|qlgenerator|saver|xpc|appex)$/i

function safeDecode(str) {
  return String(str).replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
    try {
      return decodeURIComponent(seq)
    } catch {
      return seq
    }
  })
}

function expandHome(p) {
  return p.replace(/^~(?=$|[\\/])/, process.env.HOME || os.homedir() || '~')
}

export function extractLocalHrefPath(rawHref) {
  if (typeof rawHref !== 'string') return null
  let s = rawHref.trim()
  if (!s) return null
  if (s.startsWith('<') && s.endsWith('>') && s.length > 2) s = s.slice(1, -1).trim()
  if (!s || s.startsWith('#')) return null

  const hasWinDrive = /^[A-Za-z]:[\\/]/.test(s)
  if (!hasWinDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    if (!/^file:/i.test(s)) return null
    try {
      const u = new URL(s)
      if (u.protocol !== 'file:') return null
      if (u.hostname && u.hostname !== 'localhost') return null
      return fileURLToPath(u)
    } catch {
      return null
    }
  }

  let body = s.split('#')[0].split('?')[0]
  // Strip optional :line or :line-line suffix (preserving Windows drive prefix like C:\...)
  const lineSuffix = body.match(/^(.*):(\d+)(?:-(\d+))?$/)
  if (lineSuffix && lineSuffix[1] && !/^[A-Za-z]$/.test(lineSuffix[1])) {
    body = lineSuffix[1]
  }
  const decoded = safeDecode(body)
  if (!decoded || decoded.includes('\0')) return null
  return decoded
}

export async function resolveLocalLink({ root = '', base, href }) {
  if (typeof base !== 'string' || !base.trim()) {
    throw Object.assign(new Error('base file path required'), { status: 400, code: 'EINVAL' })
  }
  const rawPath = extractLocalHrefPath(href)
  if (!rawPath) {
    throw Object.assign(new Error('not a local file link'), { status: 400, code: 'EINVAL' })
  }

  const baseAbs = path.resolve(expandHome(base.trim()))
  const rootAbs = typeof root === 'string' && root.trim() ? path.resolve(expandHome(root.trim())) : ''
  const expanded = expandHome(rawPath)

  const candidates = []
  if (path.isAbsolute(expanded)) {
    candidates.push(path.resolve(expanded))
    // Support repo-root-relative links like `/docs/guide.md` when `/docs/guide.md` does not exist at FS root.
    if (rootAbs && rawPath.startsWith('/') && !/^[A-Za-z]:/.test(rawPath)) {
      const rootRel = path.resolve(rootAbs, rawPath.replace(/^\/+/, ''))
      if (rootRel !== candidates[0]) candidates.push(rootRel)
    }
  } else {
    candidates.push(path.resolve(path.dirname(baseAbs), expanded))
  }

  const realRoot = rootAbs ? await fsp.realpath(rootAbs).catch(() => rootAbs) : ''

  for (const cand of candidates) {
    const st = await fsp.stat(cand).catch(() => null)
    if (!st) continue
    const realPath = await fsp.realpath(cand).catch(() => cand)
    const kind = st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other'
    const isMarkdown = kind === 'file' && MD_EXT.has(path.extname(realPath).toLowerCase())
    const inRoot = realRoot ? holdsRoot(realRoot, realPath) : false
    return { exists: true, kind, path: cand, realPath, isMarkdown, inRoot }
  }

  // Missing on disk: prefer the workspace-root candidate if its parent exists and primary's doesn't
  let primary = candidates[0]
  let parentDir = path.dirname(primary)
  let parentExists = (await fsp.stat(parentDir).catch(() => null))?.isDirectory() === true
  if (!parentExists && candidates.length > 1) {
    const altParent = path.dirname(candidates[1])
    if ((await fsp.stat(altParent).catch(() => null))?.isDirectory() === true) {
      primary = candidates[1]
      parentDir = altParent
      parentExists = true
    }
  }
  const inRoot = rootAbs ? holdsRoot(rootAbs, primary) : false
  return {
    exists: false,
    kind: 'missing',
    path: primary,
    parentDir,
    parentExists,
    isMarkdown: MD_EXT.has(path.extname(primary).toLowerCase()),
    inRoot,
  }
}

export function buildRevealCommand(targetPath, { isDir = false, platform = process.platform } = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  if (typeof targetPath !== 'string' || !pathMod.isAbsolute(targetPath) || targetPath.includes('\0')) {
    throw Object.assign(new Error('absolute path required'), { status: 400, code: 'EINVAL' })
  }
  if (platform === 'darwin') {
    // Never launch macOS bundles (.app, .pkg, etc.) even though they stat as directories.
    if (isDir && !MAC_BUNDLE_RE.test(targetPath)) {
      return { cmd: 'open', args: ['-a', 'Finder', targetPath] }
    }
    return { cmd: 'open', args: ['-R', targetPath] }
  }
  if (platform === 'win32') {
    return isDir
      ? { cmd: 'explorer.exe', args: [targetPath], ignoreExitCode: true }
      : { cmd: 'explorer.exe', args: [`/select,${targetPath}`], ignoreExitCode: true }
  }
  // Linux / BSD: only pass a directory to xdg-open so files/scripts are never executed.
  return { cmd: 'xdg-open', args: [isDir ? targetPath : pathMod.dirname(targetPath)] }
}

export function runRevealCommand(targetPath, { isDir = false, platform = process.platform, runner } = {}) {
  const spec = buildRevealCommand(targetPath, { isDir, platform })
  if (runner) return Promise.resolve(runner(spec))
  return new Promise((resolve, reject) => {
    execFile(spec.cmd, spec.args, { timeout: 10_000 }, (err) => {
      if (err && !(spec.ignoreExitCode && typeof err.code === 'number')) {
        reject(Object.assign(new Error(err.message || 'reveal failed'), { status: 500, code: err.code }))
        return
      }
      resolve({ ok: true })
    })
  })
}

export async function revealLocalLink({ root = '', base, href, platform = process.platform, runner } = {}) {
  const info = await resolveLocalLink({ root, base, href })
  if (info.exists && (info.kind === 'file' || info.kind === 'dir')) {
    await runRevealCommand(info.realPath, { isDir: info.kind === 'dir', platform, runner })
    return {
      ok: true,
      revealed: 'target',
      kind: info.kind,
      path: info.realPath,
      name: path.basename(info.realPath),
    }
  }
  if (info.parentExists) {
    const realParent = await fsp.realpath(info.parentDir).catch(() => info.parentDir)
    await runRevealCommand(realParent, { isDir: true, platform, runner })
    return {
      ok: true,
      revealed: 'parent',
      kind: 'dir',
      path: realParent,
      name: path.basename(realParent),
      missingPath: info.path,
    }
  }
  throw Object.assign(new Error(`not found: ${info.path}`), { status: 404, code: 'ENOENT' })
}
