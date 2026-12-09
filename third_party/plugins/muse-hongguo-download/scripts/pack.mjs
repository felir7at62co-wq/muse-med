/**
 * Produce a host-version-matched tarball; credentials and local source configuration are never packed. After packing it
 * lists the platforms whose SDK playback helper the tarball carries and warns when it carries none.
 */
import './verify-upstream.mjs';
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { packedSdkPlayback, sdkPlaybackPackReport } from './sdk-playback-payload.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--out' || !isAbsolute(args[1]))) throw new Error('Usage: node scripts/pack.mjs [--out <absolute directory>]');
const output = args[1] ?? join(root, 'releases');
const source = JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8'));
const host = JSON.parse(readFileSync(new URL('../../../../apps/desktop-host/package.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (source.hostVersion !== host.version || manifest.peerDependencies['@deepseek-ai/dsh-tools'] !== host.version
  || manifest.peerDependencies['@deepseek-ai/dsh-agent'] !== host.version
  || manifest.peerDependencies['@deepseek-ai/dsh-subprocess'] !== host.version) throw new Error('Rebuild SOURCE.json and host peer versions for this Muse release');
mkdirSync(output, { recursive: true });
const npm = process.env.npm_execpath;
const options = { cwd: root, stdio: 'inherit', env: { ...process.env, npm_config_ignore_scripts: 'true' } };
const result = npm ? spawnSync(process.execPath, [npm, 'pack', '--pack-destination', output], options)
  : spawnSync('npm', ['pack', '--pack-destination', output], { ...options, shell: false });
if (result.error) throw result.error;
if (result.status === 0) {
  const report = sdkPlaybackPackReport(packedSdkPlayback(join(output, `${manifest.name}-${manifest.version}.tgz`)));
  (report.warning ? console.warn : console.log)(report.message);
}
process.exitCode = result.status ?? 1;
