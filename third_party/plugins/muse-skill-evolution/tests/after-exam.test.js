import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AFTER_EXAM_SYSTEM, afterExamInput, candidateId, dropCandidate, examinableSkills, frontmatter, mentions, occurrences, parseChange, readReceipt, readyMaterial } from '../src/after-exam.js'
import { examTree, SKILL_TEXT } from './exam-tree.js'

const sha256 = data => createHash('sha256').update(data).digest('hex')

test('only completed opened folders are material, and only their review, index and comparison pages are read', async t => {
  const tree = await examTree(t)
  const folders = await readyMaterial(tree.afterExam)
  assert.deepEqual(folders.map(folder => folder.folder), ['转写-20261130-示例剧'])
  const [material] = folders
  assert.deepEqual(material.pages.map(page => page.path), ['知识库/考后/转写-20261130-示例剧/复盘.md', '知识库/考后/转写-20261130-示例剧/索引.md',
    '知识库/考后/转写-20261130-示例剧/第1遍/对照.md', '知识库/考后/转写-20261130-示例剧/第2遍/对照-第1-5集.md'])
  assert.doesNotMatch(JSON.stringify(material), /NEVER_READ|LEARNING_NOT_READY/)
  assert.deepEqual(material.names, ['示例剧', '9001', '770001'])
  assert.equal(material.reviewSha256, sha256(await readFile(join(tree.opened, '复盘.md'))))
  assert.equal(material.pages[2].sha256, sha256(await readFile(join(tree.opened, '第1遍', '对照.md'))))
})

test('the review marker is configurable and frontmatter lists are read', async t => {
  const tree = await examTree(t)
  assert.deepEqual(await readyMaterial({ ...tree.afterExam, doneMarker: 'state: final' }), [])
  assert.deepEqual(frontmatter('---\na: "x"\nb:\n  - one\n  - two\nc: [three, four]\n---\nbody'), { a: 'x', b: ['one', 'two'], c: ['three', 'four'] })
  assert.deepEqual(frontmatter('no frontmatter'), {})
  assert.deepEqual(frontmatter('---\ndramas: ["甲, 乙", "丙"]\nshells: [9001, 9002]\n---\n'), { dramas: ['甲, 乙', '丙'], shells: ['9001', '9002'] })
})

test('the examinable list gives each Skill its exact bytes, hash and retired changes, or a reason to wait', async t => {
  const tree = await examTree(t)
  const listed = await examinableSkills(tree.afterExam)
  assert.equal(listed.ok, true)
  assert.equal(listed.skills[0].base, sha256(SKILL_TEXT))
  assert.equal(listed.skills[0].text, SKILL_TEXT)
  assert.deepEqual(listed.skills[0].retired, [{ old: 'Keep sound effects in brackets.', new: 'Drop sound effects.' }])
  assert.deepEqual(await examinableSkills({ ...tree.afterExam, skillsFile: join(tree.base, 'missing.json') }), { ok: false, code: 'skills-file-unavailable' })
  await writeFile(tree.skillsFile, '{"version":2,"skills":[]}')
  assert.deepEqual(await examinableSkills(tree.afterExam), { ok: false, code: 'skills-file-invalid' })
  await writeFile(tree.skillsFile, JSON.stringify({ version: 1, skills: [{ name: 'drama-transcribing', path: join(tree.base, 'gone.md') }] }))
  assert.deepEqual(await examinableSkills(tree.afterExam), { ok: false, code: 'skill-file-unavailable', skill: 'drama-transcribing' })
})

test('the input keeps the whole Skill and review, shortens a late page and lists what was left out', async t => {
  const tree = await examTree(t)
  const [material] = await readyMaterial(tree.afterExam)
  const { skills } = await examinableSkills(tree.afterExam)
  const roomy = afterExamInput(material, skills, [], tree.afterExam)
  const input = JSON.parse(roomy.text)
  assert.equal(input.skills[0].text, SKILL_TEXT)
  assert.deepEqual(input.retired, [{ skill: 'drama-transcribing', old: 'Keep sound effects in brackets.', new: 'Drop sound effects.' }])
  assert.deepEqual(roomy.evidence.map(page => page.truncated), [false, false, false, false])
  const long = { ...material, pages: [...material.pages.slice(0, 2), { ...material.pages[2], text: '对照行。'.repeat(3000) }, { path: '知识库/考后/x/第3遍/对照.md', sha256: 'f'.repeat(64), text: 'late' }] }
  const tight = afterExamInput(long, skills, [{ skill: 'drama-transcribing', old: 'a', new: 'b', receipt: { status: 'rejected' } }], { ...tree.afterExam, inputMaxChars: 6000 })
  assert.ok(AFTER_EXAM_SYSTEM.length + tight.text.length <= 6000)
  assert.deepEqual(tight.evidence.map(page => page.truncated), [false, false, true])
  assert.deepEqual(tight.omitted, ['知识库/考后/x/第3遍/对照.md'])
  assert.deepEqual(JSON.parse(tight.text).alreadyProposed, [{ skill: 'drama-transcribing', old: 'a', new: 'b', status: 'rejected' }])
  assert.deepEqual(afterExamInput(material, [{ ...skills[0], text: 'x'.repeat(10_000) }], [], { ...tree.afterExam, inputMaxChars: 5000 }), { code: 'skill-too-large' })
})

test('a change must replace exactly one passage of a listed Skill with new, general text', async t => {
  const tree = await examTree(t)
  const { skills } = await examinableSkills(tree.afterExam)
  const options = tree.afterExam, names = ['示例剧', '9001']
  const change = fields => JSON.stringify({ action: 'change', skill: 'drama-transcribing', old: 'Mark the speaker before every line.',
    new: 'Mark the speaker before every line; in group scenes, confirm the speaker from the picture.', why: '复盘：说话人标错集中在多人对话。', expect: '说话人标错', ...fields })
  assert.deepEqual(parseChange(change({}), skills, [], names, options), { action: 'change', skill: 'drama-transcribing', old: 'Mark the speaker before every line.',
    new: 'Mark the speaker before every line; in group scenes, confirm the speaker from the picture.', why: '复盘：说话人标错集中在多人对话。', expect: '说话人标错' })
  assert.deepEqual(parseChange('```json\n{"action":"none","reason":"no Skill-caused mistake"}\n```', skills, [], names, options), { action: 'none' })
  const code = fields => parseChange(change(fields), skills, [], names, options).code
  assert.equal(code({ action: 'update' }), 'invalid-change-action')
  assert.equal(code({ skill: 'other-skill' }), 'unknown-skill')
  assert.equal(code({ old: 'A sentence that is not there.' }), 'old-not-found')
  assert.equal(code({ old: 'line' }), 'old-not-unique')
  assert.equal(code({ new: 'Mark the speaker before every line.' }), 'unchanged')
  assert.equal(code({ new: 'In 示例剧 always mark the speaker.' }), 'names-material')
  assert.equal(code({ why: 'shell 9001 showed it' }), 'names-material')
  assert.equal(parseChange(change({ expect: '作品 770001 的说话人标错' }), skills, [], ['770001'], options).code, 'names-material')
  assert.equal(parseChange(change({ expect: '19001 处说话人标错' }), skills, [], names, options).code, undefined)
  assert.equal(mentions('第 9001 集', '9001'), true)
  assert.equal(mentions('共 90012 字', '9001'), false)
  assert.equal(code({ new: `Use ${'K'.repeat(40)} as the marker.` }), 'invalid-change-text')
  assert.equal(code({ expect: 'x'.repeat(options.expectMaxChars + 1) }), 'invalid-change-text')
  assert.equal(code({ old: 'Keep sound effects in brackets.', new: 'Drop sound effects.' }), 'repeated')
  assert.equal(parseChange(change({}), skills, [{ skill: 'drama-transcribing', old: 'Mark the speaker before every line; in group scenes, confirm the speaker from the picture.', new: 'Mark the speaker before every line.' }], names, options).code, 'repeated')
  assert.throws(() => parseChange('not json', skills, [], names, options))
  assert.equal(occurrences('aaa', 'aa'), 2)
})

test('candidates are dropped under a final name with the agreed fields, and receipts are read back', async t => {
  const tree = await examTree(t)
  const id = candidateId({ skill: 'drama-transcribing', base: sha256(SKILL_TEXT), old: 'o', next: 'n' })
  assert.equal(id, sha256(`drama-transcribing\0${sha256(SKILL_TEXT)}\0o\0n`).slice(0, 12))
  const body = { version: 1, kind: 'skill-candidate', skill: 'drama-transcribing', base_sha256: sha256(SKILL_TEXT), old: 'o', new: 'n', why: 'w', expect: 'e',
    evidence: ['知识库/考后/转写-20261130-示例剧/复盘.md'], by: 'muse-skill-evolution', review: 'r'.repeat(64), created_at: '2026-12-05T10:00:00+08:00' }
  const { file, receipt } = await dropCandidate(tree.dropBox, body, new Date('2026-12-05T02:00:00.123Z'))
  assert.match(file, /^skill-20261205T020000Z-[a-f0-9]{8}\.json$/)
  assert.deepEqual(await readdir(tree.dropBox), [file])
  const bytes = await readFile(join(tree.dropBox, file))
  assert.deepEqual(JSON.parse(bytes), body)
  assert.equal(receipt, sha256(bytes).slice(0, 10))
  assert.equal(await readReceipt(tree.receiptBox, file), undefined)
  await writeFile(join(tree.receiptBox, file), JSON.stringify({ version: 1, file: 'skill-other.json', status: 'accepted', candidate: id, reason: '' }))
  assert.equal(await readReceipt(tree.receiptBox, file), undefined)
  await writeFile(join(tree.receiptBox, file), JSON.stringify({ version: 1, file, receipt: '0123456789', status: 'rejected', candidate: '', reason: '技能已经更新，按新版重出' }))
  assert.deepEqual(await readReceipt(tree.receiptBox, file), { status: 'rejected', candidate: '', reason: '技能已经更新，按新版重出' })
})
