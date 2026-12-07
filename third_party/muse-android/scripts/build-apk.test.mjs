/** Exercise the macOS APK wrapper with local substitutes for Expo and Gradle. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const source = dirname(fileURLToPath(import.meta.url))

test('APK retries keep native work for the same gateway and rebuild after a change or failed prebuild', {
  skip: process.platform !== 'darwin',
}, (t) => {
  const root = mkdtempSync(join(tmpdir(), "muse-apk's fixture-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, 'third_party', 'muse-android')
  const mobile = join(app, 'mobile')
  const scripts = join(app, 'scripts')
  const bin = join(root, 'bin')
  const sdk = join(root, 'sdk')
  const output = join(root, 'out')
  for (const directory of [join(mobile, 'assets'), join(mobile, 'plugins'), scripts, bin, join(sdk, 'platforms')]) {
    mkdirSync(directory, { recursive: true })
  }
  assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0)
  for (const file of ['app.config.js', 'app.json', 'muse-gateway.json', 'package.json', 'package-lock.json']) {
    copyFileSync(join(source, '..', 'mobile', file), join(mobile, file))
  }
  copyFileSync(join(source, 'build-apk.sh'), join(scripts, 'build-apk.sh'))
  writeFileSync(join(scripts, 'sync-ds-bot.mjs'), '')
  writeFileSync(join(bin, 'java'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFileSync(join(bin, 'npx'), `#!/bin/sh
set -eu
printf 'prebuild\\n' >> calls
[ "$MUSE_TEST_PREBUILD_FAIL" != 1 ] || exit 42
mkdir -p android
node - <<'CONFIG' > android/cleartext
const config = require('./app.config.js')({ config: require('./app.json').expo })
const plugin = config.plugins.find(item => Array.isArray(item) && item[0] === 'expo-build-properties')
console.log(plugin[1].android.usesCleartextTraffic ?? false)
CONFIG
printf 'systemProp.unrelated=value\\nkeep=true' > android/gradle.properties
cat > android/gradlew <<'GRADLE'
#!/bin/sh
set -eu
mkdir -p app/build/outputs/apk/release
cp cleartext app/build/outputs/apk/release/app-release.apk
printf '%s|%s|%s' "\${DSBOT_ANDROID_KEYSTORE:-}" "\${DSBOT_ANDROID_KEY_ALIAS:-}" "\${DSBOT_ANDROID_KEYSTORE_PASSWORD:-}" > signed-with
GRADLE
chmod +x android/gradlew
`, { mode: 0o755 })

  function build(overrides, status = 0) {
    const result = spawnSync('sh', [join(scripts, 'build-apk.sh')], {
      cwd: mobile,
      env: {
        PATH: bin + ':' + process.env.PATH,
        JAVA_HOME: root,
        ANDROID_HOME: sdk,
        MUSE_APK_OUT: output,
        MUSE_SKIP_PREBUILD: '1',
        MUSE_TEST_PREBUILD_FAIL: '0',
        ...overrides,
      },
      encoding: 'utf8',
    })
    assert.equal(result.status, status, result.stderr)
    return result
  }

  const local = { MUSE_ORIGIN: 'http://127.0.0.1:19611/', MUSE_GRADLE_PROXY: 'proxy.invalid:8888' }
  const count = () => readFileSync(join(mobile, 'calls'), 'utf8').trimEnd().split('\n').length
  const { version } = JSON.parse(readFileSync(join(mobile, 'package.json'), 'utf8'))
  const apk = target => readFileSync(join(output, 'Muse-' + version + '-test-' + target + '.apk'), 'utf8').trim()
  build(local)
  assert.equal(apk('local'), 'true')
  build(local)
  assert.equal(count(), 1)
  const properties = readFileSync(join(mobile, 'android', 'gradle.properties'), 'utf8')
  assert.match(properties, /^systemProp\.unrelated=value$/m)
  assert.equal(properties.match(/^systemProp\.http\.proxyHost=/gm)?.length, 1)

  build({})
  assert.equal(count(), 2)
  assert.equal(apk('company'), 'false')
  build({ MUSE_TEST_PREBUILD_FAIL: '1', MUSE_SKIP_PREBUILD: '0' }, 42)
  build({})
  assert.equal(count(), 4)

  writeFileSync(join(mobile, 'assets', 'one.png'), 'changed asset')
  build({})
  assert.equal(count(), 5)

  // MUSE_RELEASE_SIGNING=1: the owner's keystore and its keychain password reach Gradle, and nothing prints the password.
  const keystore = join(root, 'muse-release.jks')
  writeFileSync(keystore, 'fixture keystore')
  writeFileSync(join(bin, 'security'), `#!/bin/sh
[ "$*" = "find-generic-password -a muse -s muse-android-release -w" ] || exit 44
[ "\${MUSE_TEST_KEYCHAIN_LOCKED:-0}" != 1 ] || exit 51
printf 'fixture-secret\\n'
`, { mode: 0o755 })
  const release = { MUSE_RELEASE_SIGNING: '1', MUSE_RELEASE_KEYSTORE: keystore }
  const signed = build(release)
  assert.equal(readFileSync(join(mobile, 'android', 'signed-with'), 'utf8'), keystore + '|muse|fixture-secret')
  assert.ok(readFileSync(join(output, 'Muse-' + version + '-release-company.apk')))
  assert.doesNotMatch(String(signed.stdout) + String(signed.stderr), /fixture-secret/u)
  assert.match(String(build({ ...release, MUSE_TEST_KEYCHAIN_LOCKED: '1' }, 1).stderr), /keychain gave no password/u)
  assert.match(String(build({ ...release, MUSE_RELEASE_KEYSTORE: join(root, 'missing.jks') }, 1).stderr), /no release keystore/u)
  build({})
  assert.equal(readFileSync(join(mobile, 'android', 'signed-with'), 'utf8'), '||', 'a test build signs with the debug key')
})
