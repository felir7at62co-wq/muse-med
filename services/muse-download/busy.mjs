/**
 * Whether another program on this machine is downloading from Hongguo right now.
 *
 * Cloud Muse's own downloads go out through the same address as this service. Until they come through this service
 * too, the gate lets them go first by watching for their video processes: a process of another user whose command line
 * contains one of the configured words. The service must run as its own user, because its own processes match the same
 * words. Where `/proc` does not exist, such as macOS, the answer is always no.
 */
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';

/**
 * Build the probe.
 * @param {object} options
 * @param {string[]} options.patterns Words to look for in command lines; none turns the probe off.
 * @param {string} [options.procRoot] The process directory.
 * @param {number} [options.ttlMs] How long one look is reused.
 * @param {number} [options.ownUid] The user whose processes are this service's own.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @returns {() => boolean} The probe.
 */
export function createBusyProbe({patterns, procRoot = '/proc', ttlMs = 5000, ownUid = process.getuid?.(), now = Date.now}) {
  let at = -Infinity, value = false;
  function look() {
    let entries;
    try { entries = readdirSync(procRoot); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    for (const entry of entries) {
      if (!/^\d+$/u.test(entry)) continue;
      try {
        if (statSync(join(procRoot, entry)).uid === ownUid) continue;
        const line = readFileSync(join(procRoot, entry, 'cmdline'), 'utf8');
        if (patterns.some(pattern => line.includes(pattern))) return true;
      } catch (error) { void error; /* the process ended between the listing and the read */ }
    }
    return false;
  }
  return () => {
    if (!patterns.length) return false;
    if (now() - at >= ttlMs) { value = look(); at = now(); }
    return value;
  };
}
