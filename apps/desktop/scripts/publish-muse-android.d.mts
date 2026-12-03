import type { MuseDownloadManifest } from './muse-download-manifest.mjs'

/** Where the download page reads the Android manifest. */
export declare const ANDROID_FEED_KEY: string

/** The two objects one Android release writes. */
export interface MuseAndroidPublishPlan {
  readonly apk: { readonly key: string; readonly size: number; readonly sha256: string; readonly contentType: string }
  readonly feed: { readonly key: string; readonly contents: string; readonly sha256: string; readonly contentType: string }
  readonly manifest: MuseDownloadManifest
}

/**
 * The two objects one Android release writes.
 * @param facts The APK's verified version, release time, size and digest.
 * @returns The APK object, the manifest object and the manifest itself.
 */
export declare function androidPublishPlan(facts: { version: string; releasedAt: string; size: number; sha256: string }): MuseAndroidPublishPlan

/**
 * The signing certificate digests `apksigner verify --print-certs` reports.
 * @param output The tool's standard output.
 * @returns The distinct lowercase hex SHA-256 digests: one per signing certificate, however many signature schemes name it.
 */
export declare function certificateDigests(output: string): string[]

/**
 * The version name `aapt2 dump badging` reports.
 * @param output The tool's standard output.
 * @returns The version name, or null when the output names none.
 */
export declare function versionNameOf(output: string): string | null
