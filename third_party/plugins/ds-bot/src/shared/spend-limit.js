// Muse: the owner's rule for when spending money needs their own yes. Spending below the limit goes ahead
// without a card, in every permission mode; the limit and the window are kept in the Bot team's prefs
// (`prefs.spend`), where the settings page and Muse's own tool both write them. The window is off by default
// (the owner's rule is about one spend, not a sum of them); minutes turn it on.
export const SPEND_DEFAULTS = Object.freeze({ limitYuan: 1000, windowMinutes: 0 })
export const SPEND_LIMIT_MAX_YUAN = 10_000_000
export const SPEND_WINDOW_MAX_MINUTES = 1440

const inRange = (value, max) => Number.isFinite(value) && value >= 0 && value <= max

/**
 * What the saved prefs say, with every missing or unusable value replaced by its default.
 * `limitYuan` is the cost from which a spend is asked; `creditLimitYuan` is the same for giving credit to a
 * person and follows `limitYuan` until it is set; `windowMinutes` is how long what went ahead unasked still
 * counts toward the limit (0: each spend stands alone).
 */
export function spendLimits(prefs) {
  const raw = prefs?.spend ?? {}
  const limitYuan = inRange(raw.limitYuan, SPEND_LIMIT_MAX_YUAN) ? raw.limitYuan : SPEND_DEFAULTS.limitYuan
  const creditLimitYuan = inRange(raw.creditLimitYuan, SPEND_LIMIT_MAX_YUAN) ? raw.creditLimitYuan : limitYuan
  const windowMinutes = inRange(raw.windowMinutes, SPEND_WINDOW_MAX_MINUTES) ? raw.windowMinutes : SPEND_DEFAULTS.windowMinutes
  return { limitYuan, creditLimitYuan, windowMinutes }
}

/** Yuan shown the way the cards show it. */
export const yuanText = yuan => `¥${yuan.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
