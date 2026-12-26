// ~/.rightmd/app: the copy an `npx rightmd install` registers, since npm may clean the
// folder npx runs from. The numbered rules are in scripts/app-home.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { MARKER, appRoot, appState, collectApps, durableNode, isEphemeral, listApps, nodeOk, stageApp } from '../scripts/app-home.mjs'

async function setup(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-app-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const home = path.join(dir, 'home')
  const source = path.join(dir, 'pkg')
  await fs.mkdir(path.join(source, 'node_modules', 'dev'), { recursive: true })
  await fs.writeFile(path.join(source, 'index.mjs'), 'original')
  const stage = (version, hooks) => stageApp({ source, home, version, hooks })
  const versions = async () => (await listApps(home)).map((a) => a.version)
  return { dir, home, root: appRoot(home), source, stage, versions }
}

test('a package under npx or an npm cache is ephemeral; a checkout or global install is not', () => {
  const at = (dir, env = {}) => isEphemeral(dir, { home: '/nowhere/u', env, platform: 'linux' })
  for (const dir of ['/nowhere/u/.npm/_npx/1a/node_modules/rightmd', '/var/cache/_npx/1a/rightmd', '/nowhere/u/.npm/..named/rightmd']) assert.equal(at(dir), true, dir)
  assert.equal(at('/opt/cache/tmp/rightmd', { npm_config_cache: '/opt/cache' }), true)
  for (const dir of ['/usr/local/lib/node_modules/rightmd', '/nowhere/u/src/my_npx_tools/rightmd', '/nowhere/u/.npmrc-x/rightmd', '/nowhere/u/.npm/../src/rightmd']) assert.equal(at(dir), false, dir)
})

test('a complete copy is reused as it is, and anything else at its path stops the install', async (t) => {
  const { dir, root, source, stage, home, versions } = await setup(t)
  const { target, reused } = await stage('9.9.9')
  assert.deepEqual([target, reused], [path.join(root, '9.9.9'), false])
  assert.deepEqual((await fs.readdir(target)).sort(), [MARKER, 'index.mjs'])
  await fs.writeFile(path.join(source, 'index.mjs'), 'changed')
  assert.equal((await stage('9.9.9')).reused, true)
  assert.equal(await fs.readFile(path.join(target, 'index.mjs'), 'utf8'), 'original')

  await fs.mkdir(path.join(root, '1.0.0'))
  await fs.writeFile(path.join(root, '1.0.0', 'own.txt'), 'mine')
  await fs.writeFile(path.join(root, '2.0.0'), 'a file')
  await fs.symlink(dir, path.join(root, '3.0.0'))
  for (const version of ['1.0.0', '2.0.0', '3.0.0']) await assert.rejects(stage(version), /in the way/)
  assert.deepEqual(await versions(), ['9.9.9'])
  await collectApps(home, { everything: true })
  assert.deepEqual((await fs.readdir(root)).sort(), ['1.0.0', '2.0.0', '3.0.0'], 'only our own copy is ever removed')
  assert.equal(await fs.readFile(path.join(root, '1.0.0', 'own.txt'), 'utf8'), 'mine')
})

test('two installs racing for one version both end with the complete copy and no leftovers', async (t) => {
  const { root, stage } = await setup(t)
  let second
  const first = await stage('9.9.9', { beforePlace: async () => void (second = await stage('9.9.9')) })
  assert.deepEqual([first.reused, second.reused], [true, false])
  assert.equal(await appState(path.join(root, '9.9.9'), '9.9.9'), 'complete')
  assert.deepEqual(await fs.readdir(root), ['9.9.9'])
})

test('collection keeps the installed version, registered ones and the newest other', async (t) => {
  const { home, root, stage, versions } = await setup(t)
  for (const [i, version] of ['1.0.0', '1.1.0', '1.2.0', '1.3.0'].entries()) {
    const at = new Date(Date.now() - 10_000 + i * 1000)
    await fs.utimes(path.join((await stage(version)).target, MARKER), at, at)
  }
  await collectApps(home, { keep: '1.3.0', referenced: new Set(['1.0.0']) })
  assert.deepEqual(await versions(), ['1.3.0', '1.2.0', '1.0.0'])
  await collectApps(home, { everything: true })
  await assert.rejects(fs.access(root), { code: 'ENOENT' })
})

test('the registered node is one npm cannot clean away', async (t) => {
  const { dir, home } = await setup(t)
  const cached = path.join(dir, 'cache', '_npx', 'abc', 'node')
  const other = path.join(dir, 'other', 'node')
  const regular = path.join(dir, 'bin', 'node')
  // echo answers a version question with something that is no version
  for (const [file, target] of [[cached, process.execPath], [other, '/bin/echo'], [regular, process.execPath]]) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.symlink(target, file)
  }
  const find = (execPath, ...files) => durableNode({ execPath, home, env: { PATH: files.map((f) => path.dirname(f)).join(path.delimiter) } })
  assert.equal(find(regular), regular)
  assert.equal(find(cached, cached, other, regular), regular)
  assert.throws(() => find(cached, cached, other), /Nothing was changed/)
  assert.deepEqual(['v22.12.0', '22.11.9', '24.1.0', 'v21.99.0'].map(nodeOk), [true, false, true, false])
})
