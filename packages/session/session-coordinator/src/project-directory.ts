/** Read and select a local short-drama project for a verified Main request. */
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'

const bindingSchema = z.object({
  jubian_script_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  project_bible: z.object({ title: z.string().trim().min(1).max(160).optional() }).optional(),
})
const maximumProjectDirectories = 64
const maximumConfigBytes = 1024 * 1024
const introduction = /^(?:(?:接下来|然后|今天)(?:要|请)?|请|麻烦|帮我|先|给|用|按|把|将|直接|无人值守|从主会话|在主会话(?:里)?|在|继续)*/u
const production = /^\s*(?:制作|生成|做|完成|派发|启动|开始|《|第)/u
const qualifiedProduction = /^(?:按|照|用|使用).{1,90}无人值守(?:制作|生成|做完|完成)/u

type ProjectDirectory = { readonly path: string; readonly id: number; readonly names: readonly string[] }

/** Read existing configured project roots; unbound workspaces and ordinary folders are not candidates. */
async function projectDirectory(path: string): Promise<ProjectDirectory | undefined> {
  const config = join(path, 'project_config.json')
  let entry
  try { entry = await lstat(config) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  if (!entry.isFile() || entry.size > maximumConfigBytes || await realpath(config) !== config) {
    throw new ToolArgsError(['这个剧变项目的本地配置无法安全读取。请核对项目目录。'])
  }
  let parsed: unknown
  try { parsed = JSON.parse(await readFile(config, 'utf8')) }
  catch (_error) { throw new ToolArgsError(['这个剧变项目的本地配置无法读取。请核对项目目录。']) }
  const binding = bindingSchema.safeParse(parsed)
  if (!binding.success) return undefined
  const title = binding.data.project_bible?.title
  return { path, id: binding.data.jubian_script_id, names: title === undefined ? [basename(path)] : [basename(path), title] }
}

/**
 * Use explicit local project names or IDs to route a new short-drama assignment without a model-supplied path.
 * A single configured child can serve an unnamed production request. Discovery never creates or binds a project.
 * @param workspace - Main's actual working directory.
 * @param message - Verified local human input before the worker relay.
 * @param previousDirectory - Earlier directory of the same task, when available.
 * @returns Canonical project root, or undefined when the request can use ordinary workspace routing.
 */
export async function shortDramaProjectDirectory(workspace: string, message: UserMessage,
  previousDirectory?: string): Promise<string | undefined> {
  if (message.source.kind !== 'user' || 'principal' in message.source) return undefined
  const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  const first = text.split(/[。！？；;\n]/u, 1)[0] as string
  if (!production.test(first.replace(introduction, '')) && !qualifiedProduction.test(first)) return undefined
  const synopsis = text.slice(0, 1200)
  const ids = new Set([...synopsis.matchAll(/剧变项目[\s编号ID：:#]*(\d+)(?!\d)/giu)].map(item => item[1]))
  const titles = new Set([...synopsis.matchAll(/《([^》]{1,160})》/gu)].map(item => item[1]?.trim()))
  if (ids.size > 1 || (ids.size === 0 && titles.size > 1)) {
    throw new ToolArgsError(['请先为本次制作确认一个剧变项目。'])
  }
  const id = ids.values().next().value
  const title = titles.size === 1 ? titles.values().next().value : undefined
  const root = await realpath(workspace).catch(() => undefined)
  if (root === undefined) return undefined
  const direct = await projectDirectory(root)
  const matches = (project: ProjectDirectory): boolean => (id === undefined || String(project.id) === id)
    && (title === undefined || project.names.includes(title))
  const previousPath = previousDirectory === undefined ? undefined : await realpath(previousDirectory).catch(() => undefined)
  if (previousPath !== undefined && previousPath !== root) {
    const previous = await projectDirectory(previousPath)
    if (previous !== undefined && matches(previous)) return previousPath
  }
  if (direct !== undefined && matches(direct)) return root
  const workshop = join(root, 'short-drama')
  let children
  try { children = await lstat(workshop) }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
  if (!children.isDirectory() || await realpath(workshop) !== workshop) {
    throw new ToolArgsError(['无法安全读取当前工作区的短剧目录，请指定已核对的项目工作区。'])
  }
  const entries = await readdir(workshop, { withFileTypes: true })
  if (entries.length > maximumProjectDirectories) throw new ToolArgsError(['当前工作区的短剧目录太多，请指定一个项目工作区。'])
  const projects: ProjectDirectory[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(workshop, entry.name)
    if (await realpath(path) !== path) continue
    const project = await projectDirectory(path)
    if (project !== undefined) projects.push(project)
  }
  if (projects.length === 0) return undefined
  const candidates = projects.filter(matches)
  if (candidates.length !== 1) {
    throw new ToolArgsError(['请确认一个现有短剧项目，提供项目全名或剧变项目 ID；同名项目请提供项目目录。'])
  }
  return candidates[0]?.path
}
