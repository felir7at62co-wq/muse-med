// Only the official plugin reads or writes credentials. A saved key does not prove access.
export function jubianKeyState(status) {
  if (status?.state === 'signed-out' || status?.state === 'disabled') return status.state
  if (typeof status?.owner !== 'string' || !status.owner.trim()) return 'unavailable'
  if (status.state === 'configured' || status.state === 'verified' || status.state === 'missing') return status.state
  return 'unavailable'
}

// Route common shell names and the legacy credential aliases to Settings as well.
export const isJubianKeyName = name => /^JUBIAN(?:AI)?(?:_OFFICIAL|_ADMIN)?(?:_MCP)?_(?:API_?KEY|KEY|(?:ACCESS_|API_)?TOKEN)$/i.test(name)
