/** Browse and play verified project shots beside their conversation request. */
import { useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-tool-jubian/client'
import type { JubianProjectLatestClip } from '@deepseek-ai/dsh-tool-jubian/types'
import { VideoPlayer } from './VideoPlayer.tsx'
import inline from './VideoCard.module.css'
import workspace from './VideoWorkspace.module.css'

interface ProjectShotDirectorProps extends Pick<PropsRuntime<'conversation.chat.footer'>, 'sessionId' | 'useResource'>,
  PropsLocale<'sessionVideo'> {
  readonly projectId: number
  readonly anchorSeq: number
  readonly pixelsPerSecond: number
}

function ProjectShotPlayer({ clip, title, pixelsPerSecond, t }: PropsLocale<'sessionVideo'> & {
  readonly clip: JubianProjectLatestClip
  readonly title: string
  readonly pixelsPerSecond: number
}) {
  const [seek, setSeek] = useState<{ readonly time: number; readonly revision: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  return <div className={workspace.island}>
    <VideoPlayer source={{ id: String(clip.subtaskId), label: title, playbackUrl: clip.playbackUrl }}
      analysis={undefined} shots={[]} offset={0} duration={0} pixelsPerSecond={pixelsPerSecond} studio manualSegments
      zoom={zoom} onZoom={setZoom} selectedShot={null} seekRequest={seek} t={t} onSelectShot={() => {}}
      onSeek={(time) => { setSeek(previous => ({ time, revision: (previous?.revision ?? 0) + 1 })) }} />
  </div>
}

/**
 * Browse confirmed shots for the project explicitly scoped to this request.
 * @param props - Project, conversation request coordinate and playback controls.
 * @returns The inline director, or its scoped loading, empty or error state.
 */
export function ProjectShotDirector({ projectId, sessionId, anchorSeq, useResource, pixelsPerSecond, t }: ProjectShotDirectorProps) {
  const latest = useResource<'jubian-project-latest'>(
    `dsh-resource://jubian-project-latest/${projectId}/${encodeURIComponent(sessionId)}/${anchorSeq}`,
  )
  const [selection, setSelection] = useState<string | null>(null)
  const clips = latest.status === 'live' ? (latest.value ?? []).filter(clip => clip.projectId === projectId).map(clip => ({
    clip, key: `${clip.taskId}:${clip.subtaskId}`, title: clip.name?.trim() || t('currentVideo'),
  })) : []
  const selected = clips.find(item => item.key === selection) ?? clips[0]
  const heading = t('director')
  return <section className={workspace.workspace} data-muse-video-director data-muse-video-workspace aria-label={heading}>
    <div className={workspace.workspaceHead}>
      <h2>{heading}</h2>
      {selected !== undefined && (clips.length > 1
        ? <select className={`${workspace.sourceSelect} ${workspace.directorPicker}`} aria-label={t('picker')}
          value={selected.key} onChange={(event) => { setSelection(event.currentTarget.value) }}>
          {clips.map((item) => {
            const duplicate = clips.some(other => other.key !== item.key && other.title === item.title)
            return <option key={item.key} value={item.key}>
              {duplicate ? `${item.title} · #${item.clip.subtaskId}` : item.title}
            </option>
          })}
        </select> : <p className={workspace.directorSource}>{selected.title}</p>)}
    </div>
    {selected === undefined
      ? <p className={inline.progress} role="status">{t(latest.status === 'loading' ? 'projectShotLoading'
        : latest.status === 'live' && latest.value?.length === 0 ? 'projectShotEmpty' : 'projectShotUnavailable')}</p>
      : <ProjectShotPlayer clip={selected.clip} title={selected.title} key={selected.key} pixelsPerSecond={pixelsPerSecond} t={t} />}
  </section>
}
