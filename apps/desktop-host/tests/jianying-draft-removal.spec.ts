import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { removeConfirmedDraft } from '../src/jianying-draft-removal.ts'
import { publishWorkspacePath } from '../src/workspace-owner-lease.ts'

vi.mock('node:fs/promises', { spy: true })
vi.mock('../src/workspace-owner-lease.ts', { spy: true })

const content = JSON.stringify({ id: 'original-draft', tracks: [], materials: {} })
const metadata = JSON.stringify({ draft_id: 'original-draft', draft_name: '第一集' })
const audio = Buffer.from([0xff, 0, 0x41, 0x80])

async function writeDraft(directory: string) {
  await mkdir(join(directory, 'media'), { recursive: true })
  await writeFile(join(directory, 'draft_content.json'), content)
  await writeFile(join(directory, 'draft_meta_info.json'), metadata)
  await writeFile(join(directory, 'media', 'audio.bin'), audio)
}

async function expectOriginalDraft(directory: string) {
  expect(await readFile(join(directory, 'draft_content.json'), 'utf8')).toBe(content)
  expect(await readFile(join(directory, 'draft_meta_info.json'), 'utf8')).toBe(metadata)
  expect(await readFile(join(directory, 'media', 'audio.bin'))).toEqual(audio)
}

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-draft-removal-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const library = join(root, 'library')
  const draft = join(library, '第一集')
  await writeDraft(draft)
  return { root, library, draft, controller: new AbortController() }
}

it('moves only the confirmed direct child and returns its recoverable contents', async () => {
  const { library, draft, controller } = await fixture()
  const sibling = join(library, '第二集')
  await writeDraft(sibling)
  const confirm = vi.fn(async () => true)
  const result = await removeConfirmedDraft([library], draft, confirm, controller.signal)

  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  expect(result).toMatchObject({ status: 'removed', draft_path: draft })
  if (result.status !== 'removed') throw new Error('Expected the confirmed draft to move')
  await expect(lstat(draft)).rejects.toMatchObject({ code: 'ENOENT' })
  await expectOriginalDraft(result.recovery_path)
  await expectOriginalDraft(sibling)
  expect(await readdir(library)).toEqual(['第二集'])
})

it('preserves the original files when the user declines', async () => {
  const { library, draft, controller } = await fixture()
  const confirm = vi.fn(async () => false)
  const result = await removeConfirmedDraft([library], draft, confirm, controller.signal)

  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  expect(result).toEqual({ status: 'preserved', draft_path: draft })
  await expectOriginalDraft(draft)
})

it('rejects a replacement at the approved name and preserves both drafts', async () => {
  const { root, library, draft, controller } = await fixture()
  const original = join(root, 'original')
  const replacement = Buffer.from([1, 2, 3])
  const confirm = vi.fn(async () => {
    await rename(draft, original)
    await writeDraft(draft)
    await writeFile(join(draft, 'media', 'audio.bin'), replacement)
    return true
  })

  await expect(removeConfirmedDraft([library], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  await expectOriginalDraft(original)
  expect(await readFile(join(draft, 'media', 'audio.bin'))).toEqual(replacement)
})

it('preserves edits to the draft made while confirmation is open', async () => {
  const { library, draft, controller } = await fixture()
  const changed = JSON.stringify({ id: 'edited-draft', tracks: [{ name: 'edited' }] })
  const confirm = vi.fn(async () => {
    await writeFile(join(draft, 'draft_content.json'), changed)
    return true
  })

  await expect(removeConfirmedDraft([library], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  expect(await readFile(join(draft, 'draft_content.json'), 'utf8')).toBe(changed)
})

it('preserves the draft when cancelled during confirmation', async () => {
  const { library, draft, controller } = await fixture()
  const confirm = vi.fn(async () => {
    controller.abort(new Error('cancelled'))
    return true
  })
  await expect(removeConfirmedDraft([library], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  await expectOriginalDraft(draft)
})

it('keeps the original if confirmation is unavailable or the call has already been cancelled', async () => {
  const { library, draft, controller } = await fixture()
  const confirm = vi.fn(async () => { throw new Error('Confirmation unavailable') })

  await expect(removeConfirmedDraft([library], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  controller.abort()
  await expect(removeConfirmedDraft([library], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  await expectOriginalDraft(draft)
})

it('does not open confirmation after cancellation during preflight', async () => {
  const { library, draft, controller } = await fixture()
  const confirm = vi.fn(async () => true)
  const roots = () => {
    controller.abort()
    return [library]
  }

  await expect(removeConfirmedDraft(roots, draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).not.toHaveBeenCalled()
  await expectOriginalDraft(draft)
})

it('validates the library, direct parent and draft files before requesting confirmation', async () => {
  const { root, library, draft, controller } = await fixture()
  const nested = join(draft, 'nested')
  const outside = join(root, 'library-other', 'outside')
  const ordinary = join(library, 'ordinary')
  await writeDraft(nested)
  await writeDraft(outside)
  await mkdir(ordinary)
  await writeFile(join(ordinary, 'notes.txt'), 'keep')
  const confirm = vi.fn(async () => true)

  for (const target of [root, library, nested, outside, ordinary]) {
    await expect(removeConfirmedDraft([library], target, confirm, controller.signal))
      .resolves.toEqual({ status: 'preserved', draft_path: target })
  }
  expect(confirm).not.toHaveBeenCalled()
  await expectOriginalDraft(draft)
  await expectOriginalDraft(nested)
  await expectOriginalDraft(outside)
  expect(await readdir(ordinary)).toEqual(['notes.txt'])
})

it('preserves a registered library and any draft directory containing that library', async () => {
  const { library, draft, controller } = await fixture()
  const nestedLibrary = join(draft, 'nested-library')
  const nestedDraft = join(nestedLibrary, 'inner-draft')
  await writeDraft(nestedDraft)
  const confirm = vi.fn(async () => true)

  for (const otherLibrary of [draft, nestedLibrary]) {
    await expect(removeConfirmedDraft([library, otherLibrary], draft, confirm, controller.signal))
      .resolves.toEqual({ status: 'preserved', draft_path: draft })
  }
  expect(confirm).not.toHaveBeenCalled()
  await expectOriginalDraft(draft)
  await expectOriginalDraft(nestedDraft)
})

it('preserves an unresolved nested library registered through an alias to the selected library', async () => {
  const { root, library, draft, controller } = await fixture()
  const alias = join(root, 'library-alias')
  const missingNested = join(alias, '第一集', 'nested-library')
  const missingDraft = join(root, 'missing-parent', 'draft')
  await symlink(library, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const confirm = vi.fn(async () => true)

  await expect(removeConfirmedDraft([alias, missingNested], draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  await expect(removeConfirmedDraft([library], missingDraft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: missingDraft })
  expect(confirm).not.toHaveBeenCalled()
  await expectOriginalDraft(draft)
})

it.each([2, 3])('preserves a draft if a nested library is registered before lookup %i', async (registrationLookup) => {
  const { root, library, draft, controller } = await fixture()
  const nested = join(draft, 'nested-library')
  let lookups = 0
  const roots = () => ++lookups >= registrationLookup ? [library, nested] : [library]
  const confirm = vi.fn(async () => true)
  await mkdir(nested)

  await expect(removeConfirmedDraft(roots, draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  expect(await readdir(root)).toEqual(['library'])
  await expectOriginalDraft(draft)
})

it('preserves a draft if its editor library is unregistered while confirmation is open', async () => {
  const { library, draft, controller } = await fixture()
  let roots = [library]
  const confirm = vi.fn(async () => {
    roots = []
    return true
  })

  await expect(removeConfirmedDraft(() => roots, draft, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(confirm).toHaveBeenCalledExactlyOnceWith(draft)
  await expectOriginalDraft(draft)
})

it.each(['changed', 'unreadable'] as const)('retains both paths for review when moved draft evidence is %s', async (fault) => {
  const { library, draft, controller } = await fixture()
  const actual = await vi.importActual<typeof import('../src/workspace-owner-lease.ts')>('../src/workspace-owner-lease.ts')
  const edit = 'changed after the move'
  vi.mocked(publishWorkspacePath).mockImplementationOnce(async (source, destination, replace) => {
    await actual.publishWorkspacePath(source, destination, replace)
    await writeDraft(source)
    await writeFile(join(source, 'draft_content.json'), 'a new draft at the original location')
    if (fault === 'changed') await writeFile(join(destination, 'draft_content.json'), edit)
    else vi.mocked(lstat).mockRejectedValueOnce(new Error('Recovery path readback is unavailable'))
  })

  const result = await removeConfirmedDraft([library], draft, async () => true, controller.signal)
  expect(result).toMatchObject({ status: 'recovery_required', draft_path: draft, verified: false })
  if (result.status !== 'recovery_required') throw new Error('Expected both paths for recovery')
  expect(result.message).toContain('请勿自动重试、移回、删除或覆盖')
  expect(await readFile(join(draft, 'draft_content.json'), 'utf8')).toBe('a new draft at the original location')
  expect(await readFile(join(result.recovery_path, 'draft_content.json'), 'utf8')).toBe(fault === 'changed' ? edit : content)
  expect(await readFile(join(result.recovery_path, 'media', 'audio.bin'))).toEqual(audio)
})

it('preserves the draft and releases the empty recovery folder when the system refuses to move it', async () => {
  const { root, library, draft, controller } = await fixture()
  vi.mocked(publishWorkspacePath).mockRejectedValueOnce(Object.assign(new Error('Draft open'), { code: 'EPERM' }))

  await expect(removeConfirmedDraft([library], draft, async () => true, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  expect(await readdir(root)).toEqual(['library'])
  await expectOriginalDraft(draft)
})

it('keeps files added to the recovery folder if the system refuses the move', async () => {
  const { root, library, draft, controller } = await fixture()
  const actual = await vi.importActual<typeof import('../src/workspace-owner-lease.ts')>('../src/workspace-owner-lease.ts')
  vi.mocked(publishWorkspacePath).mockImplementationOnce(async (source, destination, replace) => {
    expect(replace).toBe(false)
    await mkdir(destination)
    await writeFile(join(destination, 'note.txt'), 'keep')
    await actual.publishWorkspacePath(source, destination, replace)
  })

  await expect(removeConfirmedDraft([library], draft, async () => true, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: draft })
  const [recovery] = (await readdir(root)).filter(name => name.startsWith('.muse-removed-draft-'))
  if (recovery === undefined) throw new Error('Expected the recovery folder to retain the added file')
  expect(await readFile(join(root, recovery, '第一集', 'note.txt'), 'utf8')).toBe('keep')
  await expectOriginalDraft(draft)
})

it('preserves a directory link inside the library and the draft it points to', async () => {
  const { root, library, controller } = await fixture()
  const outside = join(root, 'outside')
  await writeDraft(outside)
  const link = join(library, 'linked-draft')
  await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
  const confirm = vi.fn(async () => true)

  await expect(removeConfirmedDraft([library], link, confirm, controller.signal))
    .resolves.toEqual({ status: 'preserved', draft_path: link })
  expect(confirm).not.toHaveBeenCalled()
  expect((await lstat(link)).isSymbolicLink()).toBe(true)
  await expectOriginalDraft(outside)
})
