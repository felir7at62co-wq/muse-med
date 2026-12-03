/**
 * Explain a refused invocation only after its submission path proves that it sent no paid request.
 * @param keys - Frozen preview keys supplied in this invocation.
 * @param reason - The locally verified submission blocker.
 * @param next - Read-only follow-up for this blocker.
 * @returns A machine-readable receipt carried by the existing tool error.
 */
export function unsentVideoReceipt(
  keys: readonly string[], reason: 'prior_or_ambiguous_task' | 'previous_preflight_unsent', next: string,
): string {
  return JSON.stringify({ status: 'not_sent', put_sent: false, reason,
    results: keys.map(idempotency_key => ({ idempotency_key, task_id: null })),
    next: `本次没有提交付费生成，等待不会启动本次出片。保留原预览和原键。${next}` })
}
