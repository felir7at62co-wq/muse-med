/**
 * A form that asks for a tool: in a card with live data, a press of it hands
 * the values of the form's own visible controls to the card, and the card,
 * only while the reader presses inside the frame, drafts the request into the
 * composer for the reader to send (data-bridge.spec.tsx). The tool lets a
 * form ask only for a tool the deployment lists, and refuses values the
 * reader would not see.
 */

import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { VisualizeBridge, type Config, type DataSource } from '../src/bridge.ts'
import { ACTION_MESSAGE_TYPE, ACTION_REPLY_TYPE, actionArgsFrom, actionsOf, readActionMessage, type CardData } from '../src/data-protocol.ts'
import { buildFrameDoc } from '../src/shell.ts'
import { sourcesSection, sourcesToolNote } from '../src/skill.ts'
import { visualizeTool } from '../src/tool.ts'
import { runFrame, type RunningFrame } from './run-frame.ts'

const CONFIG: Config = { sources: ['board'], maxSources: 4, maxAnswerBytes: 4096, readTimeoutMs: 1000, actions: ['video_generate', 'image_generate'] }
const board: DataSource = { name: 'board', label: '转写', description: 'the board.', freshMs: 1000, rule: 'anyone', admits: () => true, read: async () => ({ data: { n: 3 }, summary: '3' }) }

describe('the protocol', () => {
  it('takes a form\'s values: names, short text, numbers, switches and short lists', () => {
    expect(actionArgsFrom({ prompt: '雨夜', duration_sec: 5, hd: true, refs: ['o1', 'o2'] })).toEqual({ prompt: '雨夜', duration_sec: 5, hd: true, refs: ['o1', 'o2'] })
    for (const bad of [
      [], 'x', { Prompt: 'x' }, { prompt: 'x'.repeat(1501) }, { n: Number.NaN }, { refs: Array.from({ length: 13 }, () => 'o') }, { refs: [1] }, { x: { y: 1 } }, { x: null },
      Object.fromEntries(Array.from({ length: 17 }, (_, n) => [`k${String(n)}`, 1])), { a: 'x'.repeat(1000), b: 'x'.repeat(1000) },
    ]) expect(actionArgsFrom(bad), JSON.stringify(bad).slice(0, 40)).toBeUndefined()
  })

  it('reads a frame\'s press, with the button\'s words cut short', () => {
    const message = { type: ACTION_MESSAGE_TYPE, token: 't', id: 2, action: 'video_generate', args: { prompt: 'x' }, label: `  生成\n${'字'.repeat(50)}` }
    expect(readActionMessage(message, 't')).toEqual({ id: 2, action: 'video_generate', args: { prompt: 'x' }, label: `生成 ${'字'.repeat(37)}` })
    for (const bad of [{ token: 'u' }, { action: 'Video' }, { args: [] }, { id: 'x' }]) expect(readActionMessage({ ...message, ...bad }, 't')).toBeUndefined()
  })

  it('finds every form\'s tool, quoted or not, in any case', () => {
    expect(actionsOf('<form data-viz-call="video_generate"></form><form data-viz-call=image_generate></form><form data-viz-call=\'video_generate\'>')).toEqual(['video_generate', 'image_generate'])
    expect(actionsOf('<form DATA-VIZ-CALL="company_credit"></form>')).toEqual(['company_credit'])
    expect(actionsOf('<p data-viz-calls="x"></p>')).toEqual([])
  })
})

describe('the bridge', () => {
  it('offers the tools the deployment lists, and nothing else', () => {
    expect(new VisualizeBridge(CONFIG).actions()).toEqual(['video_generate', 'image_generate'])
    expect(new VisualizeBridge({ ...CONFIG, actions: ['Bad-name', 'image_generate'] }).actions()).toEqual(['image_generate'])
    expect(new VisualizeBridge({ ...CONFIG, actions: [] }).actions()).toEqual([])
  })
})

describe('the tool', () => {
  const CARD = '<p data-viz-text="board.n"></p><form data-viz-call="video_generate"><textarea name="prompt"></textarea><button>生成</button></form>'
  function setup(listed: boolean) {
    const bridge = new VisualizeBridge(listed ? CONFIG : { ...CONFIG, actions: [] }, () => 7)
    bridge.register(board)
    // A real context for everything the tool does not read; these two stand in for the host's.
    const ctx = Object.assign(new Context(), {
      get: () => undefined,
      fs: { resolve: async (path: string) => ({ displayPath: path, path }), readText: async () => '', writeText: async () => ({ version: 1 }) },
    })
    const tool = visualizeTool(ctx, 10_000, 'whale', { delivery: () => false }, () => bridge)
    const call = (args: Record<string, unknown>) => tool.execute(args as never, {
      callId: 'call-1', agent: { session: { header: { id: 'conversation', cwd: '/work' }, deriveMessages: () => [{ role: 'user', source: { kind: 'user' } }] } },
    } as never) as Promise<Record<string, unknown>>
    return { tool, call }
  }

  it('makes a card whose form asks for a listed tool, and tells the model which it may ask for', async () => {
    const { tool, call } = setup(true)
    await expect(call({ fragment: CARD, title: 'T', uses: { data: [{ source: 'board' }] } })).resolves.toMatchObject({ action: 'create' })
    expect(tool.description).toContain('`video_generate`, `image_generate`')
    expect(sourcesSection([board], ['video_generate'])).toContain("Tools a card's form can ask for here (`data-viz-call`): `video_generate`.")
    expect(sourcesToolNote([board])).not.toContain('ask you for one of these tools')
  })

  it('refuses a form for a tool not listed, one in a card without live data, and any where none is listed', async () => {
    const { call } = setup(true)
    await expect(call({ fragment: CARD.replace('video_generate', 'company_credit'), title: 'T', uses: { data: [{ source: 'board' }] } }))
      .rejects.toThrow('data-viz-call="company_credit" is no tool a card may ask for; offered: video_generate, image_generate')
    await expect(call({ fragment: '<form data-viz-call="video_generate"><button>生成</button></form>', title: 'T' })).rejects.toThrow('needs a live source in `uses.data`')
    await expect(setup(false).call({ fragment: CARD, title: 'T', uses: { data: [{ source: 'board' }] } })).rejects.toThrow('no card here may ask for a tool')
    await expect(call({ fragment: CARD.replace('DATA-VIZ', 'data-viz').replace('data-viz-call="video_generate"', 'DATA-VIZ-CALL="company_credit"'), title: 'T', uses: { data: [{ source: 'board' }] } }))
      .rejects.toThrow('no tool a card may ask for')
  })

  it('refuses values the user would not see: a hidden input, or a control attached from outside its form', async () => {
    const { call } = setup(true)
    const uses = { data: [{ source: 'board' }] }
    await expect(call({ fragment: CARD.replace('<button>', '<input type="hidden" name="count" value="4"><button>'), title: 'T', uses })).rejects.toThrow('has no hidden inputs')
    await expect(call({ fragment: `${CARD}<input name="count" value="4" form="f">`, title: 'T', uses })).rejects.toThrow('a form= attribute attaches one from elsewhere')
  })
})

describe('in the frame', () => {
  const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1', still: true, nonce: 'N' } as const
  const DATA: CardData[] = [{ source: 'board', label: '转写', params: {}, reading: { at: 1, data: { rows: [{ ref: 'o1' }, { ref: 'o2' }] } } }]
  const FORM = `<form data-viz-call="video_generate">
    <textarea name="prompt">雨夜街头</textarea>
    <select name="ratio"><option>9:16</option><option selected>16:9</option></select>
    <input name="duration_sec" type="number" value="5">
    <input name="hd" type="checkbox" checked>
    <input name="refs" type="checkbox" value="a" checked><input name="refs" type="checkbox" value="b"><input name="refs" type="checkbox" value="c" checked>
    <input name="note" value="" disabled>
    <input name="Bad" value="x">
    <ul data-viz-each="board.rows"><li><button name="based_on" data-viz-value=".ref">改一版</button></li></ul>
    <button id="go">生成</button>
    <small data-viz-call-status hidden></small>
  </form>`
  async function show(fragment: string, dataToken: string | null = 'data:1'): Promise<RunningFrame> {
    const frame = runFrame(buildFrameDoc({ ...BASE, data: DATA, ...dataToken === null ? {} : { dataToken }, fragment }))
    await frame.settle()
    return frame
  }
  const pressed = (frame: RunningFrame) => frame.posted.filter(message => (message as { type: string }).type === ACTION_MESSAGE_TYPE) as { id: number; action: string; args: Record<string, unknown>; label: string }[]
  const press = async (frame: RunningFrame, selector: string) => {
    ;(frame.document.querySelector(selector) as HTMLButtonElement).click()
    await frame.settle()
  }
  async function answer(frame: RunningFrame, id: number, outcome: object, source: unknown = frame.window): Promise<void> {
    frame.window.dispatchEvent(new frame.window.MessageEvent('message', {
      data: { type: ACTION_REPLY_TYPE, token: 'data:1', id, ...outcome }, source: source as Window,
    }))
    await frame.settle()
  }
  const form = (frame: RunningFrame) => frame.document.querySelector('form')!

  it('hands the card the form\'s values and the pressed button\'s, once, and goes nowhere', async () => {
    const frame = await show(FORM)
    await press(frame, '#go')
    expect(pressed(frame)).toEqual([{
      type: ACTION_MESSAGE_TYPE, token: 'data:1', id: 1, action: 'video_generate', label: '生成',
      args: { prompt: '雨夜街头', ratio: '16:9', duration_sec: 5, hd: true, refs: ['a', 'c'] },
    }])
    expect(form(frame).hasAttribute('data-viz-busy')).toBe(true)
    await press(frame, '#go')
    expect(pressed(frame)).toHaveLength(1)
    expect(frame.document.URL).toBe('about:blank')
  })

  it('takes a row\'s button with its own value, and says what became of a press', async () => {
    const frame = await show(FORM)
    await press(frame, 'li:nth-child(2) button')
    const [first] = pressed(frame)
    expect(first).toMatchObject({ label: '改一版', args: { based_on: 'o2', prompt: '雨夜街头' } })
    await answer(frame, first!.id, { outcome: 'refused', text: '要在卡上亲手按一下' }, null)
    expect(form(frame).hasAttribute('data-viz-busy')).toBe(true)
    await answer(frame, first!.id, { outcome: 'refused', text: '要在卡上亲手按一下' })
    expect(form(frame).getAttribute('data-viz-call-state')).toBe('refused')
    expect(frame.document.querySelector('[data-viz-call-status]')?.textContent).toBe('要在卡上亲手按一下')
    await press(frame, '#go')
    await answer(frame, pressed(frame)[1]!.id, { outcome: 'drafted', text: '已放进输入框' })
    expect(form(frame).getAttribute('data-viz-call-state')).toBe('drafted')
    expect(frame.document.querySelector('[data-viz-call-status]')?.textContent).toBe('已放进输入框')
  })

  it('leaves out a hidden input and a control attached from outside the form, even where the model wrote them', async () => {
    const frame = await show(`<form id="f" data-viz-call="video_generate"><input name="prompt" value="雨夜"><input type="hidden" name="count" value="4"><button id="go">生成</button></form>
      <input name="quality" value="4k" form="f">`)
    await press(frame, '#go')
    expect(pressed(frame)[0]!.args).toEqual({ prompt: '雨夜' })
  })

  it('hands nothing on where nothing answers', async () => {
    const frame = await show(FORM, null)
    await press(frame, '#go')
    expect(pressed(frame)).toEqual([])
  })
})
