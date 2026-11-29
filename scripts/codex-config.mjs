import { LEGACY_PRODUCT_SLUGS, PRODUCT_SLUG } from '../server/product.mjs'

import { readToml } from './toml.mjs'

const trivia = /^\s*(?:#.*)?$/
// This name and every earlier one: an install leaves one table, an uninstall none.
const managed = new Set([PRODUCT_SLUG, ...LEGACY_PRODUCT_SLUGS])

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
  const sections = readToml(source, ([scope, name], line, depth) => {
    if (scope === 'mcp_servers' && !name) throw new Error(`line ${line}: Use an [mcp_servers] table instead of an inline MCP config`)
    if (depth < 2 && scope === 'mcp_servers' && managed.has(name)) {
      throw new Error(`line ${line}: Define ${name} in its own [mcp_servers.${name}] table`)
    }
  })
  let cursor = 0
  let updated = bom
  let replaced = false
  for (const [index, { start, keys, array }] of sections.entries()) {
    if (array && keys[0] === 'mcp_servers' && keys.length < 3) {
      throw new Error(`line ${start + 1}: Use [mcp_servers.<name>] tables instead of an array of MCP servers`)
    }
    if (keys[0] !== 'mcp_servers' || !managed.has(keys[1])) continue
    updated += lines.slice(cursor, start).join('')
    const next = sections[index + 1]
    cursor = next?.start ?? lines.length
    // Comments right above the next table belong to it, unless that table goes
    // too. At the end of the file they are ours.
    const kept = next && !(next.keys[0] === 'mcp_servers' && managed.has(next.keys[1]))
    while (kept && cursor > start + 1 && trivia.test(lines[cursor - 1].trimEnd())) cursor--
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
