/**
 * Guarantee tests for the tool-schema catalog generator (`scripts/gen-tool-catalog.ts`).
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import ScheduleService from '@deepseek-ai/dsh-schedule'
import {
  assertManifestComplete,
  assertToolsHarvested,
  collectToolCatalog,
  render,
  type ToolCatalog,
  type ToolPackage,
} from '../../../../scripts/gen-tool-catalog.ts'

/** JSON Schema shape enough to reach the values AST extraction can't. */
interface JsonSchema {
  type: string
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
  enum?: string[]
  required?: string[]
}

describe('gen-tool-catalog collectToolCatalog', () => {
  it('boots every shipped tool package and harvests its model-facing schemas', async () => {
    const catalog = await collectToolCatalog()
    const names = catalog.flatMap(entry => entry.schemas.map(s => s.name)).sort()
    expect(names).toEqual([
      'apply_patch', 'ask_user_question', 'audio_transcribe', 'bash', 'bash',
      'bgm_match', 'cordis_inspect_list', 'cordis_inspect_query', 'create_goal', 'create_worktree',
      'data_station_adx_board', 'data_station_douyin_clips', 'data_station_douyin_curve', 'data_station_novel', 'data_station_rank', 'data_station_requeue', 'data_station_search',
      'douyin_download', 'drama_assets', 'drama_bgm', 'drama_character_reference_project', 'drama_character_reference_view', 'drama_character_references',
      'drama_draft_dir', 'drama_hit_queue', 'drama_project', 'drama_render', 'drama_script_download', 'drama_script_search', 'drama_shell_upload', 'drama_shot', 'drama_spend_query', 'drama_tos_upload', 'drama_video',
      'edit', 'episode_subtitles', 'exit_plan_mode', 'get_goal', 'glob', 'grep',
      'image_contact_sheet', 'interrupt_agent',
      'job_kill', 'job_list', 'job_output', 'jubian_asset',
      'jubian_budget', 'jubian_catalog', 'jubian_character_reference_authorize', 'jubian_claim', 'jubian_find',
      'jubian_manuscript', 'jubian_media', 'jubian_model', 'jubian_organize', 'jubian_project', 'jubian_snatch', 'jubian_storyboard',
      'jubian_video', 'jubian_video_model', 'jubian_video_review', 'jubian_watch', 'list_agents',
      'list_mcp_resource_templates', 'list_mcp_resources', 'list_subagent_models', 'load_workspace_dependencies', 'lsp',
      'muse_asset_generate', 'muse_asset_manifest', 'muse_connector_token', 'muse_console_change', 'muse_console_read',
      'muse_feedback_download', 'muse_feedback_status', 'muse_feedback_submit', 'muse_kb', 'muse_production',
      'muse_script_fetch', 'muse_script_hand_in', 'office_convert',
      'office_recalculate',
      'office_render', 'plugin_manager', 'plugin_market', 'present', 'propose_action',
      'pwsh', 'pwsh', 'ralph', 'read', 'read_image',
      'read_mcp_resource', 'run_code', 'schedule_create', 'schedule_edit', 'schedule_list',
      'schedule_view', 'screenplay_project', 'send_message', 'session_event_read', 'session_event_search',
      'session_event_trace', 'session_search', 'session_trace', 'skill', 'skill_catalog', 'stagehand_act',
      'stagehand_extract', 'stagehand_navigate', 'stagehand_observe', 'stagehand_screenshot', 'stagehand_tabs',
      'str_replace_editor', 'subagent', 'subagent_oar', 'team_task_create', 'team_task_get',
      'team_task_list', 'team_task_update', 'terminal_close', 'terminal_list', 'terminal_open',
      'terminal_read', 'terminal_send', 'terminal_signal', 'todo_update', 'todo_write',
      'tool_context', 'tool_search', 'update_goal', 'user_terminal_list', 'user_terminal_read',
      'video_audio_clip', 'video_contact_sheet', 'video_inspect', 'video_ocr', 'wait_agent', 'web_fetch',
      'web_search', 'workflow', 'working_directory', 'write',
    ])
    // Every tool carries a JSON-Schema `parameters` object (what the model sees).
    for (const entry of catalog) {
      for (const schema of entry.schemas) {
        expect((schema.parameters as unknown as JsonSchema).type).toBe('object')
      }
    }
    const directory = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-working-directory')
    expect(directory?.sources.working_directory).toBe('packages/session/tool-working-directory/src/index.ts')
    const parameters = directory?.schemas[0]?.parameters
    expect(parameters).toHaveProperty('properties.cd.type', 'string')
    expect(parameters?.required ?? []).not.toContain('cd')
    const jubian = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-jubian')
    expect(jubian?.sources.jubian_video_review).toBe('packages/jubian/tool-jubian/src/video-recovery-config.ts')
    expect(jubian?.schemas.find(schema => schema.name === 'jubian_video_review')?.parameters).toMatchObject({
      properties: { action: { enum: ['read', 'approve', 'reject'] } }, required: ['action', 'idempotency_key'],
    })
  })

  it('resolves a runtime-spread enum to its literal members (the payoff over AST)', async () => {
    const catalog = await collectToolCatalog()
    const todo = catalog
      .flatMap(entry => entry.schemas)
      .find(s => s.name === 'todo_write')
    // `todo-todo` writes `enum: [...STATUSES]` — a source AST would see the
    // spread, not the values. Booting yields the shipped enum literals.
    const status = (((todo?.parameters as unknown as JsonSchema).properties?.todos)?.items)?.properties?.status
    expect(status?.enum).toEqual(['pending', 'in_progress', 'completed'])
  })

  it('attributes each harvested tool with its registering plugin source', async () => {
    const catalog = await collectToolCatalog()
    const ptc = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-executor-ptc')
    expect(ptc?.sources.run_code).toBe('packages/core/tool-executor-ptc/src/ptc.ts')
    const bash = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-bash')
    expect(bash?.sources.bash).toBe('packages/shell/tool-bash/src/index.ts')
    const control = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-subagent-control')
    expect(control?.sources).toEqual({
      interrupt_agent: 'packages/subagent/tool-subagent-control/src/index.ts',
      list_agents: 'packages/subagent/tool-subagent-control/src/list-agents.ts',
      send_message: 'packages/subagent/tool-subagent-control/src/index.ts',
      wait_agent: 'packages/subagent/tool-subagent-control/src/wait-agent.ts',
    })
    const compiler = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-shot-script')
    expect(compiler?.sources.muse_production).toBe('packages/drama/tool-shot-script/src/production.ts')
    const account = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-muse-account')
    expect(account?.sources.muse_asset_manifest).toBe('packages/host/muse-account/src/asset-card.ts')
    expect(account?.sources.muse_console_change).toBe('packages/host/muse-account/src/console-tools.ts')
    expect(account?.sources).not.toHaveProperty('muse_asset_card')
    expect(account?.sources).not.toHaveProperty('muse_console_card')
    expect(account?.schemas.find(schema => schema.name === 'muse_asset_manifest')?.parameters).toMatchObject({
      properties: { pick: { required: ['id', 'n'] } },
    })
    expect(account?.schemas.find(schema => schema.name === 'muse_connector_token')?.parameters).toMatchObject({
      properties: { action: { enum: ['save'] } },
    })
  })

  it('lists Schedule prompt dependencies and reads delivery limits from Schedule Config', async () => {
    const config = vi.spyOn(ScheduleService, 'Config').mockReturnValue({ newSessionIntervalSeconds: 900 })
    try {
      const catalog = await collectToolCatalog()
      const schedule = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-schedule')
      expect(schedule?.requires).toEqual(['ctx.tools', 'ctx.schedule', 'ctx.systemPrompt'])
      expect(config).toHaveBeenCalledWith({})
      expect(schedule?.schemas.find(schema => schema.name === 'schedule_create')?.parameters).toMatchObject({
        properties: { target: { description: expect.stringContaining('at most once every 15 minutes') as string } },
      })
    } finally {
      config.mockRestore()
    }
  })

  it('harvests search tools without depending on the generator process PATH', async () => {
    const oldPath = process.env.PATH
    try {
      process.env.PATH = ''
      const catalog = await collectToolCatalog()
      const search = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-fs-search')
      expect(search?.schemas.map(s => s.name).sort()).toEqual(['glob', 'grep'])
    } finally {
      if (oldPath === undefined) delete process.env.PATH
      else process.env.PATH = oldPath
    }
  })

  it('records the shipped `subagent_fork` alias in a note (config-driven tool name)', async () => {
    // `tool-subagent`'s registered name is the load-time `toolName` config, so the shipped
    // agents surface this one package as both `subagent` and `subagent_fork`.
    const catalog = await collectToolCatalog()
    const subagent = catalog.find(entry => entry.pkg === '@deepseek-ai/dsh-tool-subagent')
    expect(subagent?.schemas.map(s => s.name)).toEqual(['list_subagent_models', 'subagent'])
    expect(subagent?.note).toMatch(/subagent_fork/)
  })
})

describe('gen-tool-catalog assertManifestComplete', () => {
  it('skips only leftover build and dependency directories and refuses an empty scan', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-tool-catalog-'))
    const group = join(root, 'packages', 'fixture')
    try {
      for (const path of ['tool-built/lib', 'tool-deps/node_modules', 'tool-both/lib', 'tool-both/node_modules']) {
        mkdirSync(join(group, path), { recursive: true })
      }
      expect(() => { assertManifestComplete([], root) }).toThrow(/no tool packages found/)
      mkdirSync(join(group, 'tool-empty'))
      mkdirSync(join(group, 'tool-built', 'src'))
      writeFileSync(join(group, 'tool-deps', 'package.json'), '{')
      writeFileSync(join(group, 'tool-both', 'tsconfig.json'), '{}')
      writeFileSync(join(group, 'tool-empty', 'lib'), 'file')
      mkdirSync(join(group, 'tool-new'))
      expect(() => { assertManifestComplete([], root) }).toThrow(
        /not in the boot manifest: tool-both, tool-built, tool-deps, tool-empty, tool-new\./,
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('passes when the manifest lists every on-disk tool package (the default)', () => {
    expect(() => { assertManifestComplete() }).not.toThrow()
  })

  it('throws, naming the omitted package, when a tool package is missing from the manifest', () => {
    // An empty manifest scanned against the real tree: every `tool-*` package
    // is unlisted, so the guard must fire and name them.
    expect(() => { assertManifestComplete([]) }).toThrow(/not in the boot manifest/)
    expect(() => { assertManifestComplete([]) }).toThrow(/tool-bash/)
  })
})

describe('gen-tool-catalog assertToolsHarvested', () => {
  const entry: ToolPackage = {
    pkg: '@deepseek-ai/dsh-tool-demo',
    dir: 'tool-demo',
    source: 'packages/demo/tool-demo/src/index.ts',
    requires: ['ctx.tools', 'ctx.somethingUnmounted'],
    writes: ['tool/result'],
    mount: () => Promise.resolve(),
  }

  it('accepts a boot that registered at least one tool', () => {
    expect(() => { assertToolsHarvested(entry, 1) }).not.toThrow()
  })

  it('throws, naming the package and its requirements, when a boot registers nothing', () => {
    // The failure this guards is silent by construction: the package is in the
    // manifest, its plugin merely stays PENDING on an unmounted service, and the
    // catalog would ship without its tools while every gate stays green.
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/@deepseek-ai\/dsh-tool-demo booted without registering a single tool/)
    expect(() => { assertToolsHarvested(entry, 0) }).toThrow(/ctx.somethingUnmounted/)
  })
})

describe('gen-tool-catalog render', () => {
  it('emits a package heading, a tool heading, and a json schema fence', () => {
    const catalog: ToolCatalog = [
      {
        pkg: '@deepseek-ai/dsh-tool-demo',
        sources: { demo: 'packages/demo/tool-demo/src/index.ts' },
        requires: ['ctx.tools'],
        writes: ['tool/result'],
        schemas: [{ name: 'demo', description: 'A demo tool.', parameters: { type: 'object', properties: {} } }],
      },
    ]
    const md = render(catalog)
    expect(md).toContain('| `@deepseek-ai/dsh-tool-demo` | `demo` | `ctx.tools` | `tool/result` |')
    expect(md).toContain('## `@deepseek-ai/dsh-tool-demo`')
    expect(md).toContain('### `demo`')
    expect(md).toContain('A demo tool.')
    expect(md).toContain('```json')
    expect(md).toContain('Source: [`packages/demo/tool-demo/src/index.ts`]')
  })
})
