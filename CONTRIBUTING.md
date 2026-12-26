# Contributing

Thanks for taking a look. This is a small codebase on purpose: a Node server,
a Vite page, and one Claude Code mod. Small, focused pull requests are the
easiest to review and merge.

## Setup

Node 22.12+ (`.nvmrc` says 24). Vite and Mermaid both require it.

```bash
git clone <repo>
cd <repo>
npm ci
npm run build
```

Start the server against a folder of Markdown:

```bash
RIGHTMD_ROOT=~/notes npm start
```

The first run writes a token to `~/.rightmd/token-4517`. Open
`http://127.0.0.1:4517/?t=<token>` once; the token is exchanged for a cookie
and dropped from the URL. Without it every `/api` call is `401`, by design.

For UI work use Vite instead, with the server in another terminal:

```bash
npm start        # 4517, serves web/dist
npm run dev      # 4518, hot reload, proxies /api to 4517
```

Open `http://localhost:4517/?t=<token>` once to get the cookie. It is host-scoped
(not port-scoped), so the 4518 tab sends it too. Then work on
`http://localhost:4518/`. Use `localhost` for both: a cookie set on
`127.0.0.1` is not sent to `localhost`.

## Tests

```bash
npm test                      # every unit test, in a few seconds (no network)
npm run test:t3               # only the T3 Code extension's
npm run check                 # both builds + npm test, what CI runs
npm run smoke                 # drives the real UI in headless Chrome (optional)
claude plugin test mod        # mod hook tests (needs the Claude Code CLI)
```

`npm run smoke` starts a throwaway server and checks what only a browser can show:
the page boots, files, source and outline work, locate flashes, and real mouse and
keyboard input does the right thing in tables and toggles. It needs Chrome and is not
part of CI.

Tests run against the real thing in process: `server/index.test.mjs` starts the bridge
on a free port with a temp workspace, and `test/helpers/milkdown.mjs` boots the
editor's own Milkdown pipeline once per file. Add a test for every behavior change in
`server/`; the conflict, symlink, token and relay tests are the contract other people
rely on. To keep the suite quick:

- One test per behavior. More inputs go in that test's table, not in more tests.
- Import the code rather than spawn it. Do not write an executable for a test to run:
  macOS spends about a second on each one it has not seen before.
- Wait for a condition, not for a fixed time.

## The mod

Claude Code runs an installed copy of the mod. After changing `mod/`:

```bash
npm run build
npm run install-mod                 # all sessions
npm run install-mod -- --session ID # a specific session
```

Both install modes write `~/.rightmd/config.json` (`server` + `node` paths)
so the mod can find this checkout. The `--session` mode copies `mod/` to
`~/.claude/dev-mods/<session>/rightmd`. A running session picks the change
up when the turn ends or after `/reload-plugins`.

If you only run the server by hand, you do not need the mod at all.

The Desktop right-pane preview reads its launch configuration from
`.claude/launch.json`, which is machine-specific and not committed. Copy
`.claude/launch.example.json` to `.claude/launch.json` if you want that pane;
if your `node` comes from a version manager, put its absolute path in
`runtimeExecutable`.

## Style

- Match the file you are editing. No semicolons, single quotes, 2 spaces.
- No UI framework. `web/src/dom.js` has `h()`; that is the whole rendering layer.
- Comments explain *why* (a constraint, a browser quirk), not *what*.
- Keep module boundaries: features get `ctx`, they do not import each other.
- Never add an absolute path. Machine-specific values belong in
  `server/config.mjs`, an environment variable, or the install-time config file.

## Pull requests

- One concern per PR; say what you checked in the description.
- UI changes: include a screenshot or a short recording.
- Behavior changes: update the matching doc (`ARCHITECTURE.md`,
  `docs/http-api.md`, `mod/README.md`).
- Do not commit secrets, tokens, `web/dist/`, or `node_modules/`.
- By contributing you agree your work is licensed under the MIT license in
  `LICENSE`.
