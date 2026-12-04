/** Complete Host teardown and acknowledge it before releasing the child process. */

/**
 * Stop a booted application before acknowledging shutdown and exiting the Host.
 * @param application - The application startup result; startup failure retains its diagnostic exit.
 * @param acknowledge - Send the shutdown acknowledgement on the private IPC channel.
 * @param confirmReceipt - Wait for Main to confirm receipt when requested in its shutdown message.
 * @returns Completion without an explicit exit when startup failed.
 * @throws If sending the acknowledgement fails.
 */
export async function shutdownDesktopHost(
  application: Promise<{ readonly shutdown: { shutdown(code: number, failureCode: number): Promise<void> } }>,
  acknowledge: () => Promise<void>,
  confirmReceipt: boolean,
): Promise<void> {
  const running = await application.catch(() => undefined)
  if (running === undefined) return
  await running.shutdown.shutdown(0, 1)
  if (process.connected) {
    if (confirmReceipt) {
      const receipt = Promise.withResolvers<void>()
      const received = (message: unknown): void => {
        if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'shutdown-received') receipt.resolve()
      }
      process.on('message', received)
      process.once('disconnect', receipt.resolve)
      try {
        await acknowledge()
        await receipt.promise
      } finally {
        process.off('message', received)
        process.off('disconnect', receipt.resolve)
      }
    } else {
      await acknowledge()
    }
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The IPC channel may close while awaiting the receipt.
    if (process.connected) {
      if (process.disconnect === undefined) throw new Error('desktop host: connected IPC has no disconnect method')
      process.disconnect()
    }
  }
  // Disposed plugins may retain event-loop handles after their owned work has stopped.
  process.exit()
}
