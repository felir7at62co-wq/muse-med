/** Confirmation of paid work, shared by the tools that submit it. @module */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Dependencies } from './index.ts'

/**
 * Confirm paid work before it is submitted. With a spending rule the Host decides: work below the owner's limit
 * goes ahead without a question, anything else is asked on the owner's card; without one every paid submission
 * is an ordinary approval.
 * @param deps - the Host's approval channels.
 * @param exec - the tool call that would pay.
 * @param reason - the card text: what is bought and the quote.
 * @param fen - the quoted cost in fen for the whole submission, or undefined when it is not known.
 * @param refused - what an ordinary refusal says.
 * @throws {HarnessError} `JINGLIU_APPROVAL_REQUIRED` when the work was not confirmed or may not be asked about.
 */
export async function confirmPaid(
  deps: Dependencies, exec: ToolRunContext, reason: string, fen: number | undefined, refused: string,
): Promise<void> {
  if (deps.approveSpend === undefined) {
    if (!await deps.approve(exec, reason)) throw new HarnessError(refused, 'JINGLIU_APPROVAL_REQUIRED')
  } else {
    const stopped = await deps.approveSpend(exec, reason, fen)
    if (stopped !== undefined) throw new HarnessError(stopped, 'JINGLIU_APPROVAL_REQUIRED')
  }
  exec.signal.throwIfAborted()
}
