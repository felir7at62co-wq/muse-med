/** One-use loopback form for an operator to save a site cookie to a new private file. */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, open, realpath, lstat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { constants } from 'node:fs';

const target = process.argv[2];
if (!target || !isAbsolute(target) || resolve(target) !== target) throw new Error('Provide an absolute target file.');
const directory = dirname(target);
await mkdir(directory, { recursive: true, mode: 0o700 });
const info = await lstat(directory);
if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || await realpath(directory) !== directory) {
  throw new Error('The credential directory must be private and owned by the current user.');
}
const token = randomBytes(32).toString('hex');
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; base-uri 'none'");
  if (req.url !== `/${token}`) { res.writeHead(404).end(); return; }
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><html lang="zh"><meta charset="utf-8"><title>短剧创作者中心登录配置</title><h1>短剧创作者中心登录配置</h1><p>将该站登录 Cookie 保存到本机私有文件，用于此账号的只读插件验证。</p><form method="post"><label>Cookie <input type="password" name="cookie" autocomplete="off" required></label><button type="submit">保存到本机</button></form></html>');
    return;
  }
  const expectedOrigin = `http://127.0.0.1:${server.address().port}`;
  if (req.method !== 'POST' || req.headers.origin !== expectedOrigin) { res.writeHead(403).end(); return; }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 65536) { res.writeHead(413).end(); return; }
  }
  const cookie = new URLSearchParams(body).get('cookie')?.trim();
  if (!cookie || cookie.length > 16384 || /[\x00\r\n]/.test(cookie)) { res.writeHead(400).end('登录内容无效'); return; }
  let file;
  try {
    file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await file.writeFile(cookie);
    await file.sync();
    await file.close();
    file = undefined;
    res.on('finish', () => { server.close(); server.closeIdleConnections(); });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('已保存。此窗口可以关闭。');
  } catch {
    if (file) { await file.close(); await unlink(target); }
    res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }).end('无法保存，请检查目标文件和权限。');
  }
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/${token}`));
setTimeout(() => server.close(), 600000).unref();
