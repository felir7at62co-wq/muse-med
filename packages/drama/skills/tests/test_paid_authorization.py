"""Shipped instructions must not transfer the original operator's spending permission to a new user."""
from pathlib import Path
import unittest

SKILLS = Path(__file__).resolve().parents[1] / 'skills'


class PaidAuthorizationTests(unittest.TestCase):
    def test_token_and_old_authorization_do_not_authorize_a_new_user(self):
        text = (SKILLS / 'tweet-drama-key-manager/SKILL.md').read_text(encoding='utf-8')
        self.assertNotIn('用户已给出持续授权', text)
        self.assertNotIn('用户已授权项目范围内自主执行', text)
        self.assertIn('当前用户', text)
        self.assertIn('未授权', text)
        self.assertIn('先询问', text)
        self.assertIn('token 存在不等于花费授权', text)
        self.assertIn('不逐笔', text)
        self.assertIn('预算', text)
        self.assertIn('realCost', text)

    def test_character_reference_lookup_does_not_grant_production_use(self):
        text = (SKILLS / 'character-reference-library/SKILL.md').read_text(encoding='utf-8')
        for required in (
            '不要把制作平台的项目编号填入本地人物库的项目字段',
            '从同一结果取得 `catalog_asset_id` 与 `image_sha256`',
            '`pending_review` 只能作为只读比较，不能上传、发送给供应商、正式绑定、发布或跨项目复用',
            '即使是用户本人上传的图，当前工作流也不提供图库到制作平台的授权、传输或采用',
            '这些记录不改变原图审核状态，也不是生成输入',
        ):
            self.assertIn(required, text)
        for removed in ('jubian_character_reference_authorize', 'upload_character_reference',
                        'managed_reference_id', 'confirm_casting'):
            self.assertNotIn(removed, text)

    def test_character_reference_fallback_checks_required_inputs_and_current_quote(self):
        text = (SKILLS / 'character-reference-library/SKILL.md').read_text(encoding='utf-8')
        for required in (
            '先用 `drama_character_reference_project` 确认当前本地项目和角色',
            '不要把一次读取当作嵌套项目选择',
            '按当前剧本与项目自有的合格素材准备独立候选',
            '必需图库原图无法合法传入时，说明限制并停在提示词',
            '当前用户的授权、报价、目标资产与已有任务',
            '生成结果未知时只查原任务，不换键、改名或换目标重投',
            '主肖像缺脸、错脸、多余肢体或未要求的拼版属于不合格候选',
            '实际查看结果后分别报告画质、项目现行版本和镜头引用状态',
        ):
            self.assertIn(required, text)

    def test_paid_video_scope_is_recorded_and_stopping_is_left_to_judgment(self):
        core = (SKILLS / 'tweet-drama-core/SKILL.md').read_text(encoding='utf-8')
        self.assertIn('references/production-quality.md', core)
        text = (SKILLS / 'tweet-drama-core/references/production-quality.md').read_text(encoding='utf-8')
        for removed in ('按已有授权直接推进下一项', '若只需用户回复“继续”便能执行，直接执行'):
            self.assertNotIn(removed, text)
        for required in (
            '付费出视频按用户最近一次说的范围做',
            '用户明确说的整部剧、无人值守制作',
            '`work_scope.episode_ids`',
            '剩余额度都不代表用户要做这些集',
            '先问清楚再开始付费生成',
            '接着做范围内的下一项，不必等用户回复“继续”',
            '什么时候停下由你判断',
            '通常该汇报已提交的集号、分包数和费用',
        ):
            self.assertIn(required, text)


    def test_edit_only_requests_stop_before_paid_submission(self):
        text = (SKILLS / 'tweet-drama-core/SKILL.md').read_text(encoding='utf-8')
        self.assertIn('## 改卡与付费提交', text)
        for required in (
            '工具不读对话，这条线由你守',
            '就在原卡上 `edit_apply` 并回读，把改了什么告诉用户，然后停下，不提交生成',
            '用户说了生成、重生、重跑、提交或出片，才对用户点名的卡付费提交',
            '一次授权只管这一次，下一次改完要用户再说',
            '“继续”不等于同意提交',
            '用户在本会话说过“不要提交”“改好不准提交”“我检查”，或叫停过，之后每次改完都停下，等用户说提交',
            '后台通知不能代替用户开口',
            '不要新建卡、换 key 或改用批量提交绕过，把候选任务告诉用户，由用户决定',
            '只有已有卡不够，或用户明确要新卡、重建卡时，才 `create`',
        ):
            self.assertIn(required, text)
        quality = (SKILLS / 'tweet-drama-core/references/production-quality.md').read_text(encoding='utf-8')
        self.assertIn('用户只要求改卡、没说生成时，按 core 技能的“改卡与付费提交”改完就停', quality)
        self.assertIn('工具不读对话、不会替你拦，后台通知也不是用户的提交指示', quality)
        self.assertNotIn('用户明确暂停时保留断点', quality)

if __name__ == '__main__':
    unittest.main()
