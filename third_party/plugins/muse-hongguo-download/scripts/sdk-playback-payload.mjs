/**
 * Report which platforms' SDK playback helpers a packed plugin tarball carries. The helpers are third-party executables
 * that Git ignores, so a tarball holds one only when the packer placed it under `native/sdk-playback/<platform>/`.
 */
import { t as listTar } from 'tar';
import { sdkPlaybackPackagePaths } from '../src/sdk-playback.js';

/**
 * Platform directories whose helper a packed tarball carries.
 * @param {string} tarball - Path of the `.tgz` that `npm pack` wrote; every member sits under `package/`.
 * @returns {string[]} Platform directories such as `linux-x64`, in the order resolveSdkPlayback knows them.
 */
export function packedSdkPlayback(tarball) {
  const members = new Set();
  listTar({ file: tarball, sync: true, onReadEntry: entry => { members.add(entry.path); } });
  return sdkPlaybackPackagePaths().filter(({ path }) => members.has(`package/${path}`)).map(({ directory }) => directory);
}

/**
 * The line `scripts/pack.mjs` prints once the tarball exists.
 * @param {readonly string[]} platforms - Platform directories from packedSdkPlayback.
 * @returns {{ warning: boolean, message: string }} A warning when no helper was packed, otherwise the packed platforms.
 */
export function sdkPlaybackPackReport(platforms) {
  if (platforms.length > 0) return { warning: false, message: `SDK playback helper packed for: ${platforms.join(', ')}` };
  return {
    warning: true,
    message: 'warning: the package carries no SDK playback helper because native/sdk-playback/<platform>/ was empty when packing; '
      + 'installed hosts then find one only through MUSE_SDK_PLAYBACK_BIN, MUSE_SDK_PLAYBACK_PY or the macOS Hongguo app (see README.md)',
  };
}
