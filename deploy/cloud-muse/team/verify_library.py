#!/usr/bin/env python3
"""核对剧本库与源工作区是否分叉（入库后防「库里留旧稿」）

用法：
    python3 tools/verify_library.py <剧名|剧本库里的剧目录|剧源目录> [--write] [--lib 目录]

    传的是剧源目录（转写生产/<剧名>-<编号>，里面有 episodes/）时，按剧名（去掉 -编号）映射到 剧本库/<剧名>，
    先说明这一步；库里没有同名目录就说「请按剧名传参」，不再把源当库、报「库内 N 集」（2026-12-08，意见 fe0a6d25）。

    --write   生成剧本库/<剧名>/SHA256SUMS（入库时落一次；只管各集 md，README.md 是说明文件，不进指纹）
    默认       比对库里每集 md 与源 episodes/ 的 sha256，列出差异

为什么需要：剧本库里的稿子只是 episodes/ 的复制件。源端再改正文、重导 Word，
库里的旧稿不会自己更新，也没有任何记录能察觉；只能靠全量 cmp，漏一次就留旧稿。

退出码：0 一致；1 有差异或缺件。
"""
import argparse
import hashlib
import os
import re
import sys

LIB_DEFAULT = '/var/lib/muse-cloud/workspace/剧本库'
SRC_DEFAULT = '/var/lib/muse-cloud/workspace/转写生产'
EP = re.compile(r'^第(\d+)集\.md$')


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def library_of(arg, lib_root):
    """(库目录或 None, 说明)：arg 是剧名 → 剧本库/<剧名>；是剧本库里的目录 → 它自己；是剧源目录（带 episodes/）→ 按剧名映射到
    剧本库/<剧名>，映射不到返回 None。"""
    if not os.path.isdir(arg):
        return os.path.join(lib_root, arg), None
    path = os.path.abspath(arg).rstrip('/')
    if os.path.dirname(path) == os.path.abspath(lib_root).rstrip('/') or not os.path.isdir(os.path.join(path, 'episodes')):
        return path, None
    candidate = os.path.join(lib_root, re.sub(r'-\d+$', '', os.path.basename(path)))
    note = f'传的是剧源目录 {path}，已按剧名映射到库里的 {candidate}'
    return (candidate if os.path.isdir(candidate) else None), note


def find_source(name, src_root):
    """剧本库里的剧名不带 id，源工作区带 -<id> 后缀，按前缀找唯一的那个。"""
    cands = [d for d in os.listdir(src_root)
             if os.path.isdir(os.path.join(src_root, d)) and d.startswith(name)]
    exact = [d for d in cands if re.match(re.escape(name) + r'-\d+$', d)]
    pick = exact or cands
    if len(pick) == 1:
        return os.path.join(src_root, pick[0])
    # 库名可能比源名长（带【转写稿】-v2 之类后缀）：按更短前缀再试，唯一即取
    for cut in range(len(name) - 1, 3, -1):
        head = name[:cut]
        hit = [d for d in os.listdir(src_root)
               if os.path.isdir(os.path.join(src_root, d)) and d.startswith(head)]
        if len(hit) == 1:
            return os.path.join(src_root, hit[0])
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('drama')
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--lib', default=LIB_DEFAULT)
    ap.add_argument('--src', default=SRC_DEFAULT)
    a = ap.parse_args()

    lib, note = library_of(a.drama, a.lib)
    if note:
        print(note)
    if lib is None:
        sys.exit(f'库里没有这部剧（{a.lib} 下没有与剧源同名的目录，还没入库？）；请按剧名传参：python3 tools/verify_library.py <剧名>')
    if not os.path.isdir(lib):
        sys.exit(f'找不到剧本库目录：{lib}')
    name = os.path.basename(lib.rstrip('/'))
    src = find_source(name, a.src)
    if not src:
        sys.exit(f'在 {a.src} 下找不到唯一对应的源工作区：{name}')
    src_ep = os.path.join(src, 'episodes')
    if not os.path.isdir(src_ep):
        sys.exit(f'源工作区没有 episodes/：{src_ep}')

    lib_files = {int(m.group(1)): f for f in os.listdir(lib) if (m := EP.match(f))}
    src_files = {int(m.group(1)): f for f in os.listdir(src_ep) if (m := EP.match(f))}

    if a.write:
        lines = []
        for n in sorted(lib_files):
            lines.append(f'{sha256(os.path.join(lib, lib_files[n]))}  第{n}集.md')
        out = os.path.join(lib, 'SHA256SUMS')
        with open(out, 'w', encoding='utf-8') as f:
            f.write('\n'.join(lines) + '\n')
        print(f'已写入 {out}（{len(lines)} 集）')
        return 0

    only_lib = sorted(set(lib_files) - set(src_files))
    only_src = sorted(set(src_files) - set(lib_files))
    diff = []
    for n in sorted(set(lib_files) & set(src_files)):
        if sha256(os.path.join(lib, lib_files[n])) != sha256(os.path.join(src_ep, src_files[n])):
            diff.append(n)

    # 与入库时落的 SHA256SUMS 比对（如果存在）
    sums = os.path.join(lib, 'SHA256SUMS')
    stale = []
    if os.path.exists(sums):
        recorded = {}
        for line in open(sums, encoding='utf-8'):
            parts = line.split()
            if len(parts) == 2 and (m := EP.match(parts[1])):
                recorded[int(m.group(1))] = parts[0]
        for n, h in recorded.items():
            if n in lib_files and sha256(os.path.join(lib, lib_files[n])) != h:
                stale.append(n)

    # README.md 若在 SHA256SUMS 里：它是说明/状态文件（入库后会追加「已入库（日期）」），不是稿件指纹；对不上只提示，不算「库内被改过」
    readme_note = None
    if os.path.exists(sums) and os.path.exists(os.path.join(lib, 'README.md')):
        for line in open(sums, encoding='utf-8'):
            parts = line.split()
            if len(parts) == 2 and parts[1] == 'README.md' and sha256(os.path.join(lib, 'README.md')) != parts[0]:
                readme_note = ('ℹ️ README.md 与 SHA256SUMS 里那一行对不上：README 是说明文件，不参与内容指纹，不算稿子被改过；'
                               '要让 sha256sum -c 也过，重算那一行（sha256sum README.md），以后 SHA256SUMS 只放各集 md 和整剧 Word')
    print(f'剧：{name}')
    print(f'库：{lib}　源：{src}')
    print(f'库内 {len(lib_files)} 集，源内 {len(src_files)} 集')
    if only_lib:
        print(f'❗库里多出（源已无）：{only_lib[:10]}{"…" if len(only_lib) > 10 else ""}')
    if only_src:
        print(f'❗库里缺（源有）：{only_src[:10]}{"…" if len(only_src) > 10 else ""}')
    if diff:
        print(f'❗内容分叉：{diff[:10]}{"…" if len(diff) > 10 else ""}')
    if stale:
        print(f'❗与入库指纹不符：{stale[:10]}（库内被改过）')
    if readme_note:
        print(readme_note)
    if not (only_lib or only_src or diff or stale):
        print('✅ 库与源逐集一致' + ('（与 SHA256SUMS 也一致）' if os.path.exists(sums) else '（未落 SHA256SUMS，可加 --write）'))
        return 0
    return 1


if __name__ == '__main__':
    sys.exit(main())