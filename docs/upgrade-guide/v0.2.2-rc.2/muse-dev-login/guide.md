---
kind: upgrade-guide
description: Muse Dev fixes the account gateway and uses development-specific storage overrides.
---

# Muse Dev gateway and storage

English | [中文](guide.zh.md)

## Change

The supported Muse Dev launcher uses the development Muse gateway instead of an inherited `MUSE_BASE_URL` or test-origin variable. Isolated tests can inject a loopback origin into their Host fixture. Packaged Muse retains its existing gateway selection.

Muse Dev no longer inherits `MUSE_HOME`, `DSH_HOME`, or `DSH_DESKTOP_USER_DATA_DIR` as its storage locations. Existing data at those paths is not moved or deleted.

## Migration

1. For a separate development home or browser-data directory, set `DSH_DESKTOP_DEV_HOME` or `DSH_DESKTOP_DEV_USER_DATA_DIR` before starting Muse Dev. Select directories distinct from the installed product's data.
2. For an isolated offline gateway test, inject its loopback origin into a test Host configuration, as in `apps/desktop/tests/muse-dev-host.built.e2e.ts`. The normal Dev launcher always uses the development gateway.
3. Sign in on the development website and confirm the device code. The website determines which sign-in methods are available; no password is entered in the desktop client.
