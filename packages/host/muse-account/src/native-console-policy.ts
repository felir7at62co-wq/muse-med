/** Desktop console actions and their minimum confirmation requirements. */

const reads: ReadonlySet<string> = new Set([
  'computers.list', 'connectors.calls', 'connectors.states',
  'data.adx', 'data.adx.themes', 'data.adx.works', 'data.boards', 'data.douyin', 'data.reserve', 'data.shortdramas',
  'feedback.get', 'feedback.list', 'generations.list',
  'knowledge.links', 'knowledge.list', 'knowledge.read',
  'people.list', 'quota.view', 'records.list', 'records.save',
  'scripts.categories.plan', 'scripts.count', 'scripts.list', 'scripts.read',
  'server.status', 'services.status', 'tasks.candidates', 'usage.overview', 'usage.person',
])

// Claim, assignment and release also require a server that handles ownership independently of scheduling.
const changes: ReadonlyMap<string, 'direct' | 'confirm' | 'feedback'> = new Map([
  ['data.collect', 'confirm'],
  ['data.reserve.add', 'direct'],
  ['data.reserve.remove', 'confirm'],
  ['data.settings', 'confirm'],
  ['data.topic', 'confirm'],
  ['feedback.archive', 'confirm'],
  ['feedback.handle', 'feedback'],
  ['knowledge.suggest', 'direct'],
  ['scripts.assign', 'confirm'],
  ['scripts.categories.apply', 'confirm'],
  ['scripts.claim', 'direct'],
  ['scripts.finalize', 'confirm'],
  ['scripts.lineage', 'direct'],
  ['scripts.release', 'confirm'],
  ['scripts.save', 'confirm'],
  ['scripts.shelve', 'confirm'],
  ['scripts.unfinal', 'confirm'],
])

/**
 * Check the exact name and operation kind before listing or executing a native console action.
 * @param name - Console ability name.
 * @param kind - Operation requested by the caller.
 * @returns Whether Desktop supports this operation. The current turn and server account must also allow it.
 */
export function isNativeConsoleAbility(name: string, kind: 'read' | 'change'): boolean {
  return (kind === 'read' && reads.has(name)) || (kind === 'change' && changes.has(name))
}

/**
 * Decide whether an admitted change needs an explicit one-time confirmation on Desktop.
 * @param name - Change admitted by the name, caller and account checks.
 * @param args - Arguments sent for preparation. A feedback status update can also send a reply or archive the entry.
 * @returns Whether the client requires confirmation in addition to any requirement from the server.
 */
export function requiresNativeConfirmation(name: string, args: Record<string, unknown>): boolean {
  const rule = changes.get(name)
  if (rule === 'feedback') {
    // The console forwards nonempty replies verbatim, including whitespace.
    return args.archive === true || (typeof args.reply === 'string' && args.reply.length > 0)
  }
  return rule === 'confirm'
}
