# Agent harness setup

Run `npx rightmd install --harness <name>` (or `rightmd install` after
`npm install -g rightmd`, or `npm run install-harness -- --harness <name>` in a
built checkout), then start a new agent session. `<name>` is `claude`, `codex`,
`antigravity` or `all`; omit `--harness` to configure every harness detected on
this machine. Use `--dry-run` to see the changes; `rightmd uninstall` (or
`--uninstall`) removes the selected integration. Run through `npx`, the installer
copies the package to `~/.rightmd/app/<version>/` and registers it from there; a
global install or a checkout is registered where it is, so rerun the installer if
it moves, or if the Node binary that ran it goes away.
If an older bridge is already running when you upgrade, restart it so the
MCP tools can use the new routes.

| Harness | Install with | What you get |
|---|---|---|
| Claude Code | `--harness claude` | The mod: quotes arrive as a `Ⓣ 文字选区` chip in the prompt box, plus `/md`, `/md-locate`, `md_locate` and `md_status` |
| Codex CLI and desktop | `--harness codex` | The four MCP tools (`md_open`, `md_locate`, `md_status`, `md_selection`), configured in `~/.codex/config.toml` or `$CODEX_HOME/config.toml` |
| Antigravity | `--harness antigravity` | The four MCP tools, configured in `~/.gemini/config/mcp_config.json` in Antigravity 2.36 |
| T3 Code | Set up the provider that runs the thread | Codex threads load the server from the provider's Codex home. For Claude threads, register the MCP server with that Claude Code provider. |

In a T3 Code Claude thread with the Claude Code mod installed, `/md <file>` opens
the editor in the thread's preview browser. Clicking a file in T3's Files panel
still opens T3's own preview: T3 Code has no setting to send a file type to
another editor.

T3 Code runs Claude headless, so there is no prompt box for the mod to fill. The
editor opened in a T3 thread (by `/md` or by `md_open` in a Claude thread) knows
that thread: **Send now** posts the selection and your instruction to it as a
message, through T3's own CLI (`t3 thread send`), so it shows in the chat. **Copy
reference** copies a line such as `‹docs/plan.md:12-14›` to paste into T3's prompt
box; the agent reads the passage with `md_selection`. T3's Claude sessions never
take quotes meant for a Claude Code window open elsewhere, and quotes from a page
another app opened (Codex, Antigravity) are never taken by Claude Code.

T3 Code's default managed Codex provider uses `~/.codex`. If your provider
has a custom Codex home, set `CODEX_HOME` to that location when installing.
For a T3 Claude thread or another Claude Code setup where you want the MCP
tools, register the adapter in the provider's CLI using the absolute paths
to Node and the script.

```sh
claude mcp add --scope user rightmd -- /absolute/path/to/node /absolute/path/to/adapters/mcp/server.mjs
```

For other MCP clients, use local stdio transport with the same Node command
and the absolute path to `adapters/mcp/server.mjs` as its first argument.
The adapter uses the process working directory as the workspace. If a client
starts servers from a fixed directory, set `RIGHTMD_ROOT` in that MCP
server's environment.

## Use the MCP tools

1. Ask the agent to open a Markdown file with `md_open`. Open the returned
   link in the harness's browser pane or in your browser. The bridge starts
   on the first tool call and stays available to other local sessions.
2. Select a passage in the editor and press `⌘L`. Outside Claude Code no prompt
   box is connected, so the reference and your instruction are copied to the
   clipboard, e.g. `‹docs/plan.md:12-14› Tighten this.` Paste it into the chat;
   the agent calls `md_selection` to recover the exact passage.
3. After the agent edits the file, `md_locate` jumps to the change in an open
   editor. Use `md_status` to check the bridge and connected editors.
