# RightMD for T3 Code Extensions

Native **T3 Code Extensions** (`t3code-extensions`) plugin that brings RightMD's 1:1 Claude Code WYSIWYG Markdown experience directly inside T3 Code — with **no background HTTP gateway (port 4517)** and **no copy-paste** when sending quotes to AI.

## What Changed vs. Legacy RightMD + MCP

| Capability | Legacy Browser + MCP | RightMD T3 Code Extension |
|---|---|---|
| Local file I/O & live sync | Standalone HTTP server on `:4517` + token file + polling | Native `entries.server` (`t3x.handle` ↔ `host.server.call`) over T3's private Unix socket (`rpc.sock`) |
| Send quote to AI (`⌘L`) | Clipboard / bridge polling | Native T3 Composer `review-comment` chips + TipTap insertion (`Enter` stages; `⌘Enter` sends immediately) |
| Editor placement | External browser window | Docked right inside T3's native right panel on `.md` / `.markdown` / `.mdx` / `.txt` surfaces |
| Mermaid & LaTeX | Bundled Mermaid (~4.5 MB) + KaTeX fonts | Reuses T3's built-in `pele` Mermaid renderer + KaTeX MathML (zero extra font files) |
| Settings & preferences | LocalStorage popover | Native T3 Settings → Extensions → RightMD (`host.settings` + IndexedDB `host.storage`) |

## Features (1:1 Claude Code Parity)

- **Lossless WYSIWYG editing**: Milkdown Crepe powered by RightMD's byte-preserving writeback (`web/src/preserve.js`), 1.2 s autosave, hash-checked atomic writes, and conflict diff modal.
- **Quote & send to AI (`⌘L`)**: Select any text → `⌘L` (or click `AI edit` in the toolbar/selection bar) → write an instruction → `Enter` stages a native T3 chip + instruction into the composer, `⌘Enter` submits right away (safely holds if unrelated draft text exists).
- **Chip bar above composer**: Mirrors Claude Code's `AbovePrompt` strip with hover excerpt card, `⌖ Locate` (jumps & flashes exact lines), and `✕ Remove`; `⌥`-click any inline chip in the composer or chat history to locate.
- **Bidirectional navigation & auto-flash**:
  - Clicking `.md` links with line ranges (`#L12-L18` / `:12-18`) in AI replies opens & flashes the full range.
  - Completed `file_change` rows for Markdown files get `Open in RightMD` / `Locate edit` buttons, and external/AI edits automatically reload & flash the changed passage.
- **Fast navigation & tools**: `⌘P` fuzzy open/create file picker, `⌘⌥M` (`Ctrl+Alt+M`) global Markdown picker, `⌘F` in-editor find bar, `⌘S` save, `⌘W` flush & close tab, outline rail, read-only source view, and one-click toggle to T3's native preview (`T3 Preview` ↔ `Edit in RightMD`).
- **Composer slash commands**: `/md`, `/md <path>`, `/md --new <path>`, `/md --status`, `/md-locate <path>:<lines> [excerpt]`.

## Build

```bash
npm run build:t3
```

Outputs `t3code/dist/`:
- `plugin.json`
- `web.js`
- `styles.css`
- `server.mjs`
- `rightmd-t3code.zip`

## Install in T3 Code Extensions

1. Open **T3 Code Extensions.app** → **Settings → Extensions**.
2. **Community (recommended)**: Open **Browse → Community**, search **RightMD**, and click **Install** (supports one-click update checks from GitHub Releases).
   - Or open **Install from URL** and paste `https://github.com/yixuanG/RightMD` (or `https://yixuang.github.io/RightMD/extension/plugin.json`).
   - Or download [`rightmd-t3code.zip`](https://yixuang.github.io/RightMD/extension/rightmd-t3code.zip) and click **Upload ZIP** (for local dev, click **Add local extension** and select `t3code/dist/`).
3. Approve the permission prompt (`UI`, `Background server`, `T3 data`).
4. Open any `.md`, `.markdown`, `.mdx`, or `.txt` file in T3's right panel (or press `⌘⌥M` / type `/md`).

### Retiring the Legacy Port-4517 Gateway

- Inside T3 Code sessions (`CLAUDE_CODE_ENTRYPOINT=t3-code`), the legacy Claude Code mod hook (`mod/hooks/register.tsx`) automatically disables port-4517 auto-start and 600 ms polling.
- If you previously configured the standalone `rightmd` MCP server (`bin/rightmd-mcp.mjs`) in your MCP config, you can remove it once the T3 Code Extension is enabled.

## Testing

```bash
npm run check
```
