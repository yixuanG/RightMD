#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CLAUDE_HOME_DIR, LEGACY_PRODUCT_SLUG, PRODUCT_SLUG } from '../server/product.mjs'
import { editCodexConfig } from './codex-config.mjs'
import { removeLegacyRuntime } from './legacy-runtime.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const modInstaller = path.join(repo, 'scripts', 'install-mod.mjs')
const entry = { command: process.execPath, args: [path.join(repo, 'adapters', 'mcp', 'server.mjs')] }
const harnesses = ['claude', 'codex', 'antigravity']
const usage = `Usage: ${PRODUCT_SLUG} install [--harness claude|codex|antigravity|all] [--dry-run] [--uninstall] [--home <dir>]`
const exists = (file, mode) => fs.access(file, mode).then(() => true, () => false)

function parseArgs(args) {
  const options = { home: process.env.HOME || os.homedir() }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--harness' || arg === '--home') {
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`)
      if (arg === '--home') {
        options.home = path.resolve(value)
        options.explicitHome = true
      } else {
        if (!harnesses.includes(value) && value !== 'all') throw new Error(`Unknown harness: ${value}`)
        options.harness = value
      }
    } else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--uninstall') options.uninstall = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

const claudeCommand = () => process.env.CLAUDE_BIN || 'claude'

async function commandExists(command) {
  if (command.includes(path.sep)) return exists(command, constants.X_OK)
  const candidates = (process.env.PATH || '').split(path.delimiter)
  return (await Promise.all(candidates.map((dir) => exists(path.join(dir, command), constants.X_OK)))).some(Boolean)
}

function harnessPaths({ home, explicitHome }) {
  const codexHome = (explicitHome ? '' : process.env.CODEX_HOME) || path.join(home, '.codex')
  const claudeHome = (explicitHome ? '' : process.env.CLAUDE_CONFIG_DIR) || path.join(home, CLAUDE_HOME_DIR)
  return {
    claude: claudeHome,
    codex: path.join(codexHome, 'config.toml'),
    antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
  }
}

async function detect(options, config) {
  const marker = {
    claude: config.claude,
    codex: path.dirname(config.codex),
    antigravity: config.antigravity,
  }
  const cli = { claude: claudeCommand(), codex: 'codex', antigravity: 'agy' }
  const app = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
  const found = await Promise.all(harnesses.map(async (name) => {
    if (await exists(marker[name])) return true
    if (options.explicitHome) return false
    return await commandExists(cli[name]) ||
      await exists(path.join('/Applications', app[name] + '.app')) ||
      await exists(path.join(options.home, 'Applications', app[name] + '.app'))
  }))
  return harnesses.filter((_name, index) => found[index])
}

async function readText(file) {
  return fs.readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
}

function jsonObject(raw, file) {
  const data = raw.trim() ? JSON.parse(raw) : {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`Expected a JSON object in ${file}`)
  return data
}

async function atomicWrite(file, contents) {
  const target = await fs.realpath(file).catch((error) => {
    if (error.code === 'ENOENT') return file
    throw error
  })
  const mode = (await fs.stat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  }))?.mode ?? 0o600
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = await fs.mkdtemp(path.join(path.dirname(target), '.mcp-config-'))
  try {
    const staged = path.join(temp, path.basename(target))
    await fs.writeFile(staged, contents, { mode })
    await fs.chmod(staged, mode & 0o777)
    await fs.rename(staged, target)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

function editAntigravityConfig(prior, uninstall) {
  const data = jsonObject(prior, 'the Antigravity config')
  const servers = Object.hasOwn(data, 'mcpServers') ? data.mcpServers : {}
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('mcpServers must be a JSON object')
  const hasLegacy = Object.hasOwn(servers, LEGACY_PRODUCT_SLUG)
  if (uninstall) {
    if (!hasLegacy && !Object.hasOwn(servers, PRODUCT_SLUG)) return prior
    delete servers[PRODUCT_SLUG]
  } else {
    if (!hasLegacy && JSON.stringify(servers[PRODUCT_SLUG]) === JSON.stringify(entry)) return prior
    servers[PRODUCT_SLUG] = entry
  }
  delete servers[LEGACY_PRODUCT_SLUG]
  data.mcpServers = servers
  // An uninstall takes the table it emptied with it.
  if (uninstall && !Object.keys(servers).length) delete data.mcpServers
  // Written the way the file was: its indentation, or one line, and its last newline.
  const indent = /\n/.test(prior.trim()) ? (prior.match(/^([ \t]+)"/m)?.[1] ?? '  ') : prior.trim() ? '' : '  '
  return JSON.stringify(data, null, indent) + (prior && !prior.endsWith('\n') ? '' : '\n')
}

// What an install or uninstall would write, worked out before anything is changed.
async function planMcp(name, file, options) {
  const prior = await readText(file)
  try {
    const next = name === 'codex' ? editCodexConfig(prior, entry, options.uninstall) : editAntigravityConfig(prior, options.uninstall)
    return { prior, next }
  } catch (error) {
    throw new Error(`${file}: ${error.message}`)
  }
}

// The Claude installer hands the work to the claude CLI, which stops on settings it
// cannot read; found here, that is known before any other harness is touched.
async function checkClaude(home) {
  const file = path.join(home, 'settings.json')
  const text = await readText(file)
  if (!text.trim()) return
  try {
    JSON.parse(text)
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${error.message})`)
  }
}

async function updateMcp(name, file, options, { prior, next }) {
  if (next === prior) {
    console.log(`${name}: already up to date (${file})`)
    return
  }
  if (!options.dryRun) await atomicWrite(file, next)
  const actions = options.uninstall ? ['would remove', 'removed'] : ['would write', 'wrote']
  console.log(`${name}: ${actions[options.dryRun ? 0 : 1]} ${PRODUCT_SLUG} in ${file}`)
}

function updateClaude(options) {
  const args = [modInstaller]
  if (options.uninstall) args.push('--uninstall')
  if (options.dryRun) {
    console.log(`claude: would run ${[process.execPath, ...args].join(' ')}`)
    return
  }
  const env = { ...process.env, HOME: options.home }
  if (options.explicitHome) delete env.CLAUDE_CONFIG_DIR
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = result.status || 1
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage)
    return
  }
  const config = harnessPaths(options)
  const targets = options.harness === 'all' ? harnesses :
    options.harness ? [options.harness] : await detect(options, config)
  if (!targets.length) console.log('No supported harnesses detected. ' + usage)
  // Every selected harness is checked first: one unreadable config stops the run
  // before any is changed, so nothing is left half installed.
  const plans = {}
  const bad = []
  for (const name of targets) {
    try {
      if (name === 'claude') await checkClaude(config.claude)
      else plans[name] = await planMcp(name, config[name], options)
    } catch (error) {
      bad.push(error.message)
    }
  }
  if (bad.length) throw new Error(`Nothing was changed. Fix these first:\n${bad.map((line) => `  ${line}`).join('\n')}`)
  for (const name of targets) {
    if (name === 'claude') updateClaude(options)
    else await updateMcp(name, config[name], options, plans[name])
  }
  if (!options.dryRun && !process.exitCode && targets.some((name) => name !== 'claude')) {
    await removeLegacyRuntime(options.home)
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
