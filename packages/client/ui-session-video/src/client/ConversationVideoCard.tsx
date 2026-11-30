/** Transcript-end player for the header and links without their own video card. */
import { useEffect, useRef } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { VideoShared } from './face.ts'
import { VideoWorkspace } from './VideoWorkspace.tsx'
import css from './VideoCard.module.css'

/** Reveal the active transcript-end card without moving other Chat content outside the flow.
 * @param props - The current Session, card navigation, and composer controls.
 * @returns The expanded card, or null when no navigation owns this position.
 */
export function ConversationVideoCard(props: PropsRuntime<'conversation.chat.footer'> & VideoShared) {
  const request = props.useVideoCard(value => value?.placement === 'footer' ? value : null)
  const card = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const revision = request?.revision
  useEffect(() => {
    const element = card.current
    if (element === null) { returnFocus.current = null; return }
    const active = element.ownerDocument.activeElement
    if (active instanceof HTMLElement && !element.contains(active)) returnFocus.current = active
    element.scrollIntoView?.({ block: 'start' })
    element.focus({ preventScroll: true })
  }, [revision])
  if (request === null) return null
  return <div ref={card} className={css.footer} tabIndex={-1} data-muse-video-footer>
    <VideoWorkspace {...props} navigation={request.navigation} navigationKey={request.revision} onClose={() => {
      props.closeWorkspace('footer')
      if (returnFocus.current?.isConnected) returnFocus.current.focus()
    }} />
  </div>
}
