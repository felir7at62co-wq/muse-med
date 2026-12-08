#!/usr/bin/env python3
"""双向对账：逐帧记录 <-> 帧文件目录

用法：
    python3 tools/verify_frames.py <剧工作区目录> [--total 集数] [--only 6,7,8]

检查内容（每集）：
    1. 记录里引用的每个 *.jpg / *.png 是否都能在磁盘找到（缺行）
    2. 磁盘上每个 *.jpg / *.png 是否都在记录里被引用（多行）
    3. 记录头是否写了「本集切点 N 个」或帧密度声明（可选，--require-header）

分类口径（2026-11-28 修订，v2）：
    - 真缺：引用的名字在本集帧目录和整个 frames/ 树下都找不到 → 算失败
    - 写法：区间写法（a~b.jpg、a..b.jpg）、模板占位（frame-0NN.jpg、XXX.jpg、%03d.jpg）
            能展开的展开后按真名比对；展开不了的只记为「写法待解析」，不算缺件
    - 别处：名字不在本集目录、但存在于 frames/ 其他位置（如 frames/_cut/01.jpg）
            记为「跨目录引用」，不算缺件

为什么这么分：2026-11-27~28 两次误报（一场错换 65 集整集报缺、47 集报占位符）都是把
「写法」当成「证据缺失」，导致差点拦下合格剧。脚本要能区分「没写出来」和「写的方式不同」。

    - 归档：该集帧图已被服务器每小时的任务挪到 TOS（剧目录里的 媒体-已移到TOS.json 列着，或帧目录里有
            已归档到TOS.txt）→ 不算缺件、不算失败，单独报「已归档」，见 tos_note.py（2026-12-08）

退出码：0 全部通过；1 存在问题；4 没有真问题，但有几集的帧图已按 11-30 规矩归档到 TOS，没法逐张对账。
"""
import argparse
import os
import random
import re
import sys

try:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import tos_note
except ImportError:  # an install that has no tos_note.py beside it: no archive notes, the old behaviour
    tos_note = None


def archived_entry(root, ep):
    """What tos_note knows about the archived frames of this episode, or None."""
    return tos_note.archived(root, ep) if tos_note else None

# 允许带 / 的路径写法（如 frames/_cut/01.jpg），也允许区间里的 ~ 和 ..
IMG = re.compile(r'([A-Za-z0-9_.\-/~%\u2013\u2014\uff5e]+?\.(?:jpg|jpeg|png))', re.I)
# 模板占位：NN/nn 系列、XXX、%03d、?
# 「头部可核声明」：记录里要能看出抽帧密度或帧总数（措辞各队不同，别要求同一种写法）
HEADER_RE = (r'本集[^。\n]{0,10}切点|切点 ?\d+ ?个|帧密度|every ?= ?\d|每 ?\d+(?:\.\d+)? ?秒'
             r'|抽帧间隔|抽帧方式|fps ?= ?\d|共 ?\d+ ?(?:帧|张)|总帧数|覆盖说明')

EXCLUDED_SEEN = set()
RUN = re.compile(r'[0NnXx]{2,}')


def is_placeholder(token):
    """占位写法判定：含 %03d 之类，或含「被分隔符包住的」0/N/X 混合串（0NN、00N、XXX）。

    关键是被分隔符包住：n0450.jpg 里的 n0 后面紧跟数字，是真名不是占位；
    frame-0NN.jpg 里的 0NN 前后是 - 和 .，才是占位。
    """
    if '%' in token or '?' in token:
        return True
    base = token.rsplit('/', 1)[-1].rsplit('.', 1)[0]
    for m in RUN.finditer(base):
        run = m.group(0)
        if not any(c in 'NnXx' for c in run):
            continue
        before = base[m.start() - 1] if m.start() else ''
        after = base[m.end()] if m.end() < len(base) else ''
        if before.isdigit() or after.isdigit():
            continue
        return True
    return False
# 区间写法：前缀 + 数字 + ~ 或 .. + 数字 + 扩展名
RANGE = re.compile(r'^(.*?)(\d+)(?:~|\uff5e|\.\.|\u2013|\u2014)(?:\1)?(\d+)(\.(?:jpg|jpeg|png))$', re.I)


def frame_dir(root, ep):
    """列出该集所有候选帧目录（不直接选第一个，见 pick_frame_dir）。"""
    cands = [os.path.join(root, 'frames', f'第{ep}集'),
             os.path.join(root, 'frames', f'{ep:04d}'),
             os.path.join(root, 'frames', f'{ep}')]
    return [c for c in cands if os.path.isdir(c)]


def pick_frame_dir(cands, refs):
    """多个候选目录并存时（如 第2集 与遗留的 0002），挑与记录引用重合最多的那个。

    2026-11-28：香囊里的信 第2集 同时有 frames/第2集/（现用）和 frames/0002/（旧稿遗留），
    按顺序取 0002 会把 22 张遗留帧报成「未引用」，整剧被误判。
    """
    if not cands:
        return None
    if len(cands) == 1:
        return cands[0]
    best, best_score = cands[0], -1
    for c in cands:
        names = {p.rsplit('/', 1)[-1] for p in walk_images(c, ())}
        score = len(refs & names)
        if score > best_score:
            best, best_score = c, score
    return best


def record_path(root, ep):
    p = os.path.join(root, 'frames', f'第{ep}集-逐帧记录.md')
    return p if os.path.exists(p) else None


def walk_images(d, exclude=()):
    """d 下的图片相对路径；路径任一层以 _ 开头、或名叫 0002b 这类变体目录的，默认跳过。"""
    out = set()
    for cur, dirs, fs in os.walk(d):
        for x in dirs:
            if is_excluded(x, exclude):
                EXCLUDED_SEEN.add(x)
        dirs[:] = [x for x in dirs if not is_excluded(x, exclude)]
        for f in fs:
            if f.lower().endswith(('.jpg', '.jpeg', '.png')):
                out.add(os.path.relpath(os.path.join(cur, f), d))
    return out


def is_excluded(name, extra=()):
    """只排除「归档/旧稿」类目录。像 _cut、_crops 这类辅助帧仍可能被记录引用，不能一刀切。"""
    if name in extra:
        return True
    if name.startswith('_旧') or name in ('_history', '_重复补帧') or name.startswith('_重复'):
        return True
    return bool(re.match(r'^\d+[a-z]$', name))


def expand_range(token):
    """把 frame-001~020.jpg / frame-001..020.jpg 展开成真名列表；不是区间返回 None。"""
    base = token.rsplit('/', 1)[-1]
    m = RANGE.match(base)
    if not m:
        return None
    prefix, a, b, ext = m.groups()
    a, b = int(a), int(b)
    if b < a or b - a > 5000:
        return None
    width = len(m.group(2))
    return [f'{prefix}{n:0{width}d}{ext}' for n in range(a, b + 1)]


def parse_alias_map(text):
    """解析「命名对照」里的简写映射，返回 {简写前缀: (真实目录, 真实文件名模板)}。

    例：下表 `fine-001.jpg`～`fine-008.jpg` ＝ `frames/0019/fine/run-P10aeh/frame-00N.jpg`
        → {'fine-': ('frames/0019/fine/run-P10aeh', 'frame-00N.jpg')}
    简写名（fine-001.jpg、A-001.jpg、times-001.jpg）在磁盘上并不存在，
    只有按这张对照表换算成真实路径才能判存在性。
    """
    alias = {}
    segments = []
    for line in text.splitlines():
        for seg in re.split(r'[；;]', line):
            if '＝' in seg or '=' in seg:
                segments.append(seg)
    for seg in segments:
        left, _, right = seg.partition('＝' if '＝' in seg else '=')
        ltok = [m.group(1) for m in IMG.finditer(left)]
        rtok = [m.group(1) for m in IMG.finditer(right)]
        if not ltok or not rtok:
            continue
        real = None
        for t in rtok:
            if '/' in t:
                real = t
        if not real:
            for t in rtok:
                if re.search(r'[0NnXx%]', t):
                    real = t
        if not real:
            real = rtok[-1]
        real = real.strip('./')
        if '/' in real:
            rd, rb = real.rsplit('/', 1)
        else:
            rd, rb = '', real
        # 简写前缀：取左侧第一个名字里「第一个数字之前」的部分
        first = ltok[0]
        m = re.match(r'^(.*?)\d', first)
        if not m:
            continue
        prefix = m.group(1)
        if prefix:
            alias[prefix.lower()] = (rd, rb)
    return alias


def pad_variant(ref, have_names):
    """同一张帧只差数字位数（frame-01.jpg 对 frame-001.jpg）时，算写法差异不算缺件。"""
    m = re.match(r'^(.*?)(\d+)(\.(?:jpg|jpeg|png))$', ref, re.I)
    if not m:
        return False
    head, num, ext = m.groups()
    for w in (2, 3, 4):
        if len(num) != w and f'{head}{num.zfill(w)}{ext}' in have_names:
            return True
    return False


def is_auxiliary(name):
    """拼图、联络表这类辅助产物不要求被逐帧引用。"""
    low = name.lower()
    return low.startswith('grid') or 'sheet' in low or low.startswith('_summary')


def resolve_alias(ref, root, alias):
    """简写名 → 真实文件是否存在。命中返回 True，无法判断返回 None。"""
    m = re.match(r'^([A-Za-z0-9_\-]*?)(\d+)\.(?:jpg|jpeg|png)$', ref, re.I)
    if not m:
        return None
    # 键取「第一个数字之前」，序号取「扩展名之前最后一段数字」
    head = re.match(r'^(.*?)\d', ref)
    key = head.group(1).lower() if head else ''
    nums = re.findall(r'\d+', ref.rsplit('.', 1)[0])
    if not key or not nums:
        return None
    num = nums[-1]
    entry = alias.get(key)
    if not entry:
        return None
    rd, rb = entry
    tm = re.match(r'^(.*?)([0NnXx%]+\w*|%0\d*d)(\.[A-Za-z]+)$', rb)
    if not tm:
        cand = os.path.join(root, rd, rb)
        return os.path.relpath(cand, root) if os.path.exists(cand) else False
    h, run, ext = tm.groups()
    width = len([c for c in run if c in '0NnXx%d'])
    cand = os.path.join(root, rd, f'{h}{num.zfill(width)}{ext}')
    return os.path.relpath(cand, root) if os.path.exists(cand) else False


PAIR = re.compile(r'([A-Za-z0-9_.\-]*?)(\d+)(\.(?:jpg|jpeg|png))\s*(?:至|到)\s*([A-Za-z0-9_.\-]*?)(\d+)\.(?:jpg|jpeg|png)', re.I)


def expand_pairs(text):
    """处理 `page001.jpg 至 page007.jpg` 这种用汉字连接的两端写法。"""
    out = set()
    for m in PAIR.finditer(text):
        head, a, ext, head2, b = m.groups()
        if head and head2 and head != head2:
            continue
        head = head or head2
        try:
            a, b = int(a), int(b)
        except ValueError:
            continue
        if b < a or b - a > 5000:
            continue
        width = len(m.group(2))
        out.update(f'{head}{n:0{width}d}{ext}' for n in range(a, b + 1))
    return out


def parse_refs(text):
    """返回 (真名集合, 由区间展开的真名集合, 无法解析的写法集合, 路径写法集合)。"""
    named, ranged, unresolved, pathlike = set(), expand_pairs(text), set(), set()
    for m in IMG.finditer(text):
        token = m.group(1).lstrip('./')
        if not token:
            continue
        # 模板占位（frame-0NN.jpg / e3-frame-00N.jpg / frame-XXX.jpg / e2-%03d.jpg）
        if is_placeholder(token):
            expanded = expand_range(token)
            if expanded:
                ranged.update(expanded)
            else:
                unresolved.add(token)
            continue
        expanded = expand_range(token)
        if expanded:
            ranged.update(expanded)
            continue
        if '..' in token or '~' in token:
            unresolved.add(token)
            continue
        if '/' in token:
            pathlike.add(token)
            named.add(token.rsplit('/', 1)[-1])
            continue
        named.add(token)
    return named, ranged, unresolved, pathlike


EMPTY_CELL = {'', '无', '—', '-', '–', '无字幕', '（无）', '(无)'}


def sample_subtitle_rows(text, k, seed):
    """从记录表格里抽 K 行「字幕列非空」的行，返回 [(时间码, 帧名, 字幕原文)]。

    列序各队不同：有的把 frame 放倒数第二列、字幕放最后一列；有的反过来。
    先按表头认列（含「字幕」的列＝字幕列，含「帧/文件名/图」的列＝帧列），
    认不出再退回「看图名在第几列」。
    """
    lines = [ln.strip() for ln in text.splitlines() if ln.strip().startswith('|')]
    if not lines:
        return []
    def cells_of(line):
        return [c.strip().strip('`') for c in line.strip().strip('|').split('|')]

    sub_i = frame_i = None
    header = cells_of(lines[0])
    for i, h in enumerate(header):
        if sub_i is None and '字幕' in h:
            sub_i = i
        if frame_i is None and ('帧' in h or '文件名' in h or '图' in h):
            frame_i = i
    rows = []
    for line in lines[1:]:
        cells = cells_of(line)
        if len(cells) < 3 or set(''.join(cells)) <= set('-: '):
            continue
        fi, si = frame_i, sub_i
        if fi is None:
            fi = next((i for i, c in enumerate(cells) if IMG.search(c)), None)
        if si is None and fi is not None:
            si = len(cells) - 1 if fi < len(cells) - 1 else fi - 1
        if fi is None or si is None or fi >= len(cells) or si >= len(cells):
            continue
        timecode, frame, subtitle = cells[0], cells[fi], cells[si]
        if not re.match(r'^[\d:.]+\s*(s|秒)?$', timecode.replace(' ', '')):
            continue
        if subtitle in EMPTY_CELL or not subtitle:
            continue
        rows.append((timecode, frame, subtitle))
    if not rows or k <= 0:
        return []
    return random.Random(seed).sample(rows, min(k, len(rows)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('root')
    ap.add_argument('--total', type=int, default=0)
    ap.add_argument('--only', default='')
    ap.add_argument('--require-header', action='store_true')
    ap.add_argument('--aux', default='',
                    help='逗号分隔的正则：命中者视为辅助帧，不参与「未引用」统计（如 ^f\\d{3}\\.jpg$）')
    ap.add_argument('--sample-subtitle', type=int, default=0,
                    help='每集随机抽 K 行「字幕列非空」的记录，输出帧路径供回帧核对')
    a = ap.parse_args()

    root = a.root.rstrip('/')
    only = {int(x) for x in a.only.split(',') if x.strip()} if a.only else None
    eps = sorted(only) if only else list(range(1, a.total + 1))
    if not eps:
        sys.exit('需要 --total 或 --only')

    frames_root = os.path.join(root, 'frames')
    global_index = set()
    if os.path.isdir(frames_root):
        for _cur, _dirs, _fs in os.walk(frames_root):
            for _f in _fs:
                if _f.lower().endswith(('.jpg', '.jpeg', '.png')):
                    global_index.add(_f)

    problems = []
    archived_eps = []          # (集, 一句话)：帧图已归档到 TOS，不是缺件
    samples = []
    miss_total = 0
    tr = tf = 0
    warn_notation = warn_elsewhere = 0
    for ep in eps:
        md, cands = record_path(root, ep), frame_dir(root, ep)
        if not md:
            problems.append((ep, '缺逐帧记录'))
            continue
        if not cands:
            gone = archived_entry(root, ep)
            if gone:
                archived_eps.append((ep, tos_note.note(gone)))
            else:
                problems.append((ep, '缺帧目录'))
            continue
        text = open(md, encoding='utf-8', errors='replace').read()
        # 判读用临时图（/tmp/…、明写「不列入交付」）不参与对账
        tmp_lines = [ln for ln in text.splitlines() if '/tmp/' in ln or '不列入交付' in ln]
        tmp_names = set()
        for ln in tmp_lines:
            tmp_names.update(m.group(1).rsplit('/', 1)[-1] for m in IMG.finditer(ln))
        named, ranged, unresolved, pathlike = parse_refs(text)
        alias = parse_alias_map(text)
        d = pick_frame_dir(cands, named | ranged)
        have_paths = walk_images(d)                                  # 相对路径，含子目录
        have_names = {p.rsplit('/', 1)[-1] for p in have_paths}       # 平铺文件名（任意深度）
        have_top = {f for f in have_paths if '/' not in f}

        refs = named | ranged
        # 对照表右侧的模板名（frame-0NN.jpg）本身不是引用，去掉
        refs -= {rb for (rd, rb) in alias.values()}
        refs -= tmp_names
        tr += len(refs)
        tf += len(have_paths)

        # 真缺：本集目录任意深度没有、整个 frames/ 树里没有同名文件、
        # 且按「命名对照」换算后仍不存在
        missing = set()
        alias_ok = set()
        for r in refs:
            if r in have_names or r in global_index:
                continue
            if resolve_alias(r, root, alias) or pad_variant(r, have_names):
                alias_ok.add(r)
                continue
            missing.add(r)
        # 归档：缺的名字在 TOS 归档清单里（或帧目录里只有 已归档到TOS.txt、一张图也没有）→ 不算缺件
        gone = archived_entry(root, ep) if missing else None
        if gone:
            explained = {r for r in missing if r in gone['names']} if gone['names'] else (set(missing) if not have_paths else set())
            if explained:
                missing -= explained
                archived_eps.append((ep, tos_note.note(gone)))
        # 别处：本集没有，但 frames/ 其他位置有（frames/_cut/01.jpg）或经对照换算存在
        elsewhere = (refs - missing) - have_names
        # 未引用：只看本集目录顶层（子目录是辅助帧，不要求被引用）
        # 记录里用占位写法声明了一类文件（如 page00N.jpg / f00N.jpg）时，
        # 该类下所有数字文件都算「已声明」，不再逐名要求被引用
        declared = set()
        for tok in unresolved:
            m = re.match(r'^([A-Za-z]+)[0-9A-Za-z]*\.', tok)
            if m:
                declared.add(m.group(1).lower())
        aux_res = [re.compile(x) for x in a.aux.split(',') if x.strip()]
        if declared:
            aux_res.append(re.compile(r'^(?:%s)\d+\.(?:jpg|jpeg|png)$' % '|'.join(sorted(declared)), re.I))
        # 有网格页时，f001.jpg 这类只是拼页中间产物，默认不算「应被引用」
        has_grid = any(re.match(r'^page\d+\.', f, re.I) for f in have_top)
        if has_grid:
            aux_res.append(re.compile(r'^f\d{3,4}\.(?:jpg|jpeg|png)$', re.I))
        extra = set()
        for f in have_top:
            if f in refs or is_auxiliary(f) or any(r.search(f) for r in aux_res):
                continue
            stem = f.rsplit('.', 1)[0]
            if re.search(r'(?<![\w.])' + re.escape(stem) + r'(?![\w.])', text):
                continue          # 记录里写成不带扩展名的帧名（f001），算已引用
            extra.add(f)

        warn_notation += len(unresolved)
        warn_elsewhere += len(elsewhere)

        note = []
        if missing:
            miss_total += len(missing)
            note.append(f'缺文件{len(missing)} 例:{sorted(missing)[:3]}')
        if extra:
            note.append(f'未引用{len(extra)} 例:{sorted(extra)[:3]}')
        if a.require_header and not re.search(HEADER_RE, text):
            note.append('头部无可核声明')
        if note:
            problems.append((ep, '；'.join(note)))

        if a.sample_subtitle:
            picked = sample_subtitle_rows(text, a.sample_subtitle, ep)
            for tc, frame, sub in picked:
                name = frame.rsplit('/', 1)[-1]
                hit = next((p for p in have_paths if p.rsplit('/', 1)[-1] == name), None)
                if hit:
                    shown = os.path.join(os.path.basename(d), hit)
                else:
                    rel = resolve_alias(name, root, alias)
                    shown = rel if rel else f'{name}(未找到)'
                samples.append((ep, tc, shown, sub))

    print(f'剧：{os.path.basename(root)}')
    print(f'检查 {len(eps)} 集；记录引用 {tr} 个文件名，磁盘帧文件 {tf} 张'
          f'；写法待解析 {warn_notation} 个，跨目录引用 {warn_elsewhere} 个（均不计为缺件）')
    print(f'披露：检查项 {tr}｜跳过/排除 {warn_notation + warn_elsewhere}｜缺失文件 {miss_total}'
          f'｜排除目录 {"、".join(sorted(EXCLUDED_SEEN)) or "无"}')
    if samples:
        print(f'\n字幕列抽查 {len(samples)} 行（每集 {a.sample_subtitle} 行，随机取自「字幕列非空」的行，需回帧看图确认）：')
        for ep, tc, path, sub in samples:
            print(f'  第{ep}集 {tc}  帧:{path}  记录字幕：{sub}')
        print('  抽查结论请写进该集 qa：「本集字幕列抽查 N 行」+ 结果。')

    if archived_eps:
        print(f'📦 {len(archived_eps)} 集帧图已归档到 TOS，没法逐张对账（不算缺件，不是丢失）：')
        for ep, msg in archived_eps[:12]:
            print(f'  第{ep}集：{msg}')
        if len(archived_eps) > 12:
            print(f'  （只列了前 12 集，实际 {len(archived_eps)} 集；其余同样已归档）')
    if not problems:
        if archived_eps:
            print(f'ℹ️ 没有真缺失、没有多行；{len(archived_eps)} 集帧图在 TOS，没法逐张对账（退出码 {tos_note.EXIT_ARCHIVED}）')
            return tos_note.EXIT_ARCHIVED
        print('✅ 双向对账通过：零缺行、零多行')
        return 0
    print(f'❌ {len(problems)} 集有问题：')
    for ep, msg in problems:
        print(f'  第{ep}集：{msg}')
    return 1


if __name__ == '__main__':
    sys.exit(main())