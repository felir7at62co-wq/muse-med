/** Synthetic local download using the same numeric IDs as the legacy production fixture. */
import { createHash } from 'node:crypto'

/** Request for one specific result on the official channel. */
export const officialRequest = { method: 'recover_video', params: { source: 'official', scriptId: 10, storyboardId: 51, taskId: 17 } }

/**
 * Build a result for the tool-pipeline fixture. No provider or account is involved.
 * @param bytes - Exact bytes saved under the fixture workspace.
 * @returns Historical observations and the workspace-relative path.
 */
export function officialReceipt(bytes: Uint8Array) {
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
  const identity = createHash('sha256').update(JSON.stringify(['0'.repeat(64), '10', '51', '17', sha256])).digest('hex')
  return { channel: 'jubian-official', method: 'recover_video', scriptId: '10', storyboardId: '51', taskId: '17',
    path: 'jubian-official/video-' + identity + '.mp4', bytes: bytes.length, media_type: 'video/mp4', sha256, reused: false,
    settlement: 'unverified', fileVerification: 'container_checked', playback: 'decoded', audio: 'unverified' }
}
