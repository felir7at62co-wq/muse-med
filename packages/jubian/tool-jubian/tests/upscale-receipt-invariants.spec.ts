import { createHash } from 'node:crypto'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { expect, it } from 'vitest'
import { upscaleIntent } from '../src/upscale-intent.ts'

const requestedKey = 'a'.repeat(64)
const secondKey = 'b'.repeat(64)
const foreignKey = 'c'.repeat(64)
const responseDigest = 'd'.repeat(64)
const originalUrl = 'https://media.example.test/selected.mp4'
const firstPreview = 'synthetic/EP13-P1.json'
const secondPreview = 'synthetic/EP14-P1.json'
const original = { status: 'submitted', outcome: 'accepted', task_id: '91', storyboard_id: 41,
  preview_path: firstPreview, put_sent: true, replayed: false, response_sha256: responseDigest,
  idempotency_key: requestedKey, result_urls: [originalUrl] }
const second = { ...original, task_id: '92', storyboard_id: 42, preview_path: secondPreview,
  idempotency_key: secondKey, result_urls: [] }

it.each([
  { label: 'all requested native keys and a foreign receipt', key: secondKey, stop: false, adopt: true },
  { label: 'one malformed sibling key', key: 'unverified-key', stop: false, adopt: false },
  { label: 'an explicit pause before the matched result', key: secondKey, stop: true, adopt: false },
])('projects only receipts from an intact batch after $label', ({ key, stop, adopt }) => {
  const session = Session.create(SessionId('upscale-batch-receipt'))
  const say = (text: string) => session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  const chosen = upscaleIntent.apply(upscaleIntent.init({ ...session.header, cwd: process.cwd() }, SessionLogOffset(0)),
    say('生成第13到14集的视频，全部转高清。'))
  expect(chosen.choice).toMatchObject({ output: true, slots: [{ episodes: [13, 14], packs: [] }] })
  const callId = ToolCallId('hd-original-source-batch')
  const call = session.append('tool/call', { turn: 1, step: 1, callId, name: 'jubian_storyboard', arguments: JSON.stringify({
    method: 'submit_video_batch', video_previews: [
      { preview_path: firstPreview, idempotency_key: requestedKey }, { preview_path: secondPreview, idempotency_key: key },
    ],
  }) })
  const pending = upscaleIntent.apply(chosen, call)
  if (key === secondKey) expect(Object.keys(pending.choice?.sending ?? {})).toHaveLength(1)
  else expect(pending).toBe(chosen)
  const current = stop ? upscaleIntent.apply(pending, say('全部暂停，不再提交。')) : pending
  const result = session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
    callId, isError: false, content: [{ type: 'text', text: JSON.stringify({ results: [
      original, { ...original, task_id: '99', idempotency_key: foreignKey }, second,
    ] }) }],
  }) }, { surfaceOp: 'append' })
  const settled = upscaleIntent.apply(current, result)
  if (adopt) {
    expect(settled.choice?.sending).toEqual({})
    expect(settled.choice?.submitted).toEqual([
      { task: 91, card: 41, key: requestedKey, returned: true,
        receipt: createHash('sha256').update(JSON.stringify([firstPreview, responseDigest, originalUrl])).digest('hex') },
      { task: 92, card: 42, key: secondKey, returned: false,
        receipt: createHash('sha256').update(JSON.stringify([secondPreview, responseDigest, undefined])).digest('hex') },
    ])
  } else {
    expect(settled).toBe(current)
    expect(settled.choice?.submitted).toBeUndefined()
  }
  expect(upscaleIntent.apply(settled, result)).toBe(settled)
})
