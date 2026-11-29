#!/usr/bin/env node
// Install (or re-install) the Claude Code mod for this checkout.
//
//   npm run install-mod                  every session: installs the plugin at user scope
//   npm run install-mod -- --session ID  one session only: copies mod/ into its dev-mods folder
//   npm run install-mod -- --list        prints the dev-mods folders it can see
//
// Both first write ~/.rightmd/config.json, so the mod can find this
// checkout's server and the node that runs it.
//
// Every session: this checkout is a local plugin marketplace
// (.claude-plugin/marketplace.json), and `claude plugin install` installs RightMD
// from it at user scope. Claude Code runs the plugin from a copy it makes at install time
// (~/.claude/plugins/cache/...), so an edit to mod/ reaches sessions only through a fresh
// install: run this again, then /reload-plugins in an open session. Session copies (from
// --session or an older release) would load a second time, so they are removed. So is an
// install under an earlier name (MarkItRight, EditInClaude): plugin, marketplace and copies,
// once the new one is installed.
//
// One session: the copy is staged first, so a failed install leaves the previous one.
import { spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE, CLAUDE_HOME_DIR, LEGACY_PRODUCT_SLUGS, PRODUCT_SLUG } from '../server/product.mjs'
import { migrateLegacyRuntime } from './legacy-runtime.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOD_SRC = path.join(REPO, 'mod')
const MARKETPLACE = path.join(REPO, '.claude-plugin', 'marketplace.json')
const HOME = process.env.HOME || os.homedir()
const CLAUDE_CONFIG = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, CLAUDE_HOME_DIR)
const DEV_MODS = path.join(CLAUDE_CONFIG, 'dev-mods')
const CONFIG_DIR = path.join(HOME, BRIDGE_CONFIG_DIR)
const CONFIG = path.join(CONFIG_DIR, BRIDGE_CONFIG_FILE)
const PLUGINS = path.join(CLAUDE_CONFIG, 'plugins')
const LEGACY_MODS = [...LEGACY_PRODUCT_SLUGS, 'md-bridge']

const USAGE = `Usage: npm run install-mod [-- --session <id> | --list | --uninstall]

  (no flag)       install for every session (user scope, read from this checkout)
  --session <id>  install into that session's dev-mods folder only
  --list          print the session folders found
  --uninstall     remove the user-scoped plugin and session copies
`

function fail(message) {
  console.error(message)
  console.error(USAGE)
  process.exit(1)
}

// Strict argument parsing: a missing --session value must not silently pick a
// different session and replace its mod.
function parseArgs(argv) {
  const out = { list: false, session: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--list') out.list = true
    else if (arg === '--uninstall') out.uninstall = true
    else if (arg === '--session') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) fail('--session needs a session id')
      out.session = value
    } else if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    } else fail(`Unknown argument: ${arg}`)
  }
  if (out.uninstall && (out.list || out.session)) fail('--uninstall cannot be combined with --list or --session')
  return out
}

const exists = (p) => fsp.stat(p).then(() => true, () => false)
const readJson = (p) => fsp.readFile(p, 'utf8').then(JSON.parse, () => null)

async function sessions() {
  const entries = await fsp.readdir(DEV_MODS, { withFileTypes: true }).catch(() => [])
  const dirs = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    const dir = path.join(DEV_MODS, e.name)
    const st = await fsp.stat(dir).catch(() => null)
    if (st) dirs.push({ id: e.name, dir, mtime: st.mtimeMs })
  }
  return dirs.sort((a, b) => b.mtime - a.mtime)
}

async function stageCopy(src, dest) {
  const staged = `${dest}.new-${process.pid}`
  const backup = `${dest}.old-${process.pid}`
  await fsp.rm(staged, { recursive: true, force: true })
  await fsp.cp(src, staged, { recursive: true })

  const hadOld = await exists(dest)
  if (hadOld) await fsp.rename(dest, backup)
  try {
    await fsp.rename(staged, dest)
    if (hadOld) await fsp.rm(backup, { recursive: true, force: true })
  } catch (e) {
    await fsp.rm(staged, { recursive: true, force: true })
    if (hadOld) await fsp.rename(backup, dest).catch(() => {})
    throw e
  }
}

// Claude plugin IDs include the marketplace name.

async function pluginId() {
  const market = await readJson(MARKETPLACE)
  if (!market?.name) fail(`${MARKETPLACE} is missing or has no name.`)
  return `${PRODUCT_SLUG}@${market.name}`
}

async function userPluginIds() {
  const installed = await readJson(path.join(PLUGINS, 'installed_plugins.json'))
  return Object.entries(installed?.plugins ?? {})
    .filter(([, entries]) => entries.some((entry) => entry.scope === 'user'))
    .map(([id]) => id)
}

function runClaude(args) {
  const claude = process.env.CLAUDE_BIN || 'claude'
  const r = spawnSync(claude, args, { stdio: 'inherit' })
  if (r.error) {
    const quoted = args.map((a) => (/^[\w@./:=-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')
    console.error(`Could not run \`${claude}\` (${r.error.code || r.error.message}).`)
    console.error(`Run this where Claude Code is on PATH, or set CLAUDE_BIN:\n  claude ${quoted}`)
    process.exit(1)
  }
  if (r.status !== 0) {
    console.error(`claude ${args.slice(0, 2).join(' ')} exited with ${r.status}`)
    process.exit(r.status || 1)
  }
}

const uninstallPlugin = (id) => runClaude(['plugin', 'uninstall', id, '--scope', 'user', '--keep-data'])

async function removeLegacyRegistration(installed) {
  for (const slug of LEGACY_PRODUCT_SLUGS) {
    for (const id of installed) {
      if (id.startsWith(`${slug}@`)) uninstallPlugin(id)
    }
    await removeMarketplace(slug)
  }
}

// An earlier name registered for this very folder. Claude Code keys a marketplace by
// its folder, so it would install the plugin under that old name, and removing the
// old name afterwards would take the new plugin with it. Nothing can be kept of such
// an entry: the folder no longer holds a marketplace of that name. It goes first.
//
// The current name registered for another folder (an earlier version's copy under
// ~/.rightmd/app, or a checkout that moved): Claude Code refuses to add the same name
// from a second folder, so that registration goes too, and the plugin is installed
// from here.
async function removeMarketplacesOfThisFolder(installed, current) {
  const marketplaces = (await readJson(path.join(PLUGINS, 'known_marketplaces.json'))) ?? {}
  const here = await fsp.realpath(REPO)
  for (const [name, record] of Object.entries(marketplaces)) {
    const folder = record?.source?.path ?? record?.installLocation
    if (typeof folder !== 'string') continue
    const same = (await fsp.realpath(folder).catch(() => folder)) === here
    if (name === current ? same : !same) continue
    for (const id of installed) if (id.endsWith(`@${name}`)) uninstallPlugin(id)
    runClaude(['plugin', 'marketplace', 'remove', name, '--scope', 'user'])
  }
}

async function removeMarketplace(name) {
  const marketplaces = await readJson(path.join(PLUGINS, 'known_marketplaces.json'))
  if (Object.hasOwn(marketplaces ?? {}, name)) runClaude(['plugin', 'marketplace', 'remove', name, '--scope', 'user'])
}

async function removeSessionCopies(targets, names) {
  for (const session of targets) {
    for (const name of names) {
      const copy = path.join(session.dir, name)
      if (!(await exists(copy))) continue
      await fsp.rm(copy, { recursive: true, force: true })
      console.log(`removed session copy ${copy}`)
    }
  }
}

async function installForEverySession(id, installed) {
  // The installed copy does not follow mod/: replace it, keeping the plugin's data.
  if (installed.includes(id)) uninstallPlugin(id)
  runClaude(['plugin', 'install', PRODUCT_SLUG, '--marketplace', REPO, '--scope', 'user'])

  await removeSessionCopies(await sessions(), [PRODUCT_SLUG, ...LEGACY_MODS])
  console.log(`cfg    -> ${CONFIG}`)
  console.log(`plugin -> ${id} (user scope, a copy of ${MOD_SRC})`)
  console.log('New sessions load it. In a session that is already open, run /reload-plugins.')
}

async function installInSession(target) {
  const dest = path.join(target.dir, PRODUCT_SLUG)
  await stageCopy(MOD_SRC, dest)

  await removeSessionCopies([target], LEGACY_MODS)
  console.log(`cfg  -> ${CONFIG}`)
  console.log(`mod  -> ${dest}`)
  console.log('Reload the session (or wait for the turn to end) to pick it up.')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (args.list) {
    for (const s of await sessions()) console.log(`${s.id}  ${new Date(s.mtime).toISOString()}`)
    return
  }

  const id = await pluginId()
  const installed = await userPluginIds()
  if (args.uninstall) {
    if (installed.includes(id)) uninstallPlugin(id)
    // this checkout was registered as the plugin's marketplace: leave no pointer to it
    await removeMarketplace(id.split('@')[1])
    await removeLegacyRegistration(installed)
    await removeSessionCopies(await sessions(), [PRODUCT_SLUG, ...LEGACY_MODS])
    // where the plugin found the server: nothing reads it once the plugin is gone
    await fsp.rm(CONFIG, { force: true })
    await migrateLegacyRuntime(HOME, { uninstall: true })
    return
  }

  if (!(await exists(path.join(REPO, 'web', 'dist', 'index.html')))) fail('web/dist is missing. Run `npm run build` first.')
  let target
  if (args.session) {
    const all = await sessions()
    target = all.find((session) => session.id === args.session)
    if (!target) fail(`Unknown session: ${args.session}\nKnown: ${all.map((session) => session.id).join(', ')}`)
    if (installed.includes(id)) {
      fail(`${id} is installed for every session, so that session would load it twice.\nRemove it first: claude plugin uninstall ${id}`)
    }
  }

  // Config first: the mod may load as soon as the plugin or the copy lands.
  await fsp.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 })
  await fsp.writeFile(
    CONFIG,
    `${JSON.stringify({ server: path.join(REPO, 'server', 'index.mjs'), node: process.execPath, repo: REPO }, null, 2)}\n`,
  )

  // The new install first: an earlier name's registration goes only once it is in,
  // so a failed install (which exits here) leaves the earlier one working.
  if (target) await installInSession(target)
  else {
    await removeMarketplacesOfThisFolder(installed, id.split('@')[1])
    await installForEverySession(id, await userPluginIds())
  }
  await removeLegacyRegistration(await userPluginIds())
  await migrateLegacyRuntime(HOME)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
