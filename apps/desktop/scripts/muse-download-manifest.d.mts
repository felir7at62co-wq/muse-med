/** One platform's entry on the download page, written beside its update feed as `download.json`. */
export interface MuseDownloadManifest {
  readonly schemaVersion: 1
  readonly target: string
  readonly version: string
  readonly releasedAt: string | null
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly url: string
}

/** Installer facts verified against the public feed and the bytes downloaded from it. */
export interface MuseInstallerFacts {
  readonly version: string
  readonly releasedAt: string | null
  readonly name: string
  readonly size: number
  readonly sha256: string
  readonly url: string
}

/**
 * The installer the download page offers for one target: the DMG on macOS, the EXE on Windows.
 * @param target - Release target.
 * @param version - Product version.
 * @param publication - Update metadata with absolute URLs.
 * @param artifacts - Verified release payloads.
 * @returns Download manifest naming the verified bytes.
 */
export function downloadManifest(
  target: string,
  version: string,
  publication: { readonly files: readonly { readonly url: string; readonly size: number; readonly sha512: string }[]; readonly releaseDate?: string },
  artifacts: readonly { readonly filename: string; readonly key: string; readonly size: number; readonly sha256: string }[],
): MuseDownloadManifest

/**
 * The same entry, built from bytes read back from the public object store.
 * @param target - Release target.
 * @param facts - Installer facts verified against the feed and the downloaded bytes.
 * @returns Download manifest.
 */
export function downloadManifestFromBytes(target: string, facts: MuseInstallerFacts): MuseDownloadManifest

/**
 * Read one public feed and the installer it names, checking the downloaded bytes against the feed's SHA-512.
 * @param target - Platform to read: `mac-arm64` or `win-x64`.
 * @param request - Fetch implementation.
 * @returns Verified installer facts.
 */
export function readInstaller(target: string, request?: typeof fetch): Promise<MuseInstallerFacts>
