/** Reduce an unwrapped official write response to the identifiers safe to retain in a local claim. */
import { z } from 'zod'
import { changeName, prepareOfficialChange, type OfficialChange } from './official-change-input.ts'
import { rejectedOfficialRow } from './official-read.ts'
import { OfficialMcpError } from './official-transport.ts'

const id = z.union([z.int().positive(), z.string().regex(/^[1-9][0-9]{0,39}$/u)]).transform(String)
const ids = z.array(id).min(1).max(50).refine(values => new Set(values).size === values.length)
const count = z.int().positive().max(50)
const taskStates = new Set(['queued', 'submit', 'running', 'succeeded'])
type Row = Record<string, unknown>
type Change = ReturnType<typeof prepareOfficialChange>

function invalid(): never {
  throw new OfficialMcpError('JUBIAN_MCP_PROTOCOL')
}

function record(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid()
  const item: Row = Object.fromEntries(Object.entries(value))
  if (rejectedOfficialRow(item) || 'data' in item || 'errors' in item || 'taskIds' in item || 'tasks' in item
    || ('failedCount' in item && item.failedCount !== 0)
    || ('taskStatus' in item && (typeof item.taskStatus !== 'string' || !taskStates.has(item.taskStatus)))) invalid()
  return item
}

function equalIds(actual: string[], expected: number[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === String(expected[index]))
}

function matchScope(row: Row, change?: Change) {
  const scope = z.object({
    scriptId: id.optional(), projectId: id.optional(), episodeId: id.optional(), storyboardId: id.optional(),
  }).parse(row)
  if (scope.scriptId && scope.projectId && scope.scriptId !== scope.projectId) invalid()
  if (!change) return
  const { args } = change
  if ('scriptId' in args && ((scope.scriptId && String(args.scriptId) !== scope.scriptId)
    || (scope.projectId && String(args.scriptId) !== scope.projectId))) invalid()
  if ('episodeId' in args && args.episodeId && scope.episodeId && String(args.episodeId) !== scope.episodeId) invalid()
  if ('storyboardId' in args && args.storyboardId && scope.storyboardId && String(args.storyboardId) !== scope.storyboardId) invalid()
}

function receipt(name: ReturnType<typeof changeName>, data: unknown, change?: Change): object {
  const item = record(data)
  matchScope(item, change)
  if (name !== 'generate_image' && name !== 'generate_video' && 'taskId' in item) invalid()
  switch (name) {
    case 'create_workflow_project': {
      if (change?.name === name && item.scriptName !== undefined && item.scriptName !== change.args.scriptName) invalid()
      return { projectId: id.parse(item.projectId) }
    }
    case 'create_storyboards': {
      const n = count.parse(item.createdCount)
      if ('storyboardIds' in item || !Array.isArray(item.storyboards) || item.storyboards.length !== n
        || (change?.name === name && change.args.storyboards.length !== n)) invalid()
      const storyboardIds = ids.parse(item.storyboards.map((value, index) => {
        const card = record(value)
        matchScope(card, change)
        if (change?.name === name) {
          const expected = change.args.storyboards[index]
          if ((expected?.storyboardName !== undefined && card.storyboardName !== expected.storyboardName)
            || (expected?.sortOrder !== undefined && card.sortOrder !== expected.sortOrder)) invalid()
        }
        return card.storyboardId
      }))
      return { storyboardIds }
    }
    case 'update_storyboard':
      if (item.success !== true) invalid()
      return { scriptId: id.parse(item.scriptId), storyboardId: id.parse(item.storyboardId) }
    case 'batch_update_storyboard_model': {
      const result = z.object({ scriptId: id, storyboardIds: ids, standardId: id }).parse(item)
      if (count.parse(item.updatedCount) !== result.storyboardIds.length
        || (change?.name === name && (result.standardId !== String(change.args.standardId)
          || !equalIds(result.storyboardIds, change.args.storyboardIds)))) invalid()
      return result
    }
    case 'add_storyboard_materials': {
      const addedCount = count.parse(item.addedCount)
      if (!Array.isArray(item.materials) || item.materials.length !== addedCount
        || (change?.name === name && change.args.materials.length !== addedCount)) invalid()
      const seen = new Set<string>()
      const versions = new Set<string>()
      for (const value of item.materials) {
        const material = record(value)
        matchScope(material, change)
        if (material.assetMaterialId !== undefined) {
          const version = id.parse(material.assetMaterialId)
          if (versions.has(version) || (change?.name === name &&
            !change.args.materials.some(input => String(input.assetMaterialId) === version))) invalid()
          versions.add(version)
        }
        if (typeof material.materialKey !== 'string' || !material.materialKey.trim() || seen.has(material.materialKey)
          || !['image', 'audio', 'video'].some(type => type === material.materialType)) invalid()
        seen.add(material.materialKey)
      }
      if (versions.size && versions.size !== addedCount) invalid()
      return { storyboardId: id.parse(item.storyboardId), addedCount }
    }
    case 'generate_video': {
      if ('storyboardId' in item || 'assetId' in item) invalid()
      const result = z.object({ taskId: id, scriptId: id.optional(), storyboardIds: ids.optional() }).parse(item)
      if (change?.name === name && result.storyboardIds && !equalIds(result.storyboardIds, change.args.storyboardIds)) invalid()
      return result
    }
    case 'generate_image': {
      if ('storyboardIds' in item) invalid()
      const result = z.object({ taskId: id, assetId: id.optional(), scriptId: id.optional(), storyboardId: id.optional() }).parse(item)
      if ((result.storyboardId && result.assetId) || (change?.name === name &&
        (change.args.scene === 'workflow' ? !result.assetId : result.assetId !== undefined))) invalid()
      return result
    }
  }
}

/**
 * Return only validated ID fields or counts. A generation task ID does not prove completion or settlement.
 * @param name - Exact dispatched operation.
 * @param data - Official response after transport and business envelope handling.
 * @param change - When supplied, require the response to match the proposal's IDs, scope and cardinality.
 * @returns A minimal receipt containing only positive decimal identifiers and the material count when applicable.
 * @throws {OfficialMcpError} JUBIAN_MCP_PROTOCOL for ambiguous or partial responses. Preserve the claim without resending.
 */
export function summarizeOfficialChange(name: string, data: unknown, change?: OfficialChange): object {
  const operation = changeName(name)
  try {
    if (change && name !== change.name) invalid()
    return receipt(operation, data, change && prepareOfficialChange(name, change.args))
  } catch {
    // A provider reply or validation exception may contain the original prompt, source URL or credential.
    invalid()
  }
}
