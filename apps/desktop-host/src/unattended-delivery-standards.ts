/** Load the product delivery standard for a verified assignment or a current human opt-in. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { isTaskUnattended } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-session-coordinator'
import { isUserInvocable, renderSkillContent } from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'

const name = 'tweet-drama-delivery-standards'
const explicitStandard = new RegExp(
  /^(?:请|麻烦|可以|帮我|替我|请帮我)?\s*(?:按(?:照)?|依照|用|使用|采用)\s*/u.source
  + /(?:无人自动化交付标准|无人值守交付标准|tweet-drama-delivery-standards)\s*(?:来\s*)?(?:检查|验收|审核|交付|修复|返工|制作)/u.source, 'u',
)

async function bundledStandards(ctx: Context, signal?: AbortSignal) {
  const skill = await ctx.get('skills')?.get(name, { signal })
  signal?.throwIfAborted()
  return skill?.source === 'bundled' && isUserInvocable(skill) ? renderSkillContent(skill) : undefined
}

/**
 * Scope automatic instructions to the coordinator's current assignment. Human opt-ins
 * use the ordinary explicit skill-invocation message without granting tool authorization.
 * @param ctx - Desktop Host scope that owns the bundled skill registry.
 */
export function installUnattendedDeliveryStandards(ctx: Context): void {
  ctx.on('system-prompt/assemble', async (_assembly, { agent, signal }, next) => {
    const assembly = await next()
    if (!isTaskUnattended(ctx, agent)) return assembly
    const text = await bundledStandards(ctx, signal)
    if (text === undefined || !isTaskUnattended(ctx, agent)) return assembly
    return { ...assembly, sections: [...assembly.sections, { name, text, interpolate: false }] }
  })

  ctx.on('agent/pre-step', async ({ agent, messages, signal }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || isTaskUnattended(ctx, agent)
      || decision.messages.some(message => message.source.kind === 'skill-invocation' && message.source.name === name)) return decision
    // The first prompt predates commit of its claimed inputs. The coordinator can verify the exact
    // reserved assignment against those inputs while subsequent prompts use the committed projection.
    const coordinator = ctx.get('sessionCoordinator')
    const firstUnattendedStep = coordinator?.isUnattendedProductionStep(agent, decision.messages) === true
    const human = messages.findLast(message => message.source.kind === 'user')
    const instruction = human?.content.find(block => block.type === 'text')?.text.trim()
    if (!firstUnattendedStep && (instruction === undefined || !explicitStandard.test(instruction)
      || ctx.get('tools')?.get('skill', agent) === undefined)) return decision
    const text = await bundledStandards(ctx, signal)
    if (text === undefined) return decision
    if (firstUnattendedStep && coordinator?.isUnattendedProductionStep(agent, decision.messages) !== true) return decision
    return { ...decision, messages: [...decision.messages, createUserMessage({
      source: { kind: 'skill-invocation', name, form: 'instructions' },
      content: [{ type: 'text', text }],
    })] }
  })
}
