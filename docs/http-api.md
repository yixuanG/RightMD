# HTTP API

The bridge listens on `127.0.0.1:4517` by default (`EDIT_IN_CLAUDE_PORT`).

Every `/api` call except `GET /api/preview-claim` (see below) needs the session token, either as `x-edit-in-claude-token: <token>`
or as the `eic_<port>` HttpOnly cookie. The token is in
`~/.claude/edit-in-claude/token-<port>` (mode 0600) and printed nowhere else.
Mutations also need `x-edit-in-claude: 1`; the Host header must be `127.0.0.1:<port>`
or `localhost:<port>`.

Errors are JSON: `{ "error": "message" }`, with `409` responses also carrying
`diskContent` / `diskHash` (or `missing: true`).

## Files

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/state` | — | `{ root, current, currentRel, recent[] }` |
| POST | `/api/root` | `{ root }` | `{ root }` — switch the workspace |
| GET | `/api/files` | — | `{ root, files[{ path, rel, name }] }` |
| GET | `/api/file` | `?path=` | `{ path, rel, name, content, hash, mtimeMs }` |
| PUT | `/api/file` | `{ path, content, baseHash?, force? }` | `{ hash }`, or `409` conflict |
| POST | `/api/current` | `{ path, create? }` | `{ path, rel }` — tell the mod what is open |
| POST | `/api/locate` | `{ path, text?, lines? }` | `{ ok: true }` — flash a passage |
| GET | `/api/asset` | `?base=&src=` | image bytes (CSP-sandboxed) |

A `PUT` whose `content` already matches the disk returns
`{ hash, unchanged: true }`. `force: true` skips the conflict check.

## Quotes

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/api/quote` | `{ source, text, prompt?, lines?, heading?, mode? }` | `{ id, queued }` |
| GET | `/api/quotes` | `?mod=<build>` | `{ quotes[] }` — the mod polls this |
| POST | `/api/quotes/ack` | `{ ids: [] }` | `{ remaining }` |
| POST | `/api/mod-report` | free-form delivery report | `{ ok: true }` |
| GET | `/api/mod-report` | — | `{ reports[], lastPollAt, pollCount, pollFrom }` |

`mode` is `insert` (fill the prompt box) or `send` (submit directly).

## Events

`GET /api/events?path=<optional filter>` is an SSE stream. Events:

| Type | Payload |
|---|---|
| `hello` | `{ current }` |
| `file-changed` | `{ path, content, hash, mtimeMs }` |
| `file-removed` | `{ path }` |
| `open` | `{ path, rel }` |
| `locate` | `{ path, text, lines }` |
| `quote-queued` / `quote-delivered` | `{ id }` / `{ ids }` |
| `root` | `{ root }` |

## Auth handshake

| Method | Path | Purpose |
|---|---|---|
| GET | `/?t=<token>&file=<path>` | sets the cookie, then 302s to `/?file=<path>` |
| POST | `/api/preview-arm` | opens a 15s window |
| GET | `/api/preview-claim` | same-origin document claims the cookie once |
| GET | `/api/health` | `{ ok, root, pid, quotes }` |
| any | `/api/noop` | `204`; the editor's `beforeunload` beacon |

`preview-arm` + `preview-claim` are how the Desktop Preview pane gets a session
without putting the token in its URL.
