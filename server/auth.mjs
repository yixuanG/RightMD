// Session token.
// Every /api call must prove it came from this machine's user: the mod reads the
// token from a 0600 file and sends it as a header; the browser gets it once through
// the /?t=<token> link and keeps it as an HttpOnly, SameSite=Strict cookie.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

import { COOKIE, TOKEN as ENV_TOKEN, tokenFile } from './config.mjs'

export const TOKEN = ENV_TOKEN || crypto.randomBytes(24).toString('base64url')

function tokenOk(given) {
  const a = Buffer.from(String(given || ''))
  const b = Buffer.from(TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function cookieToken(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))
  return m ? m[1] : ''
}

export const authed = (req) => tokenOk(req.headers['x-edit-in-claude-token']) || tokenOk(cookieToken(req))
export { tokenOk }
export const sessionCookie = () => `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`

export async function writeTokenFile() {
  const file = tokenFile()
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(tmp, `${TOKEN}\n`, { mode: 0o600 })
  await fsp.rename(tmp, file)
}
