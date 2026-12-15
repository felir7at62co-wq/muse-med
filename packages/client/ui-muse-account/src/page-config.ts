/** Public account-page configuration shared by the Host and browser. */
import z from '@deepseek-ai/schemastery'

/** Product-owned settings the account page reads in the browser. */
export interface MuseAccountPageConfig {
  /** HTTPS or exact loopback HTTP page opened without appending account credentials. */
  feedbackUrl: string
  /** Whether the account page is the Muse Dev website sign-in. */
  developmentLogin: boolean
  /** Milliseconds between automatic account checks while the gateway cannot be reached (HTTP 502, 503, 504 or no connection). */
  gatewayRetryMs: number
  /** Milliseconds between reads of a Bot or group page's video batches while DS Bot shows the page's background bubble. */
  videoBatchPollMs: number
  /** Milliseconds the account page waits for an account-details read before it offers a retry and drops the late answer. */
  detailsTimeoutMs: number
  /** Milliseconds the account page waits for one usage page before its usage card offers a retry and drops the late answer. */
  usageTimeoutMs: number
}

/** Validate the public feedback URL, the retry interval, the account-details and usage waits and the video batch read interval. */
export const MuseAccountPageConfig: z<Partial<MuseAccountPageConfig>, MuseAccountPageConfig> = z.object({
  feedbackUrl: z.transform(z.string().pattern(
    /^(?:https:\/\/[^/\s?#]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?)\/[^\s]*$/u,
  ), (value) => {
    let url: URL
    try { url = new URL(value) }
    catch { throw new Error('feedbackUrl must name an HTTPS or loopback HTTP page without credentials') }
    if (url.username !== '' || url.password !== '' || (url.protocol === 'http:' && url.pathname === '/') || value.includes('\\')) {
      throw new Error('feedbackUrl must name an HTTPS or loopback HTTP page without credentials')
    }
    return value
  }).required(),
  developmentLogin: z.boolean().default(false),
  gatewayRetryMs: z.number().step(1).min(1_000).max(60_000).default(3_000),
  videoBatchPollMs: z.number().step(1).min(1_000).max(60_000).default(5_000),
  detailsTimeoutMs: z.number().step(1).min(1_000).max(120_000).default(20_000),
  usageTimeoutMs: z.number().step(1).min(1_000).max(120_000).default(15_000),
})

/** Bootstrap key for the public page configuration; the bundled ds-bot plugin also reads `feedbackUrl` from it. */
export const PAGE_CONFIG_GLOBAL = '__MUSE_FEEDBACK_CONFIG__'
