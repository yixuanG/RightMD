import { LEGACY_PRODUCT_SLUG, PRODUCT_SLUG } from '../server/product.mjs'

const key = /(?:[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*')/
const dottedKey = String.raw`${key.source}(?:\s*\.\s*${key.source})*`
const table = new RegExp(String.raw`^\s*(\[\[?)\s*(${dottedKey})\s*(\]\]?)\s*(?:#.*)?$`)
const assignment = new RegExp(String.raw`^\s*(${dottedKey})\s*=`)
const trivia = /^\s*(?:#.*)?$/
const managed = new Set([PRODUCT_SLUG, LEGACY_PRODUCT_SLUG])

function unquote(key) {
  if (key.startsWith('"')) {
    try {
      return JSON.parse(key)
    } catch {
      return key
    }
  }
  return key.startsWith("'") ? key.slice(1, -1) : key
}

const parts = (value) => value.match(new RegExp(key.source, 'g')).map(unquote)

// Track table boundaries while skipping quoted values and multiline arrays.
// Keep the original lines so slices outside the edited tables are unchanged.
function tables(lines) {
  const headers = []
  let quoted = ''
  let stringLine
  const containers = []
  for (const [start, line] of lines.entries()) {
    const header = !quoted && !containers.length && table.exec(line.trimEnd())
    if (header && header[1].length === header[3].length) {
      headers.push({ start, keys: parts(header[2]) })
      continue
    }
    // A line that opens like a table header but is not one: where the next table
    // starts is unknown, so no table before it can be safely replaced or removed.
    if (!quoted && !containers.length && /^\s*\[/.test(line) && !assignment.test(line)) {
      throw new Error(`line ${start + 1} is not a valid table header; fix the file first, nothing was changed`)
    }
    const parent = headers.at(-1)?.keys ?? []
    const field = !quoted && !containers.length && parent.length < 2 && assignment.exec(line)
    if (field) {
      const [scope, name] = [...parent, ...parts(field[1])]
      if (scope === 'mcp_servers' && !name) throw new Error('Use an [mcp_servers] table instead of an inline MCP config')
      if (scope === 'mcp_servers' && managed.has(name)) {
        throw new Error(`Define ${name} in its own [mcp_servers.${name}] table`)
      }
    }
    for (let i = 0; i < line.length; i++) {
      const char = line[i]
      if (quoted) {
        if (quoted[0] === '"' && char === '\\') {
          i++
        } else if (line.startsWith(quoted, i)) {
          i += quoted.length - 1
          if (quoted.length === 3) while (line[i + 1] === char) i++
          quoted = ''
        }
      } else if (char === '#') {
        break
      } else if (char === '"' || char === "'") {
        const triple = char.repeat(3)
        stringLine = start + 1
        quoted = line.startsWith(triple, i) ? triple : char
        i += quoted.length - 1
      } else if (char === '[' || char === '{') {
        containers.push({ end: char === '[' ? ']' : '}', line: start + 1 })
      } else if (char === ']' || char === '}') {
        if (containers.pop()?.end !== char) throw new Error(`line ${start + 1}: unexpected ${char}`)
      }
    }
    if (quoted.length === 1) throw new Error(`line ${stringLine}: unterminated string`)
  }
  if (quoted) throw new Error(`line ${stringLine}: unterminated multiline string`)
  if (containers.length) throw new Error(`line ${containers.at(-1).line}: unterminated array or inline table`)
  return headers
}

export function editCodexConfig(input, entry, uninstall) {
  const bom = input.startsWith('\uFEFF') ? '\uFEFF' : ''
  const source = input.slice(bom.length)
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const newline = source.match(/\r?\n/)?.[0] ?? '\n'
  const block = [
    `[mcp_servers.${PRODUCT_SLUG}]`,
    `command = ${JSON.stringify(entry.command)}`,
    `args = ${JSON.stringify(entry.args)}`,
    '',
  ].join(newline)
  const sections = tables(lines)
  let cursor = 0
  let updated = bom
  let replaced = false
  for (const [index, { start, keys }] of sections.entries()) {
    if (keys[0] !== 'mcp_servers' || !managed.has(keys[1])) continue
    updated += lines.slice(cursor, start).join('')
    cursor = sections[index + 1]?.start ?? lines.length
    while (cursor > start + 1 && trivia.test(lines[cursor - 1].trimEnd())) cursor--
    if (!uninstall && !replaced && keys.length === 2) {
      updated += block
      replaced = true
    }
  }
  updated += lines.slice(cursor).join('')
  if (!uninstall && !replaced) {
    if (updated.length > bom.length && !updated.endsWith('\n')) updated += newline
    updated += block
  }
  return updated
}
