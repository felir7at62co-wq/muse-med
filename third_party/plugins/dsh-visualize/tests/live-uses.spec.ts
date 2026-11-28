import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VisualizeBridge, type Config, type DataSource } from '../src/bridge.ts'
import { sourcesSection, visualizeSkillProvider } from '../src/skill.ts'
import { noteCommittedCard, visualizeTool } from '../src/tool.ts'
import { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { visualizeMetaFrom } from '../src/fragment.ts'
import { REFUSED_TEXT } from '../src/data-protocol.ts'

/**
 * The `uses` argument: a card declares the live sources it reads, the tool
 * checks them against what the deployment offers and records one reading of
 * each, and the model is told what they said.
 */
const CONFIG: Config = { sources: ['board', 'library'], maxSources: 2, maxAnswerBytes: 4096, readTimeoutMs: 1000, actions: [] }
const board: DataSource = { name: 'board', label: '转写', description: 'the board. No parameters.', freshMs: 1000, rule: 'anyone', admits: () => true, read: async () => ({ data: { active: 3 }, summary: '在做 3 部' }) }
const library: DataSource = {
  name: 'library', label: '剧本库', description: 'scripts. Parameter: `q`.', freshMs: 1000, rule: 'anyone', admits: () => true,
  read: async ({ params, sessionId }) => {
    if (params['q'] === 'boom') throw Object.assign(new Error('数据站没有登录'), { expose: true })
    return { data: { q: params['q'] ?? null, session: sessionId ?? null }, summary: '共 130 部' }
  },
}

function setup(bridge: VisualizeBridge | undefined = offered()) {
  const written: string[] = []
  // A real context for everything the tool does not read; these stand in for the host's.
  const ctx = Object.assign(new Context(), {
    get: () => undefined,
    fs: {
      resolve: async (path: string) => ({ displayPath: path, path }),
      readText: async () => '<p id="x" data-viz-text="board.active"></p>',
      writeText: async (_target: unknown, content: string) => { written.push(content); return { version: 1 } },
    },
  })
  const tool = visualizeTool(ctx, 10_000, 'whale', { delivery: () => false }, () => bridge)
  const messages = [{ role: 'user', source: { kind: 'user' } }]
  const call = (args: Record<string, unknown>) => tool.execute(args as never, { callId: 'call-1', agent: { session: { header: { id: 'conversation', cwd: '/work' }, deriveMessages: () => messages } } } as never) as Promise<Record<string, unknown>>
  return { tool, call, written, messages }
}
function offered(...sources: DataSource[]) {
  const bridge = new VisualizeBridge(CONFIG, () => 7)
  for (const source of sources.length === 0 ? [board, library] : sources) bridge.register(source)
  return bridge
}
const CARD = '<p id="x" data-viz-text="board.active"></p>'

describe('uses', () => {
  it('records a reading of each source, and tells the model what they said', async () => {
    const { tool, call } = setup()
    const value = await call({ fragment: CARD, title: 'Board', uses: { data: [{ source: 'board' }, { source: 'library', params: { q: '盛夏' } }] } })
    expect(value['data']).toEqual([
      { source: 'board', label: '转写', params: {}, reading: { at: 7, data: { active: 3 } } },
      { source: 'library', label: '剧本库', params: { q: '盛夏' }, reading: { at: 7, data: { q: '盛夏', session: 'conversation' } } },
    ])
    expect(tool.output!.render!({} as never, value as never)).toContainEqual({ type: 'text', text: 'Live sources now:\n- board: 在做 3 部\n- library: 共 130 部' })
    const meta = tool.output!.presentationMeta!({} as never, value as never)
    expect(visualizeMetaFrom(meta)?.data).toEqual(value['data'])
  })

  it('makes the card although a source cannot be read, and says which', async () => {
    const { tool, call } = setup()
    const value = await call({ fragment: CARD, uses: { data: [{ source: 'board' }, { source: 'library', params: { q: 'boom' } }] } })
    expect((value['data'] as { reading: unknown }[])[1]!.reading).toEqual({ at: 7, failure: '数据站没有登录' })
    expect(JSON.stringify(tool.output!.render!({} as never, value as never))).toContain('- library: could not be read (数据站没有登录)')
  })

  it('asks a source about the conversation and its turn, and keeps and tells only that it was refused', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: { balance: 87 }, summary: '余额 87' }))
    const admits = vi.fn<DataSource['admits']>(() => false)
    const bridge = offered(board, { ...library, name: 'library', label: '花费', rule: 'It is only for the owner.', admits, read })
    const { tool, call, messages } = setup(bridge)
    const value = await call({ fragment: CARD, uses: { data: [{ source: 'board' }, { source: 'library', params: { q: 'x' } }] } })
    const asked = admits.mock.calls[0]![0]
    expect([asked.sessionId, asked.messages!()]).toEqual(['conversation', messages])
    expect((value['data'] as unknown[])[1]).toEqual({ source: 'library', label: '花费', params: { q: 'x' }, reading: { at: 7, failure: REFUSED_TEXT, refused: true } })
    expect(tool.output!.render!({} as never, value as never)).toContainEqual({ type: 'text', text: 'Live sources now:\n- board: 在做 3 部\n- library: refused. It is only for the owner.' })
    expect(JSON.stringify([value, tool.output!.presentationMeta!({} as never, value as never)])).not.toContain('87')
    expect(read).not.toHaveBeenCalled()
    // Later reads know the card once its result is committed: the source it was given, and not the one it was refused.
    expect(await bridge.card('conversation', 'call-1')).toBeUndefined()
    const exec = { name: 'visualize', callId: 'call-1', agent: { session: { header: { id: 'conversation' } } } }
    noteCommittedCard(bridge, exec, { isError: true })
    expect(await bridge.card('conversation', 'call-1')).toBeUndefined()
    noteCommittedCard(bridge, exec, { isError: false, value })
    expect(await bridge.card('conversation', 'call-1')).toMatchObject([{ source: 'board' }])
  })

  it('gives a result the pipeline\'s output check takes, also for a source whose outputs the card may show', async () => {
    const bridge = offered({ ...board, media: { hosts: ['https://muse.tos-cn-beijing.volces.com'], read: async () => [] } })
    const { tool, call } = setup(bridge)
    const value = await call({ fragment: CARD, uses: { data: [{ source: 'board' }] } })
    expect((value['data'] as { mediaHosts?: unknown }[])[0]!.mediaHosts).toEqual(['https://muse.tos-cn-beijing.volces.com'])
    expect(validateJsonSchemaValue(tool.output!.schema, value, 'value')).toEqual([])
  })

  it('is asked again on an update, whatever the card was given before', async () => {
    let open = true
    const bridge = offered({ ...board, admits: () => open })
    const { call } = setup(bridge)
    const patch = { action: 'update', path: 'viz/lab-0badf00d.html', title: 'T', old_str: '<p id="x"', new_str: '<p id="x" class="y"', uses: { data: [{ source: 'board' }] } }
    expect((await call(patch))['data']).toMatchObject([{ reading: { data: { active: 3 } } }])
    open = false
    await expect(call(patch)).rejects.toThrow('refused')
  })

  it('makes no card, and writes nothing, where every source is refused', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: { balance: 87 }, summary: '余额 87' }))
    const bridge = offered({ ...board, rule: 'It is only for the owner.', admits: () => false, read })
    const { call, written } = setup(bridge)
    await expect(call({ fragment: CARD, uses: { data: [{ source: 'board' }] } })).rejects.toThrow('no card was made: this conversation may not have its live sources\n- board: refused. It is only for the owner.')
    expect(written).toEqual([])
    expect(read).not.toHaveBeenCalled()
    expect(await bridge.card('conversation', 'call-1')).toBeUndefined()
  })

  it('leaves a card without live sources as it was', async () => {
    const { tool, call } = setup()
    for (const uses of [undefined, {}, { data: [] }]) {
      const value = await call({ fragment: '<p>x</p>', ...uses === undefined ? {} : { uses } })
      expect(value).not.toHaveProperty('data')
      expect(tool.output!.render!({} as never, value as never)).toHaveLength(1)
      expect(tool.output!.presentationMeta!({} as never, value as never)).not.toHaveProperty('data')
    }
  })

  it('refuses a source that is not offered, names those that are, and writes nothing', async () => {
    const { call, written } = setup()
    await expect(call({ fragment: CARD, uses: { data: [{ source: 'spending' }] } })).rejects.toThrow('no live source "spending"; offered sources: board, library')
    await expect(call({ fragment: CARD, uses: { data: [null] } })).rejects.toThrow('invalid arguments')
    await expect(call({ fragment: CARD, uses: { data: 'board' } })).rejects.toThrow('invalid arguments')
    await expect(call({ fragment: CARD, uses: { data: [{ source: 'library', params: { q: {} } }] } })).rejects.toThrow('malformed params for "library"; scripts. Parameter: `q`.')
    await expect(call({ fragment: CARD, uses: { data: [1, 2, 3].map(q => ({ source: 'library', params: { q } })) } })).rejects.toThrow('at most 2 live sources')
    await expect(call({ fragment: CARD, uses: { data: [{ source: 'library' }] } })).rejects.toThrow('the card reads "board" but `uses.data` does not declare it')
    await expect(call({ fragment: CARD })).rejects.toThrow('does not declare it')
    expect(written).toEqual([])
  })

  it('refuses anything from outside in a card with live sources, and nothing else', async () => {
    const { call } = setup()
    const uses = { data: [{ source: 'board' }] }
    for (const outside of ['<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js"></script>', '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Kalam">', '<style>@import url(https://esm.sh/x@1.0.0/y.css);</style>']) {
      await expect(call({ fragment: CARD + outside, uses })).rejects.toThrow('VZ012')
    }
    await expect(call({ fragment: CARD + '<img src="https://cdn.jsdelivr.net/a.png" alt="a">', uses })).rejects.toThrow('VZ011')
    for (const held of ['<iframe srcdoc="x"></iframe>', '<link rel="preconnect" href="#">', '<meta http-equiv="refresh" content="1">', '<object></object>', '<div><template shadowrootmode="open"><a href="#">x</a></template></div>']) {
      await expect(call({ fragment: CARD + held, uses })).rejects.toThrow('VZ013')
    }
    expect((await call({ fragment: '<p id="y"></p><script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.js"></script>' }))['path']).toBeDefined()
  })

  it('refuses a script of its own, whatever form it takes, and a link out', async () => {
    const { call } = setup()
    const uses = { data: [{ source: 'board' }] }
    for (const script of ['<script>run()</script>', '<script type="module">run()</script>', '<svg><script>run()</script></svg>', '<img src="data:," onerror="run()">', '<p onclick="run()">x</p>', '<a href="javascript:run()">x</a>', '<a href=" JavaScript:run()">x</a>']) {
      await expect(call({ fragment: CARD + script, uses }), script).rejects.toThrow('VZ014')
    }
    for (const out of [
      '<a href="https://example.com/">x</a>', '<a href="//example.com/">x</a>', '<a href="mailto:a@b.c">x</a>', '<svg><a href="https://example.com/"><text>x</text></a></svg>',
      // Where a browser and a reader of tags disagree about where a comment or a style ends:
      '<!--> <a href="https://example.com/">x</a> -->', '<!-- x --!> <a href=https://example.com/>x</a> -->',
      '<svg><style><div><a href="https://example.com/">x</a></div></style></svg>',
      '<svg><a href="#x"><set attributeName="href" to="https://example.com/"/></a></svg>', '<svg><a href="#x"><animate attributeName=xlink:href values="https://example.com/"/></a></svg>',
      '<a href="">x</a>', '<a href = "&#104;ttps://example.com/">x</a>',
    ]) {
      await expect(call({ fragment: CARD + out, uses }), out).rejects.toThrow('VZ015')
    }
    expect((await call({ fragment: CARD + '<a href="#top">up</a><svg><use href="#a"/></svg>', uses }))['path']).toBeDefined()
    // Without live sources the card runs as it did.
    expect((await call({ fragment: '<p>x</p><script>run()</script><a href="https://example.com/">x</a>' }))['path']).toBeDefined()
  })

  it('refuses attributes that do not say where a figure comes from, and a card that shows none', async () => {
    const { call } = setup()
    const uses = { data: [{ source: 'board' }] }
    await expect(call({ fragment: '<p data-viz-text="board n"></p>', uses })).rejects.toThrow('data-viz-text="board n" must be a path')
    await expect(call({ fragment: CARD + '<i data-viz-at="Board"></i>', uses })).rejects.toThrow('must be a source name')
    await expect(call({ fragment: CARD + '<ul data-viz-each="board.rows"><li data-viz-key="board.id"></li></ul>', uses })).rejects.toThrow('starting with a dot')
    await expect(call({ fragment: CARD + '<i data-viz-text="board#2.active"></i>', uses })).rejects.toThrow('declares 1')
    await expect(call({ fragment: CARD + '<style data-viz-text="board.active">p {}</style>', uses })).rejects.toThrow('would turn a figure into CSS')
    await expect(call({ fragment: '<p>nothing live</p>', uses })).rejects.toThrow('reads none of them')
    await expect(call({ fragment: '<p data-viz-text=".title"></p>', uses })).rejects.toThrow('reads none of them')
  })

  it('names the live sources in the tool\'s own description, for a model that has not loaded the skill', () => {
    const { tool } = setup()
    expect(tool.description).toContain('This host has live sources a card can show: `board` (转写: ')
    expect(tool.description).toContain('`library` (剧本库: ')
    expect(tool.description).toContain('keeps its figures current')
    // Only the first sentence of a source: its fields are the skill's to list.
    expect(tool.description).not.toContain('{ active')
    const none = setup(new VisualizeBridge(CONFIG, () => 7))
    expect(none.tool.description).not.toContain('live sources a card can show')
  })

  it('counts a source declared twice once', async () => {
    const { call } = setup()
    expect((await call({ fragment: CARD, uses: { data: [{ source: 'board' }, { source: 'board', params: {} }] } }))['data']).toHaveLength(1)
  })

  it('says so on a host that offers none', async () => {
    const none = /this host offers no live sources/u
    await expect(setup(new VisualizeBridge(CONFIG)).call({ fragment: CARD, uses: { data: [{ source: 'board' }] } })).rejects.toThrow(none)
    const tool = visualizeTool(new Context(), 10_000)
    await expect(tool.execute({ fragment: CARD, uses: { data: [{ source: 'board' }] } } as never, {} as never)).rejects.toThrow(none)
  })

  it('is restated on an update', async () => {
    const { call } = setup()
    const patch = { action: 'update', path: 'viz/lab-0badf00d.html', title: 'T', old_str: '<p id="x"', new_str: '<p id="x" class="y"' }
    await expect(call(patch)).rejects.toThrow('does not declare it')
    expect((await call({ ...patch, uses: { data: [{ source: 'board' }] } }))['data']).toHaveLength(1)
  })
})

describe('the skill', () => {
  it('lists the sources a card can declare now', async () => {
    const list = vi.fn(() => [board, library])
    const content = async (sources?: () => readonly DataSource[]) => (await visualizeSkillProvider('whale', () => ({}), sources).get({} as never, {} as never))!.content
    const text = await content(list)
    expect(text).toContain('## Live sources\n\nSources a card can declare here:\n\n- `board` (转写): the board. No parameters.\n- `library` (剧本库): scripts. Parameter: `q`.\n')
    expect(text.indexOf('## Live sources')).toBeLessThan(text.indexOf('## Active card style'))
    expect(await content()).not.toContain('## Live sources')
    expect(sourcesSection([])).toBe('')
  })
})
