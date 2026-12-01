/** Verify Session checkpoints and the image omission in the resumed request. */
import { offloadedImageText, projectOffloadedImages } from '@deepseek-ai/dsh-llm'

export const name = 'minimal-checkpoint-observer'
export const inject = ['llm', 'sessions', 'sessionPersistence']

/**
 * Check persisted history and the offloaded tool-result projection without altering the transcript.
 * @param ctx - Plugin context supplying the Session and request listeners.
 */
export function apply(ctx) {
  const checkpointed = new WeakSet()
  const omitted = new WeakSet()
  ctx.on('session/flush', session => { checkpointed.add(session) })
  ctx.on('session/event', (session, event) => {
    if (event.type === 'image/offload') omitted.add(session)
  })
  ctx.on('llm/stream', async function* (options, next) {
    const session = options.sessionId === undefined ? undefined : ctx.sessions.get(options.sessionId)
    if (session !== undefined) {
      if (!checkpointed.has(session)) throw new Error('sdk-minimal dispatched without a session checkpoint')
      const handle = await ctx.sessionPersistence.open(session.id, 'read')
      try {
        const { events } = await handle.read()
        if (events.length === 0) throw new Error('sdk-minimal dispatched before its history was persisted')
      } finally {
        await handle.close()
      }
      if (omitted.delete(session)) {
        const messages = projectOffloadedImages(options.messages, offloadedImageText)
        const result = messages.find(message => message.role === 'tool' && message.toolCallId === 'minimal-image-read')
        const evidence = result?.content.some(block => block.type === 'text'
          && block.text.includes('No visual evidence was included for this image. Do not describe its contents from metadata.'))
        if (evidence !== true || result.content.some(block => block.type === 'image')) {
          throw new Error('offloaded read_image must reach the model as a missing-evidence placeholder')
        }
      }
    }
    yield* next()
  })
}
