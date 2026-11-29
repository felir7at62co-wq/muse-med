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
  return { code: 'operation_failed', message: '红果下载操作失败；请检查本地源配置、输出目录权限和网络' };
}
