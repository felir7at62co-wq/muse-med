/** Temporary after-exam knowledge-base layout shared by after-exam tests. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Config } from '../src/config.js'

/** Exact bytes of the examinable Skill in the fixture. */
export const SKILL_TEXT = '# Transcribe a drama\n\nWrite each spoken line as heard.\nMark the speaker before every line.\nKeep sound effects in brackets.\n'

/**
 * Lay out an opened exam folder, an unfinished learning folder, an examinable Skill and an empty inbox.
 * @param {object} t - Test context owning cleanup.
 * @returns {Promise<object>} Paths and the after-exam configuration for them.
 */
export async function examTree(t) {
  const base = await mkdtemp(join(tmpdir(), 'muse-after-exam-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'kb', '考后'), opened = join(root, '转写-20261130-示例剧')
  await mkdir(join(opened, '第1遍'), { recursive: true })
  await mkdir(join(opened, '第2遍'), { recursive: true })
  await mkdir(join(opened, '原稿'), { recursive: true })
  await writeFile(join(opened, '索引.md'), '---\ntitle: "示例剧 考后"\ndramas: ["示例剧"]\nshells: [9001]\nworks: ["hongguo:770001"]\n---\n\n# 索引\n第1遍、第2遍对照见子目录。\n')
  await writeFile(join(opened, '复盘.md'), '---\ntitle: 复盘\nstatus: done\n---\n\n看错写错：说话人标错 12 处，集中在多人对话。\n')
  await writeFile(join(opened, '第1遍', '对照.md'), '# 第1遍对照\n第3集：原稿 A 说，我们写成 B 说。\n')
  await writeFile(join(opened, '第1遍', '稿.md'), 'DRAFT_TEXT_NEVER_READ')
  await writeFile(join(opened, '原稿', '第001-010集.md'), 'ORIGINAL_TEXT_NEVER_READ')
  await writeFile(join(base, 'outside.md'), 'OUTSIDE_TEXT_NEVER_READ')
  await symlink(join(base, 'outside.md'), join(opened, '第2遍', '对照.md'))
  await writeFile(join(opened, '第2遍', '对照-第1-5集.md'), '# 第2遍对照（第1-5集）\n第2集：原稿 C 说，我们漏了这一句。\n')
  await writeFile(join(opened, '第2遍', '稿-第1-5集.md'), 'DRAFT_PART_NEVER_READ')
  await symlink(opened, join(root, '链接目录'))
  const learning = join(root, '学习-样例剧')
  await mkdir(join(learning, '对照'), { recursive: true })
  await writeFile(join(learning, '索引.md'), '# 索引\n')
  await writeFile(join(learning, '复盘.md'), '---\nstatus: writing\n---\n')
  await writeFile(join(learning, '对照', '第001-010集.md'), 'LEARNING_NOT_READY')
  const tools = join(base, 'workspace', 'tools')
  await mkdir(join(tools, 'ab-skills'), { recursive: true })
  const skillPath = join(tools, 'ab-skills', 'drama-transcribing.md')
  await writeFile(skillPath, SKILL_TEXT)
  const skillsFile = join(tools, 'ab-skills.json')
  await writeFile(skillsFile, JSON.stringify({ version: 1, skills: [{ name: 'drama-transcribing', exam: '转写', episodes: '1-10', status: '正式', path: skillPath,
    retired: [{ candidate: 'abcdefabcdef', old: 'Keep sound effects in brackets.', new: 'Drop sound effects.' }] }] }))
  const dropBox = join(base, 'workspace', '.exam-drop'), receiptBox = join(base, 'workspace', '.exam-drop-done')
  await mkdir(dropBox, { recursive: true }); await mkdir(receiptBox, { recursive: true })
  const afterExam = Config({ afterExam: { enabled: true, root, skillsFile, dropBox } }).afterExam
  return { base, root, opened, skillPath, skillsFile, dropBox, receiptBox, afterExam }
}
