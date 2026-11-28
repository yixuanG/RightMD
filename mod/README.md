# EditInClaude (mod)

The Claude Code desktop mod behind the Markdown side editor. Select a passage in
the editor, write one instruction, and the quote plus the instruction land in the
main conversation.

> The editor UI is in Chinese for now. The code and the protocol are
> language-neutral; strings live in `mod/hooks/register.tsx` and `web/src/`.

| Part | What it does |
|---|---|
| Local server | Starts `server/index.mjs` at session start (listens on 127.0.0.1:4517 only); the workspace root is the session's working directory |
| Quote delivery | Reads the quote queue every 600ms. If the composer accepts it, the quote is written in; if the desktop composer refuses, the quote rides along with your next message as context |
| Default Markdown editor on Desktop | On Claude Desktop the editor is the right-hand pane's Markdown editor, shown in the app's built-in browser: a click on a `.md` link in a reply, `/md`, and Claude showing a `.md` file in the file pane all open it there (at the linked line). Other file links in those replies still open in the app's file pane, and so does a `.md` file while the editor cannot be reached |
| Right-pane preview (`md-editor`) | Optional: starts `md-editor` in Claude Desktop's right Preview pane from a launch configuration, attaches to the 4517 bridge and completes local session auth |
| Status pane | `/md --status` opens it: bridge status, current file, recent quotes. Where there is no built-in browser (the terminal), `/md` opens it with a link to the editor |
| File links in chat | After a `Write` or `Edit` on a Markdown/text file, the tool row gets "在右侧 Markdown 编辑器打开" |
| `/md <path>` or `/md --new <path>` | Open an existing file, or create one, in the editor in the right-hand pane |
| `/md-locate <text>` | Scroll and flash that passage in the current file |
| `/md-locate <file>:12-14` or `/md-locate <file> <text>` | Switch to that file and highlight. Quote paths with spaces: `/md-locate "design notes.md":12-14` |
| `md_locate` tool | Lets Claude point at a change after editing a file |
| `md_status` tool | Mod build, where the server starts from, parked quotes, delivery reports |
| Tab strip | Saves the current file before switching. A save conflict keeps your edits and blocks the switch |

## Quote format

The prompt box gets a reference and the instruction:

```
‹docs/plan.md:12-14› your instruction
```

The quote is kept in session state (`staged`) and attached as context by the
mod's `prompt.submit` hook when a prompt still containing the reference is
sent (a deleted reference drops it; a quote older than 24 hours is dropped too).
"Send now" submits the whole `<selection_quote>` block directly, because a
mod's own `$.prompt.submit` does not pass through its own `prompt.submit` hook:

```
<selection_quote source="docs/plan.md" heading="## Approach" lines="12-14" ref="‹docs/plan.md:12-14›">
the selected text
</selection_quote>
```

## Editor actions

| Action | Shortcut |
|---|---|
| Quote the selection (AI edit) | ⌘L, or "AI 编辑" on the selection toolbar |
| Insert into chat / send directly | ↵ inserts, ⌘↵ sends, ⇧↵ newline, Esc closes |
| Search, switch, create files | Click the file name, or ⌘P |
| Save | ⌘S (autosave every 1.2s) |
| Outline | "大纲" in the toolbar, then click a heading. Slides in from the left on a narrow pane |

## Mermaid

Write the diagram in a Markdown code block tagged `mermaid`. The editor shows a
preview under the source and redraws as you type. "仅看图表" hides the source,
"编辑源码" brings it back. Saving keeps the original Mermaid block.

````markdown
```mermaid
flowchart LR
  A[Open file] --> B[Edit] --> C[Quote to chat]
```
````

## Security

- Binds 127.0.0.1 only and checks the Host header (DNS-rebinding guard).
- API calls and the change stream need this server's session token. Writes also
  need the `x-edit-in-claude: 1` header.
- Only `.md` / `.markdown` / `.mdx` / `.txt`. Symlinks are checked against their
  real target. Image responses are CSP-sandboxed.
- Saves compare hashes: if the file changed on disk, the save is refused and the
  editor shows a conflict bar with a diff.

## Development

```bash
npm run build
npm run install-mod        # copies mod/ into the newest session and writes the server config
npm test                   # server + preserve tests
claude plugin test mod     # mod hook tests
```

`install-mod` installs the plugin for every session at user scope, from this checkout
as a local marketplace, and writes `~/.claude/edit-in-claude/config.json` (absolute
paths to `server` and `node`). Claude Code runs the plugin from a copy it makes at
install time, so after editing `mod/` run `install-mod` again, then `/reload-plugins`
in an open session. `install-mod -- --session <id>` copies `mod/` into one session's
dev-mods folder instead; changes saved there during a turn load when the turn ends.

The mod finds the server without the config when it runs from the checkout (for
example `claude --plugin-dir mod`), and finds a Node 22.12+ on PATH, under nvm, Volta
or Homebrew when none is configured.

The Desktop right-pane preview needs a launch configuration. Copy
`.claude/launch.example.json` to `.claude/launch.json` in the checkout root;
`runtimeArgs` are relative to that root, and `runtimeExecutable` must be a
`node` that resolves from the app's environment (use the absolute path when your
`node` comes from a version manager). The `md-editor-test` profile in the
example uses `/tmp/edit-in-claude-test` as its workspace.

If the checkout is somewhere else, point the mod at it directly:

```
EDIT_IN_CLAUDE_SERVER=/path/to/repo/server/index.mjs
EDIT_IN_CLAUDE_NODE=/path/to/node
```
