# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Quotes no longer paste a `<selection_quote>` block into the prompt box. The box
  shows a short reference (`‹docs/plan.md:12-14›`) with the instruction, and the
  passage is attached as context when that prompt is sent.
- Headings use the system sans font instead of a serif stack.

### Added

- Settings menu (theme, language), English UI, Claude-aligned palette.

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

[Unreleased]: https://github.com/yixuanG/edit-in-claude/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/yixuanG/edit-in-claude/releases/tag/v0.1.0
