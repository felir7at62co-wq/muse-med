#!/usr/bin/env python3
"""Scan the episodes of a renamed drama for names that were only half changed (feedback 56f879e5).

When a drama is renamed, every old full name is replaced by a new one. A half change is what a byte-for-byte comparison cannot see:
the old surname is left in front of a new given name (旧姓「顾」＋新名「立诚」→「顾立诚」), and reversing the replacement gives back the
original text, so every check of "does the text still equal the original" passes. This reads the episodes and lists, for the whole
drama in one run, every place the old surname characters stand, with the episode, the line number and the sentence.

  python3 rename_scan.py <drama workspace> --map <mapping file> [--pair 旧名=新名 ...] [--eps 1-20] [--max-list 80] [--no-save]

The mapping is old full name → new full name: a file with one pair a line (`顾立诚→沈立川`, `顾立诚 -> 沈立川`, `顾立诚＝沈立川`, `顾立诚=沈立川`) or a Markdown table whose
header has 原名 or 旧名 and 新名 (other tables and lines are ignored), and any number of `--pair`. The old surname characters are the first
characters of the old names. For each place one of them stands in an episode the scan says what it found:

  旧名残留     the whole old name is still there
  疑似半改名   the old surname is followed by the given part of a new name (顾立诚 when 立诚 is in 沈立川)
  单字         the old surname alone, not in a common word: look at it
  需人工判     the old surname inside a common word (回顾 照顾 允许 …): most are not names; counted and listed apart, never counted as hits

The first lines say how many places are listed of how many; the last line carries the exact totals whatever the list cuts:
`合计：扫了 N 集、命中 M 处、需人工判 K 处` (命中 = 旧名残留 + 疑似半改名 + 单字). The complete list is saved to
`<drama workspace>/work/证据-rename_scan-<YYYYMMDD>.txt` unless --no-save is given. It only reads the episodes. Exit code: 0 nothing found, 1 hits, 2 the
drama or the mapping could not be read.
"""
import argparse
import datetime
import os
import re
import sys

# common words that hold a surname character; a place inside one is 需人工判, not a hit. `--words FILE` (one word a line) adds to it.
COMMON = {
    "顾": "不顾 光顾 兼顾 回顾 惠顾 照顾 环顾 看顾 眷顾 顾全 顾及 顾客 顾忌 顾惜 顾盼 顾虑 顾问 顾不上 顾不得 左顾右盼 无暇顾及 顾此失彼",
    "许": "不许 也许 允许 准许 只许 容许 少许 或许 稍许 许久 许可 许多 许愿 许是 许诺 默许",
    "周": "一周 上周 下周 周全 周到 周围 周岁 周年 周期 周末 周详 周身 周转 周边 周遭 圆周 本周",
    "陈": "陈列 陈年 陈旧 陈设 陈词 陈述 新陈代谢",
    "李": "李子 行李",
    "王": "国王 王位 王国 王子 王牌 王者 称王",
    "张": "嚣张 开张 张力 张口 张嘴 张开 张扬 张望 张罗 张贴 慌张 扩张 紧张 铺张",
    "刘": "刘海",
    "林": "丛林 林子 林立 树林 森林 竹林",
    "黄": "发黄 蛋黄 黄昏 黄泉 黄色 黄豆 黄金",
    "孙": "外孙 子孙 孙儿 孙女 孙子 孙辈 曾孙",
    "马": "车马 马上 马力 马桶 马虎 马路 马车 马达 骏马 骑马",
    "朱": "朱砂 朱红",
    "胡": "胡乱 胡同 胡子 胡扯 胡椒 胡话 胡说 胡闹 胡思乱想",
    "何": "为何 任何 何不 何况 何处 何尝 何必 何时 何曾 何等 几何 如何 无论如何",
    "高": "提高 最高 高中 高价 高傲 高兴 高声 高处 高大 高层 高度 高档 高烧 高端 高级 高考 高跟",
    "罗": "张罗 罗列 罗盘",
    "郑": "郑重",
    "梁": "房梁 栋梁 梁上 脊梁",
    "谢": "不谢 凋谢 多谢 感谢 答谢 致谢 谢意 谢绝 谢谢 道谢 谢天谢地",
    "唐": "唐突",
    "于": "乐于 于是 位于 便于 免于 关于 出于 善于 在于 基于 处于 对于 属于 并于 忠于 敢于 源于 甘于 用于 由于 等于 终于 至于 趋于 过于 迫于 鉴于 限于 陷于",
    "董": "董事",
    "程": "全程 前程 射程 工程 旅程 日程 流程 程序 程度 章程 议程 课程 路程 过程 里程",
    "傅": "师傅",
    "钟": "分钟 座钟 挂钟 敲钟 时钟 钟声 钟头 钟情 钟表 闹钟",
    "姜": "生姜 老姜",
    "任": "上任 主任 任何 任凭 任务 任命 任性 任意 任由 任职 信任 到任 听任 委任 担任 放任 肩任 责任 连任 重任",
    "陆": "大陆 登陆 着陆 陆地 陆续",
    "苏": "复苏 苏醒",
    "叶": "叶子 叶片 叶绿 叶脉 枝叶 树叶 茶叶 落叶",
    "余": "业余 余下 余光 余力 余味 余地 余悸 余波 余生 余额 其余 剩余 多余 年余 有余 空余",
    "杜": "杜撰 杜绝",
    "戴": "佩戴 戴上 戴好 戴帽 戴着 戴罪 披戴 爱戴",
    "夏": "初夏 夏天 夏季 夏日 夏装 盛夏",
    "田": "农田 油田 田地 田埂 田径 田野 田间",
    "范": "典范 就范 师范 模范 示范 范例 范围 范畴 规范 防范",
    "方": "一方 前方 单方 双方 后方 地方 处方 多方 女方 对方 方位 方便 方向 方圆 方式 方才 方案 方法 方面 男方 药方 远方 四面八方",
    "石": "宝石 岩石 石像 石头 石子 石板 石桌 石阶",
    "贺": "庆贺 恭贺 祝贺 贺喜 贺电 贺礼 贺词 道贺",
    "白": "告白 坦白 明白 白云 白净 白发 白天 白布 白白 白眼 白纸 白色 白衣 白费 白酒 白领 空白 自白 苍白 蛋白",
    "史": "前史 历史 史上 史书 史料 史诗",
    "万": "一万 万一 万万 万事 万众 万分 万岁 万物 万籁 万能 万里 千万",
    "金": "基金 奖金 定金 押金 本金 现金 租金 薪金 订金 资金 酬金 金子 金属 金牌 金色 金融 金钱 金额 金黄 黄金 保证金",
    "黎": "黎明",
    "易": "交易 变易 容易 平易 易主 易于 易怒 易碎 简易 贸易 轻易",
    "常": "反常 家常 常事 常人 常客 常常 常年 常态 常有 常理 常见 常规 常识 常驻 平常 异常 往常 日常 正常 经常 通常 非常",
    "武": "动武 开武 文武 武侠 武力 武功 武器 武士 武打 武术 武装",
    "文": "中文 作文 公文 文书 文件 文具 文凭 文化 文员 文字 文学 文明 文案 文物 文章 文笔 文艺 文雅 文静 条文 简文 英文 论文",
    "赖": "依赖 抵赖 无赖 耍赖 赖皮 赖着 赖账",
    "江": "江南 江山 江岸 江水 江河 江湖 江边 江面 长江",
    "龙": "龙头 龙眼 龙卷风",
    "乔": "乔木 乔装 乔迁",
    "贾": "商贾",
    "丁": "叮 丁字 丁点 丁香 园丁 壮丁",
    "汪": "汪汪",
    "杨": "杨柳 杨树 杨梅",
    "萧": "萧条 萧瑟",
    "钱": "付钱 借钱 值钱 取钱 垫钱 大钱 存钱 小钱 工钱 房钱 有钱 本钱 欠钱 没钱 省钱 缺钱 花钱 要钱 讨钱 赔钱 赚钱 车钱 还钱 退钱 金钱 钱包 钱数 钱款 钱财 零钱 压岁钱 零花钱",
    "段": "一段 中段 分段 初段 前段 后段 地段 工段 手段 断段 时段 末段 段位 段子 段落 片段 路段 这段 那段 阶段",
    "雷": "地雷 打雷 雷击 雷同 雷声 雷电 雷达 雷雨 雷霆 雷鸣",
    "熊": "熊掌 熊熊 熊猫 狗熊 黑熊 北极熊 熊孩子",
    "孟": "孟浪",
    "侯": "侯爵 等候",
    "盛": "丰盛 兴盛 强盛 旺盛 昌盛 盛世 盛产 盛会 盛典 盛名 盛夏 盛大 盛宴 盛开 盛怒 盛情 盛水 盛汤 盛满 盛着 盛行 盛装 盛赞 盛饭 繁盛 茂盛 盛一碗 盛气凌人",
    "温": "低温 体温 保温 升温 回温 室温 恒温 气温 水温 温习 温吞 温和 温存 温室 温差 温度 温情 温暖 温柔 温水 温泉 温热 温顺 温饱 温馨 降温 高温",
    "康": "健康 安康 小康 康乐 康复 康庄大道",
    "陶": "熏陶 陶冶 陶器 陶瓷 陶醉",
}
HEADER_OLD = re.compile(r"原名|旧名|原角色名|原人物名")
HEADER_NEW = re.compile(r"新名|改名|新角色名|新人物名")
ARROWS = ("→", "->", "＝", "=", "＞", "=>")


def read_pairs(text):
    """[(old full name, new full name)] from a mapping text: `旧→新` lines or a table with 原名/旧名 and 新名 columns."""
    pairs = []
    old_col = new_col = None
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("|"):
            cells = [c.strip().strip("*`") for c in stripped.strip("|").split("|")]
            if re.fullmatch(r"[\s:\-|]+", stripped):
                continue
            o = next((i for i, c in enumerate(cells) if HEADER_OLD.search(c)), None)
            n = next((i for i, c in enumerate(cells) if HEADER_NEW.search(c)), None)
            if o is not None and n is not None:
                old_col, new_col = o, n
                continue
            if old_col is not None and max(old_col, new_col) < len(cells) and cells[old_col] and cells[new_col]:
                pairs.append((cells[old_col], cells[new_col]))
            continue
        old_col = new_col = None
        for arrow in ARROWS:
            if arrow in stripped and len(stripped) < 60:
                a, _, b = stripped.partition(arrow)
                a = re.split(r"[：:，,；;（(\s]", a.strip(" -*`「」·\t"))[-1]
                b = re.split(r"[，,；;。）)\s]", b.strip(" -*`「」·\t"))[0]
                if 1 < len(a) <= 6 and 1 < len(b) <= 6 and re.fullmatch(r"[\u4e00-\u9fff·]+", a) and re.fullmatch(r"[\u4e00-\u9fff·]+", b):
                    pairs.append((a, b))
                break
    seen, out = set(), []
    for pair in pairs:
        if pair not in seen and pair[0] != pair[1]:
            seen.add(pair)
            out.append(pair)
    return out


def common_words(extra=()):
    table = {c: [w for w in words.split() if c in w] for c, words in COMMON.items()}
    for word in extra:
        for c in set(word):
            table.setdefault(c, []).append(word)
    return table


def in_common_word(line, at, char, words):
    """True when the character at `at` is inside one of the common words that hold it."""
    for word in words.get(char, ()):
        start = line.find(word)
        while start != -1:
            if start <= at < start + len(word):
                return True
            start = line.find(word, start + 1)
    return False


def scan(episodes, pairs, words):
    """Every place an old surname character stands: ([hits], [common-word places]); a place is
    (episode, line number, kind, sentence, why)."""
    surnames = {old[0] for old, _new in pairs}
    olds = sorted({old for old, _new in pairs}, key=len, reverse=True)
    given = {new[1:] for _old, new in pairs if len(new) > 1}
    hits, common = [], []
    for ep in sorted(episodes):
        for number, line in enumerate(episodes[ep].splitlines(), 1):
            taken = set()
            for old in olds:
                start = line.find(old)
                while start != -1:
                    hits.append((ep, number, "旧名残留", line, f"旧名「{old}」还在"))
                    taken.update(range(start, start + len(old)))
                    start = line.find(old, start + 1)
            for at, char in enumerate(line):
                if char not in surnames or at in taken:
                    continue
                follows = next((g for g in given if line.startswith(g, at + 1)), None)
                if follows:
                    hits.append((ep, number, "疑似半改名", line, f"旧姓「{char}」后面是新名的名字部分「{follows}」"))
                elif in_common_word(line, at, char, words):
                    common.append((ep, number, "需人工判", line, f"「{char}」在常见词里"))
                else:
                    hits.append((ep, number, "单字", line, f"旧姓「{char}」单独出现"))
    return hits, common


def sentence(line, limit=60):
    line = line.strip()
    return line if len(line) <= limit else line[:limit] + "…"


def report_lines(drama, n_eps, pairs, hits, common, max_list, saved=None):
    shown = hits[:max_list]
    out = [f"本次列出 {len(shown)} 处，完整 {len(hits)} 处命中、{len(common)} 处需人工判，{'完整清单见 ' + saved if saved else '这次没落盘'}",
           f"# 改名半改扫描：{os.path.basename(os.path.normpath(drama))}（{n_eps} 集；映射 {len(pairs)} 对，旧姓 {'、'.join(sorted({o[0] for o, _n in pairs}))}）"]
    for ep, number, kind, line, why in shown:
        out.append(f"- 第{ep}集 第{number}行 [{kind}] {sentence(line)} （{why}）")
    if len(hits) > len(shown):
        out.append(f"（命中只列了前 {len(shown)} 处，实际 {len(hits)} 处；完整清单在落盘文件里）")
    if common:
        out.append(f"需人工判（旧姓在常见词里，多半不是人名）{len(common)} 处，前 {min(10, len(common))} 处：")
        for ep, number, kind, line, why in common[:10]:
            out.append(f"- 第{ep}集 第{number}行 {sentence(line, 40)} （{why}）")
    out.append(f"合计：扫了 {n_eps} 集、命中 {len(hits)} 处、需人工判 {len(common)} 处")
    return out


def read_episodes(drama, eps):
    folder = os.path.join(drama, "episodes")
    out = {}
    for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        found = re.match(r"第(\d+)集\.md$", name)
        if found and (eps is None or int(found.group(1)) in eps):
            with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as handle:
                out[int(found.group(1))] = handle.read()
    return out


def parse_eps(text):
    if not text:
        return None
    wanted = set()
    for part in text.split(","):
        if "-" in part:
            a, b = part.split("-", 1)
            wanted.update(range(int(a), int(b) + 1))
        elif part.strip():
            wanted.add(int(part))
    return wanted


def main(argv=None):
    ap = argparse.ArgumentParser(description="改名稿里旧姓残留（半改名）的整剧扫描")
    ap.add_argument("drama")
    ap.add_argument("--map", help="旧名→新名 映射文件（每行一对，或带 原名／新名 表头的表）")
    ap.add_argument("--pair", action="append", default=[], help="旧名=新名，可重复")
    ap.add_argument("--words", help="再加一批常见词（每行一个）")
    ap.add_argument("--eps")
    ap.add_argument("--max-list", type=int, default=80)
    ap.add_argument("--no-save", action="store_true")
    args = ap.parse_args(argv)
    drama = os.path.abspath(args.drama)
    pairs = []
    if args.map:
        try:
            with open(args.map, encoding="utf-8", errors="replace") as handle:
                pairs += read_pairs(handle.read())
        except OSError as error:
            print(f"读不了映射文件：{error}", file=sys.stderr)
            return 2
    for text in args.pair:
        old, _, new = text.partition("=")
        if old.strip() and new.strip():
            pairs.append((old.strip(), new.strip()))
    if not pairs:
        print("没有读到任何「旧名→新名」：用 --map 给映射文件，或 --pair 旧名=新名", file=sys.stderr)
        return 2
    extra = []
    if args.words:
        try:
            with open(args.words, encoding="utf-8", errors="replace") as handle:
                extra = [w.strip() for w in handle if w.strip() and not w.startswith("#")]
        except OSError:
            extra = []
    episodes = read_episodes(drama, parse_eps(args.eps))
    if not episodes:
        print(f"{drama}/episodes 下没有要扫的 第N集.md", file=sys.stderr)
        return 2
    hits, common = scan(episodes, pairs, common_words(extra))
    saved = None
    if not args.no_save:
        path = os.path.join(drama, "work", f"证据-rename_scan-{datetime.date.today():%Y%m%d}.txt")
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("\n".join(report_lines(drama, len(episodes), pairs, hits, common, len(hits) + 1, path)[1:]) + "\n")
            saved = path
        except OSError:
            saved = None
    print("\n".join(report_lines(drama, len(episodes), pairs, hits, common, args.max_list, saved)))
    return 1 if hits else 0


if __name__ == "__main__":
    sys.exit(main())
