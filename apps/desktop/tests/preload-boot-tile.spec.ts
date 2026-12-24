// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_IPC } from '../src/ipc.ts'
import { findMainTile, installMainTileReport } from '../src/preload-boot-tile.ts'

const electron = vi.hoisted(() => ({
  ipcRenderer: { on: vi.fn(), send: vi.fn() },
  webFrame: { getZoomFactor: vi.fn(() => 1) },
}))
vi.mock('electron', () => electron)

function tile(box: { left: number; top: number; size: number }): HTMLElement {
  const hero = document.createElement('span')
  hero.setAttribute('data-muse-poetry', '')
  const avatar = document.createElement('canvas')
  avatar.getBoundingClientRect = () => DOMRect.fromRect({ x: box.left, y: box.top, width: box.size, height: box.size })
  const decoration = document.createElement('span')
  decoration.setAttribute('aria-hidden', 'true')
  decoration.append(avatar)
  hero.append(decoration)
  return hero
}

beforeEach(() => {
  electron.webFrame.getZoomFactor.mockReturnValue(1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] })
})
afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('waits for the particle canvas and reports its box in zoomed device pixels', async () => {
  electron.webFrame.getZoomFactor.mockReturnValue(1.25)
  const found = findMainTile(6000)
  document.body.append(tile({ left: 110, top: 124, size: 60 }))
  await vi.advanceTimersByTimeAsync(40)
  await expect(found).resolves.toEqual({ x: 175, y: 192.5, size: 75 })
})

it('reports null when the greeting does not appear before the deadline', async () => {
  const found = findMainTile(6000)
  await vi.advanceTimersByTimeAsync(6000)
  await expect(found).resolves.toBeNull()
})

it('ignores an inactive greeting and fades out when a session is restored without waiting for the timeout', async () => {
  const inactive = tile({ left: 100, top: 120, size: 46 })
  inactive.hidden = true
  const resumed = document.createElement('div')
  resumed.dataset.conversationContent = ''
  resumed.dataset.contentPhase = 'settling'
  resumed.getBoundingClientRect = () => DOMRect.fromRect({ width: 720, height: 650 })
  document.body.append(inactive, resumed)
  const found = findMainTile(6000)
  await vi.advanceTimersByTimeAsync(40)
  resumed.dataset.contentPhase = 'active'
  await vi.advanceTimersByTimeAsync(40)
  await expect(found).resolves.toBeNull()
})

it('answers each main-process request with its own id', async () => {
  installMainTileReport()
  const request = electron.ipcRenderer.on.mock.calls.find(([channel]) => channel === DESKTOP_IPC.mainTileRequest)![1] as
    (event: unknown, id: unknown, timeoutMs: unknown) => void
  document.body.append(tile({ left: 110, top: 76, size: 60 }))
  request({}, 'not-a-number', 6000)
  request({}, 4, 6000)
  await vi.advanceTimersByTimeAsync(40)
  expect(electron.ipcRenderer.send.mock.calls).toEqual([[DESKTOP_IPC.mainTile, 4, { x: 140, y: 106, size: 60 }]])
})
