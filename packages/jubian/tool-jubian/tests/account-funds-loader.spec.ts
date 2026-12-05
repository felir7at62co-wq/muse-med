/**
 * The read-only account money query in the real tool composition: the stored 剧变 sign-in from the credentials row, the
 * Jubian tool row, and the optional Muse account service.
 */
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { join } from 'node:path'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { MuseCreditMe } from '@deepseek-ai/dsh-muse-account'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const credit: MuseCreditMe = { mode: 'enforce', total_fen: 20_000, used_fen: 5_000, left_fen: 15_000, lead_name: null, admin: false,
  group: null, dept: null, dept_name: null, by_kind: [], week_fen: 0, days_left: null }

it.each([
  ['with a project and a Muse account', true],
  ['without a project or Muse account', false],
])('reads the 剧变 balance and Muse quota %s without reserving or charging', async (_name, full) => {
  const sent: { path: string; authorization: string | null }[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const target = new URL(url instanceof Request ? url.url : url.toString())
    expect(init?.method).toBe('GET')
    const path = target.pathname.replace(/^\/prod-api/u, '') + target.search
    sent.push({ path, authorization: new Headers(init?.headers).get('authorization') })
    if (path === '/getInfo') return Response.json({ code: 200, msg: '操作成功', user: { userId: 91, userName: 'editor-a', nickName: '编辑甲' } })
    if (path === '/quota/account/listUser?userId=91&pageNum=1&pageSize=10') {
      return Response.json({ code: 200, total: 1, rows: [{ userId: 91, totalAmount: 900, remainingAmount: '300.5', withholdAmount: 20 }] })
    }
    throw new Error(`Unexpected provider request: ${path}`)
  })
  try {
    const { ctx, home } = await configurationFixture({ hmr: false, rows: [
      { id: 'tool-executor-native', name: 'cordis:native-executor' },
      { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'stored-token' } },
      { id: 'drama-settings', name: 'cordis:drama' },
    ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, drama: DramaSettings } })
    if (full) ctx.provide('museAccount', { credit: async () => credit } as never)
    const ledgerRoot = join(home, 'ledger')
    await ctx.plugin(Jubian, { ledgerRoot, workspaceSecrets: false })
    const result = await executeModelToolFixture(ctx, { callId: ToolCallId('funds'), name: 'jubian_budget',
      arguments: { action: 'funds', ...(full ? { script_id: 2708 } : {}) }, signal: new AbortController().signal })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    expect(result.value).toMatchObject({
      jubian_account: { status: 'read', user_id: 91, user_name: 'editor-a', nick_name: '编辑甲' },
      jubian: { status: 'read', source: 'quota-row', available_cny: 280.5, remaining_cny: 300.5, withheld_cny: 20, total_cny: 900 },
      muse: full ? { status: 'read', mode: 'enforce', left_cny: 150, used_cny: 50, total_cny: 200 }
        : { status: 'unavailable', code: 'not-installed' },
    })
    expect(JSON.stringify(result)).not.toContain('stored-token')
    if (full) expect(result.value).toMatchObject({ budget: { script_id: 2708 } })
    else expect(result.value).not.toHaveProperty('budget')
    expect(sent).toEqual([
      { path: '/getInfo', authorization: 'Bearer stored-token' },
      { path: '/quota/account/listUser?userId=91&pageNum=1&pageSize=10', authorization: 'Bearer stored-token' },
    ])
    expect(await new JubianLedger({ root: ledgerRoot }).records()).toEqual([])
    if (!full) {
      const read = await executeModelToolFixture(ctx, { callId: ToolCallId('read'), name: 'jubian_budget',
        arguments: { action: 'read' }, signal: new AbortController().signal })
      expect(read.isError).toBe(true)
      expect(JSON.stringify(read.content)).toContain('Budget read requires script_id.')
    }
  } finally {
    fetch.mockRestore()
  }
})
