/**
 * Telling a refusal by Hongguo from every other failure.
 *
 * A refusal is an answer that says Hongguo does not want this server's requests: HTTP 401, 403, 429 or 444, or the engine
 * reporting that the signature, the anonymous device or the request was rejected. It says nothing about the drama. The
 * job stops where it is, the refusal is recorded, and the gate closes; nothing is retried.
 */

/** HTTP statuses with which Hongguo refuses this server. 444 is its web server closing the connection without an answer. */
const REFUSED_STATUS = new Set([401, 403, 429, 444]);
/** Engine codes for a rejected signature, device or request, as `sourceFailures[].code` or `registrationFailure`. */
const REFUSED_CODE = /^(?:DEVICE_REJECTED|DEVICE_REGISTRATION_FAILED|SECURITY_BLOCKED|BUSINESS_REJECTED|HTTP_(?:403|429|444))$/u;
/** Failures of the network path, which say nothing about Hongguo's will; one resume is allowed for them. */
const NETWORK_CODES = new Set(['network', 'incomplete_media']);

const STAGES = {catalog: '读剧集目录', video_model: '取播放地址', media: '下载视频', search: '按剧名搜索'};

/**
 * The refusal in a failed engine result, if it is one.
 * @param {object} result A failed download or catalog result of the engine: `code`, and when present `httpStatus`,
 *   `sourceStage` and `sourceFailures`.
 * @returns {{stage: string, code: string, status?: number} | null} The refused step in Chinese and what Hongguo answered.
 */
export function refusalOf(result) {
  if (!result || result.ok !== false) return null;
  if (result.code === 'platform_error' && result.sourceStage === 'video_model') {
    return {stage: STAGES.video_model, code: 'BUSINESS_REJECTED'};
  }
  if (result.code === 'http_error' && REFUSED_STATUS.has(result.httpStatus)) {
    return {stage: STAGES[result.sourceStage] ?? STAGES.media, code: `HTTP_${result.httpStatus}`, status: result.httpStatus};
  }
  if (result.code === 'source_unavailable' && Array.isArray(result.sourceFailures)) {
    for (const failure of result.sourceFailures) {
      const code = [failure.code, failure.registrationFailure].find(value => typeof value === 'string' && REFUSED_CODE.test(value));
      if (!code) continue;
      const status = /^HTTP_(\d{3})$/u.exec(code);
      return {stage: STAGES.video_model, code, ...(status ? {status: Number(status[1])} : {})};
    }
  }
  return null;
}

/**
 * The refusal in a failed name search, if it is one.
 * @param {{state: string, code?: string, status?: number}} search A failed search answer.
 * @returns {{stage: string, code: string, status?: number} | null}
 */
export function searchRefusal(search) {
  if (search?.state !== 'failed' || search.code !== 'search_refused') return null;
  return {stage: STAGES.search, code: Number.isSafeInteger(search.status) ? `HTTP_${search.status}` : 'REFUSED',
    ...(Number.isSafeInteger(search.status) ? {status: search.status} : {})};
}

/**
 * Whether a failed result is a network failure worth one resume.
 * @param {object} result A failed engine result.
 * @returns {boolean}
 */
export function networkFailure(result) {
  return result?.ok === false && (NETWORK_CODES.has(result.code)
    || result.code === 'operation_failed' && typeof result.cause === 'string' && result.cause.startsWith('网络'));
}

/**
 * What to tell a person about a refusal.
 * @param {{stage: string, code: string}} refusal The refused step and what Hongguo answered.
 * @param {number} pauseMs How long the gate stays closed.
 * @returns {string} Chinese sentences.
 */
export function refusalText(refusal, pauseMs) {
  const minutes = Math.max(1, Math.round(pauseMs / 60000));
  return `红果拒绝了我们服务器的请求（${refusal.stage}，对方回 ${refusal.code}）。这不是这部剧的问题。已经下好的集都留着，这个任务停在这里，没有重试；`
    + `接下来约 ${minutes} 分钟服务器不再向红果发请求，之后再要一次，会从已有的集接着下。`;
}
