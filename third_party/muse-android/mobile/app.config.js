// Muse: the app carries its own version (package.json), not DS Bot's. Android installs an
// update only over a lower versionCode, so the code grows with the version, and a
// pre-release (0.4.0-rc.1) stays below its release (0.4.0).
const { version } = require('./package.json')

function versionCode(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?$/.exec(text)
  if (match === null) throw new Error(`app.config: cannot make an Android versionCode from ${text}`)
  const [, major, minor, patch, pre] = match.map(Number)
  if (minor > 999 || patch > 999 || pre > 98) throw new Error(`app.config: ${text} is out of the versionCode range`)
  return ((major * 1000 + minor) * 1000 + patch) * 100 + (match[4] === undefined ? 99 : pre)
}

// The Apple Developer team signs the archive; it is account data, so it comes from the
// environment and is never written here (docs/plans/2026-11-13-ios-release.md).
const appleTeamId = (process.env.DS_BOT_APPLE_TEAM_ID ?? '').trim()

// Muse: a test build for a gateway on this computer (EXPO_PUBLIC_MUSE_ORIGIN=http://localhost:…)
// talks plain HTTP over `adb reverse`; every other build keeps Android's HTTPS-only default.
const localGateway = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/*$/u.test((process.env.EXPO_PUBLIC_MUSE_ORIGIN ?? '').trim())

function withCleartext(plugins) {
  if (!localGateway) return plugins
  return plugins.map(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties'
    ? [plugin[0], { ...plugin[1], android: { ...plugin[1].android, usesCleartextTraffic: true } }]
    : plugin)
}

module.exports = ({ config }) => ({
  ...config,
  version,
  android: { ...config.android, versionCode: versionCode(version) },
  ios: {
    ...config.ios,
    buildNumber: (process.env.DS_BOT_IOS_BUILD_NUMBER ?? version).trim(),
    ...(appleTeamId === '' ? {} : { appleTeamId }),
  },
  plugins: withCleartext(config.plugins ?? []),
})
module.exports.versionCode = versionCode
