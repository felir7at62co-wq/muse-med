/**
 * The model-facing `visualize` tool: take one inline-HTML fragment as a direct
 * argument, validate it against the inline contract, and project it into the
 * persisted `tool/result` meta so a capable UI renders it as a sandboxed card
 * and replay reproduces the same card byte for byte. Passing the markup as an
 * argument (rather than a file path) lets the browser half live-render the
 * argument stream while the model is still generating; the settled fragment
 * is also kept in a per-session card store outside the project, and the
 * model-facing result stays a one-line confirmation.
 * A cancelled or failed save returns a tool error with a partial receipt:
 * earlier file commits remain recoverable at the reported path, and no
 * successful visualization metadata is projected for that call.
 *
 * @module @nagi-ovo/dsh-visualize/tool
 */

import type { Context } from '@deepseek-ai/cordis'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
// Type-only: pulls the `ctx.fs` Context merge.
import type {} from '@deepseek-ai/dsh-fs'
import { cardStore, type CardFile, type StoredImage } from './storage.ts'
import {
  cardImageOf,
  DEFAULT_IMAGE_LIMITS,
  imageReport,
  resolveCardImages,
  urlFetcher,
  workspaceImageReader,
  type ImageLimits,
  type UrlFetcher,
} from './images.ts'
import { SKILL_BODY_PATH, SKILL_RESOURCE_DIR, sourcesToolNote } from './skill.ts'
import { bindingsOf } from './bind.ts'
import { FragmentLintGate } from './lint-gate.ts'
import { DEFAULT_STYLE, STYLE_IDS, type StyleId } from './style.ts'
import { styleToolNote } from './style-guide.ts'
import type { BridgeReading, DataCaller, DataSource, VisualizeBridge } from './bridge.ts'
import { actionsOf, cardDataFrom, dataKey, dataParamsFrom, isDataName, isRefused, mediaHostsFrom, type CardData, type DataParams, type DataReading } from './data-protocol.ts'
import {
  applyFragmentPatch,
  isVisualizeMode,
  visualizeMetaFrom,
  VISUALIZE_MODES,
  VISUALIZE_TOOL_NAME,
  type VisualizeAction,
  type VisualizeMode,
} from './fragment.ts'

export { VISUALIZE_TOOL_NAME } from './fragment.ts'

const DESCRIPTION =
  'Show the user an interactive HTML visualization, rendered as a live card in '
  + 'the conversation. `create` (the default) takes the whole markup in '
  + '`fragment`: literal inline HTML only (no <!doctype>, <html>, <head>, or '
  + '<body> — the card supplies the document, stylesheet, and theme). To '
  + 'correct a card you already rendered, call `update` with its `path` and one '
  + 'exact `old_str`/`new_str` replacement instead of re-sending the whole '
  + 'fragment. `mode: "page"` builds a full standalone page instead of a chat '
  + 'card: the conversation shows a launcher with a live thumbnail, and the user '
  + 'opens the page in its own browser tab. The card appears while you generate; a copy of the finished '
  + 'fragment is saved outside the project, per session. Load the `visualize` skill '
  + 'for the authoring contract before your first call. '
  // Agents without a skill tool (the minimal preset exposes only a shell)
  // still see this tool; left with an unloadable skill name they go looking
  // through the user's home for anything called "visualize". Naming the file
  // gives them the same contract and ends the search.
  + `If this session has no skill tool, read the same contract from ${SKILL_BODY_PATH} `
  + `(its relative paths resolve against ${SKILL_RESOURCE_DIR}) with a file or shell tool; `
  + 'do not search for it anywhere else.'

/** How the tool embeds `data-viz-src` images (images.ts). */
export interface ToolImageOptions {
  /**
   * Whether the browser can fetch stored images right now: the plugin's
   * image route is registered on the host's `/api` channel. Without it every
   * image is reported as undeliverable instead of being stored for nothing.
   */
  readonly delivery: () => boolean
  /** URL fetcher; defaults to the SSRF-guarded node fetcher. */
  readonly fetchUrl?: UrlFetcher
  readonly limits?: ImageLimits
}

/** Why images cannot reach the card on a host without the image route. */
const NO_IMAGE_ROUTE = 'this dsh host cannot deliver images to cards (the image route needs dsh 0.1.7 or later)'

/**
 * Build the `visualize` tool definition over the composed filesystem seam.
 * @param ctx - registrant context carrying `ctx.fs` and the host home path for the card copy.
 * @param maxFragmentBytes - deployment size ceiling for one fragment.
 * @param style - configured card style, recorded in each new card's meta: an
 *   id, or a reader the tool asks on every call so a changed setting applies
 *   to the next card. The description names the style read when the
 *   definition is built; the plugin rebuilds it when the setting changes.
 * @param images - image embedding; by default no route, so every image is reported undeliverable.
 * @param bridge - the live sources cards may use; by default none, so declaring one is an error.
 * @returns the tool definition to register on `ctx.tools`.
 */
export function visualizeTool(
  ctx: Context,
  maxFragmentBytes: number,
  style: StyleId | (() => StyleId) = DEFAULT_STYLE,
  images: ToolImageOptions = { delivery: () => false },
  bridge: () => VisualizeBridge | undefined = () => undefined,
): ToolDefinition {
  const lint = new FragmentLintGate()
  const currentStyle = typeof style === 'function' ? style : () => style
  const imageLimits = images.limits ?? DEFAULT_IMAGE_LIMITS
  const fetchUrl = images.fetchUrl ?? urlFetcher({ maxRedirects: imageLimits.maxRedirects })
  return defineTool({
    name: VISUALIZE_TOOL_NAME,
    description: DESCRIPTION + sourcesToolNote(bridge()?.sources() ?? [], bridge()?.actions() ?? []) + styleToolNote(currentStyle()),
    parameters: {
      action: {
        type: 'string',
        enum: ['create', 'update'],
        description:
          '`create` (default) renders a new card from `fragment`. `update` patches the card at `path`, '
          + 'replacing `old_str` with `new_str` — use it for a correction touching fewer than 20 lines in '
          + 'fewer than 5 places, and at most 4 times per reply; re-create the card for anything larger.',
      },
      fragment: {
        type: 'string',
        description:
          'create only, required: the inline HTML fragment to render (markup, style, and script — '
          + 'no document skeleton). For a workspace image or a web image off the CDN allowlist, write '
          + '<img data-viz-src="figs/plot.png"> or <img data-viz-src="https://…"> and the tool embeds it.',
      },
      title: {
        type: 'string',
        description: 'Concise card title. Defaults to "Visualization" on create; required on update.',
      },
      mode: {
        type: 'string',
        enum: [...VISUALIZE_MODES],
        description:
          'Surface: `inline` (default) fits the chat column; `wide` for compact panels that must sit side by side; '
          + '`page` for a full standalone page (≥1280px wide, any height) the user opens in its own tab from a '
          + 'launcher card. On update, restate the mode the card was created with.',
      },
      summary: {
        type: 'string',
        description:
          'page mode: one short line under the launcher title saying what the page lets the user do. '
          + 'Restate it on update.',
      },
      uses: {
        type: 'object',
        additionalProperties: false,
        properties: {
          data: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string', required: true, description: 'Source name.' },
                params: { type: 'object', additionalProperties: true, description: 'Parameters of that source.' },
              },
            },
          },
        },
        description:
          'Live sources the card shows, from the list in the `visualize` skill: the card puts each figure in with '
          + '`data-viz-*` attributes and runs no script of its own. The card gets no source that is not declared here. '
          + 'On update, restate them; without `uses` the card keeps none.',
      },
      path: {
        type: 'string',
        description: 'update only, required: path of the card to patch, exactly as its own call reported it.',
      },
      old_str: {
        type: 'string',
        description:
          'update only, required: the exact card text to replace, whitespace included. It must appear '
          + 'exactly once — keep it as short as stays unique.',
      },
      new_str: {
        type: 'string',
        description: 'update only, required: the replacement text. Empty deletes the matched region.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true, enum: ['create', 'update'] },
          path: { type: 'string', required: true },
          title: { type: 'string', required: true },
          mode: { type: 'string', required: true, enum: [...VISUALIZE_MODES] },
          summary: { type: 'string' },
          sizeBytes: { type: 'integer', required: true },
          fragment: { type: 'string', required: true },
          warnings: { type: 'string' },
          style: { type: 'string' },
          images: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                src: { type: 'string', required: true },
                id: { type: 'string', required: true },
                type: { type: 'string', required: true },
                bytes: { type: 'integer', required: true },
              },
            },
          },
          imageReport: { type: 'string' },
          data: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string', required: true },
                label: { type: 'string', required: true },
                params: { type: 'object', required: true, additionalProperties: true },
                reading: { type: 'object', required: true, additionalProperties: true },
                mediaHosts: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          dataReport: { type: 'string' },
        },
      },
      // Model-facing text stays a confirmation: the fragment is already in the
      // model's own output (the argument, whole or patched) and re-echoing it
      // would double its context cost. The patched path is named so a further
      // correction patches the new card rather than the superseded one.
      // Image bytes never enter the result: the report names what was
      // embedded and, per failed image, why.
      render: (_args, value) => [{
        type: 'text',
        text: resultText(value),
      }, ...value.warnings ? [{ type: 'text' as const, text: value.warnings }] : [],
      ...value.imageReport ? [{ type: 'text' as const, text: value.imageReport }] : [],
      ...value.dataReport ? [{ type: 'text' as const, text: value.dataReport }] : []],
      // Project the fragment into persisted meta so the card survives replay:
      // the canonical value is not on the wire, only content + meta are.
      presentationMeta: (_args, value) => ({
        kind: 'visualize',
        fragment: value.fragment,
        title: value.title,
        mode: value.mode,
        path: value.path,
        ...value.summary === undefined ? {} : { summary: value.summary },
        style: value.style ?? DEFAULT_STYLE,
        // References only; the card fetches the bytes from the image route.
        ...value.images?.length ? { images: value.images } : {},
        // One bounded reading per declared source, so replay draws the numbers the card was made with.
        ...value.data?.length ? { data: value.data } : {},
      }),
    },
    // A create writes only a content-addressed card file; concurrent
    // siblings target distinct names or identical bytes, so they cannot
    // conflict. An update reads a card before rewriting it, so parallel
    // updates would each patch a base the other has already superseded.
    isConcurrencySafe: args => (args.action ?? 'create') === 'create',
    async execute(args, exec) {
      const action = (args.action ?? 'create') as VisualizeAction
      // A page card's file name says so, so a patch that forgets to restate
      // the mode still re-renders a launcher rather than a 1280px page
      // squeezed into the chat column.
      const mode = modeOf(args.mode, args.path !== undefined && action === 'update' && args.path.endsWith(PAGE_SUFFIX))
      // Cards live in a per-session store under the harness home, outside the
      // user's project (see storage.ts); legacy `viz/` workspace copies from
      // earlier sessions stay patchable through the sandboxed fs seam.
      const store = cardStore(ctx, exec)
      // An update patches the stored copy, the one card state both halves
      // agree on: persisted meta is not readable from here, and the model's
      // own transcript may hold a fragment an earlier patch already replaced.
      // It rewrites that same file rather than deriving a new name, so a
      // second patch in the same reply builds on the first — a fresh path per
      // patch would leave later patches addressing a base already superseded,
      // and each would silently drop every edit but its own.
      let source: CardFile | undefined
      let fragment: string
      let base: string | undefined
      if (action === 'update') {
        source = await store.open(required(args.path, 'path', action))
        base = await source.read()
        fragment = applyFragmentPatch(
          base,
          required(args.old_str, 'old_str', action),
          present(args.new_str, 'new_str', action),
        )
      } else {
        fragment = required(args.fragment, 'fragment', action)
      }
      const uses = declaredUses(args.uses?.data ?? [], bridge())
      // Coded lint: errors throw (nothing renders or is written), warnings ride on the result.
      const sessionId = exec.agent?.session.header?.id
      const { sizeBytes, warnings } = lint.check({ fragment, maxBytes: maxFragmentBytes, sessionId, base, live: uses.length > 0 })
      assertBindings(fragment, uses)
      assertActions(fragment, uses, bridge())
      // A patched card keeps its identity only if the caller restates it, so
      // the title is required on update rather than silently re-defaulted.
      const title = action === 'update' ? required(args.title, 'title', action).trim() : args.title?.trim() || 'Visualization'
      const summary = args.summary?.replaceAll(/\s+/gu, ' ').trim().slice(0, MAX_SUMMARY_CHARS)
      // A create takes a content-addressed name — <slug>-<hash>.<style>.html —
      // so re-rendering identical bytes in the same style reuses its name. An
      // update keeps the style its card was created with, which that name
      // records; a legacy name without one takes the current setting.
      const configured = currentStyle()
      const cardStyle = action === 'update' ? styleOfCardPath(args.path!) ?? configured : configured
      const suffix = mode === 'page' ? PAGE_SUFFIX : '.html'
      const target = source ?? await store.create(`${slugOf(title)}-${contentHash(fragment)}.${cardStyle}${suffix}`)
      // Images resolve before anything is written: a call cancelled during a
      // slow fetch must leave the card as it was, or its file would hold a
      // patch no result reported and a retry of the same old_str would miss.
      // A patch carries the URL images its card already fetched; workspace
      // files are re-read, so a regenerated figure shows after any patch.
      const previous: StoredImage[] = action === 'update' ? await target.images?.read() ?? [] : []
      const resolved = await resolveCardImages(fragment, {
        readFile: workspaceImageReader(ctx, store.workspaceRoot),
        fetchUrl,
        store: store.images,
        ...images.delivery() ? {} : { unavailable: NO_IMAGE_ROUTE },
        previous,
        limits: imageLimits,
        signal: exec.signal,
      })
      const caller: DataCaller = { sessionId, messages: () => exec.agent?.session.deriveMessages() ?? [] }
      const readings = await Promise.all(uses.map(use => use.read(caller)))
      // Its figures would all be missing, and a layout without them reads as figures of nothing.
      if (uses.length > 0 && readings.every(({ reading }) => isRefused(reading))) {
        throw new Error(`no card was made: this conversation may not have its live sources\n${sourceLines(uses, readings)}`)
      }
      // Read as optional: specs drive execute without a signal.
      const signal: AbortSignal | undefined = exec.signal
      signal?.throwIfAborted()
      let fragmentSaved = false
      let imageManifest: 'unchanged' | 'unconfirmed' | 'saved' | 'not-required' = target.images === undefined ? 'not-required' : 'unchanged'
      try {
        await target.write(fragment)
        fragmentSaved = true
        signal?.throwIfAborted()
        if (target.images !== undefined) {
          imageManifest = 'unconfirmed'
          await target.images.write(resolved.images)
          imageManifest = 'saved'
        }
        signal?.throwIfAborted()
      } catch (error) {
        const receipt = {
          state: 'partial',
          path: target.displayPath,
          fragment: fragmentSaved ? 'saved' : 'unconfirmed',
          imageManifest,
          reason: signal?.aborted ? 'cancelled' : 'write-failed',
        }
        throw Object.assign(new Error(
          `Visualization save is incomplete: ${JSON.stringify(receipt)}. `
          + 'The card was not confirmed as fully saved or rendered. Inspect the saved fragment at this path before '
          + 'making another correction; do not automatically repeat the original update replacement.',
          { cause: error },
        ), { receipt })
      }
      const embedded = resolved.images.map(cardImageOf)
      const report = imageReport(embedded, resolved.failures)
      const data = uses.map(({ source, params }, index): CardData => ({
        source: source.name, label: source.label, params, reading: bridge()?.recorded(source, readings[index]!.reading) ?? readings[index]!.reading,
        ...mediaHostsOf(source, readings[index]!.reading),
      }))
      return {
        action,
        path: target.displayPath,
        title,
        mode,
        sizeBytes,
        fragment,
        ...summary ? { summary } : {},
        style: cardStyle,
        ...warnings ? { warnings } : {},
        ...embedded.length > 0 ? { images: embedded } : {},
        ...report === undefined ? {} : { imageReport: report },
        ...data.length === 0 ? {} : { data, dataReport: `Live sources now:\n${sourceLines(uses, readings)}` },
      }
    },
    presentCall: () => ({
      card: 'generic',
      title: 'Visualize',
      kind: 'other',
    }),
    // The completed title derives from persisted meta, not args, so replay of
    // a defaulted title still shows the resolved one. A malformed or absent
    // meta declines to the generic fallback.
    presentResult(_args, result) {
      if (result.isError) return undefined
      const meta = visualizeMetaFrom(result.meta)
      if (meta === undefined) return undefined
      return { card: 'generic', title: `Visualization · ${meta.title}` }
    },
  })
}

/** One declared source, checked against what this deployment offers. */
interface DeclaredUse {
  readonly source: DataSource
  readonly params: DataParams
  readonly read: (caller: DataCaller) => Promise<BridgeReading>
}

/**
 * Check the `uses` argument against the sources cards may use.
 * @param list - the declared sources.
 * @param bridge - the registry, where this host has one.
 * @returns the declared sources, each ready to read.
 * @throws Error naming what is wrong and what is offered.
 */
function declaredUses(list: readonly { readonly source: string; readonly params?: unknown }[], bridge: VisualizeBridge | undefined): DeclaredUse[] {
  if (list.length === 0) return []
  const offered = bridge?.sources().map(source => source.name) ?? []
  if (bridge === undefined || offered.length === 0) throw new Error('invalid visualization: this host offers no live sources')
  if (list.length > bridge.maxSources) throw new Error(`invalid visualization: a card reads at most ${bridge.maxSources} live sources`)
  const seen = new Set<string>()
  return list.flatMap((entry) => {
    const source = bridge.source(entry.source)
    if (source === undefined) throw new Error(`invalid visualization: no live source "${entry.source}"; offered sources: ${offered.join(', ')}`)
    const params = dataParamsFrom(entry.params)
    if (params === undefined) throw new Error(`invalid visualization: malformed params for "${source.name}"; ${source.description}`)
    const key = dataKey(source.name, params)
    if (seen.has(key)) return []
    seen.add(key)
    return [{ source, params, read: caller => bridge.read(source, { params, caller }) } satisfies DeclaredUse]
  })
}

/**
 * Refuse a fragment whose `data-viz-*` attributes do not say where a figure
 * comes from, or name a source its call did not declare: the card would show
 * nothing for it and say nothing about it.
 * @param fragment - the linted fragment.
 * @param uses - the declared sources.
 * @throws Error naming the attribute and what is wrong.
 */
function assertBindings(fragment: string, uses: readonly DeclaredUse[]): void {
  const bindings = bindingsOf(fragment)
  if (/<style\b[^>]*\sdata-viz-/iu.test(fragment)) {
    throw new Error('invalid visualization: a data-viz-* attribute on a <style> element would turn a figure into CSS; set --viz-name with data-viz-var, or data-state, and style them in your own CSS')
  }
  for (const { attribute, value, problem, source } of bindings) {
    if (problem !== undefined) throw new Error(`invalid visualization: data-viz-${attribute}="${value}" must be ${problem}`)
    if (source === undefined) continue
    const declared = uses.filter(use => use.source.name === source.name).length
    if (declared === 0) throw new Error(`invalid visualization: the card reads "${source.name}" but \`uses.data\` does not declare it`)
    if (source.nth > declared) throw new Error(`invalid visualization: data-viz-${attribute}="${value}" names declaration ${String(source.nth)} of "${source.name}", but \`uses.data\` declares ${String(declared)}`)
  }
  if (uses.length > 0 && !bindings.some(({ source }) => source !== undefined)) {
    throw new Error('invalid visualization: the card declares live sources but reads none of them; put a figure in with data-viz-text, data-viz-value or data-viz-each')
  }
}

/**
 * Refuse a form that asks for a tool no card may ask for here, a form in a
 * card that declares no live source (only such a card runs no script of its
 * own, so only there is a press the reader's alone), and values the reader
 * would not see: hidden inputs, and controls attached to a form from outside it.
 * @param fragment - the linted fragment.
 * @param uses - the declared sources.
 * @param bridge - the registry, where this host has one.
 * @throws Error naming the form and what is offered.
 */
function assertActions(fragment: string, uses: readonly DeclaredUse[], bridge: VisualizeBridge | undefined): void {
  const asked = actionsOf(fragment)
  if (asked.length === 0) return
  const offered = bridge?.actions() ?? []
  if (offered.length === 0) throw new Error('invalid visualization: no card here may ask for a tool; drop data-viz-call')
  if (uses.length === 0) throw new Error('invalid visualization: a form with data-viz-call needs a live source in `uses.data`, so that the card runs no script of its own')
  for (const name of asked) {
    if (!isDataName(name) || !offered.includes(name)) throw new Error(`invalid visualization: data-viz-call="${name}" is no tool a card may ask for; offered: ${offered.join(', ')}`)
  }
  if (/<input\b[^>]*\btype\s*=\s*["']?hidden\b/iu.test(fragment)) {
    throw new Error('invalid visualization: a card whose form asks for a tool has no hidden inputs; show every value the user sends, or put it on the pressed button as its name and value')
  }
  if (/<[a-z][^>]*\sform\s*=/iu.test(fragment)) throw new Error('invalid visualization: put every control inside its form; a form= attribute attaches one from elsewhere')
}

/**
 * The model-facing lines on the live sources: what each one reported when the
 * card was made. A refused source is named with who may have it, and nothing else.
 * @param uses - the declared sources.
 * @param readings - their readings, in the same order.
 * @returns one line per source.
 */
function sourceLines(uses: readonly DeclaredUse[], readings: readonly BridgeReading[]): string {
  return uses.map(({ source }, index) => {
    const { reading, summary } = readings[index]!
    if (isRefused(reading)) return `- ${source.name}: refused. ${summary}`
    return 'failure' in reading ? `- ${source.name}: could not be read (${summary})` : `- ${source.name}: ${summary}`
  }).join('\n')
}

/** File-name suffix of a page card, from which an update recovers the mode. */
const PAGE_SUFFIX = '.page.html'

/**
 * A card's file name records its style — `<slug>-<hash>.<style>[.page].html`
 * — so an `update` re-renders the card in the style it was created with, not
 * whatever the setting says now. The name, not the file's content, carries
 * it: the model reads and patches the stored copy (and may `cat` it), so a
 * marker inside the markup would leak into its `old_str`.
 */
const CARD_STYLE_PATTERN = new RegExp(`-[0-9a-f]{8}\\.(${STYLE_IDS.join('|')})(?:\\.page)?\\.html$`, 'u')

/**
 * The style recorded in a card's file name.
 * @param path - the `update` path as the model passed it.
 * @returns the recorded style, or undefined for a name from before styles.
 */
function styleOfCardPath(path: string): StyleId | undefined {
  return CARD_STYLE_PATTERN.exec(path)?.[1] as StyleId | undefined
}

/** Longest launcher summary kept; the launcher shows one line. */
const MAX_SUMMARY_CHARS = 200

/**
 * Resolve the card's surface. The tested hosts check the schema enum before
 * execute; this keeps an unknown value failing loud on any that do not, not
 * rendering a card nobody asked for.
 * @param value - the raw `mode` argument.
 * @param pageFile - whether an update targets a page card's file.
 * @returns the mode to render.
 * @throws Error naming the accepted modes.
 */
function modeOf(value: string | undefined, pageFile: boolean): VisualizeMode {
  if (value === undefined) return pageFile ? 'page' : 'inline'
  if (!isVisualizeMode(value)) {
    throw new Error(`invalid visualization: \`mode\` must be one of ${VISUALIZE_MODES.map(m => `"${m}"`).join(', ')}`)
  }
  return value
}

/**
 * The model-facing confirmation. A page is not visible in the conversation
 * until the user opens it, and a tab already open keeps the version it was
 * opened with, so the text says both rather than claiming the user sees it.
 * @param value - the tool's canonical value.
 * @returns the one-line confirmation.
 */
function resultText(value: { action: VisualizeAction; title: string; mode: VisualizeMode; sizeBytes: number; path: string }): string {
  if (value.mode === 'page') {
    return value.action === 'update'
      ? `Patched page "${value.title}" in place (${value.sizeBytes} bytes; updated card at ${value.path}). The launcher in the conversation now opens the corrected page; a tab the user already opened keeps the old version until they open it again. Patch that path for any further correction.`
      : `Rendered "${value.title}" as a page (${value.sizeBytes} bytes; saved copy at ${value.path}). The conversation shows a launcher card with a live thumbnail; the user opens the full page in its own tab from its button.`
  }
  return value.action === 'update'
    ? `Patched "${value.title}" in place (${value.sizeBytes} bytes; updated card at ${value.path}). The user sees the corrected visualization in the conversation; patch that path for any further correction.`
    : `Rendered "${value.title}" inline (${value.sizeBytes} bytes; saved copy at ${value.path}). The user sees the interactive visualization in the conversation.`
}

/**
 * Take one argument the chosen action cannot run without. The parameter schema
 * cannot express "required on update only", so the per-action requirement is
 * enforced here and fails loud rather than defaulting into a wrong card.
 * @param value - the raw argument value.
 * @param name - the parameter name, as the model wrote it.
 * @param action - the action that requires it, named in the message.
 * @returns the raw value, whitespace preserved.
 * @throws Error naming the missing parameter; the tool surfaces it as `isError`.
 */
function required(value: string | undefined, name: string, action: VisualizeAction): string {
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`invalid visualization: \`${name}\` is required when action is "${action}"`)
  }
  return value
}

/**
 * Take one argument that must be supplied but may legitimately be empty — an
 * empty `new_str` is how a patch deletes the region it matched.
 * @param value - the raw argument value.
 * @param name - the parameter name, as the model wrote it.
 * @param action - the action that requires it, named in the message.
 * @returns the raw value, including the empty string.
 * @throws Error naming the missing parameter; the tool surfaces it as `isError`.
 */
function present(value: string | undefined, name: string, action: VisualizeAction): string {
  if (value === undefined) {
    throw new Error(`invalid visualization: \`${name}\` is required when action is "${action}"`)
  }
  return value
}

/**
 * Lowercase, hyphenated, ASCII-safe file slug of a card title.
 * @param title - the resolved card title.
 * @returns a non-empty slug.
 */
function slugOf(title: string): string {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 48)
  return slug.length > 0 ? slug : 'visualization'
}

/**
 * Stable 8-hex-digit content hash (FNV-1a) naming the saved copy.
 * @param text - the fragment content.
 * @returns the hash as fixed-width hex.
 */
function contentHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * The origins a card may load a source's outputs from, recorded with the card.
 * @param source - the declared source.
 * @param reading - what it answered when the card was made.
 * @returns `{ mediaHosts }`, or nothing for a source without outputs or one that refused.
 */
function mediaHostsOf(source: DataSource, reading: DataReading): Pick<CardData, 'mediaHosts'> {
  const hosts = isRefused(reading) ? undefined : mediaHostsFrom(source.media?.hosts)
  return hosts === undefined ? {} : { mediaHosts: hosts }
}

/**
 * Tell the bridge of a card once its result passed the tool's output check and
 * was committed (`tools/result`), so the live routes never know a card the
 * record does not hold.
 * @param bridge - the registry, where this host has one.
 * @param exec - the call: its tool name, id and agent.
 * @param result - its committed outcome.
 */
export function noteCommittedCard(
  bridge: VisualizeBridge | undefined,
  exec: { readonly name: string; readonly callId: string; readonly agent?: { readonly session: { readonly header?: { readonly id?: string } | undefined } } | undefined },
  result: { readonly isError: boolean; readonly value?: unknown },
): void {
  if (bridge === undefined || exec.name !== VISUALIZE_TOOL_NAME || result.isError) return
  const sessionId = exec.agent?.session.header?.id
  const { value } = result
  const declared = typeof value === 'object' && value !== null && !Array.isArray(value) ? cardDataFrom((value as { data?: unknown }).data) : []
  if (sessionId !== undefined && declared.length > 0) bridge.noteCard(sessionId, exec.callId, declared)
}
