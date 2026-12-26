---
description: "The model-facing skill catalog and loader tool for users and maintainers understanding what agents see, or configuring the session skill catalog."
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-skill

English | [中文](README.zh.md)

## Summary

Agents can discover and load skills during a session. Before the first request, when model-invocable skills exist and the `skill` tool is visible, they receive a durable catalog of available skill names and capped routing summaries, and can use the `skill` tool to load full instructions. Users can invoke a user-invocable skill with `/name`, which injects the same instructions into that step. Catalog changes append a complete replacement, including an empty catalog that retires old names; configure `catalogDescriptionMaxLength` to limit each summary.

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

Skill discovery, catalog updates, and explicit skill invocation use the Session's current working directory.

Mount the plugin alongside the skill registry to give agents a session skill catalog and the `skill` loader tool. It requires `ctx.agents`, `ctx.tools`, and `ctx.skills`.

### When to choose it

Use it when agents should discover and load skills during a session. Skip it when skill loading is handled by another consumer or not needed at all — without it, providers and the registry still work, but nothing renders a catalog or a tool for the model.

### Mount and configure

Load the plugin together with the skill registry and at least one provider. Configure the catalog summary length and scoped-loader catalog ownership below.

```yaml
- name: '@deepseek-ai/dsh-skill'
- name: '@deepseek-ai/dsh-skill-filesystem'
- name: '@deepseek-ai/dsh-tool-skill'
```

| Field | Default | Meaning |
|---|---|---|
| `catalogDescriptionMaxLength` | `500` | Maximum length of a normalized routing summary in the session catalog; minimum 3 |
| `scopedCatalogOwner` | `false` | Let this scoped loader own its catalog across other tool-skill instances and recheck its visibility after discovery |

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-skill) is the exhaustive source for every accepted field.

A skill with a distinct, nonblank `whenToUse` publishes `When to use: <whenToUse> Description: <description>` as its routing summary. Whitespace is normalized; a blank hint or one identical to the normalized description keeps the description alone. `catalogDescriptionMaxLength` caps the complete summary, so a long trigger can consume the budget and omit the description. Durable catalog entries record that same summary in their existing `description` field.

### Recover a task skill

Set `taskSkills` to the skill names that select mutually exclusive task phases. Successfully loading one through the native `skill` tool or a direct `/name` selects it for that Session. A supporting skill leaves the phase active. Use `end_task_skill` when work ends or is cancelled. After resume or compaction the next request restores missing instructions only when the same provider still serves the same body and permits the original invocation. An opaque resource description can identify a release and its attachments, so the full rendered block must also match. A local resource directory may move. `taskSkillMaxChars` bounds the restored contribution (default 8,192 characters). Larger skills receive a reload notice. An empty list disables phase tracking. Earlier unmarked loads and copied history alone do not select a task. With `*` in `taskSkills`, every skill the model or user loads is a task skill. `taskSkillLimit` defaults to 1, where loading another task skill replaces the current one; with a larger value those skills stay in effect together and are restored separately, the oldest is released when the limit is exceeded, and `taskSkillMaxChars` applies to each skill. `toolSkills` lists tool calls that run only while their task skills are in effect: `tools` holds exact tool names or a prefix ending in `*`, and `arguments` optionally narrows a rule to calls whose named top-level arguments are strings equal to one of the listed values. Every rule that matches a call applies, so one call can require several skills. A call made while a required skill is not in effect is refused, also after `end_task_skill` released the skill. The refusal names the missing skills, and the Agent’s next step adds them to the conversation as skill invocations; they are then in effect and restored like any task skill, and the model repeats the same call with the same arguments after reading them; calls sent in the same step as the refused one are refused alike, and the refusal says so. A required skill that loading the others would release is loaded again with them. A missing skill that is gone, or that the model or the user may not load, is not added; the next refusal gives the `skill` call (`name`) that loads it if the catalog lists it, and otherwise to tell the user that the tool cannot run. Rules apply only to Agents whose `skill` tool comes from this loader. Plugin load fails for a rule naming a skill outside the task skills, for a named argument without a name or nonempty values, and when the rules that share one tool name require more skills than `taskSkillLimit`; that count ignores `arguments`.

The Session controller's `session/fork-created` event transfers the task active at the selected cut. Later work in the parent stays there. A new conversation starts independently. A Host continuing a live conversation can also emit `task-skill/carry` with the departing and continuing Agents. Their shared loader checks each active skill against the same version and permission rules on the next admitted step. Each transfer also requires user invocation permission because the destination records a skill invocation. An unavailable version produces a notice for the model and leaves the skill inactive. Until the continuing Agent loads it explicitly, a tool that requires it reports the missing version instead of loading a replacement. An explicit `/name` selects the current version once and takes precedence over a pending transfer of that name. Agents using different loaders do not transfer skills.

A same-name lookup cannot replace an active provider or opaque edition. If the selected version fails revalidation, calls requiring it stop. Other work can continue. End the selection or start a new task to choose a different edition. The loader passes each verified method’s metadata to the Host so it can check the attachments of the remaining methods independently.

The loader tracks the task start from committed Session events. A fork starts after its inherited prefix. Evicting the oldest skill at the preset limit keeps the same task. Releasing the last skill closes the selected task. Its successor starts at the next event. A provider can [query the task](../skill/README.md#what-the-registry-gives-you) during discovery and loading. The source of a pending transfer is available until the receiving step consumes it. Providers that need the same edition after a restart must bind it to the destination task while loading.

With `taskSkills` enabled, `select_skill_task` separates projects in the same conversation. Use `new` with a distinct `task` label before loading a different project's first skill. Give the unnamed previous project a label with `previous` if needed. Use `list` to see local labels and `resume` with an exact label to restore a paused project. Each project retains its own task start and skill versions. Only a project with active skills can be paused. Ordinary follow-ups need no selection.

To continue another conversation in a fresh one, use `sources` only when requested. Each call inspects at most five conversations and checks at most five tasks. Pass `nextCursor` as `cursor` for the next page. Only authorized tasks in the same workspace are offered. Use `continue` with the selected page's `task` reference before loading skills. Ask which project to use if the choice is ambiguous. References expire on selection, page replacement or Agent disposal. Selection rechecks access and the original task. Missing access, an invalid reference or a changed task prevents transfer.

### Selected source summaries

`catalogSourceLimits` defaults to an empty map. A configured source is shortened only when its complete, model-invocable directory exceeds that source’s positive entry limit; other sources keep every summary. Desktop creation configures only `muse-market: 12`. A shortened catalog records `bounded: true` independently of discovery completeness and tells the model to query the metadata-only `skill_catalog` tool for the full permitted directory. No truncation preserves the existing catalog text, digest and admitted tool set.

`catalogPageSize` defaults to 20 and accepts integers from 1 through 100. `skill_catalog` accepts optional `query`, `limit` and a transparent `cursor` containing `version`, `sessionId`, `digest`, normalized `query` and `offset`. Its response contains `entries`, `totalMatched`, `catalogComplete: true` and an optional `nextCursor`. Entries contain names, descriptions, sources and optional routing hints, never instruction bodies or resource paths. Cursors name one Session and directory observation; a stale or foreign cursor is rejected, and incomplete discovery returns an explicit error. Exact Skill loading still applies the existing invocation policy.

### What the model gets

- **A session catalog.** When model-invocable skills exist and the `skill` tool is visible, the agent receives a durable user-role message before its first request, listing each skill's name and a capped routing summary; the message tells the model to load a skill with the tool before acting on it, and never to infer instructions from the summary alone.
- **A loader tool.** The model calls `skill` with the exact skill name and receives the full instruction body plus resource guidance in a canonical `<skill_content>` block; the result is retained as ordinary tool history.
- **Explicit user invocation.** While this exact `skill` tool is visible, a `/name` token in direct user input that names a user-invocable skill injects that skill's instructions into the step, without the model having to load it.
- **Live catalog updates.** Later changes to membership, routing summaries, or visibility append a complete replacement catalog; removing every skill appends an empty catalog that retires older names.

### Observable success and failures

Loading a listed skill returns its full instructions; the model sees one canonical shape whether the load came from the tool or from a user's explicit invocation. An invalid name reports `Error: invalid skill name "<name>"`, an unknown name reports the skill is unknown or no longer available, and a skill disabled for model invocation reports it is not available for model invocation. The catalog is omitted entirely when no catalog was ever published and either discovery is complete with no model-invocable skills or the `skill` tool is hidden or shadowed; after a catalog has been published, either visibility loss — the `skill` tool hidden or shadowed by a same-name scoped tool — or removal of every skill instead appends an empty catalog that retires older names.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains how the catalog and the invocation boundary are built; the observable behavior is fully covered in [Use this package](#use-this-package) and the Model Experience section below.

### Design concept

The package is built on two ideas. First, the catalog is a durable projection, diffed by a digest over the published entries and completeness rather than the rendered prose, so the `<system-reminder>` framing can never force a republish and consumers never re-parse the `<available_skills>` block. Second, one canonical rendering serves both load paths — the tool result and the user-explicit injection — through `renderSkillContent` shared from `dsh-skill`, so the model sees the same `<skill_content>` shape regardless of who initiated the load.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: tool registration, catalog and gesture pre-step listeners, rendering and digest |

### Catalog lifecycle

At each eligible `agent/pre-step`, the plugin snapshots the calling session's skill catalog, applies exact `skill` tool visibility, filters to model-invocable skills, and compares a digest of the entries against the newest visible `skill-catalog` message in the session log. When the digest changed, it hands the `enter` decision a durable user-role message containing the complete replacement catalog; an empty replacement explicitly retires earlier names. An incomplete provider snapshot retains an existing visible last-good catalog. Without one, the step discovers again up to `initialCatalogRetries` times (default 3), waiting `initialCatalogRetryDelayMs` (default 250) before the first try and twice as long before each next one, because Sessions that start together can change the catalog while another one reads it; when discovery is still incomplete, preparation fails explicitly before dispatching a model request, and the next user retry attempts discovery again. When `skill_catalog` is conditionally available, discovery starts before tool admission and shares the same retry budget with preparation. `initialCatalogRetries: 0` disables the retries. The visibility check compares against the exact tool definition this plugin registered, so an unrelated scoped same-name shadow removes both the schema and its guidance. A visible active loader with `scopedCatalogOwner: true` owns the catalog for its skill registry and rechecks visibility after discovery; other instances leave that catalog intact. Without this opt-in, an ancestor treats a nested loader as a same-name shadow. The plugin works mounted globally or inside one agent's composition.

### Invocation boundary

The `/name` gesture listener scans only claimed user messages while this plugin's exact `skill` definition is visible: a whitespace-bounded token naming a user-invocable skill in the workspace catalog injects the same `<skill_content>` rendering as a `user`-role instructions context appended after every other injection. It rechecks tool visibility after loading, so a hidden or shadowed consumer cannot inject stale instructions. Unknown names and user-disabled skills stay ordinary prose. This is the only entry point for `disable-model-invocation` skills, which the catalog and the `skill` tool never expose.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the registry vocabulary behind the catalog to the exact tool schema and the design rationale.

- [Skill subsystem reference](../../../docs/subsystems/skills.md) — the registry and provider vocabulary behind the catalog.
- [skill package](../skill/README.md) — the registry and the shared `renderSkillContent` rendering.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-skill) — the exact `skill` schema the model receives.
- [User-explicit skill invocation Agent Note](../../../.agents/notes/archived/feature/2026-08-08-user-explicit-skill-invocation.md) — the `/name` gesture design.

-----

<a id="model-experience"></a>
## Model Experience

### Session catalog

#### What the model sees

If model-invocable skills exist and this exact `skill` tool is visible, the agent receives the catalog template below as a durable user-role message before the first request, with one data-dependent entry per sorted skill. Later changes to membership, routing summaries, or visibility append a complete replacement using the same `<available_skills>` envelope; deleting every skill appends an empty envelope with an explicit instruction not to use older names. The template's closing sentence is the rule against double-loading: the user-explicit gesture boundary (the pre-step listener below) injects the same `renderSkillContent` output (shared from `@deepseek-ai/dsh-skill`) inline, and the catalog tells the model to follow that block instead of re-loading the skill through the tool; the replacement-catalog template carries the same anti-double-loading rule in both arms, including the emptied catalog.

##### Skill catalog template

```markdown
<system-reminder>
A skill is a reusable set of task-specific instructions. The following skills are available in this session:

<available_skills>
- `<name>`: <normalized-and-capped-routing-summary>
</available_skills>

If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.
A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.
</system-reminder>
```

#### Token effect

Repeated input cost scales with skill count and `catalogDescriptionMaxLength`; no initial catalog tokens are sent when discovery is complete and empty or the tool is hidden or shadowed. Each published entry change adds one retained replacement message; incomplete discovery adds no catalog tokens. Restored incomplete catalogs remain readable and are replaced after complete discovery.

#### KV Cache effect

The initial durable catalog is appended after the existing reusable prefix. Dynamic changes are append-only history after that catalog, so earlier reusable tokens stay intact while each newly appended catalog and later turns form a new suffix. A new or resumed instance with a changed digest may affect cache reuse from the newly appended catalog position.

### Tool schema

#### What the model sees

The model sees the generated [`skill` schema](../../../docs/tool-catalog.md#deepseek-aidsh-tool-skill).

#### Token effect

Fixed schema cost per request where the tool is visible.

#### KV Cache effect

Prefix-stable while the tool definition and visibility are unchanged. Shadowing, restrictions, or plugin lifecycle changes may invalidate reuse from this schema.

### Tool result

#### What the model sees

A successful call uses the result template and the provider-managed, directory, URL, or opaque resource guidance below.

##### Skill result template

```markdown
<skill_content name="<escaped-name>">
<skill_resources>
<resource-guidance>
</skill_resources>

<skill_instructions>
<provider-owned-instruction-body>
</skill_instructions>
</skill_content>
```

##### Provider-managed resource guidance

```markdown
Resources for this skill are managed by provider "<provider>".
Load referenced resources only as needed.
```

##### Directory resource guidance

```markdown
Base directory for this skill: <path>
Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.
```

##### URL resource guidance

```markdown
Base URL for this skill: <url>
Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.
```

##### Opaque resource guidance

```markdown
Resources for this skill: <description>
Load referenced resources only as needed.
```

#### Token effect

Loaded instructions are data-dependent tool-result tokens, resent on later steps until compaction; no duplicate `agent.inject()` copy is made.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### Tool errors

#### What the model sees

By default, invalid or stale selections return `Error: invalid skill name "<name>"`, `Error: skill "<name>" is unknown or no longer available`, or `Error: skill "<name>" is not available for model invocation`. A provider can supply a safe explanation for an unavailable skill through `skills/load-problem`. Provider-thrown lookup text is data-dependent and receives the same `Error: <message>` wrapper.

#### Token effect

Only a failing call adds these retained tokens.

#### KV Cache effect

Append-only; newly visible content follows the reusable request prefix and does not invalidate existing KV-cache entries.

### User-explicit invocation injection

#### What the model sees

A whitespace-bounded `/name` token anywhere in a claimed user message, naming a user-invocable skill in the workspace catalog, injects that skill's full `<skill_content>` rendering (the exact result-template shape above) as a `user`-role instructions context appended after every other injection of that step — background first, the material to act on last. This plugin's exact `skill` tool must remain visible through loading; a hidden or same-name shadowed tool contributes no invocation instructions. Only direct user input is scanned, the check runs on the loaded definition, and unknown or user-disabled names stay ordinary prose. This is the sole entry point for `disable-model-invocation` skills, which the catalog and the `skill` tool never expose; the catalog's closing sentence tells the model to follow the injected block instead of re-loading it.

#### Token effect

Each gesture adds one rendered skill body to that turn as injected context — the same size as the tool result for the same skill, paid deterministically at the user's request instead of at the model's discretion. Repeated gestures for one skill within one step inject once.

#### KV Cache effect

Append-only; the injection lands after the reusable request prefix inside the step's message batch and does not invalidate existing KV-cache entries.

### Metadata directory queries

#### What the model sees

A source-limited catalog identifies itself as selected summaries and exposes `skill_catalog` only through its owning loader. Complete metadata pages contain every permitted match, including names omitted from the selected summaries; the normal `skill` call still checks invocation permissions before loading a body. Partial discovery refuses a directory query, while stale, foreign and invalid cursors return structured `SkillCatalogError` codes.

#### Token effect

The initial selected summaries reduce catalog tokens for configured sources. Each queried page adds retained metadata tool-result tokens; instruction bodies are added only by a separate permitted load.

#### KV Cache effect

An unchanged selection preserves its catalog prefix. A changed selection appends a replacement; directory results append ordinary tool history.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the catalog or the loader is a poor fit. They are current package constraints, not a task backlog.

- **The catalog omits source and provider metadata** — names and capped routing summaries do not identify the provider or resource location.
- **Loaded instruction bodies have no size cap** — a provider can return a skill large enough to consume substantial next-step context; only catalog routing summaries are truncated.
- **Resources are guidance, not attachments** — the tool reports a base directory/URL/opaque hint but neither enumerates nor fetches referenced files for the model.
- **Loading is one-shot text** — there is no partial, streaming, or cached-content handle when a remote provider is slow or a skill body is large.
- **Catalog replacement is whole-list** — one changed name or routing summary appends every visible summary; this keeps stale-name retirement explicit but costs tokens proportional to the catalog.
- **Bodies are not versioned** — body-only edits do not change the catalog digest or notify the model; a later tool call reads the current provider content while earlier tool results remain historical facts.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
