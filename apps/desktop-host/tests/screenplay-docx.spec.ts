/** Real Word conversion preserves source order and retains each explicitly replaced deliverable. */
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { exportScreenplayDocx, resolveEpisodeLayout } from '../src/screenplay-docx.ts'
import { validateVideoDelivery, verifyWordBody } from '../src/video-delivery.ts'
import { assertScreenplayBody } from '../src/screenplay-body.ts'
import { sha256 } from '@deepseek-ai/dsh-screenplay-project'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import { acceptedVideo } from './fixtures/video-delivery/accepted-video.ts'

const deliveryConfig = { source: process.env.MUSE_TEST_PRIMARY_RUNTIME ?? 'unused', maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 30000 }
const publication = vi.hoisted(() => ({ blockedWord: undefined as string | undefined, receiptAtFailure: '' }))

it('requires corroborating shell syntax and preserves narrative, quoted commands and fenced screen text', () => {
  const command = "python3 - <<'PY'"
  expect(() => { assertScreenplayBody(['甲：继续吃饭。EOF', '', command].join('\n'), '055.md') }).toThrow(/055\.md.*1.*3/u)
  const story = ['甲：我学的是 Python，知道 EOF 的意思。', command, 'print(42)', 'PY', '甲：继续吃饭。EOF',
    '乙：屏幕上写着 python3。', 'cat <<EOF', '配置', 'EOF', command, 'print(42)', 'PY',
    '~~~~sh', '甲：继续吃饭。EOF', command, '~~~', '乙：换行。EOT', command, '~~~~']
  expect(() => { assertScreenplayBody(story.join('\n'), '055.md') }).not.toThrow()
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('rejects an EP55 heredoc spill before publishing or replacing Word, including generic advisory delivery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'word-body-spill-'))
  try {
    const input = join(root, 'ep55.md'), output = join(root, 'ep55.docx')
    const config = { ...deliveryConfig, reviewMode: 'advisory' as const }
    const signal = new AbortController().signal
    const command = "python3 - <<'EOF'"
    const clean = ['第55集', '甲：Python 报 EOF，程序还没写完。', '▲屏幕显示操作示例。', '```sh',
      '台词。EOF', command, 'print(42)', 'EOF', '```', 'cat <<EOF', '配置', 'EOF', command, 'print(42)', 'EOF'].join('\n')
    await writeFile(input, clean)
    await exportScreenplayDocx({ inputs: [input], output }, config, signal)
    await verifyWordBody(output, [clean], config, signal)
    await validateVideoDelivery([output], config, signal)
    const original = await readFile(output)
    const polluted = ['第55集', '甲：继续吃饭。EOF', '', command, 'from pathlib import Path', 'print(Path.cwd())', 'EOF'].join('\r\n')
    await writeFile(input, polluted)
    await expect(exportScreenplayDocx({ inputs: [input], output, overwrite: true }, config, signal))
      .rejects.toThrow(/screenplay_script_residue.*ep55\.md.*2.*4/u)
    expect(await readFile(output)).toEqual(original)
    const fresh = join(root, 'fresh.docx')
    await expect(exportScreenplayDocx({ inputs: [input], output: fresh }, deliveryConfig, signal)).rejects.toThrow('screenplay_script_residue')
    await expect(readFile(fresh)).rejects.toMatchObject({ code: 'ENOENT' })
    const runtime = await resolvePrimaryRuntime(config.source)
    await promisify(execFile)(runtime.python, ['-c', [
      'from docx import Document', 'from pathlib import Path', 'import sys', 'doc = Document()',
      'for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():',
      '    if line.strip(): doc.add_paragraph(line)',
      'doc.save(sys.argv[2])',
    ].join('\n'), input, fresh], { windowsHide: true })
    await expect(verifyWordBody(fresh, [polluted], config, signal)).rejects.toThrow('screenplay_script_residue')
    await expect(validateVideoDelivery([fresh], config, signal)).rejects.toThrow('screenplay_script_residue')
  } finally { await rm(root, { recursive: true, force: true }) }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
    if (args[1] === publication.blockedWord) {
      publication.receiptAtFailure = await fs.readFile(`${publication.blockedWord}.screenplay.json`, 'utf8')
      throw Error('simulated failure committing the Word file')
    }
    return fs.rename(...args)
  } }
})


it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME).each(['replace', 'table', 'footer'])(
  'rejects a generic Python %s body with a forged receipt pointing to a genuinely accepted candidate', async (change) => {
    const root = await mkdtemp(join(tmpdir(), 'forged-video-receipt-'))
    try {
      const fixture = await acceptedVideo(root), output = join(root, 'final', 'forged.docx')
      await exportScreenplayDocx({ inputs: [fixture.input], output }, {
        source: process.env.MUSE_TEST_PRIMARY_RUNTIME!, maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 30000,
      })
      const runtime = await resolvePrimaryRuntime(process.env.MUSE_TEST_PRIMARY_RUNTIME!)
      await promisify(execFile)(runtime.python, ['-c', [
        'from docx import Document', 'import sys',
        'doc = Document() if sys.argv[2] == "replace" else Document(sys.argv[1])',
        'if sys.argv[2] == "replace": doc.add_paragraph("Unaccepted invented scene")',
        'if sys.argv[2] == "table": doc.add_table(rows=1, cols=1).cell(0, 0).text = "Unaccepted invented scene"',
        'if sys.argv[2] == "footer": doc.sections[0].footer.add_paragraph("Unaccepted invented scene")',
        'doc.save(sys.argv[1])',
      ].join('\n'), output, change], { windowsHide: true, timeout: 30000 })
      const receiptPath = `${output}.screenplay.json`
      const originalReceipt = z.object({ version: z.literal(1), output_sha256: z.string(), episodes: z.array(z.unknown()) })
        .parse(JSON.parse(await readFile(receiptPath, 'utf8')))
      const forgedBytes = await readFile(output)
      await writeFile(receiptPath, JSON.stringify({ ...originalReceipt, output_sha256: sha256(forgedBytes) }))
      await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_body_changed')
      expect(await readFile(output)).toEqual(forgedBytes)
      expect(await readFile(fixture.projectPath, 'utf8')).toBe(JSON.stringify(fixture.project))
    } finally { await rm(root, { recursive: true, force: true }) }
  },
)

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('exports an accepted video version, checks its receipt outside final, and rejects edited Word or revoked acceptance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'accepted-video-docx-'))
  try {
    const fixture = await acceptedVideo(root), output = join(root, 'accepted.docx')
    await exportScreenplayDocx({ inputs: [fixture.input], output, project: fixture.projectPath }, {
      source: process.env.MUSE_TEST_PRIMARY_RUNTIME!, maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 30000,
    })
    await expect(validateVideoDelivery([fixture.input, output], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
    const original = await readFile(output)
    await writeFile(output, 'Edited Word output')
    await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_changed')
    await writeFile(output, original)
    await writeFile(fixture.projectPath, JSON.stringify({ ...fixture.project, accepted: [] }))
    await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_unaccepted')
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('accepts a reviewed Word through a directory alias while rejecting changed body text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'accepted-video-alias-'))
  const alias = `${root}-alias`
  try {
    const fixture = await acceptedVideo(root), output = join(root, 'final', 'accepted.docx')
    await exportScreenplayDocx({ inputs: [fixture.input], output }, deliveryConfig)
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const aliasedOutput = join(alias, 'final', 'accepted.docx')
    await expect(validateVideoDelivery([aliasedOutput], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
    await writeFile(output, 'Altered Word content')
    const receiptPath = `${output}.screenplay.json`
    const record = JSON.parse(await readFile(receiptPath, 'utf8')) as { output_sha256: string }
    await writeFile(receiptPath, JSON.stringify({ ...record, output_sha256: sha256(await readFile(output)) }))
    await expect(validateVideoDelivery([aliasedOutput], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_body_changed')
  } finally {
    await rm(alias, { force: true, recursive: true })
    await rm(root, { recursive: true, force: true })
  }
})

it('refuses changed managed sources and an explicit missing project without restricting ordinary final folders', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-source-check-'))
  try {
    const fixture = await acceptedVideo(root)
    await writeFile(fixture.source, 'changed')
    await expect(validateVideoDelivery([fixture.input], deliveryConfig, new AbortController().signal)).rejects.toThrow('source_changed')
    await expect(exportScreenplayDocx({ inputs: [fixture.input], output: join(root, 'out.docx'), project: join(root, 'missing.json') },
      { source: 'unused', maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 1000 })).rejects.toThrow('video_delivery_project')
    await writeFile(fixture.projectPath, JSON.stringify({ purpose: 'Ordinary document conversion' }))
    await expect(validateVideoDelivery([fixture.input], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('refuses a missing source before resolving the bundled runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screenplay-docx-'))
  try {
    await expect(exportScreenplayDocx({ inputs: [join(root, 'missing.md')], output: join(root, '剧本.docx') },
      { source: join(root, 'runtime'), maxProjectBytes: 1000000, maxInputBytes: 1000, timeoutMs: 1000 })).rejects.toThrow()
    await writeFile(join(root, '剧本.docx'), 'existing')
    await writeFile(join(root, '剧本.md'), '第1集')
    await expect(exportScreenplayDocx({ inputs: [join(root, '剧本.md')], output: join(root, '剧本.docx') },
      { source: join(root, 'runtime'), maxProjectBytes: 1000000, maxInputBytes: 1000, timeoutMs: 1000 })).rejects.toThrow('already exists')
    expect(await readFile(join(root, '剧本.docx'), 'utf8')).toBe('existing')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('re-exports a Word file at the same path with verified new and archived bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screenplay-reexport-'))
  try {
    const input = join(root, '第1集.md'), output = join(root, 'final', '第1集.docx')
    const first = '# 第1集\n甲：原稿。\n', second = '# 第1集\n甲：修订正文。\n'
    const config = { ...deliveryConfig, reviewMode: 'advisory' as const }
    await writeFile(input, first)
    await exportScreenplayDocx({ inputs: [input], output }, config)
    const original = await readFile(output)
    await writeFile(input, second)
    const result = await exportScreenplayDocx({ inputs: [input], output, overwrite: true }, config)
    expect(result.output).toBe(output)
    expect(result.output_sha256).toBe(sha256(await readFile(output)))
    expect(result.archived_output).toContain('_旧版-')
    expect(await readFile(result.archived_output!)).toEqual(original)
    await verifyWordBody(output, [second], config, new AbortController().signal)
    await verifyWordBody(result.archived_output!, [first], config, new AbortController().signal)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('recovers the previous Word verification record if replacing the Word file fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screenplay-reexport-managed-'))
  try {
    const fixture = await acceptedVideo(root), output = join(root, 'final', '第1集.docx')
    const input = { inputs: [fixture.input], output }
    const receipt = `${output}.screenplay.json`, signal = new AbortController().signal
    await exportScreenplayDocx(input, deliveryConfig)
    const [oldWord, oldReceipt] = await Promise.all([readFile(output), readFile(receipt)])
    publication.blockedWord = output
    const replacement = { ...input, inputs: [fixture.input, fixture.input], overwrite: true }
    await expect(exportScreenplayDocx(replacement, deliveryConfig))
      .rejects.toThrow('simulated failure committing the Word file')
    const replacementReceipt: unknown = JSON.parse(publication.receiptAtFailure)
    expect(replacementReceipt).toHaveProperty('episodes.length', 2)
    expect(await readFile(output)).toEqual(oldWord)
    expect(await readFile(receipt)).toEqual(oldReceipt)
    await expect(validateVideoDelivery([output], deliveryConfig, signal)).resolves.toBeUndefined()

    publication.blockedWord = undefined
    const result = await exportScreenplayDocx(replacement, deliveryConfig)
    expect(await readFile(result.archived_output!)).toEqual(oldWord)
    expect(await readFile(`${result.archived_output}.screenplay.json`)).toEqual(oldReceipt)
    await expect(validateVideoDelivery([output], deliveryConfig, signal)).resolves.toBeUndefined()
  } finally {
    publication.blockedWord = undefined
    publication.receiptAtFailure = ''
    await rm(root, { recursive: true, force: true })
  }
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('refuses unaccepted Markdown in a managed video project through the direct exporter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-screenplay-docx-'))
  try {
    await mkdir(join(root, 'qa'));await mkdir(join(root, 'final'))
    const now = new Date().toISOString()
    await writeFile(join(root, 'qa', 'screenplay-project.json'), JSON.stringify({
      format_version: 1, id: 'p:fixed-video', revision: 0, mode: 'faithful', workflow: 'video_to_screenplay',
      instructions: '忠实视频整理。', created_at: now, updated_at: now, sources: [], facts: [], candidates: [], accepted: [],
    }))
    const input = join(root, 'final', 'unaccepted.md'), output = join(root, 'final', 'unaccepted.docx')
    await writeFile(input, '第1集\n1-1 门口 日 内\n人物：甲\n甲：你好。\n')
    await expect(exportScreenplayDocx({ inputs: [input], output }, {
      source: process.env.MUSE_TEST_PRIMARY_RUNTIME!, maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 30000,
    })).rejects.toThrow('video_delivery_unaccepted')
    await expect(readFile(output)).rejects.toThrow()
    await writeFile(output, 'Word made through a generic Python conversion')
    await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_unaccepted')
    await expect(validateVideoDelivery([input], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_unaccepted')
    await writeFile(join(root, 'ordinary.docx'), 'Ordinary document outside managed final scope')
    await expect(validateVideoDelivery([join(root, 'ordinary.docx')], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME).each([
  { layout: undefined, secondPageBreak: false },
  { layout: 'continuous', secondPageBreak: false },
  { layout: 'page_per_episode', secondPageBreak: true },
] as const)('exports ordered Chinese Markdown using the configured Python runtime with episode_layout $layout', async ({ layout, secondPageBreak }) => {
  const root = await mkdtemp(join(tmpdir(), 'screenplay-docx-runtime-'))
  try {
    const first = join(root, '第2集.md')
    const second = join(root, '第10集.md')
    const output = join(root, '完整剧本.docx')
    await writeFile(first, '# 第2集\n2-1 老屋 夜 内\n人物：林遥、周宁\n▲林遥放下信。\n林遥 OS：不能告诉他。\n周宁：你怎么了？\n林遥：没事。\n')
    await writeFile(second, '# 第10集\n10-1 门口 日 外\n人物：林遥\n▲林遥推开门。\n**【下集钩子】**\n林遥：是你？\n')
    expect(await exportScreenplayDocx({ inputs: [first, second], output, ...(layout === undefined ? {} : { episode_layout: layout }) }, {
      source: process.env.MUSE_TEST_PRIMARY_RUNTIME!, maxProjectBytes: 1000000, maxInputBytes: 10000, timeoutMs: 30000,
    })).toEqual({ output })
    const bytes = await readFile(output)
    expect(bytes.subarray(0, 2).toString()).toBe('PK')
    expect(bytes.length).toBeGreaterThan(1000)
    const runtime = await resolvePrimaryRuntime(process.env.MUSE_TEST_PRIMARY_RUNTIME!)
    const { stdout } = await promisify(execFile)(runtime.python, ['-c', [
      'from docx import Document',
      'from docx.oxml.ns import qn',
      'import json, sys',
      'doc = Document(sys.argv[1])',
      'normal = doc.styles["Normal"]',
      'print(json.dumps({"paragraphs": [p.text for p in doc.paragraphs], "font": normal.font.name,',
      '  "eastAsia": normal.element.rPr.rFonts.get(qn("w:eastAsia")),',
      '  "pageBreaks": [p.paragraph_format.page_break_before for p in doc.paragraphs if p.text.startswith("第")],',
      '  "headingKeepWithNext": doc.paragraphs[7].paragraph_format.keep_with_next}, ensure_ascii=False))',
    ].join('\n'), output], { windowsHide: true, timeout: 30000, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } })
    expect(JSON.parse(stdout)).toEqual({
      paragraphs: ['第2集', '2-1 老屋 夜 内', '人物：林遥、周宁', '▲林遥放下信。', '林遥 OS：不能告诉他。',
        '周宁：你怎么了？', '林遥：没事。', '第10集', '10-1 门口 日 外', '人物：林遥', '▲林遥推开门。', '【下集钩子】', '林遥：是你？'],
      font: 'SimSun', eastAsia: '宋体', pageBreaks: [null, secondPageBreak || null], headingKeepWithNext: true,
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('resolves the episode layout from the call, then the deployment, then continuous, and rejects other values', () => {
  expect(resolveEpisodeLayout(undefined, {})).toBe('continuous')
  expect(resolveEpisodeLayout(undefined, { episodeLayout: 'page_per_episode' })).toBe('page_per_episode')
  expect(resolveEpisodeLayout('continuous', { episodeLayout: 'page_per_episode' })).toBe('continuous')
  expect(resolveEpisodeLayout('page_per_episode', {})).toBe('page_per_episode')
  const invalid = JSON.parse('"per_page"') as 'continuous'
  expect(() => resolveEpisodeLayout(invalid, {})).toThrow('episode_layout must be one of')
  expect(() => resolveEpisodeLayout(undefined, { episodeLayout: invalid })).toThrow('episode_layout must be one of')
})

it('rejects an invalid episode layout before touching the filesystem or runtime', async () => {
  const invalid = JSON.parse('"per_page"') as 'continuous'
  await expect(exportScreenplayDocx({ inputs: ['/missing/a.md'], output: '/missing/a.docx', episode_layout: invalid },
    { source: 'unused', maxProjectBytes: 1000000, maxInputBytes: 1000, timeoutMs: 1000 })).rejects.toThrow('episode_layout must be one of')
})

it.skipIf(!process.env.MUSE_TEST_PRIMARY_RUNTIME)('accepts a directory alias for the same project but rejects a different project receipt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-project-alias-'))
  try {
    const original = join(root, 'original'), alias = join(root, 'alias'), other = join(root, 'other')
    await mkdir(original); await mkdir(other)
    const fixture = await acceptedVideo(original), otherFixture = await acceptedVideo(other)
    await symlink(original, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const output = join(original, 'final', 'accepted.docx')
    await exportScreenplayDocx({ inputs: [fixture.input], output }, deliveryConfig)
    const receiptPath = `${output}.screenplay.json`
    const receipt = z.object({ episodes: z.array(z.object({ project: z.string() }).loose()) }).loose()
      .parse(JSON.parse(await readFile(receiptPath, 'utf8')))
    receipt.episodes[0]!.project = join(alias, 'qa', 'screenplay-project.json')
    await writeFile(receiptPath, JSON.stringify(receipt))
    await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
    await expect(validateVideoDelivery([join(alias, 'final', 'accepted.docx')], deliveryConfig, new AbortController().signal)).resolves.toBeUndefined()
    receipt.episodes[0]!.project = otherFixture.projectPath
    await writeFile(receiptPath, JSON.stringify(receipt))
    await expect(validateVideoDelivery([output], deliveryConfig, new AbortController().signal)).rejects.toThrow('video_delivery_project')
  } finally { await rm(root, { recursive: true, force: true }) }
})
