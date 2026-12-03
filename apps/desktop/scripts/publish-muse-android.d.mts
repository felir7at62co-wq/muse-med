import type { MuseDownloadManifest } from './muse-download-manifest.mjs'

/** Where the download page reads the Android manifest. */
export declare const ANDROID_FEED_KEY: string

/** The folder nginx serves as `<gateway>/downloads/android/`. */
export declare const ANDROID_DOWNLOAD_ROOT: string

/** The three files one Android release writes. */
export interface MuseAndroidPublishPlan {
  readonly apk: { readonly key: string; readonly size: number; readonly sha256: string; readonly contentType: string }
  readonly download: { readonly path: string; readonly url: string }
  readonly feed: { readonly key: string; readonly contents: string; readonly sha256: string; readonly contentType: string }
  readonly manifest: MuseDownloadManifest
}

/**
 * The three files one Android release writes.
 * @param facts The APK's verified version, release time, size and digest.
 * @returns The archived APK object, the APK's place on the gateway server and its public address, the manifest object and the manifest itself.
 */
export declare function androidPublishPlan(facts: { version: string; releasedAt: string; size: number; sha256: string }): MuseAndroidPublishPlan

/**
 * The command the server's login shell runs to receive one APK into the gateway's download folder.
 * @param apk The verified version, file name and size.
 * @returns One shell command line: `bash -c` with the install script in single quotes and plain-word arguments.
 */
export declare function gatewayInstallCommand(apk: { version: string; name: string; size: number }): string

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
