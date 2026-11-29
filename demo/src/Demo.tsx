import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame } from 'remotion'
import story from '../story.json'
import { clampFocus, poseAt, type CameraMove } from './camera'

type Rect = { x: number; y: number; w: number; h: number }
export type Timeline = {
  lang: 'en' | 'zh'
  fps: number
  stage: { width: number; height: number; chatWidth: number }
  frames: number[]
  cursor: ([number, number, number] | null)[]
  clicks: { f: number; x: number; y: number; drag?: boolean }[]
  keys: { f: number; caps: string[] }[]
  captions: { f: number; n: number }[]
  markers: Record<string, number>
  rects: Record<'typing' | 'climax' | 'chat' | 'rollback', Rect>
}
export type DemoProps = { lang: 'en' | 'zh'; timeline: Timeline | null }

// The four step captions and the end card, as the GIF had them.
const CAPTIONS = {
  en: [
    'Edit Markdown by hand, it autosaves',
    'Select, ⌘L, one instruction for the agent',
    "The agent's edit shows up live",
    'Jump back to what changed',
  ],
  zh: ['所见即所得，直接改，自动保存', '选中按 ⌘L，写一句要求交给 Agent', 'Agent 的改动实时同步', '改完自动跳回高亮'],
}
const END_CARD = {
  en: ['RightMD', 'Point straight. Edit straight.'],
  zh: ['直改 · RightMD', '用户直给，AI 直改'],
}
const INSTALL = 'npx rightmd install'
const REPO_URL = 'github.com/yixuanG/RightMD'

const W = story.output.width
const H = story.output.height
const S = W / story.stage.width // output px per stage px at zoom 1
const ACCENT = '#c4552f'
const FONT = "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif"

const center = (r: Rect) => ({ x: (r.x + r.w / 2) / story.stage.width, y: (r.y + r.h / 2) / story.stage.height })

export function cameraTrack(t: Timeline): CameraMove[] {
  const m = t.markers
  const c = story.camera
  return [
    { at: m.typingPush, duration: c.pushFrames, zoom: c.typingZoom, ...center(t.rects.typing) },
    { at: m.typingPull, duration: c.pullFrames, zoom: 1, x: 0.5, y: 0.5 },
    { at: m.climaxPush, duration: c.pushFrames, zoom: c.climaxZoom, ...center(t.rects.climax) },
    { at: m.pan, duration: c.panFrames, pan: true, ...center(t.rects.chat) },
    // anchored left: the chat stays whole, only the far right of the editor crops
    { at: m.beat4, duration: c.pullFrames, zoom: c.replyZoom, x: 0, y: 0.5 },
    { at: m.locatePush, duration: c.pushFrames, zoom: c.locateZoom, ...center(t.rects.rollback) },
  ]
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
  // the press: a soft dip while the button is down
  let down = 0
  for (let k = -2; k <= 2; k++) down += t.cursor[frame + k]?.[2] ?? 0
  const dip = 1 - 0.16 * (down / 5)
  return (
    <div style={{ position: 'absolute', left: at[0] * S, top: at[1] * S, transformOrigin: '0 0', transform: `scale(${S * 1.08 * dip})` }}>
      <div style={{ position: 'absolute', left: -1, top: -1 }}>
        <Arrow />
      </div>
    </div>
  )
}

function Ripples({ t, frame }: { t: Timeline; frame: number }) {
  return (
    <>
      {t.clicks.map((c) => {
        const age = frame - c.f
        if (age < 0 || age > 26) return null
        const p = Easing.out(Easing.cubic)(age / 26)
        const r = (5 + 22 * p) * S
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
              border: `${2.4 * S * (1 - 0.5 * p)}px solid ${ACCENT}`,
              background: `rgba(196, 85, 47, ${0.16 * (1 - p)})`,
              opacity: 1 - p,
            }}
          />
        )
      })}
    </>
  )
}

// Keycaps pop in the lower right of the view the camera holds when the key is pressed,
// clear of the popover and its buttons.
function Keycaps({ t, frame, moves }: { t: Timeline; frame: number; moves: CameraMove[] }) {
  return (
    <>
      {t.keys.map((k) => {
        const age = frame - k.f
        const life = k.caps.length > 1 ? 66 : 44
        if (age < 0 || age > life) return null
        const pose = poseAt(k.f, moves)
        const fx = clampFocus(pose.x, pose.zoom) * story.stage.width
        const fy = clampFocus(pose.y, pose.zoom) * story.stage.height
        const viewW = story.stage.width / pose.zoom
        const viewH = story.stage.height / pose.zoom
        const pop = interpolate(age, [0, 7, 11], [0.6, 1.08, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.quad) })
        const fade = interpolate(age, [0, 4, life - 10, life], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
        return (
          <div
            key={k.f}
            style={{
              position: 'absolute',
              left: (fx + viewW * 0.3) * S,
              top: (fy + viewH * 0.22) * S,
              transform: `translate(-50%, -50%) scale(${pop})`,
              opacity: fade,
              display: 'flex',
              gap: 5 * S,
              padding: 6 * S,
              borderRadius: 12 * S,
              background: 'rgba(31, 30, 29, 0.82)',
              boxShadow: `0 ${4 * S}px ${16 * S}px rgba(0,0,0,0.2)`,
            }}
          >
            {k.caps.map((c) => (
              <div
                key={c}
                style={{
                  minWidth: 30 * S,
                  height: 30 * S,
                  padding: `0 ${7 * S}px`,
                  borderRadius: 7 * S,
                  background: 'linear-gradient(#ffffff, #efede8)',
                  boxShadow: `inset 0 -${2 * S}px 0 rgba(0,0,0,0.12)`,
                  color: '#1f1e1d',
                  font: `600 ${16 * S}px/${30 * S}px ${FONT}`,
                  textAlign: 'center',
                }}
              >
                {c}
              </div>
            ))}
          </div>
        )
      })}
    </>
  )
}

function Caption({ t, frame, lang }: { t: Timeline; frame: number; lang: 'en' | 'zh' }) {
  const cur = [...t.captions].reverse().find((c) => c.f <= frame)
  if (!cur) return null
  const age = frame - cur.f
  const inP = interpolate(age, [0, 12], [0, 1], { extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const end = t.frames.length
  const out = interpolate(frame, [end - 12, end], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  return (
    <div
      style={{
        position: 'absolute',
        right: 36,
        bottom: 34,
        display: 'flex',
        alignItems: 'center',
        gap: 13,
        padding: '10px 22px 10px 11px',
        borderRadius: 999,
        background: 'rgba(31, 30, 29, 0.9)',
        color: '#fff',
        font: `500 22px/1.2 ${FONT}`,
        letterSpacing: '-0.01em',
        boxShadow: '0 8px 28px rgba(31,30,29,0.22)',
        opacity: inP * out,
        transform: `translateY(${(1 - inP) * 10}px)`,
      }}
    >
      <span
        style={{
          width: 31,
          height: 31,
          borderRadius: '50%',
          background: ACCENT,
          display: 'grid',
          placeItems: 'center',
          fontSize: 17,
          fontWeight: 650,
        }}
      >
        {cur.n}
      </span>
      <span>{CAPTIONS[lang][cur.n - 1]}</span>
    </div>
  )
}

function EndCard({ lang, age }: { lang: 'en' | 'zh'; age: number }) {
  const [name, line] = END_CARD[lang]
  const a = (d: number) => interpolate(age, [d, d + 16], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) })
  const item = (d: number) => ({ opacity: a(d), transform: `translateY(${(1 - a(d)) * 14}px)` })
  return (
    <AbsoluteFill style={{ background: '#faf9f5', color: '#1f1e1d', fontFamily: FONT, display: 'grid', placeContent: 'center', textAlign: 'center', gap: 22 }}>
      <div style={{ fontSize: 92, fontWeight: 650, letterSpacing: '-0.03em', ...item(4) }}>{name}</div>
      <div style={{ fontSize: 34, color: '#5e5c57', ...item(10) }}>{line}</div>
      <div style={{ marginTop: 26, ...item(18) }}>
        <span style={{ font: `500 30px ui-monospace, 'SF Mono', Menlo, monospace`, background: '#efece4', border: '1px solid rgba(31,30,29,0.1)', borderRadius: 12, padding: '14px 26px' }}>
          <span style={{ color: ACCENT }}>$</span> {INSTALL}
        </span>
      </div>
      <div style={{ marginTop: 18, fontSize: 24, color: '#7a7770', ...item(24) }}>{REPO_URL}</div>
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
  const fadeOut = interpolate(endAge, [-14, 0], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })

  return (
    <AbsoluteFill style={{ background: '#faf9f5' }}>
      {endAge < 0 ? (
        <AbsoluteFill style={{ opacity: fadeOut }}>
          <div style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, transformOrigin: '0 0', transform: `translate(${tx}px, ${ty}px) scale(${pose.zoom})` }}>
            <Img src={staticFile(`${lang}/frames/${file}.jpg`)} style={{ position: 'absolute', inset: 0, width: W, height: H }} />
            <Ripples t={t} frame={ff} />
            <Keycaps t={t} frame={ff} moves={moves} />
            <Cursor t={t} frame={ff} />
          </div>
          <Caption t={t} frame={frame} lang={lang} />
        </AbsoluteFill>
      ) : null}
      {endAge >= -14 ? (
        <AbsoluteFill style={{ opacity: interpolate(endAge, [-14, 0], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>
          <EndCard lang={lang} age={endAge} />
        </AbsoluteFill>
      ) : null}
    </AbsoluteFill>
  )
}
