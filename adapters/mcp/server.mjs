import { createInterface } from 'node:readline'

import { PRODUCT_SLUG, PRODUCT_VERSION } from '../../server/product.mjs'
import { callTool, instructions, setClient, tools } from './tools.mjs'

const version = '2025-06-18'
const supported = new Set([version, '2025-03-26', '2024-11-05'])
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const fail = (id, code, message) => send({ id, error: { code, message } })

async function dispatch(line) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return fail(null, -32700, 'Parse error')
  }
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return fail(null, -32600, 'Invalid Request')
  }
  const { id, method, params } = request
  if (id === undefined) return // Includes notifications/initialized (no response).
  if (typeof id !== 'string' && typeof id !== 'number') return fail(null, -32600, 'Invalid Request ID')
  if (params !== undefined && !object(params)) return fail(id, -32602, 'Invalid params')

  switch (method) {
    case 'initialize':
      setClient(params?.clientInfo?.name)
      return send({ id, result: {
        protocolVersion: supported.has(params?.protocolVersion) ? params.protocolVersion : version,
        capabilities: { tools: {} },
        serverInfo: { name: PRODUCT_SLUG, version: PRODUCT_VERSION },
        instructions,
      } })
    case 'ping':
      return send({ id, result: {} })
    case 'tools/list':
      return send({ id, result: { tools } })
    case 'tools/call': {
      const tool = tools.find(({ name }) => name === params?.name)
      const args = params?.arguments
      if (!tool || (args !== undefined && !object(args))) return fail(id, -32602, 'Unknown tool or invalid arguments')
      return send({ id, result: await callTool(tool, args ?? {}) })
    }
    default:
      return fail(id, -32601, 'Method not found')
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  await dispatch(line)
}
