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
| `site/assets/demo.en.mp4`, `demo.zh.mp4` | 1920×1200, 60 fps, H.264 yuv420p, faststart, no audio, < 7 MB |
| `site/assets/demo.en.jpg`, `demo.zh.jpg` | Poster: the second instruction typed into the quote popover (Beat 3) |
| `docs/demo.gif` | English cut, 860 px wide, 12 fps, 128 colours, ≤ 6 MB; squeezed with gifsicle `--lossy=30` when it is installed |

Options: `--lang en|zh` (one language), `--skip-record` (re-cut existing footage
after editing the composition), `--review <dir>` (stills at every beat, a contact
sheet per language at one frame per 0.5 s, 60 fps strips of the pan and the locates,
480p previews).

Needs Google Chrome (or `CHROME_PATH`) and ffmpeg (or `FFMPEG_PATH`). The recorder
starts its own bridge on a port in 4530–4588 with a temporary `HOME`; it never
touches a running editor on 4517.

## How it is made

1. **Footage** — `record/footage.mjs` loads one page in headless Chrome: a generic
   chat (`record/chat.mjs`, no particular vendor's look) on the left and the real
   editor in an iframe on the right, captured at device scale factor 4 so text stays
   sharp in the 1.6× editor close-ups and the 2.6× chat close-up. Time is stepped, not real: JavaScript timers,
   `requestAnimationFrame` and `Date` run on a clock the recorder advances 1/60 s per
   frame, and every CSS animation and transition is paused and seeked to the frame's
   time before its screenshot. So motion is smooth at 60 fps whatever a screenshot
   costs. Real mouse and key events drive the editor; the agent's side (taking the
   quotes, writing the file, `md_locate`) is played through the bridge API. The
   browser's text caret blinks on the wall clock, so it is hidden in the footage and
   its position is logged each frame instead.
   Output: `public/<lang>/frames/*.jpg` and `public/<lang>/timeline.json`.
2. **Edit** — `src/` is the Remotion composition. It lays the camera over the
   footage and draws the pointer (it sinks a little while pressed), click ripples
   (a quarter of a second) and the text caret (solid while typing, then the usual
   blink) inside the camera layer, at the positions and frames the recorder logged,
   so they scale with the camera. Keycaps and step captions sit outside it, fixed on
   screen; each key goes down and comes up like a key and lights briefly. The camera follows the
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
| 2 Click, type at a person's pace, the unsaved dot, autosave (Saving…, Saved) | `typingPush`, `typed`, `saved`, `typingPull` | push to `poses.typing` (the paragraph and the editor's bar), pull back to 1.0× while the page scrolls to the retry policy |
| 3a First ⌘L: drag over a paragraph, ⌘L, instruction, ↵ | `push1`, `selected1`, `popover1`, `typed1`, `enter1`, `chip1` | push to `poses.sel1` as the pointer travels to it; pull back to 1.0× just after ↵ (`enter1` + 4), so chip 1 is seen landing in the chat while the page scrolls to the checklist |
| 3b Second ⌘L: the checklist, a second instruction | `push2`, `selected2`, `popover2`, `typed2`, `enter2`, `chip2` | push to `poses.sel2` |
| 3c Both chips in the prompt box, one card each, sent as one message | `pan`, `hover1`, `hover2`, `sent` | pan to `poses.chat` (the band with both pills and the prompt box) |
| 4 The agent edits both places, the edits land, two locates | `beat4`, `updated`, `locate1`, `settled1`, `locate2`, `locatePush`, `end` | pull to 1.0× while the reply comes in and the edits land; the first locate scrolls up to the first change and flashes it on the whole frame; the second scrolls to the checklist, and the camera pushes to `poses.locate` as that scroll eases out |

The chat's chips follow the mod (`mod/hooks/register.tsx`): each quote takes the lowest
free number, `Ⓣ Selection 1`, `Ⓣ Selection 2` (`Ⓣ 文字选区 1` …), a chip that arrives
while text is in the box starts a new line, the band shows `Ⓣ 1 Ⓣ 2` with the card of
the pill under the pointer, and the send carries every chip. `md_locate` takes one
passage per call, so the agent calls it once per change.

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
would sit under them (the recorder logs each toast's frame and position). A caption
marked `side` (the last one, while the agent's edits land) steps left instead, over
the chat's empty prompt box, so it never covers the changed text.

To change the story: edit the steps in `footage.mjs` (`moveTo`, `click`, `type`,
`press`, `wheel`, `hold`, `until`, `mark`, `poseFor`), keep the marker names the
camera track uses or update `cameraTrack`, then run `node demo/build.mjs --review
<dir>` and look at the stills. `node demo/record/footage.mjs --still out.png` grabs one
frame of the layout without recording.
