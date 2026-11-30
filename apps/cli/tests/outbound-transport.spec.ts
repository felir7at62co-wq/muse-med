/** Outbound connect and keep-alive times come from the launch environment, with defaults longer than undici's own. */
import { expect, it } from 'vitest'
import { OUTBOUND_TRANSPORT_DEFAULTS, outboundTransportOptions } from '../src/profile-boot.ts'

function environment(values: Record<string, string>) {
  return { get: (name: string) => (name in values ? { value: values[name] as string, source: 'process' as const } : undefined) }
}

it('uses 30 second connects and 60 second keep-alive when the environment names neither', () => {
  const reported: string[] = []
  expect(outboundTransportOptions(environment({}), (message) => { reported.push(message) })).toEqual(OUTBOUND_TRANSPORT_DEFAULTS)
  expect(OUTBOUND_TRANSPORT_DEFAULTS).toEqual({ connectTimeoutMs: 30_000, keepAliveTimeoutMs: 60_000 })
  expect(reported).toEqual([])
})

it('takes whole millisecond values from the environment and keeps the default for one it cannot use', () => {
  const reported: string[] = []
  expect(outboundTransportOptions(environment({ DSH_HTTP_CONNECT_TIMEOUT_MS: ' 45000 ', DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS: '1.5' }),
    (message) => { reported.push(message) })).toEqual({ connectTimeoutMs: 45_000, keepAliveTimeoutMs: 60_000 })
  expect(reported).toEqual(['DSH_HTTP_KEEP_ALIVE_TIMEOUT_MS=1.5 is not a positive whole number of milliseconds; using 60000'])
})
