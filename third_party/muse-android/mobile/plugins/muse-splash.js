// Muse: the window the app opens on, before its first screen draws, shows the formal Muse
// spider tile (assets/muse/splash-logo.png: the original artwork with rounded corners) small
// and centred on the app's own background, in place of the Expo template's placeholder image.
const { withDangerousMod } = require('expo/config-plugins')
const { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const LOGO_DP = 72
const BACKGROUND = { values: '#FCFCFC', 'values-night': '#141414' }

const LAYERS = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/splashscreen_background"/>
  <item android:width="${LOGO_DP}dp" android:height="${LOGO_DP}dp" android:gravity="center" android:drawable="@drawable/muse_splash_logo"/>
</layer-list>
`

module.exports = config => withDangerousMod(config, ['android', async (mod) => {
  const res = join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res')
  // The template's image per density; one drawable of the same name replaces them all.
  for (const dir of readdirSync(res)) {
    const png = join(res, dir, 'splashscreen_logo.png')
    if (dir.startsWith('drawable') && existsSync(png)) rmSync(png)
  }
  mkdirSync(join(res, 'drawable-nodpi'), { recursive: true })
  copyFileSync(join(mod.modRequest.projectRoot, 'assets', 'muse', 'splash-logo.png'), join(res, 'drawable-nodpi', 'muse_splash_logo.png'))
  mkdirSync(join(res, 'drawable'), { recursive: true })
  writeFileSync(join(res, 'drawable', 'splashscreen_logo.xml'), LAYERS)
  for (const [dir, color] of Object.entries(BACKGROUND)) {
    const file = join(res, dir, 'colors.xml')
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    writeFileSync(file, text.replace(/(<color name="splashscreen_background">)[^<]*(<\/color>)/u, `$1${color}$2`))
  }
  return mod
}])
