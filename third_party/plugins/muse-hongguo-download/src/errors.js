/** Safe diagnostics never contain source URLs, device/session fields or signer output. */
export class DownloadError extends Error {
  constructor(code, message, details = {}) {
    super(message); this.name = 'DownloadError'; this.code = code;
    this.upstreamCode = details.upstreamCode;
    this.sourceStage = details.sourceStage;
    this.retryable = details.retryable;
    this.httpStatus = details.httpStatus;
    this.responseBytes = details.responseBytes;
    this.cleanupPendingPath = details.cleanupPendingPath;
    this.sourceFailures = details.sourceFailures;
    this.retryAfterMs = details.retryAfterMs;
  }
}

/** Normalize unexpected filesystem/network errors before returning model-visible diagnostics. */
export function safeError(error) {
  if (error instanceof DownloadError) return { code: error.code, message: error.message,
    ...(error.upstreamCode !== undefined ? { upstreamCode: error.upstreamCode } : {}),
    ...(error.sourceStage !== undefined ? { sourceStage: error.sourceStage } : {}),
    ...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
    ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    ...(error.responseBytes !== undefined ? { responseBytes: error.responseBytes } : {}),
    ...(error.cleanupPendingPath !== undefined ? { cleanupPendingPath: error.cleanupPendingPath } : {}),
    ...(error.sourceFailures !== undefined ? { sourceFailures: error.sourceFailures } : {}) };
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return { code: 'cancelled', message: '下载已取消或超过时限；未完成文件已清理' };
  const cause = failureCause(error);
  return cause === null ? { code: 'operation_failed', message: GENERIC_FAILURE }
    : { code: 'operation_failed', message: `红果下载操作失败：${cause}`, cause };
}

const GENERIC_FAILURE = '红果下载操作失败；请检查本地源配置、输出目录权限和网络';
/** System error codes whose meaning is safe and specific enough to name. */
const SYSTEM_CAUSES = Object.freeze({
  EACCES: '输出目录没有写入权限', EPERM: '输出目录没有写入权限', EROFS: '输出目录只读', ENOSPC: '磁盘空间不足',
  ENOTFOUND: '网络连接失败（域名解析失败）', EAI_AGAIN: '网络连接失败（域名解析失败）', ECONNREFUSED: '网络连接失败（连接被拒绝）',
  ECONNRESET: '网络连接失败（连接被重置）', ETIMEDOUT: '网络连接超时', ENETUNREACH: '网络不可达',
});
/** Longest engine diagnostic passed through as the cause. */
const MAX_CAUSE_CHARS = 80;

/**
 * The cause of an unexpected failure that is safe to show: a known system error code, or the engine's own Chinese
 * diagnostic sentence (Chinese characters, digits and Chinese punctuation only, so it cannot carry a URL, token, device
 * field or an English internal message). Anything else stays hidden behind the generic text.
 */
function failureCause(error) {
  const code = typeof error?.code === 'string' ? error.code : typeof error?.cause?.code === 'string' ? error.cause.code : undefined;
  if (code !== undefined && Object.hasOwn(SYSTEM_CAUSES, code)) return SYSTEM_CAUSES[code];
  const text = typeof error?.message === 'string' ? error.message.split('\n')[0].trim() : '';
  return text.length > 0 && text.length <= MAX_CAUSE_CHARS && /^[\u4e00-\u9fff0-9，。；：、（）“”！？ ]+$/u.test(text)
    && /[\u4e00-\u9fff]/u.test(text) ? text : null;
}
