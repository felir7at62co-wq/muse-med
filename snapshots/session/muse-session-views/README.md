# Packaged Session views

English | [中文](README.zh.md)

This keyless replay checks that the desktop keeps `ask_user_question` resident and leaves `show_view` out of both the resident tools and search exclusions. Only the isolated Headless profile adds `show_view` to both lists to replay the recorded cards through the packaged Deep View plugin and its authenticated HTTP reply route.

The replay requires the unpacked package from the community build pipeline. `pnpm run test:snapshot:built` prepares it under `.artifacts/snapshot-deep-view/package`. Set `MUSE_MAIN_DEEP_VIEW_PACKAGE` to use another unpacked package. The Headless harness installs the package in its isolated profile. The native Loader checks its manifest and Host compatibility. A missing artifact fails the replay. The test leaves third-party source and compatibility exemptions unchanged.

Build the Host and the reviewed plugin, then unpack its archive before replay. Run these commands from the repository root:

```sh
pnpm run build
node scripts/prepare-deep-view-snapshot.mjs
DSH_EXAMPLE_MODE=lib node node_modules/vitest/vitest.mjs run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t muse-session-views
```

The unpacked directory must remain beneath the repository so its declared Host peers resolve through the workspace installation. The source launcher can consume this reviewed JavaScript package too, but this scene does not provide a zero-build fallback to retained source. Refresh writes the current output oracle without changing the committed canonical recording.
