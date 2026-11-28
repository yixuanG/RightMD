#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CLAUDE_HOME_DIR, PRODUCT_SLUG } from '../server/product.mjs'
import { editCodexConfig } from './codex-config.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const modInstaller = path.join(repo, 'scripts', 'install-mod.mjs')
const entry = { command: process.execPath, args: [path.join(repo, 'adapters', 'mcp', 'server.mjs')] }
const harnesses = ['claude', 'codex', 'antigravity']
const usage = 'Usage: npm run install-harness -- [--harness claude|codex|antigravity|all] [--dry-run] [--uninstall] [--home <dir>]'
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
  if (uninstall) {
    if (!Object.hasOwn(servers, PRODUCT_SLUG)) return prior
    delete servers[PRODUCT_SLUG]
  } else {
    if (JSON.stringify(servers[PRODUCT_SLUG]) === JSON.stringify(entry)) return prior
    servers[PRODUCT_SLUG] = entry
  }
  data.mcpServers = servers
  return JSON.stringify(data, null, 2) + '\n'
}

async function updateMcp(name, file, options) {
  const prior = await readText(file)
  let next
  try {
    next = name === 'codex' ? editCodexConfig(prior, entry, options.uninstall) : editAntigravityConfig(prior, options.uninstall)
  } catch (error) {
    throw new Error(`${file}: ${error.message}`)
  }
  if (next === prior) {
    console.log(`${name}: already up to date (${file})`)
    return
  }
  if (!options.dryRun) await atomicWrite(file, next)
  const actions = options.uninstall ? ['would remove', 'removed'] : ['would write', 'wrote']
  console.log(`${name}: ${actions[options.dryRun ? 0 : 1]} ${PRODUCT_SLUG} in ${file}`)
}

async function updateClaude(dir, options) {
  let command = process.execPath
  let args = [modInstaller]
  if (options.uninstall) {
    const marketplaceFile = path.join(repo, '.claude-plugin', 'marketplace.json')
    const marketplace = jsonObject(await readText(marketplaceFile), marketplaceFile)
    if (!marketplace.name) throw new Error(`${marketplaceFile} has no marketplace name`)
    const id = `${PRODUCT_SLUG}@${marketplace.name}`
    const file = path.join(dir, 'plugins', 'installed_plugins.json')
    const installed = jsonObject(await readText(file), file)
    if (!installed.plugins?.[id]?.some((plugin) => plugin.scope === 'user')) {
      console.log(`claude: ${id} is already absent from user scope`)
      return
    }
    command = claudeCommand()
    args = ['plugin', 'uninstall', id, '--scope', 'user', '--keep-data']
  }
  if (options.dryRun) {
    console.log(`claude: would run ${[command, ...args].join(' ')}`)
    return
  }
  const env = { ...process.env, HOME: options.home }
  if (options.explicitHome) delete env.CLAUDE_CONFIG_DIR
  const result = spawnSync(command, args, { env, stdio: 'inherit' })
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
  for (const name of targets) {
    if (name === 'claude') await updateClaude(config.claude, options)
    else await updateMcp(name, config[name], options)
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
