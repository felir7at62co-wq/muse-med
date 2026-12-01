import { expect, it } from 'vitest'
import { desktopDeviceName } from '../src/device-name.ts'

const fail = (): string => { throw new Error('unavailable') }

it('names a Mac by its computer name, because its host name is often localhost', () => {
  expect(desktopDeviceName({ platform: 'darwin', readComputerName: () => "Ylk's Mac\n", readHostname: () => 'localhost' }))
    .toBe("Ylk's Mac")
})

it('names Windows and Linux by their host name without asking for a computer name', () => {
  expect(desktopDeviceName({ platform: 'win32', readComputerName: fail, readHostname: () => 'CHINAMI-57T3CUE' })).toBe('CHINAMI-57T3CUE')
  expect(desktopDeviceName({ platform: 'linux', readComputerName: fail, readHostname: () => 'render-01' })).toBe('render-01')
})

it('tells development builds from several checkouts apart', () => {
  const mac = { platform: 'darwin' as const, readComputerName: () => "Ylk's Mac", readHostname: () => 'localhost' }
  expect(desktopDeviceName({ ...mac, developmentCheckout: '/Users/Admin/工作间/aa muse-med dev' }))
    .toBe("Ylk's Mac · 开发版 · aa muse-med dev")
  expect(desktopDeviceName({ ...mac, developmentCheckout: '/Users/Admin/.codex/worktrees/muse-feishu-owner-dm-default-20261127' }))
    .toBe("Ylk's Mac · 开发版 · muse-feishu-owner-dm-default-20261127")
})

it('falls back to the host name, and leaves the name to the account plugin when only localhost is known', () => {
  expect(desktopDeviceName({ platform: 'darwin', readComputerName: fail, readHostname: () => 'studio.local' })).toBe('studio.local')
  expect(desktopDeviceName({ platform: 'darwin', readComputerName: () => ' ', readHostname: () => 'LOCALHOST' })).toBeUndefined()
  expect(desktopDeviceName({ platform: 'linux', readComputerName: fail, readHostname: fail })).toBeUndefined()
})

it('removes control characters and fits the gateway limit of 80 characters', () => {
  const name = desktopDeviceName({ platform: 'win32', readComputerName: fail, readHostname: () => `A\tB${'x'.repeat(100)}`,
    developmentCheckout: '/repo/checkout' })
  const suffix = ' · 开发版 · checkout'
  expect(name).toBe(`AB${'x'.repeat(78 - suffix.length)}${suffix}`)
})

it('keeps the development label and checkout when a long computer name is shortened', () => {
  const mac = { platform: 'darwin' as const, readComputerName: () => '🎞️'.repeat(40), readHostname: fail }
  const first = desktopDeviceName({ ...mac, developmentCheckout: '/repo/storyboard' })
  const second = desktopDeviceName({ ...mac, developmentCheckout: '/repo/editing' })
  expect(first).toMatch(/ · 开发版 · storyboard$/u)
  expect(second).toMatch(/ · 开发版 · editing$/u)
  expect(first?.length).toBeLessThanOrEqual(80)
  expect(first?.isWellFormed()).toBe(true)
})
