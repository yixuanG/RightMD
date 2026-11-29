# RightMD demo video

The product demo (`site/assets/demo.{en,zh}.mp4` and their posters, which the landing
page plays, and `docs/demo.gif` for the README)
is recorded from the real editor and cut in [Remotion](https://www.remotion.dev).
This folder has its own `package.json`; nothing in it ships in the npm package.

## Rebuild everything

```bash
npm ci                    # repo root
npm ci --prefix demo      # Remotion; its first render downloads a headless Chrome
npm run demo              # = node demo/build.mjs
```

`npm run demo` builds `web/dist`, records the footage for English and Chinese,
renders both cuts, and writes:

| File | What |
|---|---|
| `site/assets/demo.en.mp4`, `demo.zh.mp4` | 1920×1200, 60 fps, H.264 yuv420p, faststart, no audio, ≤ 5 MB |
| `site/assets/demo.en.jpg`, `demo.zh.jpg` | Poster: the instruction typed into the quote popover (Beat 3) |
| `docs/demo.gif` | English cut, 860 px wide, 12 fps, 128 colours, ≤ 6 MB; squeezed with gifsicle `--lossy=30` when it is installed |

Options: `--lang en|zh` (one language), `--skip-record` (re-cut existing footage
after editing the composition), `--review <dir>` (stills at each hold, a contact
sheet at one frame per 0.5 s, 60 fps strips of the pan and the locate, a 480p preview).

Needs Google Chrome (or `CHROME_PATH`) and ffmpeg (or `FFMPEG_PATH`). The recorder
starts its own bridge on a port in 4530–4588 with a temporary `HOME`; it never
touches a running editor on 4517.

## How it is made

1. **Footage** — `record/footage.mjs` loads one page in headless Chrome: a generic
   chat (`record/chat.mjs`, no particular vendor's look) on the left and the real
   editor in an iframe on the right, captured at device scale factor 3 so text stays
   sharp in the 1.6× editor close-ups (the 2.6× chat close-up enlarges it a little). Time is stepped, not real: JavaScript timers,
   `requestAnimationFrame` and `Date` run on a clock the recorder advances 1/60 s per
   frame, and every CSS animation and transition is paused and seeked to the frame's
   time before its screenshot. So motion is smooth at 60 fps whatever a screenshot
   costs. Real mouse and key events drive the editor; the agent's side (taking the
   quote, writing the file, `md_locate`) is played through the bridge API.
   Output: `public/<lang>/frames/*.jpg` and `public/<lang>/timeline.json`.
2. **Edit** — `src/` is the Remotion composition. It lays the camera over the
   footage and draws the pointer, click ripples and keycaps inside the camera layer,
   at the positions and frames the recorder logged, so they scale with the camera.
   Step captions sit outside it and keep their size. The camera follows the
   technique of snapcn's `screen-recording` track (ease to a pose, hold dead still,
   focal point clamped so no edge shows), reimplemented in `src/camera.ts`.
3. **Encode** — `build.mjs` renders a high-quality master per language and encodes
   the shipped files from it with ffmpeg.

## How the beats are defined

The recorder is the director. It runs the story in `record/footage.mjs` top to
bottom and, at each moment the camera cares about, stores a **marker** (a frame
number); at each hold it also picks the camera's **pose** and stores it in
`timeline.json`:

| Beat | Markers | Camera (`cameraTrack` in `src/Demo.tsx`) |
|---|---|---|
| 1 Whole frame, still, then the pointer enters | `beat1`, `enter` | 1.0× |
| 2 Click, type, autosave | `typingPush`, `typed`, `saved`, `typingPull` | push to `poses.typing` (paragraph and the Saved status), pull back to 1.0× while the page scrolls to the checklist |
| 3 Drag, ⌘L, instruction, to the chat | `climaxPush`, `selected`, `popover`, `chip`, `pan`, `hover`, `sent` | push to `poses.climax` (checklist, toolbar, popover) as the pointer travels to it; pan to `poses.chat` (the chip's card and the prompt box) |
| 4 The agent works, the edit lands, locate | `beat4`, `updated`, `locate`, `locatePush`, `settled`, `end` | pull to 1.0× while the pointer scrolls the editor back to the top with the wheel; the edit lands, the reply arrives, `md_locate` scrolls the editor down to the change and flashes it; push to `poses.locate` as that scroll eases out |

**Framing a hold.** `frameHold` in `footage.mjs` reads everything on screen an edge
could cut (each line of text, clipped to its scroll container; bubbles, chips,
cards, the popover, toolbars, block handles, table rows, toasts, the pointer; whole
document blocks as a softer rule) and picks the smallest zoom, inside one panel, at
which no edge cuts any of it, with a little air. So an editor close-up never shows a
sliver of the chat and the chat close-up never shows a sliver of the editor. It warns
when no framing is clean; then change the document or the story, not the camera.

**The camera** (`src/camera.ts`) treats a pose as the rectangle of the stage in view.
Both ends of a move are clamped before anything is interpolated and the rectangle in
between is a straight blend of the two, so a move can't run into a wall halfway
or stall at one before it starts. Size eases in log space (constant perceived zoom
speed). Push and pull: `bezier(0.25, 0.1, 0.25, 1)`; the pan: sine in-out.

Move lengths are in `story.json`, shared by the recorder and the composition. The
waits look at state (the file on disk, the quote queue, element classes, the scroll
tween), not at interface text, and the passages the recorder looks for are listed per
language in `CONTENT.find`. A wheel scroll is real wheel input, one event per frame
(Chrome runs with `--disable-smooth-scrolling`, so the steps are the motion).

The step captions sit bottom centre and rise to clear the editor's toasts when one
would sit under them (the recorder logs each toast's frame and position).

To change the story: edit the steps in `footage.mjs` (`moveTo`, `click`, `type`,
`press`, `wheel`, `hold`, `until`, `mark`, `poseFor`), keep the marker names the
camera track uses or update `cameraTrack`, then run `node demo/build.mjs --review
<dir>` and look at the stills. `node demo/record/footage.mjs --still out.png` grabs one
frame of the layout without recording.
