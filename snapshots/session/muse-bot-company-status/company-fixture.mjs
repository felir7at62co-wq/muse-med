/** Record the shipped company_status tool against one deterministic company-console answer. */
import assert from 'node:assert/strict'
import { install } from '../../../third_party/plugins/ds-bot/src/host/company.js'
import { output } from '../../../third_party/plugins/ds-bot/src/host/tools.js'

/** Loader name for the company-status recording fixture. */
export const name = 'snapshot-bot-company-status'
/** The tool registry the shipped definition and its driver register into. */
export const inject = ['tools']

// The owner's own message, as the Muse page hands it to a Bot: a bare UUID with no other attribution.
const MUSE_PROMPT = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'

const members = [
  { id: 'u1', name: '林一', department: '制作部 / 一组', disabled: false, lead: ['u3'] },
  { id: 'u2', name: '林一一', department: '制作部 / 一组', disabled: false, lead: ['u3'] },
]
const person = (account, name, tokens, calls, image, video) => ({
  account, name, department: '制作部 / 一组', tokens, calls, split: { image, video },
  totalFen: image + video, images: image > 0 ? 1 : 0, videos: video > 0 ? 1 : 0, unpriced: 0,
})
// A lead's answer: the console counts the lead and their members, and says so.
const usage = {
  at: 1,
  exportedAt: 0,
  kind: 'all',
  scope: { role: 'lead', everyone: false },
  mediaConnected: true,
  totals: { tokens: { input: 9000, output: 1000, cacheRead: 4000 }, chatCalls: 6,
    imageFen: 150, videoFen: 1200, images: 1, videos: 1, unpriced: 1, totalFen: 1350 },
  series: [{ dayStart: 0, tokens: 10000, image: 150, video: 1200 }],
  people: [person('u1', '林一', 5000, 4, 150, 0), person('u2', '林一一', 2000, 2, 0, 1200), person('u3', '周二', 3000, 1, 0, 0)],
  models: [{ kind: 'video', provider: 'jubian', model: 'seedance', fen: 1200, count: 1, unit: '条', unpriced: 1 },
    { kind: 'language', provider: 'deepseek', model: 'deepseek-v4', tokens: 10000, count: 6, unit: '次' }],
}

/**
 * Mount the shipped definition with a console stand-in and one driver tool whose answer the recording replays.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Shipped Headless profile context.
 * @returns {void} Completion after registration.
 */
export function apply(ctx) {
  ctx.provide('museAccount', {
    adminSystems: async () => ({ at: 1, services: [], routes: [] }),
    adminPeople: async () => ({ at: 1, organizationAt: 0, members }),
    adminUsage: async request => ({ ...usage, range: request.range }),
    adminRecords: async request => ({ at: 1, exportedAt: 0, range: request.range, next: null, rows: [] }),
  })
  const runtime = {
    ctx,
    load: async () => {},
    selfOf: () => 'a',
    isMain: id => id === 'a',
    groupOwners: new Set(),
    imOriginOf: () => undefined,
    imSharesChat: () => false,
  }
  install(runtime)
  const company = runtime.companyTools[0]
  assert.ok(company !== undefined)
  ctx.effect(() => ctx.tools.register(company))
  // The headless profile's own message carries no Muse id, so the shipped tool would refuse it; the driver asks with
  // the message the Muse page would have handed the Bot.
  ctx.effect(() => ctx.tools.register({
    name: 'company_usage_answer',
    description: 'Ask company_status for this month\'s usage as the owner typed in Muse.',
    parameters: { type: 'object', properties: {} },
    output,
    async execute() {
      const messages = [{
        role: 'user',
        source: { kind: 'user', rpcId: MUSE_PROMPT },
        content: [{ type: 'text', text: 'How did my group use Muse this month?' }],
      }]
      const answer = await company.execute({ view: 'usage' }, { agent: { id: 'a', session: { id: 'a', deriveMessages: () => messages } } })
      const value = JSON.parse(answer)
      assert.deepEqual(value.scope, { role: 'lead', everyone: false })
      assert.match(value.coverageNote, /not the whole company/)
      assert.equal(value.chat.tokens, 10000)
      return answer
    },
  }))
}
