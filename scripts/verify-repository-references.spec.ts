import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, type TestContext } from 'vitest'
import { findRepositoryReferences, repositoryCommits, scanRepositoryReferences, uniquePrefixMatch } from './verify-repository-references.ts'

const organizationUrl = `https://${['github.com', ['deepseek', 'harness'].join('-')].join('/')}`

function repository(test: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-repository-references-'))
  test.onTestFinished(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  })
  function git(args: string[], input?: string): string {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(root, 'global.gitconfig'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'Repository reference test',
        GIT_AUTHOR_EMAIL: 'repository-reference@example.invalid',
        GIT_COMMITTER_NAME: 'Repository reference test',
        GIT_COMMITTER_EMAIL: 'repository-reference@example.invalid',
      },
      ...(input === undefined ? {} : { input }),
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  }
  function write(file: string, source: string): void {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source)
  }
  git(['init', '--quiet'])
  write('tracked.md', 'release tags\n')
  git(['add', 'tracked.md'])
  const tree = git(['write-tree'])
  const commit = git(['commit-tree', tree, '-m', 'fixture'])
  git(['update-ref', 'HEAD', commit])
  return { root, git, write, commit, tree }
}

/** Two commit object bodies whose object names share at least `length` leading hexadecimal digits. */
function collidingCommitBodies(tree: string, length: number): [string, string] {
  const algorithm = tree.length === 64 ? 'sha256' : 'sha1'
  const seen = new Map<string, string>()
  for (let index = 0; ; index += 1) {
    const body = `tree ${tree}\nauthor T <t@example.invalid> 0 +0000\ncommitter T <t@example.invalid> 0 +0000\n\ncollision ${String(index)}\n`
    const prefix = createHash(algorithm).update(`commit ${String(Buffer.byteLength(body))}\0${body}`).digest('hex').slice(0, length)
    if (!/[a-f]/.test(prefix)) continue
    const previous = seen.get(prefix)
    if (previous !== undefined) return [previous, body]
    seen.set(prefix, body)
  }
}

describe('unique object-name prefix search', () => {
  it.each([
    [['aaa1', 'bbb2', 'ccc3'], 'bbb', 'bbb2'],
    [['abc1', 'abc2'], 'abc', undefined],
    [['a1', 'b2'], 'b', 'b2'],
    [['abc', 'abd'], 'abc', 'abc'],
    [['abc'], 'abd', undefined],
    [['abc'], 'abcd', undefined],
    [[], 'abc', undefined],
  ] as const)('finds in %j the one name starting with %s', (objects, prefix, expected) => {
    expect(uniquePrefixMatch(objects, prefix)).toBe(expected)
  })
})

describe('maintained repository reference policy', () => {
  it('retains pinned community source references while checking owned plugins and organization URLs', () => {
    const commit = 'd'.repeat(40)
    const commits = new Set([commit])
    expect(findRepositoryReferences('third_party/plugins/dsh-skill-mcp-panel/src/codec.ts', commit, commits)).toEqual([])
    expect(findRepositoryReferences('third_party/plugins/muse-douyin-download/src/index.js', commit, commits)).toHaveLength(1)
    expect(findRepositoryReferences('third_party/plugins/dsh-skill-mcp-panel/README.md', organizationUrl, commits)).toHaveLength(1)
  })
  it('retains the commits that the kept gateway release scripts name, and checks the rest of deploy/gateway', () => {
    const commit = 'e'.repeat(40)
    const commits = new Set([commit])
    // Each kept release names the commit it built, in its own dated folder.
    for (const folder of ['r40-20261127', 'r41-20261128', 'r41.1-20261128', 'r42-20261128', 'r43-20261128', 'r44-20261201', 'r45-20261201', 'r46-20261201', 'r47-20261201', 'r48-20261201', 'r49-20261201', 'r50-20261202', 'r51-20261202']) {
      expect(findRepositoryReferences(`deploy/gateway/${folder}/build.sh`, `C=${commit}`, commits)).toEqual([])
    }
    // The exclusion is the directory, not the release number: another date of the same release is checked.
    for (const file of ['deploy/gateway/README.md', 'deploy/gateway/r43-20261129/build.sh', 'deploy/gateway/r41.2-20261128/build.sh']) {
      expect(findRepositoryReferences(file, `C=${commit}`, commits)).toEqual([{ file, line: 1, kind: 'commit-hash' }])
    }
  })
  it('retains the commits that 体验测试 requests name, and checks a file of the same name elsewhere', () => {
    const commit = 'f'.repeat(40)
    const commits = new Set([commit])
    expect(findRepositoryReferences('体验测试/待测/T-20261201-01-全流程从零.md', `main ${commit}`, commits)).toEqual([])
    expect(findRepositoryReferences('docs/体验测试/说明.md', `main ${commit}`, commits)).toEqual([{ file: 'docs/体验测试/说明.md', line: 1, kind: 'commit-hash' }])
  })
  const numericCommit = String(6_344_383)

  it.each([
    ['uv.lock', `artifact = { size = ${numericCommit} }`],
    ['python/sdk/uv.lock', `sdist.size = ${numericCommit}`],
    ['fixture.json', `{"context_length": ${numericCommit}}`],
    ['package.json', `{"version": "1.0.${numericCommit}"}`],
    ['config.toml', `rev = "${numericCommit}"`],
    ['notes.md', `commit ${numericCommit}\nhttps://example.invalid/commit/${numericCommit}`],
    ['source.ts', `// commit ${numericCommit}`],
  ])('accepts decimal-only tokens in %s even when they name a commit', (file, source) => {
    expect(findRepositoryReferences(file, source, new Set([numericCommit]))).toEqual([])
  })

  it.each([7, 12, 40])('accepts a decimal-only %i-character token beside a hexadecimal commit', (length) => {
    const decimal = '1'.repeat(length)
    const hexadecimal = `${'1'.repeat(length - 1)}a`
    expect(findRepositoryReferences('source.md', `${decimal} ${hexadecimal}`, new Set([decimal, hexadecimal]))).toEqual([
      { file: 'source.md', line: 1, kind: 'commit-hash' },
    ])
    expect(findRepositoryReferences('source.md', decimal, new Set([decimal]))).toEqual([])
  })

  it.each([
    ['python/sdk/uv.lock', 'size = "HASH"', 1],
    ['fixture.json', '{"revision": "HASH"}', 1],
    ['notes.md', 'release\ncommit HASH', 2],
    ['交接说明.md', 'commit HASH', 1],
    ['source.ts', '// commit HASH', 1],
  ] as const)('rejects commit tokens containing a hex letter in %s', (file, template, line) => {
    const hash = `${numericCommit}a`
    expect(findRepositoryReferences(file, template.replace('HASH', hash), new Set([hash]))).toEqual([
      { file, line, kind: 'commit-hash' },
    ])
  })

  it('accepts byte counts in the real lockfile and still rejects references on added lines', () => {
    const file = 'python/sdk/uv.lock'
    const source = readFileSync(join(import.meta.dirname, '..', file), 'utf8').trimEnd()
    const sizes = new Set([...source.matchAll(/\bsize\s*=\s*(\d+)/g)].map(match => match[1] ?? ''))
    expect(sizes.size).toBeGreaterThan(0)
    expect(sizes).not.toContain('')
    expect(findRepositoryReferences(file, source, sizes)).toEqual([])
    const hash = `${numericCommit}a`
    expect(findRepositoryReferences(file, `${source}\n# commit ${hash}\n# ${organizationUrl}`, new Set([...sizes, hash]))).toEqual([
      { file, line: source.split('\n').length + 1, kind: 'commit-hash' },
      { file, line: source.split('\n').length + 2, kind: 'organization-url' },
    ])
  })

  it('excludes a real numeric commit prefix from both candidate resolution and file findings', (test) => {
    const fixture = repository(test)
    const algorithm = fixture.tree.length === 64 ? 'sha256' : 'sha1'
    for (let index = 0; ; index += 1) {
      const body = `tree ${fixture.tree}\nauthor T <t@example.invalid> 0 +0000\ncommitter T <t@example.invalid> 0 +0000\n\nnumeric ${String(index)}\n`
      const commit = createHash(algorithm).update(`commit ${String(Buffer.byteLength(body))}\0${body}`).digest('hex')
      if (!/^\d{7}/.test(commit) || !/[a-f]/.test(commit.slice(0, 40))) continue
      fixture.git(['hash-object', '-t', 'commit', '-w', '--stdin'], body)
      const decimal = commit.slice(0, 7)
      const hexadecimal = commit.slice(0, Math.max(8, commit.search(/[a-f]/) + 1))
      const source = `commit ${decimal}\ncommit ${hexadecimal}`
      expect(repositoryCommits(fixture.root, [source])).toEqual(new Set([hexadecimal]))
      fixture.write('references.md', source)
      expect(scanRepositoryReferences(fixture.root)).toEqual([
        { file: 'references.md', line: 2, kind: 'commit-hash' },
      ])
      return
    }
  })

  it('permits only the independent kit repository and its source URLs', () => {
    for (const suffix of ['', '.git', '/tree/main/packages/entry']) {
      expect(findRepositoryReferences('package.json', `${organizationUrl}/libreoffice-kit${suffix}`, new Set())).toEqual([])
    }
    for (const suffix of ['-other', '.example', 's']) {
      expect(findRepositoryReferences('package.json', `${organizationUrl}/libreoffice-kit${suffix}`, new Set())).toHaveLength(1)
    }
  })

  it('rejects complete and abbreviated commit identifiers in tracked, staged, and new files', (test) => {
    const fixture = repository(test)
    fixture.write('tracked.md', `release\n${fixture.commit}\n${fixture.commit.toUpperCase()}\n`)
    const firstLetterEnd = fixture.commit.search(/[a-f]/) + 1
    fixture.write('staged.md', fixture.commit.slice(0, Math.max(7, firstLetterEnd)))
    fixture.git(['add', 'staged.md'])
    fixture.write('new.md', `\0${fixture.commit.slice(0, Math.max(12, firstLetterEnd))}`)

    expect(scanRepositoryReferences(fixture.root)).toEqual(expect.arrayContaining([
      { file: 'tracked.md', line: 2, kind: 'commit-hash' },
      { file: 'tracked.md', line: 3, kind: 'commit-hash' },
      { file: 'staged.md', line: 1, kind: 'commit-hash' },
      { file: 'new.md', line: 1, kind: 'commit-hash' },
    ]))
    expect(scanRepositoryReferences(fixture.root)).toHaveLength(4)
  })

  it('checks available unreachable commits without requiring a branch or network', (test) => {
    const fixture = repository(test)
    const unreachable = fixture.git(['commit-tree', fixture.tree, '-m', 'unreachable fixture'])
    fixture.write('unreachable.md', unreachable)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'unreachable.md', line: 1, kind: 'commit-hash' },
    ])
  })

  it('does not fetch missing commits from a partial clone\'s promisor remote', (test) => {
    const remote = repository(test)
    remote.git(['config', 'uploadpack.allowFilter', 'true'])
    const clone = join(remote.root, 'partial-clone')
    remote.git(['clone', '--filter=blob:none', '--no-local', remote.root, clone])
    const missing = remote.git(['commit-tree', remote.tree, '-p', remote.commit, '-m', 'remote-only fixture'])
    remote.git(['update-ref', 'HEAD', missing])
    remote.write('partial-clone/new.md', missing)

    expect(scanRepositoryReferences(clone)).toEqual([])
    expect(execFileSync('git', ['cat-file', '--batch-check'], {
      cwd: clone,
      encoding: 'utf8',
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      input: `${missing}\n`,
    }).trim()).toBe(`${missing} missing`)
  })

  it('accepts blobs, trees, unknown hex, long digests, and identifiers embedded in alphanumeric words', (test) => {
    const fixture = repository(test)
    const blob = fixture.git(['hash-object', '-w', '--stdin'], 'blob fixture')
    fixture.write('accepted.md', [
      blob,
      fixture.tree,
      '0'.repeat(40),
      `${fixture.commit}${'0'.repeat(24)}`,
      fixture.commit.slice(0, 6),
      `prefix${fixture.commit}`,
      `${fixture.commit}suffix`,
      'dsh-v0.0.1-rc.1',
    ].join('\n'))
    expect(scanRepositoryReferences(fixture.root)).toEqual([])
  })

  it('accepts a prefix that two available commits share and rejects a longer unique prefix', (test) => {
    const fixture = repository(test)
    const [first, second] = collidingCommitBodies(fixture.tree, 7).map(body =>
      fixture.git(['hash-object', '-t', 'commit', '-w', '--stdin'], body))
    if (first === undefined || second === undefined) throw new Error('fixture must write two commits')
    let shared = 0
    while (first[shared] === second[shared]) shared += 1
    expect(shared).toBeGreaterThanOrEqual(7)
    fixture.write('ambiguous.md', first.slice(0, 7))
    fixture.write('unique.md', first.slice(0, shared + 1))
    expect(scanRepositoryReferences(fixture.root)).toEqual([{ file: 'unique.md', line: 1, kind: 'commit-hash' }])
  })

  it('accepts hexadecimal branch names that do not match the referenced commit identifier', (test) => {
    const fixture = repository(test)
    const branch = 'b'.repeat(12)
    fixture.git(['update-ref', `refs/heads/${branch}`, fixture.commit])
    fixture.write('branch.md', branch)
    expect(scanRepositoryReferences(fixture.root)).toEqual([])
  })

  it('excludes only ignored new files, vendored sources, frozen notes, and deleted files', (test) => {
    const fixture = repository(test)
    fixture.write('.gitignore', 'ignored.md\ntracked-ignore.md\n')
    fixture.write('ignored.md', fixture.commit)
    fixture.write('vendor/project/file.md', `${fixture.commit}\n${organizationUrl}`)
    fixture.write('.agents/notes/archived/process/frozen.md', `${fixture.commit}\n${organizationUrl}`)
    fixture.write('tracked-ignore.md', fixture.commit)
    fixture.git(['add', '--force', 'tracked-ignore.md'])
    unlinkSync(join(fixture.root, 'tracked.md'))

    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'tracked-ignore.md', line: 1, kind: 'commit-hash' },
    ])
  })

  it('exempts a commit identifier only in the pin record at the repository root', (test) => {
    const fixture = repository(test)
    fixture.write('upstream.json', `{\n  "pinnedCommit": "${fixture.commit}"\n}\n`)
    expect(scanRepositoryReferences(fixture.root)).toEqual([])
  })

  it('still rejects the same commit identifier in any other file at the root', (test) => {
    const fixture = repository(test)
    fixture.write('docs/example.md', fixture.commit)
    fixture.write('.agents/notes/proposed/process/example.md', fixture.commit)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: '.agents/notes/proposed/process/example.md', line: 1, kind: 'commit-hash' },
      { file: 'docs/example.md', line: 1, kind: 'commit-hash' },
    ])
  })

  it('still rejects a pin record that is not the repository-root file', (test) => {
    const fixture = repository(test)
    fixture.write('nested/upstream.json', fixture.commit)
    fixture.write('packages/preset/agent-presets/upstream.json', fixture.commit)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'nested/upstream.json', line: 1, kind: 'commit-hash' },
      { file: 'packages/preset/agent-presets/upstream.json', line: 1, kind: 'commit-hash' },
    ])
  })

  it('exempts only the pin record file, not every commit identifier in root files', (test) => {
    const fixture = repository(test)
    fixture.write('upstream.json', `{\n  "pinnedCommit": "${fixture.commit}"\n}\n`)
    fixture.write('notes.md', `notes\n\n${fixture.commit}\n`)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'notes.md', line: 3, kind: 'commit-hash' },
    ])
  })

  it('still rejects the organization URL inside the pin record', (test) => {
    const fixture = repository(test)
    fixture.write('upstream.json', `"pinnedCommit": "${fixture.commit}"\n${organizationUrl}/deepseek-harness\n`)
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'upstream.json', line: 2, kind: 'organization-url' },
    ])
  })

  it.skipIf(process.platform === 'win32')('inspects dangling symlink targets without following files outside the tree', (test) => {
    const fixture = repository(test)
    symlinkSync(`../${fixture.commit}`, join(fixture.root, 'reference-link'))
    symlinkSync('../outside', join(fixture.root, 'ordinary-link'))
    expect(scanRepositoryReferences(fixture.root)).toEqual([
      { file: 'reference-link', line: 1, kind: 'commit-hash' },
    ])
  })

  it('rejects literal, encoded, escaped, case-varied, and compatibility forms of the organization URL', () => {
    const fullwidth = organizationUrl.split('').map(character =>
      String.fromCodePoint(character.charCodeAt(0) + 0xfee0)).join('')
    const source = [
      organizationUrl,
      `${organizationUrl.toUpperCase()}/project`,
      organizationUrl.replaceAll('/', '\\/'),
      organizationUrl.replaceAll('/', String.raw`\u002f`),
      organizationUrl.replaceAll('/', String.raw`\x2f`),
      organizationUrl.replaceAll('/', '%2F').replace('github', '%67ithub'),
      organizationUrl.replaceAll('/', '&#47;'),
      organizationUrl.replaceAll('/', '&#x2f;'),
      organizationUrl.replaceAll('/', '&sol;').replaceAll('-', '&hyphen;'),
      fullwidth,
      `${organizationUrl}?tab=repositories`,
    ].join('\n')
    expect(findRepositoryReferences('source.md', source, new Set())).toEqual(
      source.split('\n').map((_line, index) => ({ file: 'source.md', line: index + 1, kind: 'organization-url' })),
    )
  })

  it('accepts distinct organization names and excludes the frozen and vendored paths', () => {
    expect(findRepositoryReferences('source.md', `${organizationUrl}-tools/project`, new Set())).toEqual([])
    expect(findRepositoryReferences('vendor/project/source.md', organizationUrl, new Set())).toEqual([])
    expect(findRepositoryReferences('.agents/notes/archived/process/frozen.md', organizationUrl, new Set())).toEqual([])
    expect(findRepositoryReferences('.agents/notes/implemented/process/current.md', organizationUrl, new Set()))
      .toEqual([{ file: '.agents/notes/implemented/process/current.md', line: 1, kind: 'organization-url' }])
  })
})
