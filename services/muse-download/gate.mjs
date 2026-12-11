/**
 * The one gate every request to Hongguo passes, for the whole server.
 *
 * It limits how many dramas download at once and how many requests leave per minute, lets higher tiers start first,
 * holds new work while another process on this machine is downloading from Hongguo, and closes for a set time after
 * Hongguo refuses a request. After that time one drama is let through as a trial; the gate opens fully only when that
 * trial stores an episode.
 */
import {setTimeout as sleep} from 'node:timers/promises';

/** Thrown to work that asks for a request while the gate is closed after a refusal. */
export class GateClosed extends Error {
  /** @param {number} until When the gate lets a trial through, in milliseconds since the epoch. */
  constructor(until) {
    super('gate closed after a refusal');
    this.name = 'GateClosed';
    this.code = 'gate_closed';
    this.until = until;
  }
}

/**
 * Build the gate.
 * @param {object} options
 * @param {number} options.maxActive Dramas that may download at once.
 * @param {number} options.perMinute Requests to Hongguo per minute, spaced evenly.
 * @param {number} options.pauseMs How long the gate stays closed after a refusal.
 * @param {number} [options.quietMs] How long this machine's other Hongguo downloads must have been quiet before new work starts.
 * @param {number} [options.pollMs] How often the gate looks again while it waits for quiet.
 * @param {() => boolean} [options.busy] Whether another process on this machine is downloading from Hongguo now.
 * @param {() => number} [options.now] Clock in milliseconds.
 * @returns The gate.
 */
export function createGate({maxActive, perMinute, pauseMs, quietMs = 0, pollMs = 5000, busy = () => false, now = Date.now}) {
  const interval = 60000 / perMinute;
  const waiting = [];
  const sent = [];
  let active = 0, sequence = 0, total = 0, nextRequestAt = 0, closedUntil = 0, trial = false, lastBusyAt = -Infinity, timer = null, refusal = null;

  const closed = () => now() < closedUntil;
  const otherBusy = () => {
    if (busy()) lastBusyAt = now();
    return now() - lastBusyAt < quietMs;
  };
  const why = () => (closed() ? 'refused' : otherBusy() ? 'production' : active >= (trial ? 1 : maxActive) ? 'slots' : null);

  function wake(delay) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; pump(); }, delay);
    timer.unref?.();
  }

  function pump() {
    while (waiting.length) {
      const reason = why();
      if (reason === 'refused') return wake(Math.max(1, closedUntil - now()));
      if (reason === 'production') return wake(pollMs);
      if (reason === 'slots') return undefined;
      waiting.sort((a, b) => a.tier - b.tier || a.sequence - b.sequence);
      const next = waiting.shift();
      active++;
      next.resolve();
    }
    return undefined;
  }

  return {
    /**
     * Wait for a slot. Lower tiers go first; within a tier, first come first served.
     * @param {number} tier 0 is cloud production, 1 an ordinary member, 2 a test.
     * @param {AbortSignal} signal Leaves the queue.
     * @returns {Promise<() => void>} Call it once to give the slot back.
     */
    enter(tier, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) { reject(signal.reason); return; }
        let released = false;
        const release = () => {
          if (released) return;
          released = true; active--; pump();
        };
        const entry = {tier, sequence: sequence++, resolve: () => { signal.removeEventListener('abort', abort); resolve(release); }};
        const abort = () => {
          const at = waiting.indexOf(entry);
          if (at >= 0) waiting.splice(at, 1);
          reject(signal.reason);
        };
        signal.addEventListener('abort', abort, {once: true});
        waiting.push(entry);
        pump();
      });
    },

    /**
     * Wait for the turn to send one request to Hongguo.
     * @param {AbortSignal} signal Stops waiting.
     * @throws {GateClosed} When the gate closed after a refusal.
     */
    async request(signal) {
      if (closed()) throw new GateClosed(closedUntil);
      const at = Math.max(now(), nextRequestAt);
      nextRequestAt = at + interval;
      if (at > now()) await sleep(at - now(), undefined, {signal});
      if (closed()) throw new GateClosed(closedUntil);
      sent.push(now());
      total++;
      while (sent.length && sent[0] < now() - 60000) sent.shift();
    },

    /**
     * Wait until this machine's other Hongguo downloads have been quiet; work in progress calls it between batches.
     * @param {AbortSignal} signal Stops waiting.
     */
    async quiet(signal) {
      while (otherBusy()) await sleep(pollMs, undefined, {signal});
    },

    /**
     * Close the gate after Hongguo refused a request.
     * @param {{stage: string, code: string, status?: number}} what The refused step and what Hongguo answered.
     * @returns {number} When a trial is let through.
     */
    trip(what) {
      closedUntil = now() + pauseMs;
      trial = true;
      refusal = {...what, at: now()};
      return closedUntil;
    },

    /** A drama stored an episode: the trial passed and every slot is open again. */
    confirm() {
      if (!trial || closed()) return;
      trial = false;
      pump();
    },

    /** What the gate is doing now, for status pages and for the wait reason of queued jobs. */
    status() {
      const cutoff = now() - 60000;
      return {active, waiting: waiting.length, maxActive, perMinute, requestsLastMinute: sent.filter(at => at >= cutoff).length, requestsSinceStart: total,
        closedUntil: closed() ? closedUntil : null, trial, lastRefusal: refusal, waitingFor: waiting.length || active ? why() : null};
    },
  };
}
