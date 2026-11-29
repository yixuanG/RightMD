import { LEGACY_PRODUCT_SLUGS, PRODUCT_SLUG } from '../server/product.mjs'

// JSON.parse validates the document first. Scan whole tokens so punctuation in
// quoted keys, command arguments and nested values cannot delimit a member.
function members(text, open) {
  const token = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g
  token.lastIndex = open + 1
  const result = []
  while (true) {
    const key = token.exec(text)
    if (key[0] === '}') break
    token.exec(text) // colon
    const first = token.exec(text)
    let depth = Number(first[0] === '{' || first[0] === '[')
    while (depth) {
      const [next] = token.exec(text)
      if (next === '{' || next === '[') depth++
      if (next === '}' || next === ']') depth--
    }
    result.push({ key: JSON.parse(key[0]), start: key.index, value: first.index, end: token.lastIndex })
    if (token.exec(text)[0] === '}') break
  }
  return result
}

function remove(text, open, fields, field) {
  const i = fields.indexOf(field)
  const previous = fields[i - 1]
  const next = fields[i + 1]
  if (!previous && next) return text.slice(0, open + 1) + text.slice(text.indexOf(',', field.end) + 1)
  const start = previous ? text.indexOf(',', previous.end) : open + 1
  return text.slice(0, start) + text.slice(field.end)
}

const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
const envPrefix = slug => `${slug.toUpperCase().replaceAll('-', '_')}_`
const ENV_PREFIX = envPrefix(PRODUCT_SLUG)
const LEGACY_ENV_PREFIXES = LEGACY_PRODUCT_SLUGS.map(envPrefix)

// The kept entry with the installer's command and args, its other members as they
// were. From an earlier name, its env variables take the current prefix; a name the
// env already has under the current prefix keeps that value.
function carried(prior, entry, earlier) {
  if (!plain(prior)) return entry
  const value = { ...prior, command: entry.command, args: entry.args }
  if (earlier && plain(prior.env)) {
    const env = {}
    for (const [name, setting] of Object.entries(prior.env)) {
      const old = LEGACY_ENV_PREFIXES.find(p => name.startsWith(p))
      const next = old ? ENV_PREFIX + name.slice(old.length) : name
      if (old && Object.hasOwn(prior.env, next)) continue
      env[next] = setting
    }
    value.env = env
  }
  return value
}

export function editAntigravityConfig(prior, entry, uninstall) {
  const data = prior.trim() ? JSON.parse(prior) : {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object in the Antigravity config')
  const servers = Object.hasOwn(data, 'mcpServers') ? data.mcpServers : {}
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('mcpServers must be a JSON object')
  // JSON.parse keeps the last of two members with one name, and the edit below
  // works on the text. Refuse the file when the two would disagree.
  if (prior.trim()) {
    const top = members(prior, prior.indexOf('{'))
    const tables = top.filter(field => field.key === 'mcpServers')
    const names = tables.length === 1 ? members(prior, tables[0].value).map(field => field.key) : []
    if (tables.length > 1 || new Set(names).size < names.length) {
      throw new Error('The Antigravity config has duplicate keys. Remove the duplicates first')
    }
  }
  const isLegacy = key => LEGACY_PRODUCT_SLUGS.includes(key)
  const managed = key => key === PRODUCT_SLUG || isLegacy(key)
  // The entry kept on install: the current name, else the newest earlier name. The
  // installer owns its command and args; every other member stays as the person set it.
  const kept = uninstall ? null : [PRODUCT_SLUG, ...LEGACY_PRODUCT_SLUGS].find(key => Object.hasOwn(servers, key)) ?? null
  const value = kept ? carried(servers[kept], entry, kept !== PRODUCT_SLUG) : entry
  const others = Object.keys(servers).some(key => managed(key) && key !== kept)
  const matches = kept === PRODUCT_SLUG && JSON.stringify(servers[PRODUCT_SLUG]) === JSON.stringify(value)
  if (uninstall ? !Object.keys(servers).some(managed) : matches && !others) return prior
  if (!prior.trim()) return JSON.stringify({ mcpServers: { [PRODUCT_SLUG]: entry } }, null, 2) + '\n'

  const root = prior.indexOf('{')
  const top = members(prior, root)
  const table = top.findLast(field => field.key === 'mcpServers')
  if (uninstall && Object.keys(servers).every(managed)) {
    if (top.length === 1) return '{}' + (prior.match(/\r?\n$/)?.[0] ?? '')
    return remove(prior, root, top, table)
  }

  const open = table?.value ?? root
  let text = prior
  let fields = members(text, open)
  // Re-scan after each removal since it also takes one neighboring comma.
  let obsolete
  while ((obsolete = fields.find(field => managed(field.key) && field.key !== kept))) {
    text = remove(text, open, fields, obsolete)
    fields = members(text, open)
  }
  if (uninstall || matches) return text

  const newline = prior.includes('\r\n') ? '\r\n' : '\n'
  const unit = prior.trim().includes('\n') ? prior.match(/^([ \t]+)"/m)?.[1] ?? '  ' : ''
  const last = fields.at(-1)
  const indentAt = pos => text.slice(text.lastIndexOf('\n', pos) + 1, pos).match(/^[ \t]*/)[0]
  const indent = last ? indentAt(last.start) : indentAt(open) + unit
  const format = value => JSON.stringify(value, null, unit).replaceAll('\n', newline + indent)
  const existing = table && kept && fields.findLast(field => field.key === kept)
  if (existing) {
    // the key renamed where it stands (an earlier name), the entry's value rewritten
    const keyEnd = existing.start + /"(?:\\.|[^"\\])*"/y.exec(text.slice(existing.start))[0].length
    return text.slice(0, existing.start) + JSON.stringify(PRODUCT_SLUG) + text.slice(keyEnd, existing.value) + format(value) + text.slice(existing.end)
  }

  const at = last?.end ?? open + 1
  const key = table ? PRODUCT_SLUG : 'mcpServers'
  const added = table ? value : { [PRODUCT_SLUG]: value }
  const prefix = (last ? ',' : '') + (unit ? newline + indent : '')
  const rest = text.slice(at)
  const suffix = !last && unit && /^[ \t]*}/.test(rest) ? newline + indentAt(open) : ''
  return text.slice(0, at) + prefix + JSON.stringify(key) + (unit ? ': ' : ':') + format(added) + suffix + rest
}
