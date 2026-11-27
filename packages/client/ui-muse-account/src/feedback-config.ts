/** Public website destinations shared by the Host and browser. */
import z from '@deepseek-ai/schemastery'

/** Product-owned website destinations. */
export interface FeedbackConfig {
  /** HTTPS or exact loopback HTTP page opened without appending account credentials. */
  feedbackUrl: string
  /** Web console page shown in the Muse desktop sidebar when configured. */
  consoleUrl?: string
}

function publicPageUrl(field: keyof FeedbackConfig) {
  const message = `${field} must name an HTTPS or loopback HTTP page without credentials`
  return z.transform(z.string().pattern(
    /^(?:https:\/\/[^/\s?#]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?)\/[^\s]*$/u,
  ), (value) => {
    let url: URL
    try { url = new URL(value) }
    catch { throw new Error(message) }
    if (url.username !== '' || url.password !== '' || (url.protocol === 'http:' && url.pathname === '/') || value.includes('\\')) {
      throw new Error(message)
    }
    return value
  })
}

/** Validate the product's public website URLs. */
export const FeedbackConfig: z<Partial<FeedbackConfig>, FeedbackConfig> = z.object({
  feedbackUrl: publicPageUrl('feedbackUrl').required(),
  consoleUrl: publicPageUrl('consoleUrl'),
})

/** Bootstrap key for the public website configuration. */
export const FEEDBACK_CONFIG_GLOBAL = '__MUSE_FEEDBACK_CONFIG__'
