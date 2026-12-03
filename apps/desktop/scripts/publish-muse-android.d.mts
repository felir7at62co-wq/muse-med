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
 * Read the Android package, numeric version code and release name from aapt2's package line.
 * @param output The output of aapt2 dump badging.
 * @returns The package identity, or null if it is missing.
 */
export declare function apkIdentityOf(output: string): { applicationId: string; versionCode: number; versionName: string } | null

/**
 * Read the signed gateway origin from aapt2's application-level metadata.
 * @param output The output of aapt2 dump xmltree for AndroidManifest.xml.
 * @returns The gateway when it was declared exactly once on the application.
 */
export declare function apkGatewayOf(output: string): string | null
