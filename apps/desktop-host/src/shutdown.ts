/** Complete Host teardown and acknowledge it before releasing the child process. */
import { DESKTOP_HOST_SHUTDOWN_GRACE_MS } from './host-protocol.ts'

/**
 * Stop a booted application before acknowledging shutdown and exiting the Host.
 * @param application - The application startup result; startup failure retains its diagnostic exit.
 * @param acknowledge - Send the shutdown acknowledgement and wait for IPC delivery.
 * @param drainStartup - Queue behind initial profile reloads before disposing the same plugins.
 * @returns Completion without an explicit exit only when startup failed.
 * @throws When application teardown or acknowledgement fails; neither failure authorizes an exit.
 */
export async function shutdownDesktopHost<T extends { readonly shutdown: { shutdown(code: number): Promise<void> } }>(
  application: Promise<T>,
  acknowledge: () => Promise<void>,
  drainStartup?: (running: T) => Promise<void> | undefined,
): Promise<void> {
  const deadline = drainStartup && setTimeout(() => {
    console.error('desktop host: timed out draining startup and shutdown')
    process.exit(1)
  }, DESKTOP_HOST_SHUTDOWN_GRACE_MS)
  let running: T | undefined
  try {
    running = await application.catch(() => undefined)
    if (running !== undefined) {
      try {
        if (drainStartup) await drainStartup(running)
      } finally {
        await running.shutdown.shutdown(Number(process.exitCode ?? 0))
      }
    }
    await acknowledge()
  } finally {
    clearTimeout(deadline)
  }
  if (process.connected) {
    if (process.disconnect === undefined) throw new Error('desktop host: connected IPC has no disconnect method')
    process.disconnect()
  }
  // Disposed plugins may retain event-loop handles after their owned work has stopped.
  if (running !== undefined) process.exit()
}
