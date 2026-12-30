/**
 * Generate `docs/tool-catalog.md` from schemas collected by booting each tool
 * plugin. Runtime registration is the source of truth for computed schemas;
 * the manifest is checked against every on-disk `tool-*` package. `--check`
 * verifies the committed artifact. The original decision is recorded in
 * `.agents/notes/archived/process/2026-07-02-tool-schema-catalog.md`.
 */

import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import LocalCredentialProvider from '@deepseek-ai/dsh-credentials-local'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type OfficeKit from '@deepseek-ai/dsh-office-kit'
import { createScope } from '@deepseek-ai/dsh-scope'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SqliteSessionQueryEngine from '@deepseek-ai/dsh-session-query-sqlite'
import GoalService from '@deepseek-ai/dsh-goal'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { NativeToolExecutor } from '@deepseek-ai/dsh-tool-executor-native'
import { PtcExecutor } from '@deepseek-ai/dsh-tool-executor-ptc'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import LocalBashExecutor from '@deepseek-ai/dsh-bash-local'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import { PwshLocalExecutor } from '@deepseek-ai/dsh-pwsh-local'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as ToolWorkingDirectory from '@deepseek-ai/dsh-tool-working-directory'
import * as ToolWorktree from '@deepseek-ai/dsh-experimental-tool-worktree'
import { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { ImageAttachmentLimits, ImageAttachmentRef, SaveImageAttachment, StoredImageAttachment } from '@deepseek-ai/dsh-attachment'
import UserQuestionService from '@deepseek-ai/dsh-user-questions'
import PlanModeController from '@deepseek-ai/dsh-plan-mode'
import WebRuntime from '@deepseek-ai/dsh-web'
import * as WebDeepSeekApi from '@deepseek-ai/dsh-web-deepseek-api'
import * as WebFetchLocal from '@deepseek-ai/dsh-web-fetch-http'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent'
import * as ToolSubagentControl from '@deepseek-ai/dsh-tool-subagent-control'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import ActionCards from '@deepseek-ai/dsh-action-cards'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import * as SkillFileSystem from '@deepseek-ai/dsh-skill-filesystem'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolAskUser from '@deepseek-ai/dsh-tool-ask-user'
import * as ToolBash from '@deepseek-ai/dsh-tool-bash'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as ToolBashPersistent from '@deepseek-ai/dsh-tool-bash-persistent'
import * as ToolPwshPersistent from '@deepseek-ai/dsh-tool-pwsh-persistent'
import CordisHostRunner from '@deepseek-ai/dsh-cordis-host-runner'
import * as ToolCordis from '@deepseek-ai/dsh-tool-cordis'
import * as ToolPresent from '@deepseek-ai/dsh-tool-present'
import * as ToolOffice from '@deepseek-ai/dsh-tool-office'
import * as ToolFs from '@deepseek-ai/dsh-tool-fs'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'
import * as ToolStrReplaceEditor from '@deepseek-ai/dsh-tool-str-replace-editor'
import TerminalSessionService from '@deepseek-ai/dsh-terminal'
import * as ToolPty from '@deepseek-ai/dsh-tool-terminal'
import * as TerminalPanel from '@deepseek-ai/dsh-terminal-panel'
import * as ToolGoal from '@deepseek-ai/dsh-tool-goal'
import * as ToolSchedule from '@deepseek-ai/dsh-tool-schedule'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import Lsp from '@deepseek-ai/dsh-lsp'
import * as ToolLsp from '@deepseek-ai/dsh-tool-lsp'
import * as ToolSkill from '@deepseek-ai/dsh-tool-skill'
import * as ToolDiscovery from '@deepseek-ai/dsh-tool-discovery'
import * as ToolSessionQuery from '@deepseek-ai/dsh-tool-session-query'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import BrowserUseRegistry from '@deepseek-ai/dsh-browser-use'
import * as StagehandBrowserTools from '@deepseek-ai/dsh-experimental-browser-use-stagehand-native'
import TeamService from '@deepseek-ai/dsh-agent-team'
import * as ToolTeam from '@deepseek-ai/dsh-tool-agent-team'
import * as ToolTodo from '@deepseek-ai/dsh-tool-todo'
import type PluginManager from '@deepseek-ai/dsh-plugin-manager'
import * as PluginManagerTools from '@deepseek-ai/dsh-plugin-manager/tools'
import type PluginMarket from '@deepseek-ai/dsh-plugin-market'
import * as PluginMarketTools from '@deepseek-ai/dsh-plugin-market/tools'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as ToolJubian from '@deepseek-ai/dsh-tool-jubian'
import { registerOfficialTool } from '../packages/jubian/tool-jubian/src/official.ts'
import { resolveVideoRecovery } from '../packages/jubian/tool-jubian/src/video-recovery-config.ts'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import * as ToolAudioTranscribe from '@deepseek-ai/dsh-tool-audio-transcribe'
import * as ToolDramaTosUpload from '@deepseek-ai/dsh-tool-drama-tos-upload'
import * as ToolHitQueue from '@deepseek-ai/dsh-tool-hit-queue'
import * as ScreenplayProject from '@deepseek-ai/dsh-screenplay-project'
import * as ToolVideoInspect from '@deepseek-ai/dsh-tool-video-inspect'
import { Config as MuseAccountConfig, mountMuseFeedbackTools, type MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import { mountMuseAssetManifest } from '../packages/host/muse-account/src/asset-card.ts'
import { MuseConsoleClient } from '../packages/host/muse-account/src/console.ts'
import { mountMuseConsoleTools } from '../packages/host/muse-account/src/console-tools.ts'
import { mountMuseKnowledgeTool } from '../packages/host/muse-account/src/knowledge-tool.ts'
import { mountMuseScriptFetch } from '../packages/host/muse-account/src/script-fetch.ts'
import { mountMuseScriptHandIn } from '../packages/host/muse-account/src/script-hand-in.ts'
import { mountMuseDouyinTools } from '../packages/host/muse-account/src/douyin-tools.ts'
import { mountMuseDataTools } from '../packages/host/muse-account/src/data-tools.ts'
import { mountMuseNovelTool, NOVEL_WAIT } from '../packages/host/muse-account/src/novel-tools.ts'
import { mountMuseConnectorTools } from '../packages/host/muse-account/src/connector-tools.ts'
import { mountMuseConnectorTokenTool } from '../packages/host/muse-account/src/connector-token-tool.ts'
import { mountMuseShellUploadTool } from '../packages/host/muse-account/src/shell-upload.ts'
import * as ToolShotScript from '@deepseek-ai/dsh-tool-shot-script'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import SettingsForms from '@deepseek-ai/dsh-settings'
import * as ToolBgmCompose from '@deepseek-ai/dsh-tool-bgm-compose'
import * as PerceptionBgm from '@deepseek-ai/dsh-perception-bgm'
import * as ToolEpisodeRender from '@deepseek-ai/dsh-tool-episode-render'
import * as ToolEpisodeSubtitles from '@deepseek-ai/dsh-tool-episode-subtitles'
import * as ToolDramaAssets from '@deepseek-ai/dsh-tool-drama-assets'
import * as ToolCharacterReference from '@deepseek-ai/dsh-tool-character-reference'

import type CharacterLibrary from '@deepseek-ai/dsh-character-library'
import McpResources from '@deepseek-ai/dsh-mcp-resources'
import * as ToolSubagent from '@deepseek-ai/dsh-tool-subagent'
import * as ToolSubagentOar from '@deepseek-ai/dsh-experimental-tool-subagent-oar'
import * as ToolWeb from '@deepseek-ai/dsh-tool-web'
import WorkflowEngine from '@deepseek-ai/dsh-workflow'
import type { WorkflowRun, WorkflowStartRequest } from '@deepseek-ai/dsh-workflow'
import * as ToolRalph from '@deepseek-ai/dsh-tool-ralph'
import * as ToolWorkflow from '@deepseek-ai/dsh-tool-workflow'
import * as ToolWorkspaceDependencies from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { githubSlug } from './verify-md-links.ts'

/** Attachment seam marker that makes the attachments-conditional `read_image` schema harvestable. */
class CatalogAttachmentStore extends AttachmentStore {
  readonly imageLimits: ImageAttachmentLimits = Object.freeze({
    maxImageBytes: 1,
    maxImagesPerMessage: 1,
    maxMessageImageBytes: 1,
    maxImagePixels: 1,
    maxImageDimension: 1,
    mediaTypes: Object.freeze(['image/png'] as const),
  })

  override validateImage(_input: SaveImageAttachment): Promise<void> {
    return Promise.reject(new Error('gen-tool-catalog: attachment validation is unreachable during schema harvest'))
  }

  override saveImage(_input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    return Promise.reject(new Error('gen-tool-catalog: attachment writes are unreachable during schema harvest'))
  }

  override readImage(_ref: ImageAttachmentRef): Promise<StoredImageAttachment> {
    return Promise.reject(new Error('gen-tool-catalog: attachment reads are unreachable during schema harvest'))
  }
}

const root = resolve(import.meta.dirname, '..')
const OUT = 'docs/tool-catalog.md'

/** Workflow tools expose their schemas without executing a program. */
class CatalogWorkflowEngine extends WorkflowEngine {
  start(_request: WorkflowStartRequest): WorkflowRun {
    throw new Error('gen-tool-catalog: workflow execution is unavailable during schema harvest')
  }
}

/** Settings tools expose schemas without accessing a profile document during collection. */
class CatalogSettingsForms extends SettingsForms {
  static override inject: string[] = []

  override configure(_presentation: { auto?: boolean }, _owner?: Fiber): () => void {
    return () => {}
  }
}

/** Mount isolated profile metadata and Settings for schema-only collection. */
async function mountCatalogSettings(ctx: Context, scope: string): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), `dsh-tool-catalog-${scope}-`))
  ctx.effect(() => () => { rmSync(home, { recursive: true, force: true }) })
  await ctx.plugin(Loader)
  ctx.provide('profileContext', {
    name: 'catalog', startedBundles: [], dir: home, patchPath: join(home, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'), cwd: home, home, overlays: [], telemetryDisabledEnv: undefined,
  })
  await ctx.plugin(CatalogSettingsForms)
}

/** Schema collection needs the persistence service but must never access stored Sessions. */
class CatalogSessionPersistence extends SessionPersistence {
  create = unavailableCatalogPersistence
  open = unavailableCatalogPersistence
  flush = unavailableCatalogPersistence
  stat = unavailableCatalogPersistence
  list = unavailableCatalogPersistence
}

/** Storage operations are unreachable during schema collection. */
function unavailableCatalogPersistence(): never {
  throw new Error('gen-tool-catalog: persistence access is unavailable during schema harvest')
}

/**
 * Register the descriptor needed to mount schema-producing consumers. Declares
 * the full capability set of the shipped in-process providers so consumers
 * mount under their shipped defaults (tool-subagent's default numeric maxDepth
 * requires `depthLimit`).
 */
function registerCatalogSubagentProvider(ctx: Context, name: string): void {
  const provider: SubagentProvider = {
    name,
    capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
    inheritsParentContext: false,
    start: () => Promise.reject(new Error('tool-catalog provider cannot start a child')),
    // Declared so consumers configured for continuable background mode mount.
    prepareContinuable: () => Promise.reject(new Error('tool-catalog provider cannot prepare a child')),
  }
  ctx.subagents.registerProvider(provider)
}

/** Minted child-scope keys for packages whose tools are never global. */
const catalogChildScopes = new WeakMap<Context, Agent>()

/**
 * Tool package plus its hand-maintained boot recipe. The caller mounts the
 * prompt, directory services, and registry; each recipe supplies only package-specific seams and
 * config, while `dir` participates in the completeness check.
 */
export interface ToolPackage {
  /** The npm package name, used as the catalog section heading. */
  pkg: string
  /** The `packages/<group>/<dir>` leaf name — matched by the completeness guard. */
  dir: string
  /**
   * Repo-relative implementation source linked per harvested tool. Packages
   * whose tools share one plugin may use a string; split plugins map each tool
   * name to its own source.
   */
  source: string | Readonly<Record<string, string>>
  /** Services or owning runtimes the package requires at execution time. */
  requires: string[]
  /** Session events or other visible state the tools write or affect. */
  writes: string[]
  /** Additional model-visible names shipped by example/app config. */
  shippedNames?: string[]
  /** Plug the injected seams + the tool plugin onto a context that already
   * carries `systemPrompt` + `tools`. */
  mount: (ctx: Context) => Promise<void>
  /** Agent-like scope key whose tool view is catalogued instead of the global view. */
  scope?: (ctx: Context) => Agent
  /** Select the program transport when harvesting the PTC package. */
  executor?: 'ptc'
  /**
   * A deployment note rendered after the package's tools, for a fact that
   * booting the package alone cannot show. The registered tool NAME can be a
   * load-time config (`tool-subagent`'s `toolName`), so one package may appear
   * under several names across deployments — the boot yields the package
   * DEFAULT, and this note records the shipped alternatives the model sees.
   */
  note?: string
}

/**
 * The boot manifest: every shipped tool package (a `tool-*` leaf under
 * `packages/`). Ordered by package name (the render order); the completeness
 * guard proves it is exhaustive against the on-disk glob.
 */
const TOOL_PACKAGES: ToolPackage[] = [
  {
    pkg: '@deepseek-ai/dsh-muse-account',
    dir: 'muse-account',
    source: {
      muse_asset_manifest: 'packages/host/muse-account/src/asset-card.ts',
      muse_asset_generate: 'packages/host/muse-account/src/asset-card.ts',
      muse_console_read: 'packages/host/muse-account/src/console-tools.ts',
      muse_console_change: 'packages/host/muse-account/src/console-tools.ts',
      muse_kb: 'packages/host/muse-account/src/knowledge-tool.ts',
      muse_script_fetch: 'packages/host/muse-account/src/script-fetch.ts',
      muse_script_hand_in: 'packages/host/muse-account/src/script-hand-in.ts',
      muse_feedback_download: 'packages/host/muse-account/src/feedback-tools.ts',
      muse_feedback_submit: 'packages/host/muse-account/src/feedback-tools.ts',
      muse_feedback_status: 'packages/host/muse-account/src/feedback-tools.ts',
      douyin_download: 'packages/host/muse-account/src/douyin-tools.ts',
      data_station_rank: 'packages/host/muse-account/src/data-tools.ts',
      data_station_search: 'packages/host/muse-account/src/data-tools.ts',
      data_station_requeue: 'packages/host/muse-account/src/data-tools.ts',
      data_station_douyin_curve: 'packages/host/muse-account/src/data-tools.ts',
      data_station_douyin_clips: 'packages/host/muse-account/src/data-tools.ts',
      data_station_adx_board: 'packages/host/muse-account/src/data-tools.ts',
      data_station_novel: 'packages/host/muse-account/src/novel-tools.ts',
      drama_spend_query: 'packages/host/muse-account/src/connector-tools.ts',
      drama_script_search: 'packages/host/muse-account/src/connector-tools.ts',
      drama_script_download: 'packages/host/muse-account/src/connector-tools.ts',
      drama_shell_upload: 'packages/host/muse-account/src/shell-upload.ts',
      muse_connector_token: 'packages/host/muse-account/src/connector-token-tool.ts',
    },
    requires: [
      'ctx.tools', 'signed-in Muse account for remote calls', 'ctx.sessionController for the current desktop turn',
      'account permissions for console and knowledge tools',
      'writable workspace for downloads, exports and image files', 'account data station for Douyin and data_station tools',
      'gateway credentials for the drama connectors', 'ctx.approval for drama_shell_upload, final script submissions and sensitive console changes',
      'owner verification for the optional muse_connector_token workflow',
    ],
    writes: [
      'tool/call', 'tool/result', 'submitted feedback and downloaded attachments', 'approved console changes and records exports',
      'script downloads and submitted versions', 'assets/asset-card.json and generated images', 'paid image jobs and linked project selections',
      'Douyin downloads and data-station transcription queue entries', 'original-novel downloads, 原小说书架 rows and local 原著/ files',
      '剧壳 dramas, files and .剧壳上传.json upload record',
      'optional connector saves only — saved credentials and muse-account/connector-token-masked',
    ],
    async mount(ctx) {
      // Schema harvest renders the plugin's default waiting bounds and never contacts the station.
      const defaults = MuseAccountConfig({ baseUrl: 'https://muse.invalid' })
      mountMuseFeedbackTools(ctx, {
        submit: () => Promise.reject(new Error('Catalog collection cannot submit feedback')),
        get: () => Promise.reject(new Error('Catalog collection cannot query feedback')),
        download: () => Promise.reject(new Error('Catalog collection cannot download feedback attachments')),
      }, { timeoutMs: defaults.requestTimeoutMs, graceMs: defaults.mediaCommandGraceMs })
      mountMuseDouyinTools(ctx, { run: () => Promise.reject(new Error('Catalog collection cannot reach the data station')) },
        { maxWaitSeconds: defaults.douyinMaxWaitSeconds, pollIntervalMs: defaults.douyinPollIntervalMs })
      const offline = () => Promise.reject(new Error('Catalog collection cannot reach the data station'))
      mountMuseDataTools(ctx, {
        works: offline, rush: offline, douyinCurve: offline, douyinClips: offline, saveAudience: offline, rankOptions: offline,
        rankBoard: offline, catalog: offline, douyinGain: offline, douyinCollection: offline, adxBoard: offline,
      }, { pageSize: defaults.dataSearchPageSize, now: () => new Date(0) })
      mountMuseNovelTool(ctx,
        { novel: offline, fetchNovel: offline, novelJob: offline, novelText: offline, novelChapters: offline, shelveNovel: offline,
          work: offline }, NOVEL_WAIT)
      const gateway = () => Promise.reject(new Error('Catalog collection cannot reach the Muse gateway'))
      const account = new MuseConsoleClient({ baseUrl: defaults.baseUrl, sessionFile: '/unused',
        consolePath: defaults.adminConsolePath, requestTimeoutMs: defaults.adminRequestTimeoutMs, fetcher: gateway })
      ctx.effect(() => () => { account.dispose() }, 'muse-account: release catalog console client')
      mountMuseConsoleTools(ctx, account)
      mountMuseKnowledgeTool(ctx, account)
      mountMuseScriptFetch(ctx, account)
      mountMuseScriptHandIn(ctx, account, { roots: defaults.scriptHandInRoots })
      mountMuseAssetManifest(ctx, {
        quote: gateway, submit: gateway, approve: gateway, send: gateway, job: gateway, saveInto: gateway,
        maxItems: defaults.generationMaxItems,
      }, {
        pollMs: defaults.generationPollMs, followMs: defaults.assetCardFollowMs,
        batches: { redos: defaults.assetRedoLimit, notify: gateway },
      })
      mountMuseConnectorTools(ctx, { query: gateway }, { shellSearch: gateway, shellScripts: gateway, shellFileUrl: gateway },
        { scriptDirectory: defaults.connectorScriptDirectory, maxScriptBytes: defaults.connectorMaxScriptBytes,
          maxScriptFiles: defaults.connectorMaxScriptFiles, downloadTimeoutMs: defaults.connectorDownloadTimeoutMs })
      mountMuseShellUploadTool(ctx, { shellMe: gateway, shellCreate: gateway, shellCreateStatus: gateway, shellSearch: gateway,
        shellDrama: gateway, shellFiles: gateway, shellPresign: gateway, shellRegister: gateway, shellInstant: gateway,
        shellMultipartInit: gateway, shellMultipartComplete: gateway, shellMultipartAbort: gateway },
      { partConcurrency: defaults.connectorUploadPartConcurrency, putTimeoutMs: defaults.connectorUploadPutTimeoutMs })
      await mountMuseConnectorTokenTool(ctx, { client: { saveToken: gateway } })
    },
    note:
      'Muse Desktop keeps feedback submission and personal receipt queries resident. Other tools load on demand. '
      + 'Attachment downloads use existing inbox permissions. With consoleTools, ask muse_console_read for abilities in the current turn. '
      + 'Use muse_console_change for permitted changes and muse_script_fetch or muse_script_hand_in for script files. '
      + 'On Desktop, muse_console_change and muse_script_hand_in register with allowAsks for one-time confirmation of sensitive changes and final scripts. '
      + 'With knowledgeTool, muse_kb searches and reads company knowledge under the same account. '
      + 'With generationTools and assetCard, muse_asset_manifest reads or edits local assets and selects versions. '
      + 'muse_asset_generate submits paid image jobs under the spending policy. '
      + 'douyin_download queues videos on the data station and returns public storage addresses. '
      + 'With dataStation, data_station_rank returns a summary and ranked works for a platform and date range. Saved rankings can still display as text. '
      + 'The other station tools search the full collection, requeue Hongguo transcription, read Douyin trends and clips, '
      + 'save audience summaries and read the ADX board. Clip comments omit author names. '
      + 'data_station_novel saves verified Fanqie or Qimao text locally, starting a station download if needed. Its result omits the text. '
      + 'With connectors, the gateway attaches saved tokens to ad spend and 剧壳 script requests and records calls. '
      + 'drama_shell_upload shows the drama, episodes and files for approval and uploads directly to 剧壳 storage. '
      + 'The folder record lets uploads resume without creating a duplicate drama. The tool never deletes files. '
      + 'Desktop uses Personal space or the web console for credentials. Keep tokens out of messages. '
      + 'Only separate profiles with connectorTokenSave set to own-session expose muse_connector_token. '
      + 'Its only action, save, masks the token in later requests and rejects reuse in other tool arguments. '
      + 'With jubianConsoleTokenRef configured, the 剧变 account token also enters the local credential store.',
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-manager',
    dir: 'plugin-manager',
    source: 'packages/boot/plugin-manager/src/tools.ts',
    requires: ['ctx.tools', 'ctx.pluginManager', 'ctx.sandboxPolicy'],
    writes: ['tool/call', 'tool/result', 'user/message'],
    async mount(ctx) {
      // Schema harvest never executes a management method or opens a profile.
      ctx.provide('pluginManager', {} as PluginManager)
      await ctx.plugin(SandboxPolicy)
      await ctx.plugin(PluginManagerTools)
    },
  },
  {
    pkg: '@deepseek-ai/dsh-plugin-market',
    dir: 'plugin-market',
    source: 'packages/boot/plugin-market/src/tools.ts',
    requires: ['ctx.tools', 'ctx.pluginMarket'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Schema harvest never fetches an index.
      ctx.provide('pluginMarket', {} as PluginMarket)
      await ctx.plugin(PluginMarketTools)
    },
  },
  {
    pkg: '@deepseek-ai/dsh-mcp-resources',
    dir: 'mcp-resources',
    source: 'packages/mcp/mcp-resources/src/tools.ts',
    requires: ['ctx.tools', 'ctx.mcpResources'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(McpResources)
      ctx.mcpResources.register('catalog', {
        request: () => Promise.reject(new Error('gen-tool-catalog: MCP requests are unreachable during schema harvest')),
      })
    },
  },
  {
    pkg: '@deepseek-ai/dsh-experimental-browser-use-stagehand-native',
    dir: 'browser-use-stagehand-native',
    source: 'packages/experimental/browser-use-stagehand-native/src/index.ts',
    requires: ['ctx.browserUse', 'ctx.agents', 'ctx.tools', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(BrowserUseRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(StagehandBrowserTools, {
        mode: 'launch', model: { modelName: 'openai/gpt-5.4-mini', apiKey: 'catalog-placeholder' },
      })
    },
  },
  {
    pkg: '@deepseek-ai/dsh-action-cards',
    dir: 'action-cards',
    source: 'packages/experimental/action-cards/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.sessionProjections', 'ctx.remoteAccess'],
    writes: ['tool/call', 'tool/result', 'plugin:action-cards/decision', 'user/message'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(RemoteAccess)
      await ctx.plugin(ActionCards)
    },
    note: 'Declared only to an Agent that loaded the skill of a registered card kind; the kind packages register their actions, and the Personalized recommendations bundle supplies the shipped kinds.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-ask-user',
    dir: 'tool-ask-user',
    source: 'packages/interaction/tool-ask-user/src/index.ts',
    requires: ['ctx.tools', 'ctx.userQuestions'],
    writes: ['tool/call', 'tool/result after an answer or timeout', 'late user/message'],
    async mount(ctx) {
      await ctx.plugin(UserQuestionService)
      await ctx.plugin(ToolAskUser)
    },
    note:
      'ask_user_question keeps the original blocking behavior by default; set `mode: timed` to opt into a foreground timeout and pending result while the question remains answerable. In timed mode, `timeout: -1` keeps that call blocking indefinitely.',
  },
  {
    pkg: '@deepseek-ai/dsh-screenplay-project',
    dir: 'screenplay-project',
    source: 'packages/drama/screenplay-project/src/index.ts',
    requires: ['ctx.fs', 'ctx.tools', 'ctx.attachments', 'ctx.llm', 'ctx.agents', 'ctx.sandboxPolicy when filesystem confinement is enabled'],
    writes: ['tool/call', 'tool/result', 'guarded project artifact', 'accepted screenplay and source map'],
    async mount(ctx) {
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ScreenplayProject)
    },
    note: 'Source-unit identities, revisions, candidate digests, timestamps and rendered line references are issued by the host. Facts and episode candidates require a different reviewing session before acceptance.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-audio-transcribe',
    dir: 'tool-audio-transcribe',
    source: 'packages/drama/tool-audio-transcribe/src/index.ts',
    requires: ['ctx.tools', 'ctx.museAccount', 'FFmpeg and FFprobe on PATH (or configured)'],
    writes: ['tool/call', 'tool/result', 'transcript/jobs task receipt', 'transcript/raw timed TXT and JSON when complete'],
    async mount(ctx) {
      ctx.provide('museAccount', {} as MuseAccountService)
      await ctx.plugin(ToolAudioTranscribe)
    },
    note:
      '`start` submits compressed speech under the signed-in Muse account and returns a project receipt; '
      + '`status` checks that receipt and publishes timed TXT and JSON when recognition completes. '
      + 'The same tool is available in every Muse mode, with provider credentials held by the account gateway.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-episode-subtitles',
    dir: 'tool-episode-subtitles',
    source: 'packages/drama/tool-episode-subtitles/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.museAccount', 'ctx.subprocess', 'FFmpeg and FFprobe on PATH (or configured)',
      'Python with pypinyin 0.55.0 (source or pythonPath)'],
    writes: ['tool/call', 'tool/result', 'transcript/packs, transcript/jobs and transcript/shots', 'editing/<episode>-shots.json',
      'editing/<episode>.srt and its version 2 .clock.json', 'subtitles/<episode>.state.json, .review.json and .decisions.json'],
    async mount(ctx) {
      ctx.provide('museAccount', {} as MuseAccountService)
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ToolEpisodeSubtitles, { pythonPath: 'python3' })
    },
    note:
      '`build` packs the shots that miss the transcript cache into a few cloud uploads, splits the words back per shot, corrects them '
      + 'toward the locked script with the bundled correction rules, and lays out the clock from measured durations; repeat the same call '
      + 'until it is not `waiting`. `review` pages pending items and applies `heard`, `script` or `drop` decisions without new recognition.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-drama-tos-upload',
    dir: 'tool-drama-tos-upload',
    source: 'packages/drama/tool-drama-tos-upload/src/index.ts',
    requires: ['ctx.tools', 'TOS access key credential references', 'network access to Volcengine TOS'],
    writes: ['tool/call', 'tool/result', 'public TOS objects below download-video-date/{platform}/{date}/{work_id}/', 'local file deletion only when remove_local is true'],
    async mount(ctx) {
      await ctx.plugin(ToolDramaTosUpload, { accessKeyIdRef: 'VOLCENGINE_ACCESS_KEY_ID', secretAccessKeyRef: 'VOLCENGINE_SECRET_ACCESS_KEY' })
    },
    note: 'Optional package: only the cloud transcription deployment composes it, with its credential references.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-hit-queue',
    dir: 'tool-hit-queue',
    source: 'packages/drama/tool-hit-queue/src/index.ts',
    requires: ['ctx.tools', 'data station service token credential reference', 'network access to the data station service API'],
    writes: ['tool/call', 'tool/result', 'data station transcription job state'],
    async mount(ctx) {
      await ctx.plugin(ToolHitQueue, { tokenRef: 'MUSE_DATA_SERVICE_TOKEN' })
    },
    note: 'Optional package: only the cloud transcription deployment composes it. Each dispatched worker claims its own work; the Main Session router does not call it.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-video-inspect',
    dir: 'tool-video-inspect',
    source: {
      video_inspect: 'packages/perception/tool-video-inspect/src/index.ts',
      video_ocr: 'packages/perception/tool-video-inspect/src/index.ts',
      video_contact_sheet: 'packages/perception/tool-video-inspect/src/index.ts',
      image_contact_sheet: 'packages/perception/tool-video-inspect/src/index.ts',
      video_audio_clip: 'packages/perception/tool-video-inspect/src/audio-clip.ts',
    },
    requires: ['ctx.tools', 'ctx.fs', 'ctx.subprocess', 'ctx.attachments', 'ctx.sandboxPolicy', 'FFmpeg and FFprobe'],
    writes: ['tool/call', 'tool/result with timestamped image or playback file attachments', 'optional project-relative JSON manifest'],
    shippedNames: ['video_source_review'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(SandboxPolicy)
      await ctx.plugin(ToolVideoInspect, ToolVideoInspect.Config({}))
    },
    note: 'The default video_inspect retains metadata and sample operations. Creation enables sourceReviewCompanion '
      + 'to add video_source_review with complete scan/next/observe operations without replacing legacy sampling or trusted receipts. '
      + 'Video observations cover only the reported sampled frames and time ranges. '
      + 'Use audio_transcribe separately for timed speech; sampling never submits a paid transcription.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-executor-ptc',
    dir: 'tool-executor-ptc',
    source: 'packages/core/tool-executor-ptc/src/ptc.ts',
    requires: ['ctx.workingDirectory (Agent executions)', 'ctx.tools', 'ctx.ptcRuntime', 'ctx.systemPrompt'],
    writes: ['tool/call', 'one tool/ptc-dispatch-start + tool/ptc-dispatch pair per bridged sub-call', 'tool/result'],
    executor: 'ptc',
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(LocalSandboxProvider)
      await ctx.plugin(SandboxPolicy)
      await ctx.plugin(NodePtcRuntime)
    },
    note:
      'The PTC executor exposes only run_code to the model and declares other visible capabilities in a generated SDK in the runtime’s language. Program bindings enter the shared guarded tool pipeline in submission order; concurrency-safe bodies overlap up to maxParallelSubCalls, and nested results remain linked to the outer program. The resolved timeout and maxSubCallsPerMinute set the total call allowance; exceeding it terminates the program.',
  },
  {
    pkg: '@deepseek-ai/dsh-plan-mode',
    dir: 'plan-mode',
    source: 'packages/plan/plan-mode/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.agents', 'ctx.userQuestions (execution time, opportunistic)'],
    writes: ['tool/call', 'plan/mode inactive on an approved review', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(PlanModeController, { section: 'Tool catalog schema harvest.' })
    },
    note:
      'exit_plan_mode stays in the model-facing schema while planning is inactive so transitions add no tool-catalog churn on top of the plan-policy change. Its execute path rejects calls outside plan mode; in plan mode it presents the plan over the user-questions seam (approve / keep planning with feedback), and approval logs plan mode inactive at the step boundary.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-bash',
    dir: 'tool-bash',
    source: 'packages/shell/tool-bash/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs for run_in_background and the job-backed foreground path'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(LocalBashExecutor)
      // The shipped profiles compose the job registry, and the tool's
      // background surface follows it: harvest the job-backed schema.
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolBash)
    },
    note:
      'The bash tool is the model-facing consumer of the bash executor seam. With a job registry composed every call registers with the generic `ctx.jobs` runtime as it starts, collected/stopped through the `job_*` tools from `@deepseek-ai/dsh-tool-jobs`; without one, or with `enableRunInBackground: false`, the tool registers a foreground-only schema without the `run_in_background` parameter.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-office',
    dir: 'tool-office',
    source: 'packages/document/tool-office/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.fs', 'ctx.agents', 'ctx.officeKit', 'ctx.attachments and ctx.llm for office_render'],
    writes: ['tool/call', 'tool/result with rendered image attachments', 'temporary converted files in the Office kit output store'],
    async mount(ctx) {
      // Schema harvest never renders or converts a document.
      ctx.provide('officeKit', {} as OfficeKit)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolOffice)
    },
    note: 'Declared to an Agent from the step after it successfully loads an Office skill, and kept while the previous request header declares an Office tool. Admitted calls fail with the Office service\'s unavailable error when LibreOffice Kit is not installed.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-present',
    dir: 'tool-present',
    source: 'packages/deliverables/tool-present/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.fs', 'ctx.agents'],
    writes: ['tool/call', 'deliverables/presented after a successful final result', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolPresent)
    },
    note: 'Deliveries belong to the calling Session; Web ui-deliverables supplies source-file opening and cards.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-pwsh',
    dir: 'tool-pwsh',
    source: 'packages/shell/tool-pwsh/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.shell', 'ctx.systemPrompt', 'ctx.shellEnv', 'ctx.jobs for run_in_background and the job-backed foreground path'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The pwsh tool consumes the bash executor seam; the schema harvest
      // mounts the pwsh-local implementation so the inject resolves without
      // executing anything (registration never spawns a process). The job
      // registry is composed for the same reason as the bash entry.
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(BashEnvPlugin)
      await ctx.plugin(PwshLocalExecutor)
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolPwsh)
    },
    note:
      'The pwsh tool is the PowerShell-dialect consumer of the bash executor seam for Windows compositions (a PowerShell executor such as `@deepseek-ai/dsh-pwsh-local` backs `ctx.shell`); it mirrors the bash tool call-for-call minus sandbox controls — `run_in_background` runs register with the generic `ctx.jobs` runtime and are collected/stopped through the `job_*` tools, and the managed `DSH_*` environment comes from `@deepseek-ai/dsh-shell-env`. Each call runs in a fresh process (no persistent PTY session), with native `C:\\...` paths and `$env:NAME` variables.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-cordis',
    dir: 'tool-cordis',
    source: 'packages/extensions/tool-cordis/src/index.ts',
    requires: ['ctx.tools', 'ctx.cordisInspect'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(CordisHostRunner)
      await ctx.plugin(ToolCordis)
    },
    note:
      'Creator mode provides two read-only runtime inspection tools. The Cordis host runner supplies the inspection registry; Client queries require a connected page. Author persistent changes as bundles and install them with plugin_manager.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-bash-persistent',
    dir: 'tool-bash-persistent',
    source: 'packages/shell/tool-bash-persistent/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolBashPersistent)
    },
    note:
      'One owner-isolated persistent bash tool; deployment composition supplies the PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-pwsh-persistent',
    dir: 'tool-pwsh-persistent',
    source: 'packages/shell/tool-pwsh-persistent/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.terminals', 'an owning Agent at execution time'],
    writes: ['tool/call', 'PTY shell state', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPwshPersistent)
    },
    note:
      'One owner-isolated persistent pwsh tool, the Windows counterpart of the persistent bash tool; deployment composition supplies a pwsh-dialect PTY backend and may override the model-facing environment description.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-str-replace-editor',
    dir: 'tool-str-replace-editor',
    source: 'packages/fs/tool-str-replace-editor/src/index.ts',
    requires: ['ctx.tools', 'ctx.fs'],
    writes: ['tool/call', 'fs/observed after view presence/absence, edit absence, or successful mutation', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolStrReplaceEditor)
    },
    note:
      'Standalone view/create/unique literal replace/line insert tool over the filesystem seam; it composes with any shell or terminal API.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-fs',
    dir: 'tool-fs',
    source: 'packages/fs/tool-fs/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.fs', 'ctx.systemPrompt', 'ctx.attachments (image-tool registration)', 'ctx.llm + an image-capable route (image-tool execution)'],
    writes: ['tool/call', 'fs/write-intent, fs/edit-intent, or fs/delete-intent for mutations', 'fs/observed after read presence/absence or successful file operation', 'durable attachment (read_image)', 'tool/result'],
    async mount(ctx) {
      // The catalog seam marker opts into
      // the attachments-conditional image schema without attachment I/O.
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(ToolFs, { applyPatch: true })
    },
    note:
      'The read-before-write/edit policy is added by `@deepseek-ai/dsh-fs-observation-policy` (an `fs/*` event-gate plugin, no schema change); the shipped compositions leave its row disabled, so mutations are unconditional unless a deployment enables it. The image tool is not registered without `ctx.attachments`; its schema is route-independent, and execution refuses unless the exact routed model declares image input. `apply_patch` registers only with `applyPatch: true`; the catalog sets it so the schema is documented. `dsh-base` and the Web `standard` preset enable it; the Web `ptc` and `cordis` presets and the PTC overlay state `applyPatch: false`.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-fs-search',
    dir: 'tool-fs-search',
    source: 'packages/fs/tool-fs-search/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.subprocess', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tools inject `subprocess` (search spawns the packaged ripgrep
      // binary through the seam, not ctx.fs); registration itself never
      // spawns, so the real local service is inert here. `ctx.spillStore` is
      // optional (read via ctx.get) and does not affect the schemas, so no
      // spill backend is mounted.
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
    },
    note:
      'glob and grep are unconditional discovery tools that spawn the packaged ripgrep binary (`@vscode/ripgrep`) through ctx.subprocess as ordinary foreground calls (never background jobs) — no host `rg` install and no shell layer. The catalog uses `sampleOverCapGlobResults: true`; deployments must choose that behavior explicitly. Capped results save the complete formatted list through the optional ctx.spillStore backend; returned locators are follow-up-readable/searchable when the backend exposes local paths in co-located deployments.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-terminal',
    dir: 'tool-terminal',
    source: 'packages/experimental/tool-terminal/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.terminals', 'ctx.systemPrompt', 'ctx.jobs at call time for run_in_background'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(ToolPty)
    },
    note:
      'The six terminal tools are opt-in and complement one-shot shell/filesystem tools. `terminal_send(run_in_background: true)` registers with `ctx.jobs`; TUI, named key sequences, BEL, resize, auto-start, and cross-agent sharing are absent from the schema.',
  },
  {
    pkg: '@deepseek-ai/dsh-terminal-panel',
    dir: 'terminal-panel',
    source: 'packages/experimental/terminal-panel/src/tools.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.terminals', 'ctx.terminalController', 'ctx.sandboxPolicy', 'a calling Agent'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Schema harvest never opens or reads a terminal.
      ctx.provide('terminalController', {} as Context['terminalController'])
      await ctx.plugin(SandboxPolicy)
      await ctx.plugin(TerminalSessionService)
      await ctx.plugin(TerminalPanel, TerminalPanel.Config({}))
    },
    note:
      'The package also serves the six `terminal_*` tools from Web sidebar terminals. `user_terminal_list` and `user_terminal_read` only read terminals the user controls; `readUserTerminals: false` removes both.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-goal',
    dir: 'tool-goal',
    source: 'packages/goal/tool-goal/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.goals', 'ctx.systemPrompt', 'a calling Agent in an authorized open turn'],
    writes: ['tool/call', 'goal/change for mutations', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(GoalService)
      await ctx.plugin(ToolGoal)
    },
    note:
      'create, edit, pause, and resume require direct-human root authority; complete and blocked also accept the exact current goal round. The default blocked lower bound is three admitted rounds.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-schedule',
    dir: 'tool-schedule',
    source: 'packages/schedule/tool-schedule/src/index.ts',
    requires: ['ctx.tools', 'ctx.schedule', 'ctx.systemPrompt'],
    writes: ['tool/call', 'Schedule storage domain create, update, or delete', 'tool/result'],
    async mount(ctx) {
      // Schema harvest never executes a tool, so the Host service is a stub that answers only the read of the
      // default delivery limits, which the target description names when above the minimum.
      ctx.provide('schedule', {
        deliveryLimits: () => ({ newSessionIntervalSeconds: ScheduleService.Config({}).newSessionIntervalSeconds }),
      } as ScheduleService)
      await ctx.plugin(ToolSchedule)
    },
    note:
      'A preset or Agent scope mounts this package and decides which agents receive its tools. '
      + 'Management reads and writes Host tasks by id across Sessions. '
      + 'Tasks store an RFC 5545 recurrence and an existing, first-created-and-reused, or per-run-new Session target. '
      + 'Delegated subagents cannot call these tools.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-lsp',
    dir: 'tool-lsp',
    source: 'packages/lsp/tool-lsp/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.lsp', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // The tool registers from the seam alone; the schema does not depend on any provider.
      await ctx.plugin(Lsp)
      await ctx.plugin(ToolLsp)
    },
    note:
      'The lsp tool keeps provider selection and language-server subprocesses behind ctx.lsp, so its model-visible schema stays stable across providers. Requires a registered provider (e.g. `@deepseek-ai/dsh-lsp-stdio`) at runtime; without one, a query returns the structured `LSP_UNAVAILABLE` error rather than changing the schema.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-ralph',
    dir: 'tool-ralph',
    source: 'packages/experimental/tool-ralph/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.subagents', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents every fresh round)'],
    writes: ['tool/call', 'tool/result', 'workflow and child session events during execution'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(CatalogWorkflowEngine)
      await ctx.plugin(ToolRalph, { subagentProvider: 'mock' })
    },
    note:
      'A fixed foreground workflow starts one fresh structured child per round; the model selects only the immutable objective and an optional round cap.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-discovery',
    dir: 'tool-discovery',
    source: 'packages/core/tool-discovery/src/index.ts',
    requires: ['ctx.tools', 'ctx.agents', 'ctx.sessionProjections'],
    writes: ['tool/result'],
    mount: async (ctx) => {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(ToolDiscovery, { alwaysLoad: [] })
    },
  },
  {
    pkg: '@deepseek-ai/dsh-tool-skill',
    dir: 'tool-skill',
    source: 'packages/skill/tool-skill/src/index.ts',
    requires: ['ctx.workingDirectory', 'ctx.tools', 'ctx.agents', 'ctx.skills'],
    writes: ['tool/call', 'tool/result', 'user/message selected and replacement catalogs'],
    note: 'Shown with the optional muse-market source limit of 12 used by Muse creation. The skill_catalog metadata tool belongs to the active loader of a selected directory; incomplete discovery refuses queries. Unlimited profiles expose only skill.',
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SkillRegistry)
      await ctx.plugin(SkillFileSystem, {
        dshHome: resolve(root, '.tmp/tool-catalog/.dsh'),
        agentsHome: resolve(root, '.tmp/tool-catalog/.agents'),
      })
      await ctx.plugin(ToolSkill, { catalogSourceLimits: { 'muse-market': 12 } })
    },
  },
  {
    pkg: '@deepseek-ai/dsh-tool-session-query',
    dir: 'tool-session-query',
    source: 'packages/experimental/tool-session-query/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.sessionQuery', 'ctx.agents', 'a calling Agent for workspace authority'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SessionStore)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SqliteSessionQueryEngine, { path: ':memory:' })
      await ctx.plugin(ToolSessionQuery)
    },
    note:
      'The five read-only tools hide provider cursors and authorize every result from the immutable calling agent session. The package is opt-in; compositions that need enforced deadlines or bounded inline output also mount the generic timeout or spill policies.',
  },
  {
    pkg: '@deepseek-ai/dsh-experimental-tool-subagent-oar',
    dir: 'tool-subagent-oar',
    source: 'packages/experimental/tool-subagent-oar/src/index.ts',
    requires: ['ctx.tools', 'ctx.subagents'],
    writes: ['tool/call', 'tool/result', 'parent subagent catalog and completion notices'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(ToolSubagentOar, {
        providers: { codex: 'oar-codex', claude: 'oar-claude' },
      })
    },
    note: 'The subagent_oar tool selects among configured aliases for external providers. This catalog shows Codex and Claude Code aliases; each deployment chooses its providers. Native model and permission settings belong to the selected provider configuration.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-subagent',
    dir: 'tool-subagent',
    source: {
      list_subagent_models: 'packages/subagent/tool-subagent/src/list-models.ts',
      subagent: 'packages/subagent/tool-subagent/src/index.ts',
    },
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.systemPrompt', 'ctx.sessionProjections', 'ctx.llm for model discovery and selected-route validation'],
    writes: ['tool/call', 'tool/result', 'child session events through the chosen provider'],
    shippedNames: ['subagent', 'subagent_fork'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(LlmRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(ToolSubagent, { provider: 'mock', modelDiscovery: true })
    },
    note:
      'The load-time `toolName` selects the delegation name (default `subagent`); `modelSelection` adds optional route fields. `modelDiscovery` defaults off and registers shared discovery on one instance per scope. Web and Desktop presets enable spawn discovery and route fields and leave `subagent_fork` route fields disabled. The Host settings service records authorization for each new top-level Session; child Sessions inherit it. Without a recorded policy, discovery and explicit selection permit only the current parent route. Every delegation returns the child\'s name promptly; local children accept follow-ups, while external backends report their single execution automatically.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-subagent-control',
    dir: 'tool-subagent-control',
    source: {
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
      wait_agent: 'packages/subagent/tool-subagent-control/src/wait-agent.ts',
    },
    requires: ['ctx.tools', 'ctx.subagents', 'ctx.agents'],
    writes: ['tool/call', 'tool/result', 'child session events through ctx.subagents'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      await ctx.plugin(ToolSubagentControl)
    },
    note:
      'The shared control tools discover and contact agents in the subagent tree, interrupt owned descendants, and wait for input in the caller’s inbox. Provider-bound `tool-subagent` instances supply delegation tools.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-jobs',
    dir: 'tool-jobs',
    source: 'packages/jobs/tool-jobs/src/index.ts',
    requires: ['ctx.tools', 'ctx.jobs', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result', 'user/message via agent.inject() for background completion notices'],
    async mount(ctx) {
      await ctx.plugin(LocalJobRegistry)
      await ctx.plugin(ToolJobs)
    },
    note:
      'The kind-agnostic background-job controller: background bash commands and PTY sends are read, listed, and killed through the same three tools. Loading the plugin attaches the controller that arms producers\' `ctx.jobs.start()`.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-agent-team',
    dir: 'tool-agent-team',
    source: 'packages/team/tool-agent-team/src/index.ts',
    requires: ['ctx.tools', 'ctx.systemPrompt', 'ctx.agentTeams', 'ctx.subagents', 'an exact live Team member Agent'],
    writes: ['tool/call', 'team/task', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      await ctx.plugin(SubagentRuntime)
      await ctx.plugin(CatalogSessionPersistence)
      await ctx.plugin(TeamService)
      const session = ctx.sessions.create(SessionId('tool-catalog-team-lead'))
      let agent!: Agent
      await ctx.plugin(Object.assign(async (inner: Context) => {
        agent = {
          id: session.id,
          session,
          options: {},
          status: 'idle',
        } as unknown as Agent
        Object.assign(agent, { ctx: createScope(inner, agent).ctx })
        await inner.agents.register(agent)
      }, { inject: ['tools', 'systemPrompt', 'agents', 'agentTeams'] }))
      await ctx.agentTeams.setEnabled(agent, true)
      await ctx.plugin(ToolTeam)
      catalogChildScopes.set(ctx, agent)
    },
    scope: ctx => catalogChildScopes.get(ctx) as Agent,
    note:
      'Four task-board tools share the subagent tree’s root Session. Enabling Team mode on the root Session adds task-board guidance alongside standard subagent delegation and control tools. Standard subagent controls provide required identity independently of Team mode.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-todo',
    dir: 'tool-todo',
    source: 'packages/todo/tool-todo/src/index.ts',
    requires: ['ctx.tools', 'owning Agent session'],
    writes: ['tool/call', 'todo/write', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolTodo, { allowParallelInProgress: true })
    },
    note:
      'todo_write replaces the session-owned plan; todo_update changes one task and can start the next pending task. Both append complete todo/write snapshots and return the current work, next task, and advisory progress reminder. `allowParallelInProgress` is required; this catalog uses `true` for parallel work.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-working-directory',
    dir: 'tool-working-directory',
    source: 'packages/session/tool-working-directory/src/index.ts',
    requires: ['ctx.tools', 'ctx.workingDirectory'],
    writes: ['tool/call', 'working-directory/change', 'user context for directory changes', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(ToolWorkingDirectory)
    },
    note: 'Reads or changes the calling Session directory. Existing shells and processes retain their own directories; origin metadata and permission roots stay fixed.',
  },
  {
    pkg: '@deepseek-ai/dsh-experimental-tool-worktree',
    dir: 'tool-worktree',
    source: 'packages/experimental/tool-worktree/src/index.ts',
    requires: ['ctx.tools', 'ctx.worktrees', 'a calling Agent'],
    writes: ['tool/call', 'Git branch and checkout', 'working-directory/change', 'tool/result'],
    async mount(ctx) {
      ctx.provide('worktrees', {
        create: () => Promise.reject(new Error('gen-tool-catalog: worktree creation is unavailable during schema harvest')),
      })
      await ctx.plugin(ToolWorktree)
    },
    note: 'Enabled through the Change requests & worktrees bundle on Web and Desktop; other profiles can select the standalone bundle. Creates a new branch and checkout from a pinned local commit under existing write permissions, then changes the Session directory. Leaving retains the branch and checkout.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-workflow',
    dir: 'tool-workflow',
    source: 'packages/workflow/tool-workflow/src/index.ts',
    requires: ['ctx.tools', 'ctx.workflowEngine', 'ctx.systemPrompt', 'a calling Agent (exec.agent parents the script children)'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      await ctx.plugin(SubagentRuntime)
      registerCatalogSubagentProvider(ctx, 'mock')
      await ctx.plugin(CatalogWorkflowEngine)
      await ctx.plugin(ToolWorkflow)
    },
  },
  {
    pkg: '@deepseek-ai/dsh-tool-workspace-dependencies',
    dir: 'tool-workspace-dependencies',
    source: 'packages/skill/tool-workspace-dependencies/src/index.ts',
    requires: ['ctx.tools'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Schema harvest never prepares a payload; the directory need not exist.
      await ctx.plugin(ToolWorkspaceDependencies, { source: resolve(root, '.tmp/tool-catalog/primary-runtime') })
    },
  },
  {
    pkg: '@deepseek-ai/dsh-tool-web',
    dir: 'tool-web',
    source: 'packages/web/tool-web/src/index.ts',
    requires: ['ctx.tools', 'ctx.web', 'ctx.systemPrompt'],
    writes: ['tool/call', 'tool/result'],
    async mount(ctx) {
      // Mount search and fetch providers so both tools register. Their schemas
      // do not depend on provider identity or availability.
      await ctx.plugin(WebRuntime)
      await ctx.plugin(WebDeepSeekApi)
      await ctx.plugin(WebFetchLocal)
      await ctx.plugin(ToolWeb)
    },
    note:
      'web_search and web_fetch keep provider selection behind ctx.web so model-visible schemas stay stable across backend swaps.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-jubian',
    dir: 'tool-jubian',
    source: {
      jubian_asset: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_budget: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_catalog: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_character_reference_authorize: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_claim: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_find: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_manuscript: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_media: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_model: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_official: 'packages/jubian/tool-jubian/src/official.ts',
      jubian_organize: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_project: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_snatch: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_storyboard: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_video: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_video_model: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_watch: 'packages/jubian/tool-jubian/src/index.ts',
      jubian_video_review: 'packages/jubian/tool-jubian/src/video-recovery-config.ts',
    },
    requires: ['ctx.tools', 'ctx.credentials', 'ctx.jobs for jubian_snatch', 'ctx.subprocess and ctx.workingDirectory for fixed recovery'],
    writes: ['tool/call', 'tool/result', 'Jubian two-phase write ledger (NDJSON record pairs under its configured root)'],
    async mount(ctx) {
      // The row injects `credentials`: it resolves JUBIANAI_ADMIN_TOKEN on every
      // call, so the harvest needs a provider that satisfies the injection
      // without reading the operator's real store.
      const home = mkdtempSync(join(tmpdir(), 'dsh-tool-catalog-jubian-'))
      ctx.effect(() => () => { rmSync(home, { recursive: true, force: true }) })
      writeFileSync(join(home, 'project_config.json'), '{"jubian_script_id":1}\n')
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(LocalCredentialProvider, {
        path: join(home, 'credentials.yaml'),
        dshHome: home,
        watch: false,
      })
      // The reference lists both mutually exclusive deployments. Desktop mounts only the official tool.
      registerOfficialTool(ctx, resolveVideoRecovery({}, 30000))
      await ctx.plugin(ToolJubian, { ledgerRoot: join(home, 'ledger'), sessionVideoSelection: true,
        videoRecovery: { projectDir: home, ffmpegPath: process.execPath, keys: ['catalog-unrecorded-video-key'] } })
    },
    note:
      'Desktop uses only jubian_official for account-scoped reads, drafts, single-use previews, Host-confirmed changes, episode receipt checks and original video recovery. '
      + 'The other tools require a separate direct deployment. Every paid write (image_generate, image_generate_batch, generate, submit_video, submit_video_batch, erase_subtitle, upscale) requires a caller-supplied idempotency_key (one per batch item) and records each intent in the ledger before its request leaves; '
      + 'image_generate_batch validates all local items before any request and runs the individually budgeted image writes at configured bounded concurrency; '
      + 'submit_video_batch verifies all previews and reserves the whole budget before bounded parallel storyboard submissions; '
      + 'erase_subtitle and upscale are asynchronous and return as soon as the provider accepts the task, so a caller re-reads `subtasks` instead of waiting on the call. '
      + '`jubian_video_model` is available when sessionVideoSelection is enabled; it records a configured initial specification or explicit user video choices without changing project defaults. '
      + '`jubian_video_review` is opt-in through fixed videoRecovery; its approve/reject calls require the exact latest user command and current project. Settings mode uses separate authenticated methods and cannot be combined with fixed mode. '
      + '`jubian_claim` inspects or claims one explicitly authorized pool ID; `jubian_snatch` watches an explicitly authorized bounded pool scope through a background job.',
  },
  {
    pkg: '@deepseek-ai/dsh-drama-settings',
    dir: 'drama-settings',
    source: 'packages/drama/drama-settings/src/index.ts',
    requires: ['ctx.tools', 'ctx.settings', 'an existing absolute project directory'],
    writes: ['tool/call', 'tool/result', 'project_config.json and project-bible.md', 'the Jianying draft-root Settings value'],
    async mount(ctx) {
      await mountCatalogSettings(ctx, 'settings')
      await ctx.plugin(DramaSettings)
    },
    note: 'drama_project keeps authoritative JSON, guarded revisions, package identities and completed-task history. '
      + 'Generation dimensions and delivery dimensions are separate; the initial budget is a Settings snapshot, '
      + 'while paid requests enforce current Settings and the account ledger authorization. '
      + 'drama_draft_dir reads or validates and saves the configured Jianying draft root.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-shot-script',
    dir: 'tool-shot-script',
    source: { drama_shot: 'packages/drama/tool-shot-script/src/index.ts',
      muse_production: 'packages/drama/tool-shot-script/src/production.ts' },
    requires: ['ctx.tools', 'a source script; asset manifest for preview/compile; project and episode for compile',
      'session video selection and projections when sessionVideoSelection is enabled'],
    writes: ['tool/call', 'tool/result', 'on compile: strict writes canonical episode outputs; advisory writes only shot_reviews/<episode>/shot_script.txt and review.json',
      'muse_production: local plans/receipts; apply performs free native card writes and readback, never paid generation'],
    async mount(ctx) {
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(SessionStore)
      await ctx.plugin(LocalCredentialProvider, { path: join(tmpdir(), 'dsh-tool-catalog', 'credentials.yaml'),
        dshHome: join(tmpdir(), 'dsh-tool-catalog'), watch: false })
      await ctx.plugin(ToolJubian.JubianVideoSelection, { enabled: true,
        client: new JubianClient({ credential: () => Promise.resolve('') }),
        ledger: new JubianLedger({ root: join(tmpdir(), 'dsh-tool-catalog', 'jubian-ledger') }) })
      await ctx.plugin(ToolShotScript, { productionPackaging: true })
      for (const runtime of ctx.registry.values()) {
        for (const fiber of runtime.fibers) await fiber.await()
      }
    },
    note:
      'The three methods share one schema and report `review_mode`. `validate` and `preview` only read. '
      + 'Strict is the package default: content failures prevent canonical compilation. Muse uses advisory: '
      + 'content issues remain warnings, authored prompts and durations are preserved, and `compile` saves only separate review drafts. '
      + 'With sessionVideoSelection, `duration_budget` identifies the actual conversation model and ceiling; stale max_submit_seconds arguments are ignored. '
      + 'Unknown ceilings produce warnings without guessed packages. Model changes append a bounded advisory recheck of the last logged package durations to ordinary context; '
      + 'they do not rewrite scripts, cards, or the system prompt. '
      + '`ok` in advisory means the check completed, not that the episode passed creative or paid-generation review. Input and filesystem errors still fail. '
      + 'Muse enables muse_production for local episode packaging, per-shot asset candidates, incremental choices and free batch card publication; '
      + 'content warnings remain advisory, while source/card changes preserve user edits and require refreshing the plan. Voice gaps return the existing shared-sample workflow.',
  },
  {
    pkg: '@deepseek-ai/dsh-perception-bgm',
    dir: 'perception-bgm',
    source: 'packages/perception/perception-bgm/src/index.ts',
    requires: ['ctx.tools', 'a local track index or configured public catalogue; Python and model resources only for index/inspect'],
    writes: ['tool/call', 'tool/result', 'on index: the local emotion index; on download: verified audio in the configured cache'],
    async mount(ctx) {
      await ctx.plugin(PerceptionBgm)
    },
    note:
      '`match` ranks candidates without choosing a track; public mode returns IDs and URLs without downloading. '
      + '`download` accepts a selected catalogue track ID and returns a verified local file. '
      + 'The default is local-index mode; public matching requires deployment configuration. '
      + '`index` and `inspect` start Python only when executed, never during schema collection. '
      + 'The MERT analysis backbone is non-commercial (CC-BY-NC-4.0); audio rights remain separate.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-bgm-compose',
    dir: 'tool-bgm-compose',
    source: 'packages/drama/tool-bgm-compose/src/index.ts',
    requires: ['ctx.tools', 'ctx.subprocess', 'ffmpeg and ffprobe on PATH (or configured)', 'an episode timeline and explicit BGM plan'],
    writes: ['tool/call', 'tool/result', 'on compose: a 48 kHz stereo PCM WAV and adjacent generation report under the project root'],
    async mount(ctx) {
      await ctx.plugin(LocalSubprocessRuntime)
      await ctx.plugin(ToolBgmCompose)
    },
    note:
      '`preview` validates complete story coverage and reports source hashes, offsets, measured mean volume, and gains without publishing; '
      + '`compose` crossfades the selected tracks and publishes only after the staged WAV passes ffprobe; `verify` measures an existing WAV without rewriting it. '
      + 'The tool does not choose music or call `bgm_match`; the agent owns plot interpretation and final track selection.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-episode-render',
    dir: 'tool-episode-render',
    source: 'packages/drama/tool-episode-render/src/index.ts',
    requires: ['ctx.tools', 'ffmpeg and ffprobe on PATH (or configured), the project layout it reads and writes (video/, audio/, editing/, exports/)'],
    writes: [
      'tool/call',
      'tool/result',
      'on prepare: video/<episode>/shot_00N.mp4, audio/<episode>.wav, editing/<episode>-timeline.json, editing/<episode>.srt',
      'on render: the delivered MP4 and the render log under exports/.render_cache/<episode>/',
      'on drama_video ban/unban: project-local video-bans.json; media bytes are unchanged',
    ],
    async mount(ctx) {
      await ctx.plugin(ToolEpisodeRender)
    },
    note:
      '`drama_video` stores reversible, labelled SHA256 exclusions without review evidence; release is not approval. '
      + '`drama_render` refuses banned selected bytes in `prepare`/`render`, while `verify` reports risks without deleting media. '
      + 'Its methods: `prepare` lays out render inputs without encoding picture, `render` produces the delivery and reports its measured '
      + 'resolution, frame rate, bitrate, duration, size, and encoder, and `verify` checks the delivered file. Prepare snapshots project delivery canvas and medium. '
      + 'Animation adds no ending or watermark; photorealistic keeps the AI-content mark and a two-second ending frozen from the proved tail frame. '
      + 'Missing legacy medium preserves marked delivery with a warning. The bitrate target is 24M, ceiling 30M and floor 4.6 Mbps. '
      + 'A render that cannot proceed throws with its repair instruction; a delivered file that misses the '
      + 'specification returns `ok: false` with per-check repairs.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-drama-assets',
    dir: 'tool-drama-assets',
    source: 'packages/drama/tool-drama-assets/src/index.ts',
    requires: ['ctx.tools', 'ctx.credentials', 'the project layout (assets_manifest.json, _probe/asset-reconcile.json, project_config.json, source-backed requirements and optional shot plans)'],
    writes: ['tool/call', 'tool/result', 'on reconcile/dispose: _probe/asset-reconcile.json under the project root'],
    async mount(ctx) {
      // Like the Jubian row: this one also injects `credentials` and resolves the
      // token per read, so the harvest mounts the same stub provider.
      await ctx.plugin(LocalCredentialProvider, {
        path: join(tmpdir(), 'dsh-tool-catalog', 'credentials.yaml'),
        dshHome: join(tmpdir(), 'dsh-tool-catalog'),
        watch: false,
      })
      await ctx.plugin(ToolDramaAssets)
    },
    note:
      '`shared_usage_preview` reads complete current shared-project asset, material, episode and package inventories, counts distinct bound packages and reports same-period voice candidates without granting deletion. `usage_preview` reads exact local compiled references and voice gaps without network or writes. `reconcile` reads the remote project\u2019s asset and material lists and the manifest and writes the evidence the host\u2019s '
      + 'reconcile gate reads, and `dispose` records one disposition in it without any remote read. '
      + '`match_preview` reads source-backed requirements, the project bible, formal assets and recognized voice references, '
      + 'returning `reuse_ready`, `needs_review`, `missing` or `blocked`. `reuse_preview` groups those recommendations across shots '
      + 'and optionally checks an ordered material-selection plan while preserving unrelated materials and card configuration. '
      + 'Both previews are read-only and verify source-file byte SHA-256, line numbers and exact source text; a candidate digest is not source SHA-256. '
      + '`apply_allowed=false` means the preview grants no write permission. After user authorization, the model uses the existing '
      + '`jubian_storyboard.select_assets` tool; voices remain on `audio_preview` / `audio_apply`. '
      + 'The tool never calls a Jubian write method and never bills; the disposition verdicts (`blocking`, `ignored_without_note`, `ready`) are the gate\u2019s inputs.',
  },
  {
    pkg: '@deepseek-ai/dsh-tool-character-reference',
    dir: 'tool-character-reference',
    source: 'packages/drama/tool-character-reference/src/index.ts',
    requires: ['ctx.tools', 'ctx.settings', 'ctx.characterLibrary (the Host-owned read-only character library)', 'current Session human message only when multiple projects need selection', 'ctx.attachments and ctx.llm for image view'],
    writes: ['tool/call', 'tool/result with image attachment on view'],
    async mount(ctx) {
      // Schema harvest only: execution is unreachable. Inject the same Host
      // capability name as production without a local index, asset fixture,
      // credential, object-store client or network-capable implementation.
      await mountCatalogSettings(ctx, 'character-reference')
      ctx.provide('characterLibrary', {} as CharacterLibrary)
      await ctx.plugin(CatalogAttachmentStore)
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(ToolCharacterReference)
    },
    note:
      '`drama_character_reference_project` lists Host-verified projects; the Agent may inspect a sole valid project without another human step, while multiple projects require a current human message naming one. Selection returns a bounded, validated character roster without a local path. '
      + '`drama_character_references` rereads the selected bible and returns up to three metadata-ranked candidates with stable Catalog IDs and original-image SHA-256 values; search alone does not show images. '
      + '`drama_character_reference_view` rechecks a candidate and saves its verified image as a model-visible attachment only when the model route supports images. '
      + 'Main roles are eligible by default; supporting roles require a bounded story-specific reason. None of these tools grants approval, reuse, binding or production rights, writes TOS, or requests paid generation.',
  },
]

/** One package's contribution to the catalog: its schemas plus attribution. */
interface CatalogPackage {
  pkg: string
  sources: Readonly<Record<string, string>>
  requires: string[]
  writes: string[]
  shippedNames?: string[]
  schemas: ToolSchema[]
  /** A deployment note (see {@link ToolPackage.note}), rendered after the tools. */
  note?: string
}

/** The whole catalog: one entry per booted tool package, in manifest order. */
export type ToolCatalog = CatalogPackage[]

/**
 * Assert the boot manifest covers every shipped tool package on disk (a
 * `tool-*` leaf under `packages/`, excluding test support).
 * Booting has no source declaration to enumerate, so this glob restores the
 * "a new tool cannot be silently undocumented" guarantee: an unlisted package
 * fails the generator (and the freshness gate) until it is added to
 * {@link TOOL_PACKAGES}. Exported for a direct negative test.
 *
 * @param packages - The registered tool packages.
 * @param scanRoot - Repository root or a test fixture tree.
 * @returns Nothing when the scan finds a nonempty set of covered packages.
 */
export function assertManifestComplete(packages: ToolPackage[] = TOOL_PACKAGES, scanRoot: string = root): void {
  // Native execution owns no tool definitions; PTC contributes run_code.
  const onDisk = globSync('packages/*/tool-*', { cwd: scanRoot })
    .filter(path => basename(dirname(path)) !== 'test-support')
    .filter((path) => {
      // Removing a package can leave only ignored build output and dependencies.
      // Keep incomplete packages, including empty folders and malformed manifests.
      const entries = readdirSync(resolve(scanRoot, path), { withFileTypes: true })
      return entries.length === 0 || entries.some(entry => !entry.isDirectory() || (entry.name !== 'lib' && entry.name !== 'node_modules'))
    })
    .map(p => basename(p))
    .filter(dir => dir !== 'tool-executor-native').sort()
  if (onDisk.length === 0) throw new Error('gen-tool-catalog: no tool packages found under packages/*/tool-*')
  const listed = new Set(packages.map(p => p.dir))
  const missing = onDisk.filter(dir => !listed.has(dir))
  if (missing.length > 0) {
    throw new Error(
      `gen-tool-catalog: ${missing.length} tool package(s) not in the boot manifest: ${missing.join(', ')}. `
      + 'Add each to TOOL_PACKAGES in scripts/gen-tool-catalog.ts so its schema is catalogued.',
    )
  }
}

/**
 * Assert one manifest entry actually registered a tool.
 *
 * A tool package that boots without registering anything is a broken boot, not
 * an empty catalog section. The usual cause is an `inject` the entry's `mount`
 * does not satisfy: cordis leaves the plugin PENDING, every step here still
 * succeeds, and the generator writes a catalog missing that package's tools.
 * The freshness gate stays green because regeneration reproduces the omission.
 * {@link assertManifestComplete} cannot see this: the
 * package IS listed, it just contributed nothing.
 * @param entry - the manifest entry that was booted.
 * @param harvested - how many schemas its boot registered.
 * @throws when the boot registered no tool at all.
 */
export function assertToolsHarvested(entry: ToolPackage, harvested: number): void {
  if (harvested > 0) return
  throw new Error(
    `gen-tool-catalog: ${entry.pkg} booted without registering a single tool. `
    + 'Its plugin is most likely PENDING on a service this manifest entry does not mount — '
    + `compare the plugin's inject with mount() and requires: ${entry.requires.join(', ')}.`,
  )
}

/**
 * Boot each tool package on a fresh Context and harvest its model-facing
 * schemas. A fresh Context per package keeps attribution clean (each entry's
 * schemas come from exactly that package) and isolates a boot failure to its
 * own entry. Disposed after harvest so no executor/provider outlives the run.
 */
export async function collectToolCatalog(packages: ToolPackage[] = TOOL_PACKAGES): Promise<ToolCatalog> {
  assertManifestComplete(packages)
  const catalog: ToolCatalog = []
  for (const entry of packages) {
    const ctx = new Context()
    // Dispose in `finally` so a throw from `mount`/`schemas()` after earlier
    // plugins mounted still tears the context down (no leaked executor/provider
    // fiber) — the repo's "dispose must reach quiescence" rule.
    try {
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(LocalFileSystem)
      await ctx.plugin(WorkingDirectory)
      await ctx.plugin(ToolRuntime)
      const executor = entry.executor === 'ptc' ? new PtcExecutor(ctx) : new NativeToolExecutor(ctx)
      ctx.tools.setExecutor(executor)
      await entry.mount(ctx)
      const scope = entry.scope?.(ctx)
      const described = executor.describe(ctx.tools.definitions(scope))
      const schemas = [...new Map([...ctx.tools.schemas(scope), ...described.schemas].map(schema => [schema.name, schema])).values()]
        .sort((a, b) => a.name.localeCompare(b.name))
      assertToolsHarvested(entry, schemas.length)
      catalog.push({
        pkg: entry.pkg,
        sources: Object.fromEntries(schemas.map(schema => [
          schema.name,
          toolSource(entry, schema.name),
        ])),
        requires: entry.requires,
        writes: entry.writes,
        schemas,
        ...entry.shippedNames !== undefined ? { shippedNames: entry.shippedNames } : {},
        ...entry.note !== undefined ? { note: entry.note } : {},
      })
    } finally {
      await ctx.fiber.dispose()
    }
  }
  return catalog
}

/** Resolve one harvested tool to the plugin source that registered it. */
function toolSource(entry: ToolPackage, toolName: string): string {
  if (typeof entry.source === 'string') return entry.source
  const source = entry.source[toolName]
  if (source === undefined) {
    throw new Error(
      `gen-tool-catalog: ${entry.pkg} has no source mapping for harvested tool ${toolName}`,
    )
  }
  return source
}

/** Render one tool's entry: name, description, JSON-Schema parameters, source. */
function renderTool(schema: ToolSchema, source: string): string[] {
  const out = [`### \`${schema.name}\``, '']
  if (schema.description) out.push(schema.description, '')
  out.push('```json', JSON.stringify(schema.parameters, null, 2), '```', '')
  out.push(`Source: [\`${source}\`](../${source})`, '')
  return out
}

function codeList(values: string[] | undefined): string {
  return values?.length ? values.map(value => `\`${value}\``).join(', ') : '-'
}

function tableCell(value: string | undefined): string {
  return value ? value.replace(/\|/g, '\\|').replace(/\n/g, '<br>') : '-'
}

/** Render the full catalog (pure, deterministic given the manifest-ordered input). */
export function render(catalog: ToolCatalog): string {
  const lines: string[] = [
    '<!-- Generated by scripts/gen-tool-catalog.ts — do not edit by hand.',
    '     Run `pnpm run gen-tool-catalog` to regenerate. -->',
    '',
    '# Tool Schema Catalog',
    '',
    'Every model-facing tool a shipped plugin contributes to `ctx.tools`: the `name`, `description`, and JSON-Schema `parameters` the model receives via the system-prompt assembly. It complements the [subsystem pages](subsystems/core.md) (the types plus each page\'s generated Cordis API region) — this page is the *tools* the agent is offered.',
    '',
    'This file is GENERATED and verified fresh by `pnpm run verify-tool-catalog` (part of `doc-sync`) — do not edit it by hand. Unlike the cordis catalog (a pure source-AST pass), this generator BOOTS each tool plugin on a real context and reads `ctx.tools.schemas()`, because a tool schema is not statically knowable (runtime-spread enums, concatenated descriptions, config-driven names, raw-JSON-Schema MCP tools). A completeness guard globs `packages/*/tool-*` and fails if any package is missing from the generator\'s boot manifest, so a new tool cannot be silently undocumented.',
    '',
    'Scope: shipped product tools under `packages/*/tool-*` and explicitly listed tool providers such as `perception-bgm`, each booted with its DEFAULT config, except where a Config field is REQUIRED with no default — there the generator must choose, and the per-package note records which branch this page shows. The registered tool NAME can be a load-time config (e.g. `tool-subagent`\'s `toolName`), so a deployment may expose a package under a different or additional name — a per-package note records those shipped aliases where they exist. The `examples/` demo tools (e.g. `echo`) are excluded, matching the cordis catalog\'s packages-only scope.',
    '',
    '## Tool Package Map',
    '',
    'This table connects model-visible tool names to the plugin package and service seams behind them. Exact JSON Schemas follow in the package sections below.',
    '',
    '| Tool package | Model-visible names | Requires | Writes / affects | Shipped aliases | Deployment note |',
    '| --- | --- | --- | --- | --- | --- |',
    ...catalog.map(entry => `| \`${entry.pkg}\` | ${codeList(entry.schemas.map(schema => schema.name))} | ${codeList(entry.requires)} | ${codeList(entry.writes)} | ${codeList(entry.shippedNames)} | ${tableCell(entry.note)} |`),
    '',
  ]
  for (const entry of catalog) {
    lines.push(`<a id="${githubSlug(entry.pkg)}"></a>`, '', `## \`${entry.pkg}\``, '')
    for (const schema of entry.schemas) {
      // Collection validated that every harvested schema has a source.
      const source = entry.sources[schema.name] as string
      lines.push(...renderTool(schema, source))
    }
    if (entry.note) lines.push(entry.note, '')
  }
  return lines.join('\n')
}

/** CLI entry: default writes the catalog, `--check` fails if the committed copy
 * is stale. Guarded behind an entry-point check so importing this module for
 * tests neither regenerates the committed file nor calls process.exit. */
async function main(): Promise<void> {
  const content = render(await collectToolCatalog())
  if (process.argv.includes('--check')) {
    let committed: string | null = null
    try {
      committed = readFileSync(resolve(root, OUT), 'utf8')
    } catch {
      // Only ENOENT (not yet generated) is expected; a present-but-unreadable
      // file is not a state this repo produces. Either way the remedy is the
      // same — regenerate — so treat a read failure as "stale".
      committed = null
    }
    if (committed === content) {
      console.log(`gen-tool-catalog: ${OUT} is up to date.`)
      process.exit(0)
    }
    console.error(`gen-tool-catalog: ${OUT} is stale. Run \`pnpm run gen-tool-catalog\` and commit ${OUT}.`)
    const committedLines = committed?.split('\n') ?? []
    const generatedLines = content.split('\n')
    const lineCount = Math.max(committedLines.length, generatedLines.length)
    for (let index = 0; index < lineCount; index += 1) {
      if (committedLines[index] === generatedLines[index]) continue
      console.error(`gen-tool-catalog: first difference at line ${index + 1}`)
      console.error(`  committed: ${JSON.stringify(committedLines[index])}`)
      console.error(`  generated: ${JSON.stringify(generatedLines[index])}`)
      break
    }
    process.exit(1)
  }

  writeFileSync(resolve(root, OUT), content)
  console.log(`gen-tool-catalog: wrote ${OUT}.`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  await main()
}
