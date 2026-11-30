/** Keyless model and probe tool: one tool call, then an upstream 400; a resumed run answers. Every request is recorded. */
import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmError, ToolCallId, errorChain, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-api-session-controller'

/** The text of the resumed task; its request must carry no trace content. */
export const RESUME_TASK = 'RESUME after the failure'

export const name = 'failure-trace-fixture'
export const inject = ['llm', 'tools']

export function apply(ctx: Context): void {
  const cwd = process.cwd()
  ctx.tools.register(defineTool({
    name: 'probe', description: 'Return one fixed body.',
    parameters: { note: { type: 'string', required: true }, api_key: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => 'probe result body',
  }))
  // The same composition SessionController performs before it sends api-session/error to the client.
  ctx.on('agent/error', ({ agent, turn, step, error }) => {
    const text = ctx.waterfall('api-session/error-message', { agent, turn, step, error }, () => errorChain(error))
    void writeFile(join(cwd, 'client-error.txt'), text)
  })
  class FixtureAdapter extends LlmAdapter {
    async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      await appendFile(join(cwd, 'requests.jsonl'), `${JSON.stringify({ system: options.system ?? null, messages: options.messages })}\n`)
      const last = options.messages.at(-1)
      const resumed = last?.role === 'user' && last.content.some(block => block.type === 'text' && block.text.includes(RESUME_TASK))
      if (resumed) {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (options.messages.some(message => message.role === 'tool')) {
        throw new LlmError('400 Bad Request: upstream rejected the prompt text', 'HTTP_400', { status: 400 })
      }
      const id = ToolCallId('probe-1')
      const text = JSON.stringify({ note: 'hello there', api_key: 'sk-fixture-0123456789' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: 'probe', argumentsDelta: text }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: 'probe', arguments: text } }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }
  ctx.llm.registerAdapter(['failure-trace-fixture'], new FixtureAdapter())
}
