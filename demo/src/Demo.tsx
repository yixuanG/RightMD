import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from 'remotion'
import story from '../story.json'
import { clampFocus, poseAt, type CameraMove, type Pose } from './camera'

type Rect = { x: number; y: number; w: number; h: number }
type PoseName = 'typing' | 'sel1' | 'sel2' | 'chat' | 'locate'
export type Timeline = {
  lang: 'en' | 'zh'
  fps: number
  stage: { width: number; height: number; chatWidth: number }
  frames: number[]
  cursor: ([number, number, number] | null)[]
  clicks: { f: number; x: number; y: number; drag?: boolean }[]
  keys: { f: number; caps: string[] }[]
  captions: { f: number; n: number; side?: boolean }[]
  markers: Record<string, number>
  poses: Record<PoseName, Pose>
  toasts: [number, number, number, number, number][]
  caret: ([number, number, number] | null)[]
  caretColor: string
  rects: Record<string, Rect>
}
export type DemoProps = { lang: 'en' | 'zh'; timeline: Timeline | null }

// The step captions, one per beat.
const CAPTIONS = {
  en: [
    'Type right in the document. It saves itself.',
    'Select a passage, press ⌘L, say what to change',
    'Select another one. Your changes batch up.',
    'Both go to the agent in one message',
    'The agent edits both and shows you each one',
  ],
  zh: ['直接在文档里改，自动保存', '选中一段，按 ⌘L，写一句要求', '再选一段，改动先攒着', '两处要求，一条消息发出', 'Agent 两处都改好，逐一跳过去高亮'],
}

const W = story.output.width
const H = story.output.height
const S = W / story.stage.width // output px per stage px at zoom 1
// the site's accent (site/assets/site.css --accent)
const ACCENT = '#a64324'
const ACCENT_RGB = '166, 67, 36'
const INK = '#1f1e1d'
const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', 'PingFang SC', sans-serif"
const SERIF = "'Iowan Old Style', Charter, 'Palatino Linotype', Palatino, Georgia, serif"
const SERIF_ZH = "'Songti SC', 'Noto Serif CJK SC', 'Source Han Serif SC', STSong, serif"
const MONO = "'SF Mono', ui-monospace, Menlo, monospace"

const FULL: Pose = { zoom: 1, x: 0.5, y: 0.5 }
const pose = (p: Pose) => ({ zoom: p.zoom, x: p.x, y: p.y })

// Every hold's pose is picked by the recorder (frameHold in record/footage.mjs): the
// one panel in view, no edge cutting a line of text or a box.
export function cameraTrack(t: Timeline): CameraMove[] {
  const m = t.markers
  const c = story.camera
  return [
    { at: m.typingPush, duration: c.pushFrames, ...pose(t.poses.typing) },
    { at: m.typingPull, duration: c.pullFrames, ...FULL },
    { at: m.push1, duration: c.pushFrames, ...pose(t.poses.sel1) },
    // out as the first quote goes to the chat, so its chip is seen landing
    { at: m.enter1 + 4, duration: c.pullFrames, ...FULL },
    { at: m.push2, duration: c.pushFrames, ...pose(t.poses.sel2) },
    { at: m.pan, duration: c.panFrames, pan: true, ...pose(t.poses.chat) },
    // the longest zoom (2.6x to 1x): longer, so its centre moves no faster than the pan
    { at: m.beat4, duration: c.replyPullFrames, ...FULL },
    // the first locate plays on the whole frame; in on the second as its scroll eases out
    { at: m.locatePush, duration: c.pushFrames, ...pose(t.poses.locate) },
  ]
}

// Press and release, eased the same way everywhere (the pointer, the keycaps): the
// value runs toward 1 while held and back to 0 after, a fast ease-out going down
// (about 90 ms) and a slower one coming up (about 160 ms).
function pressCurve(held: (f: number) => boolean, frame: number, down = 0.36, up = 0.22) {
  let v = 0
  for (let f = frame - 40; f <= frame; f++) v += ((held(f) ? 1 : 0) - v) * (held(f) ? down : up)
  return v
}

// macOS-style arrow, tip at (1, 1) of its box.
const Arrow = () => (
  <svg width={17} height={25} viewBox="0 0 17 25" style={{ overflow: 'visible', display: 'block' }}>
    <defs>
      <filter id="cs" x="-50%" y="-50%" width="200%" height="200%">
        <feDropShadow dx="0" dy="0.8" stdDeviation="0.9" floodColor="#000" floodOpacity="0.35" />
      </filter>
    </defs>
    <path
      d="M1 1 L1 18.6 L5.3 14.6 L8.3 21.6 L11.2 20.3 L8.3 13.6 L14.1 13.6 Z"
      fill="#111"
      stroke="#fff"
      strokeWidth={1.4}
      strokeLinejoin="round"
      filter="url(#cs)"
    />
  </svg>
)

function Cursor({ t, frame }: { t: Timeline; frame: number }) {
  const at = t.cursor[Math.min(frame, t.cursor.length - 1)]
  if (!at) return null
  // the press: the arrow sinks a little while the button is down, from its tip
  const press = pressCurve((f) => (t.cursor[f]?.[2] ?? 0) === 1, frame)
  return (
    <div style={{ position: 'absolute', left: at[0] * S, top: at[1] * S, transformOrigin: '0 0', transform: `scale(${S * 1.08 * (1 - 0.14 * press)})` }}>
      <div style={{ position: 'absolute', left: -1, top: -1 }}>
        <Arrow />
      </div>
    </div>
  )
}

// One ring a click, out from the tip and gone in a quarter of a second.
const RIPPLE = 15
function Ripples({ t, frame }: { t: Timeline; frame: number }) {
  return (
    <>
      {t.clicks.map((c) => {
        const age = frame - c.f
        if (age < 0 || age > RIPPLE) return null
        const p = Easing.out(Easing.cubic)(age / RIPPLE)
        const r = (4 + 15 * p) * S
        return (
          <div
            key={c.f}
            style={{
              position: 'absolute',
              left: c.x * S - r,
              top: c.y * S - r,
              width: r * 2,
              height: r * 2,
              borderRadius: '50%',
              border: `${1.6 * S}px solid rgba(${ACCENT_RGB}, ${0.6 * (1 - p)})`,
              background: `rgba(${ACCENT_RGB}, ${0.12 * (1 - p)})`,
            }}
          />
        )
      })}
    </>
  )
}

// The editor's text caret, where the recorder found it each frame (the browser's own is
// hidden in the footage: it blinks on the wall clock). Solid while it moves and for half a
// second after, then the usual blink, with soft edges.
function Caret({ t, frame }: { t: Timeline; frame: number }) {
  const c = t.caret?.[frame]
  if (!c) return null
  let still = 0
  for (; still < 900 && frame - still - 1 >= 0; still++) {
    const p = t.caret[frame - still - 1]
    if (!p || Math.abs(p[0] - c[0]) > 0.3 || Math.abs(p[1] - c[1]) > 0.3) break
  }
  let o = 1
  if (still > 30) {
    const ph = (still - 30) % 64
    const e = Easing.inOut(Easing.quad)
    o = ph < 32 ? 1 - e(Math.min(1, ph / 6)) : e(Math.min(1, (ph - 32) / 6))
  }
  const w = 1.5
  return (
    <div
      style={{
        position: 'absolute',
        left: (c[0] - w / 2) * S,
        top: c[1] * S,
        width: w * S,
        height: c[2] * S,
        borderRadius: (w / 2) * S,
        background: t.caretColor || INK,
        opacity: o,
      }}
    />
  )
}

// Keycaps sit in a fixed spot on the screen, low on the right, clear of the popover;
// they do not ride the camera. Each key goes down and comes back up like a key: the cap
// sinks, its edge flattens, and it lights for a moment. In a chord the modifier goes
// down first and comes up last. The recorder logs the frame the key went down.
const KEY_IN = 10 // frames: the caps appear before the press
function Keycaps({ t, frame }: { t: Timeline; frame: number }) {
  return (
    <>
      {t.keys.map((k) => {
        const age = frame - k.f
        const chord = k.caps.length > 1
        const life = chord ? 52 : 30
        if (age < -KEY_IN || age > life) return null
        const appear = interpolate(age, [-KEY_IN, -KEY_IN + 8], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
        const fade = interpolate(age, [life - 10, life], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.in(Easing.quad) })
        // each cap's own down and up, relative to the press
        const span = (i: number): [number, number] => (chord ? (i === 0 ? [-5, 12] : [0, 9]) : [0, 9])
        return (
          <div
            key={k.f}
            style={{
              position: 'absolute',
              left: W * 0.79,
              top: H * 0.72,
              transform: `translate(-50%, calc(-50% + ${(1 - appear) * 10}px))`,
              opacity: appear * fade,
              display: 'flex',
              gap: 9,
              padding: 10,
              borderRadius: 20,
              background: 'rgba(31, 30, 29, 0.84)',
              boxShadow: '0 8px 26px rgba(0,0,0,0.22)',
            }}
          >
            {k.caps.map((c, i) => {
              const [d, u] = span(i)
              const held = (f: number) => f - k.f >= d && f - k.f < u
              const press = pressCurve(held, frame)
              const glow = pressCurve(held, frame, 0.36, 0.13)
              return (
                <div
                  key={c}
                  style={{
                    minWidth: 62,
                    height: 62,
                    padding: '0 14px',
                    boxSizing: 'border-box',
                    borderRadius: 12,
                    background: `linear-gradient(rgb(255,255,255), rgb(${239 - 10 * glow}, ${237 - 16 * glow}, ${232 - 20 * glow}))`,
                    boxShadow: `inset 0 -${4 * (1 - press)}px 0 rgba(0,0,0,0.14), 0 0 0 ${2.5 * glow}px rgba(${ACCENT_RGB}, ${0.75 * glow})`,
                    transform: `translateY(${3.5 * press}px)`,
                    color: INK,
                    font: `600 32px/62px ${FONT}`,
                    textAlign: 'center',
                  }}
                >
                  {c}
                </div>
              )
            })}
          </div>
        )
      })}
    </>
  )
}

// The editor's toasts sit at the bottom centre of the editor, where a caption can meet
// them. A caption clears one by rising above it or, when it is marked `side`, by
// stepping left onto the middle of the chat column (or further, if the toast reaches
// that far), so it stays off the editor and off the line between the panels.
const CAPTION_GAP = 56
// The caption's width, near enough: the number disc and padding, then the text.
const captionWidth = (lang: 'en' | 'zh', text: string) =>
  94 + [...text].reduce((w, ch) => w + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 27.5 : lang === 'zh' ? 14 : 14.4), 0)
function toastShift(t: Timeline, frame: number, moves: CameraMove[], width: number) {
  const p = poseAt(frame, moves)
  const s = 1 / p.zoom
  const l = clampFocus(p.x, p.zoom) - s / 2
  const top = clampFocus(p.y, p.zoom) - s / 2
  let shift = 0
  for (const [f, x, y] of t.toasts) {
    if (f !== frame) continue
    const sx0 = ((x / story.stage.width - l) / s) * W
    const sy = ((y / story.stage.height - top) / s) * H
    if (sy > H || sy < H - 170) continue
    const chatMid = ((story.stage.chatWidth / 2 / story.stage.width - l) / s) * W
    shift = Math.max(shift, W / 2 - chatMid, W / 2 + width / 2 - (sx0 - CAPTION_GAP))
  }
  return shift
}
// How far the caption must rise on a frame to clear the editor's toasts: 0 when none is
// near it.
function toastLift(t: Timeline, frame: number, moves: CameraMove[]) {
  const p = poseAt(frame, moves)
  const s = 1 / p.zoom
  const l = clampFocus(p.x, p.zoom) - s / 2
  const top = clampFocus(p.y, p.zoom) - s / 2
  let lift = 0
  for (const [f, x, y, w] of t.toasts) {
    if (f !== frame) continue
    const sx0 = ((x / story.stage.width - l) / s) * W
    const sx1 = (((x + w) / story.stage.width - l) / s) * W
    const sy = ((y / story.stage.height - top) / s) * H
    if (sx1 < W / 2 - 520 || sx0 > W / 2 + 520 || sy > H || sy < H - 170) continue
    lift = Math.max(lift, H - sy + 24 - CAPTION_BOTTOM)
  }
  return lift
}

const CAPTION_BOTTOM = 34

function Caption({ t, frame, lang, moves }: { t: Timeline; frame: number; lang: 'en' | 'zh'; moves: CameraMove[] }) {
  const cur = [...t.captions].reverse().find((c) => c.f <= frame)
  if (!cur) return null
  const age = frame - cur.f
  const inP = interpolate(age, [0, 12], [0, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const end = t.frames.length
  const out = interpolate(frame, [end - story.crossfadeFrames, end], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  const text = CAPTIONS[lang][cur.n - 1]
  const width = captionWidth(lang, text)
  // move early and come back late around each toast, a smooth ramp either way
  const clear = (g: number) => (cur.side ? toastShift(t, g, moves, width) : toastLift(t, g, moves))
  let away = 0
  for (let k = -10; k <= 10; k++) {
    let peak = 0
    for (let j = -20; j <= 20; j++) {
      const g = frame + k + j
      if (g >= cur.f && g < end) peak = Math.max(peak, clear(g))
    }
    away += peak / 21
  }
  const lift = cur.side ? 0 : away
  const shift = cur.side ? away : 0
  const zh = lang === 'zh'
  return (
    <div
      style={{
        position: 'absolute',
        left: W / 2 - shift,
        bottom: CAPTION_BOTTOM + lift,
        display: 'flex',
        alignItems: 'center',
        gap: 15,
        padding: '12px 28px 12px 13px',
        borderRadius: 999,
        background: 'rgba(31, 30, 29, 0.9)',
        color: '#fff',
        font: `500 ${zh ? 27 : 28}px/1.25 ${FONT}`,
        letterSpacing: zh ? '0.01em' : '-0.005em',
        whiteSpace: 'nowrap',
        boxShadow: '0 10px 28px rgba(31,30,29,0.20)',
        opacity: inP * out,
        transform: `translate(-50%, ${(1 - inP) * 10}px)`,
      }}
    >
      <span
        style={{
          width: 38,
          height: 38,
          flex: 'none',
          borderRadius: '50%',
          background: ACCENT,
          display: 'grid',
          placeItems: 'center',
          fontSize: 20,
          fontWeight: 650,
          letterSpacing: 0,
        }}
      >
        {cur.n}
      </span>
      <span>{text}</span>
    </div>
  )
}

// The product mark, black on the light card (the site's header logo; the launch kit's
// icons/final-light.svg).
const MARK_PATH =
  'M2 5.28L51.38 5.28L50.43 13.63L56.14 13.32L46.89 53.4L46.89 9.54L26.8 16.96L26.8 58.72L2 58.72ZM46.89 53.87L46.89 58.72L28.37 58.72ZM57.15 17.83L62 17.61L62 18.28L48.74 52.56L48.24 52.56ZM61.52 30.72L62 30.72L62 38.82L49.75 53.12L49.42 52.98Q54.57 41.49 61.52 30.72ZM61.44 45.35L62 45.35L62 47.09L52.33 53.26L52.05 53.03Q56.4 49.05 61.44 45.35ZM61.3 50.59L62 50.59L62 51.52L56.11 53.48L55.92 53.26ZM62 54.24L62 58.72L47.57 58.72Z'
const Mark = ({ size }: { size: number }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" style={{ display: 'block' }}>
    <path fill="#000000" d={MARK_PATH} />
  </svg>
)

// The live site's headline and install order (site/index.html, site/zh/index.html):
// the prompt for the agent first, the terminal command second.
const END = {
  en: { ask: 'Ask your agent:', prompt: 'Install RightMD for me', or: 'or run' },
  zh: { ask: '对 Agent 说：', prompt: '帮我安装 RightMD', or: '或者运行' },
}
const INSTALL = 'npx rightmd install'
const SITE = 'yixuang.github.io/RightMD'

function Headline({ lang }: { lang: 'en' | 'zh' }) {
  if (lang === 'zh') {
    // .hero h1 .l1 and strong in site.css: 直改 heavier, in the accent, a touch larger
    return (
      <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.36em', fontSize: 132, fontWeight: 500, lineHeight: 1.15, whiteSpace: 'nowrap', color: INK }}>
        <span>用户直给</span>
        <span>
          AI
          <strong style={{ fontWeight: 900, color: ACCENT, WebkitTextStroke: '0.028em currentColor', paintOrder: 'stroke fill', marginLeft: '0.04em', fontSize: '1.06em' }}>直改</strong>
        </span>
      </div>
    )
  }
  // .hero h1 and h1 em in site.css: the sans at 650, "right" in the serif italic accent
  return (
    <div style={{ fontSize: 120, fontWeight: 650, lineHeight: 1.08, letterSpacing: '-0.02em', color: INK, textAlign: 'center' }}>
      <div>
        Point{' '}
        <em style={{ fontFamily: SERIF, fontStyle: 'italic', fontWeight: 500, color: ACCENT, fontSize: '1.24em', lineHeight: 0.8, letterSpacing: '-0.01em', paddingRight: '0.04em' }}>right</em> at
      </div>
      <div>what needs fixing</div>
    </div>
  )
}

function EndCard({ lang, age }: { lang: 'en' | 'zh'; age: number }) {
  const zh = lang === 'zh'
  const L = END[lang]
  const a = (d: number) => interpolate(age, [d, d + 18], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const item = (d: number) => ({ opacity: a(d), transform: `translateY(${(1 - a(d)) * 16}px)` })
  return (
    <AbsoluteFill style={{ background: '#faf9f5', color: INK, fontFamily: FONT, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 22, ...item(-6) }}>
        <Mark size={76} />
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, fontSize: 66, fontWeight: 650, letterSpacing: zh ? 0 : '-0.015em', lineHeight: 1 }}>
          {zh ? (
            <>
              直改<span style={{ fontSize: 46, fontWeight: 500, color: '#6e6a62', letterSpacing: '-0.01em' }}>RightMD</span>
            </>
          ) : (
            'RightMD'
          )}
        </div>
      </div>
      <div style={{ marginTop: zh ? 64 : 54, ...item(0) }}>
        <Headline lang={lang} />
      </div>
      <div style={{ marginTop: zh ? 76 : 70, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 22, ...item(10) }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            gap: zh ? 2 : 18,
            fontSize: 46,
            lineHeight: 1.2,
            background: '#fffefb',
            border: '1.5px solid rgba(31,30,29,0.2)',
            borderRadius: 22,
            padding: '24px 40px',
            boxShadow: '0 1px 2px rgba(24,22,18,0.05), 0 18px 48px -18px rgba(24,22,18,0.22)',
          }}
        >
          <span style={{ color: '#57544e', fontWeight: 500 }}>{L.ask}</span>
          <span style={{ fontWeight: 650 }}>{zh ? L.prompt : `“${L.prompt}”`}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, fontSize: 36, color: '#57544e' }}>
          <span>{L.or}</span>
          <span style={{ font: `500 36px ${MONO}`, color: INK }}>
            <span style={{ color: '#6e6a62', marginRight: '0.5em' }}>$</span>
            {INSTALL}
          </span>
        </div>
      </div>
      <div style={{ marginTop: 52, fontSize: 34, fontWeight: 500, color: '#57544e', letterSpacing: '-0.005em', ...item(18) }}>{SITE}</div>
    </AbsoluteFill>
  )
}

export const Demo = ({ lang, timeline: t }: DemoProps) => {
  const frame = useCurrentFrame()
  if (!t) return null
  const n = t.frames.length
  const moves = cameraTrack(t)
  const ff = Math.min(frame, n - 1)
  const pose = poseAt(ff, moves)
  const fx = clampFocus(pose.x, pose.zoom)
  const fy = clampFocus(pose.y, pose.zoom)
  const tx = (0.5 - fx * pose.zoom) * W
  const ty = (0.5 - fy * pose.zoom) * H
  const file = String(t.frames[ff]).padStart(5, '0')
  const endAge = frame - n
  const X = story.crossfadeFrames
  const mix = interpolate(endAge, [-X, 0], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.quad) })

  return (
    <AbsoluteFill style={{ background: '#faf9f5' }}>
      {endAge < 0 ? (
        <AbsoluteFill style={{ opacity: 1 - mix }}>
          <div style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${pose.zoom})` }}>
            <Img src={staticFile(`${lang}/frames/${file}.jpg`)} style={{ position: 'absolute', inset: 0, width: W, height: H }} />
            <Caret t={t} frame={ff} />
            <Ripples t={t} frame={ff} />
            <Cursor t={t} frame={ff} />
          </div>
          <Keycaps t={t} frame={ff} />
          <Caption t={t} frame={frame} lang={lang} moves={moves} />
        </AbsoluteFill>
      ) : null}
      {endAge >= -X ? (
        <AbsoluteFill style={{ opacity: mix }}>
          <EndCard lang={lang} age={endAge + X} />
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  )
}
