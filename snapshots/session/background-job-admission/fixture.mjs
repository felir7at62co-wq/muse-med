/** Wait for the recorded kill to finish before exercising the freed job slot. */
import assert from 'node:assert/strict'

export const name = 'background-job-admission-fixture'
export const inject = ['jobs']

export function apply(ctx) {
  ctx.on('agent/pre-step', async ({ agent, turn, step, signal }, next) => {
    if (turn === 1 && step === 4) {
      const first = ctx.jobs.list(agent.id).find(job => job.owner === agent.id && job.label === 'while :; do sleep 60; done')
      assert(first, 'the first background job must still be visible before checking the rejected producer')
      const settled = await ctx.jobs.wait(first.id, 10_000, agent.id, signal)
      assert.equal(settled.status, 'killed', 'the first background job must settle before the side-effect check')
    }
    return next()
  })
}
