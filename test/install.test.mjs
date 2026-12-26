// The installers. What they write into each app's config is checked in process; a few
// real runs in a temporary home check the rest. /bin/echo stands in for a claude CLI
// that works and /usr/bin/false for one that fails: macOS spends about a second on
// every executable it has not seen before, so none is written here.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import pkg from '../package.json' with { type: 'json' }
import { editAntigravityConfig } from '../scripts/antigravity-config.mjs'
import { editCodexConfig } from '../scripts/codex-config.mjs'

const REPO = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const entry = { command: process.execPath, args: [path.join(REPO, 'adapters', 'mcp', 'server.mjs')] }
const owned = `command = ${JSON.stringify(entry.command)}\nargs = ${JSON.stringify(entry.args)}\n`

describe('Codex config', () => {
  const install = (source) => editCodexConfig(source, entry, false)
  const uninstall = (source) => editCodexConfig(source, entry, true)

  it('adds one table, keeps every other byte, and takes it out again', () => {
    const before = '# mine\nmodel = "m"  # spacing\n\n[mcp_servers.other]\ncommand = "other"\n'
    const after = install(before)
    assert.ok(after.startsWith(before) && after.endsWith(`[mcp_servers.rightmd]\n${owned}`))
    assert.equal(install(after), after, 'installing again changes nothing')
    assert.equal(uninstall(after), before)
  })

  it('updates an existing table in place, leaving the person’s env, siblings and multiline strings', () => {
    const top = 'note = """\r\n[mcp_servers.rightmd]\r\nnot a table\r\n"""\r\n'
    const sibling = '\r\n# other\r\n[mcp_servers.rightmd-extra]\r\ncommand = "keep"\r\n'
    const env = '[mcp_servers.rightmd.env]\r\nOLD = "kept"\r\n'
    const after = install(`${top}[mcp_servers . "rightmd"] # old\r\ncommand = "old"\r\nargs = [\r\n  "old.mjs",\r\n]\r\n${sibling}${env}`)
    assert.equal(after, `${top}[mcp_servers . "rightmd"] # old\r\n${owned.replaceAll('\n', '\r\n')}${sibling}${env}`)
    assert.equal(uninstall(after), top + sibling)
  })

  it('leaves one table where earlier product names had theirs, env carried over', () => {
    const before = '[mcp_servers.other]\ncommand = "keep"\n'
    const old = '[mcp_servers.markitright]\ncommand = "old"\n[mcp_servers.markitright.env]\nMARKITRIGHT_PORT = "4517"\n[mcp_servers.edit-in-claude]\ncommand = "older"\n'
    assert.equal(install(before + old), `${before}[mcp_servers.rightmd]\n${owned}[mcp_servers.rightmd.env]\nRIGHTMD_PORT = "4517"\n`)
    assert.equal(uninstall(before + old), before)
  })

  it('refuses a file it cannot read exactly, naming the line', () => {
    for (const bad of [
      'a = "unfinished\n', "a = '''unfinished", 'a = [1,\n', 'a = { x = 1\n', '[a\n', '[[x]\n', 'command =', 'a = node', 'a = 1\na = 2',
      'a.b = 1\na."b" = 2', '[x]\n[x]\n', '# a \u0000 b\n', '[a.b]\nx = 1\n[a]\nb.d = 2\n',
      'mcp_servers = { other = { command = "o" } }\n', 'mcp_servers.markitright = { command = "old" }\n', '[[mcp_servers]]\nname = "x"\n',
    ]) {
      for (const edit of [install, uninstall]) assert.throws(() => edit(bad), /line \d+/, bad)
    }
    const fine = '[[job]]\nid = [0xF_F, 0b10, +1.2e-4, inf]\n[[job]]\nd = { a = true, t = [1979-05-27 07:32:00Z] }\nn = \'\'\'x\ny\'\'\'\n[a.b.c]\nx = 1\n[a]\nb.d = 2\n'
    assert.ok(install(fine).startsWith(fine))
  })
})

describe('Antigravity config', () => {
  const install = (source) => editAntigravityConfig(source, entry, false)
  const uninstall = (source) => editAntigravityConfig(source, entry, true)

  it('adds one entry in the file’s own layout and gives the file back as it was', () => {
    for (const before of ['{\r\n    "env": { "QA": "keep" }\r\n}\r\n', '{"env":{"QA":"keep"}}\n', '{\n\t"env": {\n\t\t"QA": "keep"\n\t}\n}', '{ "mcpServers": { "other": {"args": ["}", "\\""]} } }']) {
      const after = install(before)
      assert.deepEqual(JSON.parse(after).mcpServers.rightmd, entry)
      if (before.includes('\r\n')) assert.doesNotMatch(after, /(?<!\r)\n/)
      assert.equal(install(after), after)
      assert.equal(uninstall(after), before)
    }
    const fresh = JSON.stringify({ mcpServers: { rightmd: entry } }, null, 2) + '\n'
    for (const empty of ['', '{\n}\n', '{\n  "mcpServers": {}\n}\n']) assert.equal(install(empty), fresh)
    assert.equal(uninstall('{"mcpServers":{}}\n'), '{"mcpServers":{}}\n')
  })

  it('replaces entries of earlier names, keeping what the person set', () => {
    const old = '{"mcpServers":{"markitright":{"command":"old","big":12345678901234567890,"env":{"MARKITRIGHT_ROOT":"/r"}},"x":{"url":"u"},"edit-in-claude":{"command":"older"}}}'
    const after = install(old)
    assert.deepEqual(Object.keys(JSON.parse(after).mcpServers), ['rightmd', 'x'])
    assert.deepEqual(JSON.parse(after).mcpServers.rightmd.env, { RIGHTMD_ROOT: '/r' })
    assert.ok(after.includes('12345678901234567890'), 'a large number keeps its digits')
    assert.deepEqual(JSON.parse(uninstall(old)), { mcpServers: { x: { url: 'u' } } })
  })

  it('refuses broken JSON and duplicate keys', () => {
    for (const bad of ['{broken', '[]', '{"mcpServers":[]}', '{"mcpServers":{"rightmd":{"command":"a"}},"mcpServers":{}}']) {
      for (const edit of [install, uninstall]) assert.throws(() => edit(bad), undefined, bad)
    }
  })
})

describe('a real run', { concurrency: true }, () => {
  async function home(t) {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rightmd-install-')))
    t.after(() => fs.rm(dir, { recursive: true, force: true }))
    const write = async (file, text) => {
      await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
      await fs.writeFile(path.join(dir, file), text)
    }
    const read = (file) => fs.readFile(path.join(dir, file), 'utf8').catch(() => null)
    const run = (args, claude = '/bin/echo', from = REPO) =>
      new Promise((resolve) => {
        const env = { ...process.env, HOME: dir, CLAUDE_BIN: claude, CLAUDE_CONFIG_DIR: '' }
        execFile(process.execPath, [path.join(from, 'bin', 'rightmd.mjs'), ...args, '--home', dir], { env }, (error, stdout, stderr) =>
          resolve({ status: error ? error.code : 0, stderr, claude: stdout.split('\n').filter((line) => /^plugin (install|uninstall|marketplace) /.test(line)) }))
      })
    return { dir, write, read, run }
  }
  const FAILS = '/usr/bin/false'
  const CODEX = '.codex/config.toml'
  const ANTIGRAVITY = '.gemini/config/mcp_config.json'
  const CONFIG = '.rightmd/config.json'
  const PLUGINS = '.claude/plugins/installed_plugins.json'
  const MARKETS = '.claude/plugins/known_marketplaces.json'

  it('sets up every app and takes itself out again', async (t) => {
    const h = await home(t)
    await h.write(CODEX, '# mine\n')
    const dry = await h.run(['install', '--harness', 'all', '--dry-run'])
    assert.equal(dry.status, 0, dry.stderr)
    assert.equal(await h.read(CODEX), '# mine\n')
    assert.equal(await h.read(CONFIG), null, 'a dry run writes nothing')

    const done = await h.run(['install', '--harness', 'all'])
    assert.equal(done.status, 0, done.stderr)
    assert.deepEqual(done.claude, [`plugin install rightmd --marketplace ${REPO} --scope user`])
    assert.equal(await h.read(CODEX), editCodexConfig('# mine\n', entry, false))
    assert.deepEqual(JSON.parse(await h.read(ANTIGRAVITY)).mcpServers.rightmd, entry)
    const config = JSON.parse(await h.read(CONFIG))
    assert.deepEqual([config.server, config.node], [path.join(REPO, 'server', 'index.mjs'), process.execPath])
    assert.equal((await fs.stat(path.join(h.dir, '.rightmd'))).mode & 0o777, 0o700)

    await h.write(PLUGINS, '{"plugins":{"rightmd@rightmd":[{"scope":"user"}],"other@elsewhere":[{"scope":"user"}]}}')
    const gone = await h.run(['uninstall', '--harness', 'all'])
    assert.deepEqual(gone.claude, ['plugin uninstall rightmd@rightmd --scope user --keep-data'])
    assert.deepEqual([await h.read(CODEX), await h.read(ANTIGRAVITY), await h.read(CONFIG)], ['# mine\n', '{}\n', null])
  })

  it('from npx, registers a copy npm cannot clean away, kept until no app names it', async (t) => {
    const h = await home(t)
    const npx = path.join(h.dir, '_npx', '1a', 'node_modules', 'rightmd')
    for (const part of ['server', 'adapters', 'scripts', 'bin', 'mod/hooks', 'package.json']) await fs.cp(path.join(REPO, part), path.join(npx, part), { recursive: true })
    const copy = path.join(h.dir, '.rightmd', 'app', pkg.version)
    for (const harness of ['codex', 'antigravity']) assert.equal((await h.run(['install', '--harness', harness], undefined, npx)).status, 0)
    await fs.rm(path.join(h.dir, '_npx'), { recursive: true })
    for (const file of [CODEX, ANTIGRAVITY]) assert.ok((await h.read(file)).includes(path.join(copy, 'adapters', 'mcp', 'server.mjs')), file)
    await h.run(['uninstall', '--harness', 'codex'], undefined, copy)
    await fs.access(path.join(copy, 'adapters', 'mcp', 'server.mjs'))
    await h.run(['uninstall', '--harness', 'antigravity'], undefined, copy)
    await assert.rejects(fs.access(path.dirname(copy)), { code: 'ENOENT' })
  })

  it('changes nothing at all when one config cannot be read', async (t) => {
    const h = await home(t)
    await h.write(CODEX, '# mine\n')
    await h.write('.claude/settings.json', '{broken')
    const r = await h.run(['install', '--harness', 'all'])
    assert.equal(r.status, 1)
    assert.match(r.stderr, /Nothing was changed[\s\S]*settings\.json/)
    assert.deepEqual([r.claude, await h.read(CODEX), await h.read(ANTIGRAVITY)], [[], '# mine\n', null])
  })

  it('a failed Claude upgrade leaves the previous install and its settings', async (t) => {
    const h = await home(t)
    const before = '{"server":"/previous/server/index.mjs"}'
    await h.write(CONFIG, before)
    await h.write(PLUGINS, '{"plugins":{"rightmd@rightmd":[{"scope":"user"}]}}')
    await h.write(MARKETS, '{"rightmd":{"source":{"source":"directory","path":"/previous"}}}')
    const r = await h.run(['install', '--harness', 'claude'], FAILS)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /The previous install was restored \(rightmd@rightmd from \/previous\)/)
    assert.equal(await h.read(CONFIG), before)
  })

  it('an upgrade from an earlier product name removes it once the new plugin is in', async (t) => {
    const h = await home(t)
    await h.write(PLUGINS, '{"plugins":{"markitright@markitright":[{"scope":"user"}]}}')
    await h.write(MARKETS, '{"markitright":{},"elsewhere":{}}')
    await h.write('.claude/dev-mods/a/markitright/x', '')
    assert.equal((await h.run(['install', '--harness', 'claude'], FAILS)).status, 1)
    assert.equal(await h.read('.claude/dev-mods/a/markitright/x'), '', 'a failed install removes nothing')
    const r = await h.run(['install', '--harness', 'claude'])
    assert.deepEqual(r.claude.map((line) => line.split(' ').slice(1, 4).join(' ')), ['install rightmd --marketplace', 'uninstall markitright@markitright --scope', 'marketplace remove markitright'])
    assert.equal(await h.read('.claude/dev-mods/a/markitright/x'), null)
  })
})
