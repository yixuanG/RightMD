# RightMD demo video

The product demo (`site-assets/demo.{en,zh}.mp4`, their posters, and `docs/demo.gif`)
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
| `site-assets/demo.en.mp4`, `demo.zh.mp4` | 1920×1200, 60 fps, H.264 yuv420p, faststart, no audio, ≤ 5 MB |
| `site-assets/demo.en.jpg`, `demo.zh.jpg` | Poster: the instruction typed into the quote popover (Beat 3) |
| `docs/demo.gif` | English cut, 960 px wide, ≤ 6 MB (frame rate dropped until it fits) |

Options: `--lang en|zh` (one language), `--skip-record` (re-cut existing footage
after editing the composition), `--review <dir>` (stills at each beat, frame strips
of the fastest moves, a 480p preview).

Needs Google Chrome (or `CHROME_PATH`) and ffmpeg (or `FFMPEG_PATH`). The recorder
starts its own bridge on a port in 4530–4588 with a temporary `HOME`; it never
touches a running editor on 4517.

## How it is made

1. **Footage** — `record/footage.mjs` loads one page in headless Chrome: a generic
   chat (`record/chat.mjs`, no particular vendor's look) on the left and the real
   editor in an iframe on the right, captured at device scale factor 3 so text stays
   sharp at the 1.75× push. Time is stepped, not real: JavaScript timers,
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
number) and a **rect** (stage pixels, 1280×800) in `timeline.json`:

| Beat | Markers | Camera (`cameraTrack` in `src/Demo.tsx`) |
|---|---|---|
| 1 Whole frame, pointer enters | `beat1`, `enter` | 1.0× |
| 2 Click, type, autosave | `typingPush`, `typed`, `saved`, `typingPull` | push to `typingZoom` on `rects.typing` (paragraph + status), pull back to 1.0× |
| 3 Drag, ⌘L, instruction, to the chat | `climaxPush`, `selected`, `popover`, `chip`, `pan`, `hover`, `sent` | push to `climaxZoom` on `rects.climax` (checklist + popover), pan (symmetric ease) to `rects.chat` (band, card, prompt box) |
| 4 Live update, locate | `beat4`, `updated`, `locatePush`, `locate`, `end` | pull to `replyZoom` (anchored left, so the chat stays whole), push to `locateZoom` on `rects.rollback` |

Zoom levels and move lengths are in `story.json`, shared by the recorder (which
waits for a push to land before typing) and the composition. Because markers and
rects are measured from the live page, a re-record after a UI change reframes
itself; what can break is a selector or a wait in `footage.mjs`. The waits look at
state (the file on disk, the quote queue, element classes), not at interface text.

To change the story: edit the steps in `footage.mjs` (`moveTo`, `click`, `type`,
`press`, `hold`, `until`, `mark`), keep the marker names the camera track uses or
update `cameraTrack`, then run `node demo/build.mjs --review <dir>` and look at the
stills. `node demo/record/footage.mjs --still out.png` grabs one frame of the
layout without recording.
