/**
 * The edit card: a column of episodes, and for the chosen episode the finished cut with OpenChatCut's own timeline.
 * Selecting a segment offers to regenerate it; the card only asks, the host confirms the money and makes the video.
 *
 * @module
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Timeline } from '../../../third_party/openchatcut-card/src/components/timeline/Timeline'
import { useEditor } from '../../../third_party/openchatcut-card/src/editor/store'
import { docOf, playedSegments, segmentOfItem, segmentsOfEpisode } from './episode.ts'
import type { EpisodeData } from './episode.ts'
import { SequencePlayer } from './player.ts'

/** What the card asks the host to do. */
export interface RegenerateRequest {
  readonly episode: number
  readonly segment: string
  readonly shots: readonly string[]
  readonly fromMs: number
  readonly ms: number
}

/** What the host gives the card. */
export interface CardHost {
  /** The estimated cost of regenerating a segment, in fen; null when there is no price yet. */
  quote(request: RegenerateRequest): number | null
  /** Ask for a regeneration. The host confirms the cost with the person before anything is made. */
  regenerate(request: RegenerateRequest): void
}

const yuan = (fen: number | null): string => (fen === null ? '¥ —' : `¥${(fen / 100).toFixed(2)}`)
const clock = (ms: number): string => `${String(Math.floor(ms / 60000))}:${(ms % 60000 / 1000).toFixed(1).padStart(4, '0')}`

function Ring({ percent, size = 16 }: { percent: number; size?: number }): React.JSX.Element {
  return <i className="ec-ring" style={{ '--p': percent, width: size, height: size } as React.CSSProperties} />
}

function Making({ episode }: { episode: EpisodeData }): React.JSX.Element {
  return <div className="ec-making"><div className="ec-bigwrap"><div className="ec-big" style={{ '--p': episode.progress ?? 0 } as React.CSSProperties} /><b>{episode.state === 'make' ? `${String(episode.progress ?? 0)}%` : ''}</b></div></div>
}

function Edit({ episode, host }: { episode: EpisodeData; host: CardHost }): React.JSX.Element {
  const editor = useEditor(useMemo(() => docOf(episode), [])) as { state: { selectedId: string | null }; commands: unknown }
  const player = useMemo(() => new SequencePlayer(), [])
  const playerRef = useRef(player)
  const stage = useRef<HTMLDivElement>(null)
  useEffect(() => {
    stage.current?.append(player.node)
    player.setSegments(playedSegments(episode))
    return () => { player.destroy() }
  }, [])
  useEffect(() => {
    const card = stage.current?.closest('.ec')
    if (!(card instanceof HTMLElement)) return undefined
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target
      if (event.code !== 'Space' || (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/u.test(target.tagName)))) return
      event.preventDefault()
      player.toggle()
    }
    card.addEventListener('keydown', onKey)
    return () => { card.removeEventListener('keydown', onKey) }
  }, [])
  const segments = segmentsOfEpisode(episode)
  const chosen = editor.state.selectedId === null ? undefined : segments.find(segment => segment.id === segmentOfItem(editor.state.selectedId ?? ''))
  const busy = chosen !== undefined && (episode.busy ?? []).includes(chosen.id)
  const request: RegenerateRequest | undefined = chosen === undefined
    ? undefined
    : { episode: episode.number, segment: chosen.id, shots: chosen.shots.map(shot => shot.id), fromMs: chosen.fromMs, ms: chosen.ms }
  const total = segments.reduce((sum, segment) => sum + segment.ms, 0)
  return <div className="ec-pane">
    <div className="ec-top"><h1>{`第 ${String(episode.number)} 集`}</h1><span className="ec-total">{clock(total)}</span></div>
    <div className="ec-stagewrap"><div className="ec-stage" ref={stage} /></div>
    <div className="ec-bar">
      {request === undefined ? null : <button type="button" className="ec-pill" disabled={busy} onClick={() => { host.regenerate(request) }}>
        {busy ? <Ring percent={40} size={14} /> : <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16 10a6 6 0 1 1-1.800-4.300" /><path d="M16 4v3.700h-3.700" /></svg>}
        重新生成<small>{yuan(host.quote(request))}</small>
      </button>}
    </div>
    <div className="ec-tl"><Timeline state={editor.state as never} commands={editor.commands as never} playerRef={playerRef as never} projectId={`ep${String(episode.number)}`} /></div>
  </div>
}

/** The card. */
export function Card({ episodes, host }: { episodes: readonly EpisodeData[]; host: CardHost }): React.JSX.Element {
  const [chosen, setChosen] = useState<number>(() => (episodes.find(episode => episode.state === 'done') ?? episodes[0])?.number ?? 1)
  const episode = episodes.find(item => item.number === chosen) ?? episodes[0]
  const done = episodes.filter(item => item.state === 'done').length
  // A regenerated segment gives the editor a new project; the episode keeps its place in the column.
  const versions = Object.keys(episode?.versions ?? {}).sort().map(id => `${id}=${episode?.versions?.[id]?.src ?? ''}`).join('|')
  return <section className="ec" tabIndex={-1}>
    <nav className="ec-eps" aria-label="集">
      {episodes.length > 1 ? <div className="ec-sum"><b>{`${String(done)}/${String(episodes.length)}`}</b></div> : null}
      {episodes.map(item => <button key={item.number} type="button" className={`ec-ep${item.number === episode?.number ? ' on' : ''}${item.state === 'wait' ? ' wait' : ''}`} onClick={() => { setChosen(item.number) }}>
        <span>{`第 ${String(item.number)} 集`}</span>
        <span className="ec-st">{item.state === 'done' ? <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4.500 10.500 3.600 3.500 7.400-8" /></svg> : item.state === 'make' ? <Ring percent={item.progress ?? 0} /> : <i className="ec-dot" />}</span>
      </button>)}
    </nav>
    {episode === undefined ? null : episode.state === 'done' ? <Edit key={`${String(episode.number)}:${versions}`} episode={episode} host={host} /> : <div className="ec-pane"><div className="ec-top"><h1>{`第 ${String(episode.number)} 集`}</h1></div><Making episode={episode} /></div>}
  </section>
}
