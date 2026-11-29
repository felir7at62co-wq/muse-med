import { useEffect, useState } from 'react';
import { JOB_STATE_LABELS, type HitBoard, type TranscriptionJob } from '../shared/hits';
import type { ScriptArtifact, Work } from '../shared/types';
import { request } from './api';

type TranscribableWork = Pick<Work, 'id' | 'sourceId' | 'platform' | 'title'> & { script?: ScriptArtifact | null };

/** Current transcription stage of one Hongguo drama in the detail view; Muse starts a transcription, not this page (owner 11-27). */
export function TranscribeStatus({ work }: { work: TranscribableWork }) {
  const [job, setJob] = useState<TranscriptionJob | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    request<HitBoard>(`/api/hits/board?filter=all&q=${encodeURIComponent(work.sourceId)}&page=1&limit=5`)
      .then(board => { if (!cancelled) setJob(board.items.find(item => item.work.id === work.id)?.job ?? null); })
      .catch(() => { if (!cancelled) setJob(null); });
    return () => { cancelled = true; };
  }, [work.id, work.sourceId]);
  if (work.platform !== 'hongguo' || work.script || job === undefined) return null;
  const progress = job?.progress;
  const episodes = progress?.episode != null && progress.totalEpisodes ? ` · 第 ${progress.episode}/${progress.totalEpisodes} 集` : '';
  return <div className="detail-transcribe" data-testid="detail-transcribe">
    <span>{job ? `${JOB_STATE_LABELS[job.state]}${episodes}` : '未转写'}</span>
    {job?.lastError && (job.state === 'failed' || job.state === 'needs-attention') && <small className="hit-error" title={job.lastError.reason}>{job.lastError.reason}</small>}
    {job?.state === 'rejected' && job.review && <small className="hit-review" title={job.review.reason}>复核理由：{job.review.reason}</small>}
  </div>;
}
