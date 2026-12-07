import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { watchCredit } from '../src/client/account-credit.js'

function fixture(t) {
  let listener
  const calls = []
  const visible = []
  const errors = []
  const remote = {
    museAccount: { credit() {
      const reply = Promise.withResolvers()
      calls.push(reply)
      return reply.promise
    } },
    $on(name, notify) {
      assert.equal(name, 'muse-account/session-changed')
      listener = notify
      return () => { listener = undefined }
    },
  }
  const watch = watchCredit(remote, 60_000, value => visible.push(value), error => errors.push(error))
  t.after(() => watch.dispose())
  return { calls, visible, errors, watch, accountChanged: () => listener?.() }
}

test('an earlier sign-in cannot restore its quota after an account change', async (t) => {
  const { calls, visible, watch, accountChanged } = fixture(t)
  calls[0].resolve({ ok: true, value: { left_fen: 200 } })
  await setImmediate()
  watch.refresh()
  accountChanged()
  assert.equal(visible.at(-1), null)
  calls[2].resolve({ ok: true, value: { left_fen: 100 } })
  await setImmediate()
  calls[1].resolve({ ok: true, value: { left_fen: 200 } })
  await setImmediate()
  assert.deepEqual(visible, [{ left_fen: 200 }, null, { left_fen: 100 }])
})

test('a failed current read hides the bar and reads after disposal cannot restore it', async (t) => {
  const { calls, visible, errors, watch, accountChanged } = fixture(t)
  calls[0].resolve({ ok: true, value: { left_fen: 200 } })
  await setImmediate()
  const failure = new Error('network down')
  watch.refresh()
  calls[1].reject(failure)
  await setImmediate()
  assert.equal(visible.at(-1), null)
  assert.deepEqual(errors, [failure])
  watch.refresh()
  watch.dispose()
  accountChanged()
  calls[2].resolve({ ok: true, value: { left_fen: 300 } })
  await setImmediate()
  assert.equal(calls.length, 3)
  assert.equal(visible.at(-1), null)
})
