/** Resolve only the ADX board through one prechecked tunnel resolver. */
import { Resolver } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';

/**
 * Resolve IPv4 records without changing the system nameservers.
 * @param address The resolver on the VPN route.
 * @param resolver The resolver dedicated to this lookup.
 * @returns Addresses for the runner to verify before starting Chromium.
 */
export async function resolveBoard(address, resolver = new Resolver({ timeout: 4_000, tries: 1 })) {
  if (!isIPv4(address)) throw new Error('invalid resolver');
  resolver.setServers([address]);
  return resolver.resolve4('adxray-app.dataeye.com.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    let dns = '';
    for await (const chunk of process.stdin) {
      dns += chunk;
      if (dns.length > 15) throw new Error('invalid resolver');
    }
    process.stdout.write(JSON.stringify(await resolveBoard(dns)));
  } catch (error) {
    // The runner reports the failure without disclosing resolver details.
    process.exitCode = 1;
  }
}
