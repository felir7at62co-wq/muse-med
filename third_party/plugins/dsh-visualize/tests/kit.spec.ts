// @vitest-environment jsdom

/**
 * The moving parts generated cards share, inside a real frame document:
 * numbers that roll, bars that fill, rows that keep their element, and the
 * sweep of a thing that just finished.
 */

import { describe, expect, it } from 'vitest'
import { buildFrameDoc } from '../src/shell.ts'
import { runFrame } from './run-frame.ts'

const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1' } as const
const run = (fragment: string, options: { still?: boolean; reduced?: boolean } = {}) => runFrame(
  buildFrameDoc({ ...BASE, fragment, still: options.still === true }),
  (window) => { window.matchMedia = ((query: string) => ({ matches: options.reduced === true && query.includes('reduced-motion') })) as typeof window.matchMedia },
)
/** A frame whose elements have been connected, which jsdom does after parsing. */
async function frame(fragment: string, options: { still?: boolean; reduced?: boolean } = {}) {
  const running = run(fragment, options)
  await running.settle()
  return running
}
const digits = (el: Element) => [...el.shadowRoot!.querySelectorAll('.n > *')].map(cell => cell.className === 'c'
  ? cell.textContent
  : String(Number(/-?(\d+)%/.exec((cell.firstElementChild as HTMLElement).style.transform)![1]) / 10)).join('')

type Viz = {
  rows: (list: unknown, items: readonly unknown[], options: object) => void
  sweep: (el: unknown) => void
}

describe('<viz-num>', () => {
  it('shows the formatted number, to readers of any kind', async () => {
    const { document } = await frame('<viz-num id="a" value="1280"></viz-num><viz-num id="b" value="0.125" percent></viz-num><viz-num id="c" value="87.4" digits="2" unit=" 积分"></viz-num><viz-num id="d"></viz-num><viz-num id="e" value="n/a"></viz-num>')
    const text = (id: string) => document.getElementById(id)!.getAttribute('aria-label')
    expect(['a', 'b', 'c', 'd', 'e'].map(text)).toEqual(['1,280', '12.5%', '87.40 积分', '—', 'n/a'])
    expect(digits(document.getElementById('a')!)).toBe('1,280')
    expect(document.getElementById('a')!.getAttribute('role')).toBe('img')
  })

  it('rolls to a new value, each digit keeping its column', async () => {
    const { document } = await frame('<viz-num id="a" value="99"></viz-num>')
    const el = document.getElementById('a')!
    const ones = el.shadowRoot!.querySelector('.n')!.lastElementChild
    el.setAttribute('value', '100')
    expect(digits(el)).toBe('100')
    expect(el.shadowRoot!.querySelector('.n')!.lastElementChild).toBe(ones)
    el.setAttribute('value', '7')
    expect(digits(el)).toBe('7')
    expect(el.shadowRoot!.querySelector('.n')!.children).toHaveLength(1)
    el.setAttribute('unit', '%')
    expect(el.getAttribute('aria-label')).toBe('7%')
  })
})

describe('<viz-bar>', () => {
  it('fills to its part of the whole and says so', async () => {
    const { document } = await frame('<viz-bar id="a" value="17" max="40"></viz-bar><viz-bar id="b" value="3"></viz-bar><viz-bar id="c" value="x" max="0"></viz-bar>')
    const width = (id: string) => (document.getElementById(id)!.shadowRoot!.querySelector('.f') as HTMLElement).style.width
    expect([width('a'), width('b'), width('c')]).toEqual(['42.5%', '100%', '0%'])
    const bar = document.getElementById('a')!
    expect([bar.getAttribute('role'), bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['progressbar', '17', '40'])
    bar.setAttribute('value', '40')
    expect(width('a')).toBe('100%')
  })
})

describe('motion', () => {
  it('is off where the host or the reader asks for less', async () => {
    for (const options of [{ still: true }, { reduced: true }]) {
      const { document, window } = await frame('<viz-num id="a" value="1"></viz-num><viz-bar id="b" value="1" max="2"></viz-bar><p id="p">x</p>', options)
      expect(document.getElementById('a')!.shadowRoot!.querySelector('.n')!.classList.contains('still')).toBe(true)
      expect(document.getElementById('b')!.shadowRoot!.querySelector('.t')!.classList.contains('still')).toBe(true)
      ;(window['dshViz'] as Viz).sweep(document.getElementById('p'))
      expect(document.getElementById('p')!.className).toBe('')
    }
    const { document } = await frame('<viz-num id="a" value="1"></viz-num>')
    expect(document.getElementById('a')!.shadowRoot!.querySelector('.n')!.classList.contains('still')).toBe(false)
  })
})

describe('dshViz.rows', () => {
  const setup = (options: { reduced?: boolean } = {}) => {
    const { document, window } = run('<ul id="list"></ul>', options)
    const viz = window['dshViz'] as Viz
    const list = document.getElementById('list')!
    const draw = (items: readonly { id: string; n: number; done?: boolean }[]) => viz.rows('#list', items, {
      key: (item: { id: string }) => item.id, tag: 'li',
      render: (item: { id: string; n: number }, row: Element) => { row.textContent = `${item.id}${item.n}` },
      done: (item: { done?: boolean }) => item.done === true,
    })
    return { list, draw, texts: () => [...list.children].map(row => row.textContent) }
  }

  it('keeps one element per item, in the order of the items', () => {
    const { list, draw, texts } = setup()
    draw([{ id: 'a', n: 1 }, { id: 'b', n: 2 }])
    const [a, b] = [...list.children]
    expect(a!.tagName).toBe('LI')
    expect(list.querySelector('.viz-row-in')).toBeNull()
    draw([{ id: 'c', n: 3 }, { id: 'b', n: 5 }, { id: 'a', n: 1 }])
    expect(texts()).toEqual(['c3', 'b5', 'a1'])
    expect([list.children[1], list.children[2]]).toEqual([b, a])
    expect(list.children[0]!.className).toBe('viz-row-in')
    draw([{ id: 'b', n: 5 }, { id: 'b', n: 9 }])
    expect(texts()).toEqual(['b5'])
    draw([])
    expect(texts()).toEqual([])
  })

  it('sweeps a row that becomes done, once, and none that was done already', () => {
    const { list, draw } = setup()
    draw([{ id: 'a', n: 1, done: true }, { id: 'b', n: 1 }])
    expect(list.querySelector('.viz-sweep')).toBeNull()
    draw([{ id: 'a', n: 1, done: true }, { id: 'b', n: 2, done: true }])
    expect([...list.querySelectorAll('.viz-sweep')].map(row => row.textContent)).toEqual(['b2'])
    list.children[1]!.classList.remove('viz-sweep')
    draw([{ id: 'a', n: 1, done: true }, { id: 'b', n: 2, done: true }])
    expect(list.querySelector('.viz-sweep')).toBeNull()
  })

  it('goes on from the numbers a row showed, however it is drawn anew', () => {
    const { document, window } = run('<div id="list"></div>')
    const viz = window['dshViz'] as Viz
    const seen: string[] = []
    const draw = (n: number) => viz.rows('#list', [{ id: 'a', n }], {
      key: (item: { id: string }) => item.id,
      render: (item: { n: number }, row: Element) => {
        row.textContent = ''
        for (const tag of ['viz-num', 'viz-bar']) {
          const part = document.createElement(tag)
          const set = part.setAttribute.bind(part)
          part.setAttribute = (name: string, value: string) => { if (name === 'value') seen.push(`${tag} ${value}`); set(name, value) }
          part.setAttribute('value', String(item.n))
          row.append(part)
        }
      },
    })
    draw(1)
    draw(2)
    expect(seen).toEqual(['viz-num 1', 'viz-bar 1', 'viz-num 2', 'viz-bar 2', 'viz-num 1', 'viz-num 2', 'viz-bar 1', 'viz-bar 2'])
    seen.length = 0
    draw(2)
    expect(seen).toEqual(['viz-num 2', 'viz-bar 2'])
  })

  it('draws without motion where asked', () => {
    const { list, draw } = setup({ reduced: true })
    draw([{ id: 'a', n: 1 }])
    draw([{ id: 'a', n: 1, done: true }, { id: 'b', n: 1 }])
    expect([...list.children].map(row => row.className)).toEqual(['', ''])
  })
})
