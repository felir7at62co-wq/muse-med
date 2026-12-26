# Skills

English | [中文](skills.zh.md)

The [skill capability family](../../packages/skill) includes the Service Definition ([dsh-skill](../../packages/skill/skill), `ctx.skills`), the local Service Provider ([dsh-skill-filesystem](../../packages/skill/skill-filesystem)), optional packaged providers ([dsh-skill-badge](../../packages/experimental/skill-badge), [dsh-skill-office](../../packages/skill/skill-office), and the Windows ACL diagnosis provider in [dsh-sandbox-windows-acl](../../packages/sandbox/sandbox-windows-acl)), and the Consumer ([dsh-tool-skill](../../packages/skill/tool-skill)). The registry merges provider catalogs across its host and per-scope layers; providers contribute local or packaged skills; the Consumer owns the initial and replacement catalogs plus the model-facing `skill` tool. Skills are optional instructions, not session events, so their vocabulary lives here rather than in [core.md](core.md).

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts), [`packages/skill/skill-filesystem/src/index.ts`](../../packages/skill/skill-filesystem/src/index.ts), [`packages/experimental/skill-badge/src/index.ts`](../../packages/experimental/skill-badge/src/index.ts), [`packages/skill/skill-office/src/index.ts`](../../packages/skill/skill-office/src/index.ts), [`packages/sandbox/sandbox-windows-acl/src/acl-skill.ts`](../../packages/sandbox/sandbox-windows-acl/src/acl-skill.ts), and [`packages/skill/tool-skill/src/index.ts`](../../packages/skill/tool-skill/src/index.ts).

## Provider registry

`ctx.skills` combines local, embedded, remote, or other providers. Registration is synchronous; remote initialization and discovery belong in awaited `list()`. Provider objects, options, and candidates are borrowed readonly, while semantic fields are validated.

Like the [tools registry](tools.md), the skill registry uses [dsh-scope](../../packages/core/scope) to assign registrations to layers. Host rows and repository plugins register globally. Plugins mounted by an agent preset's standing composition register in that preset's layer. Provider names are unique within each layer. Reads merge the global layer with the viewing scope's chain. The nearest layer wins a duplicate name by default. Only explicit bundled fallbacks compare ranks across layers. Discovery caches use the resolved scope chain as a key, so changing a scope's parent during blank-session recomposition takes effect on the next read without a registry mutation.

Within one layer, duplicate names resolve by rank, provider order, then local order; summaries sort by name. A rejected `list()` is logged and omitted from an incomplete observation, while an explicit incomplete observation contributes usable candidates without making the result cacheable; malformed candidates fail fast. Each provider factory receives a registration-scoped control whose `invalidate()` clears completed catalogs only while that exact registration remains active and whose signal aborts on failed registration or disposal. An in-flight discovery retries once when its provider generation changes; a second change omits candidates that require a live cache check and returns an incomplete, uncached observation. Provider and runtime mutations emit the unfiltered `skills/change` invalidation event; it carries no diff, so consumers refetch `snapshot()` with their own lookup options.

An array returned by `SkillProvider.list()` is complete-discovery shorthand. `SkillProviderObservation` lets a provider expose candidates that remain directly loadable while reporting that the observation is not authoritative.

The registry calls each optional `validateCache` before reusing a catalog. The check receives the original candidates, including shadowed entries. Returning `false` triggers fresh discovery. Rejecting ends the lookup. Providers that omit the check rely on explicit invalidation.

```ts type-equiv
/** Provider candidates plus whether the current discovery is authoritative. */
interface SkillProviderObservation {
  /** Candidates available from the current provider discovery. */
  readonly candidates: readonly SkillCandidate[]
  /** Whether discovery completed and these candidates may be cached. */
  readonly complete: boolean
}
```

```ts type-equiv
/** Provider interface for one source of skills, such as local directories or a remote registry. */
interface SkillProvider {
  /** Unique provider name in the `ctx.skills` registry. */
  readonly name: string
  /**
   * List available skill candidates for the current lookup context. Provider
   * plugins register synchronously during `apply()`; remote initialization,
   * authentication, and discovery are awaited inside this method. Implementations
   * should settle promptly when `options.signal` aborts.
   * @param options - lookup options; `cwd` selects workspace-sensitive skills and `signal` cancels work.
   * @returns provider candidates as a complete-array shorthand, or an explicit
   *   observation when usable candidates came from incomplete discovery.
   */
  readonly list: (options: SkillLookupOptions) => Promise<readonly SkillCandidate[] | SkillProviderObservation>
  /**
   * Check a completed catalog before reusing it. Providers with changing access can verify the
   * current caller without loading the catalog again. Omit this to trust registry invalidation.
   * @param options - current lookup options, including the caller's cancellation signal.
   * @param candidates - this provider's original observation, including any shadowed candidates.
   * @returns True to reuse the observation. False discards it and repeats discovery. A rejection
   *   stops the lookup without requesting the directory again.
   */
  readonly validateCache?: (options: SkillLookupOptions, candidates: readonly SkillCandidate[]) => Promise<boolean>
  /**
   * Load a complete skill body for a previously listed candidate.
   * @param candidate - the winning candidate originally returned by this provider.
   * @param options - lookup options; `cwd` selects workspace-sensitive skills and `signal` cancels work.
   * @returns the full skill body, or `undefined` if it is no longer loadable.
   */
  readonly get: (candidate: SkillCandidate, options: SkillLookupOptions) => Promise<SkillDefinition | undefined>
}
```

```ts type-equiv
/** Registration-scoped lifecycle and invalidation capability borrowed by one provider. */
interface SkillProviderControl {
  /** Aborts if registration fails or when the exact provider registration is disposed. */
  readonly signal: AbortSignal
  /** Invalidate completed catalogs and notify consumers only while the exact registration remains active. */
  readonly invalidate: () => void
}
```

## Local discovery priority

The shipped local provider scans roots in rank order:

| Rank | Source | Root |
|---|---|---|
| 90 | `project-muse` | `<projectRoot>/.muse/skills` |
| 100 | `project-dsh` | `<projectRoot>/.dsh/skills` |
| 200 | `project-agents` | `<projectRoot>/.agents/skills` |
| 300 | `custom` | `Config.customSkillDirs` |
| 390 | `user-muse` | `<museHome>/skills` |
| 400 | `user-dsh` | `<dshHome>/skills` |
| 500 | `user-agents` | `<agentsHome>/skills` |
| 600 | `bundled` | `Config.additionalBundledSkillDirs` in order, then `Config.bundledSkillDir` or its environment default |

The project root is the nearest ancestor containing `.git`; without one, the current cwd is used. When `ctx.fs` is available, the git-root walk probes `.git` through the filesystem service so remote or sandboxed workspaces do not fall back to the host filesystem boundary. The user DSH root skips its `.system` child. The local provider does not synthesize built-in system skills; deployments supply packaged skills through configured bundled roots or dedicated providers. A failed root contributes no candidates, so a lower-priority same-name skill from another root may supply both the catalog description and loaded body until recovery.

`dsh-skill-badge` registers one immutable `bundled` candidate at `BUNDLED_SKILL_RANK` and exposes its packaged asset directory through `resourceBase`. The shipped CLI declares the plugin disabled, so enabling its composition row is an explicit opt-in.

Chokidar watches existing roots for direct bundle/flat-entry additions and removals plus direct skill-entry changes. A missing root is followed one absent path segment at a time from its nearest existing ancestor until Chokidar can attach. Resource files below a bundle are not catalog changes. Model-facing `write` and `edit` observations synchronously invalidate the provider when their target is catalog-relevant, while the host watcher covers IDE, Git, shell, and external-process mutations. Watcher failures make the current observation incomplete without hiding readable candidates from direct loads; project-scoped watchers use a configured bounded LRU.

## Skill identity

Skill names are kebab-case (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). The local provider accepts directory bundles (`<name>/SKILL.md`) and flat Markdown files (`<name>.md`). Nested recursive `**/SKILL.md` discovery is not supported.

```ts type-equiv
/** Origin bucket for a skill contribution. The value is prompt-visible metadata, not precedence by itself. */
type SkillSource = 'project-muse' | 'project-dsh' | 'project-agents' | 'runtime' | 'user-muse' | 'user-dsh' | 'user-agents' | 'custom' | 'bundled' | (string & {})
```

## Summaries, candidates, and complete definitions

`SkillSummary` is the registry's invocation-neutral summary shape. Consumers choose which entries and fields to render; the model session catalog uses only model-invocable `name` and `description`, never the body or absolute file path. `SkillInvocationPolicy` normalizes the two independent invocation controls into positive booleans, and every resolved summary, candidate, and definition carries it without turning arbitrary frontmatter into the domain model.

```ts type-equiv
/** Invocation controls shared by skill discovery consumers. */
interface SkillInvocationPolicy {
  /** Whether model-facing catalogs and loaders include this skill. */
  readonly modelInvocable: boolean
  /** Whether human-facing command catalogs and loaders include this skill. */
  readonly userInvocable: boolean
}
```

```ts type-equiv
/** Invocation-neutral skill metadata returned by `ctx.skills.list()`. */
interface SkillSummary {
  /** Absolute instruction file path when supplied by the provider; absent for virtual skills. */
  readonly path?: string
  /** Kebab-case identifier used to address the skill. */
  readonly name: string
  /** Short routing description shown by discovery consumers. */
  readonly description: string
  /** Optional extra routing guidance. */
  readonly whenToUse?: string
  /** Resolved model and user invocation controls. */
  readonly invocation: SkillInvocationPolicy
  /** Discovery source that produced this winning skill. */
  readonly source: SkillSource
  /** Provider that owns this skill body. */
  readonly provider: string
  /** Provider-specific base for relative resources. */
  readonly resourceBase?: SkillResourceBase
}
```

`ctx.skills.list()` preserves all four policy combinations. `isModelInvocable(skill)` and `isUserInvocable(skill)` read the corresponding required field. A model-only skill sets `{ modelInvocable: true, userInvocable: false }`, a user-only skill sets `{ modelInvocable: false, userInvocable: true }`, and setting both fields to `false` keeps the skill available only through trusted `ctx.skills.get()` callers. The local provider reads the exact kebab-case frontmatter keys `disable-model-invocation` and `user-invocable`, defaults omitted fields to `true`, and projects every parsed skill into this normalized policy.

`SkillCatalogSnapshot` distinguishes authoritative absence from transient provider failure or a catalog that kept changing during discovery. `skills` contains the sorted invocation-neutral summaries collected in that observation; `complete` is true only when every registered provider completed without a concurrent catalog revision. Incomplete snapshots are not cached, so the next lookup retries discovery; each consumer decides how to present the partial result.

```ts type-equiv
/** One catalog observation plus whether discovery completed within a stable catalog revision. */
interface SkillCatalogSnapshot {
  /** Sorted invocation-neutral summaries collected in this observation. */
  readonly skills: SkillSummary[]
  /** Whether every registered provider completed without a concurrent catalog revision. */
  readonly complete: boolean
}
```

`SkillCandidate` is the provider-to-registry shape. `locator` is opaque provider state; the registry only stores it and gives it back to the winning provider's `get()`.

```ts type-equiv
/** Provider catalog entry used by the registry to merge and later load skills. */
interface SkillCandidate extends SkillSummary {
  /** Lower ranks win duplicate skill names before provider registration order is considered. */
  readonly rank: number
  /** Opaque provider-owned handle passed back to `provider.get()`. */
  readonly locator: unknown
  /** Parsed optional metadata object from provider-specific skill frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

`SkillDefinition` is the complete parsed result returned by `ctx.skills.get()` and used by the `skill` tool. `resourceBase` tells the tool how to render relative-resource guidance for local, URL, or provider-managed skills.

```ts type-equiv
/** Optional provider-specific base used by loaded skill bodies to resolve relative resources. */
type SkillResourceBase =
  | { readonly kind: 'directory'; readonly path: string }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'opaque'; readonly description: string }
```

```ts type-equiv
/** Complete parsed skill definition, including the body loaded by `ctx.skills.get()`. */
interface SkillDefinition extends SkillSummary {
  /** Markdown instruction body after any provider-specific metadata removal. */
  readonly content: string
  /** Parsed optional metadata object from frontmatter. */
  readonly metadata?: Readonly<Record<string, unknown>>
}
```

Runtime skill inputs may omit invocation controls and the provider label. The registry resolves defaults at registration and keeps the first runtime registration of a name within each layer. The returned disposer removes the contribution and invalidates discovery caches.

When a preset passes both `source: 'bundled'` and `bundledFallback: true` to `ctx.skills.register()`, the skill competes at rank 600 within its layer. A same-name ancestor entry with a rank below 600 takes precedence. At equal rank, the nearer entry wins. The fallback stays in its original scope.

```ts type-equiv
/** Runtime skill contribution accepted by `ctx.skills.register()`. */
type SkillRegistration = Omit<SkillDefinition, 'invocation' | 'provider'> & {
  /** Invocation controls; omission permits both model and user surfaces. */
  readonly invocation?: SkillInvocationPolicy
  /** Provider label; omission uses the registry-owned runtime provider. */
  readonly provider?: string
  /** Register bundled content at the bundled rank and defer to higher-priority entries in ancestor layers. */
  readonly bundledFallback?: boolean
}
```

## Lookup and configuration

Skill lookup is cwd-sensitive because providers may expose workspace-local skills, and its optional signal cancels provider work for the caller. Registry reads additionally take the viewing scope — consumers pass the calling agent, which is its own scope key — through `SkillViewOptions`; the registry consumes `scope` for layer selection, and providers read only their `SkillLookupOptions` contract from the same borrowed options object. Cancellation is checked before and after catalog selection, including cache hits, and races both discovery and full-definition loading. If no git root is found, the local provider treats the supplied cwd itself as the project root.

Full definitions are not cached by the registry. Each `get()` calls the winning provider with the selected candidate, so the local provider rereads the current body. A definition whose name no longer matches that candidate is rejected and invalidates the exact provider for rediscovery.

```ts type-equiv
/** Caller context used for cwd-sensitive and abortable provider work. */
interface SkillLookupOptions {
  /** Workspace selector for the current lookup. */
  readonly cwd?: string | undefined
  /** Abort discovery or loading; rejection preserves this signal's original reason. */
  readonly signal?: AbortSignal | undefined
}
```

```ts type-equiv
/**
 * Registry read options: provider lookup context plus the viewing scope.
 * The registry consumes `scope` to select layers; providers receive the same
 * borrowed options object and read only their {@link SkillLookupOptions}
 * contract from it.
 */
interface SkillViewOptions extends SkillLookupOptions {
  /** Viewing scope (the calling agent); omitted reads the global layer alone. */
  readonly scope?: ScopeKey | undefined
}
```

The registry controls its discovery-cache bound. The local provider controls project, user, custom and bundled roots along with watcher enablement, polling, stability, symlinks and project capacity. Paths listed in both `customSkillDirs` and `additionalBundledSkillDirs` count only as bundles. `excludedBundledSkills` applies to all bundles. The consumer controls the catalog description bound. See the generated [config catalog](../config-catalog.md) for exact defaults and validation.

```ts type-equiv
/** Skill registry configuration. */
interface Config {
  /** Maximum number of completed cwd/provider catalogs kept in memory. */
  readonly collectCacheMaxEntries?: number
}
```

## Session catalog and tool contract

`dsh-tool-skill` injects the initial durable user-role `<system-reminder>` at the first `agent/pre-step` of a live session that observes available skills or incomplete discovery. The catalog contains sorted skill `name` and normalized, XML-escaped `description` only; it omits bodies, paths, sources, providers, and routing hints. Discovery forwards the step's abort signal through `SkillLookupOptions`. `catalogDescriptionMaxLength` is the consumer config for the description bound, with default `500` and integer minimum `3`.

Before each later model step, the consumer applies exact tool visibility and compares the entries and completeness with the newest recognizable visible catalog message in the session log. A changed observation contributes a durable replacement to the pre-step decision; deleting every skill appends an explicit empty replacement. Incomplete discovery publishes the available subset with a warning and optional `incomplete: true` source metadata; absence of that flag means complete. Recovery republishes the catalog even when its entries are unchanged. If compaction hides every historical catalog message, the next observation re-establishes the current catalog; a complete empty view with no prior catalog emits nothing. These catalog messages are session history, not World State.

The model-facing `skill({ name })` tool validates the kebab-case name, finds the summary in the invocation-neutral catalog, rejects it before loading unless `isModelInvocable` permits access, then rereads the complete definition for the calling agent cwd and rechecks the policy before returning content. It reports an unresolved skill as unknown or no longer available and returns a tool result containing `<skill_content name="...">`, `<skill_resources>`, and `<skill_instructions>`. `resourceBase` resolves explicitly referenced scripts, references, and assets only as needed; the loaded result does not enumerate a skill directory. Body-only edits therefore change later tool calls without producing catalog messages or rewriting earlier tool results.

When task skills are enabled, `select_skill_task` accepts `list`, `new` and `resume` for independent tasks and their versions in one Session. Across Sessions, `sources` lists tasks the current account may still continue in this workspace. `continue` rechecks a returned short identifier and rejects raw Session ids. A native fork carries skills active at the selected cut. A new independent task starts with its own selection.

Providers use `skills/task-access` for on-demand authorization and `skills/load-problem` for safe load diagnostics. A catalog query can pass the winning source as `alternative` to label a same-name match. A provider can ask `skills/task-boundary` for its selected names and the task limit. Earlier invocations may omit provider information. Provider names alone never grant access.

Before admitting a step, the loader sends `skills/task-history` serially. It includes the task start, the message sequences to keep, the providers and metadata cleared for resource retention, any recovery instructions and the proposed messages. The Desktop Host retains a company attachment only when a verified method in the current task still links to it on the same release. Ending a method drops its own attachments and keeps any that another active method also links to.

## Browser Session catalog

`SkillListRequest` addresses one Session by `sessionId`; `SkillListValue` returns the user-invocable entries with name, description, optional usage guidance, and model-invocation availability. `SessionSkillCatalog` reads the Session cwd and recorded preset without activating an Agent. A live Agent may supply its scoped registry, while a cold Session uses the preset's standing scope.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmusemarketactivation--musemarketactivation"></a>

### `ctx.museMarketActivation` — `MuseMarketActivation`

Activation policy is separate from the local-only publication service.

```ts cordis-catalog
/** Read the complete committed defaults without rebinding any Session.
 * @returns Activation revision and exact local archive choices.
 */
@Remote('defaults') async defaults(): Promise<MuseMarketDefaults>

/** Explicitly switch or disable one default using the last observed archive identity.
 * @param input - Skill name, expected current archive and selected target or null.
 * @returns Complete committed defaults; existing bound Sessions are unchanged.
 */
@Remote('setDefault') async setDefault(input: MuseMarketDefaultInput): Promise<MuseMarketDefaults>

/** Inspect a live or cold Session's exact selection without creating an Agent.
 * @param input - Session identity.
 * @returns Bound releases, latest blank-session defaults, or the unchanged legacy empty set.
 */
@Remote('binding') async binding(input: MuseMarketBindingRequest): Promise<MuseMarketBindingView>
```

Source: [`packages/host/muse-market/src/activation.ts`](../../packages/host/muse-market/src/activation.ts)

<a id="ctxsessionskillcatalog--sessionskillcatalog"></a>

### `ctx.sessionSkillCatalog` — `SessionSkillCatalog`

Host service backing `ctx.remote.skills` without activating a cold Agent.

```ts cordis-catalog
/**
 * List the user-invocable skills visible to one Session composition.
 * @param request - Session identity whose cwd and preset select the catalog view.
 * @param signal - caller lifetime carried by the Remote transport; admitted catalog reads retain their existing completion semantics.
 * @returns user-invocable skill metadata without loading skill bodies.
 * @throws RemoteError when the Session cannot be inspected or no registry can serve it.
 */
@Remote async list(request: SkillListRequest, signal: AbortSignal): Promise<SkillListValue>
```

Source: [`packages/api/session-controller/src/skill-catalog.ts`](../../packages/api/session-controller/src/skill-catalog.ts)

<a id="ctxskills--skillregistry"></a>

### `ctx.skills` — `SkillRegistry`

Layered registry of skill providers, the host+per-scope shape the tools registry established. A registration files into the layer of its calling context's scope (scopeOf): host rows and repository plugins land in the global layer, while a plugin mounted by an agent preset's standing composition lands in that preset's layer. A read merges the global layer with the viewing scope's chain. The nearest entry wins a duplicate name unless a bundled runtime fallback defers to a higher-priority ancestor. It exposes sorted invocation-neutral summaries and loads full skill bodies on demand.

```ts cordis-catalog
/**
 * Register a borrowed same-process provider synchronously during plugin
 * apply, into the calling context's layer: a scoped context (an agent
 * preset's standing mount) registers for that scope alone, an unscoped
 * context registers globally. Duplicate names within one layer and reserved
 * names throw; remote initialization belongs in `list()`. Fiber disposal
 * unregisters the provider and invalidates catalog caches.
 * @param create - synchronous factory receiving this registration's lifecycle and invalidation control.
 * @returns the exact Cordis effect disposer that unregisters this provider;
 *   composite effects may yield it directly to preserve teardown ordering.
 */
registerProvider(create: (control: SkillProviderControl) => SkillProvider): () => void

/**
 * Register a borrowed readonly runtime skill into the calling context's
 * layer. Project entries outrank runtime entries, which outrank user
 * entries, within one layer. A `bundledFallback` instead uses the bundled
 * rank and yields to better-ranked ancestors. Same-name runtime entries in one layer are
 * first-wins; a duplicate logs a warning and receives a no-op disposer so
 * it cannot remove the winner.
 * @param skill - the skill definition input; omitted invocation and provider fields receive defaults.
 * @returns the exact Cordis effect disposer, preserving composite teardown order and invalidating caches.
 */
register(skill: SkillRegistration): () => void

/**
 * List invocation-neutral skill summaries for a workspace. Consumers apply
 * model or user invocation policy at their operational boundary. Lookup
 * options and provider candidates are readonly same-process values borrowed
 * throughout discovery.
 * @param options - view options; `scope` selects the viewing agent's layers, `cwd` selects project roots, and `signal` cancels discovery.
 * @returns all sorted winning summaries.
 */
async list(options: SkillViewOptions = {}): Promise<SkillSummary[]>

/**
 * Observe the current invocation-neutral catalog and whether discovery completed within a stable revision.
 * Incomplete observations are never cached, allowing consumers to retain last-good state and
 * retry on their next request boundary.
 * @param options - view options; `scope` selects the viewing agent's layers, `cwd` selects project roots, and `signal` cancels discovery.
 * @returns sorted summaries plus discovery-completeness state.
 */
async snapshot(options: SkillViewOptions = {}): Promise<SkillCatalogSnapshot>

/**
 * Load and validate the winning candidate, passing its opaque discovery locator back to the
 * provider. Cancellation is rechecked after selection, including cache hits, and raced against
 * loading so an uncooperative provider cannot hang the caller.
 * @param name - kebab-case skill name.
 * @param options - view options; `scope` selects the viewing agent's layers,
 *   `cwd` selects workspace-sensitive skills, and `signal` cancels work.
 * @returns the full skill, including body content, or `undefined`.
 */
async get(name: string, options: SkillViewOptions = {}): Promise<SkillDefinition | undefined>
```

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="muse-market-events"></a>

### `muse-market/*` events

<a id="muse-marketbefore-remove--serial"></a>

#### `muse-market/before-remove` — serial

Refuse removal of a publication retained by an activation consumer.

```ts cordis-catalog
/** Refuse removal of a publication retained by an activation consumer.
 * @mode serial
 * @param releaseId - Exact local archive identity being removed.
 */
'muse-market/before-remove'(releaseId: MarketReleaseId): Promise<void>
```

Source: [`packages/host/muse-market/src/types.ts`](../../packages/host/muse-market/src/types.ts)

<a id="muse-marketdefaults-changed--emit"></a>

#### `muse-market/defaults-changed` — emit

Default publication choices committed; consumers refetch their own Session views.

```ts cordis-catalog
/** Default publication choices committed; consumers refetch their own Session views.
 * @mode emit
 */
'muse-market/defaults-changed'(): void
```

Source: [`packages/host/muse-market/src/types.ts`](../../packages/host/muse-market/src/types.ts)

<a id="muse-marketinventory-changed--emit"></a>

#### `muse-market/inventory-changed` — emit

Local publication records changed; observers refetch authoritative inventory.

```ts cordis-catalog
/** Local publication records changed; observers refetch authoritative inventory.
 * @mode emit
 */
'muse-market/inventory-changed'(): void
```

Source: [`packages/host/muse-market/src/types.ts`](../../packages/host/muse-market/src/types.ts)

<a id="session-skills-events"></a>

### `session-skills/*` events

<a id="session-skillsprepare-view--serial"></a>

#### `session-skills/prepare-view` — serial

Populate a temporary cold Session Skill view; all contributions end with the read.

```ts cordis-catalog
/** Populate a temporary cold Session Skill view; all contributions end with the read.
 * @mode serial
 * @param view - Exact Session projections and the owned registration context.
 */
'session-skills/prepare-view'(view: { readonly sessionId: SessionId readonly projections: ProjectionSnapshot readonly context: () => Context readonly signal: AbortSignal }): Promise<void>
```

Types: [ProjectionSnapshot](session-projection.md) · [SessionId](core.md)

Source: [`packages/api/session-controller/src/skill-catalog.ts`](../../packages/api/session-controller/src/skill-catalog.ts)

<a id="skills-events"></a>

### `skills/*` events

<a id="skillschange--emit"></a>

#### `skills/change` — emit

A skill provider, runtime contribution, or provider-backed catalog may have changed. This is an unfiltered invalidation notification; consumers refetch the catalog for their own lookup options. Listener failures are contained and cannot veto the registry mutation.

```ts cordis-catalog
/**
 * A skill provider, runtime contribution, or provider-backed catalog may
 * have changed. This is an unfiltered invalidation notification; consumers
 * refetch the catalog for their own lookup options. Listener failures are
 * contained and cannot veto the registry mutation.
 * @mode emit
 */
'skills/change'(): void
```

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="skillsload-problem--bail"></a>

#### `skills/load-problem` — bail

Ask a provider for a safe explanation of a failed skill load.

```ts cordis-catalog
/**
 * Ask a provider for a safe explanation of a failed skill load.
 * @param payload.scope - Live Agent that requested the skill.
 * @param payload.name - Requested skill name.
 * @param payload.alternative - For catalog display, ask whether another source won this name.
 * @returns A diagnostic safe to show the caller, or undefined for the loader's default message.
 * @mode bail
 */
'skills/load-problem'(this: Scoped<ScopeKey>, payload: { scope: ScopeKey name: string alternative?: Pick<SkillSummary, 'provider' | 'source'> }): string | undefined
```

Types: [ScopeKey](scope.md) · [Scoped](scope.md)

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="skillstask-access--bail"></a>

#### `skills/task-access` — bail

Resolve the current provider's permission check for a proposed continuation.

```ts cordis-catalog
/**
 * Resolve the current provider's permission check for a proposed continuation.
 * @param payload.scope - Live Agent receiving the task.
 * @returns A check for the source Session and task start, or undefined when no provider handles access.
 * @mode bail
 */
'skills/task-access'(this: Scoped<ScopeKey>, payload: { scope: ScopeKey }): ((from: { id: string; start: number; providers?: readonly string[] }, signal: AbortSignal) => Promise<boolean>) | undefined
```

Types: [ScopeKey](scope.md) · [Scoped](scope.md)

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="skillstask-boundary--bail"></a>

#### `skills/task-boundary` — bail

Read the task tracked by the visible skill loader. Dispatch with the Agent's scope carrier. The first task starts after the fork-inherited events. Each later task starts after the last active skill ends. A pending handoff also identifies the source task until the receiving step consumes it. An explicit selection of a transferred skill takes priority during discovery.

```ts cordis-catalog
/**
 * Read the task tracked by the visible skill loader. Dispatch with the Agent's scope carrier.
 * The first task starts after the fork-inherited events. Each later task starts after the last
 * active skill ends. A pending handoff also identifies the source task until the receiving step
 * consumes it. An explicit selection of a transferred skill takes priority during discovery.
 * @param payload.scope - Live Agent that owns the skill lookup.
 * @param payload.id - Session id of that same Agent.
 * @param payload.provider - Request the names selected from this provider and the activation limit.
 * @returns The first event offset, whether any skills are active, and the pending source if present.
 * Only a provider query includes its selection. That selection does not establish current access.
 * Returns undefined without a matching live Agent and task-aware loader.
 * @mode bail
 */
'skills/task-boundary'(this: Scoped<ScopeKey>, payload: { scope: ScopeKey; id: string; provider?: string }): { start: number active: boolean from?: { id: string; start: number; providers?: readonly string[] } selection?: { names: readonly string[]; limit: number } } | undefined
```

Types: [ScopeKey](scope.md) · [Scoped](scope.md)

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="skillstask-history--serial"></a>

#### `skills/task-history` — serial

Publish the visible loader's revalidated task skill history before admitting a step.

```ts cordis-catalog
/**
 * Publish the visible loader's revalidated task skill history before admitting a step.
 * @param payload.scope - Live Agent whose history is being prepared.
 * @param payload.id - Session id of that Agent.
 * @param payload.start - First event offset of the current task.
 * @param payload.active - Complete, authorized skill activations to keep at their original sequences.
 * @param payload.verified - Providers and metadata cleared to retain associated resources, including on recovery.
 * @param payload.recovery - Pending task skill instructions, empty if none are due.
 * @param payload.messages - Messages proposed for the next step.
 * @mode serial
 */
'skills/task-history'(this: Scoped<ScopeKey>, payload: { scope: ScopeKey id: string start: number active: readonly { name: string; seq: number }[] verified: readonly { provider: string; metadata?: SkillDefinition['metadata'] }[] recovery: string messages: readonly UserMessage[] }): void
```

Types: [ScopeKey](scope.md) · [Scoped](scope.md) · [UserMessage](session.md)

Source: [`packages/skill/skill/src/index.ts`](../../packages/skill/skill/src/index.ts)

<a id="task-skill-events"></a>

### `task-skill/*` events

<a id="task-skillcarry--emit"></a>

#### `task-skill/carry` — emit

A conversation continues in another Session, such as the next part of a long-lived conversation. Only the loader shared by both agents handles the transfer. On the next admitted step it restores matching task skills as user-invocable instructions. The provider, body, opaque resource description and required permissions must still match. The model receives a notice for each unavailable version. An explicit selection of the same skill takes precedence.

```ts cordis-catalog
/**
 * A conversation continues in another Session, such as the next part of a long-lived conversation.
 * Only the loader shared by both agents handles the transfer. On the next admitted step it restores
 * matching task skills as user-invocable instructions. The provider, body, opaque resource description
 * and required permissions must still match. The model receives a notice for each unavailable version.
 * An explicit selection of the same skill takes precedence.
 * @param payload.from - Agent of the Session being left; its task skills are read when the event is emitted.
 * @param payload.to - Agent that continues the conversation.
 * @mode emit
 */
'task-skill/carry'(payload: { from: Agent; to: Agent }): void
```

Types: [Agent](core.md)

Source: [`packages/skill/tool-skill/src/index.ts`](../../packages/skill/tool-skill/src/index.ts)
<!-- END GENERATED cordis-surface -->
