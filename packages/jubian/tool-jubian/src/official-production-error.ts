/** Local, fixed diagnostics for approvals and single-dispatch receipts. Never forward an upstream error body. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

const failures = {
  ABORTED: 'The operation stopped. Check any existing receipt before continuing.',
  INVALID_ARGS: 'Check the official operation and fields with describe.',
  JUBIAN_MCP_APPROVAL: 'The owner did not confirm this exact operation. Nothing was submitted.',
  JUBIAN_MCP_PREVIEW: 'Prepare a new preview in this conversation with the same login and key.',
  JUBIAN_MCP_TARGET_UNVERIFIED: 'Check this project, storyboard and its current assets before preparing a change.',
  JUBIAN_MCP_TARGET_CHANGED: 'The saved target or quote changed. Review the new details before approving.',
  JUBIAN_MCP_QUOTE: 'The price, selected model, references or available funds could not be verified.',
  JUBIAN_MCP_LEDGER: 'The local receipt cannot be verified. Check the original order before doing anything else.',
  JUBIAN_MCP_SCOPE: 'This turn is limited to reporting the submitted operation. Wait for a new user request.',
  JUBIAN_MCP_PROJECT: 'The selected project differs from the current workspace. Check the binding first.',
  JUBIAN_MCP_PERMISSION: 'This operation requires an explicit grant for the current material.',
}

/** A safe diagnostic across the local credential boundary. */
export class OfficialProductionError extends HarnessError {
  constructor(code: keyof typeof failures) {
    super(failures[code], code)
    this.name = code === 'ABORTED' ? 'AbortError' : 'OfficialProductionError'
  }
}
