/** Native Session-header entry for the conversation video workspace. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { Button, IconPlayOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { VideoShared } from './face.ts'

/** Reveal the recorded videos without changing the conversation or draft.
 * @param props - Native Session-header locale and workspace navigation.
 * @returns The video utility beside the conversation title.
 */
export function VideoHeader({ activeView, selectView, openWorkspace, closeWorkspace, useVideoCard, t }:
PropsRuntime<'conversation.session.header.utilities'> & VideoShared) {
  const expanded = useVideoCard(value => value?.placement === 'footer')
  return <Tooltip portal label={t('library')}><span>
    <Button size="sm" variant="ghost" data-muse-video-anchor aria-label={t('library')} aria-expanded={activeView === 'chat' && expanded}
      onClick={() => {
        if (activeView === 'chat' && expanded) { closeWorkspace('footer'); return }
        if (activeView !== 'chat') selectView('chat')
        openWorkspace('footer')
      }}><IconPlayOutlineRegular /></Button>
  </span></Tooltip>
}
