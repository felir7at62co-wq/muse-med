/**
 * Reading the published download manifests and choosing the visitor's platform.
 *
 * The console answers `/download/data.json` with the manifests it read from the object store, so the page never calls
 * the object store itself and never carries a version, size or digest of its own.
 */

/**
 * The page's own address prefix, from the build's asset base (`/console/download/`).
 *
 * The sidebar opens `/console/download` without a trailing slash, where document-relative addresses such as
 * `data.json` would resolve to `/console/data.json`; every page address is built from this prefix instead.
 */
export const PAGE_BASE: string = import.meta.env.BASE_URL

/** Platforms Muse publishes an installer for: the desktop app on Mac and Windows, and the Android app. */
export type Target = 'mac-arm64' | 'win-x64' | 'android'

/** One platform's installer, exactly as the publish step wrote it. */
export interface Release {
  readonly target: Target
  readonly version: string
  readonly releasedAt: string | null
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly url: string
}

/** What the page fetched, and whether the console had to fall back to the copy it read earlier. */
export interface Feed {
  readonly releases: readonly Release[]
  readonly stale: boolean
  readonly readAt: string | null
  readonly unavailable?: readonly Target[]
}

/** How the page treats the visitor's machine; `ios` is an iPhone, iPad or iPod, for which Muse has no app. */
export type Visitor = 'mac-arm64' | 'win-x64' | 'mac-intel' | 'android' | 'ios' | 'other'

const TARGETS: readonly Target[] = ['mac-arm64', 'win-x64', 'android']

/** The desktop targets, in the order the page lists them when the visitor's own system does not come first. */
export const DESKTOP_TARGETS: readonly Target[] = ['mac-arm64', 'win-x64']

/**
 * Whether the visitor is on a phone, so the page leads with its 手机端 block.
 * @param visitor Result of {@link visitorOf}.
 * @returns True for Android and iOS devices.
 */
export const isPhone = (visitor: Visitor): boolean => visitor === 'android' || visitor === 'ios'

/**
 * Whether a target is the desktop app (the page's 电脑版 block) rather than the phone app (手机版).
 * @param target Installer target.
 * @returns True for Mac and Windows.
 */
export const isDesktop = (target: Target): boolean => target !== 'android'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Validate one release entry.
 * @param target Platform the entry belongs to.
 * @param value Parsed JSON entry.
 * @returns The release, or null when a field is missing or malformed.
 */
export function readRelease(target: Target, value: unknown): Release | null {
  if (!isRecord(value) || value.target !== target) return null
  const { version, releasedAt, name, size, sha256, url } = value
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(version)) return null
  if (typeof name !== 'string' || name.length === 0 || name.length > 200 || /[/\\\u0000-\u001f\u007f]/u.test(name)) return null
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return null
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) return null
  let parsed: URL
  try {
    parsed = new URL(String(url))
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (releasedAt !== null && (typeof releasedAt !== 'string' || Number.isNaN(Date.parse(releasedAt)))) return null
  return { target, version, releasedAt: releasedAt ?? null, name, size, sha256, url: parsed.href }
}

/**
 * Read the console's answer.
 * @param value Parsed JSON from `/download/data.json`.
 * @returns The validated releases, known read failures, and whether any releases came from an earlier copy.
 */
export function readFeed(value: unknown): Feed | null {
  if (!isRecord(value) || !isRecord(value.releases)) return null
  const releases: Release[] = []
  for (const target of TARGETS) {
    const release = readRelease(target, value.releases[target])
    if (release) releases.push(release)
  }
  const stale = value.stale === true
  const readAt = typeof value.readAt === 'string' && !Number.isNaN(Date.parse(value.readAt)) ? value.readAt : null
  const reported = value.unavailable
  const unavailable = Array.isArray(reported) ? TARGETS.filter(target => reported.includes(target)) : []
  return { releases, stale, readAt, ...(unavailable.length ? { unavailable } : {}) }
}

/** The part of `navigator.userAgentData` the page reads. */
export interface UserAgentHints {
  readonly getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>
}

/**
 * Ask the browser for its CPU architecture, which Chromium only reveals on request.
 * @param agent `navigator.userAgentData`, when the browser has it.
 * @returns `x86`, `arm`, or undefined when the browser cannot say.
 */
export async function architectureOf(agent: UserAgentHints | undefined): Promise<string | undefined> {
  if (typeof agent?.getHighEntropyValues !== 'function') return undefined
  try {
    const values = await agent.getHighEntropyValues(['architecture'])
    return typeof values.architecture === 'string' ? values.architecture : undefined
  } catch {
    // A refused hint leaves the Mac treated as Apple silicon, which every current Mac is.
    return undefined
  }
}

/**
 * Which installer fits this browser's machine.
 * @param userAgent `navigator.userAgent`.
 * @param platform `navigator.platform` (the deprecated property Safari still answers).
 * @param architecture `navigator.userAgentData?.architecture`, when the browser offers it.
 * @returns The matching target, an Intel Mac, an Android phone, an iOS device, or `other` when the page cannot tell.
 */
export function visitorOf(userAgent: string, platform: string, architecture?: string): Visitor {
  const agent = userAgent.toLowerCase()
  if (/windows|win32|win64/u.test(agent) || /^win/u.test(platform)) return 'win-x64'
  if (/android/u.test(agent)) return 'android'
  if (/iphone|ipad|ipod/u.test(agent)) return 'ios'
  const mac = /macintosh|mac os x/u.test(agent) || /^mac/u.test(platform)
  if (!mac) return 'other'
  return architecture === 'x86' ? 'mac-intel' : 'mac-arm64'
}

/**
 * Which target the page puts first and attaches to the main button.
 * @param visitor Result of {@link visitorOf}.
 * @returns The target to feature, or null when the visitor must choose.
 */
export function featuredTarget(visitor: Visitor): Target | null {
  if (visitor === 'win-x64') return 'win-x64'
  if (visitor === 'android') return 'android'
  if (visitor === 'mac-arm64' || visitor === 'mac-intel') return 'mac-arm64'
  return null
}

/** Languages the page names platforms in, matching the page's copy dictionaries. */
export type TargetLanguage = 'zh' | 'en'

/**
 * The platform's display name.
 * @param target Installer target.
 * @param language Language of the surrounding copy.
 * @returns Name used in buttons and card titles.
 */
export const targetName = (target: Target, language: TargetLanguage = 'zh'): string =>
  target === 'win-x64' ? 'Windows' : target === 'android' ? (language === 'en' ? 'Android' : '安卓') : 'Mac'

/**
 * Format a byte count for the card.
 * @param bytes File size.
 * @param language Language used for digit grouping.
 * @returns Size in MB, rounded the way the card shows it.
 */
export function formatBytes(bytes: number, language: TargetLanguage = 'zh'): string {
  const mb = bytes / 1_000_000
  return `${mb.toLocaleString(language === 'en' ? 'en-US' : 'zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`
}

/**
 * Format a release day in Beijing time.
 * @param iso Release timestamp, or null.
 * @returns `2026-11-25`, or null when there is no usable timestamp.
 */
export function formatDay(iso: string | null): string | null {
  if (!iso) return null
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return null
  const parts = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(at))
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find(entry => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/**
 * Fetch the feed the console serves.
 * @param address Absolute or relative address of `/download/data.json`.
 * @param request Fetch implementation.
 * @param signal Cancels a request when the page no longer needs the answer.
 * @returns The feed, or null when the console has no usable copy.
 */
export async function fetchFeed(address: string, request: typeof fetch = fetch, signal?: AbortSignal): Promise<Feed | null> {
  const response = await request(address, { headers: { accept: 'application/json' }, credentials: 'same-origin', ...(signal ? { signal } : {}) })
  if (!response.ok) return null
  const body: unknown = await response.json()
  return readFeed(body)
}
