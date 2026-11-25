// Muse: the one argument an approval shows for a call. Tool parameters are open objects, so a model can add any key:
// a tool shows its own argument or nothing, and a tool that moves money or changes a Bot or a group shows only
// what it asks itself.
const KEYS = new Map(Object.entries({
  bash: 'command', pwsh: 'command', exec_command: 'cmd', terminal_send: 'text',
  read: 'file_path', read_image: 'file_path', write: 'file_path', edit: 'file_path', str_replace_editor: 'path',
  glob: 'path', grep: 'path', web_fetch: 'url', web_search: 'query',
}))

// Tools with no argument that belongs on the card: what they ask is all the card says. A prefix names a family.
const SHOWS_NOTHING = new Set([
  'company_credit', 'spend_limit', 'approve_agent_action', 'create_bot', 'update_bot', 'im_send', 'message_bot', 'stop_bot',
  'create_group', 'update_group', 'delete_group', 'request_connector', 'request_secret',
  'save_capability', 'delete_capability', 'attach_capability', 'detach_capability',
])
const SHOWS_NOTHING_PREFIXES = ['jingliu_', 'company_', 'spend_']

// A command with a long run of blank lines would scroll its second half out of the box.
const closeUp = text => text.replace(/(?:[ \t]*\r?\n){3,}/gu, '\n\n')

/** @param arg reads one argument by name. @returns the argument whole, or undefined. A tool not listed shows its command, as DSH's own card does. */
export function approvalDetail(toolName, arg) {
  if (SHOWS_NOTHING.has(toolName) || SHOWS_NOTHING_PREFIXES.some(prefix => String(toolName).startsWith(prefix))) return undefined
  const value = arg(KEYS.has(toolName) ? KEYS.get(toolName) : 'command')
  return typeof value === 'string' && value.trim() !== '' ? closeUp(value) : undefined
}
