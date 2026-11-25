// Muse: the one argument an approval shows for a call. Tool parameters are open objects, so a model can add any key:
// a tool shows its own argument or nothing, and a tool that moves money shows only what it asks itself.
const KEYS = new Map(Object.entries({
  company_credit: null,
  bash: 'command', pwsh: 'command', exec_command: 'cmd', terminal_send: 'text',
  read: 'file_path', read_image: 'file_path', write: 'file_path', edit: 'file_path', str_replace_editor: 'path',
  glob: 'path', grep: 'path', web_fetch: 'url', web_search: 'query',
}))

/** @param arg reads one argument by name. @returns the argument whole, or undefined. A tool not listed shows its command, as DSH's own card does. */
export function approvalDetail(toolName, arg) {
  const key = KEYS.has(toolName) ? KEYS.get(toolName) : 'command'
  const value = key === null ? undefined : arg(key)
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}
