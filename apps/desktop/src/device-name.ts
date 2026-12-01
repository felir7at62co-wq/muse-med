/** Computer name a Desktop installation shows in its account's computer list. */
import { execFileSync } from 'node:child_process'
import { hostname } from 'node:os'
import { basename } from 'node:path'

/** Name length the account gateway accepts, in UTF-16 code units. */
const MAX_NAME_LENGTH = 80
const DEVELOPMENT_LABEL = ' · 开发版'
const CHECKOUT_SEPARATOR = ' · '

/** Platform facts and readers that name this installation. */
export interface DesktopDeviceNameSource {
  /** Node platform of this process. */
  readonly platform: NodeJS.Platform
  /** Reads the macOS computer name set in System Settings; called only on macOS. */
  readonly readComputerName: () => string
  /** Reads the operating-system host name. */
  readonly readHostname: () => string
  /** Source checkout of an unpackaged development build; absent for an installed application. */
  readonly developmentCheckout?: string
}

/**
 * Name this installation for the account's computer list.
 * macOS uses the computer name, because its host name is often `localhost`; other platforms use the host name.
 * A development build appends 「开发版」 and its checkout folder, so builds from several checkouts on one computer
 * stay apart. The result fits the gateway's 80-character limit and holds no control characters.
 * @param source - Platform, name readers and the optional development checkout.
 * @returns The name, or undefined when no usable name exists; the account plugin then uses its own fallback.
 */
export function desktopDeviceName(source: DesktopDeviceNameSource): string | undefined {
  const base = clean(read(source.platform === 'darwin' ? source.readComputerName : source.readHostname))
    ?? clean(read(source.readHostname))
  if (base === undefined) return undefined
  if (source.developmentCheckout === undefined) return clipName(base, MAX_NAME_LENGTH)
  const folder = clean(basename(source.developmentCheckout))
  const maxFolderLength = MAX_NAME_LENGTH - DEVELOPMENT_LABEL.length - CHECKOUT_SEPARATOR.length - 2
  const suffix = folder === undefined ? DEVELOPMENT_LABEL
    : `${DEVELOPMENT_LABEL}${CHECKOUT_SEPARATOR}${clipName(folder, maxFolderLength)}`
  return `${clipName(base, MAX_NAME_LENGTH - suffix.length)}${suffix}`
}

/**
 * Read this computer's name with the real platform readers.
 * @param developmentCheckout - Source checkout of an unpackaged build; omit for an installed application.
 * @returns The name for the computer list, or undefined when none is usable.
 */
export function readDesktopDeviceName(developmentCheckout?: string): string | undefined {
  return desktopDeviceName({
    platform: process.platform,
    readComputerName: () => execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }),
    readHostname: hostname,
    ...(developmentCheckout === undefined ? {} : { developmentCheckout }),
  })
}

function clipName(text: string, maxLength: number): string {
  return text.slice(0, maxLength).replace(/[\ud800-\udbff]$/u, '').trimEnd()
}

function read(reader: () => string): string | undefined {
  try { return reader() } catch (_error) { return undefined /* An unreadable name falls back to the next source. */ }
}

function clean(value: string | undefined): string | undefined {
  const text = value?.replace(/[\x00-\x1f\x7f]/gu, '').trim()
  return text === undefined || text === '' || text.toLowerCase() === 'localhost' ? undefined : text
}
