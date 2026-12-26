# Project rule reference

Read only the sections selected by the change triggers in [AGENTS.md](../../AGENTS.md#conventions). These details supplement the standing rules; a conditional link does not make its requirements optional. Command inventories belong to [package.json](../../package.json), [development](../../docs/development.md), and the [package map](../../packages/README.md).

## Runtime and package code

- Packages use `@deepseek-ai/dsh-<name>`; vendor is [rescoped](../../docs/rescope.md) and `private: true`. Harness packages declare `@deepseek-ai/cordis` in `peerDependencies`/`devDependencies`. Workspace dependency sections use DSH `workspace:*`, vendor/native `workspace:~` ([rules](../notes/implemented/process/2026-08-10-npm-release-sequences.md)).

- ESM everywhere (`"type": "module"`). Use package names across packages and `.ts` in local relative imports. Config subprocesses run built `lib/` under plain Node; source regressions use their declared launcher ([testing policy](../../docs/testing.md#test-subprocess-launch-modes)). The `dsh` CLI source launch runs through tsx's ESM-only hook (`node --import tsx/esm`); modules it reaches must stay ESM (no CJS-only exports) ([source-launch contract](../notes/implemented/architecture/2026-07-29-dsh-source-launch-tsx-esm.md)). Raw/Web `cordis.yml` bare plugins must appear in their resolver manifest's `dependencies`; `verify-cordis-config` enforces it.

- **Registrations are effects**: every contribution goes through `ctx.effect()` / `ctx.on()`; a registry's `register()` returns the disposer, directly or through its documented registration handle.

- **Switch on discriminant tags.** Closed unions end in `assertNever`; merge-extensible unions fall through a documented default.

- **Waterfall listeners MUST call `next()`** to delegate; returning without it short-circuits the chain ([semantics](../../docs/cordis-primer.md#cordis-waterfall-semantics)).

- **Plugins, not loop changes**: new behavior goes on documented extension points; changing `agent-loop` requires updating docs/architecture.md.

- **A capability seam comprises Service Definition / Service Provider / Consumer roles.** It is complete, never one role; split only when roles evolve independently ([glossary](../../docs/glossary.md#capability-seam)).

- **Prefer maintained dependencies over hand-rolling** when they genuinely delete owned code and tests ([policy](../notes/implemented/process/2026-07-26-dependencies-over-hand-rolling.md)).

- **Explicit > implicit at package boundaries**: defaulting is an explicit `resolve(request): Spec` step in the owning implementation, never a hidden `?? default` inside `run()` (the `dsh-shell` request/spec split is the template).

- **No hardcoded tunables in plugins**: deployment-varying choices are validated `Config` fields changeable from cordis.yml; a `DEFAULT_*` constant or test hook is not configurability. Protocol constants, external specs, and security invariants stay fixed.

- **Misconfiguration fails loud** at load when self-contained, otherwise at the earliest resolvable point; never silently skip a missing referent.

- **Opaque cross-boundary ids are branded** (`Branded<B>` from `dsh-brand`), never bare `string`.

- **Trust TypeScript at typed same-process boundaries.** Do not add runtime validation, fallback behavior, or hostile-input tests solely for values the static interface requires; validate at parser/config, queued, model/tool JSON, durable/file, worker, process, and wire boundaries.

- **No new assertions to `unknown`** (`as unknown` or `<unknown>`). Preserve or reduce the exact legacy baseline; use typed values or validation for replacements ([rule](../notes/implemented/process/2026-09-19-no-unknown-casts.md)).

- **Source plane vs artifact plane, never mixed.** Static gates and tests resolve workspace imports through tsconfig `paths` to `src` and pass on a clean tree; gates consuming built `lib/` declare that dependency ([layout](../../docs/development.md#typescript-project-layout)).

- **Keep compiler faces explicit.** A package with both Host and Client programs exposes face-specific leaf configs and a solution-only root; repo-wide programs seed a face config, never the root solution ([layout](../../docs/development.md#typescript-project-layout)).

- **Prefer symmetry for parallel values**; unexplained asymmetry usually signals a missed extraction.

- **Design each tool's UI presentation up front.** Host presenters stay pure; Web cards derive from raw events and persisted result metadata ([cookbook](../../docs/cookbook/adding-a-tool.md)).


## Session and public APIs

Public APIs are pre-stable; update every consumer. Follow [version/status](../../docs/session-format-status.md) and [type acknowledgements](../../docs/cookbook/reviewing-persistence-type-changes.md). [Adjacent migration](../notes/implemented/architecture/2026-08-31-released-session-format-migrations.md) may add a version-named successor but never move, overwrite, or delete committed generations; predecessors imply neither fallback nor downgrade support. SQLite uses monotonic `SCHEMA_VERSION`.

Acknowledge [declared persistence-type changes](../../docs/cookbook/reviewing-persistence-type-changes.md).

Record each externally perceptible breaking change immediately in an [upgrade guide](../skills/dsh-create-upgrade-guide/SKILL.md).

- **Typed events use declaration merging** and merge-extensible maps. Event JSDoc needs `@mode` and payload `@param`. Public service methods document parameters and non-void returns. `SessionEventMap` members are required-on-read unless the envelope carries `ignorable: true`. Bump `SESSION_FORMAT_VERSION` only when existing discriminators cannot prevent unsafe interpretation; same-version changes require safe reader behavior ([review](../notes/implemented/process/2026-10-08-session-reader-compatibility-review.md)).

- **Model-visible ⟺ logged**: anything that reaches a model request must be reconstructable from the session log; a new model-visible input requires a session event.

- **Session projections:** follow [dsh-session-projection](../skills/dsh-session-projection/SKILL.md) when creating, extending, or reviewing one, or migrating a fold helper to one.

- **Both SDKs project the loop.** Agent-loop, session-lifecycle, and `SessionEventMap` changes update the TypeScript and Python SDK expected outputs in the same PR; `pnpm run test` covers neither ([surfaces](../../docs/testing.md#when-a-snapshot-test-is-required)).


## Failures and resource lifetimes

- **Error handling:** use typed, structured failures and localized, actionable reports. Coded errors and expected tool failures use `HarnessError`. Define handling ownership, containment, and failure guarantees; stop dependent work and visibly report untrusted state or unknown outcomes. Follow [dsh-error-handling](../skills/dsh-error-handling/SKILL.md).

- **An empty `catch` names the error** and why; keep its `try` to one statement.


## Tests and local checks

- Use `pnpm run check:windows-wine` only when diagnosing a known Windows failure; CI owns this signal.

For an authorized, repeatable check blocked by the host sandbox, escalate the unchanged command only as narrowly as needed. Verify the host restriction on credentials, network, IPC, watching or nested `sandbox-exec` first. A provider refusal, uncertain side effect, failing assertion or product sandbox restriction never justifies that retry.

Before pushing, follow [dsh-pre-push-checks](../skills/dsh-pre-push-checks/SKILL.md); report only commands run. After `gh stack sync`, validate immediately; do not merge before checks pass.

- Select focused behavior tests, model or user output snapshots, `doc-sync` for documentation, built smokes for published paths and authorized real-API e2e for providers. Recheck the actual version and affected behavior before reusing evidence. A successful command with no matching tests or skipped required cases leaves those cases unverified. Report missing evidence, failures and blockers separately.

- Never default to the full suite or repeat a passing check for commit or push. CI owns exhaustive coverage and the platform matrix; rehearse all locally only by explicit request, for CI diagnosis, or for an irreducibly repository-wide change.

- `test:coverage`, not `test`, is the CI coverage gate ([why](../../docs/testing.md)).

- For TypeScript work, run `build:check` after the latest `build:artifacts`, or run `build` ([layout](../../docs/development.md#typescript-project-layout)). Refresh stale package declarations first. Changes to manifests, exports, build configuration or shipped artifacts still require the [relevant build and smoke checks](../skills/dsh-pre-push-checks/SKILL.md#select-relevant-evidence), regardless of file extension.

- **Web browser automation and GIF recording:** launch with `pnpm dsh web --patch apps/web/tests/pin-browse-picker.overlay.yml` to use the [in-page directory picker](../../apps/web/tests/pin-browse-picker.overlay.yml); omit this override only when testing native picker behavior explicitly.

A configured key does not authorize a request. Keep offline tests isolated from live credentials. When an authorized request has an unknown outcome, check its existing receipt before considering any resubmission. Never retry paid requests or authorization and rate-limit failures automatically. Real-API tests/demos read `DEEPSEEK_API_KEY`, optional `DEEPSEEK_BASE_URL`, and root `.env`. cordis.yml allows `!!js` (never `!js`) under plugin `config` and entry `disabled`; other metadata stays literal, so conditional composition also uses overlays ([primer](../../docs/cordis-primer.md#loader-configuration)). Never commit credentials. CI e2e skips without a key; [testing.md](../../docs/testing.md) owns key policy.

- **Tests describe behavior, not correctness.** Change obsolete behavior with its tests; explain why in the PR.

- **Testing policy** — [docs/testing.md](../../docs/testing.md). Every non-trivial model- or product-user-visible change updates a keyless recorded-session snapshot; [snapshot ownership](../../snapshots/AGENTS.md) reserves the top-level tree for session-driven cases and keeps other expected output owner-local. Fixtures replay on macOS/Linux; fix fixtures, not normalizers.

- **Plan unit, e2e, and snapshot coverage** for capability seams, lifecycle paths, and transcript output; include missing snapshot-harness support in the same change.


## Docs and types

- **Keep comments local.** Do not restate code, expand unrelated comments, or explain distant behavior without local need ([rationale](../skills/dsh-prose-standard/SKILL.md)).

- **Ban `prove` + `nance`** ([rule](../notes/implemented/process/2026-08-26-ban-ambiguous-origin-label.md)).

- **Create Agent Notes only for durable decision rationale;** mechanical/local edits are exempt, including local UI changes ([scope](../notes/README.md#when-to-write-one)). Archived notes are frozen: never edit or treat them as current authority ([archive policy](../notes/README.md#archiving-and-deletion)).

- **Client UI copy is locale-owned.** Route product text through typed dictionaries and `t` or localized primitive props; `verify-client-ui-i18n` rejects hardcoded copy ([decision](../notes/implemented/architecture/2026-08-23-locale-owned-client-ui-copy.md)). English copy, including plugin titles, uses sentence case ([rule](../skills/dsh-prose-standard/SKILL.md#required-coverage-by-prose-location)).

- **UI changes:** use [dsh-client-ui-ux](../skills/dsh-client-ui-ux/SKILL.md) as the design and review entry point; load its references only as needed.

- Files end with exactly one trailing newline; `git diff --cached --check` (pre-commit) gates it.

Everything compiles under `strict: true` with `noImplicitAny`; every remaining `any` explains why narrowing is infeasible. Every module and export has concise JSDoc for its non-obvious contract; function-like exports include `@param`/`@returns`, as enforced by `verify-export-jsdoc`. Heritage-declared members, plugin-protocol slots, and constructors keep their docs at the declaring Service Definition, protocol, or class.

Comments and docs state complete contracts and context, not reasoning transcripts. Use direct, concrete terms. Do not use metaphors. Before writing `contract`, `boundary`, or `shape`, ask whether a more exact term names the subject: write `response fields`, `JSON validation`, or `ESM exports` instead of `response shape`, `validation boundary`, or `module shape`. Keep `contract` for preconditions, postconditions, invariants, compatibility promises, and other obligations that callers, callees, implementers, providers, producers, or consumers rely on. Keep a literal process, wire, security, transaction, or lifecycle boundary. Do not narrate control flow or tests, preserve review history, or restate code. Keep behavior, failure, timing, ownership, and safe-use facts; link the rationale. Use [dsh-prose-standard](../skills/dsh-prose-standard/SKILL.md) for decisions. Wire mechanically checkable invariants into an executed top-level gate and prove each changed acceptance path rejects an invalid case. Use narrow, justified exceptions instead of disabling a rule globally.

Docs accompany every code change: update affected README and JSDoc contracts together. Routine bilingual work follows [docs/AGENTS.md](../../docs/AGENTS.md); only explicit user invocation may run `dsh-translate-docs`. Current-state prose, one physical line per paragraph, one home per fact, and word budgets live there.


## Contribution and vendoring

- **Official plugin artwork:** use [dsh-official-plugin-artwork](../skills/dsh-official-plugin-artwork/SKILL.md) for official and official experimental plugin icons; obtain designer approval before landing new glyphs.

- **Choose PR history deliberately.** Split independent changes and fix the introducing PR before propagation. Standalone/stack branches may merge-forward or rebase. Rewrites use `--force-with-lease`, abort on remote movement, never raw `--force`; preserve an in-progress merge-forward checkpoint before taking a newer base ([rationale](../notes/implemented/process/2026-08-02-native-github-stacks-and-optional-rebases.md)).

- **Labels:** one PR `kind/*`, all material `area/*`, and native Issue Type ([taxonomy](../notes/implemented/process/2026-08-08-unified-github-label-taxonomy.md)).

- **PR descriptions:** write and update every PR description with [dsh-pr-description](../skills/dsh-pr-description/SKILL.md).

- TODO markers: `FIXME`/`TODO`/`XXX` by urgency ([semantics](../../docs/development.md)).

`CLAUDE.md` symlinks `AGENTS.md` at root and `packages/`; edit the real file. Keep each rule self-contained while linking high-level docs. Condense when clarity survives; raise a `verify-doc-budgets` ceiling when the required content genuinely needs more space.

`vendor/` packages are pinned source copies (manifest with upstream SHAs in [vendor/README.md](../../vendor/README.md)). Update via the sync procedure there; re-apply or retire the logged local modifications; rerun `pnpm run test && pnpm run build`.
