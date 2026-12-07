#!/usr/bin/env node
/**
 * The `muse` process entry: a client command of the Muse console, not a Harness application. Muse's launch script runs it
 * with Muse's own Node and sets `MUSE_VERSION`; the cloud Bots' launch script (`deploy/cloud-muse/cli/muse`) also sets
 * `MUSE_CLI_TURN_ONLY=1`. See `run.ts` for what it reads and refuses.
 *
 * @module
 */
import { homedir } from 'node:os'
import { runMuseCli } from './run.ts'

process.exitCode = await runMuseCli({
  argv: process.argv.slice(2), env: process.env, home: homedir(), stdout: process.stdout, stderr: process.stderr, now: () => new Date(),
})
