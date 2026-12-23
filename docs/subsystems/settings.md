# Plugin Configuration Forms

English | [中文](settings.zh.md)

The [settings service](../../packages/settings/settings/README.md) projects volatile Config fields from active profile entries. The [configuration editor](../../packages/boot/config-editor/README.md) persists edits through Cordis patches. Business consumers read `.get()` on their own Config references.

## Identity and values

A form namespace is the local id of a uniquely addressed entry in the active profile. Multiple plugin instances have separate forms when their entry ids differ. Ordinary fields are excluded. Descriptors carry resolved values, inherited values, explicit profile overrides, and an optimistic revision.

## Edits

`update` merges submitted fields. `replace` resets live fields to inherited configuration before applying submitted fields. `mutate` addresses individual paths, preserving secrets absent from a client response. Every write validates the complete Config and refuses stale revisions before persistence.

`settings/document-updated` invalidates form descriptors after Loader configuration changes. It is a UI notification; consumers use `loader/volatile-update` only when they need to refresh registration facts.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxagentnotes--agentnotes"></a>

### `ctx.agentNotes` — `AgentNotes`

Host Remote file reads and writes for one notes root over the composed filesystem.

```ts cordis-catalog
/**
 * List every note under the notes root, grouped facts only and never content.
 * @returns the catalog, its root, and whether the cap cut it. A root that
 *   does not exist reports `absent` with no notes; that is an empty state,
 *   not a failure.
 */
@Remote async list(): Promise<AgentNotesCatalog>

/**
 * Read one complete note.
 * @param id - note id: a root-relative `/`-separated path ending in `.md`.
 * @returns the note's text, its resolved headline facts, and the version a
 *   following save must present.
 */
@Remote async read(id: string): Promise<AgentNoteText>

/**
 * Replace one note's complete text.
 *
 * The write is guarded by {@link expectedVersion}, so it replaces only the
 * bytes the caller read. It never creates a file: a note id with no note
 * behind it is refused, because authoring notes is the agent's and the
 * person's job, not this service's.
 *
 * @param id - note id: a root-relative `/`-separated path ending in `.md`.
 * @param text - the complete new note text.
 * @param expectedVersion - the version returned by the read this edit is based on.
 * @returns the note's version and size after the write.
 */
@Remote async save(id: string, text: string, expectedVersion: string): Promise<AgentNoteWriteResult>
```

Source: [`packages/api/agent-notes/src/index.ts`](../../packages/api/agent-notes/src/index.ts)

<a id="ctxapprovedepisoderenderer--approvedepisoderenderer"></a>

### `ctx.approvedEpisodeRenderer` — `ApprovedEpisodeRenderer`

Renderer Definition; the Host supplies the provider and the episode service consumes it.

```ts cordis-catalog
/**
 * Capture actual resolved settings, selected media/fonts and code without reading later mutable Settings.
 * @param input - Canonical project and strict current editing-plan snapshot.
 * @param signal - Capture cancellation; an admitted capture also retains its provider lifetime.
 * @returns An immutable identity and render closure belonging to this actual provider instance.
 */
capture(input: ApprovedEpisodeCaptureInput, signal: AbortSignal): Promise<ApprovedEpisodeRendererCapture>
```

Source: [`packages/jubian/tool-jubian/src/episode-delivery.ts`](../../packages/jubian/tool-jubian/src/episode-delivery.ts)

<a id="ctxgenerationworkspaceauthority--generationworkspaceauthority"></a>

### `ctx.generationWorkspaceAuthority` — `GenerationWorkspaceAuthority`

Workspace owner capability supplied only by a process with exclusive durable ownership.

```ts cordis-catalog
/**
 * Look up the workspace that owns a Session's review artifacts, including archived Sessions.
 * @param sessionId - Session whose review artifacts will be read.
 * @param signal - Cancels the membership lookup.
 * @returns Verified membership, or undefined when an owner cannot be established.
 */
captureReview?(sessionId: SessionId, signal: AbortSignal): Promise<GenerationWorkspaceIdentity | undefined>

/**
 * Hold the verified workspace membership while reading review artifacts.
 * @param identity - Workspace and Session membership recorded for this review.
 * @param signal - Cancels the read-only lease.
 * @returns A revocable lease scoped to the original review workspace.
 */
acquireReview?(identity: GenerationWorkspaceIdentity, signal: AbortSignal): Promise<GenerationWorkspaceLease>

/**
 * Capture exact non-archived ownership, or return undefined for an unowned Session.
 * @param sessionId - Native Session whose owner is requested.
 * @param signal - Cancellation during capture.
 * @returns the original membership evidence when unambiguous.
 */
capture(sessionId: SessionId, signal: AbortSignal): Promise<GenerationWorkspaceIdentity | undefined>

/**
 * Keep an unchanged membership until the caller releases it.
 * @param identity - Previously captured durable membership.
 * @param signal - Owner cancellation releases the lease.
 * @returns a lease whose assertions cover this authority's current durable state.
 */
acquire(identity: GenerationWorkspaceIdentity, signal: AbortSignal): Promise<GenerationWorkspaceLease>
```

Types: [SessionId](core.md)

Source: [`packages/jubian/tool-jubian/src/generation-binding.ts`](../../packages/jubian/tool-jubian/src/generation-binding.ts)

<a id="ctxjubianepisodedelivery--jubianepisodedelivery"></a>

### `ctx.jubianEpisodeDelivery` — `JubianEpisodeDelivery`

Service-owned long work; only the exact immutable logical claim is committed by admission RPC.

```ts cordis-catalog
/** Stop accepting new work without cancelling or awaiting an active encoder. */
pauseAdmission(): void

/** Resume new admission after an update inspection releases its pause. */
resumeAdmission(): void

/**
 * Inspect this instance's owned work and observed unresolved executions without waiting.
 * @returns Whether preparation, queued/running work or an observed unknown fence remains.
 */
hasActiveWork(): boolean

/**
 * Measure current editing inputs, original approvals and the actual renderer without admitting work.
 * @param input - Explicit project and episode.
 * @returns A selection digest excluding random provider generation, or actionable readiness errors.
 */
@Remote episodeReadiness(input: EpisodeReadinessInput): Promise<EpisodeReadiness>

/**
 * Persist a tiny original-attempt claim before returning; media work belongs to the service queue.
 * @param input - Exact readiness digest, project and episode.
 * @returns The original admission, including after a lost reply; this method never waits for rendering.
 */
@Remote admitEpisode(input: EpisodeAdmissionInput): Promise<EpisodeDeliveryStatus>

/**
 * Discover bounded original identities without inspecting media, preparing a renderer or resuming work.
 * Directory order is unspecified and entries carry no recovery permission; select one and query status.
 * @param input - Explicit project and episode; the current recovery selection is not changed.
 * @returns Validated original identities, recorded labels and visible scan/read limits or damaged-record counts.
 */
@Remote episodeHistory(input: EpisodeHistoryInput): Promise<EpisodeHistory>

/**
 * Read one original durable admission without preparing, hashing media or admitting another attempt.
 * @param input - Exact project, episode and original readiness digest.
 * @returns Persisted publication measurements or targeted state; output is not a current-file verification.
 */
@Remote episodeStatus(input: EpisodeStatusInput): Promise<EpisodeDeliveryStatus>
```

Source: [`packages/jubian/tool-jubian/src/episode-delivery-service.ts`](../../packages/jubian/tool-jubian/src/episode-delivery-service.ts)

<a id="ctxjubiangenerationsessionbindings--generationsessionbindings"></a>

### `ctx.jubianGenerationSessionBindings` — `GenerationSessionBindings`

Plugin-owned execution guards shared only by one live Agent and exact recorded binding.

```ts cordis-catalog
/**
 * Retain the original execution guards without competing with this Agent's continuation.
 * Each reference has independent cancellation; the last release frees the underlying guards.
 * Ownership revocation or plugin disposal invalidates every reference.
 * @param agent - Exact live ordinary Agent.
 * @param binding - Unchanged recorded workspace, model and directory identity.
 * @param signal - Lifetime of this reference, independent of other callers.
 * @returns A caller-owned reference, or undefined when an owner capability is absent.
 */
async acquire(agent: Agent, binding: GenerationSessionBinding, signal: AbortSignal): Promise<GenerationExecutionLease | undefined>

/**
 * Capture and retain this Agent's exact submission selection.
 * @param agent - Ordinary Agent executing the native submission.
 * @param signal - Lifetime of this submission reference.
 * @returns Original binding and its reference, or undefined without owner capabilities.
 */
async capture(agent: Agent, signal: AbortSignal): Promise<{ binding: GenerationSessionBinding; lease: GenerationExecutionLease } | undefined>
```

Types: [Agent](core.md)

Source: [`packages/jubian/tool-jubian/src/generation-binding.ts`](../../packages/jubian/tool-jubian/src/generation-binding.ts)

<a id="ctxjubianhistoricalvideosource--historicalvideosourceverifier"></a>

### `ctx.jubianHistoricalVideoSource` — `HistoricalVideoSourceVerifier`

Read native history and a fresh download proved by the same ordinary Session.

Source: [`packages/jubian/tool-jubian/src/prior-video-source.ts`](../../packages/jubian/tool-jubian/src/prior-video-source.ts)

<a id="ctxjubianimage--jubianimageroutes"></a>

### `ctx.jubianImage` — `JubianImageRoutes`

Host service backing the generated `ctx.remote.jubianImage` namespace: the rows the paid image route may buy from.

The namespace reads and never writes, and it carries rows only — the token that authorizes the read never crosses to the browser.

```ts cordis-catalog
/**
 * List image catalogue rows permitted by this deployment.
 *
 * Free and read-only: the very catalogue read the paid call makes, spending
 * nothing. A Settings page offers these rows so a person picks a platform by its
 * own price instead of reading that price out of a failure message.
 * @returns one entry per permitted row, in catalogue order.
 * @throws RemoteError when the catalogue cannot be read; its message is what the page shows.
 */
@Remote async routes(): Promise<{ candidates: ImageRouteRow[] }>
```

Source: [`packages/jubian/tool-jubian/src/image.ts`](../../packages/jubian/tool-jubian/src/image.ts)

<a id="ctxjubianvideorecovery--jubianvideorecovery"></a>

### `ctx.jubianVideoRecovery` — `JubianVideoRecovery`

Dynamic project selection, read-only recovery and explicit human decisions.

```ts cordis-catalog
/**
 * Read a consistent selected-project view and current artifact checks.
 * @returns Saved selection and reports without provider URLs or credentials.
 */
@Remote status(): Promise<VideoRecoveryStatus>

/**
 * Persist a selected project and replace its single background worker.
 * @param input - New switch and optional absolute project path.
 * @returns Committed selection and reports for that project.
 */
@Remote configure(input: VideoRecoveryConfigurationInput): Promise<VideoRecoveryStatus>

/**
 * Own a verified batch without holding the recovery queue during consumer work.
 * Consumers must await their work and commit prepared publication once; they must
 * not call recovery operations from a commit or cancellation-journal callback.
 * @param input - Original approved keys/digests and the consumer Config's metadata budget.
 * @param caller - Consumer operation cancellation, never an implicit invocation signal.
 * @param consume - Long stage/render work with one final short source-owner commit.
 * @param beforeCancel - Optional durable cancellation-intent write before the consumer signal aborts.
 * @param admission - Optional readiness generation for already admitted queued work.
 * @returns The consumer result after all source checks and cancellation IO settle.
 */
withApprovedSources<Result>(input: ApprovedVideoSourceRequest, caller: AbortSignal, consume: (lease: ApprovedVideoSourceLease) => Promise<Result>, beforeCancel?: (reason: ApprovedVideoSourceCancellationReason) => Promise<void>, admission?: ApprovedVideoSourceAdmission): Promise<Result>

/**
 * Serialize a tiny durable admission against the exact readiness generation and current approvals.
 * @param admission - Same-process facts captured by a completed source lease.
 * @param signal - Short admission caller cancellation.
 * @param publish - Prepared small journal IO; no hashing, copying, consumers or recovery calls.
 * @returns The committed admission; callers must retain any already written records after cancellation.
 */
admitApprovedSources<Result>(admission: ApprovedVideoSourceAdmission, signal: AbortSignal, publish: (signal: AbortSignal) => Promise<Result>): Promise<Result>

/**
 * Read the saved project selection without scanning reports or reading source media.
 * @returns The saved canonical project path, or null when no selection is saved.
 */
selectedProjectDirectory(): string | null

/**
 * Read, decide or reopen the exact displayed report once.
 * @param input - Original key, action and current digest for mutations.
 * @returns Active report and persisted decision.
 */
@Remote review(input: VideoRecoveryReviewInput): Promise<VideoRecoveryReview>

/**
 * Capture and decode a project-local derivative before review.
 * @param input - Original key, current digest and project-relative MP4 path.
 * @returns Updated report and actual captured-file checks.
 */
@Remote adopt(input: VideoRecoveryAdoptionInput): Promise<VideoRecoveryReview>

/**
 * Publish exactly the approved MP4 without an editor or new generation.
 * @param input - Original key and approved report digest.
 * @returns Current report and verified direct-copy receipt.
 */
@Remote deliverApprovedMp4(input: ApprovedClipDeliveryInput): Promise<VideoRecoveryReview>
```

Source: [`packages/jubian/tool-jubian/src/video-recovery-service.ts`](../../packages/jubian/tool-jubian/src/video-recovery-service.ts)

<a id="ctxjubianvideoselection--jubianvideoselection"></a>

### `ctx.jubianVideoSelection` — `JubianVideoSelection`

Host owner shared by the composer, model-facing ask tool and paid executors.

```ts cordis-catalog
/**
 * Read a prepared conversation's explicit choice without loading history.
 * @param session - Conversation prepared by the Session store.
 * @returns Latest recorded choice, or null before a selection.
 */
selectionFor(session: Session): SessionVideoSelection | null

/**
 * Initialize the configured default from the live catalogue once, preserving any human choice made during the read.
 * @param agent - Owning conversation.
 * @returns Existing or newly committed setting, or null when no default is configured.
 */
async initialize(agent: Agent): Promise<SessionVideoSelection | null>

/**
 * Read whether this deployment enables conversation-owned video choices.
 * @returns Whether the composer should expose the video menu.
 */
@Remote available(): boolean

/**
 * Read deployment defaults without resuming an Agent or writing a selection.
 * @returns The initial model, channel and resolution, or null when not configured.
 */
@Remote defaults(): VideoModelDefault | null

/**
 * Read the live account catalogue; never writes project defaults.
 * @returns Complete model specifications.
 */
@Remote async catalogue(): Promise<VideoModelOption[]>

/**
 * Read one conversation's durable choice.
 * @param agent - Authenticated conversation identity.
 * @returns Explicit choice or null.
 */
@Remote current(agent: Agent): SessionVideoSelection | null

/**
 * Add synchronous advice to the same logged context as each committed selection.
 * Reviewer errors produce a retry warning and never reject the selected model.
 * @param reviewer - Pure synchronous check returning additional context, or an empty string.
 * @returns Fiber-owned disposer; removed reviewers are never called by later commits.
 */
registerContextReviewer(reviewer: (agent: Agent, selection: SessionVideoSelection) => string): () => void

/**
 * Save an exact live option with optimistic revision checking.
 * @param agent - Authenticated conversation identity.
 * @param key - Catalogue row and resolution key.
 * @param expectedRevision - Revision displayed to the user, zero before selection.
 * @returns Committed choice. A verified menu confirmation can record the source of an identical choice.
 */
@Remote async select(agent: Agent, key: string, expectedRevision: number): Promise<SessionVideoSelection>

/**
 * Check whether a conversation turn can refer to the Session's current operator-selected video model.
 * @param session - Session whose menu selection supplies the reference.
 * @param sequence - Conversation turn sequence to compare with the recorded menu selection.
 * @returns True when the selection was recorded by that turn and the current selection and order context still match.
 */
async verifiedMenuReference(session: Session, sequence: number): Promise<boolean>

/**
 * Follow committed changes without polling or waking the dialogue model.
 * @param agent - Owning conversation.
 * @param signal - Remote stream lifetime.
 * @returns Initial choice followed by each latest committed choice.
 */
@Remote({ mode: 'stream' }) async *watch(agent: Agent, signal: AbortSignal): AsyncIterable<SessionVideoSelection | null>

/**
 * Ask for an explicit model selection or resolve a duration conflict once for the affected batch.
 * @param agent - Calling conversation.
 * @param args - Human-readable reason and optional longest affected package.
 * @param signal - Tool lifetime.
 * @returns Chosen setting or instruction to retain the model and replan content.
 */
async ask(agent: Agent, args: { reason: string; method: string; duration_seconds?: number }, signal: AbortSignal): Promise<{ action: 'replan_packages' | 'unchanged' | 'selected'; selection: SessionVideoSelection | null; paid_requests: 0; unattended?: true }>

/**
 * Validate the current user choice at the new paid reservation.
 * @param agent - Owning conversation.
 * @param saved - Frozen provider model configuration.
 * @param warnings - Notices returned with the original tool call.
 */
assertCurrent(agent: Agent, saved: Record<string, unknown>, warnings?: Set<string>): void

/**
 * Synchronize only an addressed board before preview; paid previews must match the current choice.
 * @param agent - Calling conversation.
 * @param args - Existing storyboard tool arguments.
 * @param warnings - Notices from using a verified saved model.
 * @returns Resolves before the normal executor may continue.
 */
async reconcile(agent: Agent, args: Record<string, unknown>, warnings?: Set<string>): Promise<void>
```

Types: [Agent](core.md) · [Session](session.md)

Source: [`packages/jubian/tool-jubian/src/video-session.ts`](../../packages/jubian/tool-jubian/src/video-session.ts)

<a id="ctxsettings--settingsforms"></a>

### `ctx.settings` — `SettingsForms`

Project Config schemas into forms and own optional instance-level UI policy.

```ts cordis-catalog
/** Register the calling plugin instance's page policy without changing its Config.
 * @param presentation Automatic-page policy for this instance; `auto` defaults to true.
 * @param owner Plugin instance the policy belongs to; defaults to the calling fiber.
 * @returns Disposer; register it with the calling plugin's effects.
 * @throws If this instance already has a registered policy.
 */
configure(presentation: { auto?: boolean }, owner: Fiber = this.ctx.fiber): () => void

/** Locate the profile patch for native editing.
 * @returns The existing profile patch path.
 */
prepareDocument(): Promise<string>

/** Read active plugin schemas and their live values.
 * @param options Redaction required for remote callers.
 * @returns Forms keyed by unique profile entry ids.
 */
describe(options?: SettingsDescribeOptions): SettingsDescriptor[]

/** Merge editable fields into an entry's config.
 * @param ns Profile entry id.
 * @param patch Fields to merge.
 * @param expectedRevision Revision returned by describe.
 */
async update(ns: string, patch: object, expectedRevision?: number): Promise<void>

/** Reset all live fields, then set the supplied fields; ordinary config is preserved.
 * @param ns Profile entry id.
 * @param section Complete form values.
 * @param expectedRevision Revision returned by describe.
 */
async replace(ns: string, section: object, expectedRevision?: number): Promise<void>

/** Apply field edits without restating redacted secrets; unsetting an array index removes its element.
 * @param ns Profile entry id.
 * @param ops Ordered form edits.
 * @param expectedRevision Revision returned by describe.
 */
async mutate(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>
```

Source: [`packages/settings/settings/src/index.ts`](../../packages/settings/settings/src/index.ts)

<a id="ctxsettingscontroller--settingscontroller"></a>

### `ctx.settingsController` — `SettingsController`

Host service backing the generated `ctx.remote.settings` namespace. Every remote read uses `redactSecrets: true`, so a `role('secret')` field cannot ride a response. Writes expose the settings service's merge, replacement, and path-addressed operations, and classify every provider refusal as `settings/conflict` or `settings/rejected` with the service's message.

```ts cordis-catalog
/**
 * Describe every registered namespace for a configuration page: redacted
 * layered values plus the serialized schema the page renders its form from.
 * @returns provider writability, local-document presence, and one view per namespace.
 * @throws RemoteError when no settings provider is mounted.
 */
@Remote describe(): SettingsDescribeValue

/**
 * Merge a patch into one namespace's stored user section.
 * @param ns - namespace key to write.
 * @param patch - fields to merge into the user section.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote update( ns: string, patch: Record<string, JsonValue>, expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Replace one namespace's stored user section wholesale.
 * @param ns - namespace key to write.
 * @param section - complete replacement user section.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote replace( ns: string, section: Record<string, JsonValue>, expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Apply path-addressed edits to one namespace's user section, resolved against
 * the section as stored rather than against whatever the caller last read,
 * then answer with that namespace's new redacted view.
 * @param ns - namespace key to write.
 * @param ops - the edits to apply, in order.
 * @param expectedRevision - revision the caller read; `undefined` writes unconditionally.
 * @returns the namespace's redacted view after the write.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async mutate( ns: string, ops: SettingsPathOpView[], expectedRevision: number | undefined, ): Promise<SettingsNamespaceView>

/**
 * Materialize the provider-owned settings document and open it in a native text editor.
 * @param signal - caller lifetime; abort terminates preparation or the native command.
 * @returns confirmation after the native opener accepts the document.
 * @throws RemoteError when no document exists, preparation fails, or opening fails.
 */
@Remote async openSettingsDocument(signal: AbortSignal): Promise<SettingsDocumentOpenValue>
```

Source: [`packages/api/settings-controller/src/index.ts`](../../packages/api/settings-controller/src/index.ts)

<a id="ctxshotscriptvoice--shotscriptvoiceparser"></a>

### `ctx.shotScriptVoice` — `ShotScriptVoiceParser`

Parse authored dialogue from the exact script bytes supplied by the Host caller.

Source: [`packages/drama/tool-shot-script/src/index.ts`](../../packages/drama/tool-shot-script/src/index.ts)

<a id="jubian-events"></a>

### `jubian/*` events

<a id="jubianverify-serial-video-delivery--serial"></a>

#### `jubian/verify-serial-video-delivery` — serial

Verify the staged video, draft and review behind the native archive or formal presentation.

```ts cordis-catalog
/**
 * Verify the staged video, draft and review behind the native archive or formal presentation.
 * @mode serial
 * @param evidence - Native evidence in the session and project that own the serial run.
 */
'jubian/verify-serial-video-delivery'(evidence: SerialDeliveryEvidence): Promise<true | undefined>
```

Source: [`packages/jubian/tool-jubian/src/video-intent.ts`](../../packages/jubian/tool-jubian/src/video-intent.ts)

<a id="settings-events"></a>

### `settings/*` events

<a id="settingsdocument-updated--emit"></a>

#### `settings/document-updated` — emit

One profile entry's form values, availability, or page policy changed. Form clients re-read its schema, resolved values, and revision.

```ts cordis-catalog
/**
 * One profile entry's form values, availability, or page policy changed.
 * Form clients re-read its schema, resolved values, and revision.
 * @param ns Profile entry id.
 * @param revision The entry's new revision.
 * @mode emit
 */
'settings/document-updated'(ns: SettingsNamespace, revision: number): void
```

Source: [`packages/settings/settings/src/types.ts`](../../packages/settings/settings/src/types.ts)
<!-- END GENERATED cordis-surface -->
