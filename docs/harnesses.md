# Agent harness setup

Build the editor with `npm ci` and `npm run build`. Keep the checkout and Node
binary at the paths used during install. Rerun the installer if either moves.

Run `npm run install-harness -- --harness <name>` from the checkout or
`markitright install --harness <name>` from an npm installation. Then start a
new agent session. Omit `--harness` for auto-detection. Use `--dry-run` to see the
changes or `--uninstall` to remove the selected integration.
If an older bridge is already running when you upgrade, restart it so the
MCP tools can use the new routes.

| Harness | Install with | What you get |
|---|---|---|
| Claude Code | `--harness claude` | The existing mod, with a composer reference chip, `/md`, `md_locate`, and `md_status` |
| Codex CLI and desktop | `--harness codex` | The four MCP tools, configured in `~/.codex/config.toml` or `$CODEX_HOME/config.toml` |
| Antigravity | `--harness antigravity` | The four MCP tools, configured in `~/.gemini/config/mcp_config.json` in Antigravity 2.36 |
| T3 Code | Set up the provider that runs the thread | Codex threads load the server from the provider's Codex home. For Claude threads, register the MCP server with that Claude Code provider. |

T3 Code's default managed Codex provider uses `~/.codex`. If your provider
has a custom Codex home, set `CODEX_HOME` to that location when installing.
For a T3 Claude thread or another Claude Code setup where you want the MCP
tools, register the adapter in the provider's CLI using the absolute paths
to Node and the script.

```sh
claude mcp add --scope user markitright -- /absolute/path/to/node /absolute/path/to/adapters/mcp/server.mjs
```

For other MCP clients, use local stdio transport with the same Node command
and the absolute path to `adapters/mcp/server.mjs` as its first argument.
The adapter uses the process working directory as the workspace. If a client
starts servers from a fixed directory, set `MARKITRIGHT_ROOT` in that MCP
server's environment.

## Use the MCP tools

1. Ask the agent to open a Markdown file with `md_open`. Open the returned
   link in the harness's browser pane or in your browser. The bridge starts
   on the first tool call and stays available to other local sessions.
2. Select a passage in the editor and press `⌘L`. With no Claude composer
   connected, paste the copied reference and instruction into the chat.
   The agent calls `md_selection` to recover the exact passage.
3. After the agent edits the file, `md_locate` jumps to the change in an open
   editor. Use `md_status` to check the bridge and connected editors.
