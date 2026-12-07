/** The OpenVPN client profile the collector accepts, checked when an administrator saves it. The collector applies the same rules again. */
import { isIPv4 } from 'node:net';

const CONFIG_LIMIT = 32_768, FILE_LIMIT = 16_384;
const FILE_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const PEM = /-----BEGIN [A-Z0-9 ]{1,40}-----[A-Za-z0-9+/=\s]+-----END [A-Z0-9 ]{1,40}-----/;
const ALLOWED = new Set(['client', 'dev', 'proto', 'remote', 'resolv-retry', 'nobind', 'ca', 'cert', 'key', 'remote-cert-tls', 'cipher', 'verb', 'compress', 'auth-user-pass']);
const EXPECTED: Record<string, string[]> = { client: [], dev: ['tun'], proto: ['tcp'], nobind: [], 'remote-cert-tls': ['server'], 'auth-user-pass': [], cipher: ['AES-256-CBC'] };

/** The four texts an administrator pastes: the profile and the three PEM files it names. */
export interface VpnProfile { config: string; ca: string; cert: string; key: string }

/** Why a profile is refused; the text is safe to show and never contains profile content. */
export class VpnProfileError extends Error {}

function pem(text: string): void {
  if (!text.trim() || text.length > FILE_LIMIT || text.includes('\0') || !PEM.test(text)) throw new VpnProfileError('VPN 证书或私钥不是有效的 PEM 文本');
}

/** Check a profile without keeping anything from it. */
export function checkVpnProfile(profile: VpnProfile): void {
  const { config } = profile;
  if (!config.trim() || config.length > CONFIG_LIMIT) throw new VpnProfileError('VPN 配置缺失或过大');
  const directives = new Map<string, string[]>();
  for (const raw of config.split(/\r?\n|\r/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (/["'\\\0]/.test(line)) throw new VpnProfileError('VPN 配置包含未支持的语法');
    const [name = '', ...rest] = line.split(/\s+/);
    if (!ALLOWED.has(name) || directives.has(name)) throw new VpnProfileError('VPN 配置包含未支持的指令');
    directives.set(name, rest);
  }
  for (const [name, value] of Object.entries(EXPECTED)) {
    const seen = directives.get(name);
    if (!seen || seen.length !== value.length || seen.some((part, index) => part !== value[index])) throw new VpnProfileError('VPN 客户端配置不完整');
  }
  const remote = directives.get('remote') ?? [];
  const port = Number(remote[1]);
  if (remote.length !== 2 || !isIPv4(remote[0]!) || !/^\d{1,5}$/.test(remote[1]!) || port < 1 || port > 65_535) throw new VpnProfileError('VPN 地址必须是 IPv4 和端口');
  const names = ['ca', 'cert', 'key'].map(directive => {
    const value = directives.get(directive) ?? [];
    if (value.length !== 1) throw new VpnProfileError('VPN 证书配置不完整');
    if (!FILE_NAME.test(value[0]!) || value[0] === '.' || value[0] === '..' || value[0] === 'client.ovpn') throw new VpnProfileError('VPN 文件名无效');
    return value[0]!;
  });
  if (new Set(names).size !== 3) throw new VpnProfileError('VPN 证书文件重复');
  const resolv = directives.get('resolv-retry'), compress = directives.get('compress'), verb = directives.get('verb');
  if ((resolv && !(resolv.length === 1 && resolv[0] === 'infinite')) || (compress && !(compress.length === 1 && compress[0] === 'lz4-v2'))
      || (verb && !(verb.length === 1 && /^[0-4]$/.test(verb[0]!)))) throw new VpnProfileError('VPN 配置参数未受支持');
  pem(profile.ca); pem(profile.cert); pem(profile.key);
}
