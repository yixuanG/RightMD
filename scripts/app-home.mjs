// Where the installers register RightMD from.
//
// The hosts keep absolute paths to server/index.mjs, adapters/mcp/server.mjs and the
// Claude marketplace folder. A git checkout or a global install stays where it is, so
// those paths hold. `npx rightmd install` runs the package from npm's cache (…/_npx/…),
// which npm may clean at any time; paths into it would stop working with no warning.
// So a package running from a cache is first copied to ~/.rightmd/app/<version>/ and
// registered from there.
//
// The package has no runtime dependencies (everything in node_modules is a build-time
// dependency of the editor, which ships prebuilt in web/dist), so the copy is the
// package folder alone.
//
// The rules for ~/.rightmd/app:
//
// 1. A version folder is immutable once complete. Complete means it holds MARKER (with
//    the version in it), written last. An install of a version already there reuses the
//    folder and copies nothing; a folder of ours without the marker (an interrupted copy
//    of an earlier build) is rebuilt.
// 2. A copy is staged under a name of this process's own (.staging-<version>-<pid>-<hex>)
//    and renamed into place. If another install put a complete folder there first, the
//    stage is discarded and that folder used. A complete folder is never moved or
//    deleted by an install of the same version, so nothing registered or running from
//    it loses its files. Stale stages of that naming, over an hour old, are removed.
// 3. Only entries that are real directories (not links) named exactly as a version and
//    holding our marker are ever removed. Anything else in the folder is never read
//    into, replaced or deleted. A version's path taken by anything that is not our
//    copy (a file, a link, a folder without our files) stops the install.
// 4. A version folder goes only when it is not the version just installed, no host
//    registration names it, and it is not the most recently installed of the others
//    (one previous version is always kept: it also covers a service still running from
//    it, however it was started). An uninstall removes folders only once no host
//    names any, and removes ~/.rightmd/app only if that leaves it empty.
// 5. The node registered must be durable as well: see durableNode.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { BRIDGE_CONFIG_DIR, PRODUCT_SLUG } from '../server/product.mjs'

export const APP_DIR = 'app'
export const MARKER = '.rightmd-complete'
export const appRoot = (home) => path.join(home, BRIDGE_CONFIG_DIR, APP_DIR)

// A version as a folder name: 1.2.3, 1.2.3-beta.1, 1.2.3+build
export const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const STAGING = /^\.staging-\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?-\d+-[0-9a-f]{8}$/
const STALE_MS = 60 * 60 * 1000

// What the copy leaves out: nothing in a published package, but a checkout run
// through `npx <folder>` would carry these.
const SKIP = new Set(['node_modules', '.git', '.scratch', MARKER])

// Whether `dir` is `parent` or inside it. A child named `..something` is inside.
const inside = (dir, parent) => {
  const rel = path.relative(parent, dir)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
}
const real = (p) => {
  try {
    return fsSync.realpathSync(p)
  } catch {
    return p
  }
}

// npm's cache folders: the one this run was given (npm passes npm_config_cache to the
// scripts and binaries it starts), and the platform's default.
export function npmCaches({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const caches = []
  if (env.npm_config_cache) caches.push(path.resolve(env.npm_config_cache))
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    caches.push(path.join(local, 'npm-cache'))
  } else caches.push(path.join(home, '.npm'))
  return caches
}

// Whether a package folder (or a file) may be cleaned away under the hosts that point
// at it: a path with an `_npx` segment (npx and `npm exec` unpack there, whatever the
// cache's location), or one inside an npm cache folder. Paths are resolved first, and
// tested as written and as their real paths.
export function isEphemeral(dir, options = {}) {
  const resolved = path.resolve(dir)
  const forms = [...new Set([resolved, real(resolved)])]
  const caches = npmCaches(options).flatMap((cache) => [...new Set([path.resolve(cache), real(path.resolve(cache))])])
  return forms.some((p) => p.split(/[\\/]+/).includes('_npx') || caches.some((cache) => inside(p, cache)))
}

const MIN_NODE = [22, 12, 0]
export function nodeOk(version) {
  const v = String(version).trim().replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((v[i] || 0) !== MIN_NODE[i]) return (v[i] || 0) > MIN_NODE[i]
  }
  return true
}

// The node the hosts are given. The one running this, unless it sits in an npm cache
// (npm exec can put a node there): then the first node on PATH outside one that is new
// enough. With none, the install stops before changing anything.
export function durableNode({ execPath = process.execPath, env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const options = { env, home, platform }
  if (!isEphemeral(execPath, options)) return execPath
  const names = platform === 'win32' ? ['node.exe', 'node'] : ['node']
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue
    for (const name of names) {
      const file = path.join(dir, name)
      try {
        fsSync.accessSync(file, fsSync.constants.X_OK)
        if (!fsSync.statSync(file).isFile()) continue
      } catch {
        continue
      }
      if (isEphemeral(file, options)) continue
      const r = spawnSync(file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 10_000 })
      if (r.status === 0 && nodeOk(r.stdout)) return file
    }
  }
  throw new Error(
    `The Node.js running this install (${execPath}) is inside npm's cache, which npm may clean at any time, ` +
      'and there is no other Node.js 22.12 or newer on PATH to register instead. ' +
      'Install Node.js the regular way (nodejs.org, a package manager or nvm), then run the install again. Nothing was changed.',
  )
}

const missing = (error) => (error.code === 'ENOENT' ? null : Promise.reject(error))

// What stands at a version's path: nothing, our complete copy, our copy without its
// marker (interrupted, from an earlier build), or something else.
export async function appState(dir, version) {
  const st = await fs.lstat(dir).catch(missing)
  if (!st) return 'missing'
  if (!st.isDirectory()) return 'foreign'
  const marker = await fs.lstat(path.join(dir, MARKER)).catch(missing)
  if (marker) {
    if (!marker.isFile()) return 'foreign'
    return (await fs.readFile(path.join(dir, MARKER), 'utf8')).trim() === version ? 'complete' : 'foreign'
  }
  const pkg = await fs.readFile(path.join(dir, 'package.json'), 'utf8').then(JSON.parse, () => null)
  return pkg?.name === PRODUCT_SLUG && pkg?.version === version ? 'interrupted' : 'foreign'
}

// The folder itself: created (0700) when missing, never changed when it is there.
async function ensureRoot(root) {
  const st = await fs.stat(root).catch(missing)
  if (st && !st.isDirectory()) throw new Error(`${root} is not a folder. Move it elsewhere and run the install again. Nothing was changed.`)
  if (!st) await fs.mkdir(root, { recursive: true, mode: 0o700 })
}

// Stages of our own naming left by a run that was killed, once they are an hour old.
export async function removeStaleStages(root, now = Date.now()) {
  const entries = await fs.readdir(root).catch(() => [])
  for (const name of entries) {
    if (!STAGING.test(name)) continue
    const dir = path.join(root, name)
    const st = await fs.lstat(dir).catch(() => null)
    if (!st?.isDirectory() || now - st.mtimeMs <= STALE_MS) continue
    // the name alone is not proof: it has to hold our package, or nothing yet
    const inside = await fs.readdir(dir).catch(() => null)
    const pkg = await fs.readFile(path.join(dir, 'package.json'), 'utf8').then(JSON.parse, () => null)
    if (inside && (inside.length === 0 || pkg?.name === PRODUCT_SLUG)) await fs.rm(dir, { recursive: true, force: true })
  }
}

// Copies the package at `source` to <home>/.rightmd/app/<version>/, or reuses the
// complete copy already there. Returns { target, reused }.
export async function stageApp({ source, home, version, hooks = {} }) {
  if (!VERSION.test(version)) throw new Error(`Not a version: ${version}`)
  const root = appRoot(home)
  const target = path.join(root, version)
  await ensureRoot(root)
  await removeStaleStages(root)
  const state = await appState(target, version)
  if (state === 'complete') {
    await markInstalled(target)
    return { target, reused: true }
  }
  if (state === 'foreign') throw occupied(target)
  const staged = path.join(root, `.staging-${version}-${process.pid}-${randomBytes(4).toString('hex')}`)
  try {
    await fs.mkdir(staged, { mode: 0o700 })
    await fs.cp(source, staged, {
      recursive: true,
      dereference: true,
      filter: (from) => !SKIP.has(path.basename(from)) || path.resolve(from) === path.resolve(source),
    })
    // last: the folder is complete only with it
    await fs.writeFile(path.join(staged, MARKER), `${version}\n`)
    await hooks.beforePlace?.()
    return { target, reused: !(await place(staged, target, version)) }
  } finally {
    await fs.rm(staged, { recursive: true, force: true })
  }
}

const occupied = (target) =>
  new Error(`${target} is in the way: it is not a RightMD copy. Move it elsewhere and run the install again. Nothing was changed.`)

// Renames the stage in. False when another install put a complete copy there first.
async function place(staged, target, version) {
  const state = await appState(target, version)
  if (state === 'complete') return false
  if (state === 'foreign') throw occupied(target)
  if (state === 'interrupted') {
    // A copy with no marker may still be registered, or running. It is never moved
    // away: the stage's files are laid over it where it stands, the marker last, so
    // every path into it exists the whole time.
    await fs.cp(staged, target, { recursive: true, force: true, filter: (from) => path.basename(from) !== MARKER })
    await fs.copyFile(path.join(staged, MARKER), path.join(target, MARKER))
    return true
  }
  return renameIn(staged, target, version)
}

async function renameIn(staged, target, version) {
  try {
    await fs.rename(staged, target)
    return true
  } catch (error) {
    if ((await appState(target, version)) === 'complete') return false
    throw error
  }
}

// The marker's time is when the version was last installed: it orders the versions
// kept (rule 4).
async function markInstalled(dir) {
  const now = new Date()
  await fs.utimes(path.join(dir, MARKER), now, now).catch(() => {})
}

// Our complete copies (rule 3), newest install first.
export async function listApps(home) {
  const root = appRoot(home)
  const entries = await fs.readdir(root).catch(() => [])
  const apps = []
  for (const name of entries) {
    if (!VERSION.test(name)) continue
    const dir = path.join(root, name)
    const st = await fs.lstat(dir).catch(() => null)
    if (!st?.isDirectory()) continue
    const marker = await fs.lstat(path.join(dir, MARKER)).catch(() => null)
    if (!marker?.isFile()) continue
    if ((await fs.readFile(path.join(dir, MARKER), 'utf8').catch(() => '')).trim() !== name) continue
    apps.push({ version: name, dir, at: marker.mtimeMs })
  }
  return apps.sort((a, b) => b.at - a.at)
}

// The version folder a registered path names, or null when it is not under the app
// folder.
export function appVersionOf(home, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null
  const root = appRoot(home)
  const rel = path.relative(root, path.resolve(file))
  if (!rel || !inside(path.resolve(file), root)) return null
  return rel.split(path.sep)[0]
}

// After an install (keep: the version it registered, if a copy) or an uninstall
// (everything: true, once no host names a copy): removes the copies rule 4 lets go.
// `referenced` holds the version names the hosts' registrations name.
export async function collectApps(home, { keep = null, referenced = new Set(), everything = false } = {}) {
  const apps = await listApps(home)
  const others = apps.filter((app) => app.version !== keep)
  const previous = everything ? null : others[0]?.version
  const removed = []
  for (const app of others) {
    if (app.version === previous || referenced.has(app.version)) continue
    await fs.rm(app.dir, { recursive: true, force: true })
    removed.push(app.dir)
  }
  if (everything) await fs.rmdir(appRoot(home)).catch(() => {})
  return removed
}
