/** Labelled grids of many local still images, so a batch can be checked visually in one call. */
import type { Context } from '@deepseek-ai/cordis'
import sharp from 'sharp'
import { AttachmentId, IMAGE_RESULT_SCHEMA, type ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Config } from './index.ts'
import { contactCellSize, contactPageFits, renderContactPage, type ContactLayout, type ContactRuntime, type ContactTile } from './contact.ts'
import { recognizeStillImages } from './ocr.ts'

/** One requested image: its grid position when readable, otherwise the reason it was skipped. */
export interface ImageContactCell {
  /** One-based position in the requested `file_paths`. */
  index: number
  label: string
  path: string
  width?: number
  height?: number
  page?: number
  /** One-based cell on `page`, left to right then top to bottom. */
  cell?: number
  /** Recognized text lines, possibly empty; absent when OCR did not run for this image. */
  ocr_text?: string[]
  /** True when `ocr_text` was cut at `maxContactOcrCharacters`. */
  ocr_truncated?: boolean
  error?: string
}

/** Grid pages and per-image facts; never the image files' bytes as text. */
export interface ImageContactSheet {
  columns: number
  rows: number
  pages: { page: number; image: ImageAttachmentRef }[]
  items: ImageContactCell[]
  /** `off` when not requested; `unavailable` carries the engine failure code. */
  ocr: { status: 'off' | 'ok' | 'partial' | 'unavailable'; failure_code?: string; language_used?: string }
}

const schema = { type: 'object', additionalProperties: false, properties: {
  columns: { type: 'integer', required: true }, rows: { type: 'integer', required: true },
  pages: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    page: { type: 'integer', required: true }, image: { ...IMAGE_RESULT_SCHEMA, required: true },
  } } },
  items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    index: { type: 'integer', required: true }, label: { type: 'string', required: true }, path: { type: 'string', required: true },
    width: { type: 'integer' }, height: { type: 'integer' }, page: { type: 'integer' }, cell: { type: 'integer' },
    ocr_text: { type: 'array', items: { type: 'string' } }, ocr_truncated: { type: 'boolean' }, error: { type: 'string' },
  } } },
  ocr: { type: 'object', additionalProperties: false, required: true, properties: {
    status: { type: 'string', enum: ['off', 'ok', 'partial', 'unavailable'], required: true }, failure_code: { type: 'string' },
    language_used: { type: 'string' },
  } },
} } as const

/**
 * Render grid pages with the facts needed to find a doubtful image again.
 * @param value - Saved pages and per-image cells.
 * @returns A summary, each page's cell list followed by its actual image, and the read-more instruction.
 */
export function imageContactContent(value: ImageContactSheet): ContentBlock[] {
  const failed = value.items.filter(item => item.error !== undefined)
    .map(({ index, label, path, error }) => ({ index, label, path, error }))
  const content: ContentBlock[] = [{ type: 'text', text: JSON.stringify({ image_count: value.items.length,
    page_count: value.pages.length, columns: value.columns, rows: value.rows, ocr: value.ocr, ...failed.length ? { failed } : {} })
    + '\nRead cells left to right, then top to bottom; each caption is its label. Thumbnails hide fine detail: small text, marks and faces need read_image on the path.'
    + (value.ocr.status === 'off' ? '' : '\nocr_text is machine recognition and can misread; compare exact required text against the image.') }]
  for (const page of value.pages) {
    content.push({ type: 'text', text: JSON.stringify({ page: page.page, cells: value.items.filter(item => item.page === page.page)
      .map(({ page: _page, error: _error, ...cell }) => cell) }) })
    content.push({ type: 'image', attachment: page.image })
  }
  return content
}

function fitLabel(label: string, maxCharacters: number): string {
  const characters = Array.from(label)
  return characters.length <= maxCharacters ? label : `${characters.slice(0, Math.max(1, maxCharacters - 1)).join('')}…`
}

function capLines(lines: readonly string[], maxCharacters: number): { lines: string[]; truncated: boolean } {
  const kept: string[] = []
  let used = 0
  for (const line of lines) {
    if (used + line.length > maxCharacters) {
      const rest = maxCharacters - used
      if (rest > 0) kept.push(line.slice(0, rest))
      return { lines: kept, truncated: true }
    }
    kept.push(line)
    used += line.length
  }
  return { lines: kept, truncated: false }
}

/**
 * Register `image_contact_sheet`, which tiles many local images into labelled, paginated grids.
 * @param ctx - Session filesystem, subprocess runtime and image storage.
 * @param config - Validated grid, source and OCR limits.
 * @param runtime - Shared invocation ownership and image-route checks.
 */
export function applyImageContactSheet(ctx: Context, config: Config, runtime: ContactRuntime): void {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'image_contact_sheet',
    description: 'View many local images at once as labelled grid pages, to check a batch of generated images without reading each one. '
      + 'Returns actual grid images and, per image, its index, label, path, size, page, cell and recognized text (ocr). '
      + 'A whole batch is visible at once, including wrong or garbled text, logos or brand marks, and unwanted faces. An unreadable file is reported on its own and does not fail the call. '
      + 'Thumbnails hide small detail: use read_image on a doubtful path for a full-size look. OCR can misread, so verify required text on the image.',
    parameters: {
      file_paths: { type: 'array', items: { type: 'string' }, required: true,
        description: `Local image paths in the current Session filesystem; 1 to ${config.maxContactImages}.` },
      columns: { type: 'integer', description: `Cells per row; default ${config.contactColumns}.` },
      rows: { type: 'integer', description: `Rows per page; default ${config.contactRows}. More images form further pages.` },
      tile_width: { type: 'integer', description: `Cell image width in pixels; default ${config.contactTileWidth}. Height follows the images' typical aspect ratio.` },
      labels: { type: 'array', items: { type: 'string' }, description: 'One short caption per path, same order and length. Default: the 1-based index and file name.' },
      ocr: { type: 'boolean', description: 'Recognize text in each image locally; default true.' },
      language: { type: 'string', enum: ['auto', 'zh-Hans-CN', 'zh-Hant-TW', 'en-US'], description: `OCR language; default ${config.ocrLanguage}.` },
    },
    output: {
      schema,
      render: (_args, value) => imageContactContent({ ...value, pages: value.pages.map(page => ({ ...page,
        image: { ...page.image, attachmentId: AttachmentId(page.image.attachmentId) } })) }),
      presentationMeta: (_args, value) => ({ pageCount: value.pages.length, imageCount: value.items.length,
        failedCount: value.items.filter(item => item.error !== undefined).length, columns: value.columns, rows: value.rows }),
    },
    presentCall: args => ({ card: 'generic', title: 'image_contact_sheet', kind: 'read', locations: args.file_paths.map(path => ({ path })) }),
    isConcurrencySafe: () => true,
    execute: (args, exec): Promise<ImageContactSheet> => runtime.run(exec, async (signal) => {
      const policy = ctx.sandboxPolicy.resolve(exec.agent ? { session: exec.agent.session } : {})
      await runtime.imageRoute({ ...exec, signal })
      const paths = args.file_paths
      if (paths.length === 0 || paths.length > config.maxContactImages) throw Error(`Supply 1 to ${config.maxContactImages} file_paths; split a larger batch across calls`)
      if (args.labels !== undefined && args.labels.length !== paths.length) throw Error('labels must have one entry per file_paths entry')
      const columns = args.columns ?? config.contactColumns, rows = args.rows ?? config.contactRows
      const tileWidth = args.tile_width ?? config.contactTileWidth
      if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0 && n <= config.maxContactFrames)
        || !Number.isSafeInteger(tileWidth) || tileWidth < 160 || tileWidth > config.frameMaxDimension) throw Error('Use positive bounded columns/rows and tile_width from 160 to frameMaxDimension')
      const thumbnailBound = tileWidth * 2
      const items: ImageContactCell[] = [], thumbnails = new Map<number, Buffer>(), ocrInputs: { id: string; bytes: Uint8Array }[] = []
      for (const [position, requested] of paths.entries()) {
        signal.throwIfAborted()
        const index = position + 1
        const cell: ImageContactCell = { index, label: args.labels?.[position] ?? `${index} ${requested.split(/[\\/]/u).at(-1) ?? requested}`, path: requested }
        items.push(cell)
        try {
          const target = await ctx.fs.resolve(requested, { cwd: policy.workspaceRoot, signal })
          cell.path = target.displayPath
          const info = await ctx.fs.stat(target, signal)
          if (info?.type !== 'file' || info.size === undefined || info.size > config.maxContactImageBytes) throw Error('Image must be an existing regular file within maxContactImageBytes')
          const bytes = await ctx.fs.readBytes(target, signal, config.maxContactImageBytes)
          if ((await ctx.fs.stat(target, signal))?.version !== info.version) throw Error('Image changed while it was read')
          const decoder = () => sharp(bytes, { limitInputPixels: config.maxSourcePixels })
          const meta = await decoder().metadata()
          const turned = (meta.orientation ?? 1) >= 5
          if (!meta.width || !meta.height) throw Error('Not a decodable image')
          cell.width = turned ? meta.height : meta.width
          cell.height = turned ? meta.width : meta.height
          thumbnails.set(index, await decoder().rotate().resize(thumbnailBound, thumbnailBound, { fit: 'inside', withoutEnlargement: true }).png().toBuffer())
          if (args.ocr !== false) {
            const bound = config.ocrFrameMaxDimension
            ocrInputs.push({ id: String(index), bytes: await decoder().rotate().resize(bound, bound, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: config.reviewContactJpegQuality }).toBuffer() })
          }
          ctx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)
        } catch (error) {
          signal.throwIfAborted()
          cell.error = error instanceof Error ? error.message : String(error)
        }
      }
      if (thumbnails.size === 0) throw Error(`No readable image: ${items.map(item => `${item.path}: ${item.error}`).join('; ')}`)
      const ratios = items.flatMap(item => item.width && item.height ? [item.height / item.width] : []).sort((a, b) => a - b)
      const median = ratios[Math.floor(ratios.length / 2)] ?? 1
      const layout: ContactLayout = { columns, rows, tileWidth, ...contactCellSize(tileWidth, 1_000_000, Math.round(1_000_000 * median)) }
      if (!contactPageFits(layout, config.maxContactPixels, ctx.attachments.imageLimits)) throw Error('Grid dimensions exceed image limits; reduce rows, columns or tile_width')
      const labelCharacters = Math.max(1, Math.floor((tileWidth - 16) / (layout.labelHeight * .6)))
      const pages: ImageContactSheet['pages'] = [], perPage = columns * rows
      const readable = items.filter(item => thumbnails.has(item.index))
      let totalBytes = 0
      for (let offset = 0; offset < readable.length; offset += perPage) {
        signal.throwIfAborted()
        const chunk = readable.slice(offset, offset + perPage)
        const tiles: ContactTile[] = chunk.flatMap((item) => {
          const bytes = thumbnails.get(item.index)
          return bytes === undefined ? [] : [{ bytes, label: fitLabel(item.label, labelCharacters) }]
        })
        for (const [at, item] of chunk.entries()) { item.page = pages.length + 1; item.cell = at + 1 }
        const bytes = await renderContactPage(tiles, layout, config.maxSourcePixels,
          { format: 'jpeg', quality: config.reviewContactJpegQuality })
        totalBytes += bytes.length
        if (totalBytes > config.maxContactBytes) throw Error('Complete contact-sheet output exceeds maxContactBytes; reduce image count or tile_width')
        pages.push({ page: pages.length + 1, image: await ctx.attachments.saveImage({ data: bytes, mediaType: 'image/jpeg', name: `image-contact-page-${pages.length + 1}.jpg` }) })
      }
      let ocr: ImageContactSheet['ocr'] = { status: 'off' }
      if (args.ocr !== false) {
        const recognized = await recognizeStillImages(ctx, config, policy, signal, ocrInputs, args.language ?? config.ocrLanguage)
        if (recognized.status === 'unavailable') ocr = { status: 'unavailable', failure_code: recognized.failure_code }
        else {
          ocr = { status: recognized.status, ...recognized.language_used === undefined ? {} : { language_used: recognized.language_used } }
          for (const item of readable) {
            const lines = recognized.lines.get(String(item.index))
            if (lines === undefined) continue
            const capped = capLines(lines, config.maxContactOcrCharacters)
            item.ocr_text = capped.lines
            if (capped.truncated) item.ocr_truncated = true
          }
        }
      }
      return { columns, rows, pages, items, ocr }
    }),
  })), 'video-inspect: image contact sheet')
}
