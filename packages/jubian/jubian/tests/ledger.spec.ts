import { createHash } from 'node:crypto'
import fs, { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JubianLedger } from '../src/ledger.ts'
import type { JubianLedgerBegin } from '../src/ledger.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'jubian-ledger-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('JubianLedger', () => {
  const intent = { idempotencyKey: 'original', method: 'storyboard_save', requestSha256: 'sha256:test' } as const
  const accepted = { httpStatus: 200, applicationCode: 0, responseSha256: 'sha256:response', outcome: 'accepted' } as const

  it.each(['daily', 'video-reservations'])('locates a NUL in %s without exposing a row, key or user path', async (source) => {
    const ledger = new JubianLedger({ root })
    const dir = source === 'daily' ? root : join(root, source)
    await mkdir(dir, { recursive: true })
    const file = '2026-12-01.ndjson'
    const prefix = '\r\n{"phase":"metadata","idempotency_key":"私密🔑"}\r\n{"secret":"隐藏'
    const bytes = Buffer.from(prefix + '\0more-private"}\n')
    await writeFile(join(dir, file), bytes)
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const error = await ledger.unresolved().catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
    expect(String(error)).toContain(source + '/' + file)
    expect(String(error)).toContain('line=3')
    expect(String(error)).toContain(`byte_offset=${Buffer.byteLength(prefix)}`)
    expect(String(error)).toContain(`bytes=${bytes.length}`)
    expect(String(error)).toContain(digest)
    expect(String(error)).not.toMatch(/私密|隐藏|secret|more-private|\0/)
    expect(String(error)).not.toContain(root)
    const prepare = vi.fn(async () => intent)
    await expect(ledger.beginChecked(intent.idempotencyKey, prepare)).rejects.toThrow('NUL')
    await expect(ledger.beginManyChecked([intent.idempotencyKey], async () => [await prepare()])).rejects.toThrow('NUL')
    expect(prepare).not.toHaveBeenCalled()
    expect(await readFile(join(dir, file))).toEqual(bytes)
  })

  it.each([
    ['empty', ''], ['blank', ' \r\n\t'], ['truncated', '{"phase":"begin","idempotency_key":"secret'],
    ['wrong type', '[]\n'], ['null', 'null\n'], ['missing identity', '{}\n'],
    ['incomplete intent', '{"phase":"begin","idempotency_key":"secret"}\n'],
    ['unknown event', '{"phase":"bogus","idempotency_key":"secret"}\n'],
    ['invalid UTF-8', Buffer.concat([Buffer.from('{"phase":"metadata","idempotency_key":"'), Buffer.from([0xff]), Buffer.from('"}\n')])],
  ] as const)('blocks an unreadable history (%s) instead of admitting a fresh key', async (_, data) => {
    const ledger = new JubianLedger({ root })
    const file = join(root, 'secret-name.ndjson')
    await writeFile(file, data)
    await expect(ledger.find('new')).rejects.toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
    await expect(ledger.begin(intent)).rejects.toThrow(/保留原文件/)
    await expect(ledger.records()).rejects.not.toThrow(/secret/)
    expect(await readFile(file)).toEqual(Buffer.from(data))
  })

  it('keeps a complete final row without LF and separates the next write without rewriting earlier bytes', async () => {
    const ledger = new JubianLedger({ root })
    const first = await ledger.begin(intent)
    const file = (await ledger.files())[0]!
    const bytes = await readFile(file)
    await writeFile(file, bytes.subarray(0, -1))
    await ledger.settle(intent.idempotencyKey, accepted)
    expect((await readFile(file)).subarray(0, bytes.length)).toEqual(bytes)
    expect(await new JubianLedger({ root }).find(intent.idempotencyKey)).toMatchObject({
      record_id: first.record.record_id, outcome: 'accepted',
    })
  })

  it('refuses settlement over damaged data and resumes only from the verified original journal', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin(intent)
    const path = (await ledger.files())[0]!
    const original = await readFile(path)
    const broken = Buffer.concat([original, Buffer.from('{"phase":"set')])
    await writeFile(path, broken)
    await expect(ledger.settle(intent.idempotencyKey, accepted)).rejects.toThrow(/settle.*line=2/)
    expect(await readFile(path)).toEqual(broken)
    await writeFile(path, original)
    const restarted = new JubianLedger({ root })
    expect(await restarted.begin(intent)).toMatchObject({ replayed: true, record: { outcome: null } })
    expect(await restarted.unresolved()).toHaveLength(1)
    await restarted.settle(intent.idempotencyKey, accepted)
    expect(await ledger.unresolved()).toEqual([])
  })

  it('does not publish interrupted staging data or lose concurrent events in either journal', async () => {
    const ledger = new JubianLedger({ root })
    const other = new JubianLedger({ root })
    await ledger.begin(intent)
    const file = (await ledger.files())[0]!
    const leftover = file + '.abandoned.tmp'
    await writeFile(leftover, Buffer.alloc(40))
    const keys = Array.from({ length: 8 }, (_, index) => `video-${index}`)
    await Promise.all(keys.map(async (key, index) => {
      const writer = index % 2 ? ledger : other
      await writer.begin({ ...intent, idempotencyKey: key, method: 'storyboard_native_submit' })
      await writer.settle(key, accepted)
    }))
    expect((await ledger.records()).filter(row => row.outcome === 'accepted')).toHaveLength(keys.length)
    expect(await ledger.unresolved()).toMatchObject([{ idempotency_key: 'original' }])
    const reserved = join(root, 'video-reservations')
    expect(await readdir(reserved)).toEqual([basename(file)])
    expect((await readFile(join(reserved, basename(file)), 'utf8')).trim().split('\n')).toHaveLength(keys.length)
    expect(await readFile(leftover)).toEqual(Buffer.alloc(40))
  })

  it('leaves the previous file readable when publishing a staged append fails', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin(intent)
    const file = (await ledger.files())[0]!
    const before = await readFile(file)
    const rename = vi.spyOn(fs, 'rename').mockImplementationOnce(async (staged) => {
      expect((await readFile(staged)).subarray(0, before.length)).toEqual(before)
      expect(await readFile(file)).toEqual(before)
      throw Object.assign(new Error('private path'), { code: 'EBUSY' })
    })
    try {
      const failure = await ledger.settle(intent.idempotencyKey, accepted).catch((error: unknown) => error)
      expect(failure).toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
      expect(String(failure)).toContain('COMMIT_FAILED:EBUSY')
      expect(String(failure)).not.toContain('private path')
    } finally { rename.mockRestore() }
    expect(await readdir(root)).toEqual([basename(file)])
    expect(await readFile(file)).toEqual(before)
    expect(await new JubianLedger({ root }).begin(intent)).toMatchObject({ replayed: true, record: { outcome: null } })
  })

  it('does not publish an intent, batch or settlement that a subsequent lookup could not read', async () => {
    const ledger = new JubianLedger({ root })
    const invalid = { ...intent, idempotencyKey: 'bad', requestSha256: ' ' }
    await expect(ledger.begin(invalid)).rejects.toThrow('INVALID_NEW_RECORD')
    await expect(ledger.beginManyChecked(['original', 'bad'], async () => [intent, invalid]))
      .rejects.toThrow('INVALID_NEW_RECORD')
    expect(await ledger.files()).toEqual([])
    await ledger.begin(intent)
    const file = (await ledger.files())[0]!
    const before = await readFile(file)
    await expect(ledger.settle(' ', accepted)).rejects.toThrow('INVALID_NEW_RECORD')
    expect(await readFile(file)).toEqual(before)
    expect(await ledger.unresolved()).toMatchObject([{ idempotency_key: 'original' }])
  })

  it('does not expose a directory path or report no orders after a failed enumeration', async () => {
    const ledger = new JubianLedger({ root })
    await writeFile(join(root, 'video-reservations'), 'not a directory')
    const failure = await ledger.unresolved().catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
    expect(String(failure)).toMatch(/source=video-reservations;.*LIST_FAILED:ENOTDIR/)
    expect(String(failure)).not.toContain(root)
  })

  it('distinguishes an unreadable existing journal from missing history or an unavailable staging location', async () => {
    const ledger = new JubianLedger({ root })
    const denied = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error(root), { code: 'EACCES' }))
    try { await expect(ledger.begin(intent)).rejects.toThrow('READ_FAILED:EACCES') }
    finally { denied.mockRestore() }
    const staging = vi.spyOn(fs, 'open').mockRejectedValueOnce(new Error(root))
    try { await expect(ledger.begin(intent)).rejects.toThrow('STAGE_FAILED') }
    finally { staging.mockRestore() }
    expect(await ledger.files()).toEqual([])
    await mkdir(join(root, '2026-12-11.ndjson'))
    await expect(ledger.records()).rejects.toThrow('READ_FAILED')
  })

  it.each(['STAGE_MISMATCH', 'JOURNAL_CHANGED'])('does not publish an unverified append after %s', async (reason) => {
    const ledger = new JubianLedger({ root })
    await ledger.begin(intent)
    const file = (await ledger.files())[0]!
    const before = await readFile(file)
    const changed = Buffer.from('{"phase":"metadata","idempotency_key":"other"}\n')
    const read = vi.spyOn(fs, 'readFile').mockResolvedValueOnce(before).mockImplementationOnce(async (path) => {
      if (reason === 'STAGE_MISMATCH') return Buffer.alloc(4)
      await appendFile(file, changed)
      return readFile(path)
    })
    const cleanup = vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error(root))
    try { await expect(ledger.settle(intent.idempotencyKey, accepted)).rejects.toThrow(reason) }
    finally { read.mockRestore(); cleanup.mockRestore() }
    expect(await readFile(file)).toEqual(reason === 'JOURNAL_CHANGED' ? Buffer.concat([before, changed]) : before)
    expect(await ledger.find(intent.idempotencyKey)).toMatchObject({ outcome: null })
  })

  it('preserves the video and upscale identities across both files', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin({ ...intent, method: 'storyboard_native_submit', videoEpisodeId: 9,
      videoStoryboardId: 11, voiceSampleSlots: ['actor'] })
    await ledger.begin({ ...intent, idempotencyKey: 'hd', method: 'video_upscale',
      upscaleSourceTaskId: 11, upscaleBatchId: 'batch' })
    expect(await ledger.find('hd')).toMatchObject({ upscale_source_task_id: 11, upscale_batch_id: 'batch' })
    await rm((await ledger.files())[0]!)
    expect(await ledger.begin(intent)).toMatchObject({ replayed: true, record: {
      video_episode_id: 9, video_storyboard_id: 11, voice_sample_slots: ['actor'], retained_video_reservation: true,
    } })
  })

  it('stops on a zero-filled journal without discarding original evidence', async () => {
    const ledger = new JubianLedger({ root })
    const path = join(root, '2026-09-01.ndjson')
    const damaged = Buffer.alloc(32)
    await writeFile(path, damaged)
    await expect(ledger.records()).rejects.toThrow('暂停付费提交')
    expect(await readFile(path)).toEqual(damaged)
  })

  it('refuses a prepared intent under another key without recording it', async () => {
    const ledger = new JubianLedger({ root })
    await expect(ledger.beginChecked('claimed', async () => ({ idempotencyKey: 'different',
      method: 'storyboard_save', requestSha256: 'sha256:1' }))).rejects.toThrow('prepared key differs')
    expect(await ledger.records()).toEqual([])
  })

  it('refuses empty or duplicate batch claims before preparation', async () => {
    const ledger = new JubianLedger({ root })
    const prepare = vi.fn(async () => [])
    for (const keys of [[], ['duplicate', 'duplicate']]) {
      await expect(ledger.beginManyChecked(keys, prepare)).rejects.toThrow('distinct and nonempty')
    }
    expect(prepare).not.toHaveBeenCalled()
  })

  it('requires prepared batch keys to preserve the complete claimed order', async () => {
    const ledger = new JubianLedger({ root })
    const input = (idempotencyKey: string) => ({ idempotencyKey, method: 'storyboard_save' as const,
      requestSha256: `sha256:${idempotencyKey}` })
    for (const inputs of [[input('a')], [input('b'), input('a')]]) {
      await expect(ledger.beginManyChecked(['a', 'b'], async () => inputs)).rejects.toThrow('prepared batch keys differ')
    }
    expect(await ledger.records()).toEqual([])
  })

  it('propagates an unreadable ledger directory instead of reporting no records', async () => {
    const file = join(root, 'not-a-directory')
    await writeFile(file, 'owned')
    const failure = await new JubianLedger({ root: file }).files().catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'JUBIAN_LEDGER_INTEGRITY' })
    expect(String(failure)).toMatch(/source=daily;.*LIST_FAILED:ENOTDIR/)
    expect(String(failure)).not.toContain(file)
  })

  it('reads older intents with absent optional quote metadata and ignores settlement-only records', async () => {
    const line = { phase: 'begin', record_id: 'legacy-1', idempotency_key: 'old', method: 'storyboard_save',
      at: '2026-09-01T00:00:00.000Z', request_sha256: 'sha256:old' }
    await writeFile(join(root, '2026-09-01.ndjson'), [
      JSON.stringify({ phase: 'settle', idempotency_key: 'orphan', outcome: 'unknown' }),
      JSON.stringify(line), JSON.stringify({ phase: 'metadata', idempotency_key: 'old' }), '',
    ].join('\n'))
    const ledger = new JubianLedger({ root })
    expect(await ledger.find('orphan')).toBeUndefined()
    expect(await ledger.find('old')).toMatchObject({ script_id: null, quoted_amount: null, quote_unit: null,
      quote_standard_id: null, quote_observed_at: null, outcome: null })
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each([
    { method: 'storyboard_save', episode: 20 },
    { method: 'storyboard_native_submit', episode: '20' },
    { method: 'storyboard_native_submit', episode: 1.5 },
    { method: 'storyboard_native_submit', episode: 0 },
  ])('rejects malformed durable native-video scope: $method $episode', async ({ method, episode }) => {
    const path = join(root, '2026-09-01.ndjson')
    const body = JSON.stringify({ phase: 'begin', record_id: 'old-1', idempotency_key: 'old', method,
      at: '2026-09-01T00:00:00.000Z', request_sha256: 'sha256:old', video_episode_id: episode })
    await writeFile(path, body + '\n')
    await expect(new JubianLedger({ root }).records()).rejects.toThrow('invalid native video episode ID')
    expect(await readFile(path, 'utf8')).toBe(body + '\n')
  })
  it('retains card ownership across a restart and rejects invalid card records', async () => {
    await new JubianLedger({ root }).begin({ idempotencyKey: 'card', method: 'storyboard_native_submit',
      scriptId: 1, videoStoryboardId: 123, requestSha256: 'sha256:card' })
    expect((await new JubianLedger({ root }).find('card'))?.video_storyboard_id).toBe(123)
    for (const [method, id] of [['storyboard_save', 1], ['storyboard_native_submit', '1'],
      ['storyboard_native_submit', 1.5], ['storyboard_native_submit', 0]]) {
      await writeFile(join(root, '2026-09-01.ndjson'), JSON.stringify({ phase: 'begin', record_id: 'invalid',
        idempotency_key: 'invalid', method, at: '2026-09-01T00:00:00Z', request_sha256: 'sha256:invalid', video_storyboard_id: id }) + '\n')
      await expect(new JubianLedger({ root }).records()).rejects.toThrow('invalid native video storyboard ID')
    }
  })

  it('claims a key once across distinct ledger instances sharing one resolved root', async () => {
    const ledgers = [new JubianLedger({ root }), new JubianLedger({ root: join(root, '.') })]
    const outcomes = await Promise.all(ledgers.map(ledger => ledger.begin({ idempotencyKey: 'shared',
      method: 'storyboard_model_settings', requestSha256: 'sha256:0' })))
    expect(outcomes.map(result => result.replayed).sort()).toEqual([false, true])
    expect(outcomes[0]?.record.record_id).toBe(outcomes[1]?.record.record_id)
  })

  it('gives distinct ledger instances unique record identities in the same millisecond', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-21T00:00:00.000Z'))
    try {
      const records = await Promise.all([
        new JubianLedger({ root }).begin({ idempotencyKey: 'first', method: 'storyboard_save', requestSha256: 'sha256:1' }),
        new JubianLedger({ root: join(root, 'other') }).begin({ idempotencyKey: 'second', method: 'storyboard_save', requestSha256: 'sha256:2' }),
      ])
      expect(new Set(records.map(result => result.record.record_id)).size).toBe(2)
    } finally { vi.useRealTimers() }
  })

  it('runs the authorization inside a serialized claim only for a new key', async () => {
    const ledger = new JubianLedger({ root })
    const input = { idempotencyKey: 'guarded', method: 'image_generate' as const, requestSha256: 'sha256:a' }
    await expect(ledger.beginChecked('guarded', async () => { throw new Error('not authorized') }))
      .rejects.toThrow('not authorized')
    expect(await ledger.records()).toEqual([])
    const authorize = vi.fn(async () => input)
    expect((await ledger.beginChecked('guarded', authorize)).replayed).toBe(false)
    expect((await ledger.beginChecked('guarded', authorize)).replayed).toBe(true)
    expect(authorize).toHaveBeenCalledTimes(1)
  })

  it('reserves a complete batch after one guard and refuses a partial replay', async () => {
    const ledger = new JubianLedger({ root })
    const inputs = ['a', 'b'].map(idempotencyKey => ({ idempotencyKey,
      method: 'storyboard_native_submit' as const, scriptId: 2708, requestSha256: `sha256:${idempotencyKey}`,
      quotedAmount: '1.00', quoteUnit: 'CNY' }))
    await expect(ledger.beginManyChecked(inputs.map(input => input.idempotencyKey),
      async () => { throw new Error('budget denied') })).rejects.toThrow('budget denied')
    expect(await ledger.records()).toEqual([])
    const records = await ledger.beginManyChecked(inputs.map(input => input.idempotencyKey),
      async () => inputs)
    expect(records.map(record => record.idempotency_key)).toEqual(['a', 'b'])
    expect(await ledger.records()).toHaveLength(2)
    await expect(ledger.beginManyChecked(['b', 'c'], async () => inputs))
      .rejects.toThrow('already has a record')
    expect(await ledger.find('c')).toBeUndefined()
  })

  it('records the intent before the request leaves and settles it afterwards', async () => {
    const ledger = new JubianLedger({ root })
    const began = await ledger.begin({
      idempotencyKey: 'k-1', method: 'image_generate', requestSha256: `sha256:${'a'.repeat(64)}`,
      quotedAmount: '1.20', quoteStandardId: 42, quoteObservedAt: '2026-09-18T00:00:00.000Z',
    })
    expect(began.replayed).toBe(false)
    expect(began.record.at).toBeTruthy()
    expect(began.record.outcome).toBeNull()

    await ledger.settle('k-1', {
      httpStatus: 200, applicationCode: 200, responseSha256: `sha256:${'b'.repeat(64)}`, outcome: 'accepted',
    })
    const found = await ledger.find('k-1')
    expect(found?.outcome).toBe('accepted')
    expect(found?.http_status).toBe(200)
    expect(found?.response_sha256).toBe(`sha256:${'b'.repeat(64)}`)
  })

  it('replays an existing key instead of sending a second paid request', async () => {
    const ledger = new JubianLedger({ root })
    const input = { idempotencyKey: 'k-2', method: 'image_generate' as const,
      requestSha256: `sha256:${'c'.repeat(64)}` }
    await ledger.begin(input)
    const again = await ledger.begin(input)
    expect(again.replayed).toBe(true)
  })

  it('leaves a begin-only record as the unknown state a timeout produces', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin({ idempotencyKey: 'k-3', method: 'storyboard_generate',
      requestSha256: `sha256:${'d'.repeat(64)}` })
    const found = await ledger.find('k-3')
    expect(found?.outcome).toBeNull()
    expect(found?.http_status).toBeNull()
  })

  it('appends one NDJSON line per event and never rewrites an earlier line', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin({ idempotencyKey: 'k-4', method: 'image_generate',
      requestSha256: `sha256:${'e'.repeat(64)}` })
    await ledger.settle('k-4', { httpStatus: 500, applicationCode: null, responseSha256: null, outcome: 'unknown' })
    const files = await ledger.files()
    expect(files.length).toBe(1)
    const lines = (await readFile(files[0]!, 'utf8')).trim().split('\n')
    expect(lines.length).toBe(2)
    expect((JSON.parse(lines[0]!) as { phase: string }).phase).toBe('begin')
    expect((JSON.parse(lines[1]!) as { phase: string }).phase).toBe('settle')
  })

  it('rejects a forged not_sent settlement without changing the intent', async () => {
    const ledger = new JubianLedger({ root })
    await ledger.begin({ idempotencyKey: 'forged-not-sent', method: 'image_generate',
      requestSha256: `sha256:${'f'.repeat(64)}` })
    await expect(ledger.settle('forged-not-sent', {
      httpStatus: null,
      applicationCode: null,
      responseSha256: null,
      outcome: 'not_sent',
    } as never)).rejects.toThrow('settlement outcome')
    expect((await ledger.find('forged-not-sent'))?.outcome).toBeNull()
  })

  it('does not recover an open intent or an unknown request with response evidence', async () => {
    const ledger = new JubianLedger({ root })
    const open = await ledger.begin({ idempotencyKey: 'open', method: 'image_generate',
      requestSha256: `sha256:${'1'.repeat(64)}` })
    const responded = await ledger.begin({ idempotencyKey: 'responded', method: 'image_generate',
      requestSha256: `sha256:${'2'.repeat(64)}` })
    await ledger.settle('responded', { httpStatus: 503, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const otherMethod = await ledger.begin({ idempotencyKey: 'other-method', method: 'storyboard_generate',
      requestSha256: `sha256:${'3'.repeat(64)}` })
    await ledger.settle('other-method', { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    for (const [record, key] of [[open.record, 'open'], [responded.record, 'responded'],
      [otherMethod.record, 'other-method']] as const) {
      await expect(ledger.preDispatchAbort({ recordId: record.record_id, idempotencyKey: key,
        method: record.method, requestSha256: record.request_sha256, actor: 'desktop-host',
        guardEvidenceSha256: `sha256:${'a'.repeat(64)}`,
        reconciliationEvidenceSha256: `sha256:${'b'.repeat(64)}` }))
        .rejects.toThrow('only an unknown image request with no response evidence')
    }
    const unknown = await ledger.begin({ idempotencyKey: 'unknown', method: 'image_generate',
      requestSha256: `sha256:${'4'.repeat(64)}` })
    await ledger.settle('unknown', { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    await expect(ledger.resumeChecked('unknown', { recordId: unknown.record.record_id, actor: 'desktop-host',
      guardEvidenceSha256: `sha256:${'a'.repeat(64)}`,
      reconciliationEvidenceSha256: `sha256:${'b'.repeat(64)}` }, async () => ({
      idempotencyKey: 'unknown', method: 'image_generate', requestSha256: unknown.record.request_sha256,
    }))).rejects.toThrow('no trusted pre-dispatch abort')
    expect((await ledger.find('open'))?.outcome).toBeNull()
    expect((await ledger.find('responded'))?.outcome).toBe('unknown')
    expect((await ledger.find('unknown'))?.outcome).toBe('unknown')
  })

  it('reopens one trusted pre-dispatch abort under the same key exactly once', async () => {
    const ledger = new JubianLedger({ root })
    const input = { idempotencyKey: 'recoverable', method: 'image_generate' as const,
      requestSha256: `sha256:${'3'.repeat(64)}`, scriptId: 2708, quotedAmount: '1.20', quoteUnit: 'CNY',
      quoteStandardId: 42, quoteObservedAt: '2026-10-20T00:00:00.000Z' }
    const began = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const abort = { recordId: began.record.record_id, idempotencyKey: input.idempotencyKey,
      method: input.method, requestSha256: input.requestSha256, actor: 'desktop-host',
      guardEvidenceSha256: `sha256:${'c'.repeat(64)}`,
      reconciliationEvidenceSha256: `sha256:${'d'.repeat(64)}` }
    expect(await ledger.preDispatchAbort(abort)).toMatchObject({ outcome: 'not_sent',
      idempotency_key: input.idempotencyKey })
    expect(await ledger.preDispatchAbort(abort)).toMatchObject({ outcome: 'not_sent',
      idempotency_key: input.idempotencyKey })
    expect(await ledger.unresolved()).toEqual([])

    const evidence = { recordId: abort.recordId, actor: abort.actor,
      guardEvidenceSha256: abort.guardEvidenceSha256,
      reconciliationEvidenceSha256: abort.reconciliationEvidenceSha256 }
    const prepare = vi.fn(async () => ({ ...input, quoteObservedAt: '2026-10-20T01:00:00.000Z' }))
    expect(await ledger.resumeChecked(input.idempotencyKey, evidence, prepare)).toMatchObject({
      record_id: began.record.record_id, idempotency_key: input.idempotencyKey, outcome: null,
      quote_observed_at: '2026-10-20T01:00:00.000Z',
    })
    await expect(ledger.resumeChecked(input.idempotencyKey, evidence, prepare))
      .rejects.toThrow('already resumed')
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    await expect(ledger.preDispatchAbort(abort)).rejects.toThrow('already resumed')
    await expect(ledger.resumeChecked(input.idempotencyKey, evidence, prepare))
      .rejects.toThrow('already resumed')
    expect(prepare).toHaveBeenCalledTimes(1)

    const lines = (await readFile((await ledger.files())[0]!, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(lines.map(line => line.phase)).toEqual(['begin', 'settle', 'pre_dispatch_abort', 'resume', 'settle'])
    expect(lines[2]).toMatchObject({ record_id: began.record.record_id,
      idempotency_key: input.idempotencyKey, method: input.method, request_sha256: input.requestSha256,
      actor: abort.actor, guard_evidence_sha256: abort.guardEvidenceSha256,
      reconciliation_evidence_sha256: abort.reconciliationEvidenceSha256 })
  })

  it('rejects mismatched recovery evidence and prepared intent identity without appending', async () => {
    const ledger = new JubianLedger({ root })
    const input: JubianLedgerBegin = { idempotencyKey: 'bound', method: 'image_generate',
      requestSha256: `sha256:${'4'.repeat(64)}`, scriptId: 2708, quotedAmount: '2.00', quoteUnit: 'CNY',
      quoteStandardId: 7, quoteObservedAt: '2026-10-20T00:00:00.000Z' }
    const began = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const abort = { recordId: began.record.record_id, idempotencyKey: input.idempotencyKey,
      method: input.method, requestSha256: input.requestSha256, actor: 'desktop-host',
      guardEvidenceSha256: `sha256:${'e'.repeat(64)}`,
      reconciliationEvidenceSha256: `sha256:${'f'.repeat(64)}` }
    await expect(ledger.preDispatchAbort({ ...abort, recordId: 'another-record' }))
      .rejects.toThrow('identity differs')
    await ledger.preDispatchAbort(abort)

    const evidence = { recordId: abort.recordId, actor: abort.actor,
      guardEvidenceSha256: abort.guardEvidenceSha256,
      reconciliationEvidenceSha256: abort.reconciliationEvidenceSha256 }
    const prepare = vi.fn(async () => input)
    for (const changed of [
      { recordId: 'another-record' },
      { actor: 'another-host' },
      { guardEvidenceSha256: `sha256:${'0'.repeat(64)}` },
      { reconciliationEvidenceSha256: `sha256:${'9'.repeat(64)}` },
    ]) {
      await expect(ledger.resumeChecked(input.idempotencyKey, { ...evidence, ...changed }, prepare))
        .rejects.toThrow('evidence differs')
    }
    expect(prepare).not.toHaveBeenCalled()

    const mismatches: JubianLedgerBegin[] = [
      { ...input, idempotencyKey: 'another-key' },
      { ...input, method: 'storyboard_save' },
      { ...input, requestSha256: `sha256:${'5'.repeat(64)}` },
      { ...input, scriptId: 2709 },
      { ...input, quotedAmount: '2.01' },
      { ...input, quoteUnit: 'USD' },
      { ...input, quoteStandardId: 8 },
    ]
    for (const prepared of mismatches) {
      await expect(ledger.resumeChecked(input.idempotencyKey, evidence, async () => prepared))
        .rejects.toThrow('identity differs')
    }
    expect((await ledger.find(input.idempotencyKey))?.outcome).toBe('not_sent')
    const lines = (await readFile((await ledger.files())[0]!, 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(3)
  })

  it('refuses incomplete recovery proof, missing intents and changed abort identities without appending', async () => {
    const ledger = new JubianLedger({ root })
    const input: JubianLedgerBegin = { idempotencyKey: 'proof', method: 'image_generate', requestSha256: 'sha256:body' }
    const started = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const proof = { recordId: started.record.record_id, idempotencyKey: input.idempotencyKey,
      method: input.method, requestSha256: input.requestSha256, actor: 'host',
      guardEvidenceSha256: 'a'.repeat(64), reconciliationEvidenceSha256: 'b'.repeat(64) }
    for (const patch of [{ recordId: ' ' }, { actor: ' ' }, { guardEvidenceSha256: '' },
      { reconciliationEvidenceSha256: '' }]) {
      await expect(ledger.preDispatchAbort({ ...proof, ...patch })).rejects.toThrow('must be nonempty')
    }
    for (const patch of [{ guardEvidenceSha256: 'not-a-digest' }, { reconciliationEvidenceSha256: 'NOT-SHA256' }]) {
      await expect(ledger.preDispatchAbort({ ...proof, ...patch })).rejects.toThrow('must be SHA-256')
    }
    for (const patch of [{ idempotencyKey: '' }, { requestSha256: ' ' }]) {
      await expect(ledger.preDispatchAbort({ ...proof, ...patch })).rejects.toThrow('key and request hash')
    }
    await expect(ledger.preDispatchAbort({ ...proof, idempotencyKey: 'absent' })).rejects.toThrow('no matching intent')
    await expect(ledger.resumeChecked('absent', proof, async () => input)).rejects.toThrow('no matching intent')
    for (const patch of [{ recordId: 'another-record' }, { method: 'storyboard_save' as const }, { requestSha256: 'another-body' }]) {
      await expect(ledger.preDispatchAbort({ ...proof, ...patch })).rejects.toThrow('identity differs')
    }
    expect((await readFile((await ledger.files())[0]!, 'utf8')).trim().split('\n')).toHaveLength(2)
    await ledger.preDispatchAbort(proof)
    await expect(ledger.preDispatchAbort({ ...proof, actor: 'another-host' })).rejects.toThrow('already recorded with different evidence')
    expect((await ledger.find(input.idempotencyKey))?.outcome).toBe('not_sent')
  })

  it('ignores malformed durable abort evidence and reads legacy resume metadata without a new quote timestamp', async () => {
    const ledger = new JubianLedger({ root })
    const input: JubianLedgerBegin = { idempotencyKey: 'legacy-recovery', method: 'image_generate',
      requestSha256: 'sha256:body', quoteObservedAt: '2026-10-20T00:00:00.000Z' }
    const started = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const file = (await ledger.files())[0]!
    const abort = { phase: 'pre_dispatch_abort', record_id: started.record.record_id,
      idempotency_key: input.idempotencyKey, method: input.method, request_sha256: input.requestSha256,
      actor: 'host', guard_evidence_sha256: 'a'.repeat(64), reconciliation_evidence_sha256: 'b'.repeat(64) }
    await appendFile(file, JSON.stringify({ ...abort, actor: null }) + '\n')
    expect((await ledger.find(input.idempotencyKey))?.outcome).toBe('unknown')
    await appendFile(file, JSON.stringify(abort) + '\n')
    expect((await ledger.find(input.idempotencyKey))?.outcome).toBe('not_sent')
    await appendFile(file, JSON.stringify({ ...abort, phase: 'resume', script_id: null,
      quoted_amount: null, quote_unit: null, quote_standard_id: null }) + '\n')
    expect(await ledger.find(input.idempotencyKey)).toMatchObject({ outcome: null,
      quote_observed_at: input.quoteObservedAt })
  })

  it('resumes an unquoted intent without changing its identity and filters unresolved project records', async () => {
    const ledger = new JubianLedger({ root })
    const input: JubianLedgerBegin = { idempotencyKey: 'unquoted', method: 'image_generate', requestSha256: 'sha256:body' }
    const started = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const proof = { recordId: started.record.record_id, idempotencyKey: input.idempotencyKey,
      method: input.method, requestSha256: input.requestSha256, actor: 'host',
      guardEvidenceSha256: 'a'.repeat(64), reconciliationEvidenceSha256: 'b'.repeat(64) }
    const aborted = await ledger.preDispatchAbort(proof)
    expect(await ledger.find(input.idempotencyKey)).toEqual(aborted)
    expect(await ledger.resumeChecked(input.idempotencyKey, proof, async () => input)).toEqual(started.record)
    expect(await ledger.find(input.idempotencyKey)).toEqual(started.record)
    await ledger.begin({ ...input, idempotencyKey: 'project-open', scriptId: 7 })
    await ledger.begin({ ...input, idempotencyKey: 'project-accepted', scriptId: 7 })
    await ledger.settle('project-accepted', { httpStatus: 200, applicationCode: 200,
      responseSha256: 'sha256:receipt', outcome: 'accepted' })
    await ledger.begin({ ...input, idempotencyKey: 'other-project', scriptId: 8 })
    await ledger.settle('other-project', { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    expect((await ledger.unresolved(7)).map(record => record.idempotency_key)).toEqual(['project-open'])
    expect((await ledger.unresolved()).map(record => record.idempotency_key)).toEqual(['unquoted', 'project-open', 'other-project'])
  })

})


it.each([
  { video_preview_path: 4 }, { video_preview_path: null }, { video_preview_path: 'relative.json' },
  { before_task_ids: [''] }, { before_task_ids: [4] }, { before_task_ids: 'not-array' },
  { voice_sample_slots: [''] }, { voice_sample_slots: [4] }, { voice_sample_slots: 'not-array' },
])('refuses malformed present recovery metadata instead of treating it as absent: %j', async (metadata) => {
  const ledger = new JubianLedger({ root })
  await ledger.begin({ idempotencyKey: 'original', method: 'storyboard_native_submit', requestSha256: 'sha256:request' })
  const file = (await ledger.files())[0]!
  const row = JSON.parse((await readFile(file, 'utf8')).trim()) as object
  await writeFile(file, JSON.stringify({ ...row, ...metadata }) + '\n')
  await expect(ledger.records()).rejects.toThrow('Jubian ledger: invalid')
})

it('retains optional original video intent metadata without backfilling old records', async () => {
  const ledger = new JubianLedger({ root })
  await ledger.begin({ idempotencyKey: 'old', method: 'storyboard_native_submit', requestSha256: 'old' })
  await ledger.begin({ idempotencyKey: 'new', method: 'storyboard_native_submit', requestSha256: 'new',
    beforeTaskIds: ['41'], videoPreviewPath: join(root, 'project', 'video_tasks', 'preview.json') })
  const records = await ledger.records()
  expect(records[0]).not.toHaveProperty('video_preview_path')
  expect(records[0]).not.toHaveProperty('before_task_ids')
  expect(records[1]).toMatchObject({ before_task_ids: ['41'], video_preview_path: join(root, 'project', 'video_tasks', 'preview.json') })
})
