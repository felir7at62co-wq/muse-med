/** The edit card's sound libraries: listing, checked downloads into the project, and the byte ranges the card's player asks for. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { serveSound, SoundLibrary } from '../src/muse-cut-sounds.ts'

const audio = Buffer.from('ID3 fake audio bytes for the test')
const digest = createHash('sha256').update(audio).digest('hex')
const catalog = { version: 1, tracks: [{ id: 't1', name: '夜行.mp3', url: 'https://lib.example/bgm/tracks/1.mp3', sha256: `sha256:${digest}`, bytes: audio.byteLength, moods: ['calm'] }] }

let project = ''
beforeEach(async () => { project = await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-sounds-'))) })
afterEach(async () => { await rm(project, { recursive: true, force: true }) })

function fetcher(body: Buffer = audio): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const fake: typeof fetch = async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString()
    calls.push(url)
    if (url.endsWith('catalog.json')) return new Response(JSON.stringify(catalog))
    return new Response(new Uint8Array(body))
  }
  return { fetch: fake, calls }
}

describe('sound libraries of the edit card', () => {
  it('lists a library, puts an entry into the project once, and offers only the libraries it was given', async () => {
    const { fetch, calls } = fetcher()
    const library = new SoundLibrary({ bgm: 'https://lib.example/bgm/catalog.json' }, fetch)
    expect(library.kinds()).toEqual(['bgm'])
    expect(await library.list('bgm')).toEqual([{ id: 't1', name: '夜行', tags: ['calm'] }])
    expect(await library.list('sfx')).toEqual([])
    const first = await library.fetchInto(project, 'bgm', 't1')
    expect(first).toEqual({ path: join(project, 'media', 'sounds', 'bgm', `${digest.slice(0, 16)}.mp3`), name: '夜行' })
    expect(await readFile(first.path)).toEqual(audio)
    await library.fetchInto(project, 'bgm', 't1')
    expect(calls.filter(url => url.endsWith('.mp3'))).toHaveLength(1)
  })

  it('refuses a download whose bytes differ from the catalog, and an entry the catalog does not have', async () => {
    const tampered = Buffer.from(audio)
    tampered[0] = 0
    const library = new SoundLibrary({ bgm: 'https://lib.example/bgm/catalog.json' }, fetcher(tampered).fetch)
    await expect(library.fetchInto(project, 'bgm', 't1')).rejects.toThrow('不一样')
    await expect(library.fetchInto(project, 'bgm', 'nope')).rejects.toThrow('没有这一项')
  })

  it('serves a sound of the project with byte ranges and nothing outside media/sounds', async () => {
    const library = new SoundLibrary({ bgm: 'https://lib.example/bgm/catalog.json' }, fetcher().fetch)
    const { path } = await library.fetchInto(project, 'bgm', 't1')
    const whole = await serveSound(project, path, null)
    expect([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges')]).toEqual([200, 'audio/mpeg', 'bytes'])
    const part = await serveSound(project, path, 'bytes=4-8')
    expect([part.status, part.headers.get('content-range')]).toEqual([206, `bytes 4-8/${String(audio.byteLength)}`])
    expect(Buffer.from(await part.arrayBuffer()).toString()).toBe('fake ')
    const outside = join(project, 'notes.mp3')
    await writeFile(outside, audio)
    expect((await serveSound(project, outside, null)).status).toBe(403)
    expect((await serveSound(project, join(project, 'media', 'sounds', 'gone.mp3'), null)).status).toBe(404)
  })
})
