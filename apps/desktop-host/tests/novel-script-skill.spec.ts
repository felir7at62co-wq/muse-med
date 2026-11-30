/** Novel-to-script guidance carries the owner's 番茄 IP drama standard and points at the shared platform length figures. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const productRoot = fileURLToPath(new URL('../skills/', import.meta.url))

// 2026-11-30 owner decision: a chosen 番茄 short novel is converted whole into a 红果-only IP drama, 600–800 characters and at
// least 45 seconds an episode, without changing the story; the figures live once in the shared writing method.
it('turns a whole 番茄 short novel into a 红果 IP drama at the shared platform length', async () => {
  const skill = await readFile(join(productRoot, 'novel-to-script', 'SKILL.md'), 'utf8')
  const section = skill.slice(skill.indexOf('## 番茄小说 IP 剧'), skill.indexOf('## 交付'))
  expect(section).toMatch(/给原著写一张《受众卡》.*男频或女频.*改编后的受众要包含原著的读者.*可以多抓一类观众.*原著读者丢了就改回来/su)
  expect(section).toMatch(/短篇整本转：从开头写到结局，不挑段落.*普通改编不换梗/su)
  expect(section).toMatch(/每集 600–800 个汉字、不少于 45 秒（口径见 `screenplay-format` 写作品质「分集与篇幅」）/u)
  expect(section).toMatch(/分集表.*原文起止章节、本集事件和集尾钩子.*不按原文字数平均切/su)
  expect(section).toMatch(/约 10 集一份分给子代理.*主控合稿后做跨集核对/su)
  expect(section).toMatch(/没有授权记录时在交付说明里写「授权：待办」/u)
  expect(section).toMatch(/原文用数据站的原小说工具取进工作区，没加载就 `tool_search` 搜「原小说」/u)
  expect(section).toMatch(/`episode_check`.*`target_min_chars: 600`.*`target_max_chars: 800`.*`min_seconds: 45`.*`needs_action_time`.*补戏/su)
  expect(skill).toMatch(/要上平台的成稿按 `screenplay-format` 写作品质「分集与篇幅」里的平台口径/u)

  const episodes = await readFile(join(productRoot, 'muse-episode-design', 'references', 'episode-workflow.md'), 'utf8')
  expect(episodes).toMatch(/要上平台的成稿按 `screenplay-format` 写作品质「分集与篇幅」的平台口径落集界/u)
})
