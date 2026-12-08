/** Serve the console asset library on loopback using TOS, or the local manifest alone in offline mode. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { openAssetLibraryFile } from '../asset-library-file.mjs';
import { createCharacterSource } from '../characters.mjs';
import { openExport } from '../export.mjs';
import { generationsSchema } from '../generations.mjs';
import { createConsole, STATE_SCHEMAS } from '../server.mjs';
import { formSecret, openState } from '../state.mjs';

const args = process.argv.slice(2);
const offline = args.at(-1) === '--offline';
if (offline) args.pop();
const [manifestArg, portArg = '0'] = args;
const port = Number(portArg);
if (!manifestArg || args.length>2 || !/^\d+$/.test(portArg) || !Number.isInteger(port) || port > 65535) {
  throw new Error('Usage: node fixtures/asset-library-preview.mjs <manifest.json> [port] [--offline]');
}

const base = '/console';
const assetLibrary = await openAssetLibraryFile(manifestArg, base, { cloudBacked: !offline });
const state = openState(':memory:', { schemas: STATE_SCHEMAS });
const records = openExport(':memory:');
generationsSchema(records);
const account = { id: 'preview-admin', name: '本地预览', admin: true };
let expectedHost;
let handler;
const server = createServer((req, res) => {
  if (req.headers.host !== expectedHost) { res.writeHead(421).end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  if (req.url === '/') { res.writeHead(302, { Location: base + '/assets' }).end(); return; }
  handler(req, res);
}).listen(port, '127.0.0.1');
await once(server, 'listening');
expectedHost = '127.0.0.1:' + server.address().port;
const origin = 'http://' + expectedHost;
handler = createConsole({
  config: { basePath: base, publicOrigin: origin, loginPath: '/account', roles: { owner: account.id, admins: [account.id] } },
  prices: { cost: () => null },
  gateway: { async viewer() { return { state: 'signed-in', session: 'local-preview', account }; } },
  records: () => records, state,
  org: { current() { return { members: [account], organization: { departments: [] } }; } },
  secret: formSecret(state),
  segments: { version: 'preview', undecided: '未定', segments: [{ id: 'local', name: '示例', main: true, gender: null, words: [] }] },
  sources: { assetLibrary, characters: offline ? undefined : createCharacterSource() },
});
console.log(origin + base + '/assets');
