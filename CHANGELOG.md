# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.6] - 2026-12-28

### Added

- Smart local document & file link preview bar (`web/src/links.js`, `server/link-target.mjs`) for both standalone RightMD and the T3 Code extension:
  - Click the link label in the hover/click popover (or `⌘`/`Ctrl`+Click directly on any link in the editor, or plain-click in read-only mode) to open relative, encoded, `file://`, and repo-root-relative Markdown documents right inside RightMD — jumping straight to `#heading` or `#L12` / `:12` anchors (including headings inside collapsed toggles). Directory links open the folder, non-Markdown workspace files open in T3 Code's viewer (or reveal in the file manager in standalone), and missing targets show a clear notice.
  - Copy button now copies the resolved **full absolute filesystem path** for local file/folder links (with clipboard fallback, green checkmark feedback, and toast), and keeps copying the URL for `http(s)` / `mailto` links.
  - Added a **Reveal in Finder / Show in Explorer / Open containing folder** button (`POST /api/reveal` and T3 server `revealPath` RPC) that highlights the file (never executing scripts or macOS `.app` bundles) and falls back to opening the parent folder if the file has not been created yet.
  - Hovering or clicking a link now shows the preview bar even when the editor is not yet focused, while keeping Milkdown's Edit and Remove link controls intact (and hiding them in read-only mode).

## [0.4.5] - 2026-12-26

### Added

- Collapsible toggles: `<details>` / `<summary>` blocks now open as real, editable toggles in standalone RightMD and the T3 Code extension (`web/src/details.js`, `web/src/details-markdown.js`) instead of literal HTML, in every common layout, nested, and inside quotes and list items. Unclosed tags and tags in code stay as they are.
- Insert one with `/toggle`, or turn any block into one (and back) from the left block handle. In a summary, `Enter` moves on to the body and `Backspace` at the start takes the toggle apart; `⌘Enter` leaves it.
- Opening and closing a toggle never changes the file, and what is open stays open across edits by you or an agent. `<details open>` starts open. Locating a passage, find, and the outline open the toggle that hides it.
- Editing inside a toggle rewrites only the block that changed, also when the toggle sits in a list or a quote. Quotes from a toggle and `lines` lookups name the exact lines in it.

### Fixed

- Locating a passage in a table scrolls to it again.
- Editing an indented code block or list no longer changes how the rest of it is indented, and two lists in a row stay two lists when a file is written out whole.

## [0.4.4] - 2026-12-25

### Added

- Added session-only, proportional Markdown table column drag-resizing in both standalone RightMD and the T3 Code Extensions plugin (`web/src/table-widths.js`): drag any internal column divider below the `+` add-column button to redistribute widths between adjacent columns while keeping total table width at 100%, press `Esc` mid-drag to cancel, or double-click an internal divider to reset the table to equal widths.
- Preserves untouched tables at their default equal-width layout without mutating ProseMirror document state, undo history, dirty state, or `.md` source bytes; resets automatically on file switch or reload while surviving typing, `locate()` flash highlights, row/column drag-and-drop, column add/delete with `⌘Z` undo, and live external AI edits (`replaceAll`).
- Added narrow-column overflow protection for long URLs, inline code, images, and inline KaTeX / MathML formulas (`span[data-type="math_inline"]`).

## [0.4.3] - 2026-12-11

### Fixed

- Fixed multi-quote "Add to chat" ordering in T3 Code Extensions: staging multiple quotes with notes now appends each citation chip paired with its own note on a separate line (`insertAtCaret: false` with clean newline separation) instead of inserting subsequent chips at a stale TipTap cursor right after the first chip and scrambling chips and notes together.

## [0.4.2] - 2026-12-11

### Changed

- Moved block-type switching (Text, Heading 1–4, Bulleted list, Numbered list, To-do list, Code, Quote) out of the text-selection toolbar onto a Notion-style vertical menu triggered by clicking the left 6-dot block handle (`⠿`), keeping the selection toolbar inline-focused (#35).

### Fixed

- Fixed `<br>` / `<br/>` / `<br />` rendering inside GFM table cells and headers so line breaks render visually instead of as literal `<br>` text spans, and serialize cleanly back to `<br>` (preserving trailing and consecutive `<br>` tags across edits and re-padding).
- Added WYSIWYG line-break shortcuts inside table cells and headers (`Shift+Enter` and `⌥Enter` / `Alt+Enter`) while keeping cross-cell selections and non-table shortcuts safe.
- Fixed locate/quote matching across `<br>` line breaks inside table cells without breaking literal `` `<br>` `` lookups in paragraphs, tables, or code blocks.

## [0.4.1] - 2026-12-09

### Added

- Clicking a RightMD citation chip (plain click or `⌥`-click) in the main chat or a side chat now jumps to and flashes the quoted passage with a 3-pulse blinking locate highlight.

### Fixed

- Fixed side-chat quote routing in T3 Code Extensions: `.md` files opened from a composable side chat now stage and send `⌘L` quotes, mount `Ⓣ` chip bars, handle `/md` slash commands, and resolve cross-worktree file paths strictly against that side chat instead of leaking into or submitting the main conversation.
- Retained side-chat origin metadata when a side-chat tab is closed, deleted, or read-only, requiring explicit target choice before staging or sending rather than silently falling back to the main thread.
- Hardened T3 Code 0.1.15 internal store discovery against renamed Vite chunks and Web Worker bundles.

## [0.4.0] - 2026-12-09

### Added

- Native **T3 Code Extensions** plugin (`t3code/`, published to the T3 Extensions Community via root `plugin.json` and `t3code-extension` topic): docks RightMD directly inside T3 Code's right panel with no always-on port-4517 gateway, native `⌘L` composer review-comment chips, `Ⓣ` chip bar, `/md` & `/md-locate` slash commands, auto-flash on AI edits, and native T3 settings.
- Text / H1 / H2 / H3 block-type switcher in the selection toolbar.

### Fixed

- In T3 Code, a selection sent from the editor in a thread's preview browser goes to
  that thread as a visible message (**Send now**), or is copied as a reference to
  paste (**Copy reference**). Before, T3's headless Claude sessions took it from the
  queue and attached it unseen to the next prompt of whichever session polled first.
- A page opened by a harness other than Claude Code always copies the reference,
  so a Claude Code window working in the same folder no longer takes its quotes.

### Changed

- The demo is a video now: `npm run demo` (`demo/`, a Remotion project outside the
  npm package) records the real editor beside a generic chat, frame-stepped at 60 fps,
  adds camera push-ins, a pointer and keycaps, and writes `site/assets/demo.{en,zh}.mp4`
  and their posters for the landing page, and `docs/demo.gif` for the README. The
  Chinese cut has its own Chinese document. It replaces `scripts/record-demo.mjs`.
- The landing page plays the video; its GIF fallback and placeholder still are gone.

## [0.3.0] - 2026-11-29

Renamed MarkItRight to **RightMD** (直改). The package, command, Claude plugin and
marketplace, MCP server key and runtime folder are now `rightmd`, environment
variables `RIGHTMD_*`, and the HTTP headers `x-rightmd` and `x-rightmd-token`.
Running the installer on a machine with MarkItRight or EditInClaude leaves one
RightMD install:

- The RightMD Claude plugin is installed first; only once that succeeded are the
  `markitright` and `edit-in-claude` plugins and marketplaces uninstalled and their
  session copies removed. A failed install leaves the earlier one in place.
- Codex: one MCP table is kept, `[mcp_servers.rightmd]` if there is one, else the
  newest earlier name's, renamed to `rightmd`. The installer sets only its `command`
  and `args`; everything else in it (comments, `env`, timeouts, subtables such as
  `.env`) stays as written, and in an entry carried from an earlier name the env
  variable names `MARKITRIGHT_*` and `EDIT_IN_CLAUDE_*` become `RIGHTMD_*`. The other
  names' tables go. Antigravity entries are handled the same way. This also means
  a re-install over a RightMD entry no longer drops its `env`. Uninstall removes all
  three names.
- `~/.markitright/config.json` (or, failing that, EditInClaude's) is carried over to
  `~/.rightmd/` when that has none yet. A runtime folder that is `~/.rightmd` under
  another name (a link either way) is left as it is. An old token file is removed
  once its bridge is stopped or nothing listens on its port; while something else
  still holds the port, the token stays and the installer says so. An old runtime
  folder goes when nothing unrelated is left in it.
- A bridge still running under an earlier name is stopped, by the installer or by
  the new bridge and MCP adapter when they find it holding the port. Only a bridge
  that accepts the token from its own runtime folder is stopped, and only when the
  system reports that process, owned by the same user, listening on 127.0.0.1 at that
  port, and it has the same start time just before the signal.
- Claude Code: quote chips waiting in the prompt box under MarkItRight or
  EditInClaude are taken over by the new plugin, so a draft kept across the upgrade
  still sends its selections.

`MARKITRIGHT_*` and `EDIT_IN_CLAUDE_*` variables remain fallbacks, in that order,
after `RIGHTMD_*`. Saved browser preferences keep their storage key.

### Added

- One-command install: `npx rightmd install`, or `npm install -g rightmd` then
  `rightmd install`; `rightmd uninstall` takes the same flags. Run from npm's cache
  (npx), the installer first copies the package to `~/.rightmd/app/<version>/` and
  registers every harness from there, so the paths in the hosts' configs survive
  npm cleaning its cache. A complete version folder is reused, never rewritten; an
  install removes no earlier version and leaves anything else in `~/.rightmd/app`
  alone; uninstall removes the copies once no host names them. A node that itself sits in npm's cache is not registered: the first
  Node.js 22.12 or later on `PATH` outside it is, and with none the install stops
  before changing anything. A global install or a checkout registers its own folder,
  as before.
- The Claude Code plugin speaks English or Chinese: the language picked in the
  editor's settings, else the session's locale, else English, and the slash
  commands' descriptions follow it. New chips read `Ⓣ Selection 1`, `Ⓣ Selection 2`…
  (`Ⓣ 文字选区 1`… in Chinese). A chip is known by its number, so both spellings of
  a number are the same chip, and a bare label from an earlier draft (or from 0.2)
  is chip 1. The editor page tells the bridge its language through `POST /api/lang`,
  and `/api/state` reports it.
- Text size and page width settings for both the editor and the Markdown source view.

### Changed

- The band above the prompt shows each selection as its mark and number (`Ⓣ 2`); the prompt box keeps the full label.
- Claude Code: a new quote chip starts a line of its own when the prompt box already holds text before the cursor, and the line above it keeps no trailing space. The line break matches the draft's own (`\r\n` in a CRLF draft). Removing a chip that stood alone on its line takes the line with it.
- Claude Desktop: the quote card no longer keeps four empty rows above the chips. It is drawn only while a chip or the card is under the pointer, with the file name, a two-line excerpt, and locate and remove at the bottom right.

### Fixed

- Claude Code: a new quote chip takes the lowest number not used in the prompt box.
  A chip deleted from the draft by hand used to keep its number (remove 1, add one,
  and it became 2); a reused number now carries the new passage, never the old one,
  whatever language either was made in. A chip number with no passage behind it
  attaches nothing (it used to borrow chip 1's), and removing chip 1 no longer cuts
  into a `… 2` standing before it.
- Installing the Claude plugin from a different folder than last time (a newer copy,
  a moved checkout) no longer fails on the marketplace already registered under the
  same name. If the new install fails after the earlier registration was taken out,
  the earlier one and `~/.rightmd/config.json` are put back, or the installer says
  what is left and the command that fixes it.
- The "Editor link expired" page follows the browser's language.
- The published package carries the built editor and leaves out the demo GIF, docs
  and the smoke and demo-recording scripts.
- `scripts/record-demo.mjs` runs again: it waits on state and selectors, not
  interface text, plays the chat's poll so quotes are queued, and takes `--lang` and
  `--out`. `docs/demo.gif` is re-recorded under the new name.
- `SECURITY.md` describes the one-time "Open in Chrome" ticket in the address bar
  and the conditions under which a bridge of an earlier name is stopped.
- Antigravity install and uninstall preserve line endings and spacing in unrelated JSON entries.
- Both block controls stay clickable at narrow page widths.
- A quote ending partway through a fenced code block reports the last selected line.
- Codex install, uninstall and dry-run report the line of an invalid TOML value or duplicate definition before editing any config.
- Codex installation and removal preserve the config when TOML strings, arrays, inline tables or headers are incomplete.
- A file that is not UTF-8 opens read-only. Saving one used to replace its non-UTF-8 bytes.
- A selection reference is never issued twice, however many others come between.
- A file put back to an earlier saved state by another program now refreshes the open editor.
- After the connection to the bridge drops and returns, the editor picks up changes made on disk meanwhile.
- The 51st selection waiting for the chat is refused with a message, in place of silently dropping the oldest.
- The MCP server answers JSON-RPC batches under the 2025-03-26 and 2024-11-05 revisions.
- A selection ending with a code block reports its closing fence line.
- A file at the 8 MiB limit can be saved.
- An install over several harnesses checks every config first and changes nothing if one cannot be read; `--dry-run` reports the same problems.
- The Antigravity config keeps its own indentation, and uninstalling removes the table the install added.
- In full page width the block handle stays on screen; the editor starts when browser storage is blocked.

## [0.2.0] - 2026-11-29

Renamed EditInClaude to **MarkItRight**. The installers replace legacy harness
registrations and remove the old runtime directory when it contains only product
files. Browser preferences migrate on first load, and legacy environment variable
names remain silent fallbacks for this release.

### Added

- Works in any MCP harness, not only Claude Code: a dependency-free stdio MCP server
  (`md_open`, `md_locate`, `md_status`, `md_selection`) that starts the bridge on
  first use, and one installer for Claude Code, Codex and Antigravity
  (`npm run install-harness`).
- Outside Claude Code, ⌘L copies a short reference (`‹docs/plan.md:12-14›`) and the
  instruction to the clipboard; the agent reads the passage with `md_selection`.
- Color schemes: Neutral, Claude and Codex, each light and dark. "Auto" follows the
  app the editor sits in. Settings also hold appearance and interface language
  (English or Chinese).
- A `markitright` command (`start`, `mcp`, `install`), and a package with no runtime
  dependencies.

### Changed

- In Claude Code a quote is a chip in the prompt box (`Ⓣ 文字选区`) instead of a pasted
  `<selection_quote>` block: drawn as a pill, deleted as one unit. A row above the
  prompt lists the chips; on the desktop a card opens over a chip with the file, the
  passage, a locate button and a remove button. The passage is attached as context
  when the prompt is sent.
- Headings use the system sans font instead of a serif stack.
- Theme changes (including the system switching light/dark) redraw code blocks
  and Mermaid diagrams in place instead of reloading the page.
- Interface polish: larger hit targets, consistent focus rings, narrow-pane layout,
  shorter wording.

### Fixed

- "Send now" attaches the selected passage to that message: it submits the
  whole quote again, since a mod's own submissions skip its prompt.submit hook.
- A staged quote older than 24 hours is no longer attached.
- `POST /api/root` with an empty or missing root returns 400 instead of
  switching to the server's own working directory.
- `POST /api/locate` refuses line 0 and reversed ranges.
- Code-block buttons ("Copy", language search) follow the UI language.
- The file picker printed "nullnull" under its results.

### Added (Claude Desktop)

- Claude Desktop: the editor is the default Markdown editor of the right-hand pane. A
  click on a `.md` link in a reply, `/md <path>`, and Claude showing a `.md` file in the
  file pane open it in the app's built-in browser, at the linked line. `/md --status`
  opens the status pane.
- `md_status` reports where the server starts from.

### Fixed (Claude Desktop)

- The mod read `HOME` from `$.process.hookEnv()`, which carries only Claude's own
  variables, so it never found its config or token and the server did not start. It
  reads the session environment now, finds the server beside the mod or from the
  config, and finds a recent Node on its own.
- `install-mod` replaces the installed copy on every run, so edits to `mod/` reach sessions.
- Relative images in the first file opened after a page load, or after switching to a
  file in another folder, resolved against the wrong file (or none) and broke.
- Opening a file at a line from the chat while the editor showed another file switched
  files but lost the jump: the mod now sends one `/api/locate`, which answers with the
  file and how many editors it reached.
- A jump scrolls again once images above the passage finish loading.

## [0.1.0] - 2026-11-28

First public snapshot, published as **EditInClaude** (`edit-in-claude`).

### Added

- WYSIWYG Markdown editor (Milkdown Crepe) served from a local `127.0.0.1` bridge.
- Select text → "AI 编辑" (⌘L): deliver a `<selection_quote>` plus an instruction
  into the Claude Code chat, insert or send.
- `/md`, `/md-locate`, the `md_locate` tool and the side pane from the mod.
- File tabs, ⌘P quick open (with create), heading outline, source view.
- Byte-preserving save: untouched blocks round-trip exactly; edited blocks only.
- Hash-based conflict detection with diff, take-disk, and force options.
- Live external-change sync over SSE.
- Mermaid and LaTeX preview.
- Desktop right-pane preview through a keep-alive relay with its own session.
- Per-run session token, cookie handshake, Host guard, extension and symlink checks.

### Upgrading from a pre-release `md-bridge` install

`npm run install-mod` removes the old `md-bridge` mod from the session. If a
`md-bridge` server still holds port 4517, stop it (`lsof -ti tcp:4517 | xargs kill`)
and reload the session. The old `~/.claude/md-bridge/` directory can be deleted.

[Unreleased]: https://github.com/yixuanG/rightmd/compare/v0.4.6...HEAD
[0.4.6]: https://github.com/yixuanG/rightmd/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/yixuanG/rightmd/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/yixuanG/rightmd/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/yixuanG/rightmd/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/yixuanG/rightmd/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/yixuanG/rightmd/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/yixuanG/rightmd/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/yixuanG/rightmd/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/yixuanG/rightmd/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yixuanG/rightmd/releases/tag/v0.1.0
