// The old names remain fallbacks for 0.2. The mod runtime requires literal names
// at its environment-read call sites so it can enumerate the accessed variables.
export const legacyBridgeEnv = (name) => `EDIT_IN_CLAUDE_${name.slice(name.indexOf('_') + 1)}`

export async function readLaunchEnv($) {
  const server = await $.env.get('MARKITRIGHT_SERVER').catch(() => undefined)
    ?? await $.env.get('EDIT_IN_CLAUDE_SERVER').catch(() => undefined)
  const node = await $.env.get('MARKITRIGHT_NODE').catch(() => undefined)
    ?? await $.env.get('EDIT_IN_CLAUDE_NODE').catch(() => undefined)
  return { server, node }
}
