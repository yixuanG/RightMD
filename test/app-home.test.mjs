import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import pkg from '../package.json' with { type: 'json' }
import { appRoot, isEphemeral, npmCaches, pruneApps, stageApp } from '../scripts/app-home.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))

test('a package under npx or an npm cache is ephemeral; a checkout or global install is not', () => {
  const home = '/home/u'
  const env = {}
  const at = (dir, extra = {}) => isEphemeral(dir, { home, env: { ...env, ...extra }, platform: 'linux' })
  assert.equal(at('/home/u/.npm/_npx/1a2b/node_modules/rightmd'), true)
  // npx under a cache moved elsewhere still unpacks into an _npx folder
  assert.equal(at('/var/cache/npm/_npx/1a2b/node_modules/rightmd'), true)
  assert.equal(at('/opt/npmcache/_cacache/tmp/rightmd', { npm_config_cache: '/opt/npmcache' }), true)
  assert.equal(at('/home/u/.npm/rightmd'), true)
  assert.equal(at('/home/u/.nvm/versions/node/v24.0.0/lib/node_modules/rightmd'), false)
  assert.equal(at('/usr/local/lib/node_modules/rightmd'), false)
  assert.equal(at('/home/u/src/rightmd'), false)
  // a name that only looks like one is not
  assert.equal(at('/home/u/src/my_npx_tools/rightmd'), false)
  assert.equal(at('/home/u/.npmrc-stuff/rightmd'), false)
  assert.deepEqual(npmCaches({ home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, platform: 'win32' }).length, 1)
})

async function tempHome(t) {
  // real path: node loads a module by its real path, and the installer writes that
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-app-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

test('staging replaces a copy of the same version whole and pruning keeps only the new one', async (t) => {
  const dir = await tempHome(t)
  const source = path.join(dir, 'pkg')
  await fs.mkdir(path.join(source, 'server'), { recursive: true })
  await fs.mkdir(path.join(source, 'node_modules', 'dev'), { recursive: true })
  await fs.writeFile(path.join(source, 'server', 'index.mjs'), 'new')
  const home = path.join(dir, 'home')
  const old = path.join(appRoot(home), '0.0.1')
  const same = path.join(appRoot(home), '9.9.9')
  await fs.mkdir(old, { recursive: true })
  await fs.mkdir(same, { recursive: true })
  await fs.writeFile(path.join(same, 'stale'), 'x')
  const target = await stageApp({ source, home, version: '9.9.9' })
  assert.equal(target, same)
  assert.deepEqual((await fs.readdir(target)).sort(), ['server'])
  assert.equal(await fs.readFile(path.join(target, 'server', 'index.mjs'), 'utf8'), 'new')
  assert.deepEqual(await pruneApps(home, '9.9.9'), [])
  assert.deepEqual(await fs.readdir(appRoot(home)), ['9.9.9'])
  assert.equal((await fs.stat(appRoot(home))).mode & 0o777, 0o700)
})

test('an install run from an npx folder registers a copy under ~/.rightmd/app, and uninstall takes it away', async (t) => {
  const dir = await tempHome(t)
  // the package as npx unpacks it
  const cache = path.join(dir, 'cache', '_npx', 'f00d', 'node_modules', 'rightmd')
  for (const part of ['server', 'adapters', 'scripts', 'bin', 'mod', '.claude-plugin', 'package.json']) {
    await fs.cp(path.join(repo, part), path.join(cache, part), { recursive: true })
  }
  const home = path.join(dir, 'home')
  const codex = path.join(home, '.codex', 'config.toml')
  await fs.mkdir(path.dirname(codex), { recursive: true })
  await fs.writeFile(codex, '')
  const run = (...args) => execFileSync(process.execPath, [path.join(cache, 'bin', 'rightmd.mjs'), ...args, '--home', home, '--harness', 'codex'], { encoding: 'utf8' })
  const out = run('install')
  const copy = path.join(appRoot(home), pkg.version)
  assert.match(out, /copied rightmd/)
  const config = await fs.readFile(codex, 'utf8')
  assert.ok(config.includes(JSON.stringify([path.join(copy, 'adapters', 'mcp', 'server.mjs')])), config)
  assert.ok(!config.includes('_npx'))
  // npm cleans its cache: the registered server still starts
  await fs.rm(path.join(dir, 'cache'), { recursive: true })
  await fs.access(path.join(copy, 'server', 'index.mjs'))
  assert.equal(execFileSync(process.execPath, [path.join(copy, 'bin', 'rightmd.mjs'), '--version'], { encoding: 'utf8' }).trim(), pkg.version)
  // uninstall from the copy: nothing names it any more, so it goes
  execFileSync(process.execPath, [path.join(copy, 'bin', 'rightmd.mjs'), 'uninstall', '--home', home, '--harness', 'codex'], { encoding: 'utf8' })
  assert.doesNotMatch(await fs.readFile(codex, 'utf8'), /rightmd/)
  await assert.rejects(fs.access(appRoot(home)), { code: 'ENOENT' })
})

test('an install from a checkout leaves an earlier npx copy that a host still names', async (t) => {
  const dir = await tempHome(t)
  const home = path.join(dir, 'home')
  const copy = path.join(appRoot(home), '0.0.1')
  await fs.mkdir(copy, { recursive: true })
  const antigravity = path.join(home, '.gemini', 'config', 'mcp_config.json')
  await fs.mkdir(path.dirname(antigravity), { recursive: true })
  await fs.writeFile(antigravity, JSON.stringify({ mcpServers: { rightmd: { command: 'node', args: [path.join(copy, 'adapters', 'mcp', 'server.mjs')] } } }))
  const codex = path.join(home, '.codex', 'config.toml')
  await fs.mkdir(path.dirname(codex), { recursive: true })
  await fs.writeFile(codex, '')
  const installer = path.join(repo, 'scripts', 'install.mjs')
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'codex'], { encoding: 'utf8' })
  await fs.access(copy)
  // once the last host is pointed at the checkout, the copy goes
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'antigravity'], { encoding: 'utf8' })
  await assert.rejects(fs.access(appRoot(home)), { code: 'ENOENT' })
})

test('the copy stays while the Claude plugin still names it, and goes with the plugin', async (t) => {
  const dir = await tempHome(t)
  const home = path.join(dir, 'home')
  const copy = path.join(appRoot(home), '0.0.1')
  await fs.mkdir(copy, { recursive: true })
  const config = path.join(home, '.rightmd', 'config.json')
  await fs.writeFile(config, JSON.stringify({ server: path.join(copy, 'server', 'index.mjs') }))
  const installer = path.join(repo, 'scripts', 'install.mjs')
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'codex', '--uninstall'], { encoding: 'utf8' })
  await fs.access(copy)
  const bin = path.join(dir, 'fake-claude')
  await fs.writeFile(bin, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  const env = { ...process.env, CLAUDE_BIN: bin }
  execFileSync(process.execPath, [installer, '--home', home, '--harness', 'claude', '--uninstall'], { encoding: 'utf8', env })
  await assert.rejects(fs.access(config), { code: 'ENOENT' })
  await assert.rejects(fs.access(appRoot(home)), { code: 'ENOENT' })
})
