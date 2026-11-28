#!/usr/bin/env node
// Install (or re-install) the Claude Code mod for this checkout.
//
//   npm run install-mod                  uses the newest session's dev-mods folder
//   npm run install-mod -- --session ID  copies into a specific session
//   npm run install-mod -- --list        prints the dev-mods folders it can see
//
// It writes ~/.claude/edit-in-claude/config.json (so the mod can find this checkout's
// server) and copies mod/ into ~/.claude/dev-mods/<session>/edit-in-claude. The copy
// is staged first: a failed install leaves the previous one in place.
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MOD_SRC = path.join(REPO, 'mod')
const HOME = process.env.HOME || os.homedir()
const DEV_MODS = path.join(HOME, '.claude', 'dev-mods')
const CONFIG_DIR = path.join(HOME, '.claude', 'edit-in-claude')
const CONFIG = path.join(CONFIG_DIR, 'config.json')

const USAGE = `Usage: npm run install-mod [-- --session <id> | --list]

  --session <id>  install into that session's dev-mods folder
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

  const hadOld = await fsp
    .stat(dest)
    .then(() => true)
    .catch(() => false)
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

async function main() {
  const args = parseArgs(process.argv.slice(2))

  if (args.list) {
    for (const s of await sessions()) console.log(`${s.id}  ${new Date(s.mtime).toISOString()}`)
    return
  }

  const all = await sessions()
  if (!all.length) fail(`No session folders in ${DEV_MODS}. Start a Claude Code session first.`)
  const target = args.session ? all.find((s) => s.id === args.session) : all[0]
  if (!target) fail(`Unknown session: ${args.session}\nKnown: ${all.map((s) => s.id).join(', ')}`)

  const haveBuild = await fsp
    .stat(path.join(REPO, 'web', 'dist', 'index.html'))
    .then(() => true)
    .catch(() => false)
  if (!haveBuild) fail('web/dist is missing. Run `npm run build` first.')

  // Config first: the mod may reload as soon as the copy lands.
  await fsp.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 })
  await fsp.writeFile(
    CONFIG,
    `${JSON.stringify({ server: path.join(REPO, 'server', 'index.mjs'), node: process.execPath, repo: REPO }, null, 2)}\n`,
  )

  const dest = path.join(target.dir, 'edit-in-claude')
  await stageCopy(MOD_SRC, dest)

  // Pre-release builds were installed as `md-bridge`. Both register /md and
  // port 4517, so a leftover copy would fight the new one.
  const legacy = path.join(target.dir, 'md-bridge')
  if (await fsp.stat(legacy).then(() => true, () => false)) {
    await fsp.rm(legacy, { recursive: true, force: true })
    console.log(`removed legacy mod ${legacy}`)
  }

  console.log(`cfg  -> ${CONFIG}`)
  console.log(`mod  -> ${dest}`)
  console.log('Reload the session (or wait for the turn to end) to pick it up.')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
