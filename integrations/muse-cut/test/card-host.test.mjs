// The page side of the edit card in a Bot's chat (ds-bot's client): which cut an episode starts from. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { withOwnCuts } from '../../../third_party/plugins/ds-bot/src/client/cut-card-model.js'

test('an episode starts from the cut this card handed over until the host has a newer one saved from somewhere else', () => {
  const polled = [
    { number: 1, state: 'done', cut: { revision: 3, segments: [{ id: 'old' }] } },
    { number: 2, state: 'done', cut: { revision: 7, segments: [{ id: 'theirs' }] } },
    { number: 3, state: 'done' },
  ]
  const own = new Map([[1, { segments: [{ id: 'mine' }] }], [2, { segments: [{ id: 'mine too' }] }]])
  // Episode 1: the host still lists the cut the card's edits are based on, so the card's newer one stays. Episode 2: someone saved revision 7 after the card's revision 5.
  const { episodes, superseded } = withOwnCuts(polled, own, new Map([[1, 3], [2, 5]]))
  assert.deepEqual(episodes.map(episode => episode.cut?.segments[0].id), ['mine', 'theirs', undefined])
  assert.deepEqual(superseded, [2])
  // A list from before the card's last save (revision 2 while the card is at 3) does not replace the card's cut either.
  assert.equal(withOwnCuts([{ number: 1, state: 'done', cut: { revision: 2, segments: [{ id: 'older' }] } }], own, new Map([[1, 3]])).episodes[0].cut.segments[0].id, 'mine')
  assert.equal(polled[0].cut.segments[0].id, 'old', 'the host list itself is left as it was')
})
