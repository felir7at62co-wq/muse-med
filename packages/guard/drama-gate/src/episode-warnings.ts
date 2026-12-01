/** Persist informational tool results after exact project and episode identification. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

interface Scope { project: string; episode: string; script: string; packageSha?: string }
const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
const row = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const owns = (root: string, target: string) => {
  const part = relative(root, target)
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep)
}
function number(value: unknown): string | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const numeric = Number(value)
  return /^\d+$/u.test(String(value)) && Number.isSafeInteger(numeric) && numeric > 0 ? String(numeric) : undefined
}

async function smallFile(project: string, filename: string): Promise<Buffer | undefined> {
  try {
    const info = await lstat(filename)
    if (!info.isFile() || info.size > 8 * 1024 * 1024 || !owns(project, await realpath(filename))) return undefined
    return await readFile(filename)
  } catch { return undefined }
}
async function scriptOwner(project: string): Promise<string | undefined> {
  const bytes = await smallFile(project, resolve(project, 'project_config.json'))
  if (!bytes) return undefined
  const config = row(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')))
  const ids = [config.script_id, config.jubian_script_id].filter(value => value !== undefined).map(number)
  return new Set(ids).size === 1 ? ids[0] : undefined
}
async function packageHash(project: string, episode: string, script: string): Promise<string | undefined> {
  const bytes = await smallFile(project, resolve(project, 'episode_packages', episode, 'package.json'))
  if (!bytes) return undefined
  const manifest = row(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')))
  if (number(manifest.episode) !== String(Number(episode))
    || (manifest.script_id !== undefined && number(manifest.script_id) !== script)) return undefined
  return hash(bytes)
}

/**
 * Capture the episode package revision before dispatch.
 * @param raw - Tool arguments with episode or episode_number.
 * @param projectPath - Identified project root.
 * @param workspace - Workspace that contains the project.
 * @returns The verified project and episode identity when available.
 */
export async function captureWarningScope(raw: unknown, projectPath: string | undefined,
  workspace: string | undefined): Promise<Scope | undefined> {
  if (!projectPath || !workspace) return undefined
  const args = row(raw), indices = [args.episode, args.episode_number].filter(value => value !== undefined).map(number)
  if (!indices[0] || indices[0].length > 6 || new Set(indices).size !== 1) return undefined
  const episode = indices[0].padStart(2, '0')
  const project = await realpath(projectPath)
  if (!owns(await realpath(workspace), project)) return undefined
  const script = await scriptOwner(project)
  if (!script || args.script_id !== undefined && number(args.script_id) !== script) return undefined
  const packageSha = await packageHash(project, episode, script)
  return { project, episode, script, ...(packageSha === undefined ? {} : { packageSha }) }
}

/**
 * Atomically save one immutable record per warning.
 * @param scope - Verified project and episode identity captured before dispatch.
 * @param raw - Result from the registered tool.
 * @param gateNote - Additional notice issued by the workflow guard for this call.
 */
export async function recordEpisodeWarnings(scope: Scope, raw: unknown, gateNote?: string): Promise<void> {
  const result = row(raw)
  if (result.script_id !== undefined && number(result.script_id) !== scope.script
    || result.episode !== undefined && number(result.episode) !== String(Number(scope.episode))) return
  const warnings: readonly unknown[] = Array.isArray(result.warnings) ? result.warnings : []
  const notes = [...new Set([...warnings, gateNote]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim()))]
  if (!notes.length || await scriptOwner(scope.project) !== scope.script) return
  if (scope.packageSha && await packageHash(scope.project, scope.episode, scope.script) !== scope.packageSha) return
  const delivered = row(result.delivery_package)
  const file = delivered.video ?? result.output
  let outputSha: string | undefined
  if (typeof file === 'string' && file) {
    if (!isAbsolute(file)) return
    const canonical = await realpath(file)
    if (!owns(scope.project, canonical) || !(await lstat(canonical)).isFile()) return
    const stream = createReadStream(canonical), digest = createHash('sha256')
    for await (const chunk of stream) digest.update(chunk as Buffer)
    outputSha = digest.digest('hex')
    if (delivered.sha256 !== undefined && delivered.sha256 !== outputSha) return
  }
  if (!outputSha && !scope.packageSha) return
  let directory = scope.project
  for (const part of ['video_tasks', 'episode-warnings', 'EP' + scope.episode]) {
    directory = resolve(directory, part)
    await mkdir(directory, { recursive: true })
    if (!owns(scope.project, await realpath(directory)) || (await lstat(directory)).isSymbolicLink()) return
  }
  for (const warning of notes) {
    const body = JSON.stringify({ script_id: scope.script, episode: scope.episode, warnings: [warning],
      ...(scope.packageSha ? { package_sha256: scope.packageSha } : {}), ...(outputSha ? { output_sha256: outputSha } : {}) })
    const target = resolve(directory, hash(body) + '.json'), temporary = resolve(directory, '.' + randomUUID() + '.tmp')
    await writeFile(temporary, body, { flag: 'wx', mode: 0o600, flush: true })
    try { await link(temporary, target) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    finally { await unlink(temporary) }
  }
}
