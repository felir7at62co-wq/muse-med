// How long the computer-use masking takes with the real tool registry, for N agents.
//
//   DSH_HARNESS=<a deepseek-harness checkout> node --import ./test/harness-resolve.mjs dev/bench-computer-mask.mjs [--old] [N ...]
//
// It builds the real `ToolsService` (global tools + each agent's own scoped tools, with parameter schemas of a
// realistic depth), runs ds-bot's real masking against it with every agent a Bot (the cloud case: no computer
// provider, so nothing is denied and the whole cost is reading the tool list), and times
//   - one `tools/change` while every agent is running (the synchronous pass over the running agents),
//   - the full refresh that follows 50 ms later (a pass over all agents),
//   - tearing one agent down, which is what makes the registry emit `tools/change` once per tool it unwinds
//     (the handler runs for each, the full refresh once).
// `--old` hides `ctx.tools.definitions`, so the masking reads the list through `schemas` (a deep clone of every
// tool's parameter schema) as it did before.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { createScope } from '@deepseek-ai/dsh-scope'
import { createRuntime } from '../index.js'
import { fakeContext } from '../test/fake-ctx.js'

const old = process.argv.includes('--old')
const sizes = process.argv.slice(2).filter(arg => /^\d+$/.test(arg)).map(Number)
const AGENT_COUNTS = sizes.length > 0 ? sizes : [10, 50, 114]
const GLOBAL_TOOLS = 140
const OWN_TOOLS = 25

// A parameter schema about as deep as the real ones: an object of fields, some nested objects and enums.
function parametersFor(index) {
  const field = (n) => ({ type: 'string', description: `field ${n} of tool ${index}, with a sentence of explanation so the schema has some weight` })
  return {
    action: { type: 'string', enum: ['create', 'read', 'update', 'delete', 'list'], description: 'what to do', required: true },
    target: { type: 'object', additionalProperties: false, description: 'what to do it to', properties: { id: field(1), kind: field(2), path: field(3), labels: { type: 'array', items: field(4) } } },
    options: { type: 'object', additionalProperties: false, properties: { a: field(5), b: field(6), c: { type: 'object', additionalProperties: false, properties: { d: field(7), e: field(8) } } } },
  }
}
const tool = (name, index) => defineTool({
  name, description: `Tool ${name}. `.repeat(8), parameters: parametersFor(index),
  output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
  async execute() { return 'ok' },
})

async function build(count) {
  const root = new Context()
  await root.plugin(SystemPrompt)
  await root.plugin(ToolRuntime)
  for (let i = 0; i < GLOBAL_TOOLS; i++) root.tools.register(tool(`global_${i}`, i))
  const agents = []
  for (let n = 0; n < count; n++) {
    const id = `b${n}`
    const agent = { id, session: { id }, ctx: undefined }
    let scope
    const fiber = root.plugin(Object.assign((inner) => { scope = createScope(inner, agent) }, { inject: ['tools'] }))
    await fiber
    agent.ctx = scope.ctx
    for (let i = 0; i < OWN_TOOLS; i++) scope.ctx.tools.register(tool(`own_${n}_${i}`, i))
    agents.push({ agent, scope })
  }
  return { root, agents }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const ms = (x) => x.toFixed(1).padStart(8)

console.log(`computer-use masking, ${old ? 'OLD (reads schemas)' : 'NEW (reads definitions)'}; ${GLOBAL_TOOLS} global + ${OWN_TOOLS} own tools per agent; every agent is a running Bot`)
console.log('agents | one tools/change (ms) | full refresh (ms) | event loop blocked while one agent is torn down (ms)')
for (const count of AGENT_COUNTS) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-bench-'))
  const bots = Object.fromEntries(Array.from({ length: count }, (_, n) => [`b${n}`, { id: `b${n}`, sessionId: `b${n}`, name: `Bot ${n}`, role: '', instructions: '', createdAt: 1 }]))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ version: 1, mainBotIds: ['b0'], revision: 1, bots, rooms: {}, exchanges: [], exchangeTurns: {}, questions: {} }))
  const { root, agents } = await build(count)
  const live = agents.map(({ agent }) => agent)
  const agentsService = { list: () => live, get: id => live.find(agent => agent.id === id) }
  const fake = fakeContext({ services: { agents: agentsService } })
  fake.get = name => (name === 'agents' ? agentsService : undefined)
  const rt = createRuntime(fake, { home })
  await rt.load()
  fake.tools.definitions = old ? undefined : agent => root.tools.definitions(agent)
  fake.tools.schemas = agent => root.tools.schemas(agent)
  // what the real registry emits reaches the plugin's listeners, as it does in a host
  root.on('tools/change', () => fake.emit('tools/change'))
  for (const agent of live) fake.emit('agent/status', { agent, status: 'running' })
  // let the 50 ms refresh timers the setup started finish, then time the pieces
  await new Promise(resolve => setTimeout(resolve, 150))
  const change = [], refresh = [], teardown = []
  for (let i = 0; i < 5; i++) {
    let t0 = performance.now(); fake.emit('tools/change'); change.push(performance.now() - t0)
    t0 = performance.now(); rt.refreshComputer(); refresh.push(performance.now() - t0)
  }
  // tear down the last agent: the registry emits tools/change for each tool it unwinds, then the refresh runs.
  // The time the event loop was blocked is what a probe ticking every 2 ms did not get to run.
  const victim = agents.pop()
  let blocked = 0, last = performance.now()
  const probe = setInterval(() => { const now = performance.now(); blocked += Math.max(0, now - last - 2); last = now }, 2)
  last = performance.now()
  await victim.scope.dispose()
  await new Promise(resolve => setTimeout(resolve, 200))
  clearInterval(probe)
  teardown.push(blocked)
  console.log(`${String(count).padStart(6)} | ${ms(median(change))}             | ${ms(median(refresh))}          | ${ms(teardown[0])}`)
  await root.fiber.dispose()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
}
process.exit(0)
