// Muse: the panel's file tab reads one file of a conversation's working folder.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'
import { declaredUnpackedSize, panelBlocks, readDocxBlocks } from '../src/host/work-file.js'

const TEAM = {
  version: 1, workspaceId: 'w1', mainBotIds: ['m1'], revision: 2,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: 'Chief', instructions: '', createdAt: 1 } },
  rooms: {}, exchanges: [], exchangeTurns: {}, questions: {},
}
const SAMPLE_DOCX = new URL('./fixtures/office/sample.docx', import.meta.url)

function start() {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-work-file-'))
  const work = join(home, 'work')
  mkdirSync(join(work, '剧本库', '剧壳'), { recursive: true })
  mkdirSync(join(work, '.muse'))
  writeFileSync(join(work, '剧本库', 'cast.md'), '# 人物\n\n- 林晚')
  writeFileSync(join(work, 'notes.txt'), '\uFEFF第一场\n第二场')
  writeFileSync(join(work, 'run.log'), 'line 1\nline 2')
  writeFileSync(join(work, 'blob.dat'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(join(work, 'still.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(join(work, 'deck.pdf'), '%PDF-1.4')
  writeFileSync(join(work, '.muse', 'secret.md'), 'hidden')
  writeFileSync(join(work, '剧本库', '剧壳', '烟火里见真心.docx'), readFileSync(SAMPLE_DOCX))
  writeFileSync(join(home, 'outside.md'), 'not the Bot\'s')
  mkdirSync(join(home, 'elsewhere'))
  writeFileSync(join(home, 'elsewhere', 'far.md'), 'far away')
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  Object.assign(ctx, { workspaceRegistry: { get: id => (id === 'w1' ? { id, path: work } : undefined), resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} } })
  const rt = createRuntime(ctx, { home, github: false, diagnosticsFile: false })
  return { rt, home, work, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) } }
}

const read = (rt, path) => rt.channelCall('files-read', { sessionId: 'm1', path })

test('Markdown, text and code come back as text, a hidden byte order mark dropped', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  await rt.load()
  const md = await read(rt, '剧本库/cast.md')
  assert.equal(md.ok, true)
  assert.deepEqual(md.value, { kind: 'markdown', name: 'cast.md', path: '剧本库/cast.md', size: Buffer.byteLength('# 人物\n\n- 林晚'), text: '# 人物\n\n- 林晚', truncated: false })
  const text = await read(rt, 'notes.txt')
  assert.equal(text.value.kind, 'text')
  assert.equal(text.value.text, '第一场\n第二场')
  assert.equal((await read(rt, 'run.log')).value.kind, 'code')
})

test('a long text comes back cut at 512 KiB, without half a character at the end', async (t) => {
  const { rt, work, stop } = start()
  t.after(stop)
  await rt.load()
  // 3-byte characters: 512 KiB is not a multiple of three.
  writeFileSync(join(work, 'long.txt'), '剧'.repeat(200_000))
  const { value } = await read(rt, 'long.txt')
  assert.equal(value.truncated, true)
  assert.equal(value.text, '剧'.repeat(Math.floor(512 * 1024 / 3)))
})

test('an image comes back as its bytes; a document DSH previews, a binary file and a large image do not', async (t) => {
  const { rt, work, stop } = start()
  t.after(stop)
  await rt.load()
  const image = (await read(rt, 'still.png')).value
  assert.equal(image.kind, 'image')
  assert.equal(image.mime, 'image/png')
  assert.deepEqual(Buffer.from(image.base64, 'base64'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  assert.deepEqual((await read(rt, 'deck.pdf')).value, { kind: 'preview', name: 'deck.pdf', path: 'deck.pdf', size: 8 })
  assert.equal((await read(rt, 'blob.dat')).value.kind, 'binary')
  writeFileSync(join(work, 'huge.png'), Buffer.alloc(8 * 1024 * 1024 + 1))
  assert.equal((await read(rt, 'huge.png')).value.kind, 'too-large')
})

test('a Word file comes back as the paragraphs and tables the Office CLI reads', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  await rt.load()
  const { value } = await read(rt, '剧本库/剧壳/烟火里见真心.docx')
  assert.equal(value.kind, 'docx')
  assert.equal(value.truncated, false)
  assert.equal(value.blocks[0].type, 'paragraph')
  assert.equal(value.blocks[0].style, 'Title')
  const table = value.blocks.find(block => block.type === 'table')
  assert.equal(table.rows[0][0].span, 2)
})

test('a Word file the CLI cannot read, or one that unpacks too large, is left to the full preview', async (t) => {
  const { rt, work, stop } = start()
  t.after(stop)
  await rt.load()
  writeFileSync(join(work, 'broken.docx'), 'not a zip')
  assert.equal((await read(rt, 'broken.docx')).value.kind, 'office-unavailable')
  assert.equal(await readDocxBlocks(Buffer.from('not a zip')), undefined)
  assert.equal(await readDocxBlocks(readFileSync(SAMPLE_DOCX), { runner: join(work, 'no-such-node') }), undefined)
  // The central directory's declared sizes decide, without unpacking anything.
  const zip = readFileSync(SAMPLE_DOCX)
  assert.ok(declaredUnpackedSize(zip) > 0 && declaredUnpackedSize(zip) < 1024 * 1024)
  assert.equal(declaredUnpackedSize(Buffer.from('not a zip at all, not even close')), undefined)
  // A member that declares more than the panel unpacks makes the file too large to show.
  const bomb = Buffer.from(zip)
  const end = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  bomb.writeUInt32LE(70 * 1024 * 1024, bomb.readUInt32LE(end + 16) + 24)
  writeFileSync(join(work, 'bomb.docx'), bomb)
  assert.equal((await read(rt, 'bomb.docx')).value.kind, 'too-large')
})

test('the blocks keep their text within a budget, tables as rows of cells', () => {
  const blocks = [
    { id: 'p1', type: 'paragraph', style: 'Heading1', text: '第一集' },
    { id: 't1', type: 'table', rows: [[{ text: '角色', gridSpan: 2 }], [{ text: '林晚' }, { text: '', vMerge: 'continue' }]] },
  ]
  assert.deepEqual(panelBlocks(blocks), {
    blocks: [
      { type: 'paragraph', text: '第一集', style: 'Heading1' },
      { type: 'table', rows: [[{ text: '角色', span: 2 }], [{ text: '林晚' }, { text: '', merged: true }]] },
    ],
    truncated: false,
  })
  const long = Array.from({ length: 3 }, (_, index) => ({ type: 'paragraph', text: 'x'.repeat(600_000), id: `p${index}` }))
  const cut = panelBlocks(long)
  assert.equal(cut.truncated, true)
  assert.equal(cut.blocks.length, 2)
})

test('a path outside the working folder, a hidden one, a link leading out and a folder are refused', async (t) => {
  const { rt, home, work, stop } = start()
  t.after(stop)
  await rt.load()
  symlinkSync(join(home, 'outside.md'), join(work, 'link.md'))
  symlinkSync(join(home, 'elsewhere'), join(work, 'away'))
  for (const path of ['../outside.md', '/etc/hosts', '.muse/secret.md', 'link.md', 'away/far.md', '剧本库/../../outside.md', '']) {
    const answer = await read(rt, path)
    assert.equal(answer.ok, false, path)
    assert.equal(answer.error.code, 'bot/invalid', path)
    assert.match(answer.error.message, /outside the working folder/, path)
  }
  const folder = await read(rt, '剧本库')
  assert.equal(folder.error.code, 'bot/invalid')
  assert.equal(folder.error.message, 'That is not a file')
  const missing = await read(rt, 'gone.md')
  assert.equal(missing.error.code, 'bot/not-found')
  const stranger = await rt.channelCall('files-read', { sessionId: 'stranger', path: 'notes.txt' })
  assert.match(stranger.error.message, /not part of your Bot team/)
})

test('a link that stays inside the working folder is read as the file it leads to', async (t) => {
  const { rt, work, stop } = start()
  t.after(stop)
  await rt.load()
  symlinkSync(join(work, '剧本库', 'cast.md'), join(work, 'cast-link.md'))
  const { value } = await read(rt, 'cast-link.md')
  assert.equal(value.kind, 'markdown')
  assert.equal(value.path, 'cast-link.md')
  assert.equal(value.text, '# 人物\n\n- 林晚')
})
