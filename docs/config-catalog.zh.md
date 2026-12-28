<!-- 由 scripts/gen-config-catalog.ts 生成——请勿手工编辑。
     运行 `pnpm run gen-config-catalog` 重新生成。 -->

# 插件配置目录

[English](config-catalog.md) | 中文

每个 `config:` 块均可由 `cordis.yml` 条目设置：针对每个可加载的 harness 包，原样列出其 `apply` 函数或服务构造函数接收的配置声明（包括 JSDoc），并附上所有引用类型——包内类型直接粘贴，其他类型则提供链接。粘贴的内容是插件声明的完整配置类型——运行时 schema 有意排除的字段是仅供运行时使用的 seam（其自身的 JSDoc 会如此说明），不能通过 `cordis.yml` 设置。这是以**部署**为轴的参考文档——插件作者所依据的连接方式请参阅各[子系统页面](subsystems/core.zh.md)中的生成 `cordis-surface` 区域，面向模型的工具 schema 请参阅[工具目录](tool-catalog.zh.md)，而 [subsystems/](subsystems/core.zh.md) 则记录了这些声明所引用的类型。

本文件的两种语言版本都由源代码（`scripts/gen-config-catalog.ts`）生成，并通过 `pnpm run verify-config-catalog`（`doc-sync` 的一部分）验证新鲜度——请勿手工编辑。声明块使用 `ts config-catalog` 围栏（doc-typecheck 会跳过它，因为单独引用导入项的声明无法独立编译）。生成器还会将运行时 schemastery schema 与粘贴的声明进行交叉核对——每个经 schema 验证的键（包括嵌套键）都必须能在声明的配置类型中找到——因此，粘贴内容无法隐藏加载器接受的字段。

每个包的条目用三个标识符标注：`inject` 列出插件注入的服务键，其 `cordis.yml` 树还必须加载这些服务的提供者；`refs` 列出声明引用、但未粘贴在此处的类型；`source` 链接到声明配置的源文件。范围限定为 harness 层级（`packages/`）；配置树还可能加载的 vendored cordis 插件（控制台日志记录器等）固定为上游源代码（参见 [vendoring policy](../vendor/README.md)），未收录于此目录。

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-acp -->
<a id="deepseek-aidsh-acp"></a>

## `@deepseek-ai/dsh-acp`

- `inject`: `agents` · `llm` · `sessionPersistence` · `sessions`
- `refs`: `Stream` (`@agentclientprotocol/sdk`)
- `source`: [`packages/acp/acp/src/index.ts:74`](../packages/acp/acp/src/index.ts)

```ts config-catalog
/** Plugin config: the provider/model selection used for each ACP-created agent. */
export interface AcpConfig {
  /** Provider route for created agents. */
  provider?: string
  /** Model name for created agents. */
  model?: string
  /** Maximum summaries returned by one session/list page. */
  sessionListPageSize?: number
  /** Runtime-only transport override; production uses stdio. */
  stream?: Stream
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-acp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-action-cards -->
<a id="deepseek-aidsh-action-cards"></a>

## `@deepseek-ai/dsh-action-cards`

- `inject`: `tools` · `agents` · `sessionProjections` · `remoteAccess`
- `refs`: `z` (`zod`)
- `source`: [`packages/experimental/action-cards/src/index.ts:23`](../packages/experimental/action-cards/src/index.ts)

```ts config-catalog
/** Validated card limits after schema defaults. */
export type Config = z.infer<typeof Config>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-action-cards -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-default-model -->
<a id="deepseek-aidsh-agent-default-model"></a>

## `@deepseek-ai/dsh-agent-default-model`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/core/agent-default-model/src/index.ts:24`](../packages/core/agent-default-model/src/index.ts)

```ts config-catalog
/** Default model selection supplied by plugin configuration. */
export interface Config {
  /** Registered provider route. */
  provider: Volatile<string>
  /** Provider-owned model id. */
  model: Volatile<string>
  /** Adapter-owned reasoning effort; omission follows the provider default. */
  reasoningEffort: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-default-model -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-instructions -->
<a id="deepseek-aidsh-agent-instructions"></a>

## `@deepseek-ai/dsh-agent-instructions`

- `inject`: `agents` · `workingDirectory`
- `source`: [`packages/context/agent-instructions/src/config.ts:18`](../packages/context/agent-instructions/src/config.ts)

```ts config-catalog
/** User-facing workspace instruction loader configuration. */
export interface Config {
  /** Directory entries that identify the project root while walking upward from the current working directory. */
  projectRootMarkers?: string[]
  /**
   * UTF-8 byte cap for each instruction chain (user-global, project) within one
   * rendered baseline or dynamic batch, so a baseline or batch holding both
   * chains is at most twice this size; non-positive or non-finite disables loading.
   */
  maxBytes: number
  /** Maximum UTF-8 bytes read from one instruction file; larger files are ignored. */
  maxSourceBytes?: number
  /**
   * Ordered same-directory project candidates; every existing file loads, with
   * per-directory trimmed-content duplicates collapsed to the earliest candidate.
   */
  instructionFileCandidates?: string[]
  /**
   * Ordered same-directory local-overlay candidates loaded after the base files
   * under the same per-directory trimmed-content dedup; empty disables the overlay.
   */
  localInstructionFileCandidates?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-instructions -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-loop -->
<a id="deepseek-aidsh-agent-loop"></a>

## `@deepseek-ai/dsh-agent-loop`

- `inject`: `agents` · `sessions` · `llm` · `tools` · `systemPrompt` · `sessionProjections`
- `refs`: [`AgentOptions`](subsystems/core.zh.md) · [`SessionId`](subsystems/core.zh.md) · `Volatile` (`@deepseek-ai/cosmokit`)
- `source`: [`packages/core/agent-loop/src/index.ts:252`](../packages/core/agent-loop/src/index.ts)

```ts config-catalog
/** Agent-loop plugin configuration. */
export interface Config {
  /** Opt into durable step claims for controlled testing and compatible consumers. */
  durableInboxClaims?: boolean
  /**
   * Maximum parallel-safe calls in flight per agent step. `1` is serial;
   * omission defaults to {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS}.
   */
  maxParallelToolCalls: Volatile<number>
  /** Agents created or resumed at plugin startup; a resumed agent records its configured route as the Session's model selection. */
  agents: (AgentOptions & {
    /** Stable config label used in logs and as the fresh combined-id prefix. */
    id: string
    /** Optional stable identity; remounts resume its materialized history, while first use creates it fresh. */
    sessionId?: SessionId
    /** Optional workspace for a fresh session. */
    cwd?: string
    /** Persisted session to resume instead of creating a fresh session. */
    resumeSessionId?: SessionId
  })[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-loop -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-output-continuation -->
<a id="deepseek-aidsh-agent-output-continuation"></a>

## `@deepseek-ai/dsh-agent-output-continuation`

- `inject`: `agents`
- `source`: [`packages/core/agent-output-continuation/src/index.ts:14`](../packages/core/agent-output-continuation/src/index.ts)

```ts config-catalog
/** Deployment limits for continuing one turn after an output limit or a silent stop. */
export interface Config extends ContinuationConfig {}

/** Deployment limits for continuing one turn after an output limit or a silent stop. */
export interface ContinuationConfig {
  /** Maximum additional model responses per turn; null (default) leaves progressing continuations uncapped. */
  maxContinuations?: number | null
  /** Consecutive empty or repeated output-limited responses before stopping; defaults to two. */
  maxNoProgressResponses?: number
  /** Characters of recent answer text retained for contained-repeat detection; defaults to 16384. */
  repeatWindowChars?: number
  /** Characters from the exact response end included in continuation input; defaults to 1024. */
  continuationTailChars?: number
  /** Additional model responses per turn after a normal stop with no visible text and no tool call; defaults to one, zero disables. */
  maxSilentStopRecoveries?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-output-continuation -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-preset -->
<a id="deepseek-aidsh-agent-preset"></a>

## `@deepseek-ai/dsh-agent-preset`

- `inject`: `agentPresets`
- `refs`: [`PresetDefinition`](../packages/preset/agent-preset-registry/src/index.ts)
- `source`: [`packages/preset/agent-preset/src/index.ts:9`](../packages/preset/agent-preset/src/index.ts)

```ts config-catalog
/** Definition submitted to the preset registry. */
export type Config = PresetDefinition
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-preset -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-preset-registry -->
<a id="deepseek-aidsh-agent-preset-registry"></a>

## `@deepseek-ai/dsh-agent-preset-registry`

- `inject`: `loader` · `sessionProjections` · `agents`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/preset/agent-preset-registry/src/preset.ts:13`](../packages/preset/agent-preset-registry/src/preset.ts)

```ts config-catalog
/** Registry selection policy. */
export interface Config {
  /** Deployment default when the caller omits a preset. */
  default: string
  /** User-selected default; edited through Settings. */
  selectedDefault: Volatile<string | undefined>
  /** Whether a saved user default overrides the deployment default. Defaults to true. */
  allowUserDefault?: boolean
  /** Presets available for new sessions; omitted means every registered preset. Historical resolution remains unrestricted. */
  selectablePresets?: readonly string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-preset-registry -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-team -->
<a id="deepseek-aidsh-agent-team"></a>

## `@deepseek-ai/dsh-agent-team`

- `inject`: `agents` · `sessions` · `sessionPersistence` · `sessionProjections` · `subagents`
- `source`: [`packages/team/agent-team/src/types.ts:136`](../packages/team/agent-team/src/types.ts)

```ts config-catalog
/** Team-service defaults and deployment limits. */
export interface Config {
  /** Enable new roots without a saved selection before their first step; defaults to false. Resumes retain saved mode. */
  readonly defaultEnabled?: boolean
  /** Maximum non-deleted tasks retained by one Team. */
  readonly maxTasks?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-team -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-agent-tool-presentation -->
<a id="deepseek-aidsh-agent-tool-presentation"></a>

## `@deepseek-ai/dsh-agent-tool-presentation`

- `inject`: `tools`
- `source`: [`packages/core/agent-tool-presentation/src/index.ts:25`](../packages/core/agent-tool-presentation/src/index.ts)

```ts config-catalog
/**
 * Plugin config.
 * @deprecated Select the native or PTC executor plugin directly instead of configuring a mode.
 */
export interface Config {
  /**
   * The form this agent's model sees. `native` sends every visible schema,
   * `ptc` sends only `run_code` plus a generated SDK.
   * Required rather than defaulted: the deployment default is what a preset
   * without this row already gets, so an omitted value would mean the row was
   * composed for nothing.
   */
  mode: 'native' | 'ptc'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-agent-tool-presentation -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-agent-notes -->
<a id="deepseek-aidsh-api-agent-notes"></a>

## `@deepseek-ai/dsh-api-agent-notes`

- `inject`: `fs`
- `source`: [`packages/api/agent-notes/src/index.ts:59`](../packages/api/agent-notes/src/index.ts)

```ts config-catalog
/** Deployment configuration of the notes root and its listing cap. */
export interface Config {
  /**
   * Directory holding the notes tree.
   *
   * No schema default: the service stores `join(root)`, so a relative value
   * resolves against the Host working directory, and a deployment that omits the key
   * fails at mount instead of silently reading a tree nobody named. That is the
   * loud half of the rule; the quiet half is that this is the deployment's own
   * choice, not the service's guess.
   *
   * Point it at the tree that actually holds the notes. A tree kept beside a
   * repository's source is not the workspace a session runs in, so a deployment
   * whose notes live there — the common case for Agent Notes written into the
   * checkout — must set this to that absolute path.
   */
  readonly root: string
  /**
   * Cap on notes reported by one listing. A larger tree is cut and reported as
   * `truncated` rather than silently shortened.
   */
  readonly maxNotes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-agent-notes -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-gateway -->
<a id="deepseek-aidsh-api-gateway"></a>

## `@deepseek-ai/dsh-api-gateway`

- `inject`: `typert` · `remoteAccess`
- `source`: [`packages/api/gateway/src/index.ts:158`](../packages/api/gateway/src/index.ts)

```ts config-catalog
/** Gateway transport configuration. */
export interface Config {
  /** WebSocket Ping interval from 1 through 2,147,483,647 milliseconds. @default 2000 */
  readonly websocketHeartbeatIntervalMs?: number
  /** Buffered uplink frame bytes one logical stream may hold before it fails with `gateway/uplink-overflow`. @default 262144 */
  readonly streamInboxBytes?: number
  /** Per-message compression for the Remote stream WebSocket; `'none'` disables the extension. @default 'deflate' */
  readonly websocketCompression?: 'none' | 'deflate'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-gateway -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-job-controller -->
<a id="deepseek-aidsh-api-job-controller"></a>

## `@deepseek-ai/dsh-api-job-controller`

- `inject`: `jobs` · `typert`
- `source`: [`packages/api/job-controller/src/index.ts:35`](../packages/api/job-controller/src/index.ts)

```ts config-catalog
/** Job Controller deployment policy. */
export interface Config {
  /** Coalescing window after a registry commit before the next rows or output read, in milliseconds (default 100). */
  readonly observeFlushMs?: number
  /** Soft byte budget per observation output frame (default 65536); one larger chunk ships whole. */
  readonly observeMaxFrameBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-job-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-session-controller -->
<a id="deepseek-aidsh-api-session-controller"></a>

## `@deepseek-ai/dsh-api-session-controller`

- `inject`: `agentDefaultModel` · `agents` · `attachments` · `fileUploads` · `fs` · `llm` · `remoteAccess` · `sessions` · `sessionProjections` · `sessionQuery` · `typert` · `typertGateway` · `workspaceRegistry`
- `source`: [`packages/api/session-controller/src/index.ts:115`](../packages/api/session-controller/src/index.ts)

```ts config-catalog
/** Session Controller deployment policy. */
export interface Config {
  /** Override platform desktop-opener detection. */
  readonly nativeOpen?: boolean
  /** Video file, read-window and concurrent-stream bounds. */
  readonly video?: VideoPlaybackConfig
  /** Positive integral milliseconds of list work before yielding between complete rows. */
  readonly listWorkSliceMs?: number
  /**
   * Integral milliseconds an idle Web Agent stays resident after its last use
   * before the Host disposes it; the next use resumes the Session from
   * persistence. `0` disposes no Agent for idleness.
   */
  readonly idleAgentTtlMs?: number
  /** Positive integral milliseconds between idle Agent sweeps. */
  readonly idleSweepIntervalMs?: number
  /**
   * Positive integral count of Agents one sweep disposes for idleness; the rest wait for the next sweep, oldest first.
   * Agents above `maxResidentAgents` are disposed regardless.
   */
  readonly maxIdleEvictionsPerSweep?: number
  /**
   * Integral milliseconds between one-line load reports in the log (event loop delay, what the controller counted,
   * garbage collections and how busy the event loop was); `0` logs none.
   */
  readonly loadReportIntervalMs?: number
  /**
   * Positive integral count of Web Agents kept resident; idle Agents above it
   * are disposed least recently used first. Unbounded when omitted.
   */
  readonly maxResidentAgents?: number
}

/** Deployment bounds for one file, buffered window, and concurrent streams. */
export interface VideoPlaybackConfig {
  /** Largest source file served, in bytes. */
  readonly maxFileBytes: number
  /** Largest filesystem window buffered by one stream, in bytes. */
  readonly chunkBytes: number
  /** Largest number of simultaneously open response streams. */
  readonly maxStreams: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-session-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-settings-controller -->
<a id="deepseek-aidsh-api-settings-controller"></a>

## `@deepseek-ai/dsh-api-settings-controller`

- `source`: [`packages/api/settings-controller/src/index.ts:35`](../packages/api/settings-controller/src/index.ts)

```ts config-catalog
/** Host integrations replaceable by direct unit tests. */
export interface SettingsControllerInternals {
  /** Host text-editor integration used to open the settings document. */
  readonly openTextFile?: (path: string, signal: AbortSignal) => Promise<void>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-settings-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-terminal-controller -->
<a id="deepseek-aidsh-api-terminal-controller"></a>

## `@deepseek-ai/dsh-api-terminal-controller`

- `inject`: `subprocess` · `sandboxPolicy` · `workingDirectory` · `typert`
- `source`: [`packages/api/terminal-controller/src/index.ts:32`](../packages/api/terminal-controller/src/index.ts)

```ts config-catalog
/** Deployment limits and an optional shell profile. */
export interface Config {
  /** Explicit shell profile; omission uses the execution environment's default shell. */
  readonly shell?: {
    /** Executable path or PATH name, verified by the subprocess provider. */
    path: string
    /** User-visible profile name. */
    name: string
    /** Arguments passed to the interactive shell. */
    args: string[]
  } | undefined
  /** Executable names or paths checked for the new-terminal shell selector. */
  readonly shellCandidates: string[]
  /** Maximum retained terminals and pending allocations per Session. */
  readonly maxTerminals: number
  /**
   * Maximum running Agent-controlled terminals and pending Agent allocations per Session; `maxTerminals` still bounds
   * every terminal, including exited ones and failed allocations awaiting cleanup.
   */
  readonly maxAgentTerminals: number
  /** Maximum terminal width in columns. */
  readonly maxCols: number
  /** Maximum terminal height in rows. */
  readonly maxRows: number
  /** Screen history rows retained for reconnecting clients. */
  readonly scrollback: number
  /** Maximum queued UTF-8 frame bytes per output follower and in the Client input buffer. */
  readonly maxBufferedBytes: number
  /** Maximum raw UTF-8 bytes per input command and across unacknowledged Client input. */
  readonly maxInputBytes: number
  /** Provider process-termination grace period in milliseconds. */
  readonly disposeGraceMs: number
  /** Continuous confirmed idle time without window holds before reclamation; zero disables reclamation. */
  readonly unattendedTimeoutMs: number
  /** Interval between unattended shell and process observations. */
  readonly activityPollIntervalMs: number
  /** Delay before retrying failed owned terminal cleanup. */
  readonly cleanupRetryMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-terminal-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-controller -->
<a id="deepseek-aidsh-api-workspace-controller"></a>

## `@deepseek-ai/dsh-api-workspace-controller`

- `inject`: `remoteAccess` · `typert` · `workspaceRegistry`
- `source`: [`packages/api/workspace-controller/src/index.ts:38`](../packages/api/workspace-controller/src/index.ts)

```ts config-catalog
/** First-use directory policy for the Host account. */
export interface Config {
  /** Override the system Documents directory with a fully qualified path. */
  documentsDirectory?: string
  /** Maximum duration of the operating system's Documents lookup. */
  documentsLookupTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-controller -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-files -->
<a id="deepseek-aidsh-api-workspace-files"></a>

## `@deepseek-ai/dsh-api-workspace-files`

- `inject`: `fs` · `sandboxPolicy` · `sessions` · `typert`
- `source`: [`packages/api/workspace-files/src/index.ts:87`](../packages/api/workspace-files/src/index.ts)

```ts config-catalog
/** Deployment caps on one page, one listing, or one search. */
export interface Config {
  /**
   * Inclusive byte cap on one page's text and on one byte window.
   *
   * A page above this fails; it is not shortened, because a silently cut page
   * reads as the whole page. A byte window asking for more is refused the same
   * way. The file itself has no size cap: a caller pages through it.
   */
  readonly maxBytes: number
  /** Inclusive byte cap on a complete-file read; larger files are refused, never truncated. */
  readonly maxFileBytes: number
  /** Default and largest page size in lines; a request asking for more is refused. */
  readonly maxLines: number
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
  /** Budgets on one search's matches, listed files, deadline and ripgrep process. */
  readonly search: SearchLimits
}

/** Deployment budgets on one search's results, listed files and process. */
export interface SearchLimits {
  /** Cap on returned matches; additional matches report truncation after the bounded scan. */
  readonly maxResults: number
  /** Cap on files considered from rg output; an extra file terminates rg and reports the search incomplete. */
  readonly maxEntries: number
  /** Search process termination grace in milliseconds. */
  readonly graceMs: number
  /** Search deadline in milliseconds; expiry rejects rather than returning partial results. */
  readonly timeoutMs: number
  /** Byte cap on retained search-process stderr diagnostics. */
  readonly stderrMaxBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-api-workspace-files -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-argument-loop -->
<a id="deepseek-aidsh-argument-loop"></a>

## `@deepseek-ai/dsh-argument-loop`

- `inject`: `llm`
- `source`: [`packages/guard/argument-loop/src/index.ts:25`](../packages/guard/argument-loop/src/index.ts)

```ts config-catalog
/** Deployment policy; the package deliberately supplies no global threshold. */
export interface Config {
  /** Occurrences of one decoded member name within one JSON object that stop a response. */
  repeatedPropertyLimit: number
  /** Maximum fresh responses after local loop failures within one turn; zero disables recovery. */
  recoveryAttempts?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-argument-loop -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-attachment-local -->
<a id="deepseek-aidsh-attachment-local"></a>

## `@deepseek-ai/dsh-attachment-local`

- `source`: [`packages/attachment/attachment-local/src/index.ts:65`](../packages/attachment/attachment-local/src/index.ts)

```ts config-catalog
/** Local attachment backend configuration. */
export interface Config {
  /**
   * Explicit harness home; omitted follows `$MUSE_HOME`, then `$DSH_HOME`, then the default
   * (`~/.dsh` while it exists, otherwise `~/.muse`).
   */
  dshHome?: string
  /** Maximum encoded bytes accepted for one submitted image. Default: 50 MiB. */
  maxImageBytes?: number
  /** Maximum image count accepted in one submitted message. Default: 20. */
  maxImagesPerMessage?: number
  /** Maximum aggregate encoded image bytes accepted in one submitted message. Default: 200 MiB. */
  maxMessageImageBytes?: number
  /** Maximum intrinsic width multiplied by height accepted for one submitted image. Default: 64,000,000. */
  maxImagePixels?: number
  /** Maximum intrinsic width and maximum intrinsic height accepted for one submitted image. Default: 65,535px. */
  maxImageDimension?: number
  /** Total-pixel budget of the stored provider-independent normalized image. */
  normalizedImageMaxPixels?: number
  /** Long-edge pixel cap of the stored provider-independent normalized image, applied after the total-pixel budget. */
  normalizedImageMaxDimension?: number
  /**
   * Encoded-byte target of the stored provider-independent normalized image;
   * the smallest quality-ladder output is kept when no quality fits.
   */
  normalizedImageMaxBytes?: number
  /** Maximum simultaneous normalization or request-image transformations in this service instance. */
  imageCompressionConcurrency?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-attachment-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-bash-local -->
<a id="deepseek-aidsh-bash-local"></a>

## `@deepseek-ai/dsh-bash-local`

- `inject`: `subprocess`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/shell/bash-local/src/index.ts:41`](../packages/shell/bash-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd: Volatile<string | undefined>
  /** Default foreground timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs: Volatile<number>
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes: Volatile<number>
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes: Volatile<number>
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-bash-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-bash-sandbox -->
<a id="deepseek-aidsh-bash-sandbox"></a>

## `@deepseek-ai/dsh-bash-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-bash-local)
- `source`: [`packages/shell/bash-sandbox/src/index.ts:36`](../packages/shell/bash-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@deepseek-ai/dsh-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The runner
 * choice is likewise the `ctx.sandbox` provider's config, not this executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-bash-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-character-library-tos -->
<a id="deepseek-aidsh-character-library-tos"></a>

## `@deepseek-ai/dsh-character-library-tos`

- `source`: [`packages/drama/character-library-tos/src/index.ts:34`](../packages/drama/character-library-tos/src/index.ts)

```ts config-catalog
/** Deployment configuration. No read identity is configured by default. */
export interface Config extends CharacterLibraryTosOptions {
  /** Per-request connection timeout in milliseconds. */
  readonly connectionTimeoutMs: number
  /** Per-request total timeout in milliseconds. */
  readonly requestTimeoutMs: number
}

/** Deployment configuration. Historical read prefixes are fixed by the provider. */
export interface CharacterLibraryTosOptions {
  /** Read the reviewed public catalog through prefix-scoped listing without credentials. @default false */
  readonly publicRead?: boolean
  /** Credential reference for the read-only identity's access key id. */
  readonly readAccessKeyIdRef?: string
  /** Credential reference for the read-only identity's secret access key. */
  readonly readSecretAccessKeyRef?: string
  /** Per-request connection timeout in milliseconds. @default 10000 */
  readonly connectionTimeoutMs?: number
  /** Per-request total timeout in milliseconds. @default 30000 */
  readonly requestTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-character-library-tos -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-connection -->
<a id="deepseek-aidsh-client-connection"></a>

## `@deepseek-ai/dsh-client-connection`

- `inject`: `credentials`
- `source`: [`packages/client/connection/src/index.ts:106`](../packages/client/connection/src/index.ts)

```ts config-catalog
/** Browser authentication, request limits, and connection recovery configuration. */
export interface ConnectionConfig {
  /** Browser recovery timing, injected into each served page. */
  recovery?: ConnectionRecoveryConfig
  /**
   * Authorities this deployment serves beyond loopback: exact `host:port`, or
   * port-less `host` matching any port. The fence accepts loopback and the
   * listener's own bind IP independently; other remote authorities require
   * an entry here. A non-canonical or non-bare authority fails plugin load.
   */
  trustedHosts?: string[]
  /** Absolute browser and API cookie lifetime in days. Default: 30. */
  cookieMaxAgeDays?: number
  /** Maximum buffered JSON body for every `/api` request. Default: 300 MiB. */
  maxRequestBodyBytes?: number
}

/** Timing for generation readiness and automatic reconnection. */
export interface ConnectionRecoveryConfig {
  /** First-retry delay cap in ms; actual delay is 50–100% of the cap. Default: 500. */
  backoffBaseMs?: number
  /** Finite growth factor of at least 1 per failed attempt; 1 keeps a fixed cap. Default: 2. */
  backoffFactor?: number
  /** Maximum retry delay cap in ms; retries continue at this cap. Default: 10000. */
  backoffMaxMs?: number
  /**
   * Delay before reporting a slow handshake, without cancelling it. Default: 3000.
   * Omitted when readiness, failure, cancellation, or the hard deadline occurs first.
   */
  generationReadyWarnMs?: number
  /** Deadline in ms for readiness, including physical connection setup. Default: 15000. */
  generationReadyTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-connection -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-hmr -->
<a id="deepseek-aidsh-client-hmr"></a>

## `@deepseek-ai/dsh-client-hmr`

- `inject`: `clientModules` · `webServer`
- `source`: [`packages/client/hmr/src/index.ts:30`](../packages/client/hmr/src/index.ts)

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema. */
export interface Config {
  /** Bundle stat-poll interval in milliseconds (default 500, the build-side watcher's polling default). */
  pollIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-hmr -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-product-analytics -->
<a id="deepseek-aidsh-client-product-analytics"></a>

## `@deepseek-ai/dsh-client-product-analytics`

- `inject`: `deepseekAccount` · `productTelemetry`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/product-analytics/src/index.ts:15`](../packages/client/product-analytics/src/index.ts)

```ts config-catalog
/** Application-owned collection policy; no user settings surface. */
export interface Config {
  /** Live application collection policy; ordinary Web does not mount this service. */
  enabled: Volatile<boolean>
  /** Running Desktop release, absent when unavailable. */
  appVersion?: string
  /** Maximum execution time per static environment query, in milliseconds. */
  environmentQueryTimeoutMillis: number
  /** Maximum captured bytes per environment query output stream. */
  environmentQueryMaxOutputBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-product-analytics -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-shortcuts -->
<a id="deepseek-aidsh-client-shortcuts"></a>

## `@deepseek-ai/dsh-client-shortcuts`

- `source`: [`packages/client/shortcuts/src/config.ts:5`](../packages/client/shortcuts/src/config.ts)

```ts config-catalog
/** Fixed shortcut sequence settings. */
export interface Config {
  /** Maximum interval between independent Escape presses for stopping a reply, in milliseconds. */
  stopSequenceMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-shortcuts -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-account-notifications -->
<a id="deepseek-aidsh-client-ui-account-notifications"></a>

## `@deepseek-ai/dsh-client-ui-account-notifications`

- `source`: [`packages/client/ui-account-notifications/src/config.ts:5`](../packages/client/ui-account-notifications/src/config.ts)

```ts config-catalog
/** Initial polling interval before the server supplies its next delay. */
export interface Config {
  /** Initial query delay in milliseconds, replaced by each successful server response. */
  notificationPollIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-account-notifications -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-character-library -->
<a id="deepseek-aidsh-client-ui-character-library"></a>

## `@deepseek-ai/dsh-client-ui-character-library`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-character-library/src/index.ts:8`](../packages/client/ui-character-library/src/index.ts)

```ts config-catalog
/** Live synchronization policy projected to browser configuration readers. */
export interface Config {
  /** Delay after a completed catalog read, in milliseconds. */
  readonly syncIntervalMs: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-character-library -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-conversation -->
<a id="deepseek-aidsh-client-ui-conversation"></a>

## `@deepseek-ai/dsh-client-ui-conversation`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-conversation/src/index.ts:19`](../packages/client/ui-conversation/src/index.ts)

```ts config-catalog
/** Runtime preferences projected to the browser. */
export interface Config {
  /** Enter key behavior while a turn is running. */
  busyEnter: Volatile<BusyEnterBehavior>
  /** Standard navigation rows or controls floating over the transcript. */
  headerPresentation: HeaderPresentation
}

/** Configurable meaning of plain Enter while the addressed agent is busy. */
export type BusyEnterBehavior = typeof BUSY_ENTER_BEHAVIORS[number]

/** Standard navigation rows or controls floating above the transcript. */
export type HeaderPresentation = 'standard' | 'floating'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-conversation -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-muse-account -->
<a id="deepseek-aidsh-client-ui-muse-account"></a>

## `@deepseek-ai/dsh-client-ui-muse-account`

- `source`: [`packages/client/ui-muse-account/src/page-config.ts:5`](../packages/client/ui-muse-account/src/page-config.ts)

```ts config-catalog
/** Product-owned settings the account page reads in the browser. */
export interface MuseAccountPageConfig {
  /** HTTPS or exact loopback HTTP page opened without appending account credentials. */
  feedbackUrl: string
  /** Whether the account page is the Muse Dev website sign-in. */
  developmentLogin: boolean
  /** Milliseconds between automatic account checks while the gateway cannot be reached (HTTP 502, 503, 504 or no connection). */
  gatewayRetryMs: number
  /** Legacy interval accepted for profile compatibility. Account settings do not poll video batches. */
  videoBatchPollMs: number
  /** Milliseconds the account page waits for an account-details read before it offers a retry and drops the late answer. */
  detailsTimeoutMs: number
  /** Milliseconds the account page waits for one usage page before its usage card offers a retry and drops the late answer. */
  usageTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-muse-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-plugin-manager -->
<a id="deepseek-aidsh-client-ui-plugin-manager"></a>

## `@deepseek-ai/dsh-client-ui-plugin-manager`

- `source`: [`packages/client/ui-plugin-manager/src/index.ts:15`](../packages/client/ui-plugin-manager/src/index.ts)

```ts config-catalog
/** Registry-probe deadline and process-local cache policy. */
export interface Config {
  /** Whether the dialog can compare the public npm registries. */
  registryProbeEnabled: boolean
  /** Deadline for the parallel HTTPS probes, including response cleanup. */
  registryProbeTimeoutMs: number
  /** Lifetime of a winning registry or unavailable result. */
  registryProbeCacheTtlMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-session-video -->
<a id="deepseek-aidsh-client-ui-session-video"></a>

## `@deepseek-ai/dsh-client-ui-session-video`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-session-video/src/config.ts:6`](../packages/client/ui-session-video/src/config.ts)

```ts config-catalog
/** Validated presentation settings shared by Host and Client. */
export interface Config {
  /** Live switch for all conversation presentation contributions. */
  readonly enabled: Volatile<boolean>
  /** Horizontal pixels occupied by one second in the shot timeline. */
  readonly pixelsPerSecond: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-session-video -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-account -->
<a id="deepseek-aidsh-client-ui-settings-account"></a>

## `@deepseek-ai/dsh-client-ui-settings-account`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-settings-account/src/index.ts:9`](../packages/client/ui-settings-account/src/index.ts)

```ts config-catalog
/** Public contact options and live device-local onboarding progress. */
export interface Config extends ContactConfig {
  /** Onboarding progress format version. */
  version: Volatile<1>
  /** Last accepted onboarding page. */
  step: Volatile<OnboardingStep>
  /** Selected work scenario. */
  purpose?: Volatile<OnboardingPurpose | null | undefined>
  /** Selected transcript detail. */
  process?: Volatile<OnboardingProcess | null | undefined>
  /** Completion reason, absent until completion. */
  completion?: Volatile<'completed' | 'skipped' | 'api-key' | null | undefined>
  /** Selected usage detail. */
  usage: Volatile<'compact' | 'detailed'>
  /** Selected developer-tool visibility. */
  developerTools: Volatile<boolean>
}

/** Questionnaire destination shared by Host and Client. */
export interface ContactConfig {
  /** HTTPS questionnaire URL; override for a test form. */
  contactFormUrl: string
  /** Questionnaire source option; empty until Harness is supported by the form. */
  contactSource: string
}

/** Persisted steps; a native top-up page leaves the durable step at credit. */
export type OnboardingStep = 'welcome' | 'credit' | 'purpose' | 'process' | 'done'

/** Work scenarios offered by the desktop introduction. */
export type OnboardingPurpose = 'office' | 'development' | 'both'

/** Work-detail mode applied to Chat when onboarding completes. */
export type OnboardingProcess = 'compact' | 'standard' | 'detailed'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-models -->
<a id="deepseek-aidsh-client-ui-settings-models"></a>

## `@deepseek-ai/dsh-client-ui-settings-models`

- `source`: [`packages/client/ui-settings-models/src/onboarding-config.ts:6`](../packages/client/ui-settings-models/src/onboarding-config.ts)

```ts config-catalog
/** Onboarding options after schema defaults are applied. */
export interface Config {
  /** Show the versioned Web preview notice outside native shells. */
  welcomeNotice: boolean
  /** Offer the browser API-key step when no native shell owns credential onboarding. */
  credentialOnboarding: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-settings-models -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-sidebar-documentpreview -->
<a id="deepseek-aidsh-client-ui-sidebar-documentpreview"></a>

## `@deepseek-ai/dsh-client-ui-sidebar-documentpreview`

- `source`: [`packages/client/ui-sidebar-documentpreview/src/config.ts:5`](../packages/client/ui-sidebar-documentpreview/src/config.ts)

```ts config-catalog
/** Transient Office conversion reuse within one Client connection. */
export interface Config {
  /** Retained PDF limits; pending conversions share cancellation by reader lifetime. */
  office: {
    /** Maximum retained completed PDFs. */
    maxCachedEntries: number
    /** Maximum retained PDF bytes, counted by each binary buffer's byteLength. */
    maxCachedBytes: number
    /** Maximum unsettled Host conversion RPCs, including cancellation teardown. */
    maxPending: number
    /** Maximum readers including source and renderer metadata lookups. */
    maxReaders: number
  }
  /** Browser spreadsheet parser and dense cell allocation limits. */
  excel: {
    /** Maximum source file bytes. */
    maxBytes: number
    /** Maximum combined rectangular cell area across worksheets. */
    maxCells: number
    /** Maximum parser Worker lifetime in milliseconds. */
    timeoutMs: number
  }
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-sidebar-documentpreview -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-theme -->
<a id="deepseek-aidsh-client-ui-theme"></a>

## `@deepseek-ai/dsh-client-ui-theme`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/client/ui-theme/src/index.ts:20`](../packages/client/ui-theme/src/index.ts)

```ts config-catalog
/** Runtime preferences projected to the browser. */
export interface Config {
  /** Browser palette preference. */
  preference: Volatile<ThemePreference>
  /** Browser font size in pixels. */
  fontSize: Volatile<number>
  /** Code-block font size in pixels. */
  codeFontSize: Volatile<number>
  /** Sidebar terminal font size in pixels. */
  terminalFontSize: Volatile<number>
  /** Interface and body text font list; `''` keeps the built-in stack. */
  textFontFamily: Volatile<string>
  /** Code font list; `''` keeps the built-in stack. */
  codeFontFamily: Volatile<string>
  /** Sidebar terminal font list; `''` keeps the built-in stack. */
  terminalFontFamily: Volatile<string>
}

/** Theme preference persisted by the product Appearance row. */
export type ThemePreference = typeof THEME_PREFERENCES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-theme -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-client-ui-trajectory -->
<a id="deepseek-aidsh-client-ui-trajectory"></a>

## `@deepseek-ai/dsh-client-ui-trajectory`

- `inject`: `sessions` · `typert`
- `source`: [`packages/client/ui-trajectory/src/index.ts:25`](../packages/client/ui-trajectory/src/index.ts)

```ts config-catalog
/** Count limit for each live Session's transient tool results. */
export interface Config {
  /** Maximum retained results per Session, including values awaiting a result event. */
  maxResultsPerSession: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-client-ui-trajectory -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-compaction-basic -->
<a id="deepseek-aidsh-compaction-basic"></a>

## `@deepseek-ai/dsh-compaction-basic`

- `inject`: `llm` · `tokenMeter` · `sessions`
- `source`: [`packages/compaction/compaction-basic/src/types.ts:73`](../packages/compaction/compaction-basic/src/types.ts)

```ts config-catalog
/** Basic compaction configuration with an optional exact-target policy table. */
export interface BasicCompactionConfig extends CompactionPolicyConfig {
  /** Exact provider/model overrides; duplicate targets fail plugin load. */
  modelPolicies?: ModelCompactPolicyConfig[]
  /** Enable automatic pressure, working-budget checks and overflow recovery. Defaults to `true`. */
  auto?: boolean
  /** Number of largest context entries a working-budget capacity error names. Non-negative integer; defaults to `3`. */
  capacityReportEntries?: number
}

/** Policy fields shared by the default policy and exact model overrides. */
export interface CompactionPolicyConfig {
  /** Adapt headroom, retained tail and summary output to smaller model windows; defaults to false. */
  adaptiveBudget?: boolean
  /** Window fraction for pressure; capped at context window minus reserved output and `headroomTokens`. Defaults to `0.8`. */
  thresholdRatio?: number
  /**
   * Optional positive estimated compaction target; also caps the pressure
   * threshold. Retained context may continue below the calibrated safe input
   * budget without changing model capacity.
   */
  workingTokenLimit?: number
  /**
   * Optional positive best-effort bound. When a working-budget recovery misses
   * `workingTokenLimit` and the request is at or above the lower of this bound
   * and the calibrated safe input budget, recovery summarizes the largest
   * feasible older range once even when that cannot reach the target. It never
   * stops a turn; only the safe input budget does.
   */
  continueCeilingTokens?: number
  /**
   * Optional non-negative token margin. After a working-budget recovery misses its
   * target in a turn, later requests of the same turn continue without another
   * recovery until the working context grows by this margin past that attempt.
   * Unset repeats recovery on every request above the target.
   */
  recoveryRegrowthTokens?: number
  /** Additional pressure headroom beyond the routed output reservation. Non-negative integer; defaults to `65536`. */
  headroomTokens?: number
  /**
   * Requested recent context as a fraction of context window minus reserved
   * output tokens. Pressure may reduce it to fit fixed content and a checkpoint.
   * Defaults to `0.16`.
   */
  retainRatio?: number
  /** Requested absolute recent-context budget; pressure may reduce it to fit a checkpoint. Mutually exclusive with `retainRatio`. */
  retainTokens?: number
  /** Summary provider; set together with `summarizationModel`, or inherit the conversation target. */
  summarizationProvider?: string
  /** Summary model; set together with `summarizationProvider`, or inherit the conversation target. */
  summarizationModel?: string
  /** Provider generation cap for summarization. Defaults to the resolved `headroomTokens`; an explicit cap must be positive. */
  maxTokens?: number
  /** Extra attempts after the first compaction when pressure remains above threshold. Defaults to `1`. */
  compactionRetries?: number
  /** Maximum recovery retries after canonical overflow or local working-budget rejection; `0` disables recovery. Defaults to `1`. */
  maxOverflowRetries?: number
}

/** Exact provider/model override merged over the default compaction policy. */
export interface ModelCompactPolicyConfig extends CompactionPolicyConfig {
  /** Registered provider route to match. */
  provider: string
  /** Exact routed model id to match within `provider`. */
  model: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-compaction-basic -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-compaction-tool-result-pruner -->
<a id="deepseek-aidsh-compaction-tool-result-pruner"></a>

## `@deepseek-ai/dsh-compaction-tool-result-pruner`

- `inject`: `tokenMeter`
- `source`: [`packages/compaction/compaction-tool-result-pruner/src/types.ts:5`](../packages/compaction/compaction-tool-result-pruner/src/types.ts)

```ts config-catalog
/** Character budgets and tool-name exceptions for deterministic result pruning. */
export interface ToolResultPruneConfig {
  /** Prune when total text exceeds this many Unicode code points. Defaults to `8192`. */
  thresholdChars?: number
  /** Maximum leading Unicode code points retained. Defaults to `4096`. */
  headChars?: number
  /** Maximum trailing Unicode code points retained. Defaults to `1024`. */
  tailChars?: number
  /** Exact logged tool names whose results bypass pruning; summarization still applies. Defaults to `[]`. */
  preserveToolNames?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-compaction-tool-result-pruner -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-composition-guard -->
<a id="deepseek-aidsh-composition-guard"></a>

## `@deepseek-ai/dsh-composition-guard`

- `inject`: `agents` · `tools`
- `source`: [`packages/guard/composition-guard/src/index.ts:67`](../packages/guard/composition-guard/src/index.ts)

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema plus the load-time checks in `apply`. */
export interface Config {
  /**
   * Whether the affected session also receives the notice in its own
   * conversation (default `true`). The log line is always written; this governs
   * only the model-visible message, for a deployment that wants the guard's
   * record without writing into a conversation.
   */
  announceInSession?: boolean
  /**
   * Maximum live agents inspected per loader update (default `64`).
   *
   * One live frame is a full scope-layer traversal per agent, and a patch reload
   * can update many rows at once, so the ceiling bounds a guard's cost in a
   * deployment with very many concurrent sessions. Each update inspects the
   * first entries in registry order; later updates do not rotate past the cap.
   */
  maxAgentsPerUpdate?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-composition-guard -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-cordis-host-runner -->
<a id="deepseek-aidsh-cordis-host-runner"></a>

## `@deepseek-ai/dsh-cordis-host-runner`

- `inject`: `tools`
- `source`: [`packages/extensions/cordis-host-runner/src/index.ts:103`](../packages/extensions/cordis-host-runner/src/index.ts)

```ts config-catalog
/** Runner configuration. */
export interface Config {
  /** Maximum synchronous VM evaluation time in milliseconds. */
  vmTimeoutMs?: number
  /** Maximum wait for a valid Client inspect response in milliseconds. */
  clientInspectTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-cordis-host-runner -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-credentials-local -->
<a id="deepseek-aidsh-credentials-local"></a>

## `@deepseek-ai/dsh-credentials-local`

- `source`: [`packages/credentials/credentials-local/src/index.ts:64`](../packages/credentials/credentials-local/src/index.ts)

```ts config-catalog
/** Plugin config: file location and hot-reload behavior. */
export interface Config {
  /** Credentials document path; defaults to `.credentials.yaml` under the harness home. */
  path?: string
  /**
   * Harness home used when `path` is omitted; defaults to the resolved harness home:
   * `$MUSE_HOME`, `$DSH_HOME`, or the default (`~/.dsh` while it exists, otherwise `~/.muse`).
   */
  dshHome?: string
  /** Watch the document and hot-publish external edits; defaults to true. */
  watch?: boolean
  /** Watcher write-settle window in milliseconds; defaults to 100. */
  debounceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-credentials-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account -->
<a id="deepseek-aidsh-deepseek-account"></a>

## `@deepseek-ai/dsh-deepseek-account`

- `inject`: `credentials` · `authorization`
- `source`: [`packages/credentials/deepseek-account/src/index.ts:40`](../packages/credentials/deepseek-account/src/index.ts)

```ts config-catalog
/** Deployment-specific platform and request deadlines. */
export interface Config {
  /** Platform origin serving auth-api and browser pages. */
  platformOrigin?: string
  /** Harness API origin for account notifications. */
  harnessOrigin?: string
  /** Native desktop identity for Host API and embedded Platform requests; null identifies the client as web. */
  desktopPlatform?: 'darwin' | 'win32' | null
  /** Optional frontend deployment selector for embedded Usage and Top-up pages. */
  embeddedPageDist?: string
  /** Exact HTTP(S) origin allowed to receive account tokens for inference and files. */
  inferenceOrigin?: string
  /** Allow HTTP only on loopback for the development Mock. */
  allowLoopbackHttp?: boolean
  /** Map authorization and completion pages to platformOrigin for private development proxies. */
  rewriteBrowserOrigin?: boolean
  /** Host-only headers for Platform and notification APIs; account authorization cannot be overridden. */
  requestHeaders?: Record<string, string>
  /** Overrides for profile, balance, notification and embedded Platform requests;
   * Cookie pairs merge by name. Logout retains requestHeaders.
   */
  accountRequestHeaders?: Record<string, string>
  /** Deadline for each platform HTTP request. */
  requestTimeoutMs?: number
  /** Deadline for recharge-wallet queries; timeout returns a failed balance outcome. */
  balanceTimeoutMs?: number
  /** Additional logout attempts after the first request fails, at most five. */
  logoutMaxRetries?: number
  /** Delay before the first logout retry; each later delay doubles. */
  logoutRetryDelayMs?: number
  /** Upper bound for the entire local attempt, even if the server advertises a longer TTL. */
  attemptTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-deepseek-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-drama-settings -->
<a id="deepseek-aidsh-drama-settings"></a>

## `@deepseek-ai/dsh-drama-settings`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/drama/drama-settings/src/index.ts:24`](../packages/drama/drama-settings/src/index.ts)

```ts config-catalog
/** Resolved composition options and live settings for short-drama work. */
export interface Config {
  /** IPv4 loopback origin of the optional production studio; omit to leave it unavailable. */
  readonly standaloneStudioAddress?: string
  /** Limit project edits to local production metadata. */
  readonly localProjectOnly?: boolean
  /** Absolute episode delivery directory, or empty to use the project directory. */
  readonly deliveryDir: Volatile<string>
  /** Absolute JianyingPro draft root, or empty while unconfigured. */
  readonly jianyingDraftDir: Volatile<string>
  /** Dimensions, frame rate, and bitrate floor for delivery. */
  readonly deliverySpec: Volatile<DramaDeliverySpec>
  /** Absolute local BGM library, or empty to use the default catalogue. */
  readonly bgmDir: Volatile<string>
  /** Optional paid image-route row selected by the operator. */
  readonly imageStandardId: Volatile<number | undefined>
}

/**
 * The delivery target one finished episode is rendered to.
 *
 * A type alias rather than an interface: its values ride a settings path
 * operation as JSON, and only an alias carries the implicit index signature
 * that the wire's `JsonValue` admits.
 */
export type DramaDeliverySpec = {
  /** Frame width in pixels. */
  width: number
  /** Frame height in pixels. */
  height: number
  /** Frames per second. */
  fps: number
  /** Bitrate floor the delivered file must hold, in megabits per second. */
  minBitrateMbps: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-drama-settings -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-api-speech-to-text -->
<a id="deepseek-aidsh-experimental-api-speech-to-text"></a>

## `@deepseek-ai/dsh-experimental-api-speech-to-text`

- `inject`: `speechToText` · `typert`
- `source`: [`packages/experimental/api-speech-to-text/src/index.ts:20`](../packages/experimental/api-speech-to-text/src/index.ts)

```ts config-catalog
/** Limits applied before decoding or calling a provider. */
export interface Config {
  /** Maximum decoded WAV bytes per request. */
  maxAudioBytes: number
  /** Maximum PCM recording duration in seconds. */
  maxDurationSeconds: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-api-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp -->
<a id="deepseek-aidsh-experimental-browser-use-chrome-devtools-mcp"></a>

## `@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@deepseek-ai/dsh-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts:15`](../packages/experimental/browser-use-chrome-devtools-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-chrome-devtools-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-playwright-mcp -->
<a id="deepseek-aidsh-experimental-browser-use-playwright-mcp"></a>

## `@deepseek-ai/dsh-experimental-browser-use-playwright-mcp`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt` · `workingDirectory`
- `refs`: `BrowserMcpConfig` (`@deepseek-ai/dsh-experimental-browser-use-runtime/mcp`)
- `source`: [`packages/experimental/browser-use-playwright-mcp/src/index.ts:16`](../packages/experimental/browser-use-playwright-mcp/src/index.ts)

```ts config-catalog
/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = BrowserMcpConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-playwright-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-stagehand-native -->
<a id="deepseek-aidsh-experimental-browser-use-stagehand-native"></a>

## `@deepseek-ai/dsh-experimental-browser-use-stagehand-native`

- `inject`: `browserUse` · `agents` · `tools` · `systemPrompt`
- `refs`: `ModelConfig` (`@browserbasehq/stagehand`)
- `source`: [`packages/experimental/browser-use-stagehand-native/src/index.ts:28`](../packages/experimental/browser-use-stagehand-native/src/index.ts)

```ts config-catalog
/** Profile-owned browser connection and independent Stagehand model credentials. */
export interface Config {
  /** Native Stagehand model and credentials; independent of the Session model. */
  model: StagehandModelConfig
  /** Launch a fresh browser or attach to the configured existing endpoint. */
  mode: 'launch' | 'attach'
  /** CDP HTTP or WebSocket endpoint, required only for attach mode. */
  cdpEndpoint?: string
  /** Installed Chrome/Chromium executable used in launch mode. */
  executablePath?: string
  /** Hide an owned browser's window. */
  headless?: boolean
  /** Deadline for Chromium startup and Stagehand navigation/action operations. */
  operationTimeoutMs?: number
  /** Grace for native SDK cleanup before its connection Worker is terminated. */
  shutdownGraceMs?: number
}

/** Profile-owned model settings accepted by the pinned Stagehand SDK. */
export interface StagehandModelConfig {
  /** Provider-prefixed model name from Stagehand's supported model catalog. */
  modelName: ModelConfig['modelName']
  /** Explicit API key sent to Stagehand's browser extension. */
  apiKey: string
  /** Additional headers sent with the extension's model requests. */
  headers?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-browser-use-stagehand-native -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-claude-code-mods -->
<a id="deepseek-aidsh-experimental-claude-code-mods"></a>

## `@deepseek-ai/dsh-experimental-claude-code-mods`

- `inject`: `workingDirectory` · `agents`
- `source`: [`packages/experimental/claude-code-mods/src/index.ts:53`](../packages/experimental/claude-code-mods/src/index.ts)

```ts config-catalog
/** Plugin config: the limits mod hooks run under. */
export interface Config {
  /** A hook's own running-time limit in milliseconds (Claude Code: 10 seconds). */
  hookTimeoutMs?: number
  /** A `.catch` handler's running-time limit in milliseconds (Claude Code: 1 second). */
  catchTimeoutMs?: number
  /** Default `$.process.run` and `$.http.fetch` timeout in milliseconds (Claude Code: 30 seconds). */
  processTimeoutMs?: number
  /** Claude Code tool name → harness tool name entries added to the built-in alias table. */
  toolAliases?: Record<string, string>
  /** Columns the band above the prompt reports to `ui.render` as `bodyColumns` and `viewport.columns`. */
  bandColumns?: number
  /** Rows the band reports as `maxRows`. */
  bandRows?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-claude-code-mods -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-cot-translation -->
<a id="deepseek-aidsh-experimental-client-ui-cot-translation"></a>

## `@deepseek-ai/dsh-experimental-client-ui-cot-translation`

- `inject`: `translator` · `typert` · `sessionController`
- `refs`: [`TranslationProvider`](subsystems/translation.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/client-ui-cot-translation/src/index.ts:14`](../packages/experimental/client-ui-cot-translation/src/index.ts)

```ts config-catalog
/** Live preferences presented on the bundle's Plugins page. */
export interface Config {
  /** Explicit translation provider, defaulting to Bing. */
  provider: Volatile<CotTranslationPreferences['provider']>
  /** Target language code; auto follows the browser UI locale. */
  targetLanguage: Volatile<string>
}

/** Translation choices; auto targets the active browser UI language. */
export interface CotTranslationPreferences {
  /** Explicit provider selection; requests never fall back to another provider. */
  provider: TranslationProvider
  /** BCP 47 language code, or auto to follow the UI language. */
  targetLanguage: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-cot-translation -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-forge -->
<a id="deepseek-aidsh-experimental-client-ui-forge"></a>

## `@deepseek-ai/dsh-experimental-client-ui-forge`

- `inject`: `forge` · `forgeSession` · `sessionProjections` · `workingDirectory` · `fs` · `subprocess` · `sandbox` · `sandboxPolicy` · `agents`
- `source`: [`packages/experimental/client-ui-forge/src/types.ts:381`](../packages/experimental/client-ui-forge/src/types.ts)

```ts config-catalog
/** Host settings of the forge panel Remote. */
export interface Config {
  /** Git executable name or absolute path in the Session's execution world. */
  gitCommand?: string
  /** Deadline in milliseconds for one Git command, including confinement. */
  gitTimeoutMs?: number
  /** Termination grace period in milliseconds for each Git process. */
  graceMs?: number
  /** Maximum captured bytes per Git output stream. */
  maxOutputBytes?: number
  /** Deadline in milliseconds for one provider sign-in probe. */
  readinessTimeoutMs?: number
  /** Most local branches listed as worktree bases, and most branches in each group of base branches listed for the `branch` scope. */
  maxBranches?: number
  /**
   * Prefix of the branch and checkout directory created for a Session worktree; the first eight
   * hexadecimal digits of the Session id's UUID, a hyphen, and four random hexadecimal digits follow it.
   */
  worktreePrefix?: string
  /** Largest diff, file read to show unchanged lines, or list of base branch refs, in bytes. */
  maxDiffBytes?: number
  /** Most untracked files a local diff or the local changes card includes. */
  maxUntrackedFiles?: number
  /** Most UTF-8 bytes of change request diffs kept in memory for later reads at the same head commit and base branch. */
  maxCachedDiffBytes?: number
  /** Most commits of the `branch` scope listed; a longer branch lists its newest ones. */
  maxCommits?: number
  /**
   * Globs of files in the `test` layer, which the changes view can hide, beside the built-in rules and checked before
   * them; matched against repository-relative paths with dot files included. A repository's `.gitattributes` overrides both.
   */
  testPaths?: string[]
  /**
   * Globs of files in the `interface` layer beside the built-in rules, matched like `testPaths`; checked after
   * `testPaths` and before the built-in rules.
   */
  interfacePaths?: string[]
  /** Most UTF-8 bytes, as JSON, of change request review threads kept in memory for later reads at the same head commit and update time. */
  maxCachedReviewBytes?: number
  /**
   * Age in milliseconds at which review threads kept in memory are read from the code host again; a GitHub pull
   * request's update time does not change when a thread is resolved.
   */
  reviewRefreshMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-client-ui-forge -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp -->
<a id="deepseek-aidsh-experimental-computer-use-cua-driver-mcp"></a>

## `@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp`

- `inject`: `computerUse` · `tools`
- `refs`: [`McpClient`](../packages/mcp/mcp-client/src/index.ts)
- `source`: [`packages/experimental/computer-use-cua-driver-mcp/src/index.ts:20`](../packages/experimental/computer-use-cua-driver-mcp/src/index.ts)

```ts config-catalog
/** Installed executable and MCP connection overrides. */
export interface Config {
  /** Executable path or PATH command; defaults to `cua-driver`. */
  command: string
  /** Arguments passed without a shell; defaults to `['mcp']`. */
  args: string[]
  /** Per-call timeout in milliseconds; omission uses the MCP client's default. */
  toolCallTimeoutMs?: number
  /** Reconnection overrides; defaults to the MCP client's policy. */
  reconnect: McpClient.ReconnectConfig
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-computer-use-cua-driver-mcp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-cua-macos -->
<a id="deepseek-aidsh-experimental-cua-macos"></a>

## `@deepseek-ai/dsh-experimental-cua-macos`

- `inject`: `computerUse` · `tools` · `systemPrompt` · `subprocess` · `agents`
- `refs`: [`CuaConfig`](../packages/experimental/cua/src/index.ts)
- `source`: [`packages/experimental/cua-macos/src/index.ts:34`](../packages/experimental/cua-macos/src/index.ts)

```ts config-catalog
/** Native preparation, source-build signing, operation bounds, and profile-local application grants. */
export interface Config extends CuaConfig {
  /** Interval in milliseconds between permission and position checks while the native guide is open. */
  permissionPollIntervalMs: number
  /**
   * Source-build signing: `ad-hoc` (default) binds grants to the code hash;
   * an object selects an existing certificate in an explicitly configured keychain.
   * Installed packages and `helperPath` keep their own signature.
   */
  sourceSigning: SourceSigning
}

/** Signature selected for source builds; certificates are created and unlocked by the developer. */
export type SourceSigning = 'ad-hoc' | {
  /** Existing codesign certificate name or SHA-1 fingerprint, without a leading dash or whitespace. */
  identity: string
  /** Absolute keychain path. */
  keychain: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-cua-macos -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge -->
<a id="deepseek-aidsh-experimental-forge"></a>

## `@deepseek-ai/dsh-experimental-forge`

- `source`: [`packages/experimental/forge/src/types.ts:588`](../packages/experimental/forge/src/types.ts)

```ts config-catalog
/** Poll cadence and fetch deadline for watched change requests. */
export interface Config {
  /** Poll interval in milliseconds while checks run or mergeability is unknown. */
  activeIntervalMs?: number
  /** Poll interval in milliseconds for a closed request or an open request whose checks have settled. */
  idleIntervalMs?: number
  /** Largest delay in milliseconds between polls after consecutive failures. */
  maxBackoffMs?: number
  /** Deadline in milliseconds for one provider fetch. */
  fetchTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-github -->
<a id="deepseek-aidsh-experimental-forge-github"></a>

## `@deepseek-ai/dsh-experimental-forge-github`

- `inject`: `forge`
- `source`: [`packages/experimental/forge-github/src/index.ts:14`](../packages/experimental/forge-github/src/index.ts)

```ts config-catalog
/** GitHub CLI executable, served hosts, and invocation limits. */
export interface Config {
  /** GitHub CLI executable name or absolute host path. */
  ghCommand?: string
  /** Host names this provider serves; list GitHub Enterprise hosts explicitly. */
  hosts?: string[]
  /** Deadline in milliseconds for one `gh` invocation. */
  timeoutMs?: number
  /** Maximum captured bytes per `gh` output stream and combined JSON bytes of one complete check read or review read. */
  maxOutputBytes?: number
  /**
   * Most review threads counted per pull request in one status read, which reports a lower bound past it, and read in
   * one review read, which reports itself truncated past it.
   */
  maxReviewThreads?: number
  /** Most commits one pull request commit listing returns; GitHub lists at most 250 commits of a pull request. */
  maxCommits?: number
  /** Most files whose viewed marks one read lists; GitHub lists at most 3,000 files of a pull request. */
  maxViewedFiles?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-github -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-session -->
<a id="deepseek-aidsh-experimental-forge-session"></a>

## `@deepseek-ai/dsh-experimental-forge-session`

- `inject`: `forge` · `sessions` · `sessionProjections`
- `source`: [`packages/experimental/forge-session/src/types.ts:91`](../packages/experimental/forge-session/src/types.ts)

```ts config-catalog
/** Deployment settings of `forgeSession`. */
export interface Config {
  /** Deadline in milliseconds for one change request lookup after a push. */
  discoveryTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-forge-session -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-inspector -->
<a id="deepseek-aidsh-experimental-inspector"></a>

## `@deepseek-ai/dsh-experimental-inspector`

- `inject`: `webServer` · `connection`
- `source`: [`packages/experimental/inspector/src/index.ts:66`](../packages/experimental/inspector/src/index.ts)

```ts config-catalog
/** Host plugin configuration. Fetch capture is enabled by default. */
export interface Config extends Omit<InspectorOptions, 'clientOrigins'> {
  /** Browser origins allowed to open the Client ingest WebSocket. */
  clientOrigins?: string[]
}

/** User-facing Host options; every memory and lifecycle bound is configurable. */
export interface InspectorOptions {
  /** Loopback address used by the Worker HTTP and WebSocket endpoint. */
  readonly host?: '127.0.0.1'
  /** First port to bind; occupied ports advance until one is available. */
  readonly port?: number
  /** Additional exact browser origins admitted to the Client ingest socket. */
  readonly clientOrigins?: readonly string[]
  /** Whether to observe calls made through the current global fetch function. */
  readonly captureFetch?: boolean
  /** Maximum request-body prefix retained for one fetch. */
  readonly maxRequestBodyBytes?: number
  /** Maximum response-body prefix retained for one fetch. */
  readonly maxResponseBodyBytes?: number
  /** Maximum raw bytes encoded into one body observation. */
  readonly maxBodyChunkBytes?: number
  /** Maximum total request and response body bytes retained by the Worker. */
  readonly maxJournalBytes?: number
  /** Maximum active and completed fetch requests retained by the Worker. */
  readonly maxRetainedRequests?: number
  /** Maximum encoded bytes accepted in one source transport frame; values below 5121 leave no Cordis snapshot budget and fail. */
  readonly maxSourceFrameBytes?: number
  /** Maximum observation records accepted in one source batch. */
  readonly maxSourceRecordsPerFrame?: number
  /** Maximum records waiting in one producer queue. */
  readonly maxQueuedRecords?: number
  /** Maximum encoded bytes waiting in one producer queue. */
  readonly maxQueuedBytes?: number
  /** Maximum time allowed for the Worker to become ready. */
  readonly startupTimeoutMs?: number
  /** Grace period before a stopping Worker is terminated. */
  readonly stopTimeoutMs?: number
  /** Initial upper bound for randomized Client reconnect delay. */
  readonly clientReconnectBaseMs?: number
  /** Maximum upper bound for randomized Client reconnect delay. */
  readonly clientReconnectMaxMs?: number
  /** Deadline for one Worker-to-Client Runtime or Sources request. */
  readonly clientRuntimeTimeoutMs?: number
  /** Deadline for one non-CDP semantic query. */
  readonly queryTimeoutMs?: number
  /** Maximum live object handles retained per Client Runtime session. */
  readonly maxClientRuntimeObjects?: number
  /** Maximum descriptors returned by one Client property request. */
  readonly maxClientRuntimeProperties?: number
  /** Maximum encoded bytes read for one Client script or source map. */
  readonly maxClientSourceBytes?: number
  /** Maximum Context and Fiber nodes retained in one realm snapshot. */
  readonly maxCordisNodes?: number
  /** Disconnected Cordis snapshots retained after their live realm closes. */
  readonly maxDisconnectedCordisTrees?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-inspector -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-ptc-runtime-python -->
<a id="deepseek-aidsh-experimental-ptc-runtime-python"></a>

## `@deepseek-ai/dsh-experimental-ptc-runtime-python`

- `inject`: `sandbox` · `sandboxPolicy`
- `source`: [`packages/experimental/ptc-runtime-python/src/index.ts:45`](../packages/experimental/ptc-runtime-python/src/index.ts)

```ts config-catalog
/** Plugin config: every cap, changeable from `cordis.yml` (no hardcoded tunables). */
export interface Config {
  /**
   * RLIMIT_CPU in whole seconds (a positive integer — `setrlimit` in the child
   * rejects a float). The child sets the soft limit to `cpuSeconds` and the
   * hard limit to `cpuSeconds + 1`: the kernel delivers SIGXCPU at the soft
   * limit, which the host classifies as a `timeout`; the +1s hard limit is a
   * SIGKILL backstop for a program that traps SIGXCPU. Granularity is whole seconds.
   */
  cpuSeconds?: number
  /** Wall-clock ceiling in milliseconds; backstops CPU time for programs awaiting a promise nobody resolves. */
  maxWallMs?: number
  /**
   * RLIMIT_AS in mebibytes; caps address space so a runaway allocation fails
   * cleanly. Not applied on Darwin, where the dyld shared cache mapped into
   * every process at exec exceeds any practical cap and the kernel rejects
   * the call; `cpuSeconds` and `maxWallMs` still bound the run there. Bounds
   * `maxLogBytes`/`maxValueBytes` at load on EVERY platform (this static check
   * runs on Darwin too, where only the runtime `setrlimit` is skipped): each
   * budget times a worst-case Unicode expansion must fit this byte count minus a
   * fixed interpreter baseline, so a near-budget output cannot breach the address
   * space during the child's build-and-encode.
   */
  addressSpaceMb?: number
  /**
   * Shared byte budget for captured log text (host-side ledger). Bounded at load
   * against `addressSpaceMb`: the child builds and encodes a near-budget entry
   * under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline (see `addressSpaceMb`) — a load-time rejection, not a
   * runtime clamp. Also bounded at load by the host's configured heap like
   * `maxValueBytes` (see its JSDoc): the effective frame cap minus the frame
   * envelope.
   */
  maxLogBytes?: number
  /**
   * Byte cap for the completion value. Bounded at load against `addressSpaceMb`
   * the same way `maxLogBytes` is: the child builds and encodes a near-budget
   * value under RLIMIT_AS with several copies live at once, so this cap times the
   * worst-case Unicode expansion must fit the address space left after the
   * interpreter baseline. Both budgets are ALSO bounded at load by the host's
   * configured heap: the effective frame cap (the protocol cap, or a lower
   * heap-derived ceiling when the host heap cannot safely parse a near-cap
   * frame — see `hostFrameParseCeiling`) minus the frame envelope, so a budget
   * whose honest frame could OOM the host's own JSON.parse is rejected up
   * front.
   */
  maxValueBytes?: number
  /** SIGTERM→SIGKILL grace period on kill, matching bash-local's default. */
  graceMs?: number
  /**
   * Absolute path, relative path, or basename of a CPython 3.10+ interpreter.
   * Resolved and validated once at plugin load under a five-second force-kill
   * deadline; a basename searches `PATH`.
   */
  pythonBin?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-ptc-runtime-python -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text -->
<a id="deepseek-aidsh-experimental-speech-to-text"></a>

## `@deepseek-ai/dsh-experimental-speech-to-text`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/speech-to-text/src/index.ts:20`](../packages/experimental/speech-to-text/src/index.ts)

```ts config-catalog
/** Live selection read before a transcription starts; `configure()` writes it through the profile. */
export interface Config {
  /** Registered provider selected when the caller omits an id. */
  defaultProvider: Volatile<string>
  /** Provider language hint selected when the caller omits one. */
  language: Volatile<string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text-sensevoice -->
<a id="deepseek-aidsh-experimental-speech-to-text-sensevoice"></a>

## `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice`

- `inject`: `speechToText` · `subprocess`
- `source`: [`packages/experimental/speech-to-text-sensevoice/src/config.ts:6`](../packages/experimental/speech-to-text-sensevoice/src/config.ts)

```ts config-catalog
/** Local runtime, inference, and retention settings. */
export interface Config {
  /** Unique registration id; consumers select this exact id. */
  providerId: string
  /** Absolute directory for verified ONNX models. */
  dataRoot: string
  /** Existing directory containing the selected ONNX model and tokens.txt; omission downloads verified files. */
  modelDirectory?: string | undefined
  /** Existing Silero VAD ONNX file; omission downloads the verified model. */
  vadModelPath?: string | undefined
  /** Weight precision; INT8 minimizes first-use download and model storage. */
  precision: 'int8' | 'fp32'
  /** Explicit Hugging Face-compatible origin; bypasses automatic selection and public fallback. */
  modelOrigin?: string | undefined
  /** Hugging Face-compatible origins compared before downloading each missing asset. */
  modelOrigins: string[]
  /** Deadline for concurrent HEAD probes, including redirects to the actual asset. */
  modelProbeTimeoutMs: number
  /** CPU intra-operation thread count. */
  threads: number
  /** Maximum speech segment length passed to the recognizer. */
  segmentSeconds: number
  /** Silero speech probability threshold. */
  vadThreshold: number
  /** Minimum speech duration retained by VAD. */
  minSpeechSeconds: number
  /** Silence separating two speech segments. */
  minSilenceSeconds: number
  /** Recording audio restored ahead of the first VAD segment, which cold start reports late; zero disables it. */
  vadOnsetPaddingSeconds: number
  /** Maximum decoded WAV bytes accepted by the private worker. */
  maxAudioBytes: number
  /** Deadline for runtime preparation and cold model loading. */
  prepareTimeoutMs: number
  /** Deadline for one inference after the worker is ready. */
  inferenceTimeoutMs: number
  /** Idle period before stopping the worker; zero keeps it warm. */
  idleTimeoutMs: number
  /** Maximum accepted running and waiting transcriptions. */
  maxPending: number
  /** Managed process termination grace period. */
  graceMs: number
  /** Maximum retained worker diagnostic bytes. */
  maxLogBytes: number
  /** Maximum transcript response bytes. */
  maxResponseBytes: number
  /** Minimum interval between intermediate download progress notifications. */
  progressIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-speech-to-text-sensevoice -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-subagent-oar -->
<a id="deepseek-aidsh-experimental-subagent-oar"></a>

## `@deepseek-ai/dsh-experimental-subagent-oar`

- `inject`: `subagents`
- `source`: [`packages/experimental/subagent-oar/src/index.ts:25`](../packages/experimental/subagent-oar/src/index.ts)

```ts config-catalog
/** Native runtime selection and deployment settings for one provider instance. */
export interface Config {
  /** OAR default-runtime id; unknown ids fail during plugin activation. */
  runtime: string
  /** Name registered on ctx.subagents (default oar). */
  providerName?: string
  /** Native model id; omission preserves the runtime's model selection. */
  model?: string
  /** Native reasoning effort; unsupported choices fail during startup. */
  effort?: string
  /** Explicit entries applied after ambient credential scrubbing; null removes a value. */
  env?: Record<string, string | null>
  /** Native launch arguments, including permission settings; omission uses OAR defaults. */
  launchArgs?: string[]
  /** Optional turn deadline in milliseconds after startup; omission uses parent cancellation only. */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-subagent-oar -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-tool-subagent-oar -->
<a id="deepseek-aidsh-experimental-tool-subagent-oar"></a>

## `@deepseek-ai/dsh-experimental-tool-subagent-oar`

- `inject`: `tools` · `subagents`
- `source`: [`packages/experimental/tool-subagent-oar/src/index.ts:12`](../packages/experimental/tool-subagent-oar/src/index.ts)

```ts config-catalog
/** Deployment-owned runtime choices exposed by the external delegation tool. */
export interface Config {
  /** Model-visible runtime aliases mapped to registered subagent provider names. */
  providers: Record<string, string>
  /** Model-facing tool name (default subagent_oar). */
  toolName?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-tool-subagent-oar -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-translator -->
<a id="deepseek-aidsh-experimental-translator"></a>

## `@deepseek-ai/dsh-experimental-translator`

- `source`: [`packages/experimental/translator/src/index.ts:25`](../packages/experimental/translator/src/index.ts)

```ts config-catalog
/** Routing and bounds for anonymous requests and independent native model translation. */
export interface Config {
  /** Provider selected when a consumer omits it. */
  provider: TranslationProvider
  /** Google-compatible anonymous translation endpoint. */
  googleEndpoint: string
  /** Bing-compatible Microsoft Edge browser translation endpoint. */
  bingEndpoint: string
  /** Deadline covering the request and complete response body, in milliseconds. */
  timeoutMs: number
  /** Maximum UTF-16 code units per request; at least two to admit one supplementary-plane character. */
  maxTextChars: number
  /** Maximum anonymous JSON-body bytes or paid assembled UTF-8 translation bytes. */
  maxResponseBytes: number
  /** Deadline for native admission and complete translation output, in milliseconds. */
  deepseekTimeoutMs: number
  /** Requested output-token cap for independent native Flash translation. */
  deepseekMaxOutputTokens: number
}

/** Explicit anonymous endpoint or native paid model route. */
export type TranslationProvider = AnonymousTranslationProvider | PaidTranslationProvider

/** Anonymous browser endpoint selected for one translation. */
export type AnonymousTranslationProvider = 'google' | 'bing'

/** Explicit native DeepSeek credential route selected for paid translation. */
export type PaidTranslationProvider = 'deepseek-account' | 'deepseek-official'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-translator -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-experimental-worktree -->
<a id="deepseek-aidsh-experimental-worktree"></a>

## `@deepseek-ai/dsh-experimental-worktree`

- `inject`: `workingDirectory` · `fs` · `subprocess` · `sandbox` · `sandboxPolicy` · `sessionProjections`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/experimental/worktree/src/index.ts:36`](../packages/experimental/worktree/src/index.ts)

```ts config-catalog
/** Worktree location, generated names, executables, subprocess resource limits, and the archive cleanup switch. */
export interface Config {
  /** Keep every checkout when its Session is archived; editable live from the Plugins page. */
  retainOnArchive: Volatile<boolean>
  /** Relative checkout pool inside the source repository. */
  directory?: string
  /** Prefix for automatically generated branch and checkout names. */
  namePrefix?: string
  /** Executable name or absolute execution-world path of a Git release that honors `GIT_NO_LAZY_FETCH`. */
  gitCommand?: string
  /** Node executable used for sandboxed directory allocation. */
  nodeCommand?: string
  /** Deadline in milliseconds for one command. */
  timeoutMs?: number
  /** Subprocess termination grace in milliseconds. */
  graceMs?: number
  /**
   * Maximum captured bytes per subprocess output stream; archive inspection
   * streams `git status`, and inspection and restoration stream the worktree
   * listing, so it bounds only their stderr.
   */
  maxOutputBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-experimental-worktree -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-feishu-settings -->
<a id="deepseek-aidsh-feishu-settings"></a>

## `@deepseek-ai/dsh-feishu-settings`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/host/feishu-settings/src/index.ts:39`](../packages/host/feishu-settings/src/index.ts)

```ts config-catalog
/** Runtime switch this product's own row publishes to the Settings page. */
export interface Config {
  /**
   * Whether the bundled bridge channel may run. The Loader resolves this from
   * the profile patch. Activation uses the startup value; the live reference
   * also answers the Settings page in this boot.
   */
  enabled: Volatile<boolean>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-feishu-settings -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-file-reference-local -->
<a id="deepseek-aidsh-file-reference-local"></a>

## `@deepseek-ai/dsh-file-reference-local`

- `inject`: `agents` · `workingDirectory`
- `source`: [`packages/context/file-reference-local/src/index.ts:35`](../packages/context/file-reference-local/src/index.ts)

```ts config-catalog
/** Local file-reference discovery configuration. */
export interface Config {
  /** Maximum ranked candidates returned for one query. */
  maxResults?: number
  /** Maximum indexed files and directories per agent workspace. */
  maxEntries?: number
  /** Directory basenames never traversed or offered. */
  excludedDirectories?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-file-reference-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-fs-local -->
<a id="deepseek-aidsh-fs-local"></a>

## `@deepseek-ai/dsh-fs-local`

- `source`: [`packages/fs/fs-local/src/index.ts:51`](../packages/fs/fs-local/src/index.ts)

```ts config-catalog
/** Configuration for the local filesystem backend. */
export interface Config {
  /** Base directory for relative paths. Defaults to `process.cwd()`. */
  cwd?: string
  /**
   * Exclusive UTF-8 byte limit on each overwrite-diff side, capped by the
   * runtime's safe allocation/decode maximum. Defaults to 10 MiB.
   */
  diffBasisMaxBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-fs-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-fs-sandbox -->
<a id="deepseek-aidsh-fs-sandbox"></a>

## `@deepseek-ai/dsh-fs-sandbox`

- `inject`: `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-fs-local)
- `source`: [`packages/fs/fs-sandbox/src/index.ts:45`](../packages/fs/fs-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local backend's knobs verbatim (`cwd` resolution default
 * and `diffBasisMaxBytes` overwrite-presentation bound). The sandbox default
 * (mode + `workspace-write` fallback root) is NOT here — `ctx.sandboxPolicy`
 * resolves each calling session for every enforcing capability.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-fs-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-goal -->
<a id="deepseek-aidsh-goal"></a>

## `@deepseek-ai/dsh-goal`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/goal/goal/src/index.ts:176`](../packages/goal/goal/src/index.ts)

```ts config-catalog
/** Deployment defaults for goal creation. */
export interface Config {
  /** Total rounds used when a create request omits its own cap. */
  defaultMaxGoalRounds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-goal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-goal-round-driver -->
<a id="deepseek-aidsh-goal-round-driver"></a>

## `@deepseek-ai/dsh-goal-round-driver`

- `inject`: `agents` · `goals` · `sessions` · `tools`
- `source`: [`packages/goal/goal-round-driver/src/index.ts:38`](../packages/goal/goal-round-driver/src/index.ts)

```ts config-catalog
/** Driver configuration; without `transientErrorResume` every turn error disarms continuation. */
export interface Config {
  /** Opt-in bounded resume after a transient model error; absent keeps every turn error a stop. */
  transientErrorResume?: TransientErrorResumeConfig | undefined
}

/** Opt-in bounded continuation after an admitted goal round fails with a transient model error. */
export interface TransientErrorResumeConfig {
  /** Consecutive automatic resumes per goal revision; any completed goal round resets the count. */
  maxAttempts: number
  /** Milliseconds from the failed round's idle point to the resumed round. */
  delayMs: number
  /** `LlmFailure.code` values treated as transient. */
  codes: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-goal-round-driver -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-guard-drama -->
<a id="deepseek-aidsh-guard-drama"></a>

## `@deepseek-ai/dsh-guard-drama`

- `inject`: `tools`
- `source`: [`packages/guard/drama-gate/src/index.ts:47`](../packages/guard/drama-gate/src/index.ts)

```ts config-catalog
/** Plugin config, validated by the same-named schemastery schema plus the load-time checks in `apply`. */
export interface Config {
  /**
   * Absolute workspace root used only when the session states no working
   * directory of its own (default: none). The session's own cwd always wins,
   * because treating a configured root as stronger would read one conversation's
   * project while judging another's call.
   */
  workspaceRoot?: string
  /** Directory name below the workspace root that holds the drama projects (default `short-drama`). */
  workshopDir?: string
  /** Absolute project root that overrides the workshop-root derivation (default: none). */
  projectRoot?: string
  /** Refuse a Jubian write/paid method that carries no `idempotency_key` (default `true`). */
  idempotencyKey?: boolean
  /** Refuse a write/edit that would land an invalid shot script or matched JSON (default `true`). */
  shotScript?: boolean
  /** Refuse a paid storyboard submission while no `official=true` asset record exists (default `true`). */
  officialAssets?: boolean
  /**
   * Refuse creating billed assets — `jubian_video` `image_generate` or `image_generate_batch` — until
   * the project root holds a fresh `_probe/asset-reconcile.json` that is
   * `ready` and fully disposed (default `true`). The manifest records what this
   * pipeline generated, not what the Jubian project already has, so the evidence
   * is what keeps an existing asset from being regenerated.
   */
  reconcileFirst?: boolean
  /** Explain a call to a retired MUSE tool name instead of a bare `UNKNOWN_TOOL` (default `true`). */
  museToolNames?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-guard-drama -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-headless -->
<a id="deepseek-aidsh-headless"></a>

## `@deepseek-ai/dsh-headless`

- `inject`: `agentDefaultModel` · `agents` · `sessions`
- `refs`: [`ApprovalPolicy`](subsystems/approval.zh.md)
- `source`: [`packages/bundle/headless/src/index.ts:48`](../packages/bundle/headless/src/index.ts)

```ts config-catalog
/** Plugin config: the task and run options resolved from this app's injected provider service. */
export interface Config {
  /** The prompt text for the single run; absent when the task arrives on stdin. */
  task?: string
  /** Exact Session identity to adopt; absent for a fresh random identity. An id with no stored Session fails. */
  sessionId?: string
  /** Whether stdout carries the machine-readable event stream instead of final text. */
  json?: boolean
  /** Permission preset applied before the task; an explicit CLI flag takes precedence. Omission keeps current policy. */
  permissionMode?: string
  /** Approval behavior applied after preset selection; an explicit CLI flag takes precedence. Omission keeps current policy. */
  approvalPolicy?: ApprovalPolicy
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-headless -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hmr -->
<a id="deepseek-aidsh-hmr"></a>

## `@deepseek-ai/dsh-hmr`

- `refs`: `ChokidarOptions` (`chokidar`)
- `source`: [`packages/boot/hmr/src/index.ts:56`](../packages/boot/hmr/src/index.ts)

```ts config-catalog
/** Module roots and watcher timing, with Chokidar deployment options. */
export interface HmrConfig extends ChokidarOptions {
  /** Directory resolved against the owning context's base URL. */
  base?: string
  /** Module watch roots; an empty list leaves only explicit configuration watches. */
  root: string[]
  /** Milliseconds for combining module changes. */
  debounce: number
  /** Glob patterns excluded from module watching. */
  ignored: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hmr -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hooks-claude-code -->
<a id="deepseek-aidsh-hooks-claude-code"></a>

## `@deepseek-ai/dsh-hooks-claude-code`

- `inject`: `shell` · `agents` · `workingDirectory`
- `source`: [`packages/experimental/hooks-claude-code/src/index.ts:50`](../packages/experimental/hooks-claude-code/src/index.ts)

```ts config-catalog
/** Plugin config: where the CC hook config lives + substitution roots. */
export interface Config {
  /**
   * Path to a `hooks.json` or a settings file whose `hooks` key holds the config.
   * Process-level: read once at load, a relative path resolves against the process
   * launch cwd, so one config applies to the whole process.
   * TODO(per-session-hook-config): per-session discovery of a project-local
   * `hooks.json` from each `session/new.cwd`.
   */
  configPath: string
  /**
   * Replaces `${CLAUDE_PLUGIN_ROOT}` in command strings (the plugin's root dir).
   */
  pluginRoot?: string
  /**
   * Replaces `${CLAUDE_PROJECT_DIR}` in command strings AND is exported as the
   * `CLAUDE_PROJECT_DIR` env var for hook processes. When omitted, the env var
   * defaults per-run to the agent's current directory (the
   * same dir the hook runs in) — Claude Code always exports this var, and common
   * unmodified hooks reference `$CLAUDE_PROJECT_DIR` for project-relative paths.
   */
  projectDir?: string
  /** Default per-hook timeout in ms when a hook sets none (CC default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hooks-claude-code -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-hooks-codex -->
<a id="deepseek-aidsh-hooks-codex"></a>

## `@deepseek-ai/dsh-hooks-codex`

- `inject`: `shell` · `agents` · `workingDirectory`
- `source`: [`packages/experimental/hooks-codex/src/index.ts:49`](../packages/experimental/hooks-codex/src/index.ts)

```ts config-catalog
/** Plugin config: where the Codex hooks.json lives + the model name for payloads. */
export interface Config {
  /**
   * Path to a Codex `hooks.json`. Process-level: read once at load, a relative
   * path resolves against the process launch cwd.
   * TODO(per-session-hook-config): per-session project-local discovery from each
   * `session/new.cwd`.
   */
  configPath: string
  /** The model name stamped on every payload (Codex includes `model` on each event). */
  model?: string
  /** Default per-hook timeout in ms when a hook sets none (Codex default: 600000). */
  defaultTimeoutMs?: number
  /** Character cap for the `hook/result` event's persisted stderr summary. */
  stderrSummaryMaxChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-hooks-codex -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-directory-picker-browse -->
<a id="deepseek-aidsh-host-directory-picker-browse"></a>

## `@deepseek-ai/dsh-host-directory-picker-browse`

- `source`: [`packages/host/directory-picker-browse/src/index.ts:181`](../packages/host/directory-picker-browse/src/index.ts)

```ts config-catalog
/** Validated plugin configuration. */
export interface Config {
  /** Complete-result bound of one listing level; see {@link BrowseDirectoryPicker.Config}. */
  maxEntries: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-directory-picker-browse -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-frontend-static -->
<a id="deepseek-aidsh-host-frontend-static"></a>

## `@deepseek-ai/dsh-host-frontend-static`

- `inject`: `webServer` · `connection`
- `source`: [`packages/host/frontend-static/src/index.ts:34`](../packages/host/frontend-static/src/index.ts)

```ts config-catalog
/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-frontend-static -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-open-in-app -->
<a id="deepseek-aidsh-host-open-in-app"></a>

## `@deepseek-ai/dsh-host-open-in-app`

- `inject`: `webServer` · `connection` · `subprocess`
- `source`: [`packages/host/open-in-app/src/index.ts:50`](../packages/host/open-in-app/src/index.ts)

```ts config-catalog
/** Open-in-app host configuration. */
export interface Config {
  /**
   * Per-command deadline in milliseconds for catalog-resolution host
   * commands (`xcode-select`, the Windows registry reads).
   */
  readonly probeTimeoutMs: number
  /**
   * Per-command deadline in milliseconds for icon-extraction host commands
   * (`plutil`/`sips` on macOS, the PowerShell extraction on Windows).
   */
  readonly iconTimeoutMs: number
  /**
   * Early-failure watch window per launch, in milliseconds: a launcher still
   * running when the window closes counts as launched and keeps running, so
   * this bounds how long the open route holds a successful launch, not how
   * long an application may live.
   */
  readonly launchWatchMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-open-in-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-product-telemetry-otel -->
<a id="deepseek-aidsh-host-product-telemetry-otel"></a>

## `@deepseek-ai/dsh-host-product-telemetry-otel`

- `inject`: `otel`
- `source`: [`packages/host/product-telemetry-otel/src/index.ts:18`](../packages/host/product-telemetry-otel/src/index.ts)

```ts config-catalog
/** Collector routing, application identity, and bounded in-memory batch settings. */
export interface Config {
  /** Full HTTP(S) logs URL. */
  endpoint: string
  /** Collector routing header. */
  channel: string
  /** Resource service.name supplied by the application composition. */
  serviceName: string
  /** Resource service.version supplied by the application composition. */
  serviceVersion: string
  /** Omit to honor OTEL_EXPORTER_OTLP_LOGS_COMPRESSION / OTEL_EXPORTER_OTLP_COMPRESSION. */
  compression?: 'none' | 'gzip'
  /** Maximum records per export; must not exceed maxQueueSize. */
  maxExportBatchSize: number
  /** Maximum queued records; the SDK drops new records when full. */
  maxQueueSize: number
  /** Delay before exporting a partial batch. */
  scheduledDelayMillis: number
  /** Exporter HTTP deadline, including SDK transient-error retries. */
  timeoutMillis: number
  /** Processor deadline for one batch export. */
  exportTimeoutMillis: number
  /** Drain deadline; expiry cancels pending exports before disposal completes. */
  shutdownTimeoutMillis: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-product-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-host-webserver -->
<a id="deepseek-aidsh-host-webserver"></a>

## `@deepseek-ai/dsh-host-webserver`

- `source`: [`packages/host/webserver/src/index.ts:97`](../packages/host/webserver/src/index.ts)

```ts config-catalog
/** Web server listen, TLS, and response-compression config. */
export interface Config {
  /**
   * Listen address: a concrete IPv4 or IPv6 literal of one local interface,
   * for example the container's own Pod address from `hostname -i`. A loopback
   * literal (any address in 127/8, `::1`, or a mapped form of either) keeps the
   * server on this machine; any other literal serves the network that address
   * belongs to, over plain HTTP unless `tls` is set. The unspecified address —
   * IPv4 any, IPv6 any, and the IPv4-mapped forms of IPv4 any — is rejected at
   * load: it would expose the port on every interface at once.
   */
  host: string
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * Serve HTTPS with this certificate and key instead of plain HTTP. Both files
   * are read once, before the listener binds: an unreadable or empty file,
   * invalid PEM, or a key that does not match the certificate rejects
   * initialization rather than falling back to HTTP. The material is never
   * re-read, so replacing a certificate takes a reload. Omitted or null listens
   * over plain HTTP.
   */
  tls?: TlsConfig
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
}

/**
 * TLS material for the HTTPS listener: one certificate chain file and the
 * private key file it pairs with. Both hold PEM text and both resolve against
 * the process working directory.
 */
export interface TlsConfig {
  /** Certificate chain file, leaf certificate first, PEM, no passphrase. */
  certFile: string
  /** Private key file for the chain's leaf certificate; unencrypted PEM. */
  keyFile: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-host-webserver -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-jobs-local -->
<a id="deepseek-aidsh-jobs-local"></a>

## `@deepseek-ai/dsh-jobs-local`

- `source`: [`packages/jobs/jobs-local/src/index.ts:46`](../packages/jobs/jobs-local/src/index.ts)

```ts config-catalog
/** Configuration for the process-local job registry. */
export interface Config {
  /**
   * Maximum `running` plus `stopping` jobs per exact owner or in the shared unowned bucket;
   * omission defaults to 10.
   */
  maxConcurrentJobsPerOwner?: number
  /** Live ring retention per job in UTF-8 bytes; omission defaults to 262144. */
  retainBytes?: number
  /**
   * Ring retention kept after a job settles, in UTF-8 bytes; omission defaults to 16384.
   * Settlement keeps every byte the model cursor has not consumed on top of
   * this cap; the first terminal model read then trims to it.
   */
  settledRetainBytes?: number
  /** Poll interval for a job's pull sources, in milliseconds; omission defaults to 150. */
  pumpPollMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-jobs-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-account -->
<a id="deepseek-aidsh-llm-deepseek-account"></a>

## `@deepseek-ai/dsh-llm-deepseek-account`

- `inject`: `llm`
- `refs`: [`ModelListingConfig`](../packages/llm/llm-deepseek/src/index.ts) · [`ModelOverride`](../packages/llm/llm-deepseek/src/index.ts) · [`ProtocolConfig`](../packages/llm/llm-deepseek/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-deepseek-account/src/config.ts:15`](../packages/llm/llm-deepseek-account/src/config.ts)

```ts config-catalog
/** Account route configuration; authentication comes exclusively from the account service. */
export interface Config extends Omit<ProtocolConfig, 'models'>, ModelListingConfig {
  /** Field overrides by model id, layered over the account listing and the built-in catalog. */
  modelOverrides: Volatile<Record<string, ModelOverride>>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-api-key -->
<a id="deepseek-aidsh-llm-deepseek-api-key"></a>

## `@deepseek-ai/dsh-llm-deepseek-api-key`

- `inject`: `llm`
- `refs`: [`ModelListingConfig`](../packages/llm/llm-deepseek/src/index.ts) · [`ProtocolConfig`](../packages/llm/llm-deepseek/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-deepseek-api-key/src/config.ts:18`](../packages/llm/llm-deepseek-api-key/src/config.ts)

```ts config-catalog
/** Messages configuration with a per-request API-key reference. */
export interface Config extends ProtocolConfig, ModelListingConfig {
  /** Credential reference resolved per request; defaults to DEEPSEEK_API_KEY. */
  apiKeyEnv: Volatile<string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-deepseek-api-key -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-pi-ai -->
<a id="deepseek-aidsh-llm-pi-ai"></a>

## `@deepseek-ai/dsh-llm-pi-ai`

- `inject`: `llm`
- `refs`: `Api` (`@earendil-works/pi-ai`) · `CacheRetention` (`@earendil-works/pi-ai`) · `Model` (`@earendil-works/pi-ai`) · `ModelThinkingLevel` (`@earendil-works/pi-ai`) · `OpenAICompletionsCompat` (`@earendil-works/pi-ai`) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · `ThinkingBudgets` (`@earendil-works/pi-ai`) · `Transport` (`@earendil-works/pi-ai`) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/llm/llm-pi-ai/src/config.ts:255`](../packages/llm/llm-pi-ai/src/config.ts)

```ts config-catalog
/** Plugin configuration: the provider routes this instance owns. */
export interface Config {
  /**
   * pi-ai provider routes, keyed by provider. An empty (or omitted) dict is
   * the dormant settings-driven posture: the adapter mounts with no routes
   * and registers them the moment a settings section supplies profiles.
   */
  providers: Volatile<Record<string, PiAiProviderProfile>>
}

/** Configuration for one pi-ai provider route; the `providers` dict key IS the route. */
export interface PiAiProviderProfile {
  /** Credential reference (environment-variable name) resolved per request through `ctx.credentials`. */
  apiKeyEnv?: string
  /** Name shown by configuration surfaces; defaults to the route key. */
  displayName?: string
  /**
   * Wire protocol every model on this route speaks. Omission keeps each
   * installed catalog model's own protocol, which is why a catalog route needs
   * no protocol at all; a route the catalog does not ship must name one.
   */
  api?: string
  /** Endpoint for this route's models; defaults to the installed catalog's endpoint. */
  baseURL?: string
  /** Exact direct Google Generative Language model enabled for Host audio review. */
  geminiAudioModel?: string
  /**
   * This route's model catalog. Omission serves the installed catalog for the
   * route unchanged; an explicit list replaces it, each entry defaulting its
   * unset fields from the installed model of the same id.
   */
  models?: PiAiModelProfile[]
  /**
   * Installed-catalog customizations by model id: each entry reshapes that
   * one model with the same fields a {@link models} entry takes, while the
   * rest of the catalog keeps serving untouched. Only meaningful on a catalog
   * route with no `models` list — `models` already replaces the catalog, so
   * an override beside it, on a route the catalog does not ship, or naming a
   * model the catalog does not describe is refused rather than skipped.
   */
  modelOverrides?: Record<string, PiAiModelOverride>
  /**
   * pi-ai wire-compatibility switches defaulting every model on this route
   * whose protocol declares them; each model's own `compat` overrides per
   * field. What neither sets keeps the installed catalog entry's value, then
   * pi-ai's own detection. A switch no model on the route could read is
   * refused rather than left looking applied.
   */
  compat?: PiAiCompatProfile
  /**
   * Context capacity for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 1,000,000). A guess by construction, so
   * a deployment whose gateway serves smaller models corrects it here.
   */
  defaultContextWindow?: number
  /**
   * Output capability for a model this route lists that neither the entry nor
   * the installed catalog sizes (default 128,000). This sizes the model; it
   * never becomes a per-request cap on its own.
   */
  defaultMaxTokens?: number
  /**
   * Request modalities for a model this route lists that neither its entry's
   * {@link PiAiModelProfile.input} nor the installed catalog declares (default
   * `[text]`). A fallback like the capacities above, not an override: a
   * catalog model keeps the modalities the catalog records for it, and this
   * value never narrows one. A gateway serving vision models the catalog does
   * not describe declares `[text, image]` once here instead of on every entry.
   * Unlike an entry's list, this one may not be empty — nothing sits below it
   * to answer instead.
   */
  defaultInput?: PiAiModality[]
  /** Provider request headers, validated against Fetch when the profile resolves; Harness attribution wins reserved names. */
  headers?: Record<string, string>
  /** Provider-neutral pi-ai reasoning level. */
  reasoning?: ModelThinkingLevel
  /** Token budgets used by reasoning providers that support them. */
  thinkingBudgets?: ThinkingBudgets
  /** Prompt-cache retention preference. */
  cacheRetention?: CacheRetention
  /** Streaming transport preference. */
  transport?: Transport
  /** HTTP/provider SDK timeout in milliseconds. */
  timeoutMs?: number
  /** WebSocket connection timeout in milliseconds. */
  websocketConnectTimeoutMs?: number
  /** Maximum provider idle time while one stream read is outstanding. */
  streamIdleTimeoutMs?: number
  /**
   * Maximum base64-encoded image payload per request. When a request's
   * accumulated images exceed it, the oldest images are replaced by text
   * placeholders until the request fits, so a long session keeps completing
   * requests instead of being rejected by a request-size cap.
   */
  maxRequestImageBytes?: number
  /**
   * Maximum retained image occurrences per request. A request carrying more
   * fails with `IMAGE_OFFLOAD_REQUIRED` naming how many of the oldest
   * occurrences to offload.
   */
  maxRequestImages?: number
  /**
   * Oldest occurrences offloaded per count overflow (default 10, capped at
   * {@link maxRequestImages}); an explicit value must not exceed it. Larger
   * steps rewrite the request prefix less often.
   */
  imageOffloadCountQuantum?: number
  /** Total-pixel budget for each deterministic inline request version. */
  requestImagePixelBudget?: number
  /**
   * Raw encoded-byte target for each deterministic inline request version;
   * the smallest quality-ladder output is used when no quality fits.
   */
  requestImageMaxBytes?: number
  /** Provider-owned model-request retry policy; omission uses normal mode with five retries. */
  retryPolicy?: RetryPolicyConfig
}

/** One configured model entry: an id plus the catalog fields it overrides. */
export interface PiAiModelProfile {
  /** Model id sent to the provider and accepted by {@link GenerateOptions.model}. */
  id: string
  /** Display name for selectors; defaults to the catalog name, then the id. */
  name?: string
  /** Maximum combined request and response context in tokens. */
  contextWindow?: number
  /**
   * Maximum output tokens. Configuring one also makes it this model's
   * per-request default; a value inherited from the installed catalog, or the
   * route's fallback, is the model's capability and never becomes a request
   * default on its own.
   */
  maxTokens?: number
  /**
   * Request modalities this model accepts. Absent — or empty, which describes
   * a model that accepts nothing and so states no answer either — keeps the
   * installed catalog entry's modalities, then the route's `defaultInput`.
   * Declaring images is what makes a hand-declared vision model usable, and
   * declaring text alone corrects a catalog model whose gateway does not serve
   * what the catalog records. This is a claim about the endpoint, not a check
   * of it: nothing interrogates a gateway for what it accepts, so a model
   * claiming images its endpoint refuses is refused by the provider instead,
   * mid-turn.
   */
  input?: PiAiModality[]
  /**
   * Selectable reasoning efforts. Absent inherits the installed catalog
   * entry's capability (a hand-declared model has none and does not reason);
   * `false` declares a non-reasoning model, which is how a profile strips
   * reasoning from a catalog model its gateway cannot serve; a non-empty dict
   * declares the offered levels and their wire spellings.
   */
  reasoningEfforts?: false | PiAiReasoningEfforts
  /** Request Google thought summaries through an OpenAI-compatible gateway; opt-in per model. */
  googleThoughtSummaries?: boolean
  /** pi-ai wire-compatibility switches for this model, winning over the route's per field; one its protocol does not declare is refused. */
  compat?: PiAiCompatProfile
}

/**
 * Customization of one installed catalog model, keyed by its id in the
 * route's `modelOverrides` dict — the same fields a `models` entry may set,
 * with the id living in the key. Unlike a `models` list, overrides leave the
 * rest of the catalog serving untouched, which is what makes "correct one
 * model, keep the other thirty-seven" a three-line edit.
 */
export type PiAiModelOverride = Omit<PiAiModelProfile, 'id'>

/**
 * pi-ai wire-compatibility switches, set on the route (its models' default) or
 * per model (winning over the route, field by field).
 *
 * pi-ai decides each of these from the provider id and baseURL when no layer
 * sets it, and a private gateway's URL says nothing: for an endpoint it does
 * not recognize the detection answers as though it were OpenAI itself, which
 * is wrong for most OpenAI-compatible gateways. So every field here is one a
 * deployment must be able to state because nothing can infer it, while the
 * fields pi-ai's catalog sets for a named vendor stay withheld.
 *
 * A field belongs to the protocols whose upstream compat type declares it: a
 * model-level switch its protocol does not take fails resolution, and a
 * route-level one skips past models it cannot fit. "The three Responses
 * protocols" below means `openai-responses`, `azure-openai-responses`, and
 * `openai-codex-responses`, which pi-ai gives one shared compat type, so a
 * switch settable on one is settable on all three.
 */
export interface PiAiCompatProfile {
  /** Whether the endpoint accepts `store`; `openai-completions`. */
  supportsStore?: boolean
  /**
   * Whether the endpoint accepts the `developer` role for the system prompt,
   * which pi-ai sends only to a reasoning model; `false` keeps `system`.
   * `openai-completions` and the three Responses protocols.
   */
  supportsDeveloperRole?: boolean
  /** Whether the endpoint accepts `reasoning_effort`; `openai-completions`. */
  supportsReasoningEffort?: boolean
  /** Whether the endpoint accepts `stream_options: {include_usage: true}`; `openai-completions`. */
  supportsUsageInStreaming?: boolean
  /**
   * Whether streams include `finish_reason`; `false` lets pi-ai infer the
   * terminal reason when the stream ends; `openai-completions`.
   */
  supportsFinishReason?: boolean
  /** Which output-cap field the endpoint reads; `openai-completions`. */
  maxTokensField?: NonNullable<OpenAICompletionsCompat['maxTokensField']>
  /** Whether tool results must carry `name`; `openai-completions`. */
  requiresToolResultName?: boolean
  /** Whether a user message after tool results needs an assistant message between; `openai-completions`. */
  requiresAssistantAfterToolResult?: boolean
  /** Whether thinking blocks must travel as text in `<thinking>` delimiters; `openai-completions`. */
  requiresThinkingAsText?: boolean
  /** Whether replayed assistant messages need an empty `reasoning_content` while reasoning is on; `openai-completions`. */
  requiresReasoningContentOnAssistantMessages?: boolean
  /** Reasoning parameter format the endpoint expects; `openai-completions`. */
  thinkingFormat?: PiAiThinkingFormat
  /** Whether to send `tool_stream: true` for GLM endpoints when tools are present; `openai-completions`. */
  zaiToolStream?: boolean
  /**
   * Kwargs sent as `chat_template_kwargs`, which pi-ai reads only under the
   * two `chat-template` thinking formats; `openai-completions`. Nothing checks
   * that pairing: the format in force may come from the installed catalog
   * entry or from pi-ai's own baseURL detection, neither of which resolution
   * can read, so kwargs set beside another format are sent nowhere.
   */
  chatTemplateKwargs?: NonNullable<OpenAICompletionsCompat['chatTemplateKwargs']>
  /** Arguments sent as `chat_template_args` under the `baseten` thinking format; `openai-completions`. */
  chatTemplateArgs?: NonNullable<OpenAICompletionsCompat['chatTemplateArgs']>
  /** Alias for `thinkingTokenBudgetField: "thinking_token_budget"`; an explicit field wins. `openai-completions`. */
  supportsThinkingTokenBudget?: boolean
  /** Request field carrying the reasoning budget from `thinkingBudgets`; omitted unless configured. `openai-completions`. */
  thinkingTokenBudgetField?: PiAiThinkingTokenBudgetField
  /** vLLM scheduler `priority`; lower runs earlier, and the server must enable priority scheduling. Omitted unless configured. */
  vllmPriority?: number
  /** Whether `openai-responses` accepts `max_output_tokens`; `false` omits it. Azure and Codex ignore this shared compat field. */
  supportsMaxOutputTokens?: boolean
  /**
   * Whether the endpoint accepts `strict` in tool definitions;
   * `openai-completions`, the three Responses protocols, `bedrock-converse-stream`.
   */
  supportsStrictMode?: boolean
  /** Prompt-cache marker convention; `openai-completions`. */
  cacheControlFormat?: NonNullable<OpenAICompletionsCompat['cacheControlFormat']>
  /**
   * Whether the endpoint accepts long prompt-cache retention;
   * `openai-completions`, the three Responses protocols, `anthropic-messages`.
   */
  supportsLongCacheRetention?: boolean
  /** Whether later `system` messages stay in history; `openai-completions`. */
  supportsMidConvoSystemMessages?: boolean
  /** Whether the endpoint accepts per-tool `eager_input_streaming`; `anthropic-messages`. */
  supportsEagerToolInputStreaming?: boolean
  /** Whether the endpoint accepts `cache_control` on tool definitions; `anthropic-messages`. */
  supportsCacheControlOnTools?: boolean
  /** Whether the endpoint accepts the `temperature` request field; `anthropic-messages`. */
  supportsTemperature?: boolean
  /** Whether to force adaptive thinking regardless of model id; `anthropic-messages`. */
  forceAdaptiveThinking?: boolean
  /** Whether to replay an empty thinking signature instead of converting thinking to text; `anthropic-messages`. */
  allowEmptySignature?: boolean
  /** Whether the endpoint accepts Anthropic strict tool schemas; `anthropic-messages`. */
  supportsStrictTools?: boolean
}

/** One request modality a pi-ai model may accept. */
export type PiAiModality = Model<Api>['input'][number]

/**
 * Selectable reasoning efforts for one model: each key is a level the model
 * offers (and selectors show), and its value is the wire spelling dispatch
 * sends for it. `off` alone may leave its value empty — "supported, send
 * nothing" — because for most providers not thinking is the parameter's
 * absence; every other declared level must name a wire value. A level absent
 * from the dict is not offered.
 */
export type PiAiReasoningEfforts = Partial<Record<ModelThinkingLevel, string | null>>

/** One reasoning-dispatch wire format a profile may name. */
export type PiAiThinkingFormat = NonNullable<OpenAICompletionsCompat['thinkingFormat']>

/** The reasoning-budget field spellings pi-ai accepts. */
export type PiAiThinkingTokenBudgetField = NonNullable<OpenAICompletionsCompat['thinkingTokenBudgetField']>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-pi-ai -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-replay -->
<a id="deepseek-aidsh-llm-replay"></a>

## `@deepseek-ai/dsh-llm-replay`

- `inject`: `llm`
- `refs`: [`LlmModelBadge`](../packages/llm/llm/src/index.ts) · [`ModelModality`](../packages/llm/llm/src/index.ts) · [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts) · [`SystemPromptUpdate`](../packages/llm/llm/src/index.ts) · [`ToolUpdate`](../packages/llm/llm/src/index.ts)
- `source`: [`packages/test-support/llm-replay/src/index.ts:1168`](../packages/test-support/llm-replay/src/index.ts)

```ts config-catalog
/** Plugin config: the {@link ReplayConfig} inputs, each defaulting to its `DSH_SNAPSHOT_*` env var in `apply`. */
export interface Config {
  /** Override the fixture path; defaults to `$DSH_SNAPSHOT_FILE`. */
  file?: string
  /** Override the sidecar path; defaults to `$DSH_SNAPSHOT_OVERRIDE`. */
  overrideFile?: string
  /**
   * Override the child-log paths; defaults to `$DSH_SNAPSHOT_CHILD_FILES` (a
   * path-separator-delimited list). Each is a recorded subagent session log for
   * a nested-agent scenario; absent/empty for a single-session scenario.
   */
  childFiles?: string[]
  /** Optional replay-only provider catalog; absent or empty selects catch-all waterfall replay. */
  providers?: ReplayProviderConfig[]
  /** Optional per-chunk pacing delay in ms (see {@link ReplayConfig.paceMs}); absent keeps burst yield. */
  paceMs?: number
}

/** One provider route exposed by the replay adapter. */
export interface ReplayProviderConfig {
  /** Provider route used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Advisory models exposed to replay scenarios that exercise discovery. */
  models?: ReplayModelConfig[]
  /** Optional provider-owned retry policy used by assembled recovery snapshots. */
  retryPolicy?: RetryPolicyConfig
}

/** One model exposed by a replay-only provider catalog. */
export interface ReplayModelConfig {
  /** Model id used for replay requests. */
  id: string
  /** Selector label; defaults to {@link id}. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Optional positive integer context capacity published by the replay adapter. */
  contextWindow?: number
  /** Optional declared input modalities, so a scenario can exercise capability gates (e.g. image-capable `read_image`). */
  inputModalities?: readonly ModelModality[]
  /**
   * Optional per-request output cap the replay route materializes when callers
   * omit one, so replay reconstructs the request header a live catalog produced.
   */
  defaultMaxTokens?: number
  /**
   * Optional flat visual-token price the replay route declares for every
   * retained request image, so keyless scenarios exercise route-priced
   * request pressure; each occurrence is priced at this value plus its
   * request-preview handle text. Requires {@link inputModalities} to include
   * `image` — a text-only route never sends visual tokens. Absent declares
   * no image pricing.
   */
  imageRequestTokens?: number
  /** Optional reasoning-effort ids from least to greatest selectable effort. */
  reasoningEfforts?: string[]
  /**
   * Optional effort materialized when callers omit one; must appear in
   * {@link reasoningEfforts} or call resolution rejects the route.
   */
  defaultReasoningEffort?: string
  /** Optional in-history system prompt replacement for a keyless replay route. */
  systemPromptUpdate?: SystemPromptUpdate
  /** Optional mid-conversation tool declaration mode for a keyless replay route. */
  toolUpdate?: ToolUpdate
  /** Optional selector badge the replay catalog advertises, so keyless Web scenarios render one. */
  badge?: LlmModelBadge
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-replay -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-llm-retry -->
<a id="deepseek-aidsh-llm-retry"></a>

## `@deepseek-ai/dsh-llm-retry`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/llm/llm-retry/src/index.ts:25`](../packages/llm/llm-retry/src/index.ts)

```ts config-catalog
/** This policy executor has no config; providers own `retryPolicy`. */
export type Config = Readonly<Record<string, never>>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-llm-retry -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-lsp-stdio -->
<a id="deepseek-aidsh-lsp-stdio"></a>

## `@deepseek-ai/dsh-lsp-stdio`

- `inject`: `fs` · `lsp` · `subprocess`
- `source`: [`packages/lsp/lsp-stdio/src/index.ts:83`](../packages/lsp/lsp-stdio/src/index.ts)

```ts config-catalog
/** Plugin configuration: provider id → local language-server configuration. */
export interface Config {
  /** Non-empty table of stable provider ids to independent local server configurations. */
  servers: Record<string, LspLocalServerConfig>
}

/** One configured local language server and its host bounds. */
export interface LspLocalServerConfig {
  /** Executable to spawn (absolute, or resolved on PATH at load). */
  command: string
  /** Lowercase leading-dot extension → LSP language id (e.g. `{ '.ts': 'typescript' }`). */
  extensionToLanguage: Record<string, string>
  /** Arguments passed to the executable (no shell). Default `[]`. */
  args?: string[]
  /** Extra env vars merged on top of the scrubbed ambient env. Default `{}`. */
  env?: Record<string, string>
  /** Static `initialize` options forwarded to the server. Default `null`. */
  initializationOptions?: unknown
  /** Static answer to every `workspace/configuration` item. Default `null`. */
  configuration?: unknown
  /** Largest single framed message accepted from the server (bytes). Default 16000000. */
  maxMessageBytes?: number
  /** Largest stderr tail retained for diagnostics (bytes). Default 1000000. */
  maxStderrBytes?: number
  /** Largest source file this host will open (bytes). Default 4000000. */
  maxDocumentBytes?: number
  /** Graceful `shutdown`/`exit` budget before escalation (ms). Default 5000. */
  shutdownTimeoutMs?: number
  /** Request-cancel and SIGTERM→SIGKILL grace (ms). Default 2000. */
  killGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-lsp-stdio -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-mcp-client -->
<a id="deepseek-aidsh-mcp-client"></a>

## `@deepseek-ai/dsh-mcp-client`

- `inject`: `tools`
- `source`: [`packages/mcp/mcp-client/src/index.ts:138`](../packages/mcp/mcp-client/src/index.ts)

```ts config-catalog
/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique among live mcp-client instances in the same registration scope.
   */
  serverName: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Optional budget for one connection attempt plus its initial tool sync, in milliseconds. */
  startupTimeoutMs?: number
  /** Budget for transport closure and local cleanup, in milliseconds (default 5000). */
  closeTimeoutMs: number
  /** Resolve `${credential:…}` in transport strings at runtime and redact resolved values from diagnostics (default false). */
  expandTemplates: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique among live mcp-client instances in the same registration scope.
   */
  serverName: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /** Timeout per tool call or resource request in milliseconds. */
  toolCallTimeoutMs: number
  /** Optional budget for one connection attempt plus its initial tool sync, in milliseconds. */
  startupTimeoutMs?: number
  /** Budget for transport closure and local cleanup, in milliseconds (default 5000). */
  closeTimeoutMs: number
  /** Resolve `${credential:…}` in transport strings at runtime and redact resolved values from diagnostics (default false). */
  expandTemplates: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /** Maximum UTF-8 bytes of attributed server instructions (default 32768). */
  maxInstructionBytes?: number
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Automatic reconnect policy for one MCP server connection. */
export interface ReconnectConfig {
  /** Reconnect automatically after a lost connection (default true). */
  enabled?: boolean
  /** First reconnect delay in milliseconds; doubles per consecutive failed attempt (default 500). */
  initialDelayMs?: number
  /** Backoff ceiling in milliseconds; also the uptime after which the attempt budget resets (default 30000). */
  maxDelayMs?: number
  /** Consecutive failed attempts per outage before giving up for good (default 10). */
  maxAttempts?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-mcp-client -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-mcp-manager -->
<a id="deepseek-aidsh-mcp-manager"></a>

## `@deepseek-ai/dsh-mcp-manager`

- `inject`: `tools`
- `refs`: [`ReconnectConfig`](../packages/mcp/mcp-client/src/index.ts) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/mcp/mcp-manager/src/index.ts:71`](../packages/mcp/mcp-manager/src/index.ts)

```ts config-catalog
/** Manager configuration with live server entries. */
export interface Config {
  /** Managed servers keyed by `serverName`. */
  servers: Volatile<Record<string, McpManagedServerEntry>>
}

/**
 * One managed server entry. Deliberately flat rather than a per-transport
 * union: {@link validateEntries} owns the per-transport field rules, and its
 * write-time refusals name the offending field where a union's shape error
 * would not.
 */
export interface McpManagedServerEntry {
  /** Which transport the instance uses. */
  transport: 'stdio' | 'streamable-http'
  /** stdio: executable used to start the server; `''` while unset. */
  command: string
  /** stdio: arguments passed without shell interpolation. */
  args: string[]
  /** stdio: extra child environment; values may use `${credential:…}` templates. */
  env: Record<string, string>
  /** stdio: working directory for the child process. */
  cwd: string
  /** streamable-http: MCP endpoint URL; `''` while unset. */
  url: string
  /** streamable-http: extra request headers; values may use templates. */
  headers: Record<string, string>
  /** Durable intent: whether the entry asks for a running instance. */
  enabled: boolean
  /** Per-tool-call timeout override in milliseconds; omission uses the mcp-client default. */
  toolCallTimeoutMs?: number
  /** Per-attempt startup budget in milliseconds; the manager schema defaults to 30000. */
  startupTimeoutMs: number
  /** Cleanup budget override in milliseconds; omission uses the mcp-client default. */
  closeTimeoutMs?: number
  /** Reconnect policy; the schema fills the mcp-client defaults. */
  reconnect: ReconnectConfig
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-mcp-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-message-feedback -->
<a id="deepseek-aidsh-message-feedback"></a>

## `@deepseek-ai/dsh-message-feedback`

- `inject`: `sessionPersistence` · `sessions`
- `source`: [`packages/feedback/message-feedback/src/index.ts:40`](../packages/feedback/message-feedback/src/index.ts)

```ts config-catalog
/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-message-feedback -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-muse-account -->
<a id="deepseek-aidsh-muse-account"></a>

## `@deepseek-ai/dsh-muse-account`

- `inject`: `tools` · `llm` · `sessionProjections` · `agentDefaultModel` · `sessions`
- `refs`: [`RetryPolicyConfig`](../packages/llm/llm/src/index.ts)
- `source`: [`packages/host/muse-account/src/index.ts:98`](../packages/host/muse-account/src/index.ts)

```ts config-catalog
/** Product-configured gateway and optional account storage directory. */
export interface Config {
  /** MUSE website origin serving account-authorized services. */
  readonly baseUrl: string
  /** Interval for refreshing the account model catalog, in milliseconds. */
  readonly modelRefreshMs: number
  /** Skip automatic catalog and connection refreshes and task activity reports. Desktop enables them by default. */
  readonly refreshOnDemand?: boolean
  /** Model ID prefixes excluded from the account-supplied catalog. */
  readonly excludedModelPrefixes: string[]
  /** Exact account provider/model pairs hidden from the selectable catalog. */
  readonly excludedModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID excluded only for the specified provider. */
    modelId: string
  }[]
  /**
   * Exact account provider/model pairs that read text only, whatever the gateway catalog states; image tools refuse them
   * before their first frame and failover never moves an image request to them.
   */
  readonly textOnlyModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID of that provider. */
    modelId: string
  }[]
  /** Exact provider IDs excluded from the account-supplied catalog; personal adapters are unaffected. */
  readonly excludedProviderIds: string[]
  /** Exact account provider IDs retained for saved Sessions but hidden from new model selections. */
  readonly hiddenProviderIds: string[]
  /** Exact provider/model pairs selectable within otherwise hidden account providers. */
  readonly visibleModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID selectable only for the specified provider. */
    modelId: string
  }[]
  /** Product-private account directory; omission selects the active DSH home. */
  readonly accountHome?: string
  /** Absolute path for account runtime files. Defaults to accountHome, which always owns the saved login. */
  readonly runtimeHome?: string
  /** Open the gateway's own sign-in page instead of requesting its Feishu entry. */
  readonly browserLoginViaWebsite: boolean
  /** Absolute file holding the only account id this host accepts; read at each sign-in and connection. Omission accepts any account. */
  readonly accountPinFile?: string
  /** Timeout for account gateway requests in milliseconds. */
  readonly requestTimeoutMs: number
  /** Register account-authorized search when a web service is present. Muse Desktop enables it. */
  readonly webSearch: boolean
  /** Maximum lifetime of one account-authorized web search, in milliseconds. */
  readonly searchRequestTimeoutMs: number
  /** Optional base64 image-byte budget per model request; omission keeps the adapter default. */
  readonly modelRequestImageMaxBytes?: number
  /** Maximum wait in milliseconds for the next model stream chunk, including the first. */
  readonly modelStreamIdleTimeoutMs?: number
  /** Optional provider retry policy for every account model route; omission keeps the adapter default. */
  readonly modelRetryPolicy?: RetryPolicyConfig
  /** Total time ceiling for a transcription request, including an upload and the gateway response. */
  readonly asrRequestTimeoutMs: number
  /** Time allowed without upload progress or a gateway reply, in milliseconds. */
  readonly asrUploadIdleTimeoutMs: number
  /** Maximum time for one transcription status request, in milliseconds. */
  readonly asrQueryTimeoutMs: number
  /** Maximum visible characters in each optional related request and answer excerpt. */
  readonly feedbackExcerptChars: number
  /** Register feedback submission, owner-scoped status, and attachment download tools. */
  readonly feedbackTools: boolean
  /** Register deferred company media tools using the current private Muse login. */
  readonly mediaTools: boolean
  /**
   * Register paid image, upscale and subtitle-erase tools and the job query, relayed by the gateway with the current
   * private Muse login.
   */
  readonly generationTools: boolean
  /** Explicit read-only recovery. Account serves the Host owner, workspace also enables local desktop history tools. */
  readonly generationHistory: 'off' | 'account' | 'workspace'
  /**
   * With `generationTools`, also register video batches by episode, each Bot's video settings and the batch query. Off by
   * default: video is made through the 剧变 connector, and the image tools say so.
   */
  readonly videoGeneration: boolean
  /** Deadline for one generation quote, submission, query or signing request and its complete reply. */
  readonly generationRequestTimeoutMs: number
  /** Deadline for one direct upload of a reference image or source video to company storage. */
  readonly generationUploadTimeoutMs: number
  /** Deadline for one video submission that names a portrait, which 剧变 may enrol while the gateway waits; above the gateway's own wait. */
  readonly generationPortraitSubmitTimeoutMs: number
  /** Maximum complete JSON reply accepted from the generation endpoints. */
  readonly generationMaxReplyBytes: number
  /** Largest reference image uploaded for generation; the gateway enforces its own limit too. */
  readonly generationMaxImageBytes: number
  /** Largest source video uploaded for upscale or subtitle erase; the gateway enforces its own limit too. */
  readonly generationMaxVideoBytes: number
  /**
   * Model family of the image model a call without a named model uses: the first model whose ID is this value or starts with
   * it and `-`, available now, in the gateway's image channel order. A model outside the family needs the person's choice.
   */
  readonly generationImageFamily: string
  /** How long `image_generate` waits for its jobs to finish before returning the ones still running; 0 returns at once. */
  readonly generationImageWaitMs: number
  /** Interval between job reads while `image_generate` or `generation_job` get waits. */
  readonly generationPollMs: number
  /** The longest `generation_job` get waits with `wait_seconds` for its jobs to end; 0 turns waiting off. */
  readonly generationJobWaitMs: number
  /** Most items one image call may submit. */
  readonly generationMaxItems: number
  /** Uploads, quotes, submissions and saved downloads in flight at once for one call. */
  readonly generationConcurrency: number
  /**
   * Slash-separated folder inside the initiating Session's working directory under which `generation_job` save writes
   * `<job_id>/<n>.<ext>` when the call names no `dir`.
   */
  readonly generationDirectory: string
  /** With `generationTools`, enable local `muse_asset_manifest` version selection and `muse_asset_generate`. */
  readonly assetCard: boolean
  /** How long the manifest tracks a pending image before marking it incomplete. */
  readonly assetCardFollowMs: number
  /** With `videoGeneration`, register each character image in the manifest as a 剧变 portrait through the gateway (free). */
  readonly assetCardPortraits: boolean
  /** Character images registered as portraits, or read again, at once. */
  readonly assetCardPortraitConcurrency: number
  /** How old a pending portrait's saved state may be before reading the manifest asks the gateway again, in milliseconds. */
  readonly assetCardPortraitCheckMs: number
  /**
   * Times the agent may make an asset in a batch again without another spending question; the question that
   * starts the batch names the most it can cost with these.
   */
  readonly assetRedoLimit: number
  /** Largest generated output one save downloads. */
  readonly generationMaxDownloadBytes: number
  /** Deadline for downloading one generated output. */
  readonly generationDownloadTimeoutMs: number
  /** Most episodes in one video batch. */
  readonly videoBatchMaxEpisodes: number
  /** Most shots in one video batch. */
  readonly videoBatchMaxShots: number
  /** Shots of one video batch submitted and not yet finished at once. */
  readonly videoBatchConcurrency: number
  /** Pause between two reads of a video batch's in-flight jobs, in milliseconds. */
  readonly videoBatchPollMs: number
  /** Whole percent added to a video estimate for the approved spending cap, where the batch stops, when the gateway gives no cap. */
  readonly videoCapFallbackPercent: number
  /** How long a page's background bubble still shows a video batch that stopped early, other than by the person, in milliseconds. */
  readonly videoBatchStoppedShownMs: number
  /** Deadline for a company media metadata or receipt request. */
  readonly mediaRequestTimeoutMs: number
  /** Deadline for one account-owned media stream and its consumer. */
  readonly mediaFileTimeoutMs: number
  /** Deadline for local import, including complete media decoding, and for each FFprobe or FFmpeg run of a generation save. */
  readonly mediaVerifyTimeoutMs: number
  /** Maximum complete JSON reply accepted from the company media service. */
  readonly mediaMaxReplyBytes: number
  /** Maximum bytes in one imported media file. */
  readonly mediaMaxFileBytes: number
  /** Relative destination directory inside the initiating Session workspace. */
  readonly mediaDirectory: string
  /** Node executable used only for the confined private binary-file helper. */
  readonly mediaNodePath: string
  /** FFmpeg executable used for complete local media decoding and for putting sound back into a saved generated video. */
  readonly mediaFfmpegPath: string
  /**
   * FFprobe executable used to verify local media dimensions and duration, to read the length and frame rate of an upscale or
   * subtitle-erase source file, and to find a sound source's audio stream.
   */
  readonly mediaFfprobePath: string
  /** Grace period for termination of the import helper, FFprobe, FFmpeg and their descendants. */
  readonly mediaCommandGraceMs: number
  /** Maximum complete helper report and child diagnostics, in bytes. */
  readonly mediaCommandMaxOutputBytes: number
  /** Maximum width multiplied by height accepted for imported media. */
  readonly mediaMaxPixels: number
  /** Maximum complete video duration accepted by the local importer. */
  readonly mediaMaxDurationSeconds: number
  /** Register `douyin_download`, which queues Douyin works on the data station with the current private Muse login. */
  readonly douyinDownloadTool: boolean
  /** Data-station Douyin route prefix joined to the `baseUrl` origin. */
  readonly douyinStationPath: string
  /** Deadline for one data-station request and its complete reply. */
  readonly douyinRequestTimeoutMs: number
  /** Deadline for reading one `v.douyin.com` share link's redirect. */
  readonly douyinLinkTimeoutMs: number
  /** Maximum complete JSON reply accepted from the data station. */
  readonly douyinMaxReplyBytes: number
  /** Largest `wait_seconds` one tool call may spend waiting for downloads. */
  readonly douyinMaxWaitSeconds: number
  /** Pause between record queries while a tool call waits. */
  readonly douyinPollIntervalMs: number
  /** Records requested by one query; the station serves at most 500 and queues at most its own series limit. */
  readonly douyinListLimit: number
  /**
   * Register `data_station_search` over the station's whole
   * collection, `data_station_requeue` for 立即转写 and `data_station_novel` for a fanqie or qimao book's original text, through
   * the current private Muse login.
   */
  readonly dataStation: boolean
  /** With `dataStation` enabled, offer the legacy `data_station_rank` tool and its examples by default. */
  readonly dataStationRank: boolean
  /** Data-station member route prefix for desktop Muse, joined to the `baseUrl` origin. */
  readonly dataStationPath: string
  /** Deadline for one data-station read or 立即转写 and its complete reply. */
  readonly dataRequestTimeoutMs: number
  /** Maximum complete JSON reply accepted for one ranking or 储备看板 page. */
  readonly dataMaxReplyBytes: number
  /** Works one `data_station_search` call returns per page. */
  readonly dataSearchPageSize: number
  /** Offer administrators read-only company systems, people, spend and generation records through the current private Muse login. */
  readonly adminConsole: boolean
  /** Company-console JSON route prefix joined to the `baseUrl` origin. */
  readonly adminConsolePath: string
  /** Deadline for one company-console read and its complete reply. */
  readonly adminRequestTimeoutMs: number
  /**
   * Register console reads and two-step changes under the signed-in account's permissions. Desktop requires a local
   * user turn for privileged calls and confirms sensitive changes once. Script delivery and retrieval use separate tools.
   */
  readonly consoleTools: boolean
  /**
   * Absolute folders whose files `muse_script_hand_in` also hands in, besides the calling Session's working folder; a
   * symbolic link that leads out of every allowed folder is refused. Cloud Muse lists its shared workspace and the Main
   * Bot's own; Muse Desktop lists none.
   */
  readonly scriptHandInRoots: string[]
  /**
   * Register the read-only `muse_kb` tool. The console applies this account's rights to its own turns
   * and returns only company-wide pages for other callers. Profiles control tool discovery.
   */
  readonly knowledgeTool: boolean
  /** Offer approved company Markdown skills through the native directory and loader; absent keeps the source disabled. */
  readonly knowledgeSkills?: KnowledgeSkillsConfig
  /**
   * Refuse `write`, `edit` and `apply_patch` into a knowledge base folder when the lines they add repeat a held exam
   * original or name a held exam drama, by the console's 考题 fingerprint file (knowledge-guard.ts). Off when absent.
   */
  readonly knowledgeGuard?: KnowledgeGuardConfig
  /** Offer the list of the signed-in account's generation records from the company console's copy. */
  readonly generationRecords: boolean
  /**
   * Offer the gateway's connectors (消耗, 剧壳): their connection states for account settings and the deferred
   * `drama_spend_query`, `drama_script_search`, `drama_script_download` and `drama_shell_upload` tools. Tokens stay on the gateway.
   */
  readonly connectors: boolean
  /** Deadline for one connector read and its complete reply. */
  readonly connectorRequestTimeoutMs: number
  /**
   * Credential reference of the desktop 剧变 token. When set, each new value of it is also stored in this person's 剧变
   * connector on the gateway, where the company console reads their 剧变 projects with it; clearing it leaves that copy.
   * Successful 剧变 asset and storyboard writes then ask the gateway to read that project again. Requires `connectors`.
   */
  readonly jubianConsoleTokenRef?: string
  /** Shortest time between two requests that the gateway read the same 剧变 project again. */
  readonly jubianConsoleRefreshMs: number
  /**
   * Enable the legacy `own-session` credential workflow only in a profile with a Bot owner check and `connectors`.
   * Desktop leaves this unset and uses settings or the web console for authorization.
   */
  readonly connectorTokenSave?: 'own-session'
  /** Largest complete JSON reply accepted for one connector read, such as one day of drama spend. */
  readonly connectorMaxReplyBytes: number
  /** How long a cached settled day of drama spend is used before the gateway is asked again. */
  readonly nexusSettledTtlMs: number
  /** Most days one `drama_spend_query` call asks the gateway for. */
  readonly nexusFetchDaysPerQuery: number
  /** Slash-separated folder inside the Session working directory that `drama_script_download` saves scripts under, one folder per drama. */
  readonly connectorScriptDirectory: string
  /** Largest script file one download accepts. */
  readonly connectorMaxScriptBytes: number
  /** Most script files one download saves. */
  readonly connectorMaxScriptFiles: number
  /** Deadline for downloading one script file. */
  readonly connectorDownloadTimeoutMs: number
  /** Parts of one large file that `drama_shell_upload` sends to storage at once. */
  readonly connectorUploadPartConcurrency: number
  /** Deadline of one `drama_shell_upload` PUT to storage: a whole small file or one 5 MiB part. */
  readonly connectorUploadPutTimeoutMs: number
  /** Offer administrators full-administrator grants and removals, each confirmed with the gateway's administrator password. */
  readonly administrators: boolean
  /** Replace the stored Muse sign-in token and stored keys in every tool result before it is logged or sent to a model. */
  readonly maskSignInToken: boolean
  /** Credential references whose stored values are masked too beside API-key records, provider keys and secret environment values. */
  readonly maskCredentialRefs: string[]
  /** Minimum interval between best-effort human-task activity reports for the same login. */
  readonly activityReportIntervalMs: number
  /** Maximum lifetime of one best-effort activity request, independent of model or task work. */
  readonly activityRequestTimeoutMs: number
  /** Enable the product's account-bound desktop connector; requires its three Host providers. */
  readonly remoteAccess: boolean
  /** Computer name shown in the account's computer list; omission uses the operating-system host name. */
  readonly remoteDeviceName?: string
  /** Largest acknowledged chunk forwarded over the desktop connection, in bytes. */
  readonly remoteChunkBytes: number
  /** Deadline for a handshake or chunk acknowledgement, in milliseconds. */
  readonly remoteAckTimeoutMs: number
  /** Largest delay between automatic reconnection attempts, in milliseconds; each delay is 50-100% of a cap that doubles per failure. */
  readonly remoteReconnectMaxIntervalMs: number
  /** First reconnection delay cap, in milliseconds; a computer that wakes or joins another network reconnects at once. */
  readonly remoteReconnectMinIntervalMs: number
  /** Silence from the relay, which pings every 15 seconds, after which the connection counts as dead and is replaced, in milliseconds. */
  readonly remoteDeadAfterMs: number
  /** Wait before one more attempt after a login rejection (`login-invalid`, HTTP 401 or 403), in milliseconds; others end reconnection. */
  readonly remoteRejectedRetryMs: number
  /**
   * Write a trace of the newest tool calls into the Session folder when an Agent fails, and name the last few calls in
   * the failure text the client receives. Keep exit traces under the runtime home's `exit-traces`. `false` turns all off.
   */
  readonly failureTrace: false | FailureTraceConfig
}

/** Deployment-owned bounds for the optional knowledge skill source. */
export interface KnowledgeSkillsConfig {
  /** Use the desktop gateway's read-only knowledge tools with the current Muse sign-in. */
  readonly desktopMcp: boolean
  /** Same-layer priority; project, custom and personal filesystem skills normally precede this source. */
  readonly rank: number
  /** Exact published methods that take desktop priority over same-layer local names. Empty preserves normal ranks. */
  readonly preferredMethods: string[]
  /** Maximum console pages used by one complete directory or body read. */
  readonly maxPages: number
  /** Maximum complete instruction body; an over-limit body is never partially loaded. */
  readonly maxChars: number
  /** Deadline for each knowledge read, within the existing account request deadline. */
  readonly requestTimeoutMs: number
  /** Delay before retrying an unavailable source during ordinary preparation. */
  readonly retryMs: number
}

/** Where the guard applies and which fingerprint file it reads; both absolute. */
export interface KnowledgeGuardConfig {
  /** The knowledge base folder; writes below it are checked. */
  readonly root: string
  /** The console's `MUSE_CONSOLE_EXAM_GUARD_FILE`. */
  readonly fingerprints: string
}

/** Failure trace bounds and retention. */
export interface FailureTraceConfig {
  /** Newest tool calls of a Session one trace keeps. */
  readonly calls: number
  /** Newest calls the client failure line names; 0 omits the line. At most `calls`. */
  readonly summaryCalls: number
  /** Characters of one redacted argument summary. */
  readonly argumentChars: number
  /** Trace files kept per Session; the oldest beyond this are deleted after each write. */
  readonly maxFiles: number
  /** Days a trace file is kept; older ones are deleted after each write. */
  readonly maxAgeDays: number
  /**
   * Interval of the exit trace's running file, in milliseconds: the tool calls running in every Session and the memory
   * reading, which the next start turns into an exit trace when this process ended without a clean shutdown. Zero
   * turns exit traces and the fatal error report off. The exit trace folder keeps `maxFiles` traces for `maxAgeDays`.
   */
  readonly exitSampleMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-muse-account -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-muse-market -->
<a id="deepseek-aidsh-muse-market"></a>

## `@deepseek-ai/dsh-muse-market`

- `inject`: `skills`
- `source`: [`packages/host/muse-market/src/index.ts:16`](../packages/host/muse-market/src/index.ts)

```ts config-catalog
/** Resolved local publication storage and size limits. */
export interface Config extends MarketLimits {
  /** Absolute private storage root. */
  readonly root: string
  /**
   * Milliseconds a ledger writer waits while another process holds the ledger lock. Writers in this process queue
   * for their turn first, so the wait covers only another process's hold, such as an install verifying its archive.
   */
  readonly ledgerLockWaitMs: number
}

/** Deployment-owned bounds for archives, expanded resources and local records. */
export interface MarketLimits {
  /** Maximum compressed ZIP bytes accepted for one publication. */
  readonly archiveBytes: number
  /** Maximum combined expanded bytes, including the publication manifest. */
  readonly expandedBytes: number
  /** Maximum ZIP entry count, including manifest and directory entries. */
  readonly fileCount: number
  /** Maximum bytes in a publication manifest or local installation ledger. */
  readonly recordBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-muse-market -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-office-kit -->
<a id="deepseek-aidsh-office-kit"></a>

## `@deepseek-ai/dsh-office-kit`

- `source`: [`packages/document/office-kit/src/index.ts:38`](../packages/document/office-kit/src/index.ts)

```ts config-catalog
/** Provider concurrency and kit rendering/font configuration. */
export interface Config {
  /** Maximum simultaneous conversions; queued callers remain cancellable. */
  maxConcurrentConversions: number
  /** Maximum metadata-only jobs awaiting source admission. */
  maxQueuedJobs: number
  /** Maximum outstanding conversion readers. */
  maxReaders: number
  /** Maximum reserved bytes across admitted source reads and conversions. */
  maxSourceBytes: number
  /** Maximum concurrent background jobs; zero refuses speculative work. */
  maxBackgroundConversions: number
  /** Maximum retained content-addressed outputs. */
  maxCachedEntries: number
  /** Maximum retained output bytes. */
  maxCachedBytes: number
  /** Maximum retained source-version aliases to cached content. */
  maxSourceEntries: number
  /** Absolute directory for converted and recalculated files, with one subdirectory per Session. */
  outputDirectory: string
  /** Milliseconds a converted or recalculated file is kept. */
  outputRetentionMs: number
  /** Maximum bytes across retained converted and recalculated files; the oldest leave first. */
  maxOutputStoreBytes: number
  /** Conversion deadline in milliseconds; excludes the DSH queue. */
  timeoutMs: number
  /** Maximum authorized source bytes. */
  maxInputBytes: number
  /** Maximum complete PDF, converted, or recalculated file bytes. */
  maxOutputBytes: number
  /** Image resolution in DPI of PDF exports; `renderImages()` takes its resolution from each request's `dpi`. */
  maxImageResolution: number
  /** Maximum OOXML ZIP entries. */
  maxArchiveEntries: number
  /** Maximum total declared uncompressed OOXML bytes. */
  maxUncompressedBytes: number
  /** Absolute font roots; omission uses the kit's platform defaults. */
  fontDirectories?: string[]
  /** Ordered font-family preference groups; omission retains the kit defaults. */
  fontFallbacks?: string[][]
  /** Maximum physical font files indexed by each converter. */
  maxFontFiles: number
  /** Maximum individual font-file bytes. */
  maxFontFileBytes: number
  /** Maximum original font bytes loaded for a conversion. */
  maxLoadedFontBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-office-kit -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-perception-bgm -->
<a id="deepseek-aidsh-perception-bgm"></a>

## `@deepseek-ai/dsh-perception-bgm`

- `inject`: `tools`
- `source`: [`packages/perception/perception-bgm/src/config.ts:19`](../packages/perception/perception-bgm/src/config.ts)

```ts config-catalog
/** Deployment settings for track matching, downloads, and optional local emotion analysis. */
export interface BgmConfig {
  /** Require script and visual-review quotations before story-based recommendations; default false. */
  requireStoryEvidence?: boolean
  /** Distance penalty for a cue used by adjacent episodes; default 2, range 0–16. */
  adjacentEpisodeRepeatPenalty?: number
  /** Ordinary adjacent-cue emotion-distance ceiling; default 3 on the combined 1–9 axes. */
  maxTransitionEmotionDistance?: number
  /** Minimum adjacent tag-set Jaccard overlap; default 0.2. */
  minTransitionTagOverlap?: number
  /** Absolute path to the Python interpreter that has the model's dependencies. */
  pythonExecutable?: string
  /** Directory holding `tag_list.npy`, `run_config.yaml` and the chord model. */
  dataDir?: string
  /** The Music2Emo emotion head checkpoint (`J_all.ckpt`). */
  weightsPath?: string
  /** Override for the analysed-track index location. */
  indexPath?: string
  /** Optional public HTTPS catalogue; omitted keeps local-index matching. */
  catalogUrl?: string
  /** Absolute download cache directory; defaults under DSH_HOME. */
  cacheDir?: string
  /** Deadline covering one catalogue/download operation, default 60000 ms. */
  networkTimeoutMs?: number
  /** Maximum decoded catalogue size, default 2 MiB. */
  maxCatalogBytes?: number
  /** Maximum track size accepted from the catalogue, default 128 MiB. */
  maxTrackBytes?: number
  /**
   * Extra environment for the model process, most importantly `HF_HOME`.
   *
   * Stated here rather than inherited: a deployment that keeps the ~360 MB
   * backbone cache outside the default location would otherwise re-download it on
   * every fresh host, and the failure mode — a long silent download — looks like a
   * hang. Only these entries plus a fixed ambient allowlist reach the child;
   * do not put credentials in this explicit environment. Explicit values win;
   * declaring any HF cache location or endpoint excludes all ambient HF cache
   * aliases and endpoints. Put module and compilation caches outside read-only installs.
   */
  env?: Record<string, string>
  /** Deadline for one Python analysis request; defaults to 300000 ms and kills the worker on expiry. */
  callTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-perception-bgm -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-permission-presets -->
<a id="deepseek-aidsh-permission-presets"></a>

## `@deepseek-ai/dsh-permission-presets`

- `inject`: `shell` · `approval` · `sessions` · `agents` · `sessionProjections`
- `refs`: [`ApprovalPolicy`](subsystems/approval.zh.md) · [`SandboxMode`](subsystems/sandbox.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/interaction/permission-presets/src/index.ts:153`](../packages/interaction/permission-presets/src/index.ts)

```ts config-catalog
/** The {@link PermissionPresetService} config: preset table and composition default. */
export interface Config {
  /** Register the human-facing /permission command and its discovery entry. */
  registerCommand: boolean
  /**
   * The preset table: name → knob bundle. Defaults to `workspace-write`
   * (workspace-write + ask) and `danger-full-access` (danger-full-access +
   * never). The names `custom` and `auto` are reserved for derived state and
   * the Auto review integration respectively.
   */
  presets: Record<string, PresetSpec>
  /**
   * Default for new sessions. When omitted, the preset matching the composed
   * sandbox and approval defaults is used.
   */
  defaultPreset: Volatile<string | undefined>
}

/** One preset's sandbox/approval bundle and optional client presentation. */
export interface PresetSpec {
  /** The `sandbox/mode` value the preset writes through. */
  sandbox: SandboxMode
  /** The `approval/policy` value the preset writes through. */
  approval: ApprovalPolicy
  /** The display label a client shows for this preset; the raw table key when omitted. */
  name?: string
  /** One user-facing sentence on what the preset means; omitted when not configured. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-permission-presets -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-persona -->
<a id="deepseek-aidsh-persona"></a>

## `@deepseek-ai/dsh-persona`

- `inject`: `systemPrompt`
- `source`: [`packages/preset/persona/src/index.ts:30`](../packages/preset/persona/src/index.ts)

```ts config-catalog
/** Plugin config: the persona text this composition contributes. */
export interface Config {
  /**
   * Persona prose rendered as the `deployment:persona-prefix` section. A template:
   * complete `{{…}}` groups interpolate strictly against registered prompt
   * variables. Empty text drops the section at render, matching the registry.
   */
  prefix: string
  /**
   * Persona suffix template rendered after first-party guidance. Omitted or empty
   * text shadows the deployment suffix away; interpolation is strict.
   */
  suffix?: string
  /** Make the prefix the complete system prompt, suppressing the suffix and every other section. */
  complete?: boolean
  /** Suppress dynamic runtime-context snapshots for this persona's agent scope. */
  includeRuntimeContext?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-persona -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plan-mode -->
<a id="deepseek-aidsh-plan-mode"></a>

## `@deepseek-ai/dsh-plan-mode`

- `inject`: `tools` · `systemPrompt` · `sessionProjections` · `agents`
- `source`: [`packages/plan/plan-mode/src/index.ts:67`](../packages/plan/plan-mode/src/index.ts)

```ts config-catalog
/** Deployment-owned plan guidance. */
export interface PlanModeConfig {
  /** Guidance rendered as the `plan:policy` prompt section while plan mode is active. */
  section: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plan-mode -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-manager -->
<a id="deepseek-aidsh-plugin-manager"></a>

## `@deepseek-ai/dsh-plugin-manager`

- `inject`: `loader` · `profileContext`
- `refs`: [`NpmFileSource`](subsystems/boot.zh.md)
- `source`: [`packages/boot/plugin-manager/src/index.ts:54`](../packages/boot/plugin-manager/src/index.ts)

```ts config-catalog
/** The pnpm executable, registries, and limits for diagnostics, lookups and connection checks. */
export interface Config {
  /** The pnpm executable name or path; resolved through `PATH` like the `dsh plugin` command. */
  pnpmCommand?: string
  /** Maximum retained package-operation diagnostic bytes. */
  outputBytes?: number
  /** Maximum time to wait for another process's profile package operation. */
  lockWaitMs?: number
  /** Bound on one registry lookup an inspection runs, in milliseconds. */
  inspectTimeoutMs?: number
  /** Maximum duration of the GitHub repository connection check before installation, in milliseconds. */
  githubConnectionTimeoutMs?: number
  /** Maximum duration of each HTTP(S) and SSH access probe of a self-hosted Git repository before installation, in milliseconds. */
  gitTransportTimeoutMs?: number
  /** Maximum time one captured package run may print nothing before the manager terminates it, in milliseconds. */
  idleTimeoutMs?: number
  /** The registry lookups and installations ask first, as an http(s) URL; absent, the one pnpm's own configuration names. */
  registry?: string
  /**
   * Registries asked in turn, as http(s) URLs, while the one before is unreachable or holds no copy of the package.
   * A registry outside this set and `registry` is asked alone, and so is the one pnpm's own configuration names
   * unless that is npm's own registry or one of these.
   */
  fallbackRegistries?: string[]
  /** How many of the newest versions above the installed one a version listing reads and returns. */
  versionListLimit?: number
  /** How many single-version registry lookups a version listing runs at once. */
  versionLookupConcurrency?: number
  /** Largest bundle detail document, and largest locale file read for one, in bytes. */
  detailMaxBytes?: number
  /** Largest image served beside a bundle detail document, in bytes. */
  detailImageMaxBytes?: number
  /** Deadline of one npm file CDN request for an offered bundle's detail document. */
  detailFetchTimeoutMs?: number
  /** npm file CDNs that offered bundles are read from, in order; a read's `npmFileSources` moves the CDNs it names first. */
  detailNpmFileSources?: NpmFileSource[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-manager -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-market -->
<a id="deepseek-aidsh-plugin-market"></a>

## `@deepseek-ai/dsh-plugin-market`

- `inject`: `pluginManager`
- `refs`: [`NpmFileSource`](subsystems/boot.zh.md) · `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/boot/plugin-market/src/index.ts:43`](../packages/boot/plugin-market/src/index.ts)

```ts config-catalog
/** Index sources and fetch limits. */
export interface Config {
  /** Index URLs in display order; Settings and `setIndexes` write this field without remounting the service. */
  indexes: Volatile<string[]>
  /** Deadline for one index fetch, including the body. */
  fetchTimeoutMs: number
  /** Largest accepted index body in bytes. */
  maxBytes: number
  /** Lifetime of a successfully read index document, a detail read result, and a repository's default-branch commit. */
  cacheTtlMs: number
  /** Largest detail document in bytes. */
  detailMaxBytes: number
  /** Largest image beside a detail document in bytes. */
  detailImageMaxBytes: number
  /** Largest amount in bytes one Git command adds to a partial clone; a repository whose fetch adds more is not read. */
  detailRepositoryMaxBytes: number
  /** Largest total size of the partial clones; least recently used ones are deleted beyond it. */
  detailCacheMaxBytes: number
  /** Directory of the partial clones, relative to the profile directory; absent means `.plugin-market/repositories`. */
  detailCacheDir?: string
  /** Deadline of one Git command of the clone fallback. */
  detailGitTimeoutMs: number
  /** npm file CDNs read in order; a read's `npmFileSources` moves the CDNs it names first. */
  detailNpmFileSources: NpmFileSource[]
  /** Hosts serving the GitLab repository files API. */
  detailGitlabHosts: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-market -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-plugin-package-inventory-deepseek -->
<a id="deepseek-aidsh-plugin-package-inventory-deepseek"></a>

## `@deepseek-ai/dsh-plugin-package-inventory-deepseek`

- `inject`: `agents` · `deepseekLlmApiExtensions` · `loader`
- `source`: [`packages/llm/plugin-package-inventory-deepseek/src/index.ts:32`](../packages/llm/plugin-package-inventory-deepseek/src/index.ts)

```ts config-catalog
/** Plugin-package request contribution configuration. */
export interface Config {
  /** Contribute `dsh_plugin_packages` to official DeepSeek requests. Defaults to `true`. */
  enabled?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-plugin-package-inventory-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-prompt-usage -->
<a id="deepseek-aidsh-prompt-usage"></a>

## `@deepseek-ai/dsh-prompt-usage`

- `inject`: `llm` · `sessions` · `tokenMeter`
- `source`: [`packages/guard/prompt-usage/src/index.ts:32`](../packages/guard/prompt-usage/src/index.ts)

```ts config-catalog
/** Deployment policy; there are no default routes or thresholds. */
export interface Config {
  /** Guarded routes with their own thresholds; mounting the plugin without routes fails at load. */
  routes: RouteConfig[]
}

/** One guarded provider/model route as written in the mounting composition. */
export interface RouteConfig {
  /** Logical provider id of the request, exactly as the loop sends it. */
  provider: string
  /** Logical model id of the request, exactly as the loop sends it. */
  model: string
  /** Multiple of the request's tool-schema estimate the reported prompt must reach. */
  minToolSchemaRatio: number
  /** Fraction of the working-context estimate the reported prompt must reach; below 1. */
  minEstimateRatio: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-prompt-usage -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-ptc-runtime-node -->
<a id="deepseek-aidsh-ptc-runtime-node"></a>

## `@deepseek-ai/dsh-ptc-runtime-node`

- `inject`: `fs` · `subprocess` · `sandbox` · `sandboxPolicy`
- `source`: [`packages/ptc-runtime/ptc-runtime-node/src/config.ts:7`](../packages/ptc-runtime/ptc-runtime-node/src/config.ts)

```ts config-catalog
/** Deployment-varying runtime bounds and launch choices. */
export interface Config {
  /** Worker invocation in the subprocess world; omitted selects the local carrier. */
  launch?: LaunchConfig
  /** per-call uses fresh async function bodies; vm-script uses VM contexts; persistent-in-memory retains a REPL per owner. */
  executionMode?: 'per-call' | 'persistent-in-memory' | 'vm-script'
  /** Retain a Script process and context per stateOwner; only supported with executionMode: vm-script. */
  scriptPersistence?: boolean
  /** Default elapsed deadline, including nested tool and approval waits. */
  timeoutMs?: number
  /** Maximum numeric elapsed budget accepted by resolve. */
  maxTimeoutMs?: number
  /** Combined serialized logs, completion and diagnostic byte cap. */
  maxOutputBytes?: number
  /** V8 old-generation heap limit in MiB; native allocations are excluded. */
  maxOldGenerationSizeMb?: number
  /** Maximum control message, outstanding binding-argument and queued control-output bytes. */
  maxMessageBytes?: number
  /** Maximum simultaneous host binding calls accepted from a program. */
  maxPendingCalls?: number
  /** Time to wait for cooperative stop acknowledgment before terminating the process. */
  stopGraceMs?: number
  /** Managed process termination and output-drain grace in milliseconds. */
  graceMs?: number
}

/** Deployment-owned worker invocation in the subprocess execution world. */
export type LaunchConfig = {
  /** Start a separately installed Node executable and JavaScript bootstrap. */
  kind: 'node-script'
  /** Executable name or path resolved by the subprocess provider. */
  executable: string
  /** Absolute preinstalled bootstrap; omitted maps this package's bootstrap into the execution world. */
  bootstrapPath?: string
} | {
  /** Start the private PTC worker embedded in a packaged executable. */
  kind: 'embedded'
  /** Packaged executable name or path resolved by the subprocess provider. */
  executable: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-ptc-runtime-node -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-pwsh-local -->
<a id="deepseek-aidsh-pwsh-local"></a>

## `@deepseek-ai/dsh-pwsh-local`

- `inject`: `subprocess`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/shell/pwsh-local/src/index.ts:81`](../packages/shell/pwsh-local/src/index.ts)

```ts config-catalog
/** Validated plugin configuration with live command budgets. */
export interface Config {
  /** Default working directory for commands (default: process.cwd()). */
  cwd: Volatile<string | undefined>
  /** Default foreground timeout in milliseconds. */
  timeoutMs: Volatile<number>
  /** Upper bound for per-call timeout overrides. */
  maxTimeoutMs: Volatile<number>
  /** Per-stream in-memory output cap; overflow spills to a temp file. */
  maxOutputBytes: Volatile<number>
  /** Per-stream spill-file cap; larger streams retain only their in-memory tail. */
  maxSpillBytes: Volatile<number>
  /** Grace period for kill escalation and inherited pipes; at most `MAX_TIMER_DELAY_MS`. */
  graceMs: Volatile<number>
  /**
   * Explicit pwsh executable. When omitted, well-known Windows install
   * locations and PATH entries are probed in order (PowerShell 7 install,
   * PATH entries such as the Microsoft Store install, then Windows
   * PowerShell 5.1), falling back to a bare `pwsh` resolved through PATH.
   */
  pwshPath: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-pwsh-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-pwsh-sandbox -->
<a id="deepseek-aidsh-pwsh-sandbox"></a>

## `@deepseek-ai/dsh-pwsh-sandbox`

- `inject`: `subprocess` · `sandbox` · `sandboxPolicy`
- `refs`: [`LocalConfig`](#deepseek-aidsh-pwsh-local)
- `source`: [`packages/shell/pwsh-sandbox/src/index.ts:40`](../packages/shell/pwsh-sandbox/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the local executor's knobs, verbatim. The sandbox policy —
 * the default mode and fallback `workspace-write` root — is NOT here: it lives
 * on `ctx.sandboxPolicy` (`@deepseek-ai/dsh-sandbox-policy`), which resolves
 * each calling session's mode and cwd for every enforcing capability. The
 * runner choice is likewise the `ctx.sandbox` provider's config, not this
 * executor's.
 */
export type Config = LocalConfig
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-pwsh-sandbox -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-repeat-tool-reminder -->
<a id="deepseek-aidsh-repeat-tool-reminder"></a>

## `@deepseek-ai/dsh-repeat-tool-reminder`

- `source`: [`packages/guard/repeat-tool-reminder/src/index.ts:35`](../packages/guard/repeat-tool-reminder/src/index.ts)

```ts config-catalog
/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-repeat-tool-reminder -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sandbox-local -->
<a id="deepseek-aidsh-sandbox-local"></a>

## `@deepseek-ai/dsh-sandbox-local`

- `source`: [`packages/sandbox/sandbox-local/src/index.ts:63`](../packages/sandbox/sandbox-local/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * Override the runner argv; bwrap-compatible profile arguments are appended. A
   * non-empty override asserts full enforcement and skips built-in selection and
   * probing. A runner that starts but refuses its profile must be identifiable by
   * {@link runnerFailureSignatures}. Consumers classify a spawn rejection only after
   * confirming the workdir is usable. `ENOENT` or `EACCES` identifies the runner when
   * `error.path` equals argv[0] and `error.syscall` is `spawn` or `spawn <runner>`, or
   * when `error.path` is absent and `error.syscall` is exactly `spawn <runner>`.
   */
  runnerCommand?: string[]
  /**
   * Case-insensitive stderr substrings emitted when a configured
   * {@link runnerCommand} refuses its profile before executing the wrapped
   * command. Required and non-empty with `runnerCommand`; rejected without
   * it. Each entry is a non-empty, single-line, case-insensitive substring
   * covering the executable runner's own failure dialect.
   */
  runnerFailureSignatures?: string[]
  /** Positive timeout for each functional probe; zero would mean unbounded to Node. */
  probeTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sandbox-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sandbox-policy -->
<a id="deepseek-aidsh-sandbox-policy"></a>

## `@deepseek-ai/dsh-sandbox-policy`

- `inject`: `sessionProjections`
- `refs`: [`SandboxMode`](subsystems/sandbox.zh.md)
- `source`: [`packages/sandbox/sandbox-policy/src/index.ts:95`](../packages/sandbox/sandbox-policy/src/index.ts)

```ts config-catalog
/**
 * Plugin config: the deployment's sandbox default. All optional — `Config`
 * supplies the defaults (`mode: 'read-only'` is the fail-safe default; a
 * deployment that wants a workspace-writable agent opts in explicitly). The
 * runner choice is NOT here (it is the `ctx.sandbox` provider's config), nor
 * is any per-family knob: this is the one shared policy home.
 */
export interface Config {
  /** File-sandbox mode a session starts from (default: `read-only`). */
  mode?: SandboxMode
  /**
   * Absolute fallback root for agentless calls and sessions without a cwd (default:
   * `process.cwd()`). Normal agent calls use their session cwd instead.
   */
  workspaceRoot?: string
  /**
   * Extra physical absolute directories that `workspace-write` may also write under
   * (default: none). The supervisor names them explicitly; there is no
   * automatic repository or gitfile discovery. Entries are execution-world
   * paths: this service validates absoluteness and detaches the list, while
   * the enforcing host rejects missing, non-directory, or symlinked paths. They grant nothing under
   * `read-only`. Windows process confinement ignores them; harness file tools honor them.
   */
  additionalWritableRoots?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sandbox-policy -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-schedule -->
<a id="deepseek-aidsh-schedule"></a>

## `@deepseek-ai/dsh-schedule`

- `inject`: `agents` · `sessions` · `storageDomain` · `sessionPersistence`
- `source`: [`packages/schedule/schedule/src/index.ts:82`](../packages/schedule/schedule/src/index.ts)

```ts config-catalog
/** Configuration for the Host Schedule domain. */
export interface Config {
  /**
   * Delivery-history window retained per task, in days; omission defaults to 30.
   * Pruning happens when an acknowledgment is appended, and `lastDelivery` is always retained.
   */
  deliveryHistoryDays?: number
  /**
   * Retained delivery records per task; omission defaults to 200. The older of this
   * cap and the window wins, and the newest records survive.
   */
  deliveryHistoryRecords?: number
  /**
   * Shortest spacing, in seconds, from the occurrence of one delivery to the next delivery of one task whose target
   * creates a Session at every delivery; omission defaults to 60. Timed and manual deliveries both wait for it.
   */
  newSessionIntervalSeconds?: number
  /**
   * Wait, in seconds, before a timed reminder that a delivery hold keeps back checks its target again; omission
   * defaults to 60. A hold provider that releases sooner asks for a recheck itself.
   */
  heldRecheckSeconds?: number
  /**
   * IANA zone in which times of `after`, `at`, and `every` tasks are stated, as `scheduledAtLocal` and in created
   * Session titles; those kinds have no zone of their own. Omission uses the Host process's own zone. An unknown
   * zone fails the plugin at load.
   */
  localTimeZone?: string
  /**
   * Minutes a held recurring reminder waits before each further due round is skipped instead of kept back; omission
   * defaults to 60. A skipped round is logged, counted on `deliveryHeld.skipped`, and reported to the hold providers.
   */
  heldSkipMinutes?: number
  /**
   * Seconds a due reminder waits for the Session activation provider when none is mounted, counted from plugin load or
   * from the provider's unload; omission defaults to 60, and 0 does not wait. The reminder stays due without a warning
   * and is delivered when the provider mounts. When the wait runs out first, the delivery fails and is logged.
   */
  activationWaitSeconds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-schedule -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-screenplay-project -->
<a id="deepseek-aidsh-screenplay-project"></a>

## `@deepseek-ai/dsh-screenplay-project`

- `inject`: `fs` · `tools` · `attachments` · `llm` · `agents`
- `source`: [`packages/drama/screenplay-project/src/index.ts:48`](../packages/drama/screenplay-project/src/index.ts)

```ts config-catalog
/** Source allocation, durable project size, and bounded source-read budgets. */
export interface Config extends ProjectLimits {
  /** Agent-selected review guidance, or explicit independent/sequential review requirements. */
  reviewMode: 'independent' | 'self-check' | 'advisory'
  /** Creation-only source-preserving refinement fork; disabled keeps the historical tool schema. */
  refinementMode: 'disabled' | 'source-preserving-v1'
  /** Story-faithful video creation with current work grants and located semantic reports. */
  storyFaithfulMode: 'disabled' | 'story-faithful-v2'
}

/** Validated allocation and source-read budgets. */
export interface ProjectLimits {
  /** Maximum bytes read from each original source file. */
  maxSourceBytes: number
  /** Maximum encoded bytes loaded or published for a project artifact. */
  maxProjectBytes: number
  /** Maximum original units, facts, or drafted scene files in one operation. */
  maxReadUnits: number
  /** Maximum encoded bytes returned by a source or fact window. */
  maxReadBytes: number
  /** Maximum facts proposed or independently reviewed by one atomic mutation. */
  maxFactBatch: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-screenplay-project -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sdk-app -->
<a id="deepseek-aidsh-sdk-app"></a>

## `@deepseek-ai/dsh-sdk-app`

- `inject`: `cmdlineArgs`
- `source`: [`packages/bundle/sdk-app/src/index.ts:23`](../packages/bundle/sdk-app/src/index.ts)

```ts config-catalog
/** SDK stdio startup configuration. */
export interface Config {
  /** Profile name rendered in help and diagnostics (default `sdk`). */
  profile?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sdk-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-sdk-jsonrpc-server -->
<a id="deepseek-aidsh-sdk-jsonrpc-server"></a>

## `@deepseek-ai/dsh-sdk-jsonrpc-server`

- `inject`: `agents` · `workingDirectory`
- `refs`: `Readable` (`node:stream`) · `Writable` (`node:stream`)
- `source`: [`packages/sdk/server/src/index.ts:24`](../packages/sdk/server/src/index.ts)

```ts config-catalog
/** JSON-RPC deployment config plus runtime-only test hooks. */
export interface JsonRpcConfig {
  /** Report max-token turn/subagent termination as a successful SDK result. */
  maxTokensAsSuccess?: boolean
  /** Transport input override; production uses `process.stdin`. */
  input?: Readable
  /** Transport output override; production uses `process.stdout`. */
  output?: Writable
  /** Process-exit override; production uses `process.exit`. */
  exit?: (code: number) => void
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-sdk-jsonrpc-server -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-activity -->
<a id="deepseek-aidsh-session-activity"></a>

## `@deepseek-ai/dsh-session-activity`

- `inject`: `sessions` · `sessionProjections` · `agents`
- `source`: [`packages/session/session-activity/src/index.ts:28`](../packages/session/session-activity/src/index.ts)

```ts config-catalog
/** Deployment choices for status digests. */
export interface Config {
  /** Maximum Session lines in one digest. Defaults to 8. */
  readonly maxLines?: number
  /** Maximum characters of one digest. Defaults to 1200. */
  readonly maxChars?: number
  /** Running time without a new event after which a watched Session wakes its parent once; 0 disables. Defaults to 600000. */
  readonly stallMs?: number
  /** Delay that merges a burst of events into one status evaluation. Defaults to 1000. */
  readonly coalesceMs?: number
  /** Watch every running subagent for the Session that started it, from `subagent/start` until `subagent/end`. Defaults to true. */
  readonly subagents?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-activity -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-coordinator -->
<a id="deepseek-aidsh-session-coordinator"></a>

## `@deepseek-ai/dsh-session-coordinator`

- `inject`: `agents` · `sessions` · `sessionQuery` · `sessionController` · `workspaceController` · `storageDomain` · `workspaceRegistry` · `jobs` · `typert` · `tools` · `sessionProjections`
- `source`: [`packages/session/session-coordinator/src/index.ts:82`](../packages/session/session-coordinator/src/index.ts)

```ts config-catalog
/** Deployment choices for the optional coordination plugin. */
export interface Config {
  /** Routing-only preset id. Defaults to `main-session`. */
  readonly mainPreset?: string
  /** Preset used only for newly created workers. Defaults to `short-drama`. */
  readonly workerPreset?: string
  /**
   * Capture Main's Jubian video selection on dispatch. Defaults to true.
   * When disabled, new tasks have no key and revisions retain the task's recorded key.
   */
  readonly inheritJubianVideoSelection?: boolean
  /** Maximum returned Session search rows or report tasks. Defaults to 30. */
  readonly searchLimit?: number
  /**
   * History-page characters, serialized task-list characters, and combined
   * serialized report content/metadata budget. Defaults to 24000.
   */
  readonly readChars?: number
  /** Maximum characters in each routing note (`instructions`, `reason`) Main writes for dispatch or reconciliation. Defaults to 120. */
  readonly noteChars?: number
  /** Maximum characters in a worker report summary. Defaults to 2000. */
  readonly summaryChars?: number
  /**
   * Maximum coordinator assignments executing at once (reconciling, accepted, running, finishing or stopping).
   * While the limit is reached, a dispatch that creates a new worker waits as `dispatching` and starts in
   * creation order when an assignment leaves those states. Dispatches to existing Sessions and reconciliations
   * start at once and count toward the limit. Defaults to 3.
   */
  readonly maxWorkers?: number
  /**
   * Run without a human. Main and assigned workers cannot call `humanTools`, Main may dispatch from a schedule
   * reminder, and a task whose latest revision ends `needs-report`, `failed`, `blocked` or `needs-input`, or
   * `interrupted` once its worker is quiescent, is re-dispatched to a fresh worker up to `redispatchLimit` times
   * and then marked for attention. Defaults to false.
   */
  readonly unattended?: boolean
  /** Start a new attended Router conversation with the signed-in user's profile. */
  readonly greetOnOpen?: boolean
  /** Consecutive automatic re-dispatches of one task before it is marked for attention; 0 marks it at once. Defaults to 1. */
  readonly redispatchLimit?: number
  /** Tools that wait for a human answer, denied when `unattended` is set. Defaults to `ask_user_question` and `exit_plan_mode`. */
  readonly humanTools?: string[]
  /**
   * Absolute directory under which every assignment of a task runs in `<taskRoot>/<task id>`, created before
   * its first fresh worker starts. Dispatch then rejects another `cwd` and reuse of a Session in another
   * directory. Omitted, fresh workers use Main's directory unless Main passes `cwd`.
   */
  readonly taskRoot?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-coordinator -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-log-deepseek -->
<a id="deepseek-aidsh-session-log-deepseek"></a>

## `@deepseek-ai/dsh-session-log-deepseek`

- `inject`: `deepseekLlmApiExtensions` · `sessions`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/session/session-log-deepseek/src/index.ts:47`](../packages/session/session-log-deepseek/src/index.ts)

```ts config-catalog
/** Session-log request contribution configuration. */
export interface Config {
  /** Contribute `dsh_session_log` to official DeepSeek requests. Defaults to `true`. */
  enabled: Volatile<boolean>
  /**
   * Largest serialized `dsh_session_log` field, in UTF-8 bytes, that one request carries.
   * A request uploads the longest pending event prefix that fits; later requests continue
   * after its acceptance. Defaults to 8 MiB.
   */
  maxBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-log-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-log-export -->
<a id="deepseek-aidsh-session-log-export"></a>

## `@deepseek-ai/dsh-session-log-export`

- `inject`: `commands` · `connection`
- `source`: [`packages/session-query/session-log-export/src/index.ts:48`](../packages/session-query/session-log-export/src/index.ts)

```ts config-catalog
/** Session-log archive policy. */
export interface Config {
  /** DEFLATE level for each ZIP entry. @default 6 */
  readonly compressionLevel?: SessionLogCompressionLevel
}

/** Valid fflate DEFLATE levels accepted by session-log export. */
export type SessionLogCompressionLevel = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-log-export -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-jsonl -->
<a id="deepseek-aidsh-session-persistence-jsonl"></a>

## `@deepseek-ai/dsh-session-persistence-jsonl`

- `source`: [`packages/session/session-persistence-jsonl/src/index.ts:94`](../packages/session/session-persistence-jsonl/src/index.ts)

```ts config-catalog
/** Plugin config for the JSONL backend's root, physical encoding, and listing concurrency. */
export interface Config {
  /**
   * Root directory for all session files. Required (no default): a default of
   * `process.cwd()` would scatter session files as the process's cwd changes
   * (bash calls, subprocesses). Sessions group under human-readable project
   * directories, then per-session directories. An existing root must be a
   * readable directory; an absent root is created on first materialization.
   */
  root: string
  /** Physical encoding; defaults to checksummed Zstandard frames. */
  compression?: JsonlCompression
  /**
   * Maximum directory, header, and stat reads in flight across all concurrent
   * listings of this backend (`list()`, the root encoding check, and historical
   * fingerprints). Defaults to 3.
   */
  listConcurrency?: number
}

/** Physical encoding selected for JSONL session artifacts. */
export type JsonlCompression = 'zstd' | 'none'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-persistence-jsonl -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-projection-cache -->
<a id="deepseek-aidsh-session-projection-cache"></a>

## `@deepseek-ai/dsh-session-projection-cache`

- `inject`: `storageDomain` · `sessionProjections` · `sessions`
- `source`: [`packages/session/session-projection-cache/src/index.ts:76`](../packages/session/session-projection-cache/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Both throttle triggers are deployment choices with no
 * universally correct value, so the composition states them explicitly
 * (cordis.yml); the three mandatory write points (session creation,
 * `turn/end`, and session disposal) are policy, not tunables, and always
 * fire.
 */
export interface Config {
  /** Committed events per session that force a durable checkpoint write between mandatory points. */
  writeEveryEvents: number
  /** Longest time (milliseconds) a dirty checkpoint may stay unwritten between mandatory points. */
  writeIntervalMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-projection-cache -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-query-sqlite -->
<a id="deepseek-aidsh-session-query-sqlite"></a>

## `@deepseek-ai/dsh-session-query-sqlite`

- `inject`: `sessions`
- `refs`: [`SessionQueryConfig`](../packages/session-query/session-query/src/index.ts)
- `source`: [`packages/session-query/session-query-sqlite/src/index.ts:92`](../packages/session-query/session-query-sqlite/src/index.ts)

```ts config-catalog
/** Combined session-query configuration backed by SQLite full-text search. */
export interface Config extends SessionQueryConfig {
  /**
   * Dedicated derived-index path; `:memory:` is supported for ephemeral
   * indexes. Missing directories and database files are created owner-only on
   * POSIX filesystems; existing modes are preserved.
   */
  path: string
  /**
   * Open the SQLite module and handle at service activation or the first
   * search, or `never` to disable full-text search: the inherited exact
   * reads, filters, and traces stay available, while `searchSessions` and
   * `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` and SQLite is
   * never imported or opened. Defaults to `startup`.
   */
  openAt?: OpenAt
  /** SQLite journal mode. Defaults to `wal`. */
  journalMode?: JournalMode
  /** Page size when a request omits `limit`. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 20. */
  defaultLimit?: number
  /** Largest accepted page size. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 100. */
  maxLimit?: number
  /** Maximum snippet length in Unicode code points. Defaults to 240. */
  snippetChars?: number
  /** Maximum concurrent persisted-log reads in one inherited batch read. Defaults to 4. */
  persistedReadConcurrency?: number
  /** Maximum cold prepared-Session observations the inherited reader retains for reuse. Defaults to 5. */
  preparedSessionCacheSize?: number
}

/** SQLite module/handle opening phase; `never` disables full-text search entirely. */
export type OpenAt = 'startup' | 'first-search' | 'never'

/** Supported SQLite journal modes. */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-query-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-reference -->
<a id="deepseek-aidsh-session-reference"></a>

## `@deepseek-ai/dsh-session-reference`

- `inject`: `sessionQuery`
- `source`: [`packages/context/session-reference/src/config.ts:11`](../packages/context/session-reference/src/config.ts)

```ts config-catalog
/** Session-reference service configuration. */
export interface Config {
  /** Maximum distinct source sessions referenced by one message, from one to three. */
  maxReferences?: number
  /** Default host candidate-list limit. */
  candidateLimit?: number
  /**
   * Whether discovery offers Sessions as reference candidates. False answers every candidate request with none, so a
   * host's `@` menu keeps only its other sources; a canonical mention a host inserts by other means still resolves.
   */
  sessionCandidates?: boolean
  /** Explicit maximum rendered UTF-8 bytes per source; absent uses the model-relative budget with a 64 KiB floor. */
  maxReferenceBytes?: number
  /** Fraction of the model context window per source, estimated at four bytes per token; between zero and one. */
  referenceContextFraction?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-reference -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-telemetry-otel -->
<a id="deepseek-aidsh-session-telemetry-otel"></a>

## `@deepseek-ai/dsh-session-telemetry-otel`

- `inject`: `sessions` · `otel`
- `refs`: [`LogExporterOptions`](../packages/telemetry/otel/src/index.ts) · [`SessionLogProcessorOptions`](../packages/telemetry/otel/src/index.ts)
- `source`: [`packages/session/session-telemetry-otel/src/index.ts:85`](../packages/session/session-telemetry-otel/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration: sharing policy, SDK transport options, byte/count queue
 * settings, and an overall shutdown bound. Uploading modes validate their endpoint
 * and shutdown deadline at plugin load; `DISABLED` reads neither.
 */
export interface Config {
  /** Defaults to `FEEDBACK_ONLY`: capture session history only when feedback is explicitly submitted. */
  mode?: SessionTelemetryMode
  /**
   * Explicit SDK HTTP transport settings, including optional routing headers.
   * Ambient credentials are not inherited. URL is required while uploading.
   * Exporter self-observability metering is not supported.
   */
  exporter?: Omit<LogExporterOptions, 'url'> & {
    /** Full logs endpoint (e.g. `https://collector.example.com/v1/logs`). Required outside `DISABLED`; validated at load. */
    url?: string
  }
  /**
   * Count, queue, cadence, and per-request watchdog settings for the byte-bounded
   * processor. A watchdog warning never releases an unsettled transport slot.
   * SDK processor self-observability metering is not supported.
   */
  processor?: SessionLogProcessorOptions
  /** Maximum time spent awaiting the SDK provider's complete shutdown path. */
  shutdownTimeoutMillis?: number
  /** Uncompressed OTLP request byte limit, at most 4,000,000. */
  maxRequestBytes?: number
}

/** Session-sharing policy selected by {@link Config.mode}. */
export enum SessionTelemetryMode {
  FEEDBACK_ONLY = 'FEEDBACK_ONLY',
  DISABLED = 'DISABLED',
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-telemetry-otel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title -->
<a id="deepseek-aidsh-session-title"></a>

## `@deepseek-ai/dsh-session-title`

- `inject`: `sessions` · `sessionProjections` · `agents`
- `source`: [`packages/session/session-title/src/index.ts:56`](../packages/session/session-title/src/index.ts)

```ts config-catalog
/** Required deterministic fallback and accepted-title limits. */
export interface Config {
  /** Maximum whitespace-delimited words in the built-in fallback. */
  readonly fallbackMaxWords: number
  /** Maximum UTF-8 bytes in the built-in fallback. */
  readonly fallbackMaxBytes: number
  /** Maximum UTF-8 bytes in any accepted title. */
  readonly maxTitleBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title-all-prompts-llm -->
<a id="deepseek-aidsh-session-title-all-prompts-llm"></a>

## `@deepseek-ai/dsh-session-title-all-prompts-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/experimental/session-title-all-prompts-llm/src/index.ts:28`](../packages/experimental/session-title-all-prompts-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title-all-prompts-llm -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-title-first-prompt-llm -->
<a id="deepseek-aidsh-session-title-first-prompt-llm"></a>

## `@deepseek-ai/dsh-session-title-first-prompt-llm`

- `inject`: `sessionTitle` · `llm` · `sessions`
- `refs`: [`SessionTitleLlmConfig`](../packages/session/session-title-llm/src/index.ts)
- `source`: [`packages/session/session-title-first-prompt-llm/src/index.ts:28`](../packages/session/session-title-first-prompt-llm/src/index.ts)

```ts config-catalog
/** Required execution controls plus this provider's title-length targets; no defaults. */
export interface Config extends SessionTitleLlmConfig {
  /** Target word count for non-CJK titles. */
  readonly targetWords: number
  /** Target character count for Chinese, Japanese, or Korean titles. */
  readonly targetCjkCharacters: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-title-first-prompt-llm -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-session-video -->
<a id="deepseek-aidsh-session-video"></a>

## `@deepseek-ai/dsh-session-video`

- `inject`: `sessions` · `sessionQuery` · `sessionProjections` · `fs` · `attachments` · `subprocess` · `sandboxPolicy` · `connection` · `tools`
- `source`: [`packages/drama/session-video/src/index.ts:37`](../packages/drama/session-video/src/index.ts)

```ts config-catalog
/** Deployment-controlled subprocess, source, cache and playback limits. */
export interface Config {
  /** Maximum timestamped observations returned by a quick review. */
  readonly reviewFrames: number
  /** Longest interval accepted by a quick review, in seconds. */
  readonly maxReviewSeconds: number
  /** Largest extracted review-frame dimension, in pixels. */
  readonly reviewFrameDimension: number
  /** FFmpeg executable name or path in the configured execution world. */
  readonly ffmpegPath: string
  /** FFprobe executable name or path in the configured execution world. */
  readonly ffprobePath: string
  /** Maximum retained sources and unsettled supported calls per Session. */
  readonly maxSources: number
  /** Maximum UTF-8 bytes parsed from one structured tool-result text block. */
  readonly maxResultBytes: number
  /** Maximum local input or downloaded media bytes accepted for processing. */
  readonly maxSourceBytes: number
  /** Maximum probed container duration accepted for detection, in seconds. */
  readonly maxDurationSeconds: number
  /** Maximum video-track width multiplied by height accepted for detection. */
  readonly maxSourcePixels: number
  /** FFmpeg scene-change score above which a frame becomes a cut candidate. */
  readonly sceneThreshold: number
  /** Scaled video width used for scene-change analysis, in pixels. */
  readonly analysisWidth: number
  /** Minimum separation between retained interior cuts and endpoints, in seconds. */
  readonly minShotSeconds: number
  /** Maximum complete shot count; larger results fail instead of truncating. */
  readonly maxShots: number
  /** Deadline for each probe or detection subprocess, in milliseconds. */
  readonly commandTimeoutMs: number
  /** Deadline for a verified provider media download, in milliseconds. */
  readonly downloadTimeoutMs: number
  /** Grace period before forced subprocess termination, in milliseconds. */
  readonly graceMs: number
  /** Maximum complete stdout bytes and retained stderr bytes per subprocess. */
  readonly maxOutputBytes: number
  /** Maximum simultaneous detection operations owned by this plugin. */
  readonly maxConcurrent: number
  /** Maximum process-local successful analyses and downloaded-source lookup entries. */
  readonly maxCachedAnalyses: number
  /** Maximum bytes read for one playback stream chunk. */
  readonly playbackChunkBytes: number
  /** Maximum simultaneously active local playback streams. */
  readonly maxPlaybackStreams: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-session-video -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-shell-env -->
<a id="deepseek-aidsh-shell-env"></a>

## `@deepseek-ai/dsh-shell-env`

- `source`: [`packages/shell/shell-env/src/index.ts:34`](../packages/shell/shell-env/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — the built-in facts resolve without defaults). */
export interface Config {
  /**
   * DeepSeek Harness home directory exposed as `DSH_HOME`; defaults to the resolved harness home:
   * `$MUSE_HOME`, `$DSH_HOME`, or the default (`~/.dsh` while it exists, otherwise `~/.muse`).
   */
  dshHome?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-shell-env -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill -->
<a id="deepseek-aidsh-skill"></a>

## `@deepseek-ai/dsh-skill`

- `source`: [`packages/skill/skill/src/index.ts:286`](../packages/skill/skill/src/index.ts)

```ts config-catalog
/** Skill registry configuration. */
export interface Config {
  /** Maximum number of completed cwd/provider catalogs kept in memory. */
  readonly collectCacheMaxEntries?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill-filesystem -->
<a id="deepseek-aidsh-skill-filesystem"></a>

## `@deepseek-ai/dsh-skill-filesystem`

- `inject`: `skills`
- `source`: [`packages/skill/skill-filesystem/src/index.ts:56`](../packages/skill/skill-filesystem/src/index.ts)

```ts config-catalog
/** Local filesystem skill provider configuration. */
export interface Config {
  /** Unique provider name. Defaults to `filesystem`. */
  providerName?: string
  /** Whether user roots and the bundled environment default are included; also defaults project discovery. */
  includeDefaultRoots?: boolean
  /** Whether cwd-relative project roots are included. Defaults to includeDefaultRoots. */
  includeProjectRoots?: boolean
  /** DeepSeek Harness config root. Defaults to the resolved harness home: `$MUSE_HOME`, `$DSH_HOME`, or the default home. */
  dshHome?: string
  /** Muse home root. Defaults to `$MUSE_HOME` or `~/.muse`. */
  museHome?: string
  /** Shared agent config root. Defaults to `$DSH_AGENTS_HOME` or `~/.agents`. */
  agentsHome?: string
  /** Additional skill roots scanned after project roots and before user roots. */
  customSkillDirs?: string[]
  /** Whether host-local skill roots are watched for catalog changes. */
  watch?: boolean
  /** Whether Chokidar uses polling instead of native filesystem events; polling always watches through Chokidar. */
  watchUsePolling?: boolean
  /**
   * How an existing root is watched: `chokidar` opens one handle per root and per direct entry, `recursive` opens one
   * native recursive handle per root, and `auto` (default) picks `recursive` on macOS and `chokidar` elsewhere.
   */
  watchStrategy?: WatchStrategy
  /** Milliseconds a changed skill entry must remain stable before it is observed. */
  watchStabilityThresholdMs?: number
  /** Milliseconds between Chokidar stability or polling probes. */
  watchPollIntervalMs?: number
  /** Maximum distinct project roots whose skill directories remain watched. */
  watchMaxProjects?: number
  /** Maximum milliseconds for an existing root watcher to become ready. */
  watchReadyTimeoutMs?: number
  /** Maximum milliseconds for one complete root discovery, including watcher readiness. */
  discoveryTimeoutMs?: number
  /** Whether watched symbolic links follow their target files. */
  watchFollowSymlinks?: boolean
  /** Bundled skill root; defaults to `$DSH_BUNDLED_SKILL_DIR` when default roots are included, otherwise mounts none. */
  bundledSkillDir?: string
  /** Additional host bundles, in priority order before the default bundle. These directories are never custom roots. */
  additionalBundledSkillDirs?: string[]
  /** Skill names retired from all bundled roots. User and project providers retain their own selections. */
  excludedBundledSkills?: string[]
}

/**
 * How existing skill roots are watched. Closing a macOS watch handle rebuilds the process's shared FSEvents stream,
 * so closing one handle per skill directory costs time that grows with the square of the directory count.
 */
export type WatchStrategy = 'auto' | 'chokidar' | 'recursive'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill-filesystem -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-skill-office -->
<a id="deepseek-aidsh-skill-office"></a>

## `@deepseek-ai/dsh-skill-office`

- `inject`: `skills`
- `source`: [`packages/skill/skill-office/src/index.ts:34`](../packages/skill/skill-office/src/index.ts)

```ts config-catalog
/** Configuration after schema defaults apply. */
export interface ResolvedConfig extends Config {
  /** Python environment named in the Python authoring and verification skills. */
  pythonEnvironment: PythonEnvironment
}

/** Office skill resources and Python environment. */
export interface Config {
  /** Absolute assets directory containing skill folders; defaults to packaged assets. */
  assetRoot?: string
  /** Python environment named in the Python authoring and verification skills. @default 'workspace-dependencies' */
  pythonEnvironment?: PythonEnvironment
}

/**
 * Python source for Office scripts: `'workspace-dependencies'` directs the model to the bundled interpreter and libraries
 * returned by `load_workspace_dependencies`; `'user'` directs it to an existing project or user Python.
 */
export type PythonEnvironment = 'workspace-dependencies' | 'user'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-skill-office -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-spill-local -->
<a id="deepseek-aidsh-spill-local"></a>

## `@deepseek-ai/dsh-spill-local`

- `source`: [`packages/spill/spill-local/src/index.ts:31`](../packages/spill/spill-local/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /**
   * Root directory for spill files. Omitted uses a lazily-created private
   * (0700) per-process directory under the OS temp dir — the safe default for
   * a local deployment. Set it to keep spill files under a known location.
   */
  root?: string
  /**
   * Age in days after which a spill file is eligible for the one-shot startup
   * cleanup sweep. Defaults to `30`; `0` disables cleanup entirely. Files whose
   * `mtime` is strictly older than the cutoff are deleted and emptied
   * directories are pruned; fresh files, symlinks, and unrelated entries are
   * left untouched. On POSIX, cleanup skips roots and session directories that
   * another local user could modify or replace. Retention is deliberate — a
   * resumed or forked session may still reference an older locator until it
   * ages out.
   */
  cleanupPeriodDays?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-spill-local -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-spill-policy -->
<a id="deepseek-aidsh-spill-policy"></a>

## `@deepseek-ai/dsh-spill-policy`

- `inject`: `tools`
- `source`: [`packages/spill/spill-policy/src/index.ts:27`](../packages/spill/spill-policy/src/index.ts)

```ts config-catalog
/** Optional result-retention budget. */
export interface Config {
  /** Maximum estimated tokens in a retained result, including image descriptors and omission notices. Omitted disables retention. */
  maxInlineTokens?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-spill-policy -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-ssh -->
<a id="deepseek-aidsh-ssh"></a>

## `@deepseek-ai/dsh-ssh`

- `source`: [`packages/ssh/ssh/src/index.ts:33`](../packages/ssh/ssh/src/index.ts)

```ts config-catalog
/** Deployment-owned SSH identity and installed helper; no model argument selects these values. */
export interface Config {
  /** OpenSSH host alias, including its existing user, key and known-host configuration. */
  host: string
  /** Explicit script or self-contained executable invocation. */
  launch: HelperLaunch
  /** Absolute path to the installed, bundled helper entry. */
  helper: string
  /** SHA-256 of that bundled helper; mismatches refuse the connection. */
  helperHash: string
  /** Absolute remote default workspace. */
  workspace: string
  /** Connection and administrative-request deadline, at most 2,147,483,647 milliseconds. */
  requestTimeoutMs?: number
  /** Maximum JSON payload bytes per helper request or response. */
  maxFrameBytes?: number
  /** Maximum ordinary requests; heartbeat and bounded resource cleanup have reserved capacity. */
  maxPending?: number
  /** Remote helper lease; loss of heartbeats starts remote managed cleanup. */
  leaseMs?: number
}

/** Installed helper invocation; script deployments may also install a PTC bootstrap. */
export type HelperLaunch = {
  /** Run the installed script with a separately installed Node executable. */
  kind: 'node-script'
  /** Absolute remote Node executable. */
  node: string
  /** Absolute remote PTC bootstrap; requires bootstrapHash. */
  bootstrapPath?: string
  /** Lowercase SHA-256 of bootstrapPath; requires that path. */
  bootstrapHash?: string
} | {
  /** Run the helper executable with its embedded Node and PTC worker. */
  kind: 'executable'
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-ssh -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-domain -->
<a id="deepseek-aidsh-storage-domain"></a>

## `@deepseek-ai/dsh-storage-domain`

- `inject`: `storage`
- `source`: [`packages/storage/storage-domain/src/index.ts:52`](../packages/storage/storage-domain/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Which backend serves which domain is decided here, not
 * globally on the hub: `backend` is the default route and `routes` overrides
 * it per domain name. A route naming an unregistered backend fails loud at
 * `open` with `backend-not-found`.
 */
export interface Config {
  /** Default backend name for every domain without an explicit route. Required: there is no universally correct medium. */
  backend: string
  /** Per-domain overrides: domain name → backend name. */
  routes?: Record<string, string>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-domain -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-json -->
<a id="deepseek-aidsh-storage-json"></a>

## `@deepseek-ai/dsh-storage-json`

- `inject`: `storage`
- `source`: [`packages/storage/storage-json/src/index.ts:30`](../packages/storage/storage-json/src/index.ts)

```ts config-catalog
/**
 * Plugin configuration.
 * `root` has NO default on purpose: a `process.cwd()` fallback would scatter
 * unit files wherever the process happens to start; assemblies state the
 * location explicitly.
 */
export interface Config {
  /** Directory holding one `<unit>.json` file (or `<unit>/` tree) per unit. */
  root: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-json -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-storage-sqlite -->
<a id="deepseek-aidsh-storage-sqlite"></a>

## `@deepseek-ai/dsh-storage-sqlite`

- `inject`: `storage`
- `source`: [`packages/storage/storage-sqlite/src/index.ts:24`](../packages/storage/storage-sqlite/src/index.ts)

```ts config-catalog
/** Plugin configuration. */
export interface Config {
  /**
   * Filesystem path to the SQLite database file. The special value `:memory:`
   * opens an in-process database (tests). On filesystems with POSIX modes,
   * missing directories and databases are created owner-only; existing path
   * modes are preserved. Filesystem setup errors other than an existing
   * database fail the open. The backend does not protect confidentiality or
   * integrity when another principal can replace the database entry in its
   * parent directory.
   */
  path: string
  /**
   * SQLite `journal_mode` pragma. `wal` (the default) suits local disks; pick
   * a rollback-journal mode (`delete`/`truncate`/`persist`) on filesystems
   * where WAL's shared-memory files do not work (network mounts). See
   * {@link JournalMode}.
   */
  journalMode?: JournalMode
}

/**
 * Journal modes the backend will run under. `wal` is the default; the
 * rollback-journal modes (`delete`/`truncate`/`persist`) exist for
 * filesystems where WAL's shared-memory files do not work (network mounts).
 * `memory`/`off` are excluded: dropping journal durability silently
 * contradicts the durability clause of the KV backend contract.
 */
export type JournalMode = 'wal' | 'delete' | 'truncate' | 'persist'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-storage-sqlite -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent -->
<a id="deepseek-aidsh-subagent"></a>

## `@deepseek-ai/dsh-subagent`

- `inject`: `workingDirectory` · `sessionProjections`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/subagent/subagent/src/index.ts:188`](../packages/subagent/subagent/src/index.ts)

```ts config-catalog
/** Host configuration for continuable subagent capacity. */
export interface Config {
  /** Maximum live children sharing uninterrupted continuable parent links; defaults to 8. */
  maxActiveSubagents: Volatile<number>
  /** Default delegation depth for tools without an explicit limit; defaults to 1. */
  maxDepth: Volatile<number>
  /**
   * Longest closing text, in characters, a finished child delivers to its parent whole; defaults to 12000. Longer text is
   * saved in full under the parent's working directory and the notice carries its start, its end and the file path.
   * Zero delivers every report whole.
   */
  maxReportCharacters: Volatile<number>
  /**
   * Characters the closing texts of one parent's simultaneous children may add up to; defaults to 48000. Each settling
   * child's limit shrinks to its share of this budget when siblings are still running, never below 2000 characters
   * or above `maxReportCharacters`. Zero shares nothing.
   */
  reportBudgetCharacters: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-acp -->
<a id="deepseek-aidsh-subagent-acp"></a>

## `@deepseek-ai/dsh-subagent-acp`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-acp/src/index.ts:25`](../packages/subagent/subagent-acp/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child ACP agent process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `acp`). */
  providerName: string
  /** The executable to spawn for each run (the child ACP agent). */
  command: string
  /** Arguments passed to {@link command}. */
  args: string[]
  /**
   * How to auto-answer the child's `session/request_permission` prompts:
   * `reject` (default — decline every prompt) or `allow` (approve via the first
   * `allow_once` or `allow_always` option). No prompt is surfaced to a human.
   */
  permission: PermissionPolicy
  /**
   * Extra environment variables for the child process — e.g. the child
   * harness's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed
   * copy of the parent env, so an explicit key here reaches the child while
   * ambient secrets do not leak implicitly.
   */
  env: Record<string, string>
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal. Must not exceed
   * `MAX_TIMER_DELAY_MS`.
   */
  disposeEofGraceMs?: number
  /** Failure-observation and termination-escalation grace (ms); must not exceed `MAX_TIMER_DELAY_MS`. */
  disposeGraceMs?: number
}

/** Fixed response to child permission requests: reject by default, or select the first allow option. */
export type PermissionPolicy = 'allow' | 'reject'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-acp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-claude-code -->
<a id="deepseek-aidsh-subagent-claude-code"></a>

## `@deepseek-ai/dsh-subagent-claude-code`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-claude-code/src/index.ts:38`](../packages/subagent/subagent-claude-code/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `claude-code`). */
  providerName?: string
  /** Native Claude model fixed for this instance; omitted to inherit Claude settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /**
   * Native non-interactive mode fixed for this Provider instance. Defaults to
   * `dontAsk`; `acceptEdits` accepts edits, `auto` uses the native classifier,
   * `plan` returns a plan without approving execution, and
   * `bypassPermissions` explicitly skips permission checks.
   */
  permissionMode?: ClaudeCodePermissionMode
  /** Grace in milliseconds between Claude Code managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-claude-code -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-codex -->
<a id="deepseek-aidsh-subagent-codex"></a>

## `@deepseek-ai/dsh-subagent-codex`

- `inject`: `subagents` · `subprocess`
- `source`: [`packages/subagent/subagent-codex/src/index.ts:36`](../packages/subagent/subagent-codex/src/index.ts)

```ts config-catalog
/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
}

/** Profile-selectable non-interactive Codex permission mode. */
export type CodexPermissionMode =
  | 'never'
  | 'approve-for-me'
  | 'dangerously-bypass-approvals-and-sandbox'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-codex -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-dsh-sdk -->
<a id="deepseek-aidsh-subagent-dsh-sdk"></a>

## `@deepseek-ai/dsh-subagent-dsh-sdk`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-dsh-sdk/src/index.ts:34`](../packages/subagent/subagent-dsh-sdk/src/index.ts)

```ts config-catalog
/** Config: how to spawn and drive the child SDK runtime process. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `dsh-sdk`). */
  providerName: string
  /** Explicit dsh CLI module, resolved and checked at plugin load; omission uses the SDK dependency. */
  dshBin?: string
  /** Named child profile (default `sdk`). */
  profile: string
  /** Ordered per-launch profile patch files, resolved and checked at plugin load. */
  patches: string[]
  /** Absolute isolated Harness home for every nested child process. */
  dshHome: string
  /** Provider route the child runtime initializes with (default `deepseek-official`). */
  provider: string
  /** Model the child runtime initializes with (default `deepseek-v4-flash`). */
  model: string
  /** Optional per-request output-token cap for the child runtime. */
  maxTokens?: number
  /**
   * Extra environment variables for the child process — e.g. the child
   * runtime's own `DEEPSEEK_API_KEY`. Forwarded on top of a credential-scrubbed copy of the parent
   * env, so an explicit key here reaches the child while ambient secrets do
   * not leak implicitly.
   */
  env: Record<string, string>
  /** Bound (ms) on the protocol `shutdown` exchange during dispose. */
  shutdownTimeoutMs?: number
  /**
   * Grace period (ms) for the child's EOF-driven quiesce on dispose — its
   * window to flush persistence and tear down its own nested subprocesses
   * before the parent escalates to a signal.
   */
  disposeEofGraceMs?: number
  /** Termination confirmation window (ms), including forced exit on every platform. */
  disposeGraceMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-dsh-sdk -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-fork-in-process -->
<a id="deepseek-aidsh-subagent-fork-in-process"></a>

## `@deepseek-ai/dsh-subagent-fork-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-fork-in-process/src/index.ts:29`](../packages/subagent/subagent-fork-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `fork`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-fork-in-process -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-subagent-spawn-in-process -->
<a id="deepseek-aidsh-subagent-spawn-in-process"></a>

## `@deepseek-ai/dsh-subagent-spawn-in-process`

- `inject`: `subagents`
- `source`: [`packages/subagent/subagent-spawn-in-process/src/index.ts:23`](../packages/subagent/subagent-spawn-in-process/src/index.ts)

```ts config-catalog
/** Config: the registry name to register the provider under. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `spawn`). */
  providerName: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-subagent-spawn-in-process -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-system-prompt -->
<a id="deepseek-aidsh-system-prompt"></a>

## `@deepseek-ai/dsh-system-prompt`

- `source`: [`packages/core/system-prompt/src/index.ts:266`](../packages/core/system-prompt/src/index.ts)

```ts config-catalog
/** Plugin config: the deployment-authored fragment of the system prompt (see {@link Config.personaPrefix} for its contract). */
export interface Config {
  /** Include the fixed DeepSeek Harness identity before the deployment persona (default true). */
  includeHarnessIdentity?: boolean
  /** Include optional runtime-context snapshots in model history (default true); required context remains. */
  includeRuntimeContext?: boolean
  /**
   * Deployment-wide persona prefix template before first-party guidance. A scoped section named
   * `deployment:persona-prefix` shadows it; `{{variable}}` references are strict.
   */
  personaPrefix?: string
  /**
   * Persona suffix template after first-party guidance. A scoped `deployment:persona-suffix`
   * section shadows it; `{{variable}}` references are strict. Defaults to empty.
   */
  personaSuffix?: string
  /**
   * Model-facing tool names in order, with {@link TOOL_ORDER_REST} exactly once.
   * Invalid fields fail at load and unknown names fail at assembly; known names
   * hidden in one scope may be absent there. Omitted means lexicographic order.
   */
  toolOrder?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-system-prompt -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-terminal-bash -->
<a id="deepseek-aidsh-terminal-bash"></a>

## `@deepseek-ai/dsh-terminal-bash`

- `inject`: `terminals` · `sandboxPolicy` · `subprocess` · `workingDirectory`
- `source`: [`packages/terminal/terminal-bash/src/config.ts:10`](../packages/terminal/terminal-bash/src/config.ts)

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Backend registry type (default: `shell`). */
  backendType?: string
  /** Interactive shell dialect (default: `bash`); selects the argv/env/startup defaults. */
  shellDialect?: ShellDialect
  /** Interactive shell executable (default per dialect: `/bin/bash`, or the resolved pwsh). */
  shellPath?: string
  /** Shell arguments (default per dialect: bash `--noprofile --norc -i`, pwsh `-NoLogo -NoProfile`). */
  shellArgs?: string[]
  /** Terminal rows. */
  rows?: number
  /** Terminal columns. */
  cols?: number
  /** Maximum retained logical lines. */
  scrollbackLines?: number
  /** Maximum retained UTF-8 bytes. */
  scrollbackMaxBytes?: number
  /** Maximum bytes returned by one read or settled viewport. */
  maxReadBytes?: number
  /** Readiness polling interval. */
  pollIntervalMs?: number
  /** Delay before Linux exact syscall probes. */
  exactProbeAfterMs?: number
  /** Silence duration that yields `inferred_idle`. */
  idleSilenceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs`, once a prompt marker was seen, for the shell to
   * regain the foreground before `inferred_idle` settles; at least one `pollIntervalMs`.
   */
  handoffGraceMs?: number
  /**
   * Extra wait beyond `idleSilenceMs` and `handoffGraceMs`, once a prompt marker was seen but
   * its printable tail has not arrived, before `inferred_idle` settles. The marker is written
   * by the shell's own prompt function and the tail by the same render, so a missing tail is a
   * delivery delay on a contended host rather than an absent prompt. Zero keeps the bound at
   * `idleSilenceMs + handoffGraceMs`; any other value covers at least one `pollIntervalMs`, so a
   * nonzero tolerance always contains a readiness poll.
   */
  promptTailGraceMs?: number
  /** Absolute bound for one send and the complete pwsh startup sequence. */
  timeoutMs?: number
  /** Grace before teardown escalates to `SIGKILL`. */
  disposeGraceMs?: number
}

/** One supported interactive shell dialect. */
export type ShellDialect = 'bash' | 'pwsh'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-terminal-bash -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-terminal-panel -->
<a id="deepseek-aidsh-terminal-panel"></a>

## `@deepseek-ai/dsh-terminal-panel`

- `inject`: `terminals` · `terminalController` · `sandboxPolicy` · `tools` · `systemPrompt`
- `source`: [`packages/experimental/terminal-panel/src/config.ts:6`](../packages/experimental/terminal-panel/src/config.ts)

```ts config-catalog
/** Public plugin configuration. */
export interface Config {
  /** Terminal registry type served by sidebar terminals. */
  backendType: string
  /** Initial terminal width; an attached sidebar view resizes it to its panel. */
  cols: number
  /** Initial terminal height; an attached sidebar view resizes it to its panel. */
  rows: number
  /** Executable names tried among the discovered shells before the execution environment's default shell. */
  preferredShells: string[]
  /** Variables added to Agent terminal environments, such as pagers that would otherwise wait for input. */
  environment: Record<string, string>
  /** Output silence that ends shell startup once the shell owns the foreground. */
  startupSilenceMs: number
  /** Bound on shell startup, including the person's startup files. */
  startupTimeoutMs: number
  /** Output silence after which a send checks whether the shell or a reading program waits for input. */
  promptSilenceMs: number
  /** Minimum interval between foreground process inspections, each of which may start `ps` twice. */
  probeIntervalMs: number
  /** Output silence that ends a send as `inferred_idle`. */
  idleSilenceMs: number
  /** Bound on one send. */
  timeoutMs: number
  /** Maximum UTF-8 bytes in one screen read, send output or startup screen. */
  maxReadBytes: number
  /** Register `user_terminal_list` and `user_terminal_read`, whose screen text enters the Session log and model requests. */
  readUserTerminals: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-terminal-panel -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-time-context -->
<a id="deepseek-aidsh-time-context"></a>

## `@deepseek-ai/dsh-time-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/time-context/src/index.ts:52`](../packages/context/time-context/src/index.ts)

```ts config-catalog
/** Request-preparation clock formatting and append scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Fallback display zone when the open turn has no unique browser zone. Omit to use the process zone. */
  timeZone?: string
  /** Minimum milliseconds between durable injections in one session. Defaults to 600000 (10 minutes); 0 injects at every eligible step. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-time-context -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tmux-context -->
<a id="deepseek-aidsh-tmux-context"></a>

## `@deepseek-ai/dsh-tmux-context`

- `inject`: `agents` · `sessionProjections`
- `source`: [`packages/context/tmux-context/src/index.ts:47`](../packages/context/tmux-context/src/index.ts)

```ts config-catalog
/** Per-turn tmux-location scheduling. Invalid values fail plugin load. */
export interface Config {
  /** Minimum milliseconds between durable injections in one session. Omit or set to 0 to inject on every eligible change. */
  refreshIntervalMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tmux-context -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-token-meter -->
<a id="deepseek-aidsh-token-meter"></a>

## `@deepseek-ai/dsh-token-meter`

- `inject`: `sessionProjections`
- `source`: [`packages/llm/token-meter/src/types.ts:13`](../packages/llm/token-meter/src/types.ts)

```ts config-catalog
/** Token-meter plugin configuration; the fixed estimator has no settings. */
export type TokenMeterConfig = Record<string, never>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-token-meter -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-agent-team -->
<a id="deepseek-aidsh-tool-agent-team"></a>

## `@deepseek-ai/dsh-tool-agent-team`

- `inject`: `agentTeams` · `subagents` · `tools` · `systemPrompt`
- `source`: [`packages/team/tool-agent-team/src/index.ts:18`](../packages/team/tool-agent-team/src/index.ts)

```ts config-catalog
/** The Team tool plugin takes no configuration. */
export type Config = Record<never, never>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-agent-team -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-ask-user -->
<a id="deepseek-aidsh-tool-ask-user"></a>

## `@deepseek-ai/dsh-tool-ask-user`

- `inject`: `tools` · `userQuestions`
- `source`: [`packages/interaction/tool-ask-user/src/index.ts:16`](../packages/interaction/tool-ask-user/src/index.ts)

```ts config-catalog
/** Cordis row selecting the tool schema and its default foreground wait. */
export interface Config {
  /** Tool definition selected by this Cordis row. Defaults to the blocking legacy tool. */
  mode?: 'legacy' | 'timed'
  /** Foreground wait before automatic continuation. Defaults to 120 seconds. */
  timeout?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-ask-user -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-audio-transcribe -->
<a id="deepseek-aidsh-tool-audio-transcribe"></a>

## `@deepseek-ai/dsh-tool-audio-transcribe`

- `inject`: `tools` · `museAccount`
- `source`: [`packages/drama/tool-audio-transcribe/src/index.ts:47`](../packages/drama/tool-audio-transcribe/src/index.ts)

```ts config-catalog
/** Deployment media executables and bounded local staging. */
export interface Config {
  /** FFmpeg executable used to extract the speech track. */
  readonly ffmpegPath: string
  /** FFprobe executable used to inspect the local input. */
  readonly ffprobePath: string
  /** Maximum time for one local probe or extraction command, in milliseconds. */
  readonly commandTimeoutMs: number
  /** Longest local media file accepted for a transcription job, in seconds. */
  readonly maxDurationSeconds: number
  /** Maximum duration of one cloud upload; longer input is split with preserved offsets. */
  readonly chunkSeconds: number
  /** Delay between native read-only task queries, in milliseconds. */
  readonly pollIntervalMs: number
  /** Largest extracted audio chunk accepted for staging, in bytes. */
  readonly maxAudioBytes: number
  /**
   * Total delay one call spends waiting out upload_busy or request_rate refusals
   * before offering the same staged upload again, in milliseconds; 0 returns the refusal at once.
   */
  readonly uploadRetryBudgetMs: number
  /** Largest number of files one batch start accepts. */
  readonly maxBatchInputs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-audio-transcribe -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-bash -->
<a id="deepseek-aidsh-tool-bash"></a>

## `@deepseek-ai/dsh-tool-bash`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-bash/src/index.ts:40`](../packages/shell/tool-bash/src/index.ts)

```ts config-catalog
/** Configuration for the bash tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-bash -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-bash-persistent -->
<a id="deepseek-aidsh-tool-bash-persistent"></a>

## `@deepseek-ai/dsh-tool-bash-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-bash-persistent/src/index.ts:448`](../packages/shell/tool-bash-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent Bash tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-bash-persistent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-bgm-compose -->
<a id="deepseek-aidsh-tool-bgm-compose"></a>

## `@deepseek-ai/dsh-tool-bgm-compose`

- `inject`: `tools` · `subprocess`
- `source`: [`packages/drama/tool-bgm-compose/src/index.ts:23`](../packages/drama/tool-bgm-compose/src/index.ts)

```ts config-catalog
/** Deployment-varying executable, subprocess limits, and batch policy. */
export interface Config {
  /** Largest source-window gain in dB; default 9, negative values require attenuation. */
  readonly maxSourceGainDb?: number
  /** Optional integrated loudness target for each adopted music window, before fades. */
  readonly targetLufs?: number
  /** Advisory adjacent emotion-distance ceiling; default 3. */
  readonly maxEmotionStep?: number
  /** Advisory adjacent tag-set overlap minimum; default 0.2. */
  readonly minTagOverlap?: number
  /** FFmpeg executable or command name. */
  readonly ffmpegPath?: string
  /** ffprobe executable or command name. */
  readonly ffprobePath?: string
  /** Maximum duration of one media command. */
  readonly commandTimeoutMs?: number
  /** Provider termination grace. */
  readonly terminationGraceMs?: number
  /** Collected output cap for each process stream. */
  readonly outputMaxBytes?: number
  /** Suggested distinct tracks per episode with music. */
  readonly minTracksPerEpisode?: number
  /** Episodes one track may appear in across a batch. */
  readonly maxEpisodesPerTrack?: number
  /** Suggested tracks not reused by other batch episodes. */
  readonly freshTracksPerEpisode?: number
  /** Seconds a cut may sit away from a package boundary. */
  readonly boundaryToleranceSeconds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-bgm-compose -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-discovery -->
<a id="deepseek-aidsh-tool-discovery"></a>

## `@deepseek-ai/dsh-tool-discovery`

- `inject`: `tools` · `agents` · `sessionProjections`
- `source`: [`packages/core/tool-discovery/src/index.ts:25`](../packages/core/tool-discovery/src/index.ts)

```ts config-catalog
/** Deployment choices for tool discovery. */
export interface Config {
  /** Names whose definitions are available before a search; providers may register later. */
  alwaysLoad: string[]
  /** Exact alwaysLoad names omitted from search results, indexes and capability directories. */
  excludeFromSearch?: string[]
  /** Maximum definitions loaded by one search. */
  maxResults?: number
  /** Maximum Unicode characters of each result description. */
  maxDescriptionChars?: number
  /** BM25 term frequency saturation. */
  k1?: number
  /** BM25 document-length normalization, between zero and one. */
  b?: number
  /** Additional searchable phrases keyed by exact registered tool name. */
  keywords?: Record<string, string[]>
  /** Overlapping capability groups; member patterns are exact names or trailing-star prefixes. */
  capabilities?: Array<{
    /** Unique capability id used by directory and filtered search requests. */
    id: string
    /** Short capability title included in directory entries and search metadata. */
    title: string
    /** Capability purpose shown in the directory. */
    description: string
    /** Exact tool names or prefixes with one trailing star; groups may overlap. */
    tools: string[]
  }>
  /** Maximum characters of the complete serialized search result. */
  maxResultChars?: number
  /** Maximum characters of the initial authorized capability directory, excluding fixed guidance. */
  maxDirectoryChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-discovery -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-drama-assets -->
<a id="deepseek-aidsh-tool-drama-assets"></a>

## `@deepseek-ai/dsh-tool-drama-assets`

- `inject`: `tools` · `credentials`
- `source`: [`packages/drama/tool-drama-assets/src/index.ts:52`](../packages/drama/tool-drama-assets/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Every field is a deployment-varying choice: which origin the
 * remote reads go to, how long one read may take, and whether the workspace's own
 * pipeline secret file may stand in for a missing credential-store value. The
 * comparison's own rules — `delFlag`, `isUsed`, `Active`, the policy numbers —
 * are the pipeline's contract and are not configurable.
 */
export interface Config {
  /** Origin override; defaults to the client's own default base URL. */
  baseUrl?: string
  /** Per-call abort budget in milliseconds. */
  timeoutMs?: number
  /** Whether the workspace's own pipeline secret file may stand in for a missing credential-store value; defaults to true. */
  workspaceSecrets?: boolean
  /** Matching and shared-query provider page size, 1–1000; defaults to 1000. */
  matchPageSize?: number
  /** Matching and shared-query page limit per inventory; defaults to 100. */
  matchPageLimit?: number
  /** Matching requirements and query output-row limit per call; defaults to 100. */
  matchRequirementLimit?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-drama-assets -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-drama-tos-upload -->
<a id="deepseek-aidsh-tool-drama-tos-upload"></a>

## `@deepseek-ai/dsh-tool-drama-tos-upload`

- `inject`: `tools`
- `source`: [`packages/drama/tool-drama-tos-upload/src/index.ts:23`](../packages/drama/tool-drama-tos-upload/src/index.ts)

```ts config-catalog
/** Deployment configuration. */
export interface Config {
  /** Credential reference for the TOS access key id. */
  readonly accessKeyIdRef: string
  /** Credential reference for the TOS secret access key. */
  readonly secretAccessKeyRef: string
  /** Bucket name. */
  readonly bucket: string
  /** Region, for example `cn-beijing`. */
  readonly region: string
  /** Endpoint host for the region: `tos-<region>.volces.com`, or `tos-<region>.ivolces.com` inside the region. */
  readonly endpoint: string
  /** Public `https://` origin of the bucket, without a trailing slash. */
  readonly publicBaseUrl: string
  /** Top folder that holds the platform folders; lowercase letters, digits and `-`. */
  readonly rootFolder: string
  /** IANA time zone that decides the default folder date. */
  readonly timeZone: string
  /** Maximum number of files in one call. */
  readonly maxFiles: number
  /** Maximum size of one file in bytes. */
  readonly maxFileBytes: number
  /** Maximum total size of one call in bytes. */
  readonly maxTotalBytes: number
  /** Multipart part size in bytes. */
  readonly partSizeBytes: number
  /** Parallel part uploads per file. */
  readonly taskNum: number
  /** SDK retries per request. */
  readonly maxRetryCount: number
  /** Per-request timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Per-request connection timeout in milliseconds. */
  readonly connectionTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-drama-tos-upload -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-episode-render -->
<a id="deepseek-aidsh-tool-episode-render"></a>

## `@deepseek-ai/dsh-tool-episode-render`

- `inject`: `tools`
- `source`: [`packages/drama/tool-episode-render/src/index.ts:98`](../packages/drama/tool-episode-render/src/index.ts)

```ts config-catalog
/**
 * Plugin config. Every field is a deployment-varying choice: where the media
 * binaries are, the two audio gains the operator approved, whether the GPU
 * encoder is probed, and the font directory and families. The delivery
 * geometry and frame rate are captured from the project into the timeline;
 * ending and watermark treatment are selected by the explicit visual medium.
 */
export interface Config {
  /** Expose the audio review tool where deployment explicitly provisions it. */
  enableContentListeningReview?: boolean
  /** Expose same-clock local clip repair and source clock conformance, and accept their reviewed outputs as sources. */
  enableLocalClipRepair?: boolean
  /** Optional deployment fallback for timelines without an ending-effect fit. */
  defaultEndingEffectFit?: EndingEffectFit
  /** Optional deployment fallback for projects without an explicit subtitle style. */
  defaultSubtitleVisual?: DeliverySubtitleVisual | undefined
  /** Enforce the product subtitle target for old projects and timelines. */
  enforceSubtitleVisual?: boolean
  /** Product subtitle target enforced for landscape output; when omitted, landscape keeps project styles. */
  landscapeSubtitleVisual?: DeliverySubtitleVisual | undefined
  /** Normalize dialogue display punctuation and line breaks during rendering. */
  normalizeSubtitleText?: boolean
  /** ffmpeg executable; defaults to `ffmpeg` from `PATH`. */
  ffmpegPath?: string
  /** ffprobe executable; defaults to `ffprobe` from `PATH`. */
  ffprobePath?: string
  /** Gain applied to the episode's own master audio; defaults to 1.45. */
  masterVolume?: number
  /** Gain applied to the BGM bed; defaults to 0.24. */
  bgmVolume?: number
  /** Maximum final BGM multiplier; default 8, independent of original-dialogue gain. */
  maxBgmVolume?: number
  /** Whether the GPU encoder is probed before each render; defaults to true. */
  preferNvenc?: boolean
  /** Directory libass resolves the subtitle font from; defaults to `C:/Windows/Fonts`. */
  fontsDir?: string
  /** ASS subtitle font family; nonblank, no commas or line breaks; defaults to SimHei. */
  subtitleFontFamily?: string
  /** ASS watermark font family; nonblank, no commas or line breaks; defaults to Microsoft YaHei. */
  watermarkFontFamily?: string
}

/** How the effect source occupies the existing ending window. */
export type EndingEffectFit = 'source_once' | 'stretch_to_window'

/** One project-owned visual intent, in a reference raster, independently adapted to each renderer. */
export interface DeliverySubtitleVisual {
  /** Adapter contract version; an explicit empty section disables this optional mode. */
  readonly schema_version: 1
  /** Reference raster width, used to explain the approved preview geometry. */
  readonly reference_width: number
  /** Reference height used to scale nominal typography to the actual output. */
  readonly reference_height: number
  /** Nominal font size in reference pixels, not the measured glyph height. */
  readonly font_size_px: number
  /** Black outline thickness in reference pixels. */
  readonly outline_px: number
  /** Text-box centre relative to picture height, measured from the top. */
  readonly center_y_ratio: number
  /** Available single-line width as a fraction of the actual picture width. */
  readonly max_width_ratio: number
  /** Optional requested family; does not install a font or prove the editor uses it. */
  readonly font_family?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-episode-render -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-episode-subtitles -->
<a id="deepseek-aidsh-tool-episode-subtitles"></a>

## `@deepseek-ai/dsh-tool-episode-subtitles`

- `inject`: `tools` · `museAccount` · `subprocess` · `systemPrompt`
- `source`: [`packages/drama/tool-episode-subtitles/src/index.ts:25`](../packages/drama/tool-episode-subtitles/src/index.ts)

```ts config-catalog
/** Deployment settings; Desktop passes its bundled runtime and media executables. Omitted limits take the schema defaults. */
export interface Config extends Partial<EpisodeSubtitlesSettings> {
  /** Bundled primary runtime directory, used to find the Python that ships `pypinyin`. */
  readonly source?: string
  /** Explicit interpreter with `pypinyin==0.55.0`; overrides `source`. */
  readonly pythonPath?: string
  /** Effective characters per cue; a space counts as `spaceWidth`. */
  readonly maxChars?: number
  /** Width of a space relative to one character when counting cue length. */
  readonly spaceWidth?: number
  /** Deadline of one rules process, in milliseconds. */
  readonly rulesTimeoutMs?: number
  /** Termination grace of the rules process, in milliseconds. */
  readonly graceMs?: number
  /** Largest rules result, in bytes. */
  readonly maxRulesOutputBytes?: number
}

/** Deployment settings the call handler reads. */
export interface EpisodeSubtitlesSettings {
  /** FFmpeg executable that decodes shot speech for packing and staging. */
  readonly ffmpegPath: string
  /** ffprobe executable that measures shot and pack durations. */
  readonly ffprobePath: string
  /** Longest packed upload in seconds, silence included; at most the transcription chunk, so a pack is never split. */
  readonly packSeconds: number
  /** Digital silence after each shot in a pack, in seconds. */
  readonly gapSeconds: number
  /** Most episodes one call accepts. */
  readonly maxEpisodes: number
  /** Review items per page. */
  readonly reviewPageSize: number
  /** Deadline of one probe or extraction command, in milliseconds. */
  readonly commandTimeoutMs: number
  /** Longest pack the transcription runner accepts, in seconds. */
  readonly maxDurationSeconds: number
  /** Largest staged pack, in bytes. */
  readonly maxAudioBytes: number
  /** Delay between read-only queries of a pending pack, in milliseconds. */
  readonly pollIntervalMs: number
  /** Accepted for existing profiles. An approved batch always makes a single attempt per upload. */
  readonly uploadRetryBudgetMs: number
  /** Maximum packs covered by one priced approval. */
  readonly maxBatchInputs: number
  /** How long a call waits for another build of the same root, in milliseconds. */
  readonly lockWaitMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-episode-subtitles -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-executor-ptc -->
<a id="deepseek-aidsh-tool-executor-ptc"></a>

## `@deepseek-ai/dsh-tool-executor-ptc`

- `inject`: `tools` · `systemPrompt` · `ptcRuntime`
- `source`: [`packages/core/tool-executor-ptc/src/config.ts:5`](../packages/core/tool-executor-ptc/src/config.ts)

```ts config-catalog
/** Program execution limits. */
export interface Config {
  /** Nested tool-call attempts per minute of resolved runtime timeout, including failed calls. */
  maxSubCallsPerMinute: number
  /** Maximum overlapping concurrency-safe program subcalls. */
  maxParallelSubCalls: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-executor-ptc -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-fs -->
<a id="deepseek-aidsh-tool-fs"></a>

## `@deepseek-ai/dsh-tool-fs`

- `inject`: `tools` · `fs` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/fs/tool-fs/src/index.ts:27`](../packages/fs/tool-fs/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `Config` supplies the defaults). */
export interface Config {
  /** Register `read` and its guidance. Defaults to true. */
  read?: boolean
  /** Register `read_image` while an attachment store is mounted. Defaults to true. */
  readImage?: boolean
  /** Register `write` and its guidance. Defaults to true. */
  write?: boolean
  /** Register `edit` and its guidance. Defaults to true. */
  edit?: boolean
  /** Register `apply_patch` and its guidance beside `edit`. Defaults to false; shipped compositions set it on their `tool-fs` rows. */
  applyPatch?: boolean
  /** Default and maximum number of lines returned by one `read` call. */
  readLimit?: number
  /** Maximum characters returned for a single line before truncation. */
  readMaxLineLength?: number
  /** Maximum bytes returned for the selected lines of one `read` call. */
  readMaxBytes?: number
  /** Files at or above this size stream instead of loading whole into memory. */
  readStreamMinSize?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-fs -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-fs-search -->
<a id="deepseek-aidsh-tool-fs-search"></a>

## `@deepseek-ai/dsh-tool-fs-search`

- `inject`: `tools` · `systemPrompt` · `subprocess` · `workingDirectory`
- `source`: [`packages/fs/tool-fs-search/src/index.ts:74`](../packages/fs/tool-fs-search/src/index.ts)

```ts config-catalog
/** Plugin config; over-cap glob sampling is an explicit deployment choice and the remaining fields have defaults. */
export interface Config {
  /** Whether an over-cap `glob` page is sampled across top-level entries instead of taking the modification-time head. */
  sampleOverCapGlobResults: boolean
  /** Max paths one `glob` call retains inline; later paths go to the formatted spill file. */
  globMaxResults?: number
  /** Max flat matches one `grep` call retains inline; later matches go to the formatted spill file. */
  grepMaxMatches?: number
  /** Max bytes retained for one matched-line preview (the cut preserves UTF-8 boundaries). */
  grepMaxLineBytes?: number
  /** Max bytes of one search's serialized `presentationMeta`; trailing groups/paths drop past it so the persisted card stays bounded. */
  searchMetaMaxBytes?: number
  /** Max complete raw `rg` stdout bytes a search will parse; larger raw output fails with `SEARCH_RAW_OUTPUT_OVERFLOW`. */
  rawOutputMaxBytes?: number
  /** Terminate-escalation grace (ms), handed to the subprocess seam and bounded by `MAX_TIMER_DELAY_MS`. */
  graceMs?: number
  /** Max bytes retained for one search's stderr tail; the excerpt is embedded in `SEARCH_*` error messages, never shown on success. */
  stderrMaxBytes?: number
  /**
   * Cooperative tool-call timeout budget (ms) on both tools, enforced by
   * `@deepseek-ai/dsh-tool-call-timeout-policy` through `exec.signal`.
   */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-fs-search -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-goal -->
<a id="deepseek-aidsh-tool-goal"></a>

## `@deepseek-ai/dsh-tool-goal`

- `inject`: `agents` · `goals` · `tools` · `systemPrompt`
- `source`: [`packages/goal/tool-goal/src/index.ts:34`](../packages/goal/tool-goal/src/index.ts)

```ts config-catalog
/** Model policy and hard lower bounds for goal-state updates. */
export interface Config {
  /** Minimum admitted goal rounds before the model may self-report `blocked`. */
  blockedAfterConsecutiveRounds?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-goal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-hit-queue -->
<a id="deepseek-aidsh-tool-hit-queue"></a>

## `@deepseek-ai/dsh-tool-hit-queue`

- `inject`: `tools`
- `source`: [`packages/drama/tool-hit-queue/src/index.ts:42`](../packages/drama/tool-hit-queue/src/index.ts)

```ts config-catalog
/** Deployment configuration. */
export interface Config {
  /** Credential reference for the station service token. */
  readonly tokenRef: string
  /** Service API root without a trailing slash. */
  readonly baseUrl: string
  /** Public object-store origin that manifest URLs must start with, without a trailing slash. */
  readonly manifestOrigin: string
  /** Per-request timeout in milliseconds. */
  readonly requestTimeoutMs: number
  /** Maximum station response or manifest size in bytes. */
  readonly maxResponseBytes: number
  /** Maximum screenplay file size in bytes; the station accepts at most 20 MiB. */
  readonly maxScriptBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-hit-queue -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-jobs -->
<a id="deepseek-aidsh-tool-jobs"></a>

## `@deepseek-ai/dsh-tool-jobs`

- `inject`: `tools` · `jobs` · `systemPrompt`
- `source`: [`packages/jobs/tool-jobs/src/index.ts:50`](../packages/jobs/tool-jobs/src/index.ts)

```ts config-catalog
/** Configures bounded `job_output` waits and completion-notice delivery. */
export interface Config {
  /** Wait duration applied when `job_output` sets `wait` without `timeout_ms` (default 30s). */
  waitTimeoutMs?: number
  /** Hard cap on any single wait; a larger model-supplied `timeout_ms` is clamped down to it (default 10min). */
  maxWaitTimeoutMs?: number
  /** Whether a completion opens a turn on an idle owner (default `wakeup`). */
  completionDelivery?: CompletionDelivery
  /**
   * Turns one owner may have opened by completion wakes before the next
   * notice degrades to injection, reset by any user-authored input. Absent by
   * default: every idle completion wakes its owner. Set it to bound the
   * self-exciting chain where a woken turn starts the job whose completion
   * wakes it again, at the cost of notices past the cap waiting silently for
   * the next user input.
   */
  maxConsecutiveWakes?: number
  /**
   * Largest complete completion notice, in UTF-8 bytes, that carries the
   * job's output and final result inline (default 2048); a larger one, or one
   * over the producer's `outputLimitBytes`, leaves them for `job_output`. 0
   * never inlines.
   */
  inlineOutputBytes?: number
}

/**
 * How an uncollected completion reaches an owner that is already idle: `wakeup`
 * opens a turn for it, `quiet` leaves it pending until something else wakes the
 * owner. A busy owner is injected either way.
 */
export type CompletionDelivery = 'quiet' | 'wakeup'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-jobs -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-jubian -->
<a id="deepseek-aidsh-tool-jubian"></a>

## `@deepseek-ai/dsh-tool-jubian`

- `inject`: `tools` · `credentials`
- `source`: [`packages/jubian/tool-jubian/src/index.ts:116`](../packages/jubian/tool-jubian/src/index.ts)

```ts config-catalog
/** Where the tool row keeps its ledger and which origin it calls. */
export interface Config extends ImageRouteConfig, VideoRecoveryConfig, EpisodeDeliveryConfig {
  /** Use only the account-scoped official MCP tool and key editor. Desktop always uses this mode. */
  officialMcp?: boolean
  /** Use only the Jubian provider for production. Other hosts keep the Muse coordination adapters by default. */
  directOnly?: boolean
  /** Opt in to recording read-only original video sources for same-Session proof. Defaults to false. */
  historicalVideoSourceVerification?: boolean
  /** Browser pending-episode polling interval; integer 100..60000ms, default 1000. */
  episodePollIntervalMs?: number
  /** Rows per read-only existing-video history page; integer 1..100, default 100. */
  videoSourcePageSize?: number
  /** Maximum pages per existing-video history scan; integer 1..100, default 20. */
  videoSourcePageLimit?: number
  /** Maximum task details inspected for existing video; integer 1..100, default 50. */
  videoSourceTaskLimit?: number
  /** Maximum verified video sources returned per inspection; integer 1..100, default 20. */
  videoSourceResultLimit?: number
  /** Maximum JSON characters in one source result; integer 2048..1000000, default 12000. */
  videoSourceMaxResultChars?: number
  /** Maximum cards of one episode reconciled against local downloads; integer 1..500, default 100. */
  episodeDownloadCardLimit?: number
  /** Maximum folder entries visited for download receipts; integer 1..100000, default 5000. */
  episodeDownloadScanEntryLimit?: number
  /** Maximum folder depth searched for download receipts; integer 0..16, default 4. */
  episodeDownloadScanDepth?: number
  /** Optional literal-term findings in free edit previews and video preparation; never blocks execution. */
  promptRiskReview?: PromptRiskReviewConfig
  /** Enable conversation-owned video choices; defaults to false outside Muse. */
  sessionVideoSelection?: boolean
  /** Initial live specification for sessions without a saved video choice; never replaces an existing selection. */
  defaultVideoModel?: {
    /** Exact live catalogue model identifier. */
    modelId: string
    /** Provider channel containing the initial specification. */
    platformId: string
    /** Supported resolution of the initial specification. */
    resolution: string
  }
  /** Directory holding the write ledger; defaults to `<DSH_HOME>/jubian/ledger`. */
  ledgerRoot?: string
  /** Repository-external append-only authorization database for explicitly scoped isolated QA reference use. */
  characterReferenceQaAuthorizationDatabasePath?: string
  /** Owner-private root that must contain the isolated QA authorization database and SQLite sidecars. */
  characterReferenceQaAuthorizationDataRoot?: string
  /** Origin override; defaults to the client's own default base URL. */
  baseUrl?: string
  /** Maximum bytes read for a local screenplay document upload; positive integer, default 33554432. */
  documentUploadMaxBytes?: number
  /** Total document-upload timeout including destination discovery; positive integer milliseconds, default 120000. */
  documentUploadTimeoutMs?: number
  /** Rows per project, share or same-name manuscript inventory page; integer 1..1000, default 100. */
  projectSharePageSize?: number
  /** Maximum pages per project, share or same-name manuscript inventory; integer 1..100, default 20. */
  projectSharePageLimit?: number
  /** Maximum selectable directory entries; integer 1..100000, default 10000. */
  projectShareMaxDirectoryItems?: number
  /** Maximum bytes in a frozen share preview; integer 1024..33554432, default 2097152. */
  projectShareMaxPreviewBytes?: number
  /** Maximum JSON characters returned for share queries; integer 2048..1000000, default 24000. */
  projectShareMaxResultChars?: number
  /** Per-call abort budget in milliseconds. */
  timeoutMs?: number
  /** Watch polling interval in milliseconds; integer 1..60000, default 15000. */
  watchPollIntervalMs?: number
  /** Watch deadline in milliseconds; integer 1..86400000, default 1800000. */
  watchTimeoutMs?: number
  /**
   * How long a paid submission waits for a workspace lease another holder keeps
   * before failing, in milliseconds; integer 0..600000, default 60000, `0` disables the wait.
   */
  leaseWaitMs?: number
  /** Delay between lease attempts in milliseconds; integer 100..60000, default 2000. */
  leasePollMs?: number
  /** Keep native video submissions under Host observation across session idle and Host restart. */
  generationWatch?: boolean
  /** Private directory holding unfinished generation watches and completion notices. */
  generationWatchRoot?: string
  /** Pool claim watcher interval in milliseconds; integer 1000..60000, default 5000. */
  claimPollIntervalMs?: number
  /** Maximum authorized claim window in milliseconds; integer 1000..86400000, default 7200000. */
  claimMaxWindowMs?: number
  /** Maximum lead time before a claim window starts, in milliseconds; default 86400000. */
  claimMaxLeadMs?: number
  /** Pool rows per scan request; integer 1..1000, default 300. */
  claimScanPageSize?: number
  /** Maximum pages per complete pool scan; integer 1..100, default 50. */
  claimScanPageLimit?: number
  /** Maximum distinct IDs one claim job may submit; integer 1..100, default 100. */
  claimMaxItems?: number
  /**
   * Whether the workspace's own pipeline secret file may stand in for a missing
   * credential-store value; defaults to true.
   */
  workspaceSecrets?: boolean
  /**
   * How long `image_generate` waits for an active parent or a verified active
   * unselected image candidate before reporting a timeout, in milliseconds;
   * defaults to 180000, because a measured asset took one to two minutes.
   */
  imageActiveTimeoutMs?: number
  /** Delay between the readback polls above, in milliseconds; defaults to 3000. */
  imageActivePollMs?: number
  /** Maximum concurrent paid image requests in one batch; integer 1..8, default 3. */
  imageBatchConcurrency?: number
  /** Maximum image requests accepted in one batch; integer 1..100, default 12. */
  imageBatchMaxItems?: number
  /** Rows per page when resolving a character's adopted image; integer 1..1000, default 1000. */
  imageReferencePageSize?: number
  /** Maximum pages per complete adopted-image scan; integer 1..100, default 100. */
  imageReferencePageLimit?: number
  /** Rows per image-registration inventory page; integer 1..1000, default 1000. */
  assetRegistrationPageSize?: number
  /** Maximum pages per complete image-registration inventory; integer 1..100, default 100. */
  assetRegistrationPageLimit?: number
  /** How long one publication of an uploaded image waits for 剧变's hosting review, in milliseconds; integer 0..600000, default 120000. */
  assetPublishWaitMs?: number
  /** Interval between reads of an asset's version list while a publication waits, in milliseconds; integer 500..60000, default 3000. */
  assetPublishPollMs?: number
  /** Most images one `jubian_asset publish_batch` takes; integer 1..100, default 20. */
  assetPublishBatchMaxItems?: number
  /** Images one `publish_batch` publishes at the same time; integer 1..8, default 3. */
  assetPublishBatchConcurrency?: number
  /** Maximum concurrent storyboard PUTs after a whole-batch preflight; integer 1..8, default 3. */
  videoBatchConcurrency?: number
  /** Maximum distinct storyboard previews in one paid batch; integer 1..100, default 100. */
  videoBatchMaxItems?: number
  /** Cards whose last read by each conversation is remembered for the change check before card writes; integer 1..100000, default 2000. */
  cardReadLimit?: number
  /** Maximum concurrent free storyboard POSTs; integer 1..8, default 4. */
  storyboardBatchConcurrency?: number
  /** Maximum prepared storyboard bodies per call; integer 1..1000, default 1000. */
  storyboardBatchMaxItems?: number
  /** Rows per deletion fallback project-task or child page; integer 1..100, default 100. */
  storyboardDeleteTaskPageSize?: number
  /** Maximum pages per complete deletion fallback project or child snapshot; integer 1..100, default 20. */
  storyboardDeleteTaskPageLimit?: number
  /** Rows per page during audio registration and card-reference inspection; integer 1..1000, default 1000. */
  audioReferencePageSize?: number
  /** Maximum pages in complete audio inventory/reference scans; integer 1..100, default 100. */
  audioReferencePageLimit?: number
  /**
   * Refuse a provider response body larger than this many bytes; integer 1..33554432, default 2097152.
   * A complete inventory read on a large project can exceed the default, and the scan fails rather than
   * returning a partial one; raise it there instead of lowering the page size until the scan covers the project.
   */
  maxResponseBytes?: number
  /**
   * Separator between the segments of a composed asset name; defaults to `｜`.
   * Applies only to names this row composes from an `episode` argument — a caller
   * that passes no episode keeps its own `asset_name` and `task_name` verbatim.
   */
  nameSeparator?: string
  /**
   * Episode token of an asset that serves the whole series; defaults to `全剧`.
   * A caller passes exactly this value as `episode` to place an asset outside any
   * one episode.
   */
  seriesLabel?: string
  /**
   * Where `jubian_organize` writes its index, relative to the project directory;
   * defaults to `_probe/asset-index.md`.
   */
  assetIndexPath?: string
  /**
   * Longest asset or folder name this deployment accepts, counted in UTF-16
   * characters, within 1..200. Absent enforces no ceiling: the provider truncates
   * an over-long name inside its own database without telling the tool, and no
   * measured provider limit exists here, so a Host that needs the check sets it.
   * The checked writes are `jubian_asset` `register` and `image_generate`, and
   * `jubian_asset` `rename` and `create_folder`.
   */
  assetNameMaxChars?: number
}

/** The composition fields the paid image route reads. */
export interface ImageRouteConfig {
  /**
   * Exact image catalogue rows this deployment exposes and permits. With both policy fields absent, tools keep the full catalogue.
   * Read once when Muse starts: restart Muse after changing it.
   */
  imageAllowedStandardIds?: number[]
  /**
   * Additional model and platform pairs with a per-image price and a supported landscape or portrait specification.
   * Read once when Muse starts: restart Muse after changing it.
   */
  imageAllowedRoutes?: ImageRouteIdentity[]
  /**
   * Which `platformId` of the `taskType=2` catalogue `image_generate` buys from,
   * such as `KU_AI`. The account catalogue can list one model id once per
   * platform at different prices, and this plugin never picks one for you: with
   * several rows and no configured platform or standard, the call fails and
   * names every candidate.
   */
  imagePlatformId?: string
  /**
   * Which catalogue row (`standardId`, the row's own `id`) `image_generate` buys
   * from, such as `66`. Either this or `imagePlatformId` is enough to pin one row.
   */
  imageStandardId?: number
}

/** Mutually exclusive new recovery entry points; neither is enabled by default. */
export interface VideoRecoveryConfig {
  /** Enable authenticated dynamic project selection and review. Incompatible with videoRecovery. */
  videoRecoverySettings?: boolean
  /** Fixed deployment project and optional original keys; incompatible with Settings mode. */
  videoRecovery?: {
    /** Absolute project directory bound to the original provider script. */
    projectDir: string
    /** Original keys to inspect; omission discovers all recoverable intents for the project. */
    keys?: string[]
    /** Absolute native FFmpeg executable. */
    ffmpegPath: string
    /** Fixed decoder deadline; omit when videoRecoveryDecodeTimeoutMs is provided. */
    decodeTimeoutMs?: number
  }
  /** Absolute Settings decoder override; omission uses the Host launch decoder when available. */
  videoRecoveryFfmpegPath?: string
  /** Independent decoder deadline; omission uses fixed.decodeTimeoutMs or watchTimeoutMs. */
  videoRecoveryDecodeTimeoutMs?: number
  /** Decoder termination grace in milliseconds; default 1000, integer 1..86400000. */
  videoRecoveryDecodeGraceMs?: number
  /** Collected bytes per decoder output stream; default 65536, integer 1..1048576. */
  videoRecoveryDecodeMaxOutputBytes?: number
}

/** Optional episode delivery deployment limits; Settings mode mounts the service. */
export interface EpisodeDeliveryConfig {
  /** Bytes per editing JSON/SRT/policy snapshot; default 1048576, integer 1..16777216. */
  episodeDeliveryMetadataMaxBytes?: number
  /** Bytes per durable episode journal record; default 1048576, integer 1..16777216. */
  episodeDeliveryRecordBytes?: number
  /** Cross-process admission lock wait in milliseconds; default 30000, integer 1..60000. */
  episodeDeliveryLockWaitMs?: number
  /** Directory entries visited by history; default 1000, integer 1..10000. */
  episodeDeliveryHistoryScanLimit?: number
  /** Original identities returned by history; default 50, integer 1..500. */
  episodeDeliveryHistoryResultLimit?: number
  /** Aggregate bytes read by history; default 4194304, integer 1..67108864. */
  episodeDeliveryHistoryMetadataMaxBytes?: number
}

/** Deployment-owned terms and output bounds for advisory prompt review. */
export interface PromptRiskReviewConfig {
  /** Exact terms to find, including inside quotes and negative instructions. */
  terms: string[]
  /** Unicode characters on each side of a match; defaults to 24, range 0..200. */
  contextChars?: number
  /** Maximum findings returned across all addressed cards; defaults to 100, range 1..1000. */
  maxMatches?: number
}

/** Exact model and platform identifiers from the provider's image catalogue. */
export interface ImageRouteIdentity {
  /** Model identifier shared by one or more platforms. */
  modelId: string
  /** Platform identifier used to keep same-name channels distinct. */
  platformId: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-jubian -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-lsp -->
<a id="deepseek-aidsh-tool-lsp"></a>

## `@deepseek-ai/dsh-tool-lsp`

- `inject`: `tools` · `lsp` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/lsp/tool-lsp/src/index.ts:56`](../packages/lsp/tool-lsp/src/index.ts)

```ts config-catalog
/** Plugin configuration: result caps and the timeout budget. */
export interface Config {
  /** Largest number of rendered locations before an omission marker (default 100). */
  maxLocations?: number
  /** Largest complete rendered result in characters, including truncation metadata (default 16000). */
  maxResultChars?: number
  /** Tool-call timeout budget in ms (default 60000). */
  timeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-lsp -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-office -->
<a id="deepseek-aidsh-tool-office"></a>

## `@deepseek-ai/dsh-tool-office`

- `inject`: `tools` · `fs` · `workingDirectory` · `agents`
- `source`: [`packages/document/tool-office/src/index.ts:38`](../packages/document/tool-office/src/index.ts)

```ts config-catalog
/** Activation skills and render bounds; lower deployment attachment limits take precedence. */
export interface Config {
  /** Skill names whose successful loading admits all three tools from the following step. */
  activationSkills: string[]
  /** Maximum images one render returns, including worksheet fragments. */
  maxImages: number
  /** Maximum pixels of each image. */
  maxImagePixels: number
  /** Maximum width and height of each image in pixels. */
  maxImageDimension: number
  /** Maximum PNG bytes across all images of one render. */
  maxImageBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-office -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-present -->
<a id="deepseek-aidsh-tool-present"></a>

## `@deepseek-ai/dsh-tool-present`

- `inject`: `tools` · `fs` · `agents` · `workingDirectory`
- `source`: [`packages/deliverables/tool-present/src/index.ts:38`](../packages/deliverables/tool-present/src/index.ts)

```ts config-catalog
/** Per-call delivery limit. */
export interface Config {
  /** Maximum number of files in one call. */
  maxFiles: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-present -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh -->
<a id="deepseek-aidsh-tool-pwsh"></a>

## `@deepseek-ai/dsh-tool-pwsh`

- `inject`: `tools` · `shell` · `systemPrompt` · `shellEnv` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh/src/index.ts:57`](../packages/shell/tool-pwsh/src/index.ts)

```ts config-catalog
/** Configuration for the pwsh tool. */
export interface Config {
  /**
   * Expose `run_in_background` while a job registry is composed (default
   * true); disabled calls are also rejected. Without a registry the tool is
   * foreground-only regardless.
   */
  enableRunInBackground?: boolean
  /**
   * Keep a foreground command that reaches its timeout running as a
   * background job instead of killing it (default true). Applies only while
   * background execution is available: with `enableRunInBackground` false or
   * no job registry, the executor's deadline kills the command. A foreground
   * command the registry refuses at its start (admission or a missing
   * controller) also runs under the deadline kill.
   */
  promoteOnTimeout?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh-persistent -->
<a id="deepseek-aidsh-tool-pwsh-persistent"></a>

## `@deepseek-ai/dsh-tool-pwsh-persistent`

- `inject`: `tools` · `terminals` · `workingDirectory`
- `source`: [`packages/shell/tool-pwsh-persistent/src/index.ts:458`](../packages/shell/tool-pwsh-persistent/src/index.ts)

```ts config-catalog
/** Configuration for the persistent pwsh tool. */
export interface Config {
  /** PTY backend used for each owner-isolated persistent shell (default `shell`). */
  backendType?: string
  /** Wall-clock limit for one command (default 300000). */
  timeoutMs?: number
  /** Maximum returned command-output characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description; deployments may describe their environment. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-pwsh-persistent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-ralph -->
<a id="deepseek-aidsh-tool-ralph"></a>

## `@deepseek-ai/dsh-tool-ralph`

- `inject`: `tools` · `workflowEngine` · `subagents` · `systemPrompt`
- `source`: [`packages/experimental/tool-ralph/src/index.ts:21`](../packages/experimental/tool-ralph/src/index.ts)

```ts config-catalog
/** Deployment policy for the fixed Ralph workflow. */
export interface Config {
  /** Fresh structured-output provider used for every round (default `spawn`). */
  subagentProvider?: string
  /** Default and deployment ceiling for one call's round count (default 256). */
  maxRounds?: number
  /** Maximum serialized characters in one structured handoff (default 16384). */
  maxHandoffChars?: number
  /** Maximum characters in a successful parent-facing terminal text (default 16384). */
  maxResultChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-ralph -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-session-query -->
<a id="deepseek-aidsh-tool-session-query"></a>

## `@deepseek-ai/dsh-tool-session-query`

- `inject`: `tools` · `systemPrompt` · `sessionQuery` · `agents`
- `source`: [`packages/experimental/tool-session-query/src/index.ts:28`](../packages/experimental/tool-session-query/src/index.ts)

```ts config-catalog
/** Deployment-owned search count and timeout bounds. */
export interface Config {
  /** Maximum authorized hits returned by one search call. Defaults to 100. */
  maxSearchResults?: number
  /** Cooperative full-text search deadline in milliseconds. Defaults to 30000. */
  searchTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-session-query -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-shot-script -->
<a id="deepseek-aidsh-tool-shot-script"></a>

## `@deepseek-ai/dsh-tool-shot-script`

- `inject`: `tools`
- `source`: [`packages/drama/tool-shot-script/src/index.ts:46`](../packages/drama/tool-shot-script/src/index.ts)

```ts config-catalog
/**
 * Review policy and the estimated duration of an unlabelled silent shot.
 */
export interface Config {
  /** Offer Muse's advisory batch packaging and free card publication; defaults to false. */
  productionPackaging?: boolean
  /** Production transport, shared native ledger location and acquisition limits. */
  production?: ProductionConfig
  /** Seconds charged to a silent shot without a complexity label, 1–4; defaults to 2. */
  actionShotSeconds?: number
  /** Effective spoken characters per second used for estimates; defaults to eight. */
  speechCharsPerSecond?: number
  /** Advisory content ceiling for explicitly declared environment inserts; defaults to two seconds. */
  emptyShotMaxSeconds?: number
  /** Consecutive explicit close-up or fixed-camera plans reviewed for repetition; defaults to three. */
  repetitiveShotThreshold?: number
  /** Strict blocks content failures; advisory returns suggestions and separate drafts. Defaults to strict. */
  reviewMode?: DramaShotReviewMode
  /** Read the calling session's video choice and recheck its last packaging review on changes; defaults to false. */
  sessionVideoSelection?: boolean
  /** Maximum characters in each model-switch review context; at least 400, defaults to 2000. */
  selectionReviewMaxChars?: number
}

/** Deployment limits and the same account ledger root used by the native Jubian tools. */
export interface ProductionConfig {
  /** Jubian origin override; omitted uses the native transport default. */
  baseUrl?: string
  /** Native transport timeout in milliseconds. */
  timeoutMs?: number
  /** Permit the native workspace credential fallback; defaults to true. */
  workspaceSecrets?: boolean
  /** Native storyboard ledger root; use the same location as tool-jubian when overridden. */
  ledgerRoot?: string
  /** Maximum rows acquired per provider page, 1–1000; defaults to 50. */
  pageSize?: number
  /** Maximum pages per complete inventory; defaults to 100. */
  pageLimit?: number
  /** Ordinary candidate rows per requirement; defaults to 8, with full inventory available through read. */
  candidateLimit?: number
  /** Maximum authored source bytes per episode; defaults to 1 MiB. */
  maxSourceBytes?: number
  /** Maximum complete shots per episode; defaults to 1000. */
  maxShots?: number
  /** Maximum draft packages per episode; defaults to 1000. */
  maxPackages?: number
}

/** Whether content diagnostics block compilation or remain review suggestions. */
export type DramaShotReviewMode = 'strict' | 'advisory'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-shot-script -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-skill -->
<a id="deepseek-aidsh-tool-skill"></a>

## `@deepseek-ai/dsh-tool-skill`

- `inject`: `agents` · `tools` · `skills` · `workingDirectory` · `sessionProjections` · `systemPrompt`
- `source`: [`packages/skill/tool-skill/src/index.ts:93`](../packages/skill/tool-skill/src/index.ts)

```ts config-catalog
/** Model-facing skill catalog configuration. */
export interface Config {
  /** Maximum normalized description length rendered in the session catalog; minimum 3. */
  catalogDescriptionMaxLength?: number
  /** Preserve this scoped loader's catalog through other Host loader listeners; defaults to false. */
  scopedCatalogOwner?: boolean
  /** Maximum advertised summaries for each exact source; omitted sources remain complete. */
  catalogSourceLimits?: CatalogSourceLimits
  /** Default metadata directory page size, an integer from 1 through 100. */
  catalogPageSize?: number
  /** Skill names that become task skills in this preset; `*` admits every skill. Empty disables recovery. */
  taskSkills?: string[]
  /** Maximum characters in each restored task-skill notice, including its framing. */
  taskSkillMaxChars?: number
  /**
   * Task skills kept in effect at once; loading one more releases the oldest.
   * Defaults to 1, where loading another replaces the current one.
   */
  taskSkillLimit?: number
  /**
   * Tool calls refused until their task skills are in effect. Every rule matching a call applies, so one call
   * can require several skills; the refusal says which skills are missing, and the agent's next step adds them
   * to the conversation. One tool name may require at most `taskSkillLimit` skills across its rules.
   */
  toolSkills?: {
    /** Exact tool names, or a prefix followed by `*`. */
    tools: string[]
    /** Task skill that must be in effect before those calls run. */
    skill: string
    /**
     * Top-level arguments that narrow the rule to some calls: it applies only when each named argument of the
     * call is a string equal to one of the listed values.
     */
    arguments?: Record<string, string[]>
  }[]
  /**
   * Further discoveries a Session's first step makes when its first skill catalog comes back incomplete, before it
   * refuses the step; 0 refuses at once. Sessions that start together can each change the catalog while another
   * one reads it, so a short wait usually finds it complete. Defaults to 3.
   */
  initialCatalogRetries?: number
  /** Milliseconds before the first further discovery, doubling before each next one. Defaults to 250. */
  initialCatalogRetryDelayMs?: number
}

/** Limits indexed by the exact provider source label. */
export type CatalogSourceLimits = Readonly<Record<string, number>>
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-skill -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-str-replace-editor -->
<a id="deepseek-aidsh-tool-str-replace-editor"></a>

## `@deepseek-ai/dsh-tool-str-replace-editor`

- `inject`: `tools` · `fs`
- `source`: [`packages/fs/tool-str-replace-editor/src/index.ts:511`](../packages/fs/tool-str-replace-editor/src/index.ts)

```ts config-catalog
/** Configuration for the string-replacement editor tool. */
export interface Config {
  /** Maximum returned view characters before clipping (default 16000). */
  maxOutputChars?: number
  /** Model-facing tool description. */
  description?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-str-replace-editor -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent -->
<a id="deepseek-aidsh-tool-subagent"></a>

## `@deepseek-ai/dsh-tool-subagent`

- `inject`: `tools` · `subagents` · `systemPrompt` · `sessionProjections`
- `refs`: [`AgentOptions`](subsystems/core.zh.md)
- `source`: [`packages/subagent/tool-subagent/src/index.ts:45`](../packages/subagent/tool-subagent/src/index.ts)

```ts config-catalog
/** Config: which registered provider this tool delegates to, plus child defaults. */
export interface Config extends PresetSelectionConfig {
  /** The `ctx.subagents` provider name to start runs on (e.g. `spawn`, `acp`). */
  provider: string
  /**
   * Model-facing tool name (default `subagent`). Each loaded instance must use
   * a distinct name.
   */
  toolName?: string
  /**
   * Expose optional child `provider`, `model`, and `reasoning_effort` fields.
   * Requires provider `agentOptions` support. Execution enforces the Session
   * policy, or restricts explicit selection to the current parent route.
   */
  modelSelection?: boolean
  /**
   * Register the shared `list_subagent_models` tool for this scope.
   * Enable on only one instance per scope; defaults to false and does not
   * enable model selection. Discovery is removed when this instance unloads.
   */
  modelDiscovery?: boolean
  /**
   * Agent options applied to every child; omitted fields use child-loop defaults.
   */
  agentOptions?: AgentOptions
  /**
   * Maximum child depth: a non-negative safe integer (`0` forbids delegation),
   * or `'provider-managed'` to send no cap. A numeric cap
   * requires the provider's `depthLimit` capability (mount fails loud
   * otherwise). The provider checks the calling agent's current depth at every
   * start; the tool remains model-visible so runtime policy owns rejection.
   * `'provider-managed'` is for an out-of-process provider whose recursion
   * budget belongs to the child runtime or its own deployment. Omission reads
   * the current Host subagent depth setting (default `1`) at each delegation.
   */
  maxDepth?: number | 'provider-managed'
  /**
   * Registered tool names every child must not see, whatever composition it
   * inherits. Each dispatch hides them in the child's own scope before its
   * first request and records the list in the child descriptor, so a cold
   * resume restores the same surface. Requires an in-process provider; a name
   * that no registered tool provides fails that delegation instead of
   * silently doing nothing. The tool layer only removes tools: prohibitions
   * stated in free text still belong in the delegated task prompt.
   */
  denyTools?: string[] | undefined
}

/** Optional default and model-selectable preset ids for a spawn tool. */
export interface PresetSelectionConfig {
  /** Default independent preset; omission inherits the parent when the model makes no selection. */
  agentPreset?: string
  /** Non-empty allowlist exposing agent_preset to the model; omission disables model selection. */
  allowedAgentPresets?: string[] | undefined
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent-control -->
<a id="deepseek-aidsh-tool-subagent-control"></a>

## `@deepseek-ai/dsh-tool-subagent-control`

- `inject`: `tools` · `subagents` · `agents` · `systemPrompt`
- `source`: [`packages/subagent/tool-subagent-control/src/index.ts:24`](../packages/subagent/tool-subagent-control/src/index.ts)

```ts config-catalog
/** Optional subagent control tools. */
export interface Config {
  /** Register `interrupt_agent`. Defaults to true; false leaves the service API available. */
  interrupt?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-subagent-control -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-terminal -->
<a id="deepseek-aidsh-tool-terminal"></a>

## `@deepseek-ai/dsh-tool-terminal`

- `inject`: `terminals` · `tools` · `systemPrompt` · `workingDirectory`
- `source`: [`packages/experimental/tool-terminal/src/index.ts:38`](../packages/experimental/tool-terminal/src/index.ts)

```ts config-catalog
/** Model-facing terminal tool configuration. */
export interface Config {
  /** Expose `run_in_background` and accept background sends (default true). */
  enableRunInBackground?: boolean
  /** Maximum UTF-8 bytes in one complete terminal or task-output result. */
  maxResultBytes?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-terminal -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-todo -->
<a id="deepseek-aidsh-tool-todo"></a>

## `@deepseek-ai/dsh-tool-todo`

- `inject`: `tools` · `sessionProjections`
- `source`: [`packages/todo/tool-todo/src/index.ts:29`](../packages/todo/tool-todo/src/index.ts)

```ts config-catalog
/** Model-facing todo tool configuration. */
export interface Config {
  /**
   * Required deployment choice for whether several todos may be `in_progress` at once. True suits
   * agents that run work concurrently — subagents, background commands, workflow fan-out — and the
   * description then instructs the model to mark every actively worked task. False restores the
   * single-active discipline: the description asks for exactly one, and a call marking more is
   * rejected.
   */
  allowParallelInProgress: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-todo -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-video-inspect -->
<a id="deepseek-aidsh-tool-video-inspect"></a>

## `@deepseek-ai/dsh-tool-video-inspect`

- `inject`: `tools` · `fs` · `subprocess` · `attachments` · `sandboxPolicy`
- `source`: [`packages/perception/tool-video-inspect/src/index.ts:47`](../packages/perception/tool-video-inspect/src/index.ts)

```ts config-catalog
/** Deployment-resolved media executables and inspection bounds. */
export interface Config {
  /** Longest local source-audio playback interval; no model request is made. */
  maxAudioClipSeconds: number
  /** Inclusive byte limit for a complete source-audio WAV attachment. */
  maxAudioClipBytes: number
  /** Use complete-episode detection and durable per-frame observations. */
  requireCompleteReview: boolean
  /** Keep legacy sampling and additionally expose video_source_review for complete source checks. */
  sourceReviewCompanion: boolean
  /**
   * With `requireCompleteReview`, also register `video_contact_sheet` for gap-free frame strips and close-read frames;
   * complete review refuses its other sampling, and its pages record nothing in a review.
   */
  reviewContactSheets: boolean
  /**
   * Widest frame spacing in seconds that complete review accepts from `video_contact_sheet`: `frame_interval_seconds`
   * up to this value, or `timestamps_seconds` no further apart.
   */
  reviewContactSheetMaxIntervalSeconds: number
  /**
   * Maximum images per observation batch; a batch never holds more images than one message may carry
   * (`maxImagesPerMessage`), and a Session whose model asked to drop images gets smaller batches from then on.
   */
  reviewBatchFrames: number
  /**
   * Omit recorded frame images after `observe` and other seen occurrences after a successful reply. The newest
   * tool-result copy of a frame awaiting observation stays. Requires the `image/offload` projection.
   */
  offloadObservedFrames: boolean
  /** When `observe` leaves frames pending in a completely scanned review, return the next batch's images in the same result. */
  reviewObserveNextBatch: boolean
  /** JPEG quality, from 1 to 100, of complete-review grid pages when `frameFormat` is `jpeg`; ignored for PNG. */
  reviewContactJpegQuality: number
  /** Thumbnail rate for cumulative appearance changes. */
  reviewAnalysisFps: number
  /** Normalized RGB difference against the last retained thumbnail. */
  reviewChangeThreshold: number
  /** Maximum seconds between continuity observations. */
  reviewCheckpointSeconds: number
  /**
   * Mean grayscale difference between consecutive analysis thumbnails, from 0 to 1, at or above which a jump can be a
   * cut that the scene score missed; zero turns the frame-difference cut pass off.
   */
  reviewDiffCutThreshold: number
  /** How many times the median difference of the surrounding second a jump must reach to count as a cut. */
  reviewDiffCutRatio: number
  /** Scene cuts per minute below which a scan of at least 30 seconds reports that cut detection found few cuts. */
  reviewSparseCutsPerMinute: number
  /** Largest source-time difference at which a rescan's frame takes over the number of an earlier frame in `frame_map`. */
  reviewFrameMapToleranceSeconds: number
  /** Source seconds per bounded scan operation. */
  reviewChunkSeconds: number
  /** Complete-episode candidate limit; overflow fails rather than truncating. */
  reviewMaxFrames: number
  /** Maximum decoded cut-score metadata bytes per scan chunk. */
  reviewMaxScanBytes: number
  /** Maximum UTF-8 bytes in a complete optional event, ASR or draft-comparison result, and in the draft input. */
  reviewCompareMaxBytes: number
  /** Source seconds per timeline grouping; these windows do not define scenes or actions. */
  reviewTimelineWindowSeconds: number
  /** Creation-only metadata plans and Host-issued visual evidence; disabled in other deployments. */
  trustedEvidence: boolean
  /** Same-world FFmpeg executable. */
  ffmpegPath: string
  /** Same-world FFprobe executable. */
  ffprobePath: string
  /** Windows PowerShell executable used by the local OCR bridge. */
  powershellPath: string
  /** Largest source file accepted, in bytes. */
  maxSourceBytes: number
  /** Largest encoded source image area accepted before decoding, in pixels. */
  maxSourcePixels: number
  /** Largest probed source duration, in seconds. */
  maxDurationSeconds: number
  /** Largest interval sampled by one call, in seconds. */
  maxRangeSeconds: number
  /** Largest number of returned image observations per call. */
  maxFrames: number
  /** Number of uniform observations used when the caller omits frame_count. */
  defaultFrames: number
  /** Largest dimension of an extracted frame, in pixels. */
  frameMaxDimension: number
  /** Encoding of extracted observations; original video bytes remain unchanged. */
  frameFormat: 'png' | 'jpeg'
  /** FFmpeg JPEG quantizer, from 1 (highest quality) to 31; ignored for PNG. */
  frameJpegQuality: number
  /** Largest complete image output from one extraction command, in bytes. */
  maxFrameBytes: number
  /**
   * Largest simultaneous inspection count, shared by every Session and video tool of this plugin instance. Zero sizes
   * the pool by the host: a quarter of its CPU threads, from 2 to 8, and no more than one per 2 GiB of memory.
   */
  maxConcurrent: number
  /**
   * Largest share of the Host process's JavaScript heap limit in use at which an inspection still starts; above it the
   * call is refused with the numbers instead of decoding more frames. The limits are read for the whole process, so
   * they also hold across plugin instances of other Agents. Zero turns the check off.
   */
  maxHeapRatio: number
  /** Largest share of the memory available to the process resident at which an inspection still starts; zero turns the check off. */
  maxMemoryRatio: number
  /**
   * Longest wait for a free inspection slot, in milliseconds; callers are served in arrival order and are told their
   * place in the queue and the estimated wait when the time runs out. Zero fails at once when every slot is busy.
   */
  slotWaitMs: number
  /** Longest a holder may report no activity, in milliseconds, before its slot is taken back and the inspection aborted. */
  slotStaleMs: number
  /** How long a caller keeps its place in the queue after its wait ended, in milliseconds; zero keeps none. */
  slotTicketMs: number
  /**
   * Absolute Host directory keeping OCR preprocessing by content key, shared by every Session and every copy of the same
   * bytes. Omitted disables preprocessing and `drama_prep`; `video_ocr` then decodes and recognizes in each call.
   */
  prepDirectory?: string
  /** Most simultaneous background preparations; a separate CPU budget from the inspection slots. */
  prepPoolSize: number
  /** Estimated seconds of one episode's preparation, used for wait estimates until three have finished. */
  prepAssumedSeconds: number
  /** Longest a `video_ocr` call waits for its own range to be prepared before answering with what is ready. */
  prepWaitMs: number
  /** How many episodes past the one a caller last read `drama_prep` prepares in advance. */
  prepLookaheadEpisodes: number
  /** Free bytes the store's disk must keep; read-ahead pauses below it, while waiting callers are still served. */
  prepMinFreeBytes: number
  /**
   * Largest total size of the store directory's text results (OCR and scans), in bytes; zero means no limit. A write
   * that would pass it is not made: stored recognition text is never deleted to make room, the source's preparation and
   * the read-ahead pause, and `video_ocr` recognizes the rest in the call.
   */
  prepMaxBytes: number
  /**
   * Largest combined size of the prepared complete-review frame images, in bytes; zero prepares none. These copies are
   * deleted as soon as a review holds every one of them; the least recently read set gives way to a new one. They do
   * not count toward `prepMaxBytes`.
   */
  prepFrameMaxBytes: number
  /** A prepared frame image set nobody read for this many hours is deleted. */
  prepFrameTtlHours: number
  /** Largest single episode file `drama_prep` accepts, in bytes; zero accepts any size. */
  prepDramaMaxBytes: number
  /** Largest combined size of one `drama_prep` directory's episodes, in bytes; zero accepts any total. */
  prepDramaTotalBytes: number
  /** Deadline of one probe or extraction command, in milliseconds. */
  commandTimeoutMs: number
  /** Process termination grace, in milliseconds. */
  graceMs: number
  /** Scene difference threshold supplied to the FFmpeg scene filter. */
  sceneThreshold: number
  /** Source time offset for observations before and after a detected cut. */
  scenePaddingSeconds: number
  /** Maximum event observations in one adaptive selection plan. */
  maxPlanPoints: number
  /** Maximum bytes read from an ASR transcript used for adaptive sampling. */
  maxTranscriptBytes: number
  /** Largest original ASR text preview per candidate utterance, in Unicode grapheme clusters. */
  utterancePreviewCharacters: number
  /** Default grid columns for overview pages; maximum columns of complete-review grid pages. */
  contactColumns: number
  /** Default grid rows for overview pages; maximum rows of complete-review grid pages. */
  contactRows: number
  /** Default overview cell width in pixels; cell width of complete-review grid pages. */
  contactTileWidth: number
  /** Maximum sampled frames in one overview call, across all pages. */
  maxContactFrames: number
  /** Maximum overview source interval in seconds. */
  maxContactRangeSeconds: number
  /** Maximum pixel area of one overview or complete-review grid page. */
  maxContactPixels: number
  /** Maximum complete overview-page or complete-review grid-page bytes per call. */
  maxContactBytes: number
  /** Maximum images in one `image_contact_sheet` call, across all pages. */
  maxContactImages: number
  /** Largest encoded source image `image_contact_sheet` reads, in bytes. */
  maxContactImageBytes: number
  /** Largest recognized text returned per image by `image_contact_sheet`, in UTF-16 code units. */
  maxContactOcrCharacters: number
  /** Local OCR engine; the RapidOCR deployment includes its Python runtime and pinned models. */
  ocrEngine: 'windows-native' | 'rapidocr'
  /** Same-world Python interpreter for the RapidOCR bridge. */
  ocrPythonPath: string
  /** CPU threads used by the RapidOCR engine. */
  ocrCpuThreads: number
  /** Default OCR recognition language. */
  ocrLanguage: 'auto' | 'zh-Hans-CN' | 'zh-Hant-TW' | 'en-US'
  /** Default seconds between OCR frame samples. */
  ocrFrameIntervalSeconds: number
  /** Smallest allowed OCR frame spacing. */
  ocrMinFrameIntervalSeconds: number
  /** Largest allowed OCR frame spacing. */
  ocrMaxFrameIntervalSeconds: number
  /** Largest source interval scanned by one OCR call. */
  ocrMaxRangeSeconds: number
  /** Largest planned frame count in one OCR call. */
  ocrMaxFrames: number
  /** Largest frame count sent to the OCR bridge in one request; the RapidOCR bridge stays loaded across the requests of one call. */
  ocrBatchFrames: number
  /** Largest decoded OCR frame dimension. */
  ocrFrameMaxDimension: number
  /** FFmpeg JPEG quantizer used for OCR input frames. */
  ocrFrameJpegQuality: number
  /** Largest complete MJPEG extraction batch. */
  maxOcrBatchImageBytes: number
  /** Largest JSON input sent to the OCR bridge. */
  maxOcrBridgeInputBytes: number
  /** Largest JSON output accepted from the OCR bridge. */
  maxOcrOutputBytes: number
  /** Largest diagnostic output retained from OCR subprocesses. */
  maxOcrDiagnosticBytes: number
  /** Deadline for one OCR extraction or bridge batch. */
  ocrCommandTimeoutMs: number
  /** Minimum identical observations before labelling visual text persistence. */
  ocrPersistentTextMinFrames: number
  /** Minimum seconds identical text must persist before labelling. */
  ocrPersistentTextMinSeconds: number
  /** Minimum spatial overlap for identical text evidence. */
  ocrOverlayMinIou: number
  /** Maximum merged segments returned inline; full evidence remains in files. */
  ocrPreviewSegments: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-video-inspect -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-web -->
<a id="deepseek-aidsh-tool-web"></a>

## `@deepseek-ai/dsh-tool-web`

- `inject`: `tools` · `web` · `systemPrompt`
- `source`: [`packages/web/tool-web/src/index.ts:39`](../packages/web/tool-web/src/index.ts)

```ts config-catalog
/** Plugin config: which web tools to register, search bounds, per-tool budgets, and the fetch output cap. */
export interface Config {
  /** Register `web_search`. Defaults to true. */
  search?: boolean
  /** Register `web_fetch`. Defaults to true. */
  fetch?: boolean
  /** Upper bound on sources returned by one `web_search` call. Defaults to 10. */
  searchMaxResults?: number
  /** Upper bound on queries accepted by one `web_search` call. Defaults to 10. */
  searchMaxQueries?: number
  /** Cap on each source summary in `web_search` output, in characters. Defaults to 800. */
  searchSummaryMaxChars?: number
  /** Cooperative timeout budget (ms) for `web_fetch`. Defaults to 30000. */
  fetchTimeoutMs?: number
  /** Cooperative timeout budget (ms) for `web_search`. Defaults to 30000. */
  searchTimeoutMs?: number
  /** Cap on source characters converted and complete `web_fetch` output characters. Defaults to 200000. */
  fetchMaxOutputChars?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-web -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-workflow -->
<a id="deepseek-aidsh-tool-workflow"></a>

## `@deepseek-ai/dsh-tool-workflow`

- `inject`: `tools` · `workflowEngine` · `systemPrompt`
- `source`: [`packages/workflow/tool-workflow/src/index.ts:44`](../packages/workflow/tool-workflow/src/index.ts)

```ts config-catalog
/** Config: the model-facing tool name plus result rendering caps. */
export interface Config {
  /** The model-facing tool name to register (default `workflow`). */
  toolName?: string
  /** Rendered-result ceiling, in characters: a longer JSON value is truncated with a notice (default 50000). */
  maxResultChars?: number
  /**
   * Expose `run_in_background` (default true); disabled calls are also
   * rejected. A background run needs a live `ctx.jobs` registry with a
   * controller serving the caller (`dsh-jobs-local` plus `dsh-tool-jobs` in
   * the shipped composition); without one the call fails with the missing
   * piece named.
   */
  enableRunInBackground?: boolean
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-workflow -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-tool-workspace-dependencies -->
<a id="deepseek-aidsh-tool-workspace-dependencies"></a>

## `@deepseek-ai/dsh-tool-workspace-dependencies`

- `inject`: `tools`
- `source`: [`packages/skill/tool-workspace-dependencies/src/index.ts:15`](../packages/skill/tool-workspace-dependencies/src/index.ts)

```ts config-catalog
/** Payload location and optional installation directory. */
export interface Config {
  /** Payload directory carrying `runtime.json` and `dependencies/`. */
  readonly source: string
  /**
   * Installation directory under the Harness home. When set, the payload is copied there on the
   * first call (the Desktop behavior); when omitted, the payload is used in place without copying,
   * which suits read-only carriers such as container image layers.
   */
  readonly root?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-tool-workspace-dependencies -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-typert-loader -->
<a id="deepseek-aidsh-typert-loader"></a>

## `@deepseek-ai/dsh-typert-loader`

- `inject`: `typert` · `loader`
- `source`: [`packages/typert/loader/src/index.ts:48`](../packages/typert/loader/src/index.ts)

```ts config-catalog
/** Additional package artifacts whose owning plugins are nested behind another Loader entry. */
export interface Config {
  /** Exact npm package names that must resolve and export `./typert`. */
  packages?: string[]
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-typert-loader -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-user-approval -->
<a id="deepseek-aidsh-user-approval"></a>

## `@deepseek-ai/dsh-user-approval`

- `inject`: `sessionProjections`
- `source`: [`packages/interaction/user-approval/src/index.ts:154`](../packages/interaction/user-approval/src/index.ts)

```ts config-catalog
/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * The deployment's default {@link ApprovalPolicy} for sessions without an
   * `approval/policy` override — `'ask'` delegates to the composed answerers
   * (fail-closed with none); `'never'` auto-rejects every ask without
   * prompting (the deterministic CI/unattended stance).
   */
  readonly policy?: ApprovalPolicy
}

/**
 * A session's approval policy — what happens to an {@link ApprovalService}
 * ask BEFORE any interactive answerer sees it:
 *
 * - `'ask'` (the default) — delegate to the composed answerers; with none
 *   composed the chain falls through to the fail-closed `'unavailable'`.
 * - `'never'` — never prompt anyone: every ask resolves `'rejected'`
 *   deterministically. The strict headless stance (CI, unattended runs) and
 *   the policy whose outcome is knowable without asking.
 */
export type ApprovalPolicy = 'ask' | 'never'
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-user-approval -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web -->
<a id="deepseek-aidsh-web"></a>

## `@deepseek-ai/dsh-web`

- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web/src/index.ts:62`](../packages/web/web/src/index.ts)

```ts config-catalog
/**
 * Config for the web seam. `searchProvider` / `fetchProvider` pin which provider
 * wins for each capability; both are optional (a single registered usable
 * provider auto-selects). Each operation reads the current value, so a settings
 * change applies to the next search or fetch without remounting the service.
 * Operational overrides such as environment variables must feed these same
 * fields rather than introduce a hidden priority chain.
 */
export interface WebRuntimeConfig {
  /** Explicit search provider id. Omitted = auto-select when exactly one usable. */
  readonly searchProvider: Volatile<string | undefined>
  /** Explicit fetch provider id. Omitted = auto-select when exactly one usable. */
  readonly fetchProvider: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-app -->
<a id="deepseek-aidsh-web-app"></a>

## `@deepseek-ai/dsh-web-app`

- `inject`: `webServer`
- `source`: [`packages/bundle/web-app/src/index.ts:55`](../packages/bundle/web-app/src/index.ts)

```ts config-catalog
/** Plugin config: composed deployment settings plus per-invocation command-line values. */
export interface Config {
  /** Permit default-browser handoff after the Loader tree settles; an SSH launch suppresses it. */
  openBrowser: boolean
  /** Print the URL line on activation; a non-interactive layer can turn it off. */
  printUrl: boolean
  /**
   * Register the `DSH_WEB_URL` bash variable naming this GUI. A one-shot
   * non-interactive layer can turn it off when its user is not in the GUI.
   */
  surfaceContext: boolean
  /**
   * Canonical HTTP(S) root to advertise in the printed and opened URL,
   * `DSH_WEB_URL`, and `webApp.getAdvertisedUrl()`, which supplies the Web GUI
   * URL in agent runtime context, e.g. `https://app.example/ui/`, normalized to end in `/`. Configures no routing
   * or authentication; see [public deployments](../README.md#public-deployments).
   * Absent or YAML `null` advertises the bind-address URL.
   */
  publicUrl?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-app -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-deepseek-api -->
<a id="deepseek-aidsh-web-deepseek-api"></a>

## `@deepseek-ai/dsh-web-deepseek-api`

- `inject`: `web`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web-deepseek-api/src/index.ts:64`](../packages/web/web-deepseek-api/src/index.ts)

```ts config-catalog
/**
 * Settings read by the next search or fetch without re-registering either provider. A non-empty `*BaseURL` or
 * `*ApiKeyEnv` gives that capability its own endpoint and key; with neither, its `*Billing` chooses its DeepSeek
 * credential. Stored fields of earlier settings (`baseURL`, `apiKeyEnv`, `apiKey`) are not schema fields: they load
 * without error and have no effect.
 */
export interface Config {
  /** Search API results per search, from 1 through 50; a smaller request bound wins. Defaults to 10. */
  count: Volatile<number>
  /**
   * Most Search requests this plugin instance sends in any one-second window; later searches wait,
   * and the wait counts against the caller's timeout. Other processes and clients on the same account
   * share the account limit without coordination. Defaults to 5.
   */
  searchRequestsPerSecond: Volatile<number>
  /** Send the triggering user question, bounded to 128 characters, as `ori_question`. Defaults to true. */
  sendOriginalQuestion: Volatile<boolean>
  /**
   * Credential Search sends without {@link searchBaseURL} and {@link searchApiKeyEnv}. `auto` uses the conversation's
   * DeepSeek account or API key while it chats on a DeepSeek model route, and otherwise the API key, then the signed-in
   * account; `account` uses only the signed-in account; `api-key` uses only the API key. Defaults to `auto`.
   */
  searchBilling: Volatile<'auto' | 'account' | 'api-key'>
  /** Credential Fetch sends without {@link fetchBaseURL} and {@link fetchApiKeyEnv}, chosen as {@link searchBilling} is. */
  fetchBilling: Volatile<'auto' | 'account' | 'api-key'>
  /**
   * Own Search API base including its path prefix; `/search` is appended. With only {@link searchApiKeyEnv} set, the
   * official base applies.
   */
  searchBaseURL: Volatile<string | undefined>
  /** Own Search API credential reference. With only {@link searchBaseURL} set, `DEEPSEEK_API_KEY` applies. */
  searchApiKeyEnv: Volatile<string | undefined>
  /**
   * Own Fetch API base including its path prefix; `/fetch` is appended. With only {@link fetchApiKeyEnv} set, the
   * official base applies.
   */
  fetchBaseURL: Volatile<string | undefined>
  /** Own Fetch API credential reference. With only {@link fetchBaseURL} set, `DEEPSEEK_API_KEY` applies. */
  fetchApiKeyEnv: Volatile<string | undefined>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-deepseek-api -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-fetch-http -->
<a id="deepseek-aidsh-web-fetch-http"></a>

## `@deepseek-ai/dsh-web-fetch-http`

- `inject`: `web`
- `source`: [`packages/web/web-fetch-http/src/index.ts:32`](../packages/web/web-fetch-http/src/index.ts)

```ts config-catalog
/** Plugin config: the provider's transport and size limits plus its `User-Agent` (all defaulted). */
export interface Config {
  /** Maximum response body size in bytes. */
  maxResponseBytes?: number
  /** Maximum decoded body length in characters. */
  maxBodyChars?: number
  /** Default fetch timeout in milliseconds, within Node's timer range. */
  timeoutMs?: number
  /** Maximum number of same-origin redirect hops to follow. */
  maxRedirects?: number
  /** `User-Agent` header sent on every request. */
  userAgent?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-fetch-http -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-web-search-deepseek -->
<a id="deepseek-aidsh-web-search-deepseek"></a>

## `@deepseek-ai/dsh-web-search-deepseek`

- `inject`: `web`
- `refs`: `Volatile` (`@deepseek-ai/cordis`)
- `source`: [`packages/web/web-search-deepseek/src/index.ts:54`](../packages/web/web-search-deepseek/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `apply` fills env-var and constant defaults). */
export interface Config {
  /** Literal DeepSeek API key; prefer {@link apiKeyEnv} so no secret enters configuration files. */
  apiKey: Volatile<string | undefined>
  /** Credential reference resolved for each search; defaults to `DEEPSEEK_API_KEY`. */
  apiKeyEnv: Volatile<string>
  /** Anthropic-compatible endpoint base; `/messages` is appended. */
  baseURL: Volatile<string | undefined>
  /** Anthropic-format model name. Defaults to `deepseek-v4-flash`. */
  model: Volatile<string>
  /** `anthropic-version` header value. Defaults to `2023-06-01`. */
  apiVersion: Volatile<string>
  /** Upper bound on generated tokens for the Messages request. Defaults to 4096. */
  maxTokens: Volatile<number>
  /** Maximum `web_search` server-tool uses per request. Defaults to 5. */
  maxUses: Volatile<number>
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-web-search-deepseek -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-webhook-github -->
<a id="deepseek-aidsh-webhook-github"></a>

## `@deepseek-ai/dsh-webhook-github`

- `inject`: `webServer` · `webhookRuntime` · `credentials`
- `source`: [`packages/experimental/webhook-github/src/index.ts:17`](../packages/experimental/webhook-github/src/index.ts)

```ts config-catalog
/** Required GitHub ingress configuration. */
export interface Config {
  /** Adapter instance name carried to rules. */
  readonly source: string
  /** Exact absolute route path. */
  readonly path: string
  /** Credential reference containing the shared webhook secret. */
  readonly secretEnv: string
  /** Positive raw body ceiling in bytes. */
  readonly maxBodyBytes: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-webhook-github -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-workflow-ptc -->
<a id="deepseek-aidsh-workflow-ptc"></a>

## `@deepseek-ai/dsh-workflow-ptc`

- `inject`: `subagents` · `ptcRuntime` · `sandboxPolicy` · `workingDirectory`
- `source`: [`packages/workflow/workflow-ptc/src/index.ts:33`](../packages/workflow/workflow-ptc/src/index.ts)

```ts config-catalog
/** Plugin config (all optional — `static Config` supplies the defaults). */
export interface Config {
  /** The `ctx.subagents` provider children run on (default `spawn`). */
  provider?: string
  /** Concurrent `agent()` ceiling; `0` (the default) auto-resolves to `min(16, max(1, cores - 2))`. */
  maxConcurrentAgents?: number
  /** Total `agent()` calls one run may start — the runaway-loop backstop (default 1000). */
  maxTotalAgents?: number
  /** Items accepted by a single `parallel()`/`pipeline()` call (default 4096). */
  maxItemsPerCall?: number
  /** VM timeout for the script's initial synchronous slice (default 5000 ms). */
  syncTimeoutMs?: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-workflow-ptc -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-working-directory -->
<a id="deepseek-aidsh-working-directory"></a>

## `@deepseek-ai/dsh-working-directory`

- `inject`: `fs` · `sessionProjections` · `systemPrompt`
- `source`: [`packages/session/working-directory/src/index.ts:70`](../packages/session/working-directory/src/index.ts)

```ts config-catalog
/** Deployment default for Sessions without an original project directory. */
export interface Config {
  /** Absolute execution-world fallback directory; omitted values use the launch directory. */
  defaultDirectory?: string
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-working-directory -->

<!-- BEGIN GENERATED config-catalog:@deepseek-ai/dsh-workspace-changes -->
<a id="deepseek-aidsh-workspace-changes"></a>

## `@deepseek-ai/dsh-workspace-changes`

- `inject`: `subprocess` · `fs`
- `source`: [`packages/deliverables/workspace-changes/src/index.ts:34`](../packages/deliverables/workspace-changes/src/index.ts)

```ts config-catalog
/** Snapshot, capture, and comparison bounds. Invalid values fail plugin load. */
export interface Config {
  /** Milliseconds one git command may run before the turn's record is abandoned. */
  timeoutMs: number
  /** Bytes of git output retained per command; a larger diff listing abandons the record. */
  outputMaxBytes: number
  /** Maximum files carried by one summary; `total` still reports the complete count. */
  maxFiles: number
  /**
   * Bytes a file may hold to be captured around a file-tool edit or read from a snapshot for its comparison.
   * A larger file gets no comparison; one captured around a file-tool edit is also listed without counts.
   */
  maxFileBytes: number
  /** Milliseconds a line comparison may run before it degrades to whole-file replacement. */
  diffTimeoutMs: number
}
```
<!-- END GENERATED config-catalog:@deepseek-ai/dsh-workspace-changes -->

## 无配置的可加载插件

这些插件通过 `cordis.yml` 中不含 `config:` 块的条目加载；它们未声明任何配置接口。

<!-- BEGIN GENERATED config-catalog:no-config -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@deepseek-ai/dsh-acp-app` | `cmdlineArgs` | [`packages/bundle/acp-app/src/index.ts`](../packages/bundle/acp-app/src/index.ts) |
| `@deepseek-ai/dsh-agent` | `sessionProjections` | [`packages/core/agent/src/index.ts`](../packages/core/agent/src/index.ts) |
| `@deepseek-ai/dsh-api-character-library` | `characterLibrary` | [`packages/api/character-library/src/index.ts`](../packages/api/character-library/src/index.ts) |
| `@deepseek-ai/dsh-api-remote-access` | — | [`packages/api/remote-access/src/index.ts`](../packages/api/remote-access/src/index.ts) |
| `@deepseek-ai/dsh-api-remotes` | `typertGateway` | [`packages/api/remotes/src/index.ts`](../packages/api/remotes/src/index.ts) |
| `@deepseek-ai/dsh-authorization` | `credentials` | [`packages/credentials/authorization/src/index.ts`](../packages/credentials/authorization/src/index.ts) |
| `@deepseek-ai/dsh-browser-use` | — | [`packages/browser-use/browser-use/src/index.ts`](../packages/browser-use/browser-use/src/index.ts) |
| `@deepseek-ai/dsh-client-file-upload` | `agents` · `attachments` · `commands` · `connection` | [`packages/client/file-upload/src/index.ts`](../packages/client/file-upload/src/index.ts) |
| `@deepseek-ai/dsh-client-locale` | — | [`packages/client/locale/src/index.ts`](../packages/client/locale/src/index.ts) |
| `@deepseek-ai/dsh-client-modules` | `loader` | [`packages/client/modules/src/index.ts`](../packages/client/modules/src/index.ts) |
| `@deepseek-ai/dsh-client-resources` | — | [`packages/client/resources/src/index.ts`](../packages/client/resources/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-action-cards` | — | [`packages/experimental/client-ui-action-cards/src/index.ts`](../packages/experimental/client-ui-action-cards/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-agent-preset` | — | [`packages/client/ui-agent-preset/src/index.ts`](../packages/client/ui-agent-preset/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-agent-team` | — | [`packages/client/ui-agent-team/src/index.ts`](../packages/client/ui-agent-team/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-approval` | — | [`packages/client/ui-approval/src/index.ts`](../packages/client/ui-approval/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-attachment` | — | [`packages/client/ui-attachment/src/index.ts`](../packages/client/ui-attachment/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-brand-official` | — | [`packages/client/ui-brand-official/src/index.ts`](../packages/client/ui-brand-official/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-chat` | — | [`packages/client/ui-chat/src/index.ts`](../packages/client/ui-chat/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-commands` | — | [`packages/client/ui-commands/src/index.ts`](../packages/client/ui-commands/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-context-menu` | — | [`packages/client/ui-context-menu/src/index.ts`](../packages/client/ui-context-menu/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-cordis` | — | [`packages/extensions/ui-cordis/src/index.ts`](../packages/extensions/ui-cordis/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-creation-recommendations` | — | [`packages/experimental/client-ui-creation-recommendations/src/index.ts`](../packages/experimental/client-ui-creation-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-deliverables` | `connection` · `sessionQuery` · `sessionController` · `workspaceFiles` · `fs` · `sandboxPolicy` · `workspaceChanges` | [`packages/client/ui-deliverables/src/index.ts`](../packages/client/ui-deliverables/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-directory-picker-browse` | — | [`packages/client/ui-directory-picker-browse/src/index.ts`](../packages/client/ui-directory-picker-browse/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-directory-picker-native` | — | [`packages/client/ui-directory-picker-native/src/index.ts`](../packages/client/ui-directory-picker-native/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-entry-customization` | — | [`packages/client/ui-entry-customization/src/index.ts`](../packages/client/ui-entry-customization/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-file-actions` | — | [`packages/client/ui-file-actions/src/index.ts`](../packages/client/ui-file-actions/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-file-drag` | — | [`packages/client/ui-file-drag/src/index.ts`](../packages/client/ui-file-drag/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-goal` | — | [`packages/client/ui-goal/src/index.ts`](../packages/client/ui-goal/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-input-trigger` | — | [`packages/client/ui-input-trigger/src/index.ts`](../packages/client/ui-input-trigger/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-jobs` | — | [`packages/client/ui-jobs/src/index.ts`](../packages/client/ui-jobs/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-layout` | — | [`packages/client/ui-layout/src/index.ts`](../packages/client/ui-layout/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-message-feedback` | — | [`packages/client/ui-message-feedback/src/index.ts`](../packages/client/ui-message-feedback/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-model-selection` | — | [`packages/client/ui-model-selection/src/index.ts`](../packages/client/ui-model-selection/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-muse-data` | — | [`packages/client/ui-muse-data/src/index.ts`](../packages/client/ui-muse-data/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-muse-market` | — | [`packages/client/ui-muse-market/src/index.ts`](../packages/client/ui-muse-market/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-open-in-app` | — | [`packages/client/ui-open-in-app/src/index.ts`](../packages/client/ui-open-in-app/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-permission-presets` | — | [`packages/client/ui-permission-presets/src/index.ts`](../packages/client/ui-permission-presets/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plan` | — | [`packages/client/ui-plan/src/index.ts`](../packages/client/ui-plan/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plugin-market` | — | [`packages/client/ui-plugin-market/src/index.ts`](../packages/client/ui-plugin-market/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-plugin-recommendations` | — | [`packages/experimental/client-ui-plugin-recommendations/src/index.ts`](../packages/experimental/client-ui-plugin-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-reference` | — | [`packages/client/ui-reference/src/index.ts`](../packages/client/ui-reference/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-renderer` | — | [`packages/client/ui-renderer/src/index.ts`](../packages/client/ui-renderer/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-schedule` | — | [`packages/client/ui-schedule/src/index.ts`](../packages/client/ui-schedule/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-secret-mask` | — | [`packages/client/ui-secret-mask/src/index.ts`](../packages/client/ui-secret-mask/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-session` | — | [`packages/client/ui-session/src/index.ts`](../packages/client/ui-session/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-session-coordinator` | — | [`packages/client/ui-session-coordinator/src/index.ts`](../packages/client/ui-session-coordinator/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings` | — | [`packages/client/ui-settings/src/index.ts`](../packages/client/ui-settings/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-agent-loop` | — | [`packages/client/ui-settings-agent-loop/src/index.ts`](../packages/client/ui-settings-agent-loop/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-agent-notes` | — | [`packages/client/ui-settings-agent-notes/src/index.ts`](../packages/client/ui-settings-agent-notes/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-general` | — | [`packages/client/ui-settings-general/src/index.ts`](../packages/client/ui-settings-general/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-plugin-inventory` | — | [`packages/client/ui-settings-plugin-inventory/src/index.ts`](../packages/client/ui-settings-plugin-inventory/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-plugins` | — | [`packages/client/ui-settings-plugins/src/index.ts`](../packages/client/ui-settings-plugins/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-session-log` | — | [`packages/client/ui-settings-session-log/src/index.ts`](../packages/client/ui-settings-session-log/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-shell` | — | [`packages/client/ui-settings-shell/src/index.ts`](../packages/client/ui-settings-shell/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-subagent` | — | [`packages/client/ui-settings-subagent/src/index.ts`](../packages/client/ui-settings-subagent/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-settings-web-search` | — | [`packages/client/ui-settings-web-search/src/index.ts`](../packages/client/ui-settings-web-search/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-shortcuts` | — | [`packages/client/ui-shortcuts/src/index.ts`](../packages/client/ui-shortcuts/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar` | — | [`packages/client/ui-sidebar/src/index.ts`](../packages/client/ui-sidebar/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-browser` | — | [`packages/client/ui-sidebar-browser/src/index.ts`](../packages/client/ui-sidebar-browser/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-files` | — | [`packages/client/ui-sidebar-files/src/index.ts`](../packages/client/ui-sidebar-files/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-right` | — | [`packages/client/ui-sidebar-right/src/index.ts`](../packages/client/ui-sidebar-right/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-sidebar-terminal` | — | [`packages/client/ui-sidebar-terminal/src/index.ts`](../packages/client/ui-sidebar-terminal/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-skill` | — | [`packages/client/ui-skill/src/index.ts`](../packages/client/ui-skill/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-subagent` | — | [`packages/client/ui-subagent/src/index.ts`](../packages/client/ui-subagent/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-tool` | — | [`packages/client/ui-tool/src/index.ts`](../packages/client/ui-tool/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-user-questions` | — | [`packages/client/ui-user-questions/src/index.ts`](../packages/client/ui-user-questions/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-workflow-run` | — | [`packages/client/ui-workflow-run/src/index.ts`](../packages/client/ui-workflow-run/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-workspace` | — | [`packages/client/ui-workspace/src/index.ts`](../packages/client/ui-workspace/src/index.ts) |
| `@deepseek-ai/dsh-command-compact` | `commands` · `compaction` | [`packages/compaction/command-compact/src/index.ts`](../packages/compaction/command-compact/src/index.ts) |
| `@deepseek-ai/dsh-command-feedback` | `commands` | [`packages/feedback/command-feedback/src/index.ts`](../packages/feedback/command-feedback/src/index.ts) |
| `@deepseek-ai/dsh-command-goal` | `commands` · `goals` | [`packages/goal/command-goal/src/index.ts`](../packages/goal/command-goal/src/index.ts) |
| `@deepseek-ai/dsh-commands` | — | [`packages/interaction/commands/src/index.ts`](../packages/interaction/commands/src/index.ts) |
| `@deepseek-ai/dsh-compaction-image-offload` | `agents` · `sessions` | [`packages/compaction/compaction-image-offload/src/index.ts`](../packages/compaction/compaction-image-offload/src/index.ts) |
| `@deepseek-ai/dsh-computer-use` | — | [`packages/computer-use/computer-use/src/index.ts`](../packages/computer-use/computer-use/src/index.ts) |
| `@deepseek-ai/dsh-config-editor` | `loader` · `profileContext` | [`packages/boot/config-editor/src/index.ts`](../packages/boot/config-editor/src/index.ts) |
| `@deepseek-ai/dsh-cordis-client-runner` | — | [`packages/extensions/cordis-client-runner/src/index.ts`](../packages/extensions/cordis-client-runner/src/index.ts) |
| `@deepseek-ai/dsh-creation-recommendations` | `tools` · `pluginManager` · `agents` · `subagents` · `profileContext` · `skills` · `actionCards` | [`packages/experimental/creation-recommendations/src/index.ts`](../packages/experimental/creation-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-cua` | — | [`packages/experimental/cua/src/index.ts`](../packages/experimental/cua/src/index.ts) |
| `@deepseek-ai/dsh-deepseek-llm-api-extensions` | — | [`packages/llm/deepseek-llm-api-extensions/src/index.ts`](../packages/llm/deepseek-llm-api-extensions/src/index.ts) |
| `@deepseek-ai/dsh-deliverable-file-references` | `systemPrompt` | [`packages/deliverables/deliverable-file-references/src/index.ts`](../packages/deliverables/deliverable-file-references/src/index.ts) |
| `@deepseek-ai/dsh-experimental-auto-review` | `approval` · `llm` · `permissionPresets` · `sessions` · `tools` · `workingDirectory` | [`packages/experimental/auto-review/src/index.ts`](../packages/experimental/auto-review/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-claude-code-mods` | — | [`packages/experimental/client-ui-claude-code-mods/src/index.ts`](../packages/experimental/client-ui-claude-code-mods/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-stats` | — | [`packages/experimental/client-ui-stats/src/index.ts`](../packages/experimental/client-ui-stats/src/index.ts) |
| `@deepseek-ai/dsh-experimental-client-ui-voice-input` | — | [`packages/experimental/client-ui-voice-input/src/index.ts`](../packages/experimental/client-ui-voice-input/src/index.ts) |
| `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` | `computerUse` · `tools` · `systemPrompt` | [`packages/experimental/computer-use-cua-driver-native/src/index.ts`](../packages/experimental/computer-use-cua-driver-native/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-inspector` | — | [`packages/experimental/session-inspector/src/index.ts`](../packages/experimental/session-inspector/src/index.ts) |
| `@deepseek-ai/dsh-experimental-tool-worktree` | `tools` · `worktrees` | [`packages/experimental/tool-worktree/src/index.ts`](../packages/experimental/tool-worktree/src/index.ts) |
| `@deepseek-ai/dsh-fs-observation-policy` | — | [`packages/fs/fs-observation-policy/src/index.ts`](../packages/fs/fs-observation-policy/src/index.ts) |
| `@deepseek-ai/dsh-fs-ssh` | `ssh` · `sandboxPolicy` | [`packages/ssh/fs-ssh/src/index.ts`](../packages/ssh/fs-ssh/src/index.ts) |
| `@deepseek-ai/dsh-harness-dev-context` | `systemPrompt` · `sessionProjections` · `webApp` | [`packages/context/harness-dev-context/src/index.ts`](../packages/context/harness-dev-context/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker-auto` | `webServer` · `connection` · `loader` | [`packages/host/directory-picker-auto/src/index.ts`](../packages/host/directory-picker-auto/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker-native` | — | [`packages/host/directory-picker-native/src/index.ts`](../packages/host/directory-picker-native/src/index.ts) |
| `@deepseek-ai/dsh-host-plugin-inventory` | `loader` | [`packages/host/plugin-inventory/src/index.ts`](../packages/host/plugin-inventory/src/index.ts) |
| `@deepseek-ai/dsh-llm` | — | [`packages/llm/llm/src/index.ts`](../packages/llm/llm/src/index.ts) |
| `@deepseek-ai/dsh-lsp` | — | [`packages/lsp/lsp/src/index.ts`](../packages/lsp/lsp/src/index.ts) |
| `@deepseek-ai/dsh-mcp-resources` | `tools` | [`packages/mcp/mcp-resources/src/index.ts`](../packages/mcp/mcp-resources/src/index.ts) |
| `@deepseek-ai/dsh-message-quotes` | — | [`packages/session/message-quotes/src/index.ts`](../packages/session/message-quotes/src/index.ts) |
| `@deepseek-ai/dsh-otel` | — | [`packages/telemetry/otel/src/index.ts`](../packages/telemetry/otel/src/index.ts) |
| `@deepseek-ai/dsh-plugin-recommendations` | `pluginManager` · `agents` · `skills` · `actionCards` | [`packages/experimental/plugin-recommendations/src/index.ts`](../packages/experimental/plugin-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-sandbox-ssh` | `ssh` | [`packages/ssh/sandbox-ssh/src/index.ts`](../packages/ssh/sandbox-ssh/src/index.ts) |
| `@deepseek-ai/dsh-session` | — | [`packages/core/session/src/index.ts`](../packages/core/session/src/index.ts) |
| `@deepseek-ai/dsh-session-checkpoint-policy` | `llm` · `sessionPersistence` · `sessions` · `tools` | [`packages/session/session-checkpoint-policy/src/index.ts`](../packages/session/session-checkpoint-policy/src/index.ts) |
| `@deepseek-ai/dsh-session-projection` | — | [`packages/session/session-projection/src/index.ts`](../packages/session/session-projection/src/index.ts) |
| `@deepseek-ai/dsh-session-stats` | `sessionProjections` | [`packages/session/session-stats/src/index.ts`](../packages/session/session-stats/src/index.ts) |
| `@deepseek-ai/dsh-session-turn-outline` | `sessionProjections` | [`packages/session/session-turn-outline/src/index.ts`](../packages/session/session-turn-outline/src/index.ts) |
| `@deepseek-ai/dsh-settings` | `configEditor` · `profileContext` | [`packages/settings/settings/src/index.ts`](../packages/settings/settings/src/index.ts) |
| `@deepseek-ai/dsh-skill-badge` | `skills` | [`packages/experimental/skill-badge/src/index.ts`](../packages/experimental/skill-badge/src/index.ts) |
| `@deepseek-ai/dsh-storage` | — | [`packages/storage/storage/src/index.ts`](../packages/storage/storage/src/index.ts) |
| `@deepseek-ai/dsh-subprocess-local` | — | [`packages/subprocess/subprocess-local/src/index.ts`](../packages/subprocess/subprocess-local/src/index.ts) |
| `@deepseek-ai/dsh-subprocess-ssh` | `ssh` | [`packages/ssh/subprocess-ssh/src/index.ts`](../packages/ssh/subprocess-ssh/src/index.ts) |
| `@deepseek-ai/dsh-terminal` | — | [`packages/terminal/terminal/src/index.ts`](../packages/terminal/terminal/src/index.ts) |
| `@deepseek-ai/dsh-tool-call-timeout-policy` | `tools` | [`packages/guard/timeout-policy/src/index.ts`](../packages/guard/timeout-policy/src/index.ts) |
| `@deepseek-ai/dsh-tool-character-reference` | `tools` · `characterLibrary` · `settings` | [`packages/drama/tool-character-reference/src/index.ts`](../packages/drama/tool-character-reference/src/index.ts) |
| `@deepseek-ai/dsh-tool-cordis` | `tools` · `cordisInspect` | [`packages/extensions/tool-cordis/src/index.ts`](../packages/extensions/tool-cordis/src/index.ts) |
| `@deepseek-ai/dsh-tool-executor-native` | `tools` | [`packages/core/tool-executor-native/src/index.ts`](../packages/core/tool-executor-native/src/index.ts) |
| `@deepseek-ai/dsh-tool-schedule` | `tools` · `systemPrompt` | [`packages/schedule/tool-schedule/src/index.ts`](../packages/schedule/tool-schedule/src/index.ts) |
| `@deepseek-ai/dsh-tool-working-directory` | `tools` · `workingDirectory` | [`packages/session/tool-working-directory/src/index.ts`](../packages/session/tool-working-directory/src/index.ts) |
| `@deepseek-ai/dsh-tools` | `systemPrompt` | [`packages/core/tools/src/index.ts`](../packages/core/tools/src/index.ts) |
| `@deepseek-ai/dsh-user-questions` | — | [`packages/interaction/user-questions/src/index.ts`](../packages/interaction/user-questions/src/index.ts) |
| `@deepseek-ai/dsh-webhook` | `agents` · `agentDefaultModel` · `agentPresets` · `permissionPresets` · `sessionTitle` · `workspaceRegistry` | [`packages/experimental/webhook/src/index.ts`](../packages/experimental/webhook/src/index.ts) |
| `@deepseek-ai/dsh-workspace` | `storageDomain` · `sessionPersistence` | [`packages/workspace/workspace/src/index.ts`](../packages/workspace/workspace/src/index.ts) |
<!-- END GENERATED config-catalog:no-config -->

## Seam 包（不可直接加载）

抽象服务类——部署时应改为加载具体的实现包（参见[能力 seam](../.agents/notes/implemented/architecture/2026-06-13-capability-seams.zh.md)）。

<!-- BEGIN GENERATED config-catalog:seam -->
| `package` | `class` | `inject` | `source` |
| --- | --- | --- | --- |
| `@deepseek-ai/dsh-attachment` | `AttachmentStore` | — | [`packages/attachment/attachment/src/index.ts`](../packages/attachment/attachment/src/index.ts) |
| `@deepseek-ai/dsh-compaction` | `CompactionEngine` | — | [`packages/compaction/compaction/src/index.ts`](../packages/compaction/compaction/src/index.ts) |
| `@deepseek-ai/dsh-credentials` | `CredentialProvider` | — | [`packages/credentials/credentials/src/index.ts`](../packages/credentials/credentials/src/index.ts) |
| `@deepseek-ai/dsh-file-reference` | `FileReferenceService` | — | [`packages/context/file-reference/src/index.ts`](../packages/context/file-reference/src/index.ts) |
| `@deepseek-ai/dsh-fs` | `FileSystem` | — | [`packages/fs/fs/src/index.ts`](../packages/fs/fs/src/index.ts) |
| `@deepseek-ai/dsh-host-directory-picker` | `DirectoryPicker` | — | [`packages/host/directory-picker/src/index.ts`](../packages/host/directory-picker/src/index.ts) |
| `@deepseek-ai/dsh-jobs` | `JobRegistry` | — | [`packages/jobs/jobs/src/index.ts`](../packages/jobs/jobs/src/index.ts) |
| `@deepseek-ai/dsh-ptc-runtime` | `PtcRuntime` | — | [`packages/ptc-runtime/ptc-runtime/src/index.ts`](../packages/ptc-runtime/ptc-runtime/src/index.ts) |
| `@deepseek-ai/dsh-sandbox` | `SandboxProvider` | — | [`packages/sandbox/sandbox/src/index.ts`](../packages/sandbox/sandbox/src/index.ts) |
| `@deepseek-ai/dsh-session-persistence` | `SessionPersistence` | — | [`packages/session/session-persistence/src/index.ts`](../packages/session/session-persistence/src/index.ts) |
| `@deepseek-ai/dsh-session-query` | `SessionQueryEngine` | — | [`packages/session-query/session-query/src/index.ts`](../packages/session-query/session-query/src/index.ts) |
| `@deepseek-ai/dsh-shell` | `ShellExecutor` | — | [`packages/shell/shell/src/index.ts`](../packages/shell/shell/src/index.ts) |
| `@deepseek-ai/dsh-spill` | `SpillStore` | — | [`packages/spill/spill/src/index.ts`](../packages/spill/spill/src/index.ts) |
| `@deepseek-ai/dsh-subprocess` | `SubprocessRuntime` | — | [`packages/subprocess/subprocess/src/index.ts`](../packages/subprocess/subprocess/src/index.ts) |
| `@deepseek-ai/dsh-workflow` | `WorkflowEngine` | — | [`packages/workflow/workflow/src/index.ts`](../packages/workflow/workflow/src/index.ts) |
<!-- END GENERATED config-catalog:seam -->

## 库包（无插件入口）

由其他包作为库导入；`cordis.yml` 无法加载它们。

<!-- BEGIN GENERATED config-catalog:library -->
| `package` | `inject` | `source` |
| --- | --- | --- |
| `@deepseek-ai/dsh-agent-loop-testkit` | — | [`packages/test-support/agent-loop-testkit/src/index.ts`](../packages/test-support/agent-loop-testkit/src/index.ts) |
| `@deepseek-ai/dsh-anonymous-user-id` | — | [`packages/identity/anonymous-user-id/src/index.ts`](../packages/identity/anonymous-user-id/src/index.ts) |
| `@deepseek-ai/dsh-app-boot` | — | [`packages/boot/app-boot/src/index.ts`](../packages/boot/app-boot/src/index.ts) |
| `@deepseek-ai/dsh-atomic-write` | — | [`packages/util/atomic-write/src/index.ts`](../packages/util/atomic-write/src/index.ts) |
| `@deepseek-ai/dsh-base` | — | [`packages/bundle/base/src/index.ts`](../packages/bundle/base/src/index.ts) |
| `@deepseek-ai/dsh-bgm-license-info` | — | [`packages/drama/bgm-license-info/src/index.ts`](../packages/drama/bgm-license-info/src/index.ts) |
| `@deepseek-ai/dsh-brand` | — | [`packages/util/brand/src/index.ts`](../packages/util/brand/src/index.ts) |
| `@deepseek-ai/dsh-character-asset-catalog` | — | [`packages/drama/character-asset-catalog/src/index.ts`](../packages/drama/character-asset-catalog/src/index.ts) |
| `@deepseek-ai/dsh-character-library` | — | [`packages/drama/character-library/src/index.ts`](../packages/drama/character-library/src/index.ts) |
| `@deepseek-ai/dsh-chunked-list` | — | [`packages/util/chunked-list/src/index.ts`](../packages/util/chunked-list/src/index.ts) |
| `@deepseek-ai/dsh-client-store` | — | [`packages/client/store/src/index.ts`](../packages/client/store/src/index.ts) |
| `@deepseek-ai/dsh-client-test-runtime` | — | [`packages/test-support/client-runtime/src/index.ts`](../packages/test-support/client-runtime/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-dockkit` | — | [`packages/client/ui-dockkit/src/index.ts`](../packages/client/ui-dockkit/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-primitives` | — | [`packages/client/ui-primitives/src/index.ts`](../packages/client/ui-primitives/src/index.ts) |
| `@deepseek-ai/dsh-client-ui-slots` | — | [`packages/client/ui-slots/src/index.ts`](../packages/client/ui-slots/src/index.ts) |
| `@deepseek-ai/dsh-client-web` | — | [`packages/client/web/src/index.ts`](../packages/client/web/src/index.ts) |
| `@deepseek-ai/dsh-cmdline` | — | [`packages/boot/cmdline/src/index.ts`](../packages/boot/cmdline/src/index.ts) |
| `@deepseek-ai/dsh-cua-bundle` | — | [`packages/experimental/cua-bundle/src/index.ts`](../packages/experimental/cua-bundle/src/index.ts) |
| `@deepseek-ai/dsh-deque` | — | [`packages/util/deque/src/index.ts`](../packages/util/deque/src/index.ts) |
| `@deepseek-ai/dsh-error` | — | [`packages/util/error/src/index.ts`](../packages/util/error/src/index.ts) |
| `@deepseek-ai/dsh-experimental-badge-skill-bundle` | — | [`packages/experimental/badge-skill-bundle/src/index.ts`](../packages/experimental/badge-skill-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-browser-use-runtime` | — | [`packages/experimental/browser-use-runtime/src/index.ts`](../packages/experimental/browser-use-runtime/src/index.ts) |
| `@deepseek-ai/dsh-experimental-cot-translation-bundle` | — | [`packages/experimental/cot-translation-bundle/src/index.ts`](../packages/experimental/cot-translation-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-forge-bundle` | — | [`packages/experimental/forge-bundle/src/index.ts`](../packages/experimental/forge-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-inspector-profile` | — | [`packages/experimental/inspector-profile/src/index.ts`](../packages/experimental/inspector-profile/src/index.ts) |
| `@deepseek-ai/dsh-experimental-liveshare` | — | [`packages/experimental/liveshare/src/index.ts`](../packages/experimental/liveshare/src/index.ts) |
| `@deepseek-ai/dsh-experimental-liveshare-protocol` | — | [`packages/experimental/liveshare-protocol/src/index.ts`](../packages/experimental/liveshare-protocol/src/index.ts) |
| `@deepseek-ai/dsh-experimental-plugin-market-bundle` | — | [`packages/experimental/plugin-market-bundle/src/index.ts`](../packages/experimental/plugin-market-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-ralph-bundle` | — | [`packages/experimental/ralph-bundle/src/index.ts`](../packages/experimental/ralph-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-search` | — | [`packages/experimental/session-search/src/index.ts`](../packages/experimental/session-search/src/index.ts) |
| `@deepseek-ai/dsh-experimental-session-titles-bundle` | — | [`packages/experimental/session-titles-bundle/src/index.ts`](../packages/experimental/session-titles-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-terminal-bundle` | — | [`packages/experimental/terminal-bundle/src/index.ts`](../packages/experimental/terminal-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-voice-input-bundle` | — | [`packages/experimental/voice-input-bundle/src/index.ts`](../packages/experimental/voice-input-bundle/src/index.ts) |
| `@deepseek-ai/dsh-experimental-webworker-packer` | — | [`packages/experimental/webworker-packer/src/index.ts`](../packages/experimental/webworker-packer/src/index.ts) |
| `@deepseek-ai/dsh-experimental-webworker-runtime` | — | [`packages/experimental/webworker-runtime/src/index.ts`](../packages/experimental/webworker-runtime/src/index.ts) |
| `@deepseek-ai/dsh-fs-patch` | — | [`packages/fs/fs-patch/src/index.ts`](../packages/fs/fs-patch/src/index.ts) |
| `@deepseek-ai/dsh-home-paths` | — | [`packages/util/home-paths/src/index.ts`](../packages/util/home-paths/src/index.ts) |
| `@deepseek-ai/dsh-hook-protocol` | — | [`packages/experimental/hook-protocol/src/index.ts`](../packages/experimental/hook-protocol/src/index.ts) |
| `@deepseek-ai/dsh-http-proxy` | — | [`packages/util/http-proxy/src/index.ts`](../packages/util/http-proxy/src/index.ts) |
| `@deepseek-ai/dsh-jubian` | — | [`packages/jubian/jubian/src/index.ts`](../packages/jubian/jubian/src/index.ts) |
| `@deepseek-ai/dsh-jubian-api` | — | [`packages/jubian/jubian-api/src/index.ts`](../packages/jubian/jubian-api/src/index.ts) |
| `@deepseek-ai/dsh-launch-environment` | — | [`packages/util/launch-environment/src/index.ts`](../packages/util/launch-environment/src/index.ts) |
| `@deepseek-ai/dsh-lazy-require` | — | [`packages/util/lazy-require/src/index.ts`](../packages/util/lazy-require/src/index.ts) |
| `@deepseek-ai/dsh-llm-deepseek` | — | [`packages/llm/llm-deepseek/src/index.ts`](../packages/llm/llm-deepseek/src/index.ts) |
| `@deepseek-ai/dsh-llm-mock-server` | — | [`packages/test-support/llm-mock-server/src/index.ts`](../packages/test-support/llm-mock-server/src/index.ts) |
| `@deepseek-ai/dsh-loader-smoke` | — | [`packages/test-support/loader-smoke/src/index.ts`](../packages/test-support/loader-smoke/src/index.ts) |
| `@deepseek-ai/dsh-muse-connector-token-mask` | — | [`packages/host/muse-connector-token-mask/src/index.ts`](../packages/host/muse-connector-token-mask/src/index.ts) |
| `@deepseek-ai/dsh-muse-video-ui` | — | [`packages/bundle/muse-video-ui/src/index.ts`](../packages/bundle/muse-video-ui/src/index.ts) |
| `@deepseek-ai/dsh-native-command` | — | [`packages/util/native-command/src/index.ts`](../packages/util/native-command/src/index.ts) |
| `@deepseek-ai/dsh-official-bundles` | — | [`packages/util/official-bundles/src/index.ts`](../packages/util/official-bundles/src/index.ts) |
| `@deepseek-ai/dsh-output-retention` | — | [`packages/util/output-retention/src/index.ts`](../packages/util/output-retention/src/index.ts) |
| `@deepseek-ai/dsh-package-manifest` | — | [`packages/util/package-manifest/src/index.ts`](../packages/util/package-manifest/src/index.ts) |
| `@deepseek-ai/dsh-personalized-recommendations` | — | [`packages/experimental/personalized-recommendations/src/index.ts`](../packages/experimental/personalized-recommendations/src/index.ts) |
| `@deepseek-ai/dsh-plugin-detail` | — | [`packages/util/plugin-detail/src/index.ts`](../packages/util/plugin-detail/src/index.ts) |
| `@deepseek-ai/dsh-plugin-market-index` | — | [`packages/util/plugin-market-index/src/index.ts`](../packages/util/plugin-market-index/src/index.ts) |
| `@deepseek-ai/dsh-remote-mock` | — | [`packages/test-support/remote-mock/src/index.ts`](../packages/test-support/remote-mock/src/index.ts) |
| `@deepseek-ai/dsh-sandbox-windows-acl` | — | [`packages/sandbox/sandbox-windows-acl/src/index.ts`](../packages/sandbox/sandbox-windows-acl/src/index.ts) |
| `@deepseek-ai/dsh-scope` | — | [`packages/core/scope/src/index.ts`](../packages/core/scope/src/index.ts) |
| `@deepseek-ai/dsh-sdk-client` | — | [`packages/sdk/client/src/index.ts`](../packages/sdk/client/src/index.ts) |
| `@deepseek-ai/dsh-sdk-minimal` | — | [`packages/bundle/sdk-minimal/src/index.ts`](../packages/bundle/sdk-minimal/src/index.ts) |
| `@deepseek-ai/dsh-sdk-protocol` | — | [`packages/sdk/protocol/src/index.ts`](../packages/sdk/protocol/src/index.ts) |
| `@deepseek-ai/dsh-session-format` | — | [`packages/session/session-format/src/index.ts`](../packages/session/session-format/src/index.ts) |
| `@deepseek-ai/dsh-session-format-catalog` | — | [`packages/session/session-format-catalog/src/index.ts`](../packages/session/session-format-catalog/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v0-to-v1` | — | [`packages/session/session-format-v0-to-v1/src/index.ts`](../packages/session/session-format-v0-to-v1/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v1-to-v2` | — | [`packages/session/session-format-v1-to-v2/src/index.ts`](../packages/session/session-format-v1-to-v2/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v2-to-v3` | — | [`packages/session/session-format-v2-to-v3/src/index.ts`](../packages/session/session-format-v2-to-v3/src/index.ts) |
| `@deepseek-ai/dsh-session-format-v3-to-v4` | — | [`packages/session/session-format-v3-to-v4/src/index.ts`](../packages/session/session-format-v3-to-v4/src/index.ts) |
| `@deepseek-ai/dsh-session-snapshot` | — | [`packages/test-support/session-snapshot/src/index.ts`](../packages/test-support/session-snapshot/src/index.ts) |
| `@deepseek-ai/dsh-session-telemetry` | — | [`packages/session/session-telemetry/src/index.ts`](../packages/session/session-telemetry/src/index.ts) |
| `@deepseek-ai/dsh-session-title-llm` | — | [`packages/session/session-title-llm/src/index.ts`](../packages/session/session-title-llm/src/index.ts) |
| `@deepseek-ai/dsh-session-workspace` | — | [`packages/util/session-workspace/src/index.ts`](../packages/util/session-workspace/src/index.ts) |
| `@deepseek-ai/dsh-ssh-helper-runtime` | — | [`packages/ssh/ssh-helper-runtime/src/index.ts`](../packages/ssh/ssh-helper-runtime/src/index.ts) |
| `@deepseek-ai/dsh-timeout` | — | [`packages/util/timeout/src/index.ts`](../packages/util/timeout/src/index.ts) |
| `@deepseek-ai/dsh-tool-testkit` | — | [`packages/test-support/tool-testkit/src/index.ts`](../packages/test-support/tool-testkit/src/index.ts) |
| `@deepseek-ai/dsh-typert-generator` | — | [`packages/typert/generator/src/index.ts`](../packages/typert/generator/src/index.ts) |
| `@deepseek-ai/dsh-typert-protocol` | — | [`packages/typert/protocol/src/index.ts`](../packages/typert/protocol/src/index.ts) |
| `@deepseek-ai/dsh-typert-registry` | — | [`packages/typert/registry/src/index.ts`](../packages/typert/registry/src/index.ts) |
| `@deepseek-ai/dsh-util-code-language` | — | [`packages/util/code-language/src/index.ts`](../packages/util/code-language/src/index.ts) |
| `@deepseek-ai/dsh-util-crypto` | — | [`packages/util/crypto/src/index.ts`](../packages/util/crypto/src/index.ts) |
| `@deepseek-ai/dsh-util-file-drag` | — | [`packages/util/file-drag/src/index.ts`](../packages/util/file-drag/src/index.ts) |
| `@deepseek-ai/dsh-util-ripgrep` | — | [`packages/util/ripgrep/src/index.ts`](../packages/util/ripgrep/src/index.ts) |
| `@deepseek-ai/dsh-util-time` | — | [`packages/util/time/src/index.ts`](../packages/util/time/src/index.ts) |
| `@deepseek-ai/dsh-util-values` | — | [`packages/util/values/src/index.ts`](../packages/util/values/src/index.ts) |
| `@deepseek-ai/dsh-util-workspace-path` | — | [`packages/util/workspace-path/src/index.ts`](../packages/util/workspace-path/src/index.ts) |
| `@deepseek-ai/dsh-win32-process` | — | [`packages/subprocess/win32-process/src/index.ts`](../packages/subprocess/win32-process/src/index.ts) |
<!-- END GENERATED config-catalog:library -->
