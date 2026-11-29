# Security

## The model

The bridge is a local service for one user on one machine. It is not a
multi-user server and must never be exposed beyond `127.0.0.1`.

- It binds `127.0.0.1` only, and rejects requests whose `Host` header is not
  `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard).
- Every `/api` call needs the bridge's token: 24 random bytes made at start, or
  `RIGHTMD_TOKEN` when set. The token is written to `~/.rightmd/token-<port>`
  (mode `0600`, in a `0700` folder). The Claude Code mod and the MCP adapter
  read it from there and send it as the `x-rightmd-token` header.
- Mutating calls also require `x-rightmd: 1`, which forces a CORS preflight
  that the server never answers for other origins.
- Only `.md`, `.markdown`, `.mdx` and `.txt` are readable or writable. Symlinks
  are resolved first and the target's extension is checked; a Markdown symlink
  pointing at another file type is refused.
- Image responses (`/api/asset`) carry
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`
  and `nosniff`, and SVG is served `inline` only after the path checks.
- Mermaid renders with `securityLevel: 'strict'`, no HTML labels, and the
  result is displayed as an `<img>` so SVG scripts cannot run.

## How a browser gets in

A browser page cannot read the token file, so it is let in one of three ways.
Each ends with the same session cookie, `mir_<port>=<token>`, `HttpOnly`,
`SameSite=Strict`, `Path=/`. The cookie value is the token itself.

1. **The editor link.** The agent integration opens
   `http://localhost:<port>/?t=<token>`. The bridge answers with a redirect to the
   same address without `t` and sets the cookie, so the token leaves the address
   bar on the first load.
2. **The "Open in Chrome" ticket.** A chat app's pane can hand its address to
   another browser ("Open in Chrome" in Claude Desktop). That browser has no
   cookie, so the page keeps a one-time ticket in its own address bar
   (`web/src/openlink.js`):
   - The page asks the bridge for a ticket (`POST /api/open-link`, which needs the
     cookie and the write header) when it loads, every 2 minutes after that, and
     when it becomes visible or focused (at most once a minute), and puts it in
     the address bar as `?t=<ticket>` with `history.replaceState`.
   - A ticket is 24 random bytes, kept only in the bridge's memory. It expires
     5 minutes after it was issued, and a restart of the bridge drops all of
     them. At most 50 are held; issuing one more drops the oldest. A new ticket
     does not cancel the earlier ones, so an open page has a few unexpired
     tickets at any time (it asks for one a minute at most).
   - It is single use: the first request that presents it removes it, whether or
     not it was still valid. It is accepted only as `GET /` (the page itself), not
     as an `/api` credential, and only from a browser that is not already signed
     in (one that is keeps its cookie and spends nothing).
   - Someone who sees the address bar (a screenshot, a screen share, a shoulder)
     learns a ticket. On this machine, within those 5 minutes and before anyone
     else uses it, it lets one browser in with the full session cookie: the same
     access as the token, to every Markdown and text file the user can read or
     write. They cannot use it from another machine (the bridge listens on
     loopback only and checks `Host`), after it expires or has been used, or as
     the token for API calls; and the address bar never shows the token itself.
3. **The Desktop Preview pane.** Claude Desktop's Preview pane opens `/` in a
   fresh browser context. For 15 seconds after `POST /api/preview-arm` (which
   needs the token), or after the bridge starts with `--keep-alive`, the first
   cookieless document load of `/` (`Sec-Fetch-Dest: document`,
   `Sec-Fetch-Site: none` or `same-origin`), or a same-origin
   `GET /api/preview-claim`, receives the cookie. The window closes on that first
   use.

## Upgrades: stopping a bridge of an earlier name

RightMD was called MarkItRight (0.2) and EditInClaude (0.1). A bridge started
under one of those names can still hold port 4517 after an upgrade, and it
answers only its own token header, so nothing current can use it. The bridge,
the MCP adapter and the installers ask such a process to exit
(`server/legacy-bridge.mjs`), and only when all of these hold:

- the earlier product's token file (`~/.markitright/token-<port>`, or
  `~/.claude/edit-in-claude/token-<port>`) is a regular file, not a link, owned by
  this user and at most 512 bytes;
- the service on `127.0.0.1:<port>` refuses `/api/health` without a token (401),
  and accepts it with that file's token under the earlier header, naming a pid;
- that pid is not 1, this process or its parent, and the system (`lsof`, else
  `ss`) reports it as the only process of this user listening on
  `127.0.0.1:<port>`;
- its command line runs a bridge script (`…index.mjs`), and `ps` reports its
  start time;
- right before the signal it is still the only listener and has the same start
  time (so a reused pid is not hit).

Then it gets `SIGTERM`, never `SIGKILL`, and the caller waits up to 4 seconds for
the port to be free. When the system cannot answer any of these questions,
nothing is signaled. This happens when the bridge finds its port taken at start,
when the MCP adapter finds a bridge that refuses the current token, and when an
installer runs (which also removes the earlier name's token files). A bridge of
the current name is never stopped: after an upgrade within RightMD, the running
bridge keeps serving until its session ends.

## What the installer writes

`rightmd install` writes the hosts' own configuration (`~/.codex/config.toml`,
`~/.gemini/config/mcp_config.json`, Claude Code's plugin registry through the
`claude` CLI) and `~/.rightmd/config.json`. Each of them names absolute paths to
`node`, `server/index.mjs` and `adapters/mcp/server.mjs`. Run through `npx`,
the package is first copied to `~/.rightmd/app/<version>/` (in a `0700` folder) and the
paths point there, never into npm's cache; `rightmd uninstall` removes the copy
once no host names it.

## Known limits

- Another process running as the same user can read the token file. The token
  separates other websites from the bridge; it does not defend against local
  processes with your filesystem access.
- Browsers scope cookies by host, not by port. Once the editor's cookie is set
  on `localhost`, the browser also sends it to any other service you open on
  `localhost:<other port>`, which could then use it against the bridge. Treat
  other local web services in the same browser profile as trusted, or use a
  separate profile for them.
- The open-link ticket and the Preview window are bearer credentials for a
  short time, as described above. Anyone with local access who obtains one in
  time gets a full session.
- The workspace root is whatever the mod passes as the session `cwd`, or
  `RIGHTMD_ROOT`. It is also the base for relative paths, but an absolute path
  is used as given: an authenticated caller can open any `.md` / `.txt` file the
  user can read or write, inside the root or not. The token, not the root, is
  the boundary.
- The bridge never executes file content. Markdown is rendered by the editor
  with Mermaid's strict security level and HTML labels disabled; raw HTML in a
  document is not executed as script.

## Reporting

Please report suspected vulnerabilities privately through GitHub's
"Report a vulnerability" (Security → Advisories) instead of a public issue.
Include the version/commit, your OS, and a minimal reproduction.
