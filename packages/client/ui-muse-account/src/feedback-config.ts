/** Public Muse page destinations shared by the Host and browser. */
import z from '@deepseek-ai/schemastery'

/** Product-owned pages opened without appending account credentials. */
export interface FeedbackConfig {
  /** HTTPS or exact loopback HTTP page opened without appending account credentials. */
  feedbackUrl: string
  /** Destination for the conversation's Data Board card when available. */
  dataBoardUrl?: string
  /** Muse Web Console URL whose origin serves the configured product pages. */
  consoleUrl?: string
}

function pageUrl(field: keyof FeedbackConfig) {
  return z.transform(z.string().pattern(
    /^(?:https:\/\/[^/\s?#]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?)\/[^\s]*$/u,
  ), (value) => {
    const invalidDestination = `${field} must name an HTTPS or loopback HTTP page without credentials`
    let url: URL
    try { url = new URL(value) }
    catch { throw new Error(invalidDestination) }
    if (url.username !== '' || url.password !== '' || (url.protocol === 'http:' && url.pathname === '/') || value.includes('\\')) {
      throw new Error(invalidDestination)
    }
    return value
  })
}

/** Validate public page destinations before they reach the browser. */
export const FeedbackConfig: z<Partial<FeedbackConfig>, FeedbackConfig> = z.object({
  feedbackUrl: pageUrl('feedbackUrl').required(),
  dataBoardUrl: pageUrl('dataBoardUrl'),
  consoleUrl: pageUrl('consoleUrl'),
})

/** Bootstrap key for public Muse page destinations. */
export const FEEDBACK_CONFIG_GLOBAL = '__MUSE_FEEDBACK_CONFIG__'
