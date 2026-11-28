#!/usr/bin/env node
// Install (or re-install) the Claude Code mod for this checkout.
//
//   npm run install-mod                  every session: installs the plugin at user scope
//   npm run install-mod -- --session ID  one session only: copies mod/ into its dev-mods folder
//   npm run install-mod -- --list        prints the dev-mods folders it can see
//
// Both first write ~/.claude/edit-in-claude/config.json, so the mod can find this
// checkout's server and the node that runs it.
//
// Every session: this checkout is a local plugin marketplace
// (.claude-plugin/marketplace.json), and `claude plugin install` installs edit-in-claude
// from it at user scope. Claude Code runs the plugin from a copy it makes at install time
// (~/.claude/plugins/cache/...), so an edit to mod/ reaches sessions only through a fresh
// install: run this again, then /reload-plugins in an open session. Session copies (from
// --session, or the pre-release md-bridge) would load a second time, so they are removed.
//
// One session: the copy is staged first, so a failed install leaves the previous one.
import { spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOD_SRC = path.join(REPO, 'mod')
const MARKETPLACE = path.join(REPO, '.claude-plugin', 'marketplace.json')
const HOME = process.env.HOME || os.homedir()
const DEV_MODS = path.join(HOME, '.claude', 'dev-mods')
const CONFIG_DIR = path.join(HOME, '.claude', 'edit-in-claude')
const CONFIG = path.join(CONFIG_DIR, 'config.json')
const INSTALLED = path.join(HOME, '.claude', 'plugins', 'installed_plugins.json')
const PLUGIN = 'edit-in-claude'
// Pre-release builds were installed as `md-bridge`. Both register /md and port 4517,
// so a leftover copy would fight the new one.
const LEGACY = 'md-bridge'

const USAGE = `Usage: npm run install-mod [-- --session <id> | --list]

  (no flag)       install for every session (user scope, read from this checkout)
  --session <id>  install into that session's dev-mods folder only
  --list          print the session folders found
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
    else if (arg === '--session') {
      const value = argv[++i]
      if (!value || value.startsWith('--')) fail('--session needs a session id')
      out.session = value
    } else if (arg === '--help' || arg === '-h') {
      console.log(USAGE)
      process.exit(0)
    } else fail(`Unknown argument: ${arg}`)
  }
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

// `edit-in-claude@<marketplace>`, the id `claude plugin` knows the installed plugin by.
async function pluginId() {
  const market = await readJson(MARKETPLACE)
  if (!market?.name) fail(`${MARKETPLACE} is missing or has no name.`)
  return `${PLUGIN}@${market.name}`
}

async function installedForEverySession(id) {
  const installed = await readJson(INSTALLED)
  return (installed?.plugins?.[id] ?? []).some((entry) => entry.scope === 'user')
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

async function installForEverySession() {
  const id = await pluginId()
  // The installed copy does not follow mod/: replace it, keeping the plugin's data.
  if (await installedForEverySession(id)) runClaude(['plugin', 'uninstall', id, '--scope', 'user', '--keep-data'])
  runClaude(['plugin', 'install', PLUGIN, '--marketplace', REPO, '--scope', 'user'])

  for (const s of await sessions()) {
    for (const name of [PLUGIN, LEGACY]) {
      const copy = path.join(s.dir, name)
      if (!(await exists(copy))) continue
      await fsp.rm(copy, { recursive: true, force: true })
      console.log(`removed session copy ${copy}`)
    }
  }

  console.log(`cfg    -> ${CONFIG}`)
  console.log(`plugin -> ${id} (user scope, a copy of ${MOD_SRC})`)
  console.log('New sessions load it. In a session that is already open, run /reload-plugins.')
}

async function installInSession(sessionId) {
  const all = await sessions()
  const target = all.find((s) => s.id === sessionId)
  if (!target) fail(`Unknown session: ${sessionId}\nKnown: ${all.map((s) => s.id).join(', ')}`)
  const id = await pluginId()
  if (await installedForEverySession(id)) {
    fail(`${id} is installed for every session, so that session would load it twice.\nRemove it first: claude plugin uninstall ${id}`)
  }

  const dest = path.join(target.dir, PLUGIN)
  await stageCopy(MOD_SRC, dest)

  const legacy = path.join(target.dir, LEGACY)
  if (await exists(legacy)) {
    await fsp.rm(legacy, { recursive: true, force: true })
    console.log(`removed legacy mod ${legacy}`)
  }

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

  if (!(await exists(path.join(REPO, 'web', 'dist', 'index.html')))) fail('web/dist is missing. Run `npm run build` first.')

  // Config first: the mod may load as soon as the plugin or the copy lands.
  await fsp.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 })
  await fsp.writeFile(
    CONFIG,
    `${JSON.stringify({ server: path.join(REPO, 'server', 'index.mjs'), node: process.execPath, repo: REPO }, null, 2)}\n`,
  )

  if (args.session) await installInSession(args.session)
  else await installForEverySession()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
