---
description: "Build and inspect the archived standalone Muse Skill market client."
kind: reference
---

# Muse Skill market website

English | [中文](README.zh.md)

## Summary

The [Muse account gateway](../../services/muse-accounts/README.md#skill-market-proxy) returns HTTP 404 for the market website and API. The archived client shares its catalog, package details and upload views with the [Desktop market UI](../../packages/client/ui-muse-market/README.md). The sections below describe the client and its former deployment contract.

## Table of Contents

- [Build and deployment](#build-and-deployment)
- [Packages and account access](#packages-and-account-access)
- [Verification](#verification)
- [Dev Note](#dev-note)

-----

<a id="build-and-deployment"></a>
## Build and deployment

With workspace dependencies installed, run `pnpm --filter @deepseek-ai/dsh-market-web run build` from the repository root. Vite writes the static files to `tmp/market-cloud-web/` with `/market/ui/` as the asset base. Building these files leaves the current gateway settings unchanged.

The former deployment served the same HTML at the following routes. The client chooses a page from the path and query string and supports browser history.

| Route | View |
|---|---|
| `/market/` | Public Skill discovery |
| `/market/manage` | Current account's publications and moderation |
| `/market/manage?view=upload` | Separate ZIP preview and upload page |

The former deployment cached hashed files under `/market/ui/assets/` indefinitely. It served HTML and `/market/ui/config.json` without caching, keeping configuration requests separate from the HTML fallback. The client expects separate routes for `/market/catalog.json`, `/market/downloads/`, `/api/market/v1/*` and `/api/muse.account`.

The public configuration supplies `limits.archiveBytes`, `limits.expandedBytes`, `limits.fileCount`, `requestTimeoutMs` and `metadataBytes`. Optional `limits.recordBytes` defaults to 4 MiB; optional `catalogLimit` defaults to 100 and cannot exceed 100. The configuration contains no credentials or private storage paths. Missing or invalid configuration presents a retry action. The [transport implementation](src/transport.ts) defines accepted bounds.

<a id="packages-and-account-access"></a>
## Packages and account access

The archived client omits login cookies on public catalog requests. Its private views, uploads, member downloads and moderation actions require a compatible same-origin account service. Account changes invalidate private results and prevent upload retries under a different account.

Selecting a ZIP only previews it locally. The preview validates the complete package and uses its saved character, or automatically assigns an unbound character with the same matcher as Desktop. Confirmation uploads those prepared bytes as a private draft. Retries retain the original file, account, team and request key. Submission for review and approval are separate actions; uploading never publishes automatically.

The client verifies each published package's byte count, digest and manifest before downloading it. For entries from `/market/catalog.json`, the client verifies the listed ZIP digest and converts a copy into a Muse package in the browser. The source ZIP and catalog stay intact. Downloading a file leaves installed Skills and default versions unchanged.

<a id="verification"></a>
## Verification

The [adapter tests](tests/api.spec.ts) cover same-origin requests, public configuration limits, account identity changes, archive validation, character binding and verified downloads. The shared UI's [browser tests](../../packages/client/ui-muse-market/tests/browser.client.spec.tsx) cover independent catalog failures, progressive loading, private visibility and retained upload attempts. These checks do not replace production login, publication or model-run acceptance.

<a id="dev-note"></a>
## Dev Note

The current website uses the shared Chinese dictionary. Its theme control supports light and dark presentation. This application does not start a local Host or maintain a second installation inventory.
