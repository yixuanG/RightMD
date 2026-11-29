// The earlier names remain fallbacks, newest first: RIGHTMD_*, then MARKITRIGHT_*
// (0.2), then EDIT_IN_CLAUDE_* (0.1). The mod runtime requires literal names at its
// environment-read call sites so it can enumerate the accessed variables.
export const legacyBridgeEnvs = (name) => {
  const suffix = name.slice(name.indexOf('_') + 1)
  return [`MARKITRIGHT_${suffix}`, `EDIT_IN_CLAUDE_${suffix}`]
}

export async function readLaunchEnv($) {
  const server = await $.env.get('RIGHTMD_SERVER').catch(() => undefined)
    ?? await $.env.get('MARKITRIGHT_SERVER').catch(() => undefined)
    ?? await $.env.get('EDIT_IN_CLAUDE_SERVER').catch(() => undefined)
  const node = await $.env.get('RIGHTMD_NODE').catch(() => undefined)
    ?? await $.env.get('MARKITRIGHT_NODE').catch(() => undefined)
    ?? await $.env.get('EDIT_IN_CLAUDE_NODE').catch(() => undefined)
  return { server, node }
}
