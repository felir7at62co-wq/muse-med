#!/usr/bin/env python3
# accept_stat.py v1.6 (2026-12-08)
# 统一验收口径：一集一行，口径固定，改口径必须升版本号。
#
# v1.6（2026-12-08，主人定；意见 4f5b2874）：
#   字数口径改成「字数（不含标点）」：只算汉字、字母、数字（Unicode 的字母和数字，空白和标点都不算），和宿主 episode_check 的
#   lettersAndNumbers 同一个定义。以前只数汉字，所以台词里的英文和数字、「5G」「A 股」「2 点」不算字，同一集在两边报数不一样。
#   台词正文、台词整行、整集、▲ 字全部按这个口径；输出里写「字数（不含标点）」；写作规范里写「汉字」的字数门槛一律按这个口径数。
# v1.5（2026-12-07，意见 d6ff5eb1）：
#   移除：本机 python 没有 docx 时静默跳过 md↔docx（v1.4 的第 4 条，那样会把没核的当成过）。
#   新增：1. 没有 docx 的 python 会自动换成云上运行时的 python 重跑；换不了就把 md↔docx 记 FAIL，并给可复制的命令。
#         2. 首行印版本变更摘要。
#         3. 新列「整集」＝整集所有汉字（含标题、场次行、人物行、括注），只供趋势，压稿以 episode_check 为准。
#         4. 末行 ALL OK 只在所有必检项（场次、md↔docx、禁词、▲ 上限、帧对账）都实际跑过且都过时才印；
#            有跳过的项列在「未检查」里，末行改印「未全部检查」，不算全部通过。
#   md↔docx 一项从 v1.2 起就是收口必检，本版起不再有任何静默跳过它的路径。
# v1.4（2026-12-07，意见 32200935、60b8a931、d1b4615e；第 4 条已被 v1.5 取消）：
#   1. 帧对账改按名字对：记录里写了 *.jpg 名的，对盘上的帧图（本集帧目录任意深度，也认 frames/ 下别处）；
#      只有「记录里的帧盘上找不到」算 FAIL，盘上多帧、帧图已搬走（入库后搬去 TOS）、版式认不出都报「待人核」，不算 FAIL。
#      记录只写帧号、不写文件名的版式，才按行数对帧数（行＝首格是数字，或前两格里有时间码）。
#      旧版「帧N≠记录0」是首格不是数字的版式被数成 0 行；「帧0≠记录N」是帧图已搬走被数成 0 张。
#   2. ▲ 上限只印规范条文：写作规范 7.3「▲ 汉字 ≤ max(台词正文×2, 150)」。输出里不再出现「配乐集」
#      （那是 v1.2 的内部分支名，规范里没有这个词）；qa 引规范 7.3 的算式，不写自造名词。
#   3. 本脚本只数台词正文、▲ 字和比值，只读、不改任何文件；整集字数和压稿一律以 episode_check（整集所有汉字）为准，
#      脚本不判「超限需压稿」。
#   4. 本机 python 没有 docx 时，md↔docx 这一项跳过并说明，不再整个脚本报错退出。
# v1.3（主编 2026-12-05 18:25 定）：禁词里的工作标注只认带括号形式（待核）（暂称）（表外）（待定）。
# v1.2（Muse 2026-12-04）：台词正文 ≤80 字的集，▲ 上限取 max(台词正文×2, 150)（v1.4 起条文见写作规范 7.3）。
#
# 用法：
#   python3 tools/accept_stat.py <剧目录> [起始集] [结束集]
#
# 口径（v1.0）：
#   台词行   = 含全角冒号「：」的行，且不以 ▲ 开头、不是「人物：」行、不是场次行（^\d+-\d+ ）
#   台词正文 = 台词行里全角冒号之后的字数（不含标点；说话人标签与括注不算）
#   台词整行 = 台词行整行的字数（不含标点；含标签与括注）
#   ▲行/字   = 以 ▲ 开头的行及其字数（不含标点）
#   比值     = ▲字 / 台词正文
#   场次     = 场次行条数，首段必须是本集集号
#   md↔docx  = 非空行逐段字符串比对
#   帧对账   = 见 v1.4 第 1 条
#   禁词     = 近景/特写/全景/中景/镜头/机位（只扫 ▲ 行）＋（待核）（暂称）（表外）（待定）带括号形式（扫全文）
import os
import re
import sys
import unicodedata

JPG = re.compile(r'((?:[\w.\-]+/)*[\w.\-]+\.jpg)', re.I)
SEPARATOR = re.compile(r'^\s*\|?[\s:|-]{3,}\|?\s*$')
TIME_CELL = re.compile(r'^[≈~约]?\s*(?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?$|^[≈~约]?\s*\d+(?:\.\d+)?\s*s?(?:\s*[–—~-]\s*[≈~约]?\s*\d+(?:\.\d+)?\s*s?)?$')
_TREE = {}

BAN = ('近景', '特写', '全景', '中景', '镜头', '机位', '待核', '暂称', '表外')


def chars(text):
    """字数（不含标点）：汉字、字母、数字各算一个，标点和空白不算（Unicode 类别 L*、N*，同宿主 episode_check 的 lettersAndNumbers）。"""
    return sum(1 for ch in text if unicodedata.category(ch)[0] in 'LN')


def md_lines(p):
    return [l.rstrip('\n') for l in open(p, encoding='utf-8') if l.strip()]


def docx_paras(p):
    try:
        import docx
    except ImportError:
        return None
    return [x.text.rstrip() for x in docx.Document(p).paragraphs if x.text.strip()]


def docx_python():
    """The Python of the cloud's primary runtime, which has python-docx; None when it is not on this machine."""
    import glob
    found = sorted(glob.glob('/opt/muse/cloud/runtime/primary-runtime-*/dependencies/python/bin/python3'))
    return found[-1] if found else None


def maybe_reexec():
    """Runs this script again under the runtime Python when the current one has no python-docx (once, never from stdin)."""
    try:
        import docx  # noqa: F401
        return
    except ImportError:
        pass
    py = docx_python()
    script = sys.argv[0]
    if py and os.path.realpath(py) != os.path.realpath(sys.executable) and os.path.exists(script) and not os.environ.get('ACCEPT_STAT_REEXEC'):
        os.environ['ACCEPT_STAT_REEXEC'] = '1'
        os.execv(py, [py, script] + sys.argv[1:])


def frame_dir(root, ep):
    for name in (f'{ep:04d}', f'第{ep}集', str(ep)):
        d = os.path.join(root, 'frames', name)
        if os.path.isdir(d):
            return d
    return None


def jpgs_under(folder):
    """Lower-case basenames of every jpg under `folder`, at any depth (a folder is listed once per run)."""
    if folder not in _TREE:
        _TREE[folder] = {f.lower() for _, _, files in os.walk(folder) for f in files if f.lower().endswith('.jpg')}
    return _TREE[folder]


def real_names(text):
    """(names a record gives to single pictures, number of spellings that are not file names).

    A range (`f01..f11.jpg`, `a~b.jpg`, `01.jpg–31.jpg`) or a placeholder without a number (`XXX.jpg`) is a way of writing, not a
    missing file, and a picture named with a folder other than frames/ (a contact sheet under work/) is not one of the frames."""
    names, loose = set(), 0
    for m in JPG.finditer(text):
        token = m.group(1)
        base = os.path.basename(token).lower()
        if (m.start() and text[m.start() - 1] in '–—~～至') or '..' in base or '~' in base or not re.search(r'\d', base):
            loose += 1
        elif '/' in token and 'frames/' not in token.lower():
            continue
        else:
            names.add(base)
    return names, loose


def data_rows(text):
    """Cells of the data rows of the record's tables: not the header, not the separator."""
    lines = text.splitlines()
    rows = []
    for i, line in enumerate(lines):
        if not line.lstrip().startswith('|') or SEPARATOR.match(line):
            continue
        if i + 1 < len(lines) and SEPARATOR.match(lines[i + 1]):
            continue
        rows.append([c.strip() for c in line.strip().strip('|').split('|')])
    return rows


def frame_check(root, ep):
    """Reconciles one episode's frame record with its pictures: (None, '') when they agree, ('fail', why) or ('review', why)."""
    rp = os.path.join(root, 'frames', f'第{ep}集-逐帧记录.md')
    if not os.path.exists(rp):
        return 'fail', '缺帧记录'
    with open(rp, encoding='utf-8', errors='replace') as handle:
        text = handle.read()
    named, loose = real_names(text)
    fd = frame_dir(root, ep)
    disk = jpgs_under(fd) if fd else set()
    if not disk:
        return 'review', '帧图不在盘上（入库后搬去 TOS 属正常；还在做的剧要补抽帧）'
    if named:
        anywhere = jpgs_under(os.path.join(root, 'frames'))
        missing = sorted(n for n in named if n not in disk and n not in anywhere)
        if missing:
            return 'fail', f'记录里有 {len(missing)} 张帧盘上找不到（如 {missing[0]}）'
        extra = sorted(disk - named)
        if extra and not loose:
            return 'review', f'盘上有 {len(extra)} 张帧记录里没写（如 {extra[0]}）'
        if loose:
            return 'review', f'记录里有 {loose} 处区间或占位写法，没法逐张对（盘上 {len(disk)} 张）'
        return None, ''
    rows = [r for r in data_rows(text) if r and (re.fullmatch(r'\d+', r[0]) or any(TIME_CELL.match(c) for c in r[:2]))]
    if not rows:
        return 'review', '版式未认出：记录里既没有帧文件名，也没有首格是数字或带时间码的行'
    top = len([f for f in os.listdir(fd) if f.lower().endswith('.jpg')])
    if len(rows) != top:
        return 'fail', f'帧{top}≠记录{len(rows)}'
    return None, ''


def stat(root, ep):
    md_p = os.path.join(root, 'episodes', f'第{ep}集.md')
    if not os.path.exists(md_p):
        return ep, None, ['缺正文']
    md = md_lines(md_p)
    talk = [l for l in md if '：' in l and not l.startswith('▲')
            and not l.startswith('人物：') and not re.match(r'^\d+-\d+ ', l)]
    act = [l for l in md if l.startswith('▲')]
    ft = sum(chars(l.split('：', 1)[1]) for l in talk)
    wh = sum(chars(l) for l in talk)
    whole_all = chars('\n'.join(md))
    fa = sum(chars(l) for l in act)
    sc = [l for l in md if re.match(r'^\d+-\d+ ', l)]
    bad = []
    if not sc or not sc[0].startswith(f'{ep}-'):
        bad.append(f'首场不是本集集号:{sc[0][:8] if sc else "无场次"}')
    review = []
    dx = os.path.join(root, 'final', f'第{ep}集.docx')
    if not os.path.exists(dx):
        bad.append('缺docx')
    else:
        ps = docx_paras(dx)
        if ps is None:
            bad.append('md↔docx 没核（本机 python 没有 docx）')
        elif len(md) != len(ps) or any(a != b for a, b in zip(md, ps)):
            bad.append(f'md≠docx({len(md)}/{len(ps)})')
    kind, why = frame_check(root, ep)
    if kind == 'fail':
        bad.append(why)
    elif kind == 'review':
        review.append(why)
    # v1.1：景别/机位词只扫 ▲ 行（台词里人物说「镜头」不算违规）；
    # 工作标注（待核/暂称/表外）扫全文。
    shot_words = BAN[:6]
    hit = [w for w in shot_words if any(w in l for l in act)]
    # v1.3（主编 2026-12-05 18:25 定）：工作标注只认带括号形式——
    # （表外）（待定）（暂称）（待核）；裸词不判，台词原句里的「表外资金」不算违规。
    full = '\n'.join(md)
    hit += [w for w in BAN[6:] if (f'（{w}）' in full or f'({w})' in full)]
    if hit:
        bad.append('禁词:' + ','.join(hit))
    # ▲ 上限：写作规范 7.3，▲ 字数 ≤ max(台词正文×2, 150)（字数＝不含标点）；只报数，压稿以 episode_check 为准
    cap = max(ft * 2, 150)
    relaxed = bool(ft) and fa > ft * 2 and fa <= cap
    if ft and fa > cap:
        bad.append(f'▲{fa}>上限{cap}（规范 7.3 的算式；只供趋势，压稿以 episode_check 为准）')
    return ep, dict(talk=len(talk), body=ft, whole=wh, all_han=whole_all, act=len(act), act_ch=fa,
                    ratio=(fa / ft if ft else 0), scenes=len(sc), cap=cap,
                    relaxed=relaxed, review=review), bad


def main():
    maybe_reexec()
    if len(sys.argv) < 2:
        print(__doc__ or 'usage: accept_stat.py <剧目录> [起始集] [结束集]')
        return 2
    root = sys.argv[1]
    eps = sorted(int(m.group(1)) for f in os.listdir(os.path.join(root, 'episodes'))
                 if (m := re.match(r'第(\d+)集\.md$', f)))
    lo = int(sys.argv[2]) if len(sys.argv) > 2 else (eps[0] if eps else 1)
    hi = int(sys.argv[3]) if len(sys.argv) > 3 else (eps[-1] if eps else 0)
    print(f'口径 v1.6  {root}｜v1.6 起「字数」＝字数（不含标点）：只算汉字、字母、数字，和 episode_check 同口径；'
          'v1.5 移除：docx 读不了时的静默跳过；新增：整集列、未检查清单、末行 ALL OK 的条件、没有 docx 时自动换运行时 python'
          '（v1.4 移除：帧数对帧数、「配乐集」名；新增：按名字对帧、规范 7.3 的 ▲ 上限算式）')
    print('只数台词正文、▲ 字和比值，只读；整集字数和压稿以 episode_check（整集所有字数，不含标点）为准，「整集」列只供趋势，本脚本不判「需压稿」。')
    print('集  台词行 台词正文 整行  整集  ▲行 ▲字  比   场次  ▲上限  结论')
    fails = 0
    reviews = 0
    unchecked = []
    docx_missing = False
    for ep in range(lo, hi + 1):
        n, s, bad = stat(root, ep)
        if s is None:
            print(f'{n:<3} ————————————————————— {"; ".join(bad)}')
            fails += 1
            continue
        parts = []
        if bad:
            parts.append('; '.join(bad))
        elif s['relaxed']:
            parts.append(f"口径内·▲上限按规范 7.3 取 max(台词正文×2,150)={s['cap']}")
        if s['review']:
            reviews += 1
            unchecked.append(f'第{n}集 帧对账：' + '；'.join(s['review']))
            parts.append('待人核：' + '；'.join(s['review']))
        verdict = '；'.join(parts) or 'OK'
        if bad:
            fails += 1
        docx_missing = docx_missing or any('没有 docx' in b for b in bad)
        print(f'{n:<3} {s["talk"]:>5} {s["body"]:>7} {s["whole"]:>5} {s["all_han"]:>5} {s["act"]:>4} '
              f'{s["act_ch"]:>4} {s["ratio"]:>5.2f} {s["scenes"]:>4} {s["cap"]:>6}  {verdict}')
    print(f'FAIL 集数: {fails}')
    if docx_missing:
        py = docx_python()
        print('md↔docx 没核：本机 python 没有 docx，也换不了运行时 python；用能 import docx 的 python 重跑：'
              + (f'{py} {sys.argv[0]} {" ".join(sys.argv[1:])}' if py else 'python3 <含 python-docx 的环境> tools/accept_stat.py <剧目录>'))
    if unchecked:
        print(f'未检查：帧对账 {reviews} 集没能逐张对（帧图不在盘上、盘上多帧或写法认不出），要人核；下面列前 5 条：')
        for line in unchecked[:5]:
            print('  ' + line)
    if fails:
        print('FAIL：有必检项不过。')
    elif unchecked:
        print('未全部检查：没有 FAIL，但上面「未检查」的项没跑完，不能当作全部通过。')
    else:
        print('ALL OK（场次、md↔docx、禁词、▲ 上限、帧对账都实际跑过，都过）')
    return 0 if fails == 0 else 1


if __name__ == '__main__':
    sys.exit(main())