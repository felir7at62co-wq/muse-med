"""Accept the supplied OpenVPN client profile, given as text, without executable hooks."""

import ipaddress
import re

CONFIG_LIMIT = 32_768
FILE_LIMIT = 16_384
FILE_NAME = re.compile(r'[A-Za-z0-9_.-]{1,100}')
PEM = re.compile(r'-----BEGIN [A-Z0-9 ]{1,40}-----[A-Za-z0-9+/=\s]+-----END [A-Z0-9 ]{1,40}-----')
ALLOWED = {'client', 'dev', 'proto', 'remote', 'resolv-retry', 'nobind', 'ca', 'cert', 'key',
           'remote-cert-tls', 'cipher', 'verb', 'compress', 'auth-user-pass'}
EXPECTED = {'client': [], 'dev': ['tun'], 'proto': ['tcp'], 'nobind': [],
            'remote-cert-tls': ['server'], 'auth-user-pass': [], 'cipher': ['AES-256-CBC']}
CONFIG_NAME = 'client.ovpn'


class ProfileError(ValueError):
    pass


def _file_name(name):
    if not isinstance(name, str) or not FILE_NAME.fullmatch(name) or name in ('.', '..', CONFIG_NAME):
        raise ProfileError('VPN 文件名无效')
    return name


def _pem(text):
    if (not isinstance(text, str) or not text.strip() or len(text) > FILE_LIMIT or '\x00' in text
            or not PEM.search(text)):
        raise ProfileError('VPN 证书或私钥不是有效的 PEM 文本')
    return text.strip().replace('\r\n', '\n') + '\n'


def parse_profile(config, ca, cert, key):
    """Check the profile text and the three PEM texts it names.

    Returns the numeric VPN endpoint and the files to write beside the profile, by the names the profile gives them.
    """
    if not isinstance(config, str) or not config.strip() or len(config) > CONFIG_LIMIT:
        raise ProfileError('VPN 配置缺失或过大')
    directives = {}
    for line in config.splitlines():
        line = line.strip()
        if not line or line.startswith(('#', ';')):
            continue
        if any(character in line for character in ('"', "'", '\\', '\x00')):
            raise ProfileError('VPN 配置包含未支持的语法')
        parts = line.split()
        if parts[0] not in ALLOWED or parts[0] in directives:
            raise ProfileError('VPN 配置包含未支持的指令')
        directives[parts[0]] = parts[1:]
    if any(directives.get(name) != value for name, value in EXPECTED.items()):
        raise ProfileError('VPN 客户端配置不完整')
    remote = directives.get('remote', [])
    if len(remote) != 2 or not remote[1].isascii() or not remote[1].isdecimal():
        raise ProfileError('VPN 地址必须是 IPv4 和端口')
    try:
        address, port = str(ipaddress.IPv4Address(remote[0])), int(remote[1])
    except ipaddress.AddressValueError:
        raise ProfileError('VPN 地址必须是 IPv4 和端口') from None
    if not 1 <= port <= 65535:
        raise ProfileError('VPN 端口无效')
    names = []
    for directive in ('ca', 'cert', 'key'):
        value = directives.get(directive, [])
        if len(value) != 1:
            raise ProfileError('VPN 证书配置不完整')
        names.append(_file_name(value[0]))
    if len(set(names)) != 3:
        raise ProfileError('VPN 证书文件重复')
    if ('resolv-retry' in directives and directives['resolv-retry'] != ['infinite']
            or 'compress' in directives and directives['compress'] != ['lz4-v2']
            or 'verb' in directives and directives['verb'] not in ([str(n)] for n in range(5))):
        raise ProfileError('VPN 配置参数未受支持')
    files = {names[0]: _pem(ca), names[1]: _pem(cert), names[2]: _pem(key)}
    return address, port, files
