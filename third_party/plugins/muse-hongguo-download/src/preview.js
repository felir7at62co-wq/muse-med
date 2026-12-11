/**
 * Preview verdicts for downloaded Hongguo episodes: an episode clearly shorter than the length Hongguo states for it is
 * probably only its opening. Short or equally long episodes alone are no sign; some dramas are cut into episodes of half a
 * minute.
 */

/** Smallest gap, in seconds and as a share of the stated length, that marks an episode as a preview. */
const GAP_SECONDS = 3, GAP_SHARE = 0.05;

/**
 * Episode numbers written as ranges.
 * @param numbers - Episode numbers in ascending order.
 * @returns Ranges such as `1–12、15`.
 */
export function episodeRanges(numbers) {
  const ranges = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else if (!last || number !== last[1]) ranges.push([number, number]);
  }
  return ranges.map(([from, to]) => from === to ? String(from) : `${from}–${to}`).join('、');
}


/**
 * Mark the verified episodes of one series that are clearly shorter than Hongguo states, and describe them for Muse.
 *
 * An episode is suspected when it is at least 3 seconds and more than 5% shorter than its stated duration, a gap that
 * stream variants and trailing black frames do not reach. An episode without a
 * stated duration is never suspected. The verdict is information for Muse and the user and never stops a download,
 * transcription or script.
 * @param series - Series title.
 * @param episodes - Verified episodes in index order, each with `index`, `durationSeconds` and, when Hongguo states it,
 *   `expectedDurationSeconds`.
 * @returns The episodes with `previewSuspected` set, and `notice`: Chinese sentences for the user naming the suspected
 *   episodes with one stated and downloaded length; null when none is suspected.
 */
export function previewFacts({ title }, episodes) {
  const marked = episodes.map(episode => {
    const length = episode.durationSeconds, expected = episode.expectedDurationSeconds;
    const short = Number.isFinite(length) && length > 0 && Number.isFinite(expected) && expected > 0
      && expected - length >= GAP_SECONDS && expected - length > expected * GAP_SHARE;
    return { ...episode, previewSuspected: short };
  });
  const suspected = marked.filter(episode => episode.previewSuspected);
  if (!suspected.length) return { episodes: marked, notice: null };
  const [first] = suspected;
  return { episodes: marked, notice: `「${title}」第 ${episodeRanges(suspected.map(episode => episode.index))} 集（共 ${suspected.length} 集）`
    + `实际下到的比红果标的时长短很多（如第 ${first.index} 集红果标 ${Math.round(first.expectedDurationSeconds)} 秒，下到 ${Math.round(first.durationSeconds)} 秒），`
    + '很可能只拿到每集开头一段，不是整集。转写、写稿前先告诉用户，怎么办由用户决定。' };
}
