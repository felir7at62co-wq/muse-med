/** Preserve the agent loop's recorded reminder framing when a desktop preset revises one named section. */
import { freezeMessage, type ContextSnapshotSection, type MessageSource, type UserMessage } from '@deepseek-ai/dsh-llm'

/**
 * Identify the agent loop's runtime context under any form.
 * @param source - Original producer of a user-role message.
 * @returns Whether the loop owns the snapshot.
 */
export function isRuntimeContext(source: MessageSource): boolean {
  // The agent loop's published declarations omit the module that declares this kind, so it is compared as text.
  const kind: string = source.kind
  return kind === 'runtime-context'
}

/**
 * Read the named sections that the agent loop logged.
 * @param source - Original producer of a user-role message.
 * @returns Recorded sections, or undefined for other producers and unstructured reminders.
 */
export function snapshotSectionsOf(source: MessageSource): readonly ContextSnapshotSection[] | undefined {
  return isRuntimeContext(source) && 'form' in source && source.form === 'snapshot' ? source.sections : undefined
}

/** The closing tag the agent loop puts after a snapshot's sections. */
const SNAPSHOT_END = '\n</system-reminder>'

/** The agent loop's escaping of closing tags inside a snapshot's joined sections. */
function snapshotBody(sections: readonly ContextSnapshotSection[]): string {
  return sections.map(section => section.text).join('\n\n').replace(/<\/system-reminder\s*>/giu, tag => `<\\${tag.slice(1)}`)
}

/**
 * Change only the selected sections of a recorded runtime snapshot, preserving its introduction and identity.
 * @param message - The snapshot as the model receives it.
 * @param update - Select the sections that apply in the replacement.
 * @returns the replacement, or undefined when the message is not a snapshot framed as the agent loop frames one.
 */
export function withSnapshotSections(
  message: UserMessage, update: (sections: readonly ContextSnapshotSection[]) => readonly ContextSnapshotSection[],
): UserMessage | undefined {
  const [block] = message.content
  const recordedSections = snapshotSectionsOf(message.source)
  if (message.content.length !== 1 || block?.type !== 'text' || recordedSections === undefined) return undefined
  const recorded = `${snapshotBody(recordedSections)}${SNAPSHOT_END}`
  if (!block.text.endsWith(recorded)) return undefined
  const sections = update(recordedSections)
  return freezeMessage({
    ...message,
    content: [{ ...block, text: `${block.text.slice(0, -recorded.length)}${snapshotBody(sections)}${SNAPSHOT_END}` }],
    source: { ...message.source, sections },
  })
}
