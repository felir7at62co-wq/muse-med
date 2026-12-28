/** Shared classification for raw SDK records. The same series endpoint serves stories and video. */
const labels = Object.freeze({
  novel:'小说', audiobook:'有声书', book:'书籍', live_action:'真人剧', comic:'漫剧', drama:'短剧',
  other:'其他', actor:'演员', unknown:'类型待核',
});
const bookKinds = new Set(['novel','audiobook','book']);
const dramaKinds = new Map([[1,'live_action'],[7,'drama'],[1002,'drama'],[1004,'comic']]);
const platforms = new Set([1,2,3,4,5,1024]);

/**
 * Return canonical public fields for a known medium.
 * @param {string} type Public media code.
 * @returns {object|null} Only known labels, flags and production formats.
 */
export function mediaFields(type) {
  if (typeof type !== 'string' || !Object.hasOwn(labels,type)) return null;
  const format = type === 'live_action' || type === 'comic' ? labels[type] : null;
  return {mediaType:type, mediaLabel:labels[type], isDrama:format !== null || type === 'drama', format};
}

/**
 * A serial count, a shared detail endpoint, a related book or a search keyword cannot identify a video.
 * A book card can have the same content_type as a TV series. Keep unresolved evidence distinct from zero.
 * @param {object} row SDK record with optional typed evidence from the same upstream operation.
 * @returns {object} Public media fields and an internal flag for contradictory observations.
 */
export function classifyMedia(row) {
  const hint = row?.mediaHint;
  const kind = hint?.kind;
  const conflict = {...mediaFields('unknown'), conflict:true};
  if (kind === 'conflict') return conflict;
  const types = [row?.content_type,hint?.contentType].filter(v => v != null && v !== 0);
  const origins = [row?.platform,hint?.platform].filter(v => v != null && v !== 0);
  if (new Set(types).size > 1 || new Set(origins).size > 1) return conflict;
  const [type] = types, [platform] = origins;
  const video = platforms.has(platform) || kind === 'video';
  if (bookKinds.has(kind)) {
    if (video && dramaKinds.has(type)) return conflict;
    return mediaFields(kind);
  }
  if (kind === 'other') return mediaFields('other');
  if (type != null && !dramaKinds.has(type)) {
    return mediaFields([2,3,4,5,6,1000,1001,1003].includes(type) ? 'other' : 'unknown');
  }
  if (!video || (type == null && kind !== 'video') || (platform != null && !platforms.has(platform))) return mediaFields('unknown');
  return mediaFields(dramaKinds.get(type) ?? 'drama');
}
