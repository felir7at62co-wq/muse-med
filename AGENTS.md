# AGENTS.md

Read [architecture](docs/architecture.md) before changing `packages/`; follow [docs/AGENTS.md](docs/AGENTS.md) for documentation.

## Pre-stable APIs and released Session data

Update every API consumer. Never move, overwrite, or delete committed Session generations; predecessors imply no fallback or downgrade support. SQLite `SCHEMA_VERSION` is monotonic. Acknowledge persistence-type changes and record perceptible breaks in an upgrade guide; read [Session and public APIs](.agents/instructions/project-reference.md#session-and-public-apis) before changing them.

## Repository layout

Use the [package map](packages/README.md). Experimental status is independent of optional delivery; nonexperimental packages need product use or an explicit [classification](scripts/product-package-policy.ts).

## Commands

[package.json](package.json) owns commands, [development](docs/development.md) owns setup/build workflow, and [testing](docs/testing.md) owns test tiers. Only `dsh` profiles launch supported Node apps; no package-bin, demo, or SDK argv bypass ([launch rule](docs/architecture.md#application-launch)).

### Host sandbox failures

Read [Tests and local checks](.agents/instructions/project-reference.md#tests-and-local-checks): escalate unchanged only for demonstrated host-sandbox failures; never bypass a test failure or product sandbox.

### Run relevant checks locally

Check the affected behavior on the current candidate. For TypeScript changes run `build:check` against up-to-date `build:artifacts` output, or run `build`. Documentation-only work uses the applicable documentation checks. Read-only questions need no build. Keep required artifact, keyless snapshot, provider and SDK evidence under [Tests and local checks](.agents/instructions/project-reference.md#tests-and-local-checks). Reuse valid results. Leave exhaustive checks to CI unless requested, diagnosing CI or covering an irreducibly repository-wide change. Before pushing, follow [dsh-pre-push-checks](.agents/skills/dsh-pre-push-checks/SKILL.md).

## Secrets / .env

Never commit credentials. Running a real provider requires authorization for the request and its cost. Tests and demos may read root `.env`. Key policy and safe configuration syntax are in [Tests and local checks](.agents/instructions/project-reference.md#tests-and-local-checks). Read [Windows signing](apps/desktop/windows-signing/README.md) before packaging/signing.

## Conventions

- Registrations are effects; dispose them through `ctx.effect()` / `ctx.on()`. Waterfalls delegate with `next()`.
- Model-visible input must be reconstructable from logged Session events. Preserve safe readers and the source/artifact distinction.
- TypeScript is strict: explain remaining `any`, add no `as unknown` or `<unknown>` assertions, and use structured `HarnessError` failures.
- Product UI copy is locale-owned. Docs accompany code; paired docs and canonical generators remain authoritative.

Read only the matching required sections before changing that subject:

| Change | Required detail |
| --- | --- |
| Package, runtime, configuration, type or build code | [Runtime and package code](.agents/instructions/project-reference.md#runtime-and-package-code) |
| Session, public API, loop, SDK or persistence | [Session and public APIs](.agents/instructions/project-reference.md#session-and-public-apis) |
| Failure, lifecycle, cancellation or resource ownership | [Failures and resource lifetimes](.agents/instructions/project-reference.md#failures-and-resource-lifetimes) |
| Tests, GUI/browser checks or provider examples | [Tests and local checks](.agents/instructions/project-reference.md#tests-and-local-checks) |
| Prose, JSDoc, UI copy, generated docs or Agent Notes | [Docs and types](.agents/instructions/project-reference.md#docs-and-types) |
| PR/history, official artwork, vendoring or instruction edits | [Contribution and vendoring](.agents/instructions/project-reference.md#contribution-and-vendoring) |

## Defensive patterns

Before changing packages, remote services, client state, conversation/Session behavior, lifecycle, concurrency, subprocess or teardown, read the matching [defensive patterns](docs/defensive-patterns/README.md). [Package rules](packages/AGENTS.md) and more-specific instructions still apply.

## Type safety and documentation

Document every module/export and non-obvious behavior; function exports need `@param`/`@returns`. Keep public docs at their declaring service/protocol. Follow [Docs and types](.agents/instructions/project-reference.md#docs-and-types), including executable gate enforcement and invalid-case coverage. Only explicit user invocation runs `dsh-translate-docs`.

## Editing these instructions

Keep `CLAUDE.md` symlinks; edit their `AGENTS.md` targets. Preserve requirements and conditional links; follow [instruction maintenance](.agents/instructions/project-reference.md#contribution-and-vendoring).

## Vendoring policy

Pinned copies follow [vendor/README.md](vendor/README.md); reapply or retire logged local changes and rerun `pnpm run test && pnpm run build`.
