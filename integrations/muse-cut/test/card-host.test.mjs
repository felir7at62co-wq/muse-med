// The page side of the edit card in a Bot's chat (ds-bot's client): which cut an episode starts from. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { citation, exportFailure, exportState, needsNewFrame, withOwnCuts } from '../../../third_party/plugins/ds-bot/src/client/cut-card-model.js'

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

test('an export is shown as the file it made, with the notes, or as why it made none', () => {
  assert.deepEqual(exportState('video', { output: '/p/exports/cut/ep01/ep01-cut.mp4', notes: ['whip-pan: approximated'] }),
    { status: 'done', kind: 'video', name: 'ep01-cut.mp4', path: '/p/exports/cut/ep01/ep01-cut.mp4', notes: ['whip-pan: approximated'] })
  assert.deepEqual(exportState('draft', { name: '剧-第01集-剪辑', path: '/drafts/剧-第01集-剪辑' }),
    { status: 'done', kind: 'draft', name: '剧-第01集-剪辑', path: '/drafts/剧-第01集-剪辑', notes: [] })
  assert.deepEqual(exportState('video', { error: 'ffmpeg exited with 1' }, reason => `导出失败：${reason}`), { status: 'failed', kind: 'video', message: '导出失败：ffmpeg exited with 1' })
  assert.equal(exportState('draft', {}).status, 'failed', 'an answer without a place is not a draft')
})

test('a card moved in the page while its frame still loads makes its frame again instead of staying empty', () => {
  // The frame holds the card's own document and is still loading: it is kept, whether the editor has mounted or not.
  assert.equal(needsNewFrame({ connected: true, hasFrame: true, documentIsOwn: true }), false)
  // A move of the card in the page replaced the frame's document: the script the card wrote there never finishes.
  assert.equal(needsNewFrame({ connected: true, hasFrame: true, documentIsOwn: false }), true)
  assert.equal(needsNewFrame({ connected: true, hasFrame: false, documentIsOwn: false }), true)
  // The chat keeps a card in a detached element until its bubble exists; nothing is made there.
  assert.equal(needsNewFrame({ connected: false, hasFrame: false, documentIsOwn: false }), false)
})

test('an export whose request never came back is shown as failed, so the card stops saying it is exporting', () => {
  assert.deepEqual(exportFailure('video', new Error('Failed to fetch'), reason => `导出失败：${reason}`),
    { status: 'failed', kind: 'video', message: '导出失败：Failed to fetch' })
  // Anything thrown, not only an Error, still clears the running state.
  assert.deepEqual(exportFailure('draft', 'boom'), { status: 'failed', kind: 'draft', message: 'boom' })
})

test('a citation shows a short label in the composer and tells the Bot exactly which stretch was cited', () => {
  const quoted = citation('/w/剧', { episode: 1, segment: 'seg:s5', index: 3, fromMs: 9600, toMs: 14000, src: 'http://h/api/video?sessionId=x&path=%2Fw%2F%E5%89%A7%2Fexports%2F01.mp4',
    srcInMs: 9600, srcOutMs: 14000, lines: ['走不动也得走'], shots: ['s5', 's6'] })
  assert.equal(quoted.label, '第 1 集 · 第 3 段')
  assert.equal(quoted.detail, '9.6–14.0 秒')
  assert.match(quoted.text, /^【剪辑卡引用】第 1 集 · 第 3 段，剪辑后的 9\.6–14\.0 秒\n项目：\/w\/剧\n剪辑：\/w\/剧\/exports\/cut\/ep01\/cut\.json/u)
  assert.match(quoted.text, /片段编号：seg:s5\n画面来源：\/w\/剧\/exports\/01\.mp4 的 9\.6–14\.0 秒\n镜头：s5、s6\n这段字幕：走不动也得走$/u)
  assert.match(citation('/w/剧', { episode: 2, fromMs: 0, toMs: 60000, lines: [], shots: [] }).text, /整集.*\n[\s\S]*这段没有字幕$/u)
})
