/** Host-only preparation, revalidation, and receipt projection for allowlisted official operations. */
import { prepareOfficialChange as parseChange, type OfficialChange } from './official-change-input.ts'
export { officialChangeNames, describeOfficialChange, type OfficialChange } from './official-change-input.ts'
export { verifyOfficialTarget, buildOfficialChangeRequest } from './official-change-target.ts'
export { summarizeOfficialChange } from './official-change-receipt.ts'

/**
 * Validate and normalize private proposal fields without authorizing a call.
 * @param name - Exact provider operation.
 * @param args - Local JSON input with explicit project and version IDs.
 * @returns A host-only proposal for target verification and separate approval.
 * @throws INVALID_ARGS for unknown methods or unsupported input.
 */
export function prepareOfficialChange(name: string, args: unknown): OfficialChange {
  return parseChange(name, args)
}
