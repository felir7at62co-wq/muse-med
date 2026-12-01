/**
 * Bundled `visualize` skill provider: the fragment-authoring contract the
 * model loads before its first `visualize` call. Mirrors the official
 * `dsh-skill-badge` provider shape — one bundled candidate whose body ships
 * in this package's `assets/`. The body ends with the active card style's
 * guide and the user's style files (style-guide.ts), read on every load so an
 * edited style file applies from the next skill load on.
 *
 * @module @nagi-ovo/dsh-visualize/skill
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillProvider,
} from '@deepseek-ai/dsh-skill'
import { activeStyleSection, type StyleFileLocations } from './style-guide.ts'
import { DEFAULT_STYLE, type StyleId } from './style.ts'
import type { DataSource } from './bridge.ts'

const PROVIDER_NAME = 'dsh-visualize'
const SKILL_BODY_URL = new URL('../assets/visualize-skill.md', import.meta.url)

/** Absolute path of the skill body, for agents that cannot load skills. */
export const SKILL_BODY_PATH = fileURLToPath(SKILL_BODY_URL)

/** Absolute directory the skill body's relative references resolve against. */
export const SKILL_RESOURCE_DIR = fileURLToPath(new URL('../assets/', import.meta.url))

const RESOURCE_BASE = {
  kind: 'directory',
  path: SKILL_RESOURCE_DIR,
} as const
const INVOCATION = { modelInvocable: true, userInvocable: true } as const
const DESCRIPTION =
  'Authoring contract for the visualize tool, which renders interactive cards '
  + 'in the conversation, or full pages in their own tab: simulations, algorithm '
  + 'walkthroughs, charts, comparisons, dashboards, and product-screen mockups. Load before the first visualize '
  + 'call in a session — it defines the fragment structure, theming variables, '
  + 'size ceiling, and allowed resources the tool validates against.'

const CANDIDATE: SkillCandidate = {
  name: 'visualize',
  description: DESCRIPTION,
  invocation: INVOCATION,
  provider: PROVIDER_NAME,
  source: 'bundled',
  resourceBase: RESOURCE_BASE,
  rank: BUNDLED_SKILL_RANK,
  locator: SKILL_BODY_URL,
}

/**
 * Build the bundled provider registered on `ctx.skills`.
 * @param style - the configured card style: an id, or a reader asked on
 *   every load so a changed setting reaches the next load.
 * @param locate - where the user's style files are for a lookup's workspace
 *   (`cwd`; absent when the lookup has no session, which reads the global file alone).
 * @param sources - the live sources cards may use now.
 * @returns the provider.
 */
export function visualizeSkillProvider(
  style: StyleId | (() => StyleId) = DEFAULT_STYLE,
  locate: (cwd: string | undefined) => StyleFileLocations = () => ({}),
  sources: () => readonly DataSource[] = () => [],
  actions: () => readonly string[] = () => [],
): SkillProvider {
  return {
    name: PROVIDER_NAME,
    list: () => Promise.resolve([CANDIDATE]),
    async get(_candidate, options): Promise<SkillDefinition> {
      const body = await readFile(SKILL_BODY_URL, 'utf8')
      return {
        name: CANDIDATE.name,
        description: CANDIDATE.description,
        invocation: CANDIDATE.invocation,
        provider: CANDIDATE.provider,
        source: CANDIDATE.source,
        resourceBase: RESOURCE_BASE,
        content: body + sourcesSection(sources(), actions()) + await activeStyleSection(typeof style === 'function' ? style() : style, locate(options?.cwd)),
      }
    },
  }
}

/**
 * The live sources a card may declare, as the skill's last section before the
 * card style.
 * @param sources - the sources cards may use now.
 * @returns the section, or empty when there are none.
 */
/**
 * What the tool's own description says of the live sources, so that a model
 * which has not loaded the skill knows they are there: each one by name, with
 * the first sentence of what it reports.
 * @param sources - the sources cards may use now.
 * @returns a description suffix starting with a space, or empty when there are none.
 */
export function sourcesToolNote(sources: readonly DataSource[], actions: readonly string[] = []): string {
  if (sources.length === 0) return ''
  const names = sources.map(source => `\`${source.name}\` (${source.label}: ${source.description.split(/\.\s/u)[0]})`)
  return ` This host has live sources a card can show: ${names.join(', ')}. A card that declares one in \`uses\` is filled with what `
    + 'the service itself reports when the card is made, and keeps its figures current while it is the newest such card of '
    + 'the conversation, so it suits what the user wants to see as it stands now or to keep watching (progress, counts, '
    + 'spend, lists). What these services report is the record itself; files and logs on this computer are a copy of some '
    + 'of it at some time. The skill lists each source\'s parameters and fields.'
    + (actions.length === 0 ? '' : ` Such a card can also hold a form the user edits and presses to ask you for one of these tools: ${actions.map(name => `\`${name}\``).join(', ')}; the skill says how.`)
}

export function sourcesSection(sources: readonly DataSource[], actions: readonly string[] = []): string {
  if (sources.length === 0) return ''
  const lines = sources.map(source => `- \`${source.name}\` (${source.label}): ${source.description}`)
  const forms = actions.length === 0 ? '' : `\nTools a card's form can ask for here (\`data-viz-call\`): ${actions.map(name => `\`${name}\``).join(', ')}.\n`
  return `\n## Live sources\n\nSources a card can declare here:\n\n${lines.join('\n')}\n${forms}`
}
