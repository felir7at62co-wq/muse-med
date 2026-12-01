/** Native Muse conversation video plugin, composed independently of archived Bot UI. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-deliverables/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import remote from '@deepseek-ai/dsh-session-video/remote'
import { createVideoStore } from './store.ts'
import { NS, en, zh, ja, es, fr, de, ru, pt } from './locales.ts'
import { VideoHeader } from './VideoHeader.tsx'
import { DeliveredVideoCard, GeneratedVideoCards, GenerationProgressCard, VideoViewRequestCard } from './InlineVideoCard.tsx'
import { generatedVideoDefinition, generationProgressDefinition } from './generated-video-node.ts'
import { viewRequestDefinition } from './video-view-request.ts'
import { VideoSuggestionLink, type VideoSuggestionLinkInjected } from './VideoSuggestionLink.tsx'
import type { VideoCardRequest, VideoInjected } from './face.ts'
import { readSessionVideoConfig, SETTINGS_ENTRY } from '../config.ts'
import { PresentationRuntime } from './presentation-runtime.ts'
import { PresentationSetting } from './PresentationSetting.tsx'
import { ConversationVideoCard } from './ConversationVideoCard.tsx'
import { createVideoResources } from './resource-provider.ts'
import { createVideoAnalysisBroker } from './analysis-broker.ts'
import { parseVideoWorkspaceAddress, videoWorkspaceAddress, type VideoWorkspaceNavigation } from './target-selection.ts'
import {
  createVideoReferenceSource, createVideoReviewReferenceSource, VIDEO_REFERENCE_SOURCE,
  VIDEO_REVIEW_REFERENCE_SOURCE, VIDEO_REVIEW_REFERENCE,
} from './references.ts'
import { videoSelectionRule, videoReviewRule } from './user-text-rules.ts'
import { VideoSelectionText, type VideoSelectionTextInjected } from './VideoSelectionText.tsx'
import { VideoComposerScope } from './VideoComposerScope.tsx'

export { createVideoStore } from './store.ts'

/** Services required before the generated Remote namespace mounts. */
export const inject = ['slots', 'locale', 'remote', 'configForms', 'uiConversation', 'conversation', 'inputTriggers',
  'resources', 'sessions']

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** A video resource retains its conversation through inventory observation. */
    sessionVideoWorkspace: unknown
  }
}

/** Mount source queries, native video navigation, and delivery cards.
 * @param ctx - Browser plugin scope with native slots and locale.
 * @returns Disposer for all registrations and the generated Remote namespace.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(remote)
  const plugin = ctx.inject(['slots', 'locale', 'remote.sessionVideo', 'inputTriggers'], (scope) => {
    scope.effect(() => scope.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'session-video: dictionaries')
    const config = readSessionVideoConfig()
    const form = scope.configForms.get<{ enabled: boolean }>(SETTINGS_ENTRY)
    const t = scope.locale.bind(NS)
    let revealReference: ((navigation: VideoWorkspaceNavigation) => void) | undefined
    scope.effect(() => scope.inputTriggers.registerSource(createVideoReferenceSource(
      (sessionId, signal) => scope.remote.sessionVideo.list(sessionId, signal),
      (address) => {
        const navigation = parseVideoWorkspaceAddress(address)
        if (!(form.getSnapshot().value?.enabled ?? config.enabled) || revealReference === undefined || navigation === null) return false
        revealReference(navigation)
        return true
      },
      { invalid: () => t('referenceInvalid'), stale: () => t('referenceStale') },
    )), 'session-video: selected source references')
    scope.effect(() => scope.inputTriggers.registerSource(createVideoReviewReferenceSource({
      label: () => t('readOnlyReview'), invalid: () => t('reviewModeInvalid'),
    })), 'session-video: read-only review references')
    const runtime = new PresentationRuntime(async () => {
      const childScope = scope.inject(['slots', 'remote.sessionVideo', 'uiConversation', 'conversation',
        'resources', 'sessions'], (child) => {
        const sessions = child.sessions
        const store = createVideoStore()
        const analysis = createVideoAnalysisBroker(async (id, source, version, signal) => {
          const result = await child.remote.sessionVideo.detect(id, source, version, signal)
          if (!result.ok) throw result.error
          return result.value
        })
        child.effect(() => () => analysis.dispose(), 'session-video: serialized visual analysis')
        const operations: Pick<VideoInjected, 'pixelsPerSecond' | 'detectShots'> = {
          pixelsPerSecond: config.pixelsPerSecond, detectShots: analysis.detect,
        }
        const resources = createVideoResources((sessionId, signal) => {
          const reference = sessions.retain(sessionId, { source: 'sessionVideoWorkspace', signal })
          return {
            ready: reference.ready.then((binding) => {
              const state = binding.session.getSnapshot()
              if (state.openState !== 'open') throw state.openError ?? new Error('Session video conversation is not open')
              return binding.eventSource
            }),
            release: () => { reference.release() },
          }
        }, (sessionId, signal) => child.remote.sessionVideo.list(sessionId, signal))
        child.effect(() => {
          const release = child.resources.register(resources.provider)
          return async () => { release(); await resources.settle() }
        }, 'session-video: inventory resources')
        const t = child.locale.bind(NS)
        child.uiConversation.userText.register(videoSelectionRule)
        child.uiConversation.userText.register(videoReviewRule)
        child.slots.inject('conversation.user.text.node', () => child.slots.register({
          name: 'conversation.user.text.node', key: 'muse-video-review',
        }, () => null))
        child.slots.inject('conversation.user.text.node', () => child.slots.register({
          name: 'conversation.user.text.node', key: 'muse-video-selection', locale: NS,
          inject: (sessionId: SessionId): VideoSelectionTextInjected => ({
            openVideoSelection: (address) => {
              const navigation = parseVideoWorkspaceAddress(address)
              if (navigation?.sessionId === sessionId) injected(sessionId).openWorkspace('footer', navigation)
            },
          }),
        }, VideoSelectionText))
        const faces = new Map<SessionId, VideoInjected>()
        const injected = (sessionId: SessionId): VideoInjected => {
          const previous = faces.get(sessionId)
          if (previous !== undefined) return previous
          const videoCard = createSnapshotStore<VideoCardRequest | null>(null)
          let revision = 0
          const value: VideoInjected = {
            ...operations,
            hooks: { videoCard },
            openWorkspace: (placement, navigation = null) => { videoCard.set({ placement, revision: ++revision, navigation }) },
            closeWorkspace: (placement) => {
              if (videoCard.getSnapshot()?.placement === placement) videoCard.set(null)
            },
            refreshVideos: () => { resources.refresh(sessionId) },
            addVideoAttachment: () => {
              const binding = sessions.binding(sessionId)
              return binding !== undefined && child.conversation.input.for(binding.ctx).pickFiles()
            },
            addTargetReference: (target, label, span) => {
              const binding = sessions.binding(sessionId)
              if (binding === undefined) return false
              const shell = child.conversation.input.for(binding.ctx)
              const ref = videoWorkspaceAddress(sessionId, target)
              const state = shell.state.getSnapshot()
              if (state.occurrences.some(value => value.source === VIDEO_REFERENCE_SOURCE && value.ref === ref)) return true
              return shell.insertReference({ source: VIDEO_REFERENCE_SOURCE, ref, label, clipboardText: `@${label}` },
                { start: span.end, end: span.end, draftRev: span.draftRev })
            },
            removeTargetReference: (occurrence) => {
              if (occurrence.source !== VIDEO_REFERENCE_SOURCE) return false
              const binding = sessions.binding(sessionId)
              return binding !== undefined && child.conversation.input.for(binding.ctx).removeReference(occurrence)
            },
            setReviewMode: (enabled, span) => {
              const binding = sessions.binding(sessionId)
              if (binding === undefined) return false
              const shell = child.conversation.input.for(binding.ctx)
              const state = shell.state.getSnapshot()
              const modes = state.occurrences.filter(value => value.source === VIDEO_REVIEW_REFERENCE_SOURCE)
              if (!enabled) return modes.every(occurrence => shell.removeReference(occurrence))
              if (modes.length > 0) return true
              const label = t('readOnlyReview')
              return shell.insertReference({ source: VIDEO_REVIEW_REFERENCE_SOURCE, ref: VIDEO_REVIEW_REFERENCE,
                label, clipboardText: label }, { start: span.end, end: span.end, draftRev: span.draftRev })
            },
          }
          faces.set(sessionId, value)
          return value
        }
        child.effect(() => {
          revealReference = (navigation) => { injected(navigation.sessionId).openWorkspace('footer', navigation) }
          return () => { revealReference = undefined; faces.clear() }
        }, 'session-video: conversation card navigation')
        child.slots.inject('conversation.session.header.utilities', () => child.slots.register({
          name: 'conversation.session.header.utilities', id: 'muse-session-video-menu', locale: NS, store, inject: injected,
        }, VideoHeader))
        child.slots.inject('conversation.input.dock', () => child.slots.register({
          name: 'conversation.input.dock', id: 'muse-video-scope', order: 30, locale: NS, store,
        }, VideoComposerScope))
        child.slots.inject('conversation.chat.footer', () => child.slots.register({
          name: 'conversation.chat.footer', id: 'muse-session-video', locale: NS, store, inject: injected,
        }, ConversationVideoCard))
        child.slots.inject('deliverables.video', () => child.slots.register({
          name: 'deliverables.video', select: () => true, locale: NS, store, inject: injected,
        }, DeliveredVideoCard))
        child.slots.inject('conversation.chat.markdown.resource-link', () => child.slots.register({
          name: 'conversation.chat.markdown.resource-link', key: 'session-video', id: 'muse-video-suggestion', locale: NS,
          inject: (sessionId: SessionId): VideoSuggestionLinkInjected => ({
            openAdvice: (navigation) => {
              injected(sessionId).openWorkspace('footer', navigation)
            },
          }),
        }, VideoSuggestionLink))
        child.uiConversation.events.register(generatedVideoDefinition)
        child.uiConversation.events.register(generationProgressDefinition)
        child.uiConversation.events.register(viewRequestDefinition)
        child.slots.inject('conversation.chat.node', () => child.slots.register({
          name: 'conversation.chat.node', key: 'muse-generated-video', locale: NS, store, inject: injected,
        }, GeneratedVideoCards))
        child.slots.inject('conversation.chat.node', () => child.slots.register({
          name: 'conversation.chat.node', key: 'muse-video-generation-progress', locale: NS, store, inject: injected,
        }, GenerationProgressCard))
        child.slots.inject('conversation.chat.node', () => child.slots.register({
          name: 'conversation.chat.node', key: 'muse-video-view-request', locale: NS, store, inject: injected,
        }, VideoViewRequestCard))
      })
      try { await childScope.await() } catch (error) { await childScope.dispose(); throw error }
      return { dispose: () => childScope.dispose() }
    })
    scope.effect(() => {
      const sync = (): void => {
        void runtime.setEnabled(form.getSnapshot().value?.enabled ?? config.enabled)
          .catch((error: unknown) => { scope.logger.error(error) })
      }
      const unsubscribe = form.subscribe(sync)
      sync()
      return async () => { unsubscribe(); await runtime.dispose() }
    }, 'session-video: optional presentation scope')
    scope.slots.inject('settings.general.item', () => scope.slots.register({
      name: 'settings.general.item', id: SETTINGS_ENTRY, order: 14, locale: NS,
      inject: () => ({
        hooks: { presentationSetting: form },
        setEnabled: async (enabled: boolean) => {
          if (!await form.set('enabled', enabled)) throw new Error('Session video setting was refused')
          await runtime.setEnabled(enabled)
        },
      }),
    }, PresentationSetting))
  })
  try { await plugin.await() } catch (error) { await plugin.dispose(); await disposeRemote(); throw error }
  return async () => { await plugin.dispose(); await disposeRemote() }
}
