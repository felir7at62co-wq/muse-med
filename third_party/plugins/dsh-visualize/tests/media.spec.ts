/**
 * Outputs a live source names by reference: the frame asks the card around it
 * for links, the card asks the Host, the Host asks the source for a caller it
 * admits, and the card's document loads images and media from the origins the
 * source was recorded with and from nowhere else.
 */

import { describe, expect, it, vi } from 'vitest'
import { handleMediaRequest, VisualizeBridge, type Config, type DataMedia, type DataSource } from '../src/bridge.ts'
import {
  cardDataFrom, isMediaLink, MEDIA_MESSAGE_TYPE, MEDIA_REPLY_TYPE, MEDIA_ROUTE_PATH, MEDIA_UNAVAILABLE, mediaHostsFrom, mediaHostsOf, mediaItemsFrom,
  mediaRefsFrom, readMediaMessage, REFUSED_TEXT, type CardData, type MediaItem,
} from '../src/data-protocol.ts'
import { liveCsp } from '../src/confine.ts'
import { buildFrameDoc } from '../src/shell.ts'
import { runFrame, type RunningFrame } from './run-frame.ts'

const HOST = 'https://muse.tos-cn-beijing.volces.com'
const link = (name: string) => `${HOST}/muse-gen/out/202611/g1/${name}?X-Tos-Signature=s`
const AT = 1_764_000_000_000
const gen = (reading: CardData['reading'] = { at: AT, data: { items: [{ id: 'g1', outputs: [{ ref: 'o1' }, { ref: 'o2' }] }, { id: 'g2', outputs: [{ ref: 'o3' }] }] } }): CardData => ({
  source: 'gen', label: '生成', params: {}, reading, mediaHosts: [HOST],
})

describe('the protocol', () => {
  it('takes only https origins with a host name as media origins', () => {
    expect(mediaHostsFrom([HOST, 'http://muse.example.com', 'https://muse.example.com/path', 'https://localhost', "https://x.com'; img-src *", 'https://a.example.com:8443'])).toEqual([HOST, 'https://a.example.com:8443'])
    expect(mediaHostsFrom([])).toBeUndefined()
    expect(mediaHostsFrom('https://x.com')).toBeUndefined()
  })

  it('takes a link from those origins alone', () => {
    expect(isMediaLink(link('1.mp4'), [HOST])).toBe(true)
    expect(isMediaLink('https://evil.example.com/x.png', [HOST])).toBe(false)
    expect(isMediaLink(`https://user:pw@${HOST.slice(8)}/x`, [HOST])).toBe(false)
    expect(isMediaLink('not a url', [HOST])).toBe(false)
  })

  it('reads an answer per reference, in order, and makes anything else a failure', () => {
    const items = mediaItemsFrom([
      { ref: 'o1', url: link('1.jpg'), expiresAt: 5, kind: 'image', w: 720, h: 1280, sec: -1 },
      { ref: 'o2', failure: '已删除' },
      { ref: 'o3', url: 'https://evil.example.com/3.jpg', expiresAt: 5, kind: 'image' },
      { ref: 'other', url: link('4.jpg'), expiresAt: 5, kind: 'image' },
    ], ['o1', 'o2', 'o3', 'o4', 'o5'], [HOST])
    expect(items).toEqual([
      { ref: 'o1', url: link('1.jpg'), expiresAt: 5, kind: 'image', w: 720, h: 1280 },
      { ref: 'o2', failure: '已删除' },
      { ref: 'o3', failure: MEDIA_UNAVAILABLE },
      { ref: 'o4', failure: MEDIA_UNAVAILABLE },
      { ref: 'o5', failure: MEDIA_UNAVAILABLE },
    ])
  })

  it('takes 1–120 distinct short references', () => {
    expect(mediaRefsFrom(['a', 'b'])).toEqual(['a', 'b'])
    for (const bad of [[], ['a', 'a'], [''], ['x'.repeat(201)], [1], Array.from({ length: 121 }, (_, n) => `r${String(n)}`), 'a']) expect(mediaRefsFrom(bad)).toBeUndefined()
  })

  it('keeps a source\'s media origins with the card unless the source was refused', () => {
    const [kept, refused] = cardDataFrom([gen(), { ...gen({ at: AT, failure: REFUSED_TEXT, refused: true }), mediaHosts: [HOST] }])
    expect(kept?.mediaHosts).toEqual([HOST])
    expect(refused).not.toHaveProperty('mediaHosts')
    expect(mediaHostsOf([kept!, refused!])).toEqual([HOST])
  })

  it('reads a frame\'s request for links, and nothing malformed', () => {
    const message = { type: MEDIA_MESSAGE_TYPE, token: 't', id: 3, source: 'gen', refs: ['o1'], size: 'thumb' }
    expect(readMediaMessage(message, 't')).toEqual({ id: 3, source: 'gen', refs: ['o1'], size: 'thumb' })
    for (const bad of [{ token: 'u' }, { size: 'huge' }, { refs: [] }, { source: 'Gen' }, { id: 1.5 }, { type: 'other' }]) expect(readMediaMessage({ ...message, ...bad }, 't')).toBeUndefined()
  })
})

describe('the card\'s document', () => {
  const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1', still: true, nonce: 'N', dataToken: 'data:1' } as const
  const policy = (doc: string) => /Content-Security-Policy" content="([^"]+)"/u.exec(doc)?.[1] ?? ''

  it('loads images and media from its sources\' origins, and nothing else from anywhere', () => {
    expect(liveCsp('N', [HOST])).toContain(`img-src blob: data: ${HOST}`)
    const doc = policy(buildFrameDoc({ ...BASE, fragment: '<viz-img data-viz-ref="gen.items[0].outputs[0].ref"></viz-img>', data: [gen()] }))
    expect(doc).toContain(`img-src blob: data: ${HOST}`)
    expect(doc).toContain(`media-src blob: data: ${HOST}`)
    expect(doc).toContain("connect-src 'none'")
    expect(doc).toContain("script-src 'nonce-N'")
  })

  it('loads from no origin of a refused source, nor of one without outputs', () => {
    const refused = { ...gen({ at: AT, failure: REFUSED_TEXT, refused: true }) }
    expect(policy(buildFrameDoc({ ...BASE, fragment: '<p data-viz-text="gen.x"></p>', data: [refused] }))).toContain('img-src blob: data:;')
    const { mediaHosts: _hosts, ...plain } = gen()
    expect(policy(buildFrameDoc({ ...BASE, fragment: '<p data-viz-text="gen.x"></p>', data: [plain] }))).toContain('img-src blob: data:;')
  })
})

describe('the route', () => {
  const config: Config = { sources: ['gen', 'board'], maxSources: 4, maxAnswerBytes: 4096, readTimeoutMs: 1000, actions: [] }
  const card = { sessionId: 's', callId: 'call-1' }
  const post = (body: unknown) => new Request(`http://dsh.test${MEDIA_ROUTE_PATH}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
  function setup({ admits = () => true, read }: { admits?: DataSource['admits']; read?: DataMedia['read'] } = {}) {
    const media = vi.fn<DataMedia['read']>(read ?? (async refs => refs.map((ref): MediaItem => ({ ref, url: link(`${ref}.jpg`), expiresAt: 9, kind: 'image' }))))
    const bridge = new VisualizeBridge(config)
    const base = { label: 'x', description: 'x', freshMs: 1000, rule: 'only the owner', read: async () => ({ data: {}, summary: '' }) }
    bridge.register({ ...base, name: 'gen', admits, media: { hosts: [HOST], read: media } })
    bridge.register({ ...base, name: 'board', admits: () => true })
    const ask = async (body: unknown) => {
      const response = await handleMediaRequest(bridge, post(body))
      return { status: response.status, cache: response.headers.get('cache-control'), body: await response.json() as unknown }
    }
    return { bridge, media, ask }
  }
  const use = (source: string): CardData => ({ source, label: source, params: {}, reading: { at: 1, data: {} } })

  it('gives links for a source the recorded call declared, never cached', async () => {
    const { bridge, media, ask } = setup()
    bridge.noteCard('s', 'call-1', [use('gen')])
    expect(await ask({ ...card, source: 'gen', refs: ['o1', 'o2'], size: 'thumb' })).toEqual({
      status: 200, cache: 'no-store',
      body: { items: [{ ref: 'o1', url: link('o1.jpg'), expiresAt: 9, kind: 'image' }, { ref: 'o2', url: link('o2.jpg'), expiresAt: 9, kind: 'image' }] },
    })
    expect(media).toHaveBeenCalledWith(['o1', 'o2'], 'thumb', expect.objectContaining({ sessionId: 's' }))
  })

  it('gives none for a source the call did not declare, one without outputs, or no card', async () => {
    const { bridge, media, ask } = setup()
    bridge.noteCard('s', 'call-1', [use('board')])
    expect((await ask({ ...card, source: 'gen', refs: ['o1'], size: 'thumb' })).status).toBe(403)
    expect((await ask({ ...card, source: 'board', refs: ['o1'], size: 'thumb' })).status).toBe(404)
    expect((await ask({ sessionId: 's', callId: 'call-9', source: 'gen', refs: ['o1'], size: 'thumb' })).status).toBe(403)
    for (const bad of ['{', { ...card, source: 'gen', refs: [], size: 'thumb' }, { ...card, source: 'gen', refs: ['o1'], size: 'huge' }, { source: 'gen', refs: ['o1'], size: 'thumb' }]) {
      expect((await ask(bad)).status).toBe(400)
    }
    expect(media).not.toHaveBeenCalled()
  })

  it('says only who may have it to a caller the source does not admit, and keeps links from elsewhere out', async () => {
    const refused = setup({ admits: () => false })
    refused.bridge.noteCard('s', 'call-1', [use('gen')])
    expect((await refused.ask({ ...card, source: 'gen', refs: ['o1'], size: 'full' })).body).toEqual({ items: [{ ref: 'o1', failure: 'only the owner' }] })
    expect(refused.media).not.toHaveBeenCalled()
    const foreign = setup({ read: async refs => refs.map(ref => ({ ref, url: 'https://evil.example.com/x.jpg', expiresAt: 9, kind: 'image' as const })) })
    foreign.bridge.noteCard('s', 'call-1', [use('gen')])
    expect((await foreign.ask({ ...card, source: 'gen', refs: ['o1'], size: 'full' })).body).toEqual({ items: [{ ref: 'o1', failure: MEDIA_UNAVAILABLE }] })
    const failing = setup({ read: async () => { throw Object.assign(new Error('没有登录 Muse 账号'), { expose: true }) } })
    failing.bridge.noteCard('s', 'call-1', [use('gen')])
    expect((await failing.ask({ ...card, source: 'gen', refs: ['o1'], size: 'full' })).body).toEqual({ items: [{ ref: 'o1', failure: '没有登录 Muse 账号' }] })
  })
})

describe('in the frame', () => {
  const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1', still: true, nonce: 'N' } as const
  const LIST = '<ul data-viz-each="gen.items"><li><viz-img data-viz-ref=".outputs[0].ref"></viz-img><viz-video data-viz-ref=".outputs[1].ref"></viz-video></li></ul>'
  async function show(fragment: string, data: CardData[] = [gen()], dataToken: string | null = 'data:1'): Promise<RunningFrame> {
    const frame = runFrame(buildFrameDoc({ ...BASE, data, ...dataToken === null ? {} : { dataToken }, fragment }))
    await frame.settle()
    await new Promise(resolve => setTimeout(resolve, 60))
    return frame
  }
  const asked = (frame: RunningFrame) => frame.posted.filter(message => (message as { type: string }).type === MEDIA_MESSAGE_TYPE) as { id: number; source: string; refs: string[]; size: string }[]
  async function answer(frame: RunningFrame, request: { id: number; source: string; refs: string[]; size: string }, items: MediaItem[], source: unknown = frame.window): Promise<void> {
    frame.window.dispatchEvent(new (frame.window as unknown as { MessageEvent: typeof MessageEvent }).MessageEvent('message', {
      data: { ...request, type: MEDIA_REPLY_TYPE, token: 'data:1', items }, source: source as Window,
    }))
    await frame.settle()
  }
  const shadow = (frame: RunningFrame, selector: string, inner: string) => frame.document.querySelectorAll(selector)[0]?.shadowRoot?.querySelector(inner)

  it('asks once for the references of every part, with their source, and shows what comes back', async () => {
    const frame = await show(LIST)
    const [request] = asked(frame)
    expect(asked(frame)).toHaveLength(1)
    expect(request).toMatchObject({ token: 'data:1', source: 'gen', size: 'thumb' })
    expect([...request!.refs].sort()).toEqual(['o1', 'o2', 'o3'])
    expect(frame.document.querySelector('viz-img')?.getAttribute('source')).toBe('gen')
    await answer(frame, request!, request!.refs.map((ref): MediaItem => (ref === 'o3' ? { ref, failure: '你没有权限看这条生成记录' } : { ref, url: link(`${ref}.jpg`), expiresAt: Date.now() + 3_600_000, kind: 'image', w: 9, h: 16 })))
    const img = shadow(frame, 'viz-img', 'img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe(link('o1.jpg'))
    expect(img.hidden).toBe(false)
    expect((frame.document.querySelector('viz-img') as HTMLElement).style.getPropertyValue('--viz-media-ratio')).toBe('9 / 16')
    expect(shadow(frame, 'viz-video', 'img')?.getAttribute('src')).toBe(link('o2.jpg'))
    const second = frame.document.querySelectorAll('viz-img')[1]?.shadowRoot
    expect(second?.querySelector('.x')?.textContent).toBe('你没有权限看这条生成记录')
  })

  it('takes answers only from the page around it, for a request it made', async () => {
    const frame = await show(LIST)
    const [request] = asked(frame)
    const items = request!.refs.map((ref): MediaItem => ({ ref, url: link(`${ref}.jpg`), expiresAt: Date.now() + 3_600_000, kind: 'image' }))
    await answer(frame, request!, items, null)
    await answer(frame, { ...request!, id: 99 }, items)
    expect(shadow(frame, 'viz-img', 'img')?.getAttribute('src')).toBeNull()
  })

  it('plays a video only when pressed, with a fresh link for the file', async () => {
    const frame = await show('<viz-video data-viz-ref="gen.items[0].outputs[0].ref"></viz-video>')
    const [thumb] = asked(frame)
    await answer(frame, thumb!, [{ ref: 'o1', url: link('o1.jpg'), expiresAt: Date.now() + 3_600_000, kind: 'image' }])
    const video = shadow(frame, 'viz-video', 'video') as HTMLVideoElement
    expect(video.hidden).toBe(true)
    expect(asked(frame)).toHaveLength(1)
    ;(shadow(frame, 'viz-video', '.p') as HTMLButtonElement).click()
    await new Promise(resolve => setTimeout(resolve, 60))
    const full = asked(frame)[1]
    expect(full).toMatchObject({ refs: ['o1'], size: 'full' })
    video.play = () => Promise.resolve()
    await answer(frame, full!, [{ ref: 'o1', url: link('o1.mp4'), expiresAt: Date.now() + 3_600_000, kind: 'video' }])
    expect(video.getAttribute('src')).toBe(link('o1.mp4'))
    expect(video.hidden).toBe(false)
  })

  it('asks for nothing where no source has outputs, or nothing answers', async () => {
    const { mediaHosts: _hosts, ...plain } = gen()
    expect(asked(await show(LIST, [plain]))).toEqual([])
    expect(asked(await show(LIST, [gen()], null))).toEqual([])
  })
})
