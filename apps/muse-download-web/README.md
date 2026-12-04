---
description: "Build the public Muse desktop download page that the console serves under /console/download."
kind: reference
---

# Muse download page

English | [中文](README.zh.md)

## Summary

One screen about the Muse installers: what Muse is, which installer fits the visitor's machine (the 桌面端 block for Mac and Windows, each with its own version, file name, size and SHA-256, and the 手机端 block for the Android app with a code a computer visitor scans), and how to open an unsigned build on macOS and Windows or install the APK on Android. When the release feed has no Android entry the phone block says the app has not been released instead of showing an empty card or a dead link. Under the main download button for the visitor's machine, the first screen offers the 桌面端 and 手机端 blocks side by side as links to each block; on a phone, both the links and the download section put the phone block first. When Mac or Windows has no entry, its card stays and says it has not been released or cannot be read, without a download button. The page carries no version, size or digest of its own; it reads what the release publish step wrote beside each update feed, so a new release changes the page without a new build.

The console serves the built files at `/console/download` and answers `/console/download/data.json` from the public object store. Nothing here is installed or run by Muse.

## Contents

- [Build](#build)
- [Data](#data)
- [Rendering and fallbacks](#rendering-and-fallbacks)
- [Tests](#tests)

-----

<a id="build"></a>
## Build

```sh
pnpm --filter @deepseek-ai/dsh-muse-download-web run build
```

Vite writes the static files to `tmp/muse-download-web/` with asset base `/console/download/`. The console reads its release directory from `MUSE_CONSOLE_DOWNLOAD_ROOT`; the release step copies the build there before the console restarts. This workspace application publishes nothing to npm (`files: []`, `private: true`).

<a id="data"></a>
## Data

`src/manifest.ts` validates the answer of `/console/download/data.json`:

```json
{ "releases": { "win-x64": { "schemaVersion": 1, "target": "win-x64", "version": "1.3.3", "releasedAt": "2026-11-25T10:03:26.746Z" } }, "stale": false, "readAt": "2026-11-29T00:00:00.000Z" }
```

A release entry also names `name`, `size`, `sha256` and an https `url`. The console builds it from `releases/feeds/<target>/download.json` in the public object store, which the release publish step writes; `apps/desktop/scripts/publish-muse-download-manifest.mjs` backfills releases published before that file existed. When the object store cannot be read the console answers its last copy with `"stale": true`; when it has never read one, the page still opens and each platform card says the data is unavailable, with a retry button.

<a id="rendering-and-fallbacks"></a>
## Rendering and fallbacks

- The hero's animation uses `shaders` (MIT), which needs WebGPU. A still gradient sits under it, and machines without WebGPU, with `prefers-reduced-motion: reduce`, or with a failed chunk load keep that gradient. The hero fills the screen only when it starts the animation; over the gradient it is as tall as its content. Telemetry is disabled.
- Platform detection reads `navigator.userAgent`, `navigator.platform` and `navigator.userAgentData.architecture`. An Intel Mac is told that only the Apple-silicon installer exists; an Android phone's main button downloads the Android app; an iPhone or unknown system sees a copy-the-link button, an iPhone sees a "no iPhone app yet" badge, and the phone block lists the iPhone card first, which says only that there is no iPhone app yet and offers no download. On an Android phone or iPhone the hero's eyebrow and headline drop the desktop wording.
- `src/locales.ts` owns every string in Chinese and English. The page renders English when `document.documentElement.lang` starts with `en` or the address asks `?lang=en`, and Chinese otherwise.
- Each download card shows the version, file name, size and SHA-256; the checksum folds open and carries a copy button.
- The page is public: the console answers it without signing in and marks it `noindex`. Installer and promotional video addresses point at the public object store; everything else is served from the console's own origin.
- `src/promos.ts` lists the promotional videos. Each card shows its poster from `public/shots/promo-<version>.jpg` and loads nothing until the visitor presses play; the video then plays with sound and the browser's controls from `site/promo/muse-<version>.mp4` in the public object store. A video the store cannot serve puts the poster back with a note. Videos never ship in the build or in git: `apps/desktop/scripts/publish-muse-promo-videos.mjs` uploads them (keys from the environment only, `--dry-run`, no overwrite without `--replace`, read back and compared by SHA-256), and the console's download-page policy allows media from that store.

<a id="tests"></a>
## Tests

```sh
pnpm --filter @deepseek-ai/dsh-muse-download-web test
```

The script runs the repository's Vitest configuration on `tests/` only, so the compiled copies that `tsc` writes to `lib/types/tests/` are never collected. The tests cover manifest validation, platform selection, byte and day formatting, and the page's data states with a stubbed fetch.
