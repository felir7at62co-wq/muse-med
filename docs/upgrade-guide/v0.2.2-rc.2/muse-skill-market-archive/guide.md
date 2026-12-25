---
kind: upgrade-guide
description: "Desktop and the account gateway retire the Skill market pages while installed Skills and Session bindings remain available."
---

# Muse Skill market archive

English | [中文](guide.zh.md)

## Change

Muse Desktop previously opened the Skill market from Settings. Desktop no longer registers the `muse-market` and `muse-market-creator` panels, their navigation, upload and review actions, or the `muse-market-cloud` service. Older patches that register the same plugins under different IDs cannot reopen the market.

Desktop retains local Skill packages, activation defaults and each Session’s recorded releases. Archiving these entries leaves cloud publications and personal Skill directories untouched. The native Skill catalog still provides company methods.

The standalone site, the account service’s embedded market pages and its dedicated catalog profile are no longer shipped. The account gateway continues to return 404 for `/market` and the market API. Account profiles and the company Skill catalog remain available. Custom Web profiles can still load the optional client plugin.

## Migration

1. Keep the existing `muse-market` directory and Session logs in the Harness home. No reinstallation is required.
2. If a Desktop integration opens `muse-market` or `muse-market-creator` or calls `museMarketCloud`, stop using those targets. Keep the local `muse-market` and `muse-market-activation` plugin rows.
3. Check that Settings has no Skill market link. Reopen a Session with an active Skill and confirm it loads the recorded version from its installed package.
4. Remove builds of `apps/market-web` and references to `services/muse-accounts/market-profile`. Keep the catalog data. Independently operated catalogs need their own profile and compatible gateway.
5. In custom Web integrations, use the plugin’s `./client` entry. Remove deep imports of `src/client/browser.tsx`, `MarketBrowserUpload.tsx` and `market-browser-actions.ts`. Drop `MarketLayout.carrier`, `MarketGuide.web`, `MarketPublications.downloadLabel` and the old `browser*`, `guideWeb*`, `webUpload*` and `selectedFile` market keys. Verify that the plugin opens once and installed releases still load.
