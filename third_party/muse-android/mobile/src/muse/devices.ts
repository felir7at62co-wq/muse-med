// Muse: the computers the signed-in person can use from the phone, as the gateway's
// 「我的电脑」 lists them. A computer the app links to is kept in the app's computer list
// (store.ts) with `server` = the gateway and `hostDeviceId` = the gateway's installation id;
// `hostKey` marks it as a gateway computer instead of a paired one.
import { MUSE_ORIGIN, museFetch, refusedSession } from './session.ts'
import type { SavedComputer } from '../store.ts'

/** `hostKey` of a computer reached through the Muse gateway. */
export const GATEWAY_HOST_KEY = 'muse-gateway'

export interface MuseComputer {
  id: string
  name: string
  online: boolean
  lastSeenAt: string | null
}

export class DevicesError extends Error {
  readonly code: 'signed-out' | 'unreachable' | 'failed'
  constructor(code: 'signed-out' | 'unreachable' | 'failed', message: string) {
    super(message)
    this.code = code
  }
}

/**
 * Reads the person's computers from the gateway, online ones first.
 * @returns The computers.
 */
export async function listMuseComputers(): Promise<MuseComputer[]> {
  let response: Response
  try {
    response = await museFetch('/api/desktop/devices')
  } catch {
    throw new DevicesError('unreachable', 'gateway unreachable')
  }
  if (refusedSession(response.status, response.url)) throw new DevicesError('signed-out', 'signed out')
  const body = await response.json().catch(() => null) as { devices?: unknown } | null
  if (!response.ok || !Array.isArray(body?.devices)) throw new DevicesError('failed', `devices ${response.status}`)
  const computers: MuseComputer[] = []
  for (const item of body.devices as Record<string, unknown>[]) {
    if (typeof item?.id !== 'string') continue
    computers.push({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() !== '' ? item.name : '电脑',
      online: item.state === 'online',
      lastSeenAt: typeof item.lastSeenAt === 'string' ? item.lastSeenAt : null,
    })
  }
  return computers.sort((a, b) => Number(b.online) - Number(a.online))
}

/**
 * The app's record of a gateway computer.
 * @param computer - A computer from listMuseComputers().
 * @returns The record the team link opens.
 */
export function savedComputerOf(computer: MuseComputer): SavedComputer {
  return { server: MUSE_ORIGIN, hostDeviceId: computer.id, hostKey: GATEWAY_HOST_KEY, name: computer.name }
}

/**
 * Whether a saved computer is reached through the Muse gateway.
 * @param computer - A saved computer.
 * @returns True for a gateway computer.
 */
export function isGatewayComputer(computer: Pick<SavedComputer, 'hostKey'>): boolean {
  return computer.hostKey === GATEWAY_HOST_KEY
}
