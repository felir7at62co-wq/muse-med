/** Outbound connect and keep-alive times come from the application and the launch environment. */
import { expect, it } from 'vitest'
import { OUTBOUND_TRANSPORT_DEFAULTS, outboundTransportOptions } from '../src/profile-boot.ts'

const DESKTOP = { connectTimeoutMs: 30_000, keepAliveTimeoutMs: 60_000 }

function environment(values: Record<string, string>) {
  return { get: (name: string) => (name in values ? { value: values[name] as string, source: 'process' as const } : undefined) }
}

it('connects within 30 seconds and keeps undici\'s own keep-alive unless the application names a longer one', () => {
  const reported: string[] = []
  expect(OUTBOUND_TRANSPORT_DEFAULTS).toEqual({ connectTimeoutMs: 30_000 })
  expect(outboundTransportOptions(environment({}), (message) => { reported.push(message) })).toEqual({ connectTimeoutMs: 30_000 })
  expect(outboundTransportOptions(environment({}), (message) => { reported.push(message) }, DESKTOP)).toEqual(DESKTOP)
  expect(reported).toEqual([])
})

it('takes whole millisecond values from the environment and keeps the default for one it cannot use', () => {
  const reported: string[] = []
  expect(outboundTransportOptions(environment({ DSH_HTTP_CONNECT_TIMEOUT_MS: ' 45000 ', DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS: '1.5' }),
    (message) => { reported.push(message) }, DESKTOP)).toEqual({ connectTimeoutMs: 45_000, keepAliveTimeoutMs: 60_000 })
  expect(outboundTransportOptions(environment({ DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS: 'soon' }), (message) => { reported.push(message) }))
    .toEqual({ connectTimeoutMs: 30_000 })
  expect(reported).toEqual([
    'DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS=1.5 is not a positive whole number of milliseconds; using 60000',
    'DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS=soon is not a positive whole number of milliseconds; keeping the default',
  ])
})
