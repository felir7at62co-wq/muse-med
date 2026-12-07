/** Read ordered asset records and their local images from an operator-provided JSON manifest. */
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { CHARACTER_PREFIXES } from './characters.mjs';

const imageTypes = new Map([['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp']]);

/**
 * Validate a manifest and assign console URLs to its attachments. Rows retain manifest order until the next load.
 * Only named regular image files inside the manifest directory can be read through the media service.
 * @param {string} file JSON file with ordered rows and relative original and optional thumbnail paths. A character attachment may also name its TOS metadata object in sourceKey.
 * @param {string} base Console base path under which authenticated media requests are served.
 * @param {{cloudBacked?:boolean}} [options] When TOS supplies linked character images, their local backup files are optional.
 * @returns {Promise<{rows:()=>Promise<object[]>,media:(pathname:string)=>Promise<{type:string,bytes:Buffer}|null>}> Rows and image lookup by exact request pathname. Unknown or removed files return null.
 */
export async function openAssetLibraryFile(file, base, { cloudBacked = false } = {}) {
  const manifestPath = await realpath(file);
  const directory = dirname(manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const mediaFiles = new Map();
  const routes = new Map();
  const ids = new Set();
  const rows = [];

  function insideManifest(path, name) {
    const local = relative(directory, path);
    if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) throw new Error('Image outside asset library manifest directory: ' + name);
  }

  async function mediaRoute(name, optional = false) {
    if (optional && name === undefined) return undefined;
    if (typeof name !== 'string' || !name.trim() || isAbsolute(name)) throw new Error('Each image path must be relative to the asset library manifest');
    const requested = resolve(directory, name);
    insideManifest(requested, name);
    let image;
    try { image = await realpath(requested); }
    catch (error) {
      if (optional && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
      throw error;
    }
    insideManifest(image, name);
    if (routes.has(image)) return routes.get(image);
    const extension = extname(image).toLowerCase();
    const type = imageTypes.get(extension);
    if (!type || !(await stat(image)).isFile()) throw new Error('Expected a PNG, JPEG or WebP file: ' + name);
    const route = base + '/asset-library/media/' + (mediaFiles.size + 1) + extension;
    mediaFiles.set(route, { image, type });
    routes.set(image, route);
    return route;
  }

  async function attachments(items, characterImages = false) {
    if (!Array.isArray(items)) throw new Error('Asset library images and notes must be arrays');
    const mapped = [];
    for (const item of items) {
      if (typeof item?.label !== 'string' || !item.label.trim()) throw new Error('Each asset library attachment needs a label');
      if (item.sourceKey !== undefined && (typeof item.sourceKey !== 'string' || !item.sourceKey.endsWith('/metadata.json'))) {
        throw new Error('Expected a TOS metadata object key for the asset library attachment');
      }
      const cloudImage = cloudBacked && characterImages && Object.values(CHARACTER_PREFIXES).some(prefix => item.sourceKey?.startsWith(prefix));
      const thumb = item.thumb !== undefined ? await mediaRoute(item.thumb, cloudImage) : undefined;
      mapped.push({ thumb, url: await mediaRoute(item.url, cloudImage), label: item.label, sourceKey: item.sourceKey });
    }
    return mapped;
  }

  if (!Array.isArray(manifest?.rows)) throw new Error('The asset library manifest needs a rows array');
  for (const row of manifest.rows) {
    if (typeof row?.id !== 'string' || !row.id.trim() || ids.has(row.id)) throw new Error('Each asset library row needs a unique nonempty id');
    if (!Array.isArray(row.tags) || row.tags.some(tag => typeof tag !== 'string' || !tag.trim()) || typeof row.text !== 'string') {
      throw new Error('Expected string tags and text in asset library row ' + row.id);
    }
    ids.add(row.id);
    rows.push({ id: row.id, tags: row.tags, text: row.text, images: await attachments(row.images, true), notes: await attachments(row.notes) });
  }

  return {
    async rows() { return rows; },
    async media(pathname) {
      const entry = mediaFiles.get(pathname);
      if (!entry) return null;
      try {
        if (await realpath(entry.image) !== entry.image) return null;
        return { type: entry.type, bytes: await readFile(entry.image) };
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
        throw error;
      }
    },
  };
}
