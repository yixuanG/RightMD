import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { buildRevealCommand, extractLocalHrefPath, resolveLocalLink, revealLocalLink } from '../server/link-target.mjs'
import { findHeadingPos, parseHref, resolveLinkTarget, slugifyHeading } from '../web/src/links.js'
import { parseDoc } from './helpers/milkdown.mjs'

describe('link parsing and client path resolution', () => {
  it('resolves relative CJK, nested, encoded, file://, anchor, and line-suffix links', () => {
    const ctx = {
      currentFile: '/Users/mac/course/大纲.md',
      rootDir: '/Users/mac/course',
    }

    const rel = resolveLinkTarget('通用篇/00-没人通知你的那次提拔.md', ctx)
    assert.equal(rel.kind, 'file')
    assert.equal(rel.absPath, '/Users/mac/course/通用篇/00-没人通知你的那次提拔.md')
    assert.equal(rel.copyText, '/Users/mac/course/通用篇/00-没人通知你的那次提拔.md')
    assert.equal(rel.isMarkdown, true)
    assert.equal(rel.isDirHint, false)

    const parent = resolveLinkTarget('../shared/notes.md#L12-L20', {
      currentFile: '/Users/mac/course/通用篇/01.md',
      rootDir: '/Users/mac/course',
    })
    assert.equal(parent.absPath, '/Users/mac/course/shared/notes.md')
    assert.equal(parent.lines, '12-20')
    assert.equal(parent.fragment, '')

    const headingLink = resolveLinkTarget('%E9%80%9A%E7%94%A8%E7%AF%87/00%20intro.md#%E8%83%8C%E6%99%AF', ctx)
    assert.equal(headingLink.absPath, '/Users/mac/course/通用篇/00 intro.md')
    assert.equal(headingLink.fragment, '背景')
    assert.equal(headingLink.displayText, '通用篇/00 intro.md#背景')

    const colonLine = resolveLinkTarget('通用篇/01.md:42', ctx)
    assert.equal(colonLine.absPath, '/Users/mac/course/通用篇/01.md')
    assert.equal(colonLine.lines, '42')

    const repoRootRel = resolveLinkTarget('/docs/guide.md', {
      currentFile: '/Users/mac/course/a/b.md',
      rootDir: '/Users/mac/course',
    })
    assert.equal(repoRootRel.copyText, '/Users/mac/course/docs/guide.md')

    const osAbs = resolveLinkTarget('/Users/mac/other/spec.md', ctx)
    assert.equal(osAbs.copyText, '/Users/mac/other/spec.md')

    const fileUrl = resolveLinkTarget('file:///Users/mac/course/%E9%80%9A%E7%94%A8%E7%AF%87/00.md#L8', ctx)
    assert.equal(fileUrl.kind, 'file')
    assert.equal(fileUrl.absPath, '/Users/mac/course/通用篇/00.md')
    assert.equal(fileUrl.lines, '8')

    const tilde = resolveLinkTarget('~/notes/todo.md', ctx)
    assert.equal(tilde.copyText, '/Users/mac/notes/todo.md')

    const folder = resolveLinkTarget('通用篇/', ctx)
    assert.equal(folder.isDirHint, true)
    assert.equal(folder.isMarkdown, false)
    assert.equal(folder.copyText, '/Users/mac/course/通用篇')

    const win = resolveLinkTarget('C:\\Users\\alice\\docs\\plan.md:5', { currentFile: 'C:/Users/alice/index.md' })
    assert.equal(win.kind, 'file')
    assert.equal(win.absPath, 'C:/Users/alice/docs/plan.md')
    assert.equal(win.lines, '5')
  })

  it('classifies same-doc anchors, external URLs, and blocks unsafe schemes', () => {
    const anchor = parseHref('#第三讲')
    assert.deepEqual([anchor.kind, anchor.fragment, anchor.lines], ['anchor', '第三讲', null])

    const lineAnchor = parseHref('#L15-L18')
    assert.deepEqual([lineAnchor.kind, lineAnchor.lines], ['anchor', '15-18'])

    const web = parseHref('https://example.com/docs?a=1#top')
    assert.deepEqual([web.kind, web.url, web.copyText], ['external', 'https://example.com/docs?a=1#top', 'https://example.com/docs?a=1#top'])

    for (const bad of ['javascript:alert(1)', 'data:text/html,<h1>x</h1>', 'vbscript:msgbox(1)']) {
      assert.equal(parseHref(bad).kind, 'unsupported', bad)
    }
  })

  it('matches headings by exact text, GitHub slug with duplicates, and inside collapsed toggles', () => {
    const doc = parseDoc(
      [
        '# 通用篇：开场',
        '',
        '## Setup',
        '',
        '<details><summary>展开</summary>',
        '',
        '## Setup',
        '',
        '### 没 人 通知你',
        '',
        '</details>',
      ].join('\n'),
    )
    assert.equal(slugifyHeading('Hello, World! 2026'), 'hello-world-2026')
    assert.equal(findHeadingPos(doc, '通用篇：开场')?.node.textContent, '通用篇：开场')
    const first = findHeadingPos(doc, 'setup')
    const second = findHeadingPos(doc, 'setup-1')
    assert.ok(first && second && second.pos > first.pos)
    assert.equal(findHeadingPos(doc, '没-人-通知你')?.node.textContent, '没 人 通知你')
    assert.equal(findHeadingPos(doc, 'nonexistent'), null)
  })
})

describe('server local link resolution and safe reveal commands', () => {
  it('resolves existing files, folders, repo-root-relative links, and missing files with existing parent', async (t) => {
    const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'rightmd-links-')))
    t.after(() => fsp.rm(root, { recursive: true, force: true }))
    await fsp.mkdir(path.join(root, '通用篇'), { recursive: true })
    await fsp.mkdir(path.join(root, 'docs'), { recursive: true })
    const base = path.join(root, '大纲.md')
    const target = path.join(root, '通用篇', '00-没人通知你的那次提拔.md')
    const docTarget = path.join(root, 'docs', 'guide.md')
    await fsp.writeFile(base, '# 大纲\n')
    await fsp.writeFile(target, '# 开场\n')
    await fsp.writeFile(docTarget, '# Guide\n')

    const found = await resolveLocalLink({ root, base, href: '通用篇/00-没人通知你的那次提拔.md#背景' })
    assert.deepEqual([found.exists, found.kind, found.isMarkdown, found.inRoot, found.realPath], [true, 'file', true, true, target])

    const dirInfo = await resolveLocalLink({ root, base, href: '通用篇/' })
    assert.deepEqual([dirInfo.exists, dirInfo.kind, dirInfo.isMarkdown], [true, 'dir', false])

    const rootRel = await resolveLocalLink({ root, base, href: '/docs/guide.md' })
    assert.deepEqual([rootRel.exists, rootRel.realPath], [true, docTarget])

    const missingWithParent = await resolveLocalLink({ root, base, href: '通用篇/99-未写.md' })
    assert.deepEqual([missingWithParent.exists, missingWithParent.parentExists, missingWithParent.parentDir], [false, true, path.join(root, '通用篇')])

    assert.equal(extractLocalHrefPath('https://example.com'), null)
    assert.equal(extractLocalHrefPath('javascript:alert(1)'), null)
  })

  it('builds safe OS reveal commands and never launches macOS .app bundles or Linux files', async (t) => {
    assert.deepEqual(buildRevealCommand('/tmp/a/b.md', { isDir: false, platform: 'darwin' }), { cmd: 'open', args: ['-R', '/tmp/a/b.md'] })
    assert.deepEqual(buildRevealCommand('/tmp/a', { isDir: true, platform: 'darwin' }), { cmd: 'open', args: ['-a', 'Finder', '/tmp/a'] })
    // macOS .app bundle stats as a directory — MUST use -R instead of launching it
    assert.deepEqual(buildRevealCommand('/Applications/Calc.app', { isDir: true, platform: 'darwin' }), { cmd: 'open', args: ['-R', '/Applications/Calc.app'] })
    assert.deepEqual(buildRevealCommand('/tmp/a/script.sh', { isDir: false, platform: 'linux' }), { cmd: 'xdg-open', args: ['/tmp/a'] })
    assert.deepEqual(buildRevealCommand('C:\\docs\\a.md', { isDir: false, platform: 'win32' }), { cmd: 'explorer.exe', args: ['/select,C:\\docs\\a.md'], ignoreExitCode: true })

    const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'rightmd-reveal-')))
    t.after(() => fsp.rm(root, { recursive: true, force: true }))
    await fsp.mkdir(path.join(root, '通用篇'))
    const base = path.join(root, '大纲.md')
    const file = path.join(root, '通用篇', '00.md')
    await fsp.writeFile(base, '# 大纲\n')
    await fsp.writeFile(file, '# 00\n')

    const calls = []
    const r1 = await revealLocalLink({ root, base, href: '通用篇/00.md', platform: 'darwin', runner: (spec) => calls.push(spec) })
    assert.equal(r1.revealed, 'target')
    assert.deepEqual(calls[0], { cmd: 'open', args: ['-R', file] })

    const r2 = await revealLocalLink({ root, base, href: '通用篇/未创建.md', platform: 'darwin', runner: (spec) => calls.push(spec) })
    assert.equal(r2.revealed, 'parent')
    assert.deepEqual(calls[1], { cmd: 'open', args: ['-a', 'Finder', path.join(root, '通用篇')] })

    await assert.rejects(revealLocalLink({ root, base, href: 'no-such-dir/nope.md', platform: 'darwin', runner: () => {} }), /not found/)
  })
})
