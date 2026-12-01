/** Workspace credential precedence, bounded lookup and live edits. */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuredJubianClient, workspaceJubianClient, workspacePipelineToken } from '../src/workspace.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn(original.readFile) }
})

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function fixture(body: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'jubian-workspace-'))
  roots.push(root)
  await mkdir(join(root, '.agents/secrets'), { recursive: true })
  await writeFile(join(root, '.agents/secrets/pipeline.env'), body)
  return root
}

describe('workspacePipelineToken', () => {
  it('stops at the filesystem root after one unavailable secret file', async () => {
    const read = vi.mocked(readFile)
    read.mockClear()
    read.mockRejectedValueOnce(new Error('fixture has no root secret'))
    const root = parse(tmpdir()).root
    expect(await workspacePipelineToken(root)).toBe('')
    expect(read).toHaveBeenCalledExactlyOnceWith(join(root, '.agents/secrets/pipeline.env'), 'utf8')
  })

  it('reads the nearest readable file and prefers an admin value over the legacy value', async () => {
    const root = await fixture('JUBIANAI_TOKEN=legacy\nJUBIANAI_ADMIN_TOKEN="admin"\n')
    const child = join(root, 'project')
    await mkdir(child)
    expect(await workspacePipelineToken(child)).toBe('admin')
    await mkdir(join(child, '.agents/secrets'), { recursive: true })
    await writeFile(join(child, '.agents/secrets/pipeline.env'), "JUBIANAI_ADMIN_TOKEN=''\nJUBIANAI_TOKEN='nearest'\n")
    expect(await workspacePipelineToken(child)).toBe('nearest')
    await writeFile(join(child, '.agents/secrets/pipeline.env'), 'UNRELATED=value\n')
    expect(await workspacePipelineToken(child)).toBe('')
  })

  it('continues past an unreadable file and stops after twelve directories', async () => {
    const root = await fixture('JUBIANAI_TOKEN=parent\n')
    const child = join(root, 'child')
    await mkdir(join(child, '.agents/secrets/pipeline.env'), { recursive: true })
    expect(await workspacePipelineToken(child)).toBe('parent')
    const eleven = join(root, ...Array.from({ length: 11 }, (_, index) => `level-${index}`))
    await mkdir(join(eleven, 'last'), { recursive: true })
    expect(await workspacePipelineToken(eleven)).toBe('parent')
    expect(await workspacePipelineToken(join(eleven, 'last'))).toBe('')
  })
})

describe('workspaceJubianClient', () => {
  it('uses the credential store first, honors disabled workspace secrets and reads live changes', async () => {
    const root = await fixture('JUBIANAI_TOKEN=workspace-a\n')
    const authorization: string[] = []
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      authorization.push(new Headers(init?.headers).get('Authorization') ?? '')
      return new Response('{"code":200,"data":{}}')
    }
    const credential = vi.fn(async () => 'stored')
    const subject = workspaceJubianClient({ credential, fetch }, true, root)
    await subject.request({ method: 'GET', path: '/fixture' })
    credential.mockResolvedValue(' ')
    await subject.request({ method: 'GET', path: '/fixture' })
    await writeFile(join(root, '.agents/secrets/pipeline.env'), 'JUBIANAI_TOKEN=workspace-b\n')
    await subject.request({ method: 'GET', path: '/fixture' })
    await expect(workspaceJubianClient({ credential, fetch }, false, root)
      .request({ method: 'GET', path: '/fixture' })).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
    expect(authorization).toEqual(['Bearer stored', 'Bearer workspace-a', 'Bearer workspace-b'])
    expect(credential).toHaveBeenCalledTimes(4)
  })
})

it('resolves shared plugin transport settings and retains workspace credential precedence', async () => {
  const root = await fixture('JUBIANAI_TOKEN=workspace\n')
  const requests: { url: string; authorization: string }[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    requests.push({ url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
      authorization: new Headers(init?.headers).get('Authorization') ?? '' })
    return new Response('{"code":200,"data":{}}')
  })
  try {
    await configuredJubianClient(async () => '', {}, root).request({ method: 'GET', path: '/fixture' })
    await configuredJubianClient(async () => 'stored', { baseUrl: 'https://example.invalid/api', timeoutMs: 1000,
      workspaceSecrets: false }, root).request({ method: 'GET', path: '/fixture' })
    await expect(configuredJubianClient(async () => '', { workspaceSecrets: false }, root)
      .request({ method: 'GET', path: '/fixture' })).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
    expect(requests).toEqual([
      { url: 'https://web.jubianai.net/prod-api/fixture', authorization: 'Bearer workspace' },
      { url: 'https://example.invalid/api/fixture', authorization: 'Bearer stored' },
    ])
    expect(() => configuredJubianClient(async () => 'stored', { timeoutMs: 0 }, root)).toThrow('timeoutMs')
  } finally { transport.mockRestore() }
})

it('passes a configured response byte cap through to the transport', async () => {
  const root = await fixture('JUBIANAI_TOKEN=workspace\n')
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{"code":200,"data":{}}'))
  try {
    await configuredJubianClient(async () => 'stored', { maxResponseBytes: 64 }, root)
      .request({ method: 'GET', path: '/fixture' })
    await expect(configuredJubianClient(async () => 'stored', { maxResponseBytes: 8 }, root)
      .request({ method: 'GET', path: '/fixture' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(() => configuredJubianClient(async () => 'stored', { maxResponseBytes: 0 }, root)).toThrow('maxResponseBytes')
  } finally { transport.mockRestore() }
})
