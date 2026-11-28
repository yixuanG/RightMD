# Security

## The model

The bridge is a local service for one user on one machine. It is not a
multi-user server and must never be exposed beyond `127.0.0.1`.

- It binds `127.0.0.1` only, and rejects requests whose `Host` header is not
  `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard).
- Every `/api` call carries a per-run token: a random value, or
  `EDIT_IN_CLAUDE_TOKEN` when set. The token is written to
  `~/.claude/edit-in-claude/token-<port>` with mode `0600`.
- The browser receives the token once via `/?t=<token>` and keeps it as an
  HttpOnly, SameSite=Strict cookie; the URL is then rewritten without it.
- Mutating calls also require `x-edit-in-claude: 1`, which forces a CORS preflight
  that the server never answers for other origins.
- Only `.md`, `.markdown`, `.mdx` and `.txt` are readable or writable. Symlinks
  are resolved first and the target's extension is checked; a Markdown symlink
  pointing at another file type is refused.
- Image responses (`/api/asset`) carry
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`
  and `nosniff`, and SVG is served `inline` only after the path checks.
- Mermaid renders with `securityLevel: 'strict'`, no HTML labels, and the
  result is displayed as an `<img>` so SVG scripts cannot run.

## Known limits

- Another process running as the same user can read the token file. The token
  separates other websites from the bridge; it does not defend against local
  processes with your filesystem access.
- Browsers scope cookies by host, not by port. Once the editor's cookie is set
  on `localhost`, the browser also sends it to any other service you open on
  `localhost:<other port>`, which could then use it against the bridge. Treat
  other local web services in the same browser profile as trusted, or use a
  separate profile for them.
- The workspace root is whatever the mod passes as the session `cwd`, or
  `EDIT_IN_CLAUDE_ROOT`. It is also the base for relative paths, but an absolute path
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
