"""Accept the supplied OpenVPN client profile without executable hooks."""

import ipaddress
import os
import re
import stat
from pathlib import Path


class ProfileError(ValueError):
    pass


def read_profile(directory, name):
    """Check a private profile directory and return its numeric VPN endpoint."""
    root = Path(directory)
    if not root.is_absolute() or root.resolve(strict=True) != root:
        raise ProfileError('VPN 目录路径无效')
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise ProfileError('VPN 目录必须只允许运行账号访问')

    def private_file(filename):
        if not isinstance(filename, str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}', filename) or filename in ('.', '..'):
            raise ProfileError('VPN 文件名无效')
        file = root / filename
        info = file.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) not in (0o400, 0o600) or info.st_size > 1024 * 1024):
            raise ProfileError('VPN 文件权限无效')
        return file

    try:
        raw = private_file(name).read_text(encoding='utf-8')
        if len(raw) > 32_768:
            raise ProfileError('VPN 配置过大')
        directives = {}
        allowed = {'client', 'dev', 'proto', 'remote', 'resolv-retry', 'nobind', 'ca', 'cert', 'key',
                   'remote-cert-tls', 'cipher', 'verb', 'compress', 'auth-user-pass'}
        for line in raw.splitlines():
            line = line.strip()
            if not line or line.startswith(('#', ';')):
                continue
            if any(character in line for character in ('"', "'", '\\', '\x00')):
                raise ProfileError('VPN 配置包含未支持的语法')
            parts = line.split()
            if parts[0] not in allowed or parts[0] in directives:
                raise ProfileError('VPN 配置包含未支持的指令')
            directives[parts[0]] = parts[1:]
        expected = {'client': [], 'dev': ['tun'], 'proto': ['tcp'], 'nobind': [],
                    'remote-cert-tls': ['server'], 'auth-user-pass': []}
        if any(directives.get(key) != value for key, value in expected.items()):
            raise ProfileError('VPN 客户端配置不完整')
        remote = directives.get('remote', [])
        if len(remote) != 2 or not remote[1].isascii() or not remote[1].isdecimal():
            raise ProfileError('VPN 地址必须是 IPv4 和端口')
        address, port = str(ipaddress.IPv4Address(remote[0])), int(remote[1])
        if not 1 <= port <= 65535:
            raise ProfileError('VPN 端口无效')
        names = []
        for key in ('ca', 'cert', 'key'):
            value = directives.get(key, [])
            if len(value) != 1:
                raise ProfileError('VPN 证书配置不完整')
            private_file(value[0]); names.append(value[0])
        if len(set(names)) != 3:
            raise ProfileError('VPN 证书文件重复')
        if ('resolv-retry' in directives and directives['resolv-retry'] != ['infinite']
                or 'cipher' in directives and directives['cipher'] != ['AES-256-CBC']
                or 'compress' in directives and directives['compress'] != ['lz4-v2']
                or 'verb' in directives and directives['verb'] not in ([str(n)] for n in range(5))):
            raise ProfileError('VPN 配置参数未受支持')
        return address, port
    except (OSError, UnicodeError, ipaddress.AddressValueError):
        raise ProfileError('VPN 配置或证书不可读取') from None
