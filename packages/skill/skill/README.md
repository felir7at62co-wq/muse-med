---
description: "The skill provider registry for users and maintainers choosing, configuring, or debugging how skills from any source are merged, resolved, and loaded."
kind: "package-reference"
---

# @deepseek-ai/dsh-skill

English | [中文](README.zh.md)

## Summary

Use this package to give agents and users one catalog of reusable, task-specific instructions collected from local directories, embedded plugin data, or remote services. It resolves duplicate names predictably, validates entries, tolerates unavailable sources without discarding usable results, and loads the selected skill's full instructions on demand. Mount it when a composition needs skills from multiple or non-filesystem sources; pair it with `dsh-skill-filesystem` for local discovery and `dsh-tool-skill` for model access, because it includes no skill content itself.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the plugin to give a composition one skill registry. Skill sources (providers) and consumers (the model-facing catalog and loader, or your own code) all talk to `ctx.skills`; the registry merges everything any provider reports, so one lookup sees skills from every source.

The browser-safe `./name` entry exports `isSkillName` using the same implementation re-exported by the package root. JSON parsers can validate invocation names without loading the Cordis registry or its providers.

### When to choose it

Use `dsh-skill` when agents should load skills from more than one source through one interface, or when the source of skills is not the local filesystem. Avoid it when a composition needs no skill loading at all — the plugin adds a service and a per-lookup discovery cost. The shipped local provider (`dsh-skill-filesystem`) and the model-facing consumer (`dsh-tool-skill`) are separate packages; mount them alongside when the deployment wants local skills and model access.

### Mount and configure

Load the plugin like any Cordis plugin. The only configuration limits how many completed provider catalogs are kept in memory; everything else is provider behavior.

```yaml
- name: '@deepseek-ai/dsh-skill'
```

| Field | Default | Meaning |
|---|---|---|
| `collectCacheMaxEntries` | `128` | Completed cwd/provider catalogs kept in memory |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-skill) is the exhaustive source for every accepted field.

### What the registry gives you

- **One merged catalog.** A consumer asks for the current catalog of a workspace and receives every winning skill summary from every provider, sorted by name — no provider-specific ordering or deduplication to do.
- **On-demand loading.** The registry requests the winning candidate’s full instructions and verifies the name, provider and source before returning them.
- **Embedded skills.** Plugins register an in-memory skill with `ctx.skills.register(...)`; the registry fills in a default invocation policy and the `runtime` provider label. Same-name runtime registrations in one layer are first-wins with a warning.
- **Provider registration.** A provider contributes its catalog with `ctx.skills.registerProvider(...)`; registration is synchronous, and the returned disposer removes the provider. `runtime` is a reserved provider name.
- **Task-aware providers.** For a live Agent, use `ctx.bail(agentCarrier(agent), 'skills/task-boundary', { scope: agent, id: agent.id })` to ask the visible [skill loader](../tool-skill/README.md#recover-a-task-skill) which task owns a lookup. An absent answer gives the provider no task identity. Pass `provider` to request the names currently selected from that provider and the loader’s activation limit. Providers still check permission on every read.

For a preset's built-in instructions, pass `source: 'bundled'` and `bundledFallback: true` to `ctx.skills.register(...)`. This registers the skill at rank 600. A same-name entry with a lower rank number takes precedence even in an ancestor scope. At equal rank the nearer scope wins. The fallback stays in its preset and retains its runtime provider identity.

An invocation policy on every skill decides which surfaces may advertise and load it: `modelInvocable` for model-facing tools and catalogs, `userInvocable` for human-facing commands. The registry keeps all four combinations, so one discovery result can serve both surfaces without conflating their catalogs.

| Policy | Model | User |
|---|---|---|
| `{ modelInvocable: true, userInvocable: true }` | included | included |
| `{ modelInvocable: true, userInvocable: false }` | included | excluded |
| `{ modelInvocable: false, userInvocable: true }` | excluded | included |
| `{ modelInvocable: false, userInvocable: false }` | excluded | excluded |

### Observable success and failures

A skill that any provider reports appears in the merged catalog, and loading it by its exact kebab-case name returns the body; an invalid name returns no skill rather than throwing. A provider that fails discovery is logged and skipped, and the observation is reported incomplete so consumers can distinguish failed discovery from confirmed absence; an explicit incomplete observation still contributes its candidates. A malformed candidate fails fast — the registry validates names, descriptions, invocation booleans, and provider ownership before caching or returning anything.

Skill summaries retain the winning provider’s optional instruction-file `path` for discovery consumers that offer file previews. Listing still reads no skill body, and model-facing catalogs continue to select only their owned routing fields.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the registry merges, caches, and invalidates provider catalogs; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design concept

The package is built on one separation: the registry owns merging, winning resolution, and validation, while providers own where skills come from. A provider is a borrowed same-process object with a `list()` that returns candidates and a `get()` that loads a body; the registry never inspects skill content beyond validating its semantic fields.

The registry places host rows and repository plugins in the global layer. A plugin mounted by an agent preset's standing composition registers in that preset's layer. A read merges the global layer with the viewing scope's chain. The nearest layer wins a duplicate name by default. Only explicit bundled fallbacks compare ranks across layers. Within one layer, the registry compares rank, provider registration order, then provider-local order.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry, `SkillRegistry` service, candidate and definition validation, shared model-facing rendering |

### Catalog collection

The registry collects runtime and provider candidates in layer order, awaiting each provider and isolating discovery failures. It validates each candidate, resolves duplicates within layers, merges layers and sorts summaries by name. It caches up to `collectCacheMaxEntries` completed catalogs by cwd, scope chain and visible layer revisions. A scope or layer change during discovery allows one retry. A second change omits candidates requiring live checks and returns an incomplete, uncached observation.

Providers may implement `validateCache(options, candidates)` to check the current caller against their entire original candidate list. Returning `true` permits reuse. Returning `false` triggers fresh discovery. Rejection stops the lookup. Providers that omit this method rely on registry invalidation.

### Loading and staleness

The registry rechecks cancellation after selection or a cache hit. Discovery, validation and loading preserve the original abort reason, including non-Error values. A change in name, provider or source invalidates the catalog. For providers requiring live checks, a scope or visible layer change during loading also discards the body. Each load requests the current body from its provider. The registry never caches definitions.

### Invalidation

The registry has no TTL. Registering or disposing a provider or runtime skill, and calling a live provider's `invalidate()`, advance the owning layer's revision, clear completed catalogs, and emit the unfiltered `skills/change` event. Consumers refetch with their own lookup options. `invalidate()` takes effect only while the exact registration that received it is still active, so a late callback cannot disturb a replacement provider with the same name.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared skill vocabulary to the shipped provider, the model-facing consumer, and the design rationale.

- [Skill subsystem reference](../../../docs/subsystems/skills.md) — the registry, provider contract, and local discovery priority.
- [skill-filesystem package](../skill-filesystem/README.md) — the shipped local provider that discovers skills from disk.
- [tool-skill package](../tool-skill/README.md) — the consumer that renders the session catalog and the `skill` tool.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-skill) — every config field and its source declaration.
- [historical Skill invocation policy Agent Note](../../../.agents/notes/archived/feature/2026-07-28-skill-invocation-policy.md) — the rationale for the model and user invocation controls.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `dsh-tool-skill`, which renders provider summaries into durable initial or replacement catalog messages and loaded instruction bodies into retained tool results.

#### KV Cache effect

No direct prompt effect. The named consumer owns the durable initial catalog and append-only replacements after invalidation.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the registry is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Invalidation is provider-driven** — the registry has no TTL and cannot infer that an arbitrary remote source changed; each mutable provider must retain and call its registration-scoped `invalidate()` capability from its own observation mechanism.
- **Providers are queried sequentially** — one slow provider delays every provider registered after it; cancellation stops the caller's wait but cannot terminate work an uncooperative provider keeps running.
- **Incomplete observations are not retained** — rejected providers are omitted and explicitly supplied candidates remain available only to the current lookup; the registry owns neither a last-good catalog nor per-provider diagnostics.
- **Shadowed definitions** — the registry logs lower-priority duplicates within one layer. It merges layers silently and exposes only the winning definition.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers and is explicitly non-authoritative — shipped behavior and limits live in the sections above and in the code. An open question is whether the registry should retain a last-good catalog or per-provider diagnostics for failed providers, or whether consumers should own that state; the incomplete-observations limitation records the current answer.

</details>
