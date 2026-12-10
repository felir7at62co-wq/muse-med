/** Preview verdicts for downloaded Hongguo episodes: Hongguo can serve only the opening of a locked episode. */

/** Episodes whose lengths differ by at most this many seconds count as equally long. */
const SAME_LENGTH_SECONDS = 1;
/** An equal-length group needs at least this many episodes. */
const MIN_GROUP_EPISODES = 4;
/** An equal-length group needs at least this share of the series' downloaded episodes. */
const MIN_GROUP_SHARE = 0.2;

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
 * Mark the verified episodes of one series that are probably only a preview, and describe them for Muse.
 *
 * An episode is suspected when it is shorter than its catalog duration by more than max(1 s, 1%), or when it is not
 * marked open on the Hongguo website and either belongs to the equal-length group or is no longer than that group. The
 * equal-length group is the largest set of such episodes whose lengths differ by at most one second, counted only when
 * it holds at least four episodes and a fifth of the series' downloaded episodes; full episodes vary in length. The
 * verdict is information for Muse and the user and never stops a download, transcription or script.
 * @param series - Series title and, when the catalog states it, the number of episodes open on the website.
 * @param episodes - Verified episodes in index order, each with `index`, `durationSeconds` and, when known,
 *   `expectedDurationSeconds` and `webAvailable`.
 * @returns The episodes with `previewSuspected` set, and `notice`: Chinese sentences for the user saying how many
 *   episodes the website opens (or that this is unknown), which episodes are probably only their opening, and whether
 *   their full lengths are unknown; null when none is suspected.
 */
export function previewFacts({ title, accessibleEpisodeCount = null }, episodes) {
  const lengthOf = episode => Number.isFinite(episode.durationSeconds) && episode.durationSeconds > 0 ? episode.durationSeconds : null;
  const lengths = episodes.filter(episode => episode.webAvailable !== true && lengthOf(episode) !== null).map(lengthOf).sort((a, b) => a - b);
  let group = [];
  for (let start = 0, end = 0; end < lengths.length; end++) {
    while (lengths[end] - lengths[start] > SAME_LENGTH_SECONDS + 1e-9) start++;
    if (end - start + 1 > group.length) group = lengths.slice(start, end + 1);
  }
  const equal = group.length >= Math.max(MIN_GROUP_EPISODES, Math.ceil(episodes.length * MIN_GROUP_SHARE))
    ? { low: group[0], high: group.at(-1) } : null;
  const marked = episodes.map(episode => {
    const length = lengthOf(episode), expected = episode.expectedDurationSeconds;
    const short = length !== null && Number.isFinite(expected) && expected > 0 && length < expected - Math.max(1, expected * 0.01);
    const byLength = equal !== null && length !== null && episode.webAvailable !== true && length <= equal.high;
    return { ...episode, previewSuspected: short || byLength };
  });
  const suspected = marked.filter(episode => episode.previewSuspected);
  if (!suspected.length) return { episodes: marked, notice: null };
  const inGroup = equal ? suspected.filter(episode => lengthOf(episode) >= equal.low && lengthOf(episode) <= equal.high).length : 0;
  const [low, high] = equal ? [Math.round(equal.low), Math.round(equal.high)] : [];
  const open = !Number.isSafeInteger(accessibleEpisodeCount) ? '不知道红果网页公开到第几集。'
    : accessibleEpisodeCount === 0 ? '红果网页一集都没有公开。' : `红果网页公开能看的是前 ${accessibleEpisodeCount} 集。`;
  return { episodes: marked, notice: `「${title}」${open}`
    + `第 ${episodeRanges(suspected.map(episode => episode.index))} 集（共 ${suspected.length} 集）很可能只拿到每集开头一段，不是整集`
    + `${inGroup ? `；其中 ${inGroup} 集${low === high ? `都是约 ${low} 秒` : `都在 ${low}–${high} 秒`}` : ''}。`
    + `${suspected.every(episode => !Number.isFinite(episode.expectedDurationSeconds)) ? '不知道这些集应有多长，是按时长整齐划一判断的。' : ''}`
    + '转写、写稿前先告诉用户，怎么办由用户决定。' };
}
