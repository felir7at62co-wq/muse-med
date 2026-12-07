/**
 * The download page: one screen about Muse's installers, the desktop app (桌面端) and the Android app (手机端).
 *
 * Content comes from the console's `/download/data.json`, which mirrors the manifests the publish step wrote; the page
 * itself holds no version, size or digest. When that answer is missing the page still renders and says so.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { ArrowRight, Check, Clock, Copy as CopyIcon, Menu, Play, X } from 'lucide-react'
import { ShaderBackdrop, canAnimate } from './background'
import { copyFor, localeOf } from './locales'
import { DESKTOP_TARGETS, PAGE_BASE, architectureOf, featuredTarget, fetchFeed, formatBytes, formatDay, isDesktop, isPhone, targetName, visitorOf } from './manifest'
import { qrDataUrl } from './qr'
import type { Feed, Release, Target, TargetLanguage, UserAgentHints, Visitor } from './manifest'
import type { Copy, Locale } from './locales'
import { PROMOS, promoLength, promoVideo } from './promos'
import type { Promo } from './promos'

const EASE = '[transition-timing-function:cubic-bezier(0.25,0.1,0.25,1)]'

/** Button whose label slides up to a second copy on hover, with the arrow turning −45°. */
function RollButton({ href, children, tone }: { href?: string; children: string; tone: 'orange' | 'ink' | 'white' }): React.JSX.Element {
  const skin = tone === 'orange'
    ? 'bg-[#F26522] text-white hover:bg-[#e05a1a]'
    : tone === 'ink'
      ? 'bg-gray-900 text-white hover:bg-black'
      : 'bg-white text-gray-900 shadow-[0_2px_8px_rgba(0,0,0,0.08)] hover:bg-gray-50'
  const circle = tone === 'ink' ? 'bg-white text-gray-900' : 'bg-white text-[#F26522]'
  const label = (
    <>
      <span className="relative block h-[20px] overflow-hidden">
        <span className={`block transition-transform duration-500 ${EASE} group-hover:-translate-y-1/2`}>
          <span className="flex h-[20px] items-center">{children}</span>
          <span className="flex h-[20px] items-center" aria-hidden="true">{children}</span>
        </span>
      </span>
      <span className={`ml-3 grid h-7 w-7 shrink-0 place-items-center rounded-full ${circle}`}>
        <ArrowRight size={14} strokeWidth={2.2} className={`transition-transform duration-500 ${EASE} group-hover:-rotate-45`} />
      </span>
    </>
  )
  const classes = `group inline-flex items-center rounded-full py-2 pl-5 pr-2 text-[13px] font-medium transition-colors duration-300 sm:pl-6 ${skin}`
  return href
    ? <a className={classes} href={href} {...href.startsWith('#') ? {} : { download: '' }}>{label}</a>
    : <span role="link" aria-disabled="true" className={`${classes} cursor-default opacity-60`}>{label}</span>
}

/** Numbered dot plus capsule label that opens every section after the hero. */
function SectionMark({ number, label, dark }: { number: string; label: string; dark?: boolean }): React.JSX.Element {
  return (
    <div className="mb-6 flex items-center gap-3 sm:mb-8">
      <span className="grid h-6 w-6 place-items-center rounded-full bg-gray-900 text-[11px] font-semibold text-white sm:h-7 sm:w-7 sm:text-[12px]">{number}</span>
      <span className={`rounded-full border px-3 py-1 text-[12px] font-medium sm:px-4 sm:py-1.5 sm:text-[13px] ${dark ? 'border-gray-300' : 'border-gray-200'}`}>{label}</span>
    </div>
  )
}

/** Small copy-to-clipboard control used for the digest. */
function CopyButton({ value, label, copied }: { value: string; label: string; copied: string }): React.JSX.Element {
  const [done, setDone] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  const copyValue = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value)
      setDone(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => { setDone(false) }, 1600)
    } catch {
      // Clipboard access can be refused; the digest stays selectable as text.
    }
  }, [value])
  return (
    <button type="button" onClick={() => { void copyValue() }} className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900" aria-label={label}>
      {done ? <Check size={12} /> : <CopyIcon size={12} />}
      {done ? copied : label}
    </button>
  )
}

/** Props of one platform's download card. */
interface DownloadCardProps {
  readonly target: Target
  readonly release: Release | undefined
  readonly featured: boolean
  readonly copy: Copy
  readonly language: TargetLanguage
  /** Show a code a phone scans to download, for the phone app's card seen on a computer. */
  readonly qr?: boolean
  /** What the card says when the platform has no release: not published yet, or its manifest could not be read. */
  readonly note?: string
  /** Shown as a retry button beside the note when the platform's manifest could not be read. */
  readonly onRetry?: () => void
}

/** One platform's card: name, version, file name, size, digest and the download button, or why there is none. */
function DownloadCard({ target, release, featured, copy, language, qr = false, note, onRetry }: DownloadCardProps): React.JSX.Element {
  const day = formatDay(release?.releasedAt ?? null)
  const code = useMemo(() => (qr && release ? qrDataUrl(release.url) : null), [qr, release])
  const name = targetName(target, language)
  return (
    <article className={`flex flex-col gap-4 rounded-2xl border p-6 transition-shadow sm:p-7 ${featured ? 'border-gray-900 shadow-[0_10px_40px_rgba(0,0,0,0.08)]' : release || onRetry ? 'border-gray-200' : 'border-dashed border-gray-300'} bg-white`}>
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-[17px] font-semibold text-gray-900">{name}</h3>
        {featured && <span className="rounded-full bg-gray-900 px-2 py-0.5 text-[10px] font-medium text-white">{copy.yourSystem}</span>}
      </div>
      {release ? (
        <>
          <div className="flex items-start justify-between gap-5">
            <dl className="min-w-0 grid flex-1 grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-[13px] text-gray-600">
              <dt>{copy.version}</dt><dd className="font-medium text-gray-900">{release.version}</dd>
              <dt>{copy.fileName}</dt><dd className="break-all font-mono text-[11.5px] leading-relaxed text-gray-800">{release.name}</dd>
              <dt>{copy.size}</dt><dd>{formatBytes(release.size, language)}</dd>
              <dt>{copy.released}</dt><dd>{day ?? '—'}</dd>
            </dl>
            {code && (
              <figure className="m-0 hidden shrink-0 flex-col items-center gap-1.5 md:flex">
                <img src={code} alt={copy.scanToDownload} width={104} height={104} className="h-[104px] w-[104px] rounded-lg border border-gray-200 bg-white p-1.5" />
                <figcaption className="text-[11px] text-gray-500">{copy.scanToDownload}</figcaption>
              </figure>
            )}
          </div>
          <details className="group text-[12px] text-gray-500">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
              <span>{copy.checksum}</span>
              <span className="text-[11px] text-gray-400 group-open:hidden">{copy.showChecksum}</span>
              <span className="hidden text-[11px] text-gray-400 group-open:inline">{copy.hideChecksum}</span>
            </summary>
            <div className="mt-2 flex items-start justify-between gap-2">
              <code className="block min-w-0 select-all break-all rounded-lg bg-gray-50 px-3 py-2 font-mono text-[11px] leading-relaxed text-gray-700">{release.sha256}</code>
              <CopyButton value={release.sha256} label={copy.copyChecksum} copied={copy.copied} />
            </div>
          </details>
          <div className="mt-auto pt-2">
            <RollButton href={release.url} tone={featured ? 'orange' : 'ink'}>{copy.downloadFor(name)}</RollButton>
          </div>
        </>
      ) : (
        <div>
          <p className="text-[13.5px] leading-relaxed text-gray-600" role="status">{note ?? copy.noRelease}</p>
          {onRetry && <button type="button" onClick={onRetry} className="mt-3 rounded-full bg-gray-900 px-4 py-1.5 text-[13px] font-medium text-white">{copy.retry}</button>}
        </div>
      )}
    </article>
  )
}

/** Mac and Windows sign-in instructions for an unsigned build. */
/** Props of one operating system's install card. */
interface InstallCardProps {
  readonly title: string
  readonly steps: readonly string[]
  readonly copy: Copy
  readonly command?: string
  readonly note?: string
  readonly verify?: { readonly intro: string; readonly command: string }
}

function InstallCard({ title, steps, copy, command, note, verify }: InstallCardProps): React.JSX.Element {
  return (
    <article className="rounded-2xl border border-gray-200 bg-white p-6 sm:p-7">
      <h3 className="mb-5 text-[16px] font-semibold text-gray-900">{title}</h3>
      <ol className="space-y-4 text-[13.5px] leading-relaxed text-gray-700">
        {steps.map((step, index) => (
          <li key={step} className="flex gap-3">
            <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border border-gray-300 text-[11px] font-semibold text-gray-600">{index + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      {command && <code className="mt-4 block select-all break-all rounded-lg bg-gray-900 px-3 py-2.5 font-mono text-[11.5px] text-gray-100">{command}</code>}
      {note && <p className="mt-4 text-[12.5px] leading-relaxed text-gray-500">{note}</p>}
      {verify && (
        <div className="mt-5 border-t border-gray-100 pt-4 text-[12.5px] text-gray-600">
          <p className="mb-2 font-medium text-gray-900">{copy.verifyTitle}</p>
          <p>{verify.intro}</p>
          <code className="mt-2 block select-all break-all rounded-lg bg-gray-50 px-3 py-2 font-mono text-[11.5px] text-gray-700">{verify.command}</code>
        </div>
      )}
    </article>
  )
}

/**
 * One promotional video: its poster until the visitor presses play, then the browser's own player with sound. Nothing is
 * fetched before that press, and a video the store cannot serve says so on the poster instead of showing a broken player.
 */
function PromoCard({ promo, copy }: { promo: Promo; copy: Copy }): React.JSX.Element {
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const poster = `${PAGE_BASE}shots/promo-${promo.version}.jpg`
  return (
    <figure className="m-0">
      <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-gray-200 bg-gray-900">
        {playing && !failed
          ? <video className="h-full w-full" src={promoVideo(promo)} poster={poster} controls autoPlay playsInline preload="none" onError={() => { setFailed(true) }} />
          : (
            <button type="button" className="group absolute inset-0 h-full w-full" onClick={() => { setPlaying(true) }} disabled={failed}
              aria-label={copy.promoPlay(promo.title)}>
              <img className="h-full w-full object-cover" src={poster} alt="" loading="lazy" />
              {failed
                ? <span className="absolute inset-x-4 bottom-4 rounded-lg bg-black/70 px-3 py-2 text-[12.5px] text-white">{copy.promoMissing}</span>
                : <span className={`absolute left-1/2 top-1/2 grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/95 text-[#F26522] shadow-[0_8px_30px_rgba(0,0,0,0.25)] transition-transform duration-500 ${EASE} group-hover:scale-110 sm:h-16 sm:w-16`}>
                  <Play size={22} className="ml-1" fill="currentColor" aria-hidden="true" />
                </span>}
              <span className="absolute bottom-3 right-3 rounded-full bg-black/60 px-2 py-0.5 font-mono text-[11px] text-white">{promoLength(promo.seconds)}</span>
            </button>
          )}
      </div>
      <figcaption className="mt-3 flex items-baseline gap-2 text-[13px]">
        <span className="font-medium text-gray-900">{copy.promoVersion(promo.version)}</span>
        <span className="text-gray-500">{promo.title}</span>
      </figcaption>
    </figure>
  )
}

/** Live Beijing time; ticks on its own so the rest of the page does not re-render. */
function BeijingClock({ copy }: { copy: Copy }): React.JSX.Element {
  const [clock, setClock] = useState(() => beijingClock())
  useEffect(() => {
    const timer = setInterval(() => { setClock(beijingClock()) }, 1000)
    return () => { clearInterval(timer) }
  }, [])
  return <>{clock} {copy.timeSuffix}</>
}

function useReleaseFeed(target: 'desktop' | 'android') {
  const [feed, setFeed] = useState<Feed | null>()
  const [attempt, retry] = useReducer((value: number) => value + 1, 0)
  useEffect(() => {
    const abort = new AbortController()
    setFeed(undefined)
    void fetchFeed(`${PAGE_BASE}data.json?target=${target}`, fetch, abort.signal).then(
      (value) => { if (!abort.signal.aborted) setFeed(value) },
      () => { if (!abort.signal.aborted) setFeed(null) },
    )
    return () => { abort.abort() }
  }, [target, attempt])
  return [feed, retry] as const
}

/** The page. */
export default function App(): React.JSX.Element {
  const locale = useMemo<Locale>(() => localeOf(document.documentElement.lang, location.search), [])
  const copy = useMemo(() => copyFor(locale), [locale])
  const [menu, setMenu] = useState(false)
  // Full screen only when the animated backdrop fills it; over the still gradient the hero keeps to its content.
  const [animated] = useState(canAnimate)
  const [desktopFeed, retryDesktop] = useReleaseFeed('desktop')
  const [androidFeed, retryAndroid] = useReleaseFeed('android')
  const [linkCopied, setLinkCopied] = useState(false)
  useEffect(() => {
    document.title = copy.title
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN'
  }, [copy.title, locale])
  useEffect(() => {
    if (!menu) return undefined
    const close = (event: KeyboardEvent): void => { if (event.key === 'Escape') setMenu(false) }
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('keydown', close) }
  }, [menu])

  const [architecture, setArchitecture] = useState<string | undefined>(undefined)
  useEffect(() => {
    let live = true
    void architectureOf((navigator as Navigator & { userAgentData?: UserAgentHints }).userAgentData)
      .then((value) => { if (live) setArchitecture(value) })
    return () => { live = false }
  }, [])
  const visitor: Visitor = useMemo(() => visitorOf(navigator.userAgent, navigator.platform, architecture), [architecture])
  const featured = featuredTarget(visitor)
  const desktopReleases = desktopFeed?.releases.filter(release => isDesktop(release.target)) ?? []
  // The visitor's own desktop system first; every desktop target keeps a card, released or not.
  const desktopOrder = DESKTOP_TARGETS.filter(target => target === featured).concat(DESKTOP_TARGETS.filter(target => target !== featured))
  const androidRelease = androidFeed?.releases.find(release => release.target === 'android')
  const androidVisitor = visitor === 'android'
  const iosVisitor = visitor === 'ios'
  const mobileFirst = isPhone(visitor)
  // A phone gets a headline without the desktop wording, broken after its comma at every width so its short second half stays whole.
  const headline = mobileFirst ? copy.headlinePhone : copy.headline
  const featuredFeed = androidVisitor ? androidFeed : desktopFeed
  const featuredRelease = androidVisitor ? androidRelease : desktopReleases.find(release => release.target === featured)
  const mainTarget = featuredRelease?.target
  const desktopLoading = desktopFeed === undefined
  const androidLoading = androidFeed === undefined
  const androidUnavailable = androidFeed === null || androidFeed?.unavailable?.includes('android') === true
  const heroLoading = featuredFeed === undefined
  const featuredUnreadable = featuredFeed === null || (featured !== null && featuredFeed?.unavailable?.includes(featured) === true)
  const heroUnavailable = featured !== null && !featuredRelease && featuredUnreadable
  const heroStale = featuredFeed?.stale
  const heroLabel = heroLoading || featured === null ? copy.download
    : heroUnavailable ? (androidVisitor ? copy.androidUnavailable : copy.noRelease)
      : copy.notReleased(targetName(featured, locale))
  // The newest release across platforms; the platforms are released on their own days.
  const latestRelease = [...desktopReleases.map(release => release.releasedAt), androidRelease?.releasedAt ?? null]
    .filter((day): day is string => day !== null).sort().at(-1) ?? null

  const shareLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(location.href)
      setLinkCopied(true)
      setTimeout(() => { setLinkCopied(false) }, 1600)
    } catch {
      // A refused clipboard leaves the address bar as the way to share.
    }
  }, [])

  return (
    <div className="min-h-screen bg-[#EFEFEF] text-gray-900 antialiased">
      <section className={`relative flex flex-col overflow-hidden ${animated ? 'min-h-[100svh]' : ''}`} data-testid="hero">
        <ShaderBackdrop />
        <header className="relative z-20 px-2 pt-2 sm:px-3 sm:pt-3">
          <div className="mx-auto w-full max-w-[1440px]">
            <nav className="flex items-center justify-between rounded-full bg-white p-[5px] shadow-[0_2px_20px_rgba(0,0,0,0.05)]" aria-label={copy.mainNav}>
              <div className="flex items-center gap-6 pl-1">
                <a href={PAGE_BASE} className="flex items-center gap-2.5" aria-label={copy.homeLabel}>
                  <img src={`${PAGE_BASE}logo.png`} alt="" width={36} height={36} className="h-9 w-9 rounded-full sm:h-10 sm:w-10" />
                  <span className="hidden text-[13px] font-semibold tracking-tight text-gray-900 md:block">MUSE</span>
                </a>
                <div className="hidden items-center gap-6 md:flex">
                  <a className="text-[14px] text-gray-900 transition-colors duration-300 hover:text-gray-500" href="#downloads">{copy.nav.downloads}</a>
                  <a className="text-[14px] text-gray-900 transition-colors duration-300 hover:text-gray-500" href="#install">{copy.nav.install}</a>
                </div>
              </div>
              <div className="flex items-center gap-4 pr-0.5">
                <span className="hidden text-[13px] text-gray-600 lg:block">{copy.navNote}</span>
                <span className="hidden items-center gap-1.5 text-[13px] text-gray-600 sm:flex">
                  <Clock size={14} aria-hidden="true" />
                  <BeijingClock copy={copy} />
                </span>
                <a className="group hidden items-center rounded-full bg-gray-900 py-2 pl-5 pr-2 text-[13px] font-medium text-white md:inline-flex" href="#downloads">
                  <span className="relative mr-2 block h-[20px] overflow-hidden">
                    <span className={`block transition-transform duration-500 ${EASE} group-hover:-translate-y-1/2`}>
                      <span className="flex h-[20px] items-center whitespace-nowrap">{copy.navCta}</span>
                      <span className="flex h-[20px] items-center whitespace-nowrap" aria-hidden="true">{copy.navCta}</span>
                    </span>
                  </span>
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-white text-gray-900">
                    <ArrowRight size={13} className={`transition-transform duration-500 ${EASE} group-hover:-rotate-45`} />
                  </span>
                </a>
                <button type="button" className="flex items-center gap-2 rounded-full bg-gray-900 px-4 py-2 text-[13px] font-medium text-white md:hidden" aria-expanded={menu} aria-controls="mobile-menu" onClick={() => { setMenu(open => !open) }}>
                  {menu ? <X size={16} /> : <Menu size={16} />}
                  {menu ? copy.close : copy.menu}
                </button>
              </div>
            </nav>
          </div>
        </header>

        <div className="relative z-20 flex flex-1 items-end">
          <div className={`mx-auto w-full max-w-[1440px] px-5 pb-14 sm:px-8 sm:pb-16 lg:px-12 lg:pb-20 ${animated ? '' : 'pt-16 sm:pt-20 lg:pt-28'}`}>
            <p className="mb-5 text-[13px] tracking-wide text-gray-900 sm:mb-8 sm:text-[14px]">{mobileFirst ? copy.eyebrowPhone : copy.eyebrow}</p>
            <h1 className="text-[clamp(1.75rem,7vw,4.2rem)] font-medium leading-[1.08] tracking-[-0.03em] text-gray-900 sm:text-[clamp(2.5rem,5vw,4.2rem)]">
              {headline[0]}<br className={mobileFirst ? undefined : 'hidden sm:block'} />{headline[1]}
            </h1>
            <div className="mt-8 flex flex-col items-start gap-4 sm:mt-12 sm:flex-row sm:items-center sm:gap-5">
              {visitor === 'mac-intel'
                ? <RollButton tone="orange">{copy.intelMacButton}</RollButton>
                : featuredRelease
                  ? <RollButton href={featuredRelease.url} tone="orange">{copy.downloadFor(targetName(featuredRelease.target, locale))}</RollButton>
                  : featured === null
                    ? <button type="button" onClick={() => { void shareLink() }} className="group inline-flex items-center rounded-full bg-[#F26522] py-2 pl-5 pr-2 text-[13px] font-medium text-white transition-colors duration-300 hover:bg-[#e05a1a] sm:pl-6">
                      <span className="mr-2">{linkCopied ? copy.copied : copy.copyLink}</span>
                      <span className="grid h-7 w-7 place-items-center rounded-full bg-white text-[#F26522]"><ArrowRight size={14} className={`transition-transform duration-500 ${EASE} group-hover:-rotate-45`} /></span>
                    </button>
                    : <RollButton tone="orange">{heroLabel}</RollButton>}
              <span className="inline-flex w-fit items-center gap-2 rounded-[4px] bg-white px-3 py-2 text-[13px] font-medium shadow-[0_2px_8px_rgba(0,0,0,0.08)] sm:px-3.5">
                <span className={`h-2 w-2 rounded-full ${featuredRelease && !heroStale ? 'bg-[#F26522]' : 'bg-gray-300'}`} aria-hidden="true" />
                {featuredRelease && visitor !== 'mac-intel' ? `${featuredRelease.version}${heroStale ? '' : ` · ${copy.latest}`}` : iosVisitor ? copy.noIphone : copy.heroBadge}
                {heroUnavailable && <button type="button" onClick={androidVisitor ? retryAndroid : retryDesktop} className="ml-1 text-[12px] text-gray-500 underline underline-offset-2">{copy.retry}</button>}
              </span>
            </div>
            <nav className="mt-4 flex flex-wrap gap-3 sm:mt-5" aria-label={copy.sectionTwo.label} data-testid="platform-choice">
              {(mobileFirst ? ['mobile', 'desktop'] as const : ['desktop', 'mobile'] as const).map(group => (
                <RollButton key={group} href={`#${group}`} tone="white">{copy.choice[group]}</RollButton>
              ))}
            </nav>
            {visitor === 'mac-intel' && <p className="mt-4 max-w-[560px] text-[13px] leading-relaxed text-gray-600">{copy.intelMac}</p>}
            {heroLoading && <p className="mt-4 text-[13px] text-gray-500">{copy.loading}</p>}
          </div>
        </div>
      </section>

      <div id="mobile-menu" className={`fixed inset-0 z-50 md:hidden ${menu ? '' : 'pointer-events-none'}`} role="dialog" aria-modal="true" aria-label={copy.menu} aria-hidden={!menu}>
        <button type="button" tabIndex={menu ? 0 : -1} className={`absolute inset-0 bg-black/60 transition-opacity duration-500 ${menu ? 'opacity-100' : 'opacity-0'}`} aria-label={copy.close} onClick={() => { setMenu(false) }} />
        <div className={`absolute inset-x-0 bottom-0 mx-3 mb-3 rounded-2xl bg-white p-6 shadow-2xl transition-transform duration-500 [transition-timing-function:cubic-bezier(0.32,0.72,0,1)] ${menu ? 'translate-y-0' : 'translate-y-[calc(100%_+_12px)]'}`}>
          <p className="mb-4 flex items-center gap-2 text-[13px] text-gray-600"><Clock size={14} /> <BeijingClock copy={copy} /></p>
          <a className="block py-2 text-[28px] font-medium text-gray-900" href="#downloads" tabIndex={menu ? 0 : -1} onClick={() => { setMenu(false) }}>{copy.nav.downloads}</a>
          <a className="block py-2 text-[28px] font-medium text-gray-900" href="#install" tabIndex={menu ? 0 : -1} onClick={() => { setMenu(false) }}>{copy.nav.install}</a>
          {menu && <div className="mt-5" onClick={() => { setMenu(false) }}><RollButton href="#downloads" tone="ink">{copy.navCta}</RollButton></div>}
        </div>
      </div>

      <section className="overflow-hidden bg-white pb-12 pt-16 sm:pb-16 sm:pt-20 lg:pb-24 lg:pt-32">
        <div className="mx-auto w-full max-w-[1440px] px-5 sm:px-8 lg:px-12">
          <SectionMark number={copy.sectionOne.number} label={copy.sectionOne.label} />
          <h2 className="mb-12 max-w-[900px] text-[clamp(1.5rem,4vw,3.2rem)] font-medium leading-[1.12] tracking-[-0.02em] text-gray-900 sm:mb-16 lg:mb-24">
            {copy.sectionOneHeading[0]}<br className="hidden sm:block" />{copy.sectionOneHeading[1]}
          </h2>
          <div className="grid grid-cols-1 items-end gap-6 lg:grid-cols-[1fr_32%] lg:gap-8">
            <figure className="m-0">
              <img className="aspect-[16/10] w-full rounded-2xl border border-gray-200 bg-gray-100 object-cover object-top" src={`${PAGE_BASE}shots/script.png`} alt={copy.shotDetail} loading="lazy" />
              <figcaption className="mt-3 text-[12.5px] leading-relaxed text-gray-500">{copy.shotDetail}</figcaption>
            </figure>
            <div className="flex flex-col items-start gap-6">
              <p className="max-w-[520px] text-[15px] font-medium leading-[1.6] text-gray-900 sm:text-[17px]">{copy.sectionOneBody}</p>
              <RollButton href="#install" tone="orange">{copy.sectionOneButton}</RollButton>
              <figure className="m-0 w-full">
                <img className="aspect-[4/3] w-full rounded-2xl border border-gray-200 bg-gray-100 object-cover object-top" src={`${PAGE_BASE}shots/scripts.png`} alt={copy.shotList} loading="lazy" />
                <figcaption className="mt-3 text-[12.5px] leading-relaxed text-gray-500">{copy.shotList}</figcaption>
              </figure>
            </div>
          </div>
          <div className="mt-16 sm:mt-20 lg:mt-28">
            <p className="mb-6 text-[15px] font-medium text-gray-900 sm:mb-8 sm:text-[17px]">{copy.promoHeading}</p>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:gap-8">
              {PROMOS.map(promo => <PromoCard key={promo.version} promo={promo} copy={copy} />)}
            </div>
          </div>
        </div>
      </section>

      <section className="bg-[#F5F5F5] pt-16 pb-16 sm:pt-20 sm:pb-20 lg:pt-28 lg:pb-28" id="downloads">
        <div className="mx-auto w-full max-w-[1440px] px-5 sm:px-8 lg:px-12">
          <SectionMark number={copy.sectionTwo.number} label={copy.sectionTwo.label} dark />
          <h2 className="mb-6 max-w-[900px] text-[clamp(1.75rem,7vw,4.2rem)] font-medium leading-[1.08] tracking-[-0.03em] text-gray-900 sm:text-[clamp(2.5rem,5vw,4.2rem)]">{copy.sectionTwoHeading}</h2>
          <p className="mb-10 max-w-[620px] text-[14px] leading-relaxed text-gray-600 sm:mb-14">{copy.sectionTwoBody}</p>
          {(mobileFirst ? ['mobile', 'desktop'] as const : ['desktop', 'mobile'] as const).map((group, index) => {
            // The second block sits under a rule; a phone visitor sees the 手机端 block first.
            const placement = index === 0 ? '' : 'mt-12 border-t border-gray-200 pt-10 sm:mt-16 sm:pt-14'
            if (group === 'desktop') {
              return (
                <div key={group} data-testid="desktop-downloads" id="desktop" className={placement}>
                  <p className="mb-2 text-[15px] font-medium text-gray-900 sm:text-[17px]">{copy.desktopHeading}</p>
                  <p className="mb-5 max-w-[560px] text-[13px] leading-relaxed text-gray-600 sm:mb-7">{copy.desktopBody}</p>
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-2 sm:gap-6 lg:gap-7">
                    {desktopLoading && [0, 1].map(slot => (
                      <div key={slot} className="h-[280px] animate-pulse rounded-2xl border border-gray-200 bg-white" aria-hidden="true" />
                    ))}
                    {desktopFeed === null && (
                      <div className="rounded-2xl border border-gray-200 bg-white p-6 md:col-span-2 sm:p-7">
                        <p className="text-[14px] text-gray-700">{copy.noRelease}</p>
                        <button type="button" onClick={retryDesktop} className="mt-3 rounded-full bg-gray-900 px-4 py-1.5 text-[13px] font-medium text-white">{copy.retry}</button>
                      </div>
                    )}
                    {desktopFeed && desktopOrder.map((target) => {
                      const release = desktopReleases.find(entry => entry.target === target)
                      const unreadable = desktopFeed.unavailable?.includes(target) === true
                      return (
                        <DownloadCard key={target} target={target} release={release} copy={copy} language={locale}
                          featured={release !== undefined && target === mainTarget && visitor !== 'mac-intel'}
                          note={unreadable ? copy.noRelease : copy.notReleased(targetName(target, locale))}
                          {...unreadable ? { onRetry: retryDesktop } : {}} />
                      )
                    })}
                  </div>
                </div>
              )
            }
            const androidCard = androidLoading
              ? <div key="android" className="h-[280px] animate-pulse rounded-2xl border border-gray-200 bg-white" aria-hidden="true" />
              : androidRelease
                ? <DownloadCard key="android" target="android" release={androidRelease} copy={copy} language={locale} featured={androidVisitor} qr={!androidVisitor} />
                : (
                  <article key="android" className={`rounded-2xl border bg-white p-6 sm:p-7 ${androidUnavailable ? 'border-gray-200' : 'border-dashed border-gray-300'}`}>
                    <h3 className="mb-3 text-[17px] font-semibold text-gray-900">{targetName('android', locale)}</h3>
                    <p className="text-[13.5px] leading-relaxed text-gray-600" role="status">{androidUnavailable ? copy.androidUnavailable : copy.androidEmpty}</p>
                    {androidUnavailable && <button type="button" onClick={retryAndroid} className="mt-3 rounded-full bg-gray-900 px-4 py-1.5 text-[13px] font-medium text-white">{copy.retry}</button>}
                  </article>
                )
            // There is no iPhone app: the card says so and offers nothing to download, and an iPhone visitor sees it first.
            const iphoneCard = (
              <article key="iphone" className={`rounded-2xl border bg-white p-6 sm:p-7 ${iosVisitor ? 'border-gray-900 shadow-[0_10px_40px_rgba(0,0,0,0.08)]' : 'border-gray-200'}`}>
                <div className="mb-3 flex items-baseline justify-between gap-4">
                  <h3 className="text-[17px] font-semibold text-gray-900">{copy.iphoneTitle}</h3>
                  {iosVisitor && <span className="rounded-full bg-gray-900 px-2 py-0.5 text-[10px] font-medium text-white">{copy.yourSystem}</span>}
                </div>
                <p className="text-[13.5px] leading-relaxed text-gray-600">{copy.noIphone}</p>
              </article>
            )
            return (
              <div key={group} data-testid="android-downloads" id="mobile" className={placement}>
                <p className="mb-2 text-[15px] font-medium text-gray-900 sm:text-[17px]">{copy.androidHeading}</p>
                <p className="mb-5 max-w-[560px] text-[13px] leading-relaxed text-gray-600 sm:mb-7">{copy.androidBody}</p>
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2 sm:gap-6 lg:gap-7">
                  {iosVisitor ? [iphoneCard, androidCard] : [androidCard, iphoneCard]}
                </div>
              </div>
            )
          })}
          {(desktopFeed?.stale || androidFeed?.stale) && <p className="mt-4 text-[12px] text-gray-500">{copy.staleNote}</p>}
        </div>
      </section>

      <section className="bg-white pt-16 pb-16 sm:pt-20 sm:pb-20 lg:pt-28 lg:pb-24" id="install">
        <div className="mx-auto w-full max-w-[1440px] px-5 sm:px-8 lg:px-12">
          <SectionMark number={copy.sectionThree.number} label={copy.sectionThree.label} />
          <h2 className="mb-6 max-w-[900px] text-[clamp(1.5rem,4vw,3.2rem)] font-medium leading-[1.12] tracking-[-0.02em] text-gray-900">
            {copy.sectionThreeHeading[0]}<br className="hidden sm:block" />{copy.sectionThreeHeading[1]}
          </h2>
          <p className="mb-10 max-w-[640px] text-[14px] leading-relaxed text-gray-600 sm:mb-14">{copy.sectionThreeBody}</p>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 sm:gap-6 lg:gap-7">
            <InstallCard
              title={copy.macTitle}
              steps={copy.macSteps}
              copy={copy}
              command={copy.macCommand}
              verify={{ intro: copy.verifyMac, command: copy.verifyMacCommand }}
            />
            <InstallCard
              title={copy.winTitle}
              steps={copy.winSteps}
              copy={copy}
              note={copy.winNote}
              verify={{ intro: copy.verifyWin, command: copy.verifyWinCommand }}
            />
            <InstallCard title={copy.androidTitle} steps={copy.androidSteps} copy={copy} />
          </div>
          <p className="mt-8 max-w-[720px] text-[12.5px] leading-relaxed text-gray-500">{copy.verifyNote}</p>
        </div>
      </section>

      <footer className="bg-[#EFEFEF] px-5 py-10 sm:px-8 lg:px-12">
        <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-2 text-[12px] text-gray-500">
          <span>{copy.footerNote}</span>
          <span>{copy.updatePrefix} {formatDay(latestRelease) ?? copy.updatedUnknown}</span>
        </div>
      </footer>
    </div>
  )
}

/** Current Beijing time as `HH:MM`. */
function beijingClock(): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
}
