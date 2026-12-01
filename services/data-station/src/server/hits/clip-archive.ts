/**
 * Archives Douyin clip readings to TOS through the station's object store: the body is written to a work file, uploaded
 * without replacing an existing object, and the work file is removed whether or not the upload succeeded.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ObjectStore } from '../douyin-downloads.ts';
import type { ClipArchive } from './douyin-clips.ts';

/**
 * A clip archive over an object store.
 * @param store - The TOS binding; give it private access, since comments are kept there.
 * @param workDirectory - Folder for the short-lived work files.
 * @returns The archive the collector writes to.
 */
export function tosClipArchive(store: Pick<ObjectStore, 'upload'>, workDirectory: string): ClipArchive {
  return {
    async put(key, body, signal) {
      await mkdir(workDirectory, { recursive: true });
      const file = join(workDirectory, `${randomUUID()}.jsonl`);
      try {
        await writeFile(file, body, { flag: 'wx' });
        await store.upload(key, file, createHash('sha256').update(body).digest('hex'), 'application/x-ndjson', signal);
      } finally {
        await rm(file, { force: true });
      }
    },
  };
}
