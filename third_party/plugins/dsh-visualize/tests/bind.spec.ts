/**
 * A card with live data shows its figures without a script of its own: the
 * attributes of bind.ts, read by the plugin's helper. Each spec runs the
 * assembled document in jsdom, as the sandboxed frame would.
 */

import { describe, expect, it, vi } from 'vitest'
import { bindingsOf, parseBindingPath } from '../src/bind.ts'
import { KIT_CSS } from '../src/kit.ts'
import { DATA_MESSAGE_TYPE, READING_MESSAGE_TYPE, type CardData } from '../src/data-protocol.ts'
import { buildFrameDoc } from '../src/shell.ts'
import { runFrame, type RunningFrame } from './run-frame.ts'

const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1', still: true, nonce: 'N' } as const
const AT = 1_764_000_000_000
const board = (data: object): CardData => ({ source: 'board', label: '转写', params: {}, reading: { at: AT, data: data as never } })
const shots = (reading: CardData['reading'], params = { project: 'p1' }): CardData => ({ source: 'shots', label: '镜头', params, reading })
const BOARD = board({
  counts: { active: 3, queued: 11 }, name: 'A<b>x</b>', ok: true, off: false, state: 'In Progress!', pct: 62.5, at: AT,
  rows: [{ id: 'a', title: '闪婚后被大佬宠上天', done: 17, total: 40, finished: false, tags: ['x', 'y'] }, { id: 'b', title: '重生之我在片场当替身', done: 40, total: 40, finished: true, tags: [] }],
})

async function show(fragment: string, data: CardData[] = [BOARD], options: { dataToken?: string } = { dataToken: 'data:1' }): Promise<RunningFrame> {
  const frame = runFrame(buildFrameDoc({ ...BASE, data, ...options, fragment }))
  await frame.settle()
  return frame
}
const text = (frame: RunningFrame, selector: string): string | undefined => frame.document.querySelector(selector)?.textContent ?? undefined
const attr = (frame: RunningFrame, selector: string, name: string): string | null | undefined => frame.document.querySelector(selector)?.getAttribute(name)
async function reading(frame: RunningFrame, id: number, body: object, source: unknown = frame.window, token = 'data:1'): Promise<void> {
  frame.window.dispatchEvent(new (frame.window as unknown as { MessageEvent: typeof MessageEvent }).MessageEvent('message', {
    data: { type: READING_MESSAGE_TYPE, token, id, reading: body },
    source: source as Window,
  }))
  await frame.settle()
}

describe('a path', () => {
  it('reads a source, which declaration of it, and steps into what it gave', () => {
    expect(parseBindingPath('board')).toEqual({ kind: 'source', source: 'board', nth: 1, keys: [] })
    expect(parseBindingPath('shots#2.rows[0].title')).toEqual({ kind: 'source', source: 'shots', nth: 2, keys: ['rows', 0, 'title'] })
    expect(parseBindingPath('.counts.done')).toEqual({ kind: 'relative', keys: ['counts', 'done'] })
    expect(parseBindingPath('.')).toEqual({ kind: 'relative', keys: [] })
    expect(parseBindingPath('[2].x')).toEqual({ kind: 'relative', keys: [2, 'x'] })
    expect(parseBindingPath('#')).toEqual({ kind: 'row' })
  })

  it('is nothing else', () => {
    for (const bad of ['', 'Board.x', 'board..x', 'board.x y', 'board.x()', 'board[-1]', 'board["x"]', 'board.1', 'board#0', 'board#100', '1board', 'a-b.c', 'board.x;']) {
      expect(parseBindingPath(bad), bad).toBeUndefined()
    }
  })

  it('is checked wherever it stands in a card, quoted or not', () => {
    const found = bindingsOf('<p data-viz-text="board.n"></p><i data-viz-value=board.m></i><b data-viz-each=\'shots#2.rows\'></b><u data-viz-at="board"></u><s data-viz-var="pct:board.p"></s>')
    expect(found.map(({ attribute, source }) => [attribute, source?.name, source?.nth])).toEqual([
      ['text', 'board', 1], ['value', 'board', 1], ['each', 'shots', 2], ['at', 'board', 1], ['var', 'board', 1],
    ])
    expect(bindingsOf('<p data-viz-text="board n" data-viz-key="board.id" data-viz-at="Board" data-viz-as="ago" data-viz-var="Pct:board.p"></p>').map(({ problem }) => problem !== undefined)).toEqual([true, true, true, true, true])
    expect(bindingsOf('<p data-viz-text=".title" data-viz-key=".id" data-viz-state="#"></p>').map(({ problem }) => problem)).toEqual([undefined, undefined, undefined])
  })
})

describe('in the frame', () => {
  it('starts from the recorded reading and asks the card for more', async () => {
    const frame = await show('<p id="n" data-viz-text="board.counts.active"></p>', [BOARD, shots({ at: AT + 500, failure: '没有登录' })])
    expect(text(frame, '#n')).toBe('3')
    expect(frame.posted.filter(message => (message as { type: string }).type === DATA_MESSAGE_TYPE)).toEqual([
      { type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'open', id: 1, source: 'board', params: {} },
      { type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'open', id: 2, source: 'shots', params: { project: 'p1' } },
    ])
    await reading(frame, 1, { at: AT + 2, data: { counts: { active: 4 } } })
    expect(text(frame, '#n')).toBe('4')
  })

  it('keeps the last figures where a source cannot be read, and says why', async () => {
    const frame = await show('<p id="n" data-viz-text="board.counts.active"></p><small id="why" data-viz-failure="board"></small><u id="when" data-viz-at="board"></u>')
    expect((frame.document.querySelector('#why') as HTMLElement).hidden).toBe(true)
    await reading(frame, 1, { at: AT + 3, failure: '暂时读不到' })
    expect(text(frame, '#n')).toBe('3')
    expect(text(frame, '#why')).toBe('暂时读不到')
    expect((frame.document.querySelector('#why') as HTMLElement).hidden).toBe(false)
    expect(text(frame, '#when')).toMatch(/^\d\d:\d\d:\d\d$/u)
  })

  it('takes readings only from the page around it, for its own document and subscription', async () => {
    const frame = await show('<p id="n" data-viz-text="board.counts.active"></p>')
    const body = { at: AT + 2, data: { counts: { active: 9 } } }
    await reading(frame, 1, body, null)
    await reading(frame, 1, body, frame.window, 'data:0')
    await reading(frame, 7, body)
    expect(text(frame, '#n')).toBe('3')
  })

  it('shows the recorded readings alone where nothing answers', async () => {
    const frame = await show('<p id="n" data-viz-text="board.counts.active"></p>', [BOARD], {})
    expect(text(frame, '#n')).toBe('3')
    expect(frame.posted.filter(message => (message as { type: string }).type === DATA_MESSAGE_TYPE)).toEqual([])
  })

  it('runs no script of the card, and none of its handlers', async () => {
    const frame = await show('<p id="n" data-viz-text="board.counts.active"></p><script>window.ran = 1</script><svg><script>window.ran = 2</script></svg><img src="data:," onerror="window.ran = 3">')
    expect(frame.window['ran']).toBeUndefined()
    expect(text(frame, '#n')).toBe('3')
  })

  it('cannot be broken out of by what a service says', async () => {
    const frame = await show('<p id="n" data-viz-text="board.name"></p><u id="m" data-viz-text="board.m"></u>', [board({ name: '</script><script>window.ran = 1</script>', m: '<img src=x onerror="window.ran = 2">' })])
    expect(frame.window['ran']).toBeUndefined()
    expect(text(frame, '#n')).toBe('</script><script>window.ran = 1</script>')
    expect(frame.document.querySelector('img')).toBeNull()
  })
})

describe('a link', () => {
  const click = (frame: RunningFrame, selector: string, type = 'click'): boolean => {
    const target = frame.document.querySelector(selector)!
    const event = new (frame.window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent(type, { bubbles: true, cancelable: true })
    target.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('goes nowhere unless it is to a place in the card', async () => {
    const frame = await show([
      '<a id="out" href="https://example.com/">x</a><a id="rel" href="other.html">x</a><a id="empty" href="">x</a><a id="mail" href="mailto:a@b.c">x</a>',
      '<a id="in" href="#top"><b id="inner">up</b></a><area id="area" href="https://example.com/"><area id="areain" href="#top">',
    ].join(''))
    for (const id of ['#out', '#rel', '#empty', '#mail', '#area']) expect(click(frame, id), id).toBe(true)
    for (const id of ['#in', '#inner', '#areain']) expect(click(frame, id), id).toBe(false)
    expect(click(frame, '#out', 'auxclick')).toBe(true)
  })

  it('loses its address once the card is parsed, unless it stays in the card', async () => {
    const frame = await show([
      '<a id="a" href="https://example.com/">x</a><a id="b" href="#top">x</a><a id="c" href=" https://example.com/">x</a><a id="n">no address</a>',
      '<svg><a id="d" xlink:href="https://example.com/"><text>x</text></a><a id="e" href="#x"><set id="s" attributeName="xlink:href" to="https://example.com/"/><animate id="t" attributeName="width" to="3"/></a></svg>',
    ].join(''))
    const get = (id: string, name = 'href'): string | null => frame.document.getElementById(id)!.getAttribute(name)
    expect([get('a'), get('b'), get('c'), get('n')]).toEqual([null, '#top', null, null])
    expect(get('d', 'xlink:href')).toBeNull()
    expect(get('e')).toBe('#x')
    expect(frame.document.getElementById('s')).toBeNull()
    expect(frame.document.getElementById('t')).not.toBeNull()
  })

  it('is stopped from a link inside it, however the markup was written', async () => {
    const frame = await show('<div id="box"><span><a id="deep" href="https://example.com/"><i id="leaf">x</i></a></span></div>')
    expect(click(frame, '#leaf')).toBe(true)
  })

  it('is not dragged out of the card, nor dropped in', async () => {
    const frame = await show('<a id="out" href="https://example.com/">x</a>')
    for (const type of ['dragstart', 'dragover', 'drop']) expect(click(frame, '#out', type), type).toBe(true)
  })

  it('keeps its address in a card without live data, which opens it through the card (link-bridge.spec.tsx)', async () => {
    const frame = runFrame(buildFrameDoc({ ...BASE, fragment: '<a id="out" href="https://example.com/">x</a>' }))
    await frame.settle()
    expect(frame.document.getElementById('out')!.getAttribute('href')).toBe('https://example.com/')
  })
})

describe('what an attribute puts in', () => {
  it('never fills a style, whose text is CSS, or runs a script element', async () => {
    const frame = await show('<style id="s" data-viz-text="board.name">p { color: red }</style><svg><style id="v" data-viz-text="board.name">a {}</style></svg><i id="t" data-viz-text="board.name"></i>')
    expect(text(frame, '#s')).toBe('p { color: red }')
    expect(text(frame, '#v')).toBe('a {}')
    expect(text(frame, '#t')).toBe('A<b>x</b>')
  })

  it('hides an element for good where it is hidden, whatever the card gives it to display', () => {
    expect(KIT_CSS).toContain('[hidden] { display: none !important; }')
  })

  it('sets text, and a time stamp where asked', async () => {
    const frame = await show('<i id="a" data-viz-text="board.counts.queued"></i><i id="b" data-viz-text="board.at" data-viz-as="time"></i><i id="c" data-viz-text="board.name"></i><i id="d" data-viz-text="board.counts.nope"></i><i id="e" data-viz-text="board.counts"></i>')
    expect(text(frame, '#a')).toBe('11')
    expect(text(frame, '#b')).toMatch(/^\d\d:\d\d$/u)
    expect(text(frame, '#c')).toBe('A<b>x</b>')
    expect(frame.document.querySelector('#c b')).toBeNull()
    for (const id of ['#d', '#e']) {
      expect(text(frame, id), id).toBe('')
      expect(attr(frame, id, 'data-viz-nodata'), id).toBe('')
    }
    expect(attr(frame, '#a', 'data-viz-nodata')).toBeNull()
  })

  it('sets value and max for the parts, done, show, state and numbers for CSS', async () => {
    const frame = await show([
      '<viz-num id="n" data-viz-value="board.counts.active"></viz-num>',
      '<viz-bar id="bar" data-viz-value="board.rows[0].done" data-viz-max="board.rows[0].total" data-viz-done="board.rows[0].finished"></viz-bar>',
      '<viz-bar id="gone" data-viz-value="board.nope"></viz-bar>',
      '<i id="on" data-viz-show="board.ok"></i><i id="off" data-viz-show="board.off"></i><i id="missing" data-viz-show="board.nope"></i>',
      '<i id="st" data-viz-state="board.state"></i><i id="nost" data-viz-state="board.nope" data-state="old"></i>',
      '<i id="v" data-viz-var="pct:board.pct"></i><i id="vtext" data-viz-var="pct:board.name"></i>',
    ].join(''))
    expect(attr(frame, '#n', 'value')).toBe('3')
    expect([attr(frame, '#bar', 'value'), attr(frame, '#bar', 'max'), attr(frame, '#bar', 'done')]).toEqual(['17', '40', null])
    expect(attr(frame, '#gone', 'value')).toBeNull()
    expect([...['#on', '#off', '#missing'].map(id => (frame.document.querySelector(id) as HTMLElement).hidden)]).toEqual([false, true, true])
    expect(attr(frame, '#st', 'data-state')).toBe('in-progress-')
    expect(attr(frame, '#nost', 'data-state')).toBeNull()
    expect((frame.document.querySelector('#v') as HTMLElement).style.getPropertyValue('--viz-pct')).toBe('62.5')
    expect((frame.document.querySelector('#vtext') as HTMLElement).style.getPropertyValue('--viz-pct')).toBe('')
  })

  it('draws a list, a row for an item, keeps their elements, and reads the item and its number', async () => {
    const frame = await show([
      '<ul id="list" data-viz-each="board.rows" data-viz-key=".id" data-viz-row-done=".finished">',
      '<li id="tpl" class="row" data-viz-state=".id"><b data-viz-text=".title"></b> <i data-viz-text="#"></i> <viz-bar data-viz-value=".done" data-viz-max=".total"></viz-bar>',
      '<ol data-viz-each=".tags"><li data-viz-text="."></li></ol></li><li>dropped</li></ul>',
    ].join(''))
    const rows = () => [...frame.document.querySelectorAll('#list > li')]
    expect(rows().map(row => row.querySelector('b')?.textContent)).toEqual(['闪婚后被大佬宠上天', '重生之我在片场当替身'])
    expect(rows().map(row => row.querySelector('i')?.textContent)).toEqual(['1', '2'])
    expect(rows().map(row => row.getAttribute('data-state'))).toEqual(['a', 'b'])
    expect(rows().map(row => row.getAttribute('class'))).toEqual(['row', 'row'])
    expect(rows().map(row => row.hasAttribute('id'))).toEqual([false, false])
    expect(rows().map(row => [...row.querySelectorAll('ol > li')].map(tag => tag.textContent))).toEqual([['x', 'y'], []])
    expect(rows().map(row => row.querySelector('viz-bar')?.getAttribute('value'))).toEqual(['17', '40'])
    const first = rows()[0]
    await reading(frame, 1, { at: AT + 5, data: { rows: [{ id: 'b', title: 'B', done: 1, total: 2, tags: [] }, { id: 'a', title: 'A', done: 2, total: 2, tags: ['z'] }, { id: 'c', title: 'C', done: 0, total: 2, tags: [] }] } })
    expect(rows().map(row => row.querySelector('b')?.textContent)).toEqual(['B', 'A', 'C'])
    expect(rows()[1]).toBe(first)
    expect(rows().map(row => row.querySelector('i')?.textContent)).toEqual(['1', '2', '3'])
    await reading(frame, 1, { at: AT + 6, data: {} })
    expect(rows()).toHaveLength(0)
    expect(attr(frame, '#list', 'data-viz-nodata')).toBe('')
  })

  it('draws no more than 200 rows, and takes a row\'s key from its place where it has none', async () => {
    const many = Array.from({ length: 250 }, (_, n) => ({ n }))
    const frame = await show('<ul id="l" data-viz-each="board.rows"><li data-viz-key=".id"><i data-viz-text=".n"></i></li></ul>', [board({ rows: many })])
    expect(frame.document.querySelectorAll('#l > li')).toHaveLength(200)
  })

  it('reads the second declaration of a source with its own parameters', async () => {
    const frame = await show('<i id="a" data-viz-text="shots.n"></i><i id="b" data-viz-text="shots#2.n"></i><i id="c" data-viz-text="shots#3.n"></i>', [
      shots({ at: AT, data: { n: 1 } }, { project: 'p1' }), shots({ at: AT, data: { n: 2 } }, { project: 'p2' }),
    ])
    expect([text(frame, '#a'), text(frame, '#b'), text(frame, '#c')]).toEqual(['1', '2', ''])
  })

  it('reads what the source gave, and nothing of what an object has by being one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const frame = await show('<i id="a" data-viz-text="board.constructor"></i><i id="b" data-viz-text="board.__proto__"></i><i id="c" data-viz-text="board.rows.length"></i><i id="d" data-viz-text="board.rows[5].id"></i><i id="e" data-viz-text="board.toString"></i>')
    expect(['#a', '#b', '#d', '#e'].map(id => text(frame, id))).toEqual(['', '', '', ''])
    expect(text(frame, '#c')).toBe('2')
    warn.mockRestore()
  })
})

describe('a control that sets a parameter', () => {
  const opened = (frame: RunningFrame) => frame.posted.filter(message => (message as { type: string; op?: string }).type === DATA_MESSAGE_TYPE)
    .map(message => message as { op: string; id: number; source?: string; params?: object })
  const later = (frame: RunningFrame, ms = 10) => new Promise<void>((done) => { frame.window.setTimeout(done, ms) })

  it('is a source and one of its parameters', () => {
    expect(bindingsOf('<select data-viz-param="board.state"></select><button data-viz-param="shots#2.cursor"></button>').map(({ source }) => [source?.name, source?.nth]))
      .toEqual([['board', 1], ['shots', 2]])
    expect(bindingsOf('<input data-viz-param="board"><input data-viz-param="board.State"><input data-viz-param="board.a.b">').map(({ problem }) => problem !== undefined)).toEqual([true, true, true])
  })

  it('reads its source again with what the user chose, and a button\'s value until a filter changes', async () => {
    const frame = await show(`<select id="s" data-viz-param="board.state"><option value="">全部</option><option value="done">完成</option></select>
      <button id="more" data-viz-param="board.cursor" value="c2">更多</button><button id="first" data-viz-param="board.cursor" value="">第一页</button>
      <p data-viz-text="board.counts.active"></p>`)
    const select = frame.document.getElementById('s') as HTMLSelectElement
    select.value = 'done'
    select.dispatchEvent(new frame.window.Event('change', { bubbles: true }))
    await later(frame)
    ;(frame.document.getElementById('more') as HTMLButtonElement).click()
    await later(frame)
    select.value = ''
    select.dispatchEvent(new frame.window.Event('change', { bubbles: true }))
    await later(frame)
    expect(opened(frame).map(({ op, params }) => [op, params])).toEqual([
      ['open', {}], ['close', undefined], ['open', { state: 'done' }], ['close', undefined], ['open', { state: 'done', cursor: 'c2' }],
      ['close', undefined], ['open', {}],
    ])
  })

  it('never changes a parameter the call declared', async () => {
    const frame = await show('<input id="p" data-viz-param="shots.project"><p data-viz-text="shots.n"></p>', [shots({ at: AT, data: { n: 1 } })])
    const input = frame.document.getElementById('p') as HTMLInputElement
    input.value = 'p2'
    input.dispatchEvent(new frame.window.Event('change', { bubbles: true }))
    await later(frame)
    expect(opened(frame).filter(({ op }) => op === 'open').map(({ params }) => params)).toEqual([{ project: 'p1' }, { project: 'p1' }])
  })
})
