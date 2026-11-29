#!/usr/bin/env node
// Rebuilds the whole demo: footage, the Remotion edit, and every file shipped from it.
//
//   node demo/build.mjs [--lang en|zh] [--skip-record] [--review <dir>]
//
//   1. builds the web UI (web/dist) the footage is recorded from;
//   2. records the footage for each language (demo/record/footage.mjs);
//   3. renders the Remotion composition (demo/src) to a 1920x1200 60 fps master;
//   4. encodes site-assets/demo.<lang>.mp4 (H.264, yuv420p, faststart, <= 5 MB) and
//      site-assets/demo.<lang>.jpg (a frame of the Beat 3 hold), and docs/demo.gif
//      from the English cut (960 px wide, <= 6 MB);
//   5. with --review, writes stills, frame strips and a 480p preview there.
//
// Intermediate files (frames, masters) stay in demo/public and demo/out, both ignored.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import story from './story.json' with { type: 'json' }

const DEMO = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(DEMO, '..')
const OUT = path.join(DEMO, 'out')
const SITE = path.join(REPO, 'site-assets')
const GIF = path.join(REPO, 'docs/demo.gif')
// decimal megabytes, the stricter reading of the limits
const MP4_LIMIT = 5_000_000
const GIF_LIMIT = 6_000_000

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const LANGS = argv.includes('--lang') ? [option('--lang', 'en') === 'zh' ? 'zh' : 'en'] : ['en', 'zh']
const SKIP_RECORD = argv.includes('--skip-record')
const REVIEW = option('--review', '') && path.resolve(option('--review', ''))

const FFMPEG =
  process.env.FFMPEG_PATH ||
  ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find((p) => existsSync(p)) ||
  'ffmpeg'
const ffmpeg = (args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] })
const node = (args, cwd = REPO) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
const size = async (file) => (await fs.stat(file)).size
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`
const log = (m) => console.log(`build: ${m}`)

const timelineOf = async (lang) => JSON.parse(await fs.readFile(path.join(DEMO, 'public', lang, 'timeline.json'), 'utf8'))
// The frame that stands for the climax: the instruction typed into the popover.
const posterFrame = (t) => t.keys[t.keys.length - 1].f - 8

async function main() {
  await fs.mkdir(OUT, { recursive: true })
  await fs.mkdir(SITE, { recursive: true })

  if (!SKIP_RECORD) {
    log('building web/dist')
    node([path.join(REPO, 'node_modules/vite/bin/vite.js'), 'build', 'web', '--logLevel', 'warn'])
    for (const lang of LANGS) {
      log(`recording ${lang} footage`)
      node([path.join(DEMO, 'record/footage.mjs'), '--lang', lang])
    }
  }

  const { bundle } = await import('@remotion/bundler')
  const { renderMedia, selectComposition } = await import('@remotion/renderer')
  log('bundling the composition')
  const serveUrl = await bundle({ entryPoint: path.join(DEMO, 'src/index.ts'), publicDir: path.join(DEMO, 'public') })

  const results = []
  for (const lang of LANGS) {
    const id = lang === 'en' ? 'DemoEn' : 'DemoZh'
    const inputProps = { lang, timeline: null }
    const composition = await selectComposition({ serveUrl, id, inputProps })
    const master = path.join(OUT, `${lang}.master.mp4`)
    log(`rendering ${id} (${composition.durationInFrames} frames)`)
    let last = -1
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: 'h264',
      crf: 12,
      pixelFormat: 'yuv420p',
      imageFormat: 'jpeg',
      jpegQuality: 95,
      muted: true,
      outputLocation: master,
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 20) * 5
        if (pct !== last) process.stdout.write(`\r${id}: ${(last = pct)}%`)
      },
    })
    process.stdout.write('\n')

    // The shipped cut: the smallest CRF that fits the limit, starting from a sharp one.
    const mp4 = path.join(SITE, `demo.${lang}.mp4`)
    let crf = 20
    for (;;) {
      ffmpeg(['-i', master, '-an', '-c:v', 'libx264', '-preset', 'slower', '-tune', 'animation', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', mp4])
      if ((await size(mp4)) <= MP4_LIMIT || crf >= 34) break
      crf += 2
    }
    const t = await timelineOf(lang)
    const poster = path.join(SITE, `demo.${lang}.jpg`)
    ffmpeg(['-i', master, '-vf', `select=eq(n\\,${posterFrame(t)})`, '-frames:v', '1', '-q:v', '2', poster])
    results.push({ lang, mp4, crf, frames: composition.durationInFrames, size: await size(mp4), poster: await size(poster) })

    if (lang === 'en') {
      // README GIF: same cut, 960 px wide. Flat UI colours need no dithering; fewer
      // colours before fewer frames, and never under 15 fps.
      let gif
      for (const [fps, colors] of [[18, 128], [15, 128], [15, 96], [15, 64]]) {
        ffmpeg([
          '-i', master,
          '-vf', `fps=${fps},scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle`,
          '-loop', '0', GIF,
        ])
        gif = { gif: GIF, fps, colors, size: await size(GIF) }
        if (gif.size <= GIF_LIMIT) break
      }
      results.push(gif)
    }
    if (REVIEW) await review(lang, master, t)
  }

  for (const r of results) {
    if (r.gif) log(`${path.relative(REPO, r.gif)}  ${mb(r.size)}  ${r.fps} fps, ${r.colors} colours`)
    else log(`${path.relative(REPO, r.mp4)}  ${mb(r.size)}  crf ${r.crf}  ${(r.frames / story.fps).toFixed(2)} s  (poster ${(r.poster / 1024).toFixed(0)} KB)`)
  }
  if (results.some((r) => r.size > (r.gif ? GIF_LIMIT : MP4_LIMIT))) throw new Error('an output is over its size limit')
}

// Stills at each beat's hold, frame strips of the fastest moves, a 480p preview.
async function review(lang, master, t) {
  await fs.mkdir(REVIEW, { recursive: true })
  const m = t.markers
  const end = t.frames.length
  const stills = {
    '1-whole-frame': m.beat2 - 6,
    '2-typing-saved': m.saved + 30,
    '3a-selected': m.selected + 20,
    '3b-instruction': posterFrame(t),
    '3c-chip-hover': m.hover + 50,
    '4a-live-update': m.updated + 40,
    '4b-locate': end - 24,
    '5-end-card': end + story.endCardFrames - 20,
  }
  for (const [name, n] of Object.entries(stills)) {
    ffmpeg(['-i', master, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', path.join(REVIEW, `${lang}-${name}.png`)])
  }
  if (lang !== 'en') return
  // six consecutive frames from the middle of each move, 3 x 2, each 640 x 400
  const strips = {
    // the pan to the chat is the longest, fastest camera move; the entrance is the
    // longest pointer glide with the camera still
    'strip-camera-pan': m.pan + Math.round(story.camera.panFrames / 2) - 3,
    'strip-cursor-glide': m.enter + 36,
    'strip-drag-select': m.climaxPush + story.camera.pushFrames + 4 + 3 + 20,
  }
  for (const [name, from] of Object.entries(strips)) {
    ffmpeg([
      '-i', master,
      '-vf', `select=between(n\\,${from}\\,${from + 5}),scale=640:400,tile=3x2:padding=6:color=white`,
      '-frames:v', '1', path.join(REVIEW, `${name}.png`),
    ])
  }
  ffmpeg(['-i', master, '-an', '-vf', 'scale=-2:480', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', path.join(REVIEW, 'preview-480p.mp4')])
}

main().catch((e) => {
  console.error(e?.stack || e?.message || e)
  process.exit(1)
})
