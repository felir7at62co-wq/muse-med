/** Cloud plugin logs reach the journal as one masked line each, at the configured level. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as journalLog from '../src/journal-log.ts'
import { maskSecrets } from '../src/journal-log.ts'

afterEach(() => { vi.restoreAllMocks() })

async function mounted(config: journalLog.Config = {}): Promise<{ ctx: Context; lines: string[] }> {
  const lines: string[] = []
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    lines.push(String(chunk))
    return true
  })
  const ctx = new Context()
  await ctx.plugin(journalLog, config)
  return { ctx, lines }
}

describe('journal exporter', () => {
  it('writes each message as one line with its syslog priority and logger name', async () => {
    const { ctx, lines } = await mounted()
    ctx.logger('compaction').info('compaction (%s): shadowed %d nodes', 'step pressure', 12)
    ctx.logger('compaction').warn('recovery did not reach its target')
    ctx.logger('ds-bot').error(new Error('steward failed\n    at decide (parts.js:1)'))
    expect(lines).toEqual([
      '<6>[info] compaction: compaction (step pressure): shadowed 12 nodes\n',
      '<4>[warn] compaction: recovery did not reach its target\n',
      expect.stringMatching(/^<3>\[error\] ds-bot: Error: steward failed ⏎ at decide \(parts\.js:1\)[^\n]*\n$/u),
    ])
  })

  it('writes nothing below the configured level', async () => {
    const { ctx, lines } = await mounted({ level: 'warn' })
    ctx.logger('x').info('quiet')
    ctx.logger('x').debug('quieter')
    ctx.logger('x').warn('loud')
    expect(lines).toEqual(['<4>[warn] x: loud\n'])
  })

  it('cuts long lines after masking', async () => {
    const { ctx, lines } = await mounted({ maxLength: 40 })
    ctx.logger('x').info('y'.repeat(100))
    expect(lines[0]).toBe(`${'<6>[info] x: '.padEnd(40, 'y')}…\n`)
  })

  it('stops writing when the plugin is disposed', async () => {
    const { ctx, lines } = await mounted()
    await ctx.fiber.dispose()
    ctx.logger('x').info('after')
    expect(lines).toEqual([])
  })
})

describe('masking', () => {
  it.each([
    ['provider key', 'upstream refused sk-abcdefghijklmnop1234 ok', 'upstream refused sk-… ok'],
    ['bearer token', 'Authorization: Bearer abc.def-ghi_jkl', 'Authorization: … …'],
    ['bearer alone', 'sent Bearer abcdefgh12345678', 'sent Bearer …'],
    ['jwt', 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig', 'token eyJ…'],
    ['url credentials', 'GET https://user:hunter22@example.test/x', 'GET https://user:…@example.test/x'],
    ['query token', 'GET /hook?access_token=abcd1234&x=1', 'GET /hook?access_token=…&x=1'],
    ['json secret', '{"app_secret":"abcd1234efgh"}', '{"app_secret":"…"}'],
    ['volcengine key', 'AKLTabcdefghijklmnopqrst used', 'AKLT… used'],
    ['private key', 'pem -----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY----- end', 'pem [private key] end'],
  ])('masks a %s', (_kind, input, output) => {
    expect(maskSecrets(input)).toBe(output)
  })

  it('leaves ordinary text, ids and short values alone', () => {
    const text = 'session 5c5a7bc2a152 compacted 267301 tokens; token count 12; key=a'
    expect(maskSecrets(text)).toBe(text)
  })
})
