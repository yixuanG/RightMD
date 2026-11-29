// The camera track: a move eases from the pose on screen to its target, then holds
// until the next move starts. A move that starts while another is in flight takes
// over from the pose actually on screen (truncation, never blending). The focal point
// is clamped to what the zoom can hold, so no edge of the footage ever shows.
//
// The technique follows snapcn's `@snapcn/screen-recording` camera track
// (https://github.com/shadcn-labs/snapcn, registry/snap-cn/screen-recording);
// it is written out here rather than installed, with this demo's own easing.
import { Easing, interpolate } from 'remotion'

// `pan`: a symmetric ease for long sideways moves, so the peak speed stays readable.
export type CameraMove = { at: number; duration: number; zoom?: number; x?: number; y?: number; pan?: boolean }
export type Pose = { zoom: number; x: number; y: number }

// Fast in, full stop: a short acceleration, then a long deceleration to rest.
export const CAMERA_EASE = Easing.bezier(0.42, 0, 0.1, 1)
export const PAN_EASE = Easing.bezier(0.6, 0, 0.3, 1)
const REST: Pose = { zoom: 1, x: 0.5, y: 0.5 }
const lerp = (a: number, b: number, p: number) => a + (b - a) * p

const progress = (frame: number, at: number, dur: number, pan = false) =>
  dur <= 0
    ? 1
    : interpolate(frame, [at, at + dur], [0, 1], { easing: pan ? PAN_EASE : CAMERA_EASE, extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })

export function poseAt(frame: number, moves: CameraMove[]): Pose {
  const sorted = [...moves].sort((a, b) => a.at - b.at)
  let on = REST
  let target = REST
  let cur: { from: Pose; to: Pose; at: number; dur: number; pan: boolean } | null = null
  for (const m of sorted) {
    if (m.at > frame) break
    if (cur) {
      const p = progress(m.at, cur.at, cur.dur, cur.pan)
      on = { zoom: lerp(cur.from.zoom, cur.to.zoom, p), x: lerp(cur.from.x, cur.to.x, p), y: lerp(cur.from.y, cur.to.y, p) }
    }
    target = { zoom: m.zoom ?? target.zoom, x: m.x ?? target.x, y: m.y ?? target.y }
    cur = { from: on, to: target, at: m.at, dur: m.duration, pan: !!m.pan }
  }
  if (!cur) return on
  const p = progress(frame, cur.at, cur.dur, cur.pan)
  return { zoom: lerp(cur.from.zoom, cur.to.zoom, p), x: lerp(cur.from.x, cur.to.x, p), y: lerp(cur.from.y, cur.to.y, p) }
}

export function clampFocus(v: number, zoom: number) {
  const lo = 0.5 / zoom
  const hi = 1 - lo
  return lo >= hi ? 0.5 : Math.min(Math.max(v, lo), hi)
}
