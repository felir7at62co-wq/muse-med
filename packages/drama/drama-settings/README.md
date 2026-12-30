---
description: "Short-drama settings for the Web GUI: the durable `drama` settings section (delivery directory, JianyingPro draft root, delivery spec, BGM library, paid image-route row), the Settings page that edits it and per-project Jubian budgets, and its read-only component list; for users and maintainers of the short-drama pipeline."
kind: "package-bundle"
---

# @deepseek-ai/dsh-drama-settings

English | [中文](README.zh.md)

## Summary

Owns the durable `drama` settings section, the **Settings → 短剧** page that edits it, and that page's read-only component list. The section carries the delivery and JianyingPro draft directories, delivery spec, BGM library and paid image route's `gpt-image-2` catalogue row. The Host registers its schema with the settings service; the browser edits resolved values and reports refused writes rather than showing them as saved. Without a saved project budget, Jubian paid calls have no ceiling and the Agent decides; a saved budget stays that project's ceiling. The project tool preserves confirmed specifications, completed tasks and revision history.

## Table of Contents

- [Use this package](#use-this-package)
- [Move production to another project](#project-migration)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

This bundle's `cordis.patch.yml` inserts the row into a profile; the same row can be mounted manually wherever the Web GUI runs. The Host half needs a composed settings provider; without one it registers nothing and the browser half reports the namespace as unavailable.

```yaml
- insert:
    - id: drama-settings
      name: '@deepseek-ai/dsh-drama-settings'
```

The delivery settings use the schema defaults; change them in the page or the same namespace in `$DSH_HOME/settings.yaml`. The desktop composition optionally supplies `standaloneStudioAddress` from `MUSE_LOCALMINIDRAMA_URL`. Set this environment variable to an explicit `http://127.0.0.1:<port>` origin before starting Muse to show **Production studio**. Start a local instance or authorized SSH tunnel first. The address is not saved in the settings document or forwarded to a provider.

With this opt-in, ask Muse in chat to read the saved episode by project ID and episode number and prepare a plan. The `muse_standalone_episode_script` tool only reads saved text after the backend reports generation disabled. Review plans in chat and edit records in the studio. The embedded page cannot submit a chat message or start a generation job.

| Field | Default | Meaning |
|---|---|---|
| `deliveryDir` | empty | Absolute directory finished episodes are delivered to; empty means `<project>/delivery`, the root the delivery template fills (`00成片`, `01主角`, `02海报`, `05剧本&简介`) |
| `jianyingDraftDir` | empty | Absolute root configured in the installed JianyingPro; empty means unconfigured, not an automatically detected directory |
| `deliverySpec` | `1440` × `2560`, `60` fps, `4.6` Mbps | Resolution, frame rate and bitrate floor of a delivered episode |
| `bgmDir` | (empty) | Where a downloaded track lands; empty keeps the published catalogue and the matcher's own download cache as the only source |
| `imageStandardId` | absent | The `gpt-image-2` catalogue row the paid asset-image route buys from, named by that row's own `id`; absent means the route decides for itself, which works only while the account lists exactly one such row |

A section saved by an older version may still carry `seriesBudgetCents`; it loads, the key is ignored, and later writes leave it in place.

### The project bible

Desktop sets `localProjectOnly: true` to allow local title, character, style, episode plan, aspect ratio, delivery and music feedback edits. Historical provider identifiers remain in the project file. The Jianying draft root and delivery settings remain editable in **Settings → Short drama**.

Desktop accepts `changes.jubian_script_id` only for an existing `project_config.json` with official Jubian MCP enabled. Use `drama_project` to preview and then update the first binding or repair `project-bible.md` for the same ID. Each step uses the signed-in Muse account’s official key to call `get_script_detail` and requires the exact project ID. The check only reads the remote project. A change of login, key, plugin instance or local revision requires a new preview. Missing access, conflicting IDs and an interrupted connection prevent the local save. Desktop disables `bind_only`, migration and replacement of an existing ID. Reads and ordinary local edits do not contact Jubian.

With `localProjectOnly` disabled, use the following binding workflow. For an existing remote project with a verified local work directory but no `project_config.json` or `project-bible.md`, `drama_project action=bind_only` with that directory and `changes: { jubian_script_id: <verified ID> }` creates only the local binding. It never overwrites an existing configuration or creates a project bible, budget or delivery defaults. Verify the directory belongs to the remote project before calling it; do not infer ownership from the directory name. On error, reread the same directory's configuration to check whether creation succeeded and verify its ID before retrying; filesystems without hard links report failure. Existing full project setup continues through preview and update.

`drama_project` reads, previews and updates a project in an existing absolute directory. `read` returns `unconfigured` when no structured bible exists, preserves legacy config and exposes current Settings delivery defaults without creating files. New projects record delivery defaults. An older bible may carry a creation-time `initial_budget_cents` record; it still loads and validates and is never a spending limit. Desktop reports `budget.status = unavailable` for a bound project. Hosts with a project budget reader return live `budget` accounting from the same authorization used by paid calls: `source: project` with a saved ceiling, or `source: uncapped` with null `limit_cents` and `remaining_cents` when none is saved. Current budget amounts are not duplicated in editable project JSON; returned Markdown includes the live readback, while the saved bible directs readers to the authorization. Change a ceiling through `jubian_budget` or the project budget editor. `preview` merges confirmed changes and identifies affected stages; `update` requires the same changes/reason, exact `expected_revision` and matching `preview_fingerprint`.

`project_config.json` is authoritative. Its `project_bible` stores style, explicit visual medium, aspect ratio, exact video model/platform/generation resolution, independent delivery pixels/fps/bitrate, flexible episode plans, optional character identities and approved voice descriptions, stable package-to-storyboard mappings, completed task references and revision history. Style is free text and preserves a confirmed custom answer. The top-level `jubian_script_id` and `delivery.max_effective_chars_per_shot` remain available to existing consumers. Other legacy fields survive updates. Existing project and package bindings cannot be silently replaced; completed task references append without erasing earlier records.

`bgm_feedback` appends explicit user decisions scoped to this project and similar `context_tags`, not a global blacklist. Each record requires a unique immutable `feedback_id`, `track_id` or `source_sha256` (64 hex characters, optionally prefixed `sha256:`), `decision` (`accept` or `reject`), nonempty text tags, `reason` and a valid ISO `recorded_at` with an explicit timezone. Optional `episode` is a positive safe integer; `user_quote` preserves exact nonempty words. The caller supplies the known feedback time and must not record Agent taste as user feedback; storage validates fields, not authorship. A later explicit change of mind appends a new ID after the old record. Replaying the identical record is idempotent; changing its ID-bound contents fails. Omission and `[]` preserve history. Feedback changes suggest draft/export review without deleting completed work or authorizing paid regeneration.

Each character may record a project-owned `role_class` of `lead`, `important_support`, `support`, or `extra`. Host workflows use it to search the public character-reference library for leads by default and require a story-specific reason for any other role; catalog metadata never decides role importance or grants use permission.

`changes.delivery.draft_style` records confirmed editable-draft typography through the same preview and revision-protected update. Each supplied draft-style section replaces the previous section as a whole; `{}` resets it to exporter defaults after preparation, while omission preserves it. These are editor UI units, not formal-render pixels. The [renderer reference](../tool-episode-render/README.md#project-draft-style) defines accepted fields and timeline priority. Recording a requested font neither downloads it nor verifies resource availability or licensing; the exporter reports its actual fallback for review.

`changes.delivery.subtitle_visual` records a confirmed versioned subtitle target through the same preview and update flow. The supplied section replaces the old section as a whole; `{}` restores legacy styling after re-preparation, and omission preserves the current target. The [renderer reference](../tool-episode-render/README.md#subtitle-visual) defines reference-canvas fields and preview boundaries. Formal-render pixels and editor UI values remain separate; saving a target does not certify matching output or editable burned-in text.

`changes.delivery.subtitle.require_speech_coverage` and `require_no_punctuation` opt into independent subtitle archive checks. Update them through preview and update; each omitted rule and the existing typography are preserved. Prepare a fresh timeline so it records the selected requirements.

`changes.delivery.require_source_review` requires current package review and selected source evidence. `changes.delivery.audio.require_music_decision` requires an explicit music decision tied to the mix. Update the independent flags through preview and update. Changing the audio flag preserves existing gains.

`visual_medium` accepts `animation_3d` and `photorealistic` independently of free-text `style`. Animation drafts and final renders add no ending or watermark; photorealistic deliveries retain both. Missing legacy values are preserved and reported as unresolved with legacy marked delivery, never guessed from style text or aspect ratio. A medium change is revisioned and marks asset, shot, video, draft and export stages for review without deleting completed tasks. The [project bible skill](../skills/skills/tweet-drama-project-bible/SKILL.md) owns explicit selection and the [renderer](../tool-episode-render/README.md) owns timeline snapshots and policy enforcement.

Each character's `voice_profile` can bind an approved audio asset using `reference_audio` (HTTPS URL), `reference_audio_asset_id`, `reference_audio_sha256` (64 hexadecimal characters) and `reference_audio_duration_seconds` (measured, greater than zero and at most 15). Replacing a bound reference requires all four fields together; costume changes and omitted voice fields preserve the current voice. Setting `reference_audio: null` in a reviewed update removes all four reference fields while preserving the description and speaker ID; null is not stored. Legacy unbound path or ID references remain valid. The [voice continuity skill](../skills/skills/tweet-drama-voice-continuity/SKILL.md) owns audio-library readback, sample approval and original-card binding; storing these fields does not verify remote media or replace listening.

`voice_profiles` stores separate life-period voices of the same `character_id`, such as child and adult. Each entry has a unique nonempty `voice_period_id`, optional `label` and the same flat voice fields; a new period requires `description`. Updates merge by period ID, preserving other periods and the legacy `voice_profile`. Omission and `[]` do not remove periods. `reference_audio: null` clears only that period's reference fields. Costume and emotion changes do not establish a different voice period. Deletion inspection reports each referencing period independently.

The tool atomically replaces JSON under an exclusive project writer lock and then atomically replaces its derived `project-bible.md`. Both replacements request mode `0600` and use the shared atomic rename with bounded retries for transient Windows interference. Official bindings check for local revocation before each JSON rename attempt. A persistent failure preserves the old target bytes. Paths containing symbolic links or junctions are refused. A stale file, altered preview, invalid field or held lock fails before either output changes. If Markdown rendering fails after the JSON commit, the error names the committed revision; read the config before retrying. An abandoned `.project-bible.lock` requires inspection before manual removal. Video choices need live Jubian catalogue and preparation validation; stored voice guidance does not guarantee a provider can force the same generated voice.

<a id="project-migration"></a>
### Move production to another project

With `localProjectOnly` disabled, for an explicitly requested move to a different Jubian project, first verify both remote project IDs and create a separate empty local target directory. Call `drama_project action=preview` with `project_dir` set to the target, `migration_from: { project_dir: <source directory>, script_id: <source ID> }`, and `changes.jubian_script_id` set to the different target ID. Apply that preview with the same `migration_from`, changes and reason, plus its `expected_revision` and `preview_fingerprint`. The preview also binds the source revision; changed source data requires a new preview. Ordinary updates still reject replacement of an existing project binding.

Migration initializes the target from portable creative, generation, delivery and episode settings, stable character identities and voice descriptions. It excludes source asset IDs, audio references, package bindings, completed tasks, budget records and revision history. The source directory remains unchanged. Migration does not copy or create remote projects, assets or storyboards; verify and register target-project references separately before binding them. Continue production from the target directory only after rereading its `jubian_script_id` and reviewing the target mappings.

### The Settings page

Before draft creation, the Agent calls `drama_draft_dir` without arguments. A ready result provides the existing absolute, readable and writable editor root as `path`; an empty setting returns `unconfigured`. Missing or invalid roots require `ask_user_question` for the installed editor's actual draft root. Passing that answer as `path` validates it, saves only `jianyingDraftDir` with revision protection, and confirms the saved value. Draft generation consumes the returned path and refuses existing draft names; valid saved roots require no repeated question. Earlier writing and production steps do not depend on this setting.

**Settings → 短剧** shows the delivery and JianyingPro draft directories, four delivery-spec numbers and the BGM library. The optional Jubian controls add the asset-image route and the project budget group. Every group shows the resolved value. A blank path box uses the schema default; for JianyingPro, that is an unconfigured root, and its placeholder asks for the editor's real directory instead of showing another person's path.

**保存** compiles the form into one atomic namespace write and reports what happened: `已保存。`, the failure line when the host kept a different section, or a validation line when a numeric field or the image route is invalid (nothing is sent in that case). **恢复默认** clears the displayed fields in one write. The project budget group requires the `jubianBudget` Remote namespace and the paid image picker requires `jubianImage`. A field that already holds its default stays cleared rather than storing a copy of it, so the user layer never says something it does not mean. A read-only settings document disables both buttons and says why.

The project budget group reads an exact Jubian project ID, shows its actual ceiling, spent and reserved amounts, and saves a user-entered total using the same revision-protected authorization writer as chat. A project without a saved ceiling shows no ceiling, and its paid calls are not capped. Saving takes effect on the next paid claim without restarting; it preserves spending and refuses stale revisions or a ceiling below accounted spending. Refresh rereads actual data. Restoring Settings defaults does not clear project authorizations.

### The asset-image route

The account catalogue lists `gpt-image-2` once per platform at its own price, and a paid `image_generate` refuses to choose between them: without a pinned row it fails and names every candidate. This group pins one. The select offers 不指定 plus one option per `gpt-image-2` row — `KU_AI · 0.12 元/条 · #66` — read live through the `jubianImage` Remote namespace that `@deepseek-ai/dsh-tool-jubian` owns, so the token behind the read never reaches the browser. A row the section pins but the catalogue no longer lists stays selectable as `#66（当前目录里没有这一行）`, and saving never drops it: a list this page could not read is not permission to clear a choice somebody made. With the route provider mounted, the picker reports a failed catalogue read or an empty catalogue.

Pinning a row here beats the tool row's own `imageStandardId`/`imagePlatformId` config, because the page is the only surface that can show each candidate's price.

### The component list

The page ends with the composition, in pipeline order, and what the read-only plugin inventory reports about each package right now: `@deepseek-ai/dsh-tool-shot-script` (`drama_shot`), `@deepseek-ai/dsh-perception-bgm` (`bgm_match`), `@deepseek-ai/dsh-tool-bgm-compose` (`drama_bgm`) and `@deepseek-ai/dsh-tool-episode-render` (`drama_render`). The matcher is an independent plugin rather than part of the drama packages; its row says so, and the BGM **directory** is a separate setting above it.

The shot-script row is labeled “Shot-script checks and package suggestions (drama_shot)”. Muse Short Drama configures its [advisory review mode](../tool-shot-script/README.md#review-modes); the settings page neither selects this mode nor turns content warnings into a blocking check.

Each row carries one status: 已加载, 启动中, 加载失败, 按条件加载, 未加载, 清单里没有, or 无法查询. The page reads `pluginInventory` — the Host's read-only Loader and preset projection — through `ctx.get`, so the namespace is optional: a deployment that composes no inventory shows 无法查询 for every package plus the note that these packages load with the short-drama preset or the host cordis patch. Silence is never rendered as `已加载`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The Host imports `defineTool` through a peer dependency on `dsh-tools`; the deployment supplies the same instance used by its tool registry. Client and type-only imports remain development dependencies.

| File | Role |
|---|---|
| [`src/settings.ts`](src/settings.ts) | Shared by both faces: the namespace, the field names, the defaults, and the schemastery schema the Host registers and the browser validates against |
| [`src/project-bible.ts`](src/project-bible.ts) | Authoritative project data, guarded change previews and readable Markdown rendering |
| [`src/index.ts`](src/index.ts) | Host half: exports the row's own `Config` and, under `ctx.inject(['settings'])`, `settings.configure({ auto: false })` — the settings service owns the `drama-settings` namespace |
| [`src/client/index.ts`](src/client/index.ts) | Browser half: one `ctx.configForms.get('drama-settings')`, the dictionaries, the page registration, and the optional inventory and image-route probes |
| [`src/client/section.ts`](src/client/section.ts) | The page's draft compiler: form values to a section, a section plus the current one to path operations, and the "did it land" verdict |
| [`src/client/routes.ts`](src/client/routes.ts) | The paid image route's rows as the page reads them: what one `jubianImage.routes` answer means, including the two ways it can carry none |
| [`src/client/components.ts`](src/client/components.ts) | The composed packages and the fold from one inventory answer to the status each row shows |
| [`src/client/DramaSettingsSection.tsx`](src/client/DramaSettingsSection.tsx) | The Settings page component, the route picker and the component list included |
| [`src/client/locales.ts`](src/client/locales.ts) | The page's copy, including every component role and status label |

The page registers through `ctx.slots.inject`, which waits for the Settings shell to declare its slot and removes the contribution when that declaration collapses.

The Client build inlines `RemoteError` from its declared `@deepseek-ai/dsh-typert-protocol` build dependency. The built-artifact smoke `tests/built-client.e2e.ts` activates the generated `lib/client.js` through the production module table with the shipped platform modules; run it after the Client build with `node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts packages/drama/drama-settings/tests/built-client.e2e.ts` from the repository root. It skips when the Client artifact is absent.

The write verdict is read, not assumed. The settings scope does not throw when a write is refused — it recovers the host's current state and settles — so [`section.ts`](src/client/section.ts) compares the resolved section with the intended one, which is the same snapshot the page renders: a write that did not land reports a failure, and one that did reports the values the host stored.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the surfaces above are not enough. They move from this package's settings section to the seam that stores it and the rows that read it.

- [Settings subsystem reference](../../../docs/subsystems/settings.md) — namespace registration, the defaults → composition base → user layer resolution, and the browser transport a page writes through.
- [ui-settings](../../client/ui-settings/README.md) — the `configForms` service this package reads its form from and the Settings shell it registers into.
- [drama-gate](../../guard/drama-gate/README.md) — the tool-dispatch gate that owns the pipeline's hard rules.
- [dsh-tool-jubian](../../jubian/tool-jubian/README.md) — the package that owns the `jubianImage` namespace this page lists the payable rows over, and the tool row whose `imageStandardId` config is the fallback pin.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schemas when settings and tools are available

#### What the model sees

The package contributes `drama_draft_dir` and `drama_project` when both services are composed; see the [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-drama-settings). An opted-in studio also contributes `muse_standalone_episode_script`, which accepts a project ID, episode number and optional character offset, then returns saved script text in logged tool results. The package adds no system-prompt text.

#### Token effect

Registered tools add a fixed schema cost. Settings values and project data do not enter those definitions. The optional episode reader returns at most 12,000 UTF-16 code units of script text per call.

#### KV Cache effect

The registered definitions form a stable repeated prefix. Mounting, unloading or changing a tool definition can change that prefix; editing Settings or project files does not change these schemas.

### Draft directory tool results

#### What the model sees

`drama_draft_dir` returns JSON with `status` and `path` through logged tool results. An empty setting returns `unconfigured` with an empty path; a valid existing editor root returns `ready` with its normalized absolute path. Saving changes only `jianyingDraftDir`; the tool creates no directory or draft.

#### Token effect

Each call appends a compact status and path result. Its size depends on the host path; a Settings-page edit has no direct token effect until a tool reads the value.

#### KV Cache effect

Tool results append to the transcript and preserve its existing prefix. A directory edit changes subsequent result tokens; it does not replace earlier logged results or issue a separate model request.

### Project bible tool results

#### What the model sees

`drama_project action=read` labels the source as `project_identity.source = local`. Only an explicit `jubian_script_id` in `project_config.json` yields `project_identity.jubian.status = recorded` with the corresponding `script_id`. Without it, the status is `unbound`. A directory can have a binding even when the bible is `unconfigured`. This read leaves `account` and `video_project` at `not_checked`. Verify account ownership and any Muse video project separately. `drama_project` returns the current config, project paths, exact file revision and current Settings defaults. A preview adds the proposed config, review fingerprint, changed fields, affected stages and readable Markdown; an update returns the committed config and its new revision. A migration also reports the source directory, project ID and revision, the target ID, inherited fields and excluded record groups. Results use the standard JSON text presentation. The [project bible skill](../skills/skills/tweet-drama-project-bible/SKILL.md) owns grouped startup questions and the existing Jubian workflow.

#### Token effect

Calls append data-dependent JSON. Config size grows with character profiles, stable package mappings, completed tasks, BGM feedback and revision history; previews also include the proposed config and its Markdown projection.

#### KV Cache effect

Read, preview and update results append to the transcript without replacing prior results. Project or Settings changes affect later result tokens; the package issues no independent model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits mark where the package is deliberately incomplete or needs the operator's cooperation. They are current constraints, not a task backlog.

- **Project previews report impact without changing production state** — the workflow owns stale-stage reconciliation and real media QA. The project tool records catalogue selections and approved voice guidance. The official project check verifies read access only. It grants no spending authority and makes no promise about voice consistency or support for reference audio.
- **The Settings page accepts path strings** — it does not check existence or expand environment variables. `drama_draft_dir` validates the draft root on the host before returning it for generation; this cannot prove which directory an editor is configured to use, so the user supplies that location. The episode renderer does not create native drafts.
- **Delivery changes do not rewrite existing outputs** — prepare a new timeline and rebuild the affected draft and export after a confirmed medium or canvas change. Source media remain unchanged; the delivery policy controls added ending and watermark elements only. The renderer retains its own bitrate floor.
- **The defaults are the package's** — a deployment that wants different defaults edits the schema; the composition declares no `base` layer for this namespace, so there is exactly one home for each default. The flip side is that an upgrade may change a default a deployment was relying on, which is why the page shows every resolved value.
- **A blank path box clears its override** — the resolved `deliveryDir` then means `<project>/delivery`; the resolved `jianyingDraftDir` stays empty and does not identify any installed editor directory. Neither path is validated against the host by this page.
- **The component list is only as good as the inventory it reads** — the status comes from `pluginInventory`, which a deployment may not compose; the page then reports every package as 无法查询 rather than assuming anything. Even with an inventory, a package mounted under a different module specifier than the one listed reads as 清单里没有, and a preset row that is only conditionally enabled reads as 按条件加载, because the Loader owns that decision. When two compositions name the same package — two presets, or a preset and the host Loader — the row with a fiber phase answers, because the mounted composition is the one a session can run; the page shows one row per package without saying which composition supplied it.
- **The route picker is only as good as the catalogue read** — the rows come from the `jubianImage` namespace, which belongs to `@deepseek-ai/dsh-tool-jubian`; a deployment without the provider hides the picker, and a failed catalogue read reports its reason. The stored pin survives all of that: what the page cannot read, it also never clears.
- **The stored row id is not checked against the catalogue at write time** — the schema accepts any positive integer, so a row id typed or written into the document directly is stored even when the account never listed it. It fails loudly at the next paid call, which names every candidate instead of buying from a row nobody selected.
- **The component list names packages, not capabilities** — it says which plugins a production is composed from, not whether a later step will succeed: a loaded `drama_render` does not mean the delivery spec is achievable, and the row's role text is one sentence rather than live configuration.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published because this row owns no independent lifecycle stream: it registers one settings namespace and one slot contribution against a slot it does not declare, and the HMR-safety specs prove that disposal removes both.
