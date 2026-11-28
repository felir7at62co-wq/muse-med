/** Names of files and folders under a download directory. */

/**
 * A folder or file name safe on every platform, at most 100 bytes.
 * @param {string} value Title or ID.
 * @returns {string} Cleaned name.
 */
export function slug(value) {
  const clean = value.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim() || 'series';
  let result = '';
  for (const char of clean) { if (Buffer.byteLength(result + char) > 100) break; result += char; }
  return /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)(?:\.|$)/i.test(result) ? `_${result}` : result;
}
