"""Derive the tested Chromium seccomp profile from Playwright's pinned profile."""

import argparse
import hashlib
import json
import os
import stat
import sys
from pathlib import Path

SOURCE_SHA256 = 'cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849'
OUTPUT_SHA256 = '35ebeac32d21df726c0c2ee54eee040f450025fe8579654a60f2cae1539c5abd'


def derive(source):
    """Allow only the chroot call needed inside Chromium's user namespace."""
    if hashlib.sha256(source).hexdigest() != SOURCE_SHA256:
        raise ValueError('Playwright 配置摘要不匹配')
    profile = json.loads(source)
    if profile.get('defaultAction') != 'SCMP_ACT_ERRNO' or not isinstance(profile.get('syscalls'), list):
        raise ValueError('Playwright 配置无效')
    profile['syscalls'].insert(0, {'comment': 'Allow Chromium sandbox chroot within its user namespace',
                                   'names': ['chroot'], 'action': 'SCMP_ACT_ALLOW', 'args': [], 'includes': {}, 'excludes': {}})
    output = (json.dumps(profile, indent=2) + '\n').encode('utf-8')
    if hashlib.sha256(output).hexdigest() != OUTPUT_SHA256:
        raise ValueError('生成的沙箱配置摘要不匹配')
    return output


def main():
    parser = argparse.ArgumentParser(description='生成经过核对的 Chromium seccomp 配置。')
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    try:
        parent = args.output.parent
        info = parent.lstat()
        if (not args.output.is_absolute() or parent.resolve(strict=True) != parent or not stat.S_ISDIR(info.st_mode)
                or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700):
            raise ValueError('输出目录必须只允许运行账号访问')
        output = derive(args.source.read_bytes())
        fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        with os.fdopen(fd, 'wb') as target:
            target.write(output); target.flush(); os.fsync(target.fileno())
        print('已生成 Chromium 沙箱配置')
    except (OSError, ValueError, TypeError, KeyError):
        print('沙箱配置未生成，请核对官方来源和目录权限', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
