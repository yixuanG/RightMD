// Builds the T3 Code Extensions package for RightMD into t3code/dist/:
//   - plugin.json
//   - web.js        (single IIFE bundle <= 5 MB, no dynamic chunks, CSP-safe)
//   - styles.css    (Crepe CSS isolated inside @scope (.rmd-overlay) + RightMD .rmd-* CSS)
//   - server.mjs    (single-file Node ESM background extension)
//   - rightmd-t3code.zip (ready to upload into T3 Code Extensions -> Settings -> Extensions)
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as viteBuild } from 'vite'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SRC_WEB = path.join(HERE, 'src', 'web')
const SRC_SERVER = path.join(HERE, 'src', 'server', 'main.mjs')
const DIST = path.join(HERE, 'dist')
const TMP_CSS = path.join(HERE, '.tmp-css-dist')

const LIMIT_FILE = 5 << 20
const LIMIT_TOTAL = 20 << 20

function stripRelativeFontUrls(css) {
  return css
    .replace(/@font-face\s*\{[^}]*KaTeX[^}]*\}/gi, '')
    .replace(/url\((['"]?)\.?\/?fonts\/KaTeX[^)]*\1\)/gi, 'none')
}

// Extract balanced @keyframes blocks so they remain top-level while the rest of
// Crepe's CSS is wrapped in `@scope (.rmd-overlay)` (prevents .ProseMirror / body
// rules from ever affecting T3 Code's TipTap composer or host chrome).
function extractKeyframes(css) {
  const keyframes = []
  let out = ''
  let i = 0
  while (i < css.length) {
    const idx = css.indexOf('@keyframes', i)
    if (idx < 0) {
      out += css.slice(i)
      break
    }
    out += css.slice(i, idx)
    const open = css.indexOf('{', idx)
    if (open < 0) {
      out += css.slice(idx)
      break
    }
    let depth = 0
    let j = open
    for (; j < css.length; j++) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}' && --depth === 0) {
        j += 1
        break
      }
    }
    keyframes.push(css.slice(idx, j))
    i = j
  }
  return { css: out, keyframes }
}

export function scopeCrepeCss(rawCss) {
  let cleaned = stripRelativeFontUrls(rawCss)
  cleaned = cleaned.replace(/(^|[}\s,]):root(?=[,\s{])/g, '$1.rmd-overlay')
  cleaned = cleaned.replace(/(^|[}\s,])(?:html|body)(?=[,\s{])/g, '$1.rmd-overlay')
  const { css, keyframes } = extractKeyframes(cleaned)
  return `${keyframes.join('\n')}\n@scope (.rmd-overlay) {\n${css}\n}\n`
}

async function compileCssEntry(entryFile, outName) {
  const outDir = path.join(TMP_CSS, outName)
  await fsp.rm(outDir, { recursive: true, force: true })
  await viteBuild({
    configFile: false,
    root: HERE,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: true,
      cssCodeSplit: true,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: entryFile,
        output: {
          assetFileNames: (assetInfo) =>
            assetInfo.name?.endsWith('.css') ? `${outName}.css` : 'unused/[name][extname]',
        },
      },
    },
  })
  return fsp.readFile(path.join(outDir, `${outName}.css`), 'utf8')
}

async function buildWebJs() {
  await viteBuild({
    configFile: false,
    root: HERE,
    logLevel: 'warn',
    resolve: {
      alias: {
        '@codemirror/language-data': path.join(SRC_WEB, 'cm-languages.js'),
      },
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      outDir: DIST,
      emptyOutDir: false,
      sourcemap: false,
      minify: true,
      cssCodeSplit: false,
      lib: {
        entry: path.join(SRC_WEB, 'main.js'),
        name: '__rightmdT3',
        formats: ['iife'],
        fileName: () => 'web.js',
      },
    },
  })

  const webPath = path.join(DIST, 'web.js')
  const code = await fsp.readFile(webPath, 'utf8')
  // Verify the compiled body parses cleanly inside t3code-extensions'
  // `function(host) { "use strict"; ... }` wrapper.
  new Function('host', `"use strict";\n${code}\n`)
  return webPath
}

async function buildStylesCss() {
  await fsp.rm(TMP_CSS, { recursive: true, force: true })
  const [crepeCss, appCss] = await Promise.all([
    compileCssEntry(path.join(SRC_WEB, 'crepe-theme.css'), 'crepe'),
    compileCssEntry(path.join(SRC_WEB, 'styles.css'), 'app'),
  ])
  const finalCss = `${scopeCrepeCss(crepeCss)}\n${appCss}\n`
  const outCssPath = path.join(DIST, 'styles.css')
  await fsp.writeFile(outCssPath, finalCss, 'utf8')
  await fsp.rm(TMP_CSS, { recursive: true, force: true })
  return outCssPath
}

async function buildServerMjs() {
  const outPath = path.join(DIST, 'server.mjs')
  await fsp.copyFile(SRC_SERVER, outPath)
  execFileSync(process.execPath, ['--check', outPath], { stdio: 'inherit' })
  return outPath
}

async function copyManifest() {
  const pkg = JSON.parse(await fsp.readFile(path.join(ROOT, 'package.json'), 'utf8'))
  const manifest = JSON.parse(await fsp.readFile(path.join(HERE, 'plugin.json'), 'utf8'))
  if (pkg.version) manifest.version = pkg.version
  const dst = path.join(DIST, 'plugin.json')
  await fsp.writeFile(dst, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  // Also emit repo-root plugin.json pointing into t3code/dist/ so T3 Code Extensions
  // Community (topic: t3code-extension) and GitHub URL installs work out of the box.
  const rootManifest = {
    ...manifest,
    entries: {
      ...(manifest.entries?.web
        ? {
            web: Array.isArray(manifest.entries.web)
              ? manifest.entries.web.map((p) => `t3code/dist/${p}`)
              : `t3code/dist/${manifest.entries.web}`,
          }
        : {}),
      ...(manifest.entries?.styles
        ? { styles: manifest.entries.styles.map((p) => `t3code/dist/${p}`) }
        : {}),
      ...(manifest.entries?.server ? { server: `t3code/dist/${manifest.entries.server}` } : {}),
    },
  }
  await fsp.writeFile(path.join(ROOT, 'plugin.json'), `${JSON.stringify(rootManifest, null, 2)}\n`, 'utf8')
  return dst
}

function buildZip(files) {
  const zipPath = path.join(DIST, 'rightmd-t3code.zip')
  if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath)
  try {
    execFileSync('zip', ['-q', '-j', zipPath, ...files], { cwd: DIST })
    return zipPath
  } catch (err) {
    console.warn('[build:t3] zip command unavailable, skipping zip archive:', err?.message || err)
    return null
  }
}

async function verifyBundle(manifestPath) {
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'))
  const declared = [
    'plugin.json',
    ...(Array.isArray(manifest.entries?.web) ? manifest.entries.web : [manifest.entries?.web].filter(Boolean)),
    ...(manifest.entries?.styles ?? []),
    ...(manifest.entries?.server ? [manifest.entries.server] : []),
    ...(manifest.assets ?? []),
  ]
  let total = 0
  const sizes = {}
  for (const rel of declared) {
    const abs = path.join(DIST, rel)
    const st = await fsp.stat(abs)
    sizes[rel] = st.size
    total += st.size
    if (st.size > LIMIT_FILE) {
      throw new Error(`File ${rel} (${(st.size / 1048576).toFixed(2)} MB) exceeds t3x 5 MB limit`)
    }
  }
  if (total > LIMIT_TOTAL) {
    throw new Error(`Total extension size (${(total / 1048576).toFixed(2)} MB) exceeds t3x 20 MB limit`)
  }
  const rootManifest = JSON.parse(await fsp.readFile(path.join(ROOT, 'plugin.json'), 'utf8'))
  const rootDeclared = [
    ...(Array.isArray(rootManifest.entries?.web) ? rootManifest.entries.web : [rootManifest.entries?.web].filter(Boolean)),
    ...(rootManifest.entries?.styles ?? []),
    ...(rootManifest.entries?.server ? [rootManifest.entries.server] : []),
  ]
  for (const rel of rootDeclared) {
    await fsp.stat(path.join(ROOT, rel))
  }
  return { manifest, sizes, total, declared }
}

export async function runBuild() {
  await fsp.rm(DIST, { recursive: true, force: true })
  await fsp.mkdir(DIST, { recursive: true })

  const [manifestPath] = await Promise.all([
    copyManifest(),
    buildServerMjs(),
    buildWebJs(),
    buildStylesCss(),
  ])

  const { sizes, total, declared } = await verifyBundle(manifestPath)
  const zipPath = buildZip(declared.map((rel) => path.join(DIST, rel)))

  console.log('[build:t3] Built RightMD T3 Code Extension in', path.relative(ROOT, DIST))
  for (const [rel, bytes] of Object.entries(sizes)) {
    console.log(`  - ${rel.padEnd(14)} ${(bytes / 1024).toFixed(1)} KB`)
  }
  console.log(`  = total          ${(total / 1024).toFixed(1)} KB (limit: 20480 KB)`)
  if (zipPath) {
    const zipSize = (await fsp.stat(zipPath)).size
    console.log(`  + zip archive    ${path.relative(ROOT, zipPath)} (${(zipSize / 1024).toFixed(1)} KB)`)
  }
  return { dist: DIST, sizes, total, zipPath }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runBuild().catch((err) => {
    console.error('[build:t3] Failed:', err)
    process.exit(1)
  })
}
