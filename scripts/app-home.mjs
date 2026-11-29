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
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { BRIDGE_CONFIG_DIR } from '../server/product.mjs'

export const APP_DIR = 'app'
export const appRoot = (home) => path.join(home, BRIDGE_CONFIG_DIR, APP_DIR)

// What the copy leaves out: nothing in a published package, but a checkout run
// through `npx <folder>` would carry these.
const SKIP = new Set(['node_modules', '.git', '.scratch'])

const inside = (dir, parent) => {
  const rel = path.relative(parent, dir)
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel))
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

// Whether a package folder may be cleaned away under the hosts that point at it: a
// path with an `_npx` segment (npx and `npm exec` unpack there, whatever the cache's
// location), or one inside an npm cache folder.
export function isEphemeral(dir, options = {}) {
  const resolved = path.resolve(dir)
  if (resolved.split(/[\\/]+/).includes('_npx')) return true
  return npmCaches(options).some((cache) => inside(resolved, cache))
}

const run = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 3000, maxBuffer: 4 << 20 }, (error, stdout) => resolve(error ? '' : String(stdout)))
  })

// Whether a running process was started from inside `dir`: a bridge of an earlier
// version still serves its editor from there, so its folder is kept.
async function inUse(dir) {
  const real = await fs.realpath(dir).catch(() => dir)
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    const out = await run(ps, ['-ax', '-o', 'command='])
    if (!out) continue
    return out.split('\n').some((line) => line.includes(`${dir}${path.sep}`) || line.includes(`${real}${path.sep}`))
  }
  // ps could not say: keep the folder
  return true
}

// Copies the package at `source` to <home>/.rightmd/app/<version>/. The copy is staged
// beside the target and renamed in, so the hosts never see a half-written folder; an
// existing copy of the same version stays in place until the new one is complete.
export async function stageApp({ source, home, version }) {
  const root = appRoot(home)
  const target = path.join(root, version)
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  await fs.chmod(root, 0o700)
  const staged = await fs.mkdtemp(path.join(root, `.${version}.new-`))
  const backup = `${target}.old-${process.pid}`
  try {
    await fs.cp(source, staged, {
      recursive: true,
      dereference: true,
      filter: (from) => !SKIP.has(path.basename(from)) || path.resolve(from) === path.resolve(source),
    })
    const had = await fs.stat(target).then(() => true, () => false)
    if (had) await fs.rename(target, backup)
    try {
      await fs.rename(staged, target)
    } catch (error) {
      if (had) await fs.rename(backup, target).catch(() => {})
      throw error
    }
    if (had) await fs.rm(backup, { recursive: true, force: true })
  } finally {
    await fs.rm(staged, { recursive: true, force: true })
  }
  return target
}

// After a successful install from <home>/.rightmd/app/<keep>: the other versions go,
// unless a process still runs from one (it goes on the next install).
export async function pruneApps(home, keep) {
  const root = appRoot(home)
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const kept = []
  for (const entry of entries) {
    if (entry.name === keep || !entry.isDirectory()) continue
    const dir = path.join(root, entry.name)
    // leftovers of an interrupted stage go too
    if (!entry.name.startsWith('.') && (await inUse(dir))) {
      kept.push(dir)
      continue
    }
    await fs.rm(dir, { recursive: true, force: true })
  }
  return kept
}

// Removes the copies once nothing is registered from them any more.
export async function removeApps(home) {
  await fs.rm(appRoot(home), { recursive: true, force: true })
}
