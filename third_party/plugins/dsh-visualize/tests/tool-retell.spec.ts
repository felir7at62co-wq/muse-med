import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { apply } from '../src/index.ts'
import { VisualizeBridge, type Config, type DataSource } from '../src/bridge.ts'

/**
 * The tool's description names the live sources, and other plugins offer them
 * one by one after this plugin started: the tool is registered again once per
 * run of changes, so the model is told of all of them.
 */
const CONFIG: Config = { sources: ['board', 'library'], maxSources: 2, maxAnswerBytes: 4096, readTimeoutMs: 1000, actions: [] }
const source = (name: string): DataSource => ({
  name, label: name, description: `the ${name}. No parameters.`, freshMs: 1000, rule: 'anyone', admits: () => true, read: async () => ({ data: {}, summary: '' }),
})

function host(bridge: VisualizeBridge | undefined) {
  const registered: ToolDefinition[] = []
  let live = 0
  const scope = { effect: (start: () => () => void) => { start() } }
  // A real context for everything the plugin does not read; these stand in for the host's.
  const ctx = Object.assign(new Context(), {
    tools: { register(tool: ToolDefinition) { registered.push(tool); live += 1; return () => { live -= 1 } } },
    skills: { registerProvider() {} },
    on() {},
    get: (name: string) => (name === 'visualizeBridge' ? bridge : undefined),
    // Only the bridge is here to be injected; the connection and the settings are not.
    inject: (names: string[], start: (given: typeof scope) => void) => { if (names[0] === 'visualizeBridge' && bridge !== undefined) start(scope) },
  })
  apply(ctx, { maxFragmentBytes: 1000, style: 'whale', selfRepair: false })
  return { registered, live: () => live }
}
const settled = (): Promise<void> => new Promise((done) => { queueMicrotask(done) })

describe('the tool, as sources come and go', () => {
  it('is registered again once after a run of sources, and names them all', async () => {
    const bridge = new VisualizeBridge(CONFIG)
    const { registered, live } = host(bridge)
    expect(registered).toHaveLength(1)
    expect(registered[0]!.description).not.toContain('live sources a card can show')
    bridge.register(source('board'))
    const withdraw = bridge.register(source('library'))
    await settled()
    expect(registered).toHaveLength(2)
    expect(registered[1]!.description).toContain('`board` (board: the board), `library` (library: the library)')
    withdraw()
    await settled()
    expect(registered).toHaveLength(3)
    expect(registered[2]!.description).not.toContain('`library`')
    // One registration stands at a time.
    expect(live()).toBe(1)
  })

  it('names sources that were there before it', () => {
    const bridge = new VisualizeBridge(CONFIG)
    bridge.register(source('board'))
    const { registered } = host(bridge)
    expect(registered).toHaveLength(1)
    expect(registered[0]!.description).toContain('`board` (board: the board)')
  })

  it('stays as it is on a host without the bridge', () => {
    const { registered } = host(undefined)
    expect(registered).toHaveLength(1)
    expect(registered[0]!.description).not.toContain('live sources a card can show')
  })
})
