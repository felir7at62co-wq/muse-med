/**
 * The download-page copy, Chinese first.
 *
 * Every string the page shows lives here, so the text can be reviewed without reading layout code. The English copy
 * is a full mirror of the Chinese one; the page renders it when the document declares English or the address asks
 * `?lang=en`.
 */

const zh = {
  title: '下载 Muse',
  brand: 'MUSE 桌面端',
  nav: { downloads: '下载', install: '安装说明' },
  navNote: '支持 Mac（Apple 芯片）、Windows 与安卓手机',
  navCta: '下载 Muse',
  menu: '菜单',
  close: '关闭',
  mainNav: '主导航',
  homeLabel: 'Muse 下载页',
  eyebrow: 'MUSE 桌面端',
  headline: ['把一整部短剧的工作，', '收进一台电脑。'],
  heroLead: 'Muse 是一个 Bot：读剧本、整理素材、剪出成片，你在旁边说一句就够。',
  heroBadge: '未签名安装包 · 首次打开多一步放行',
  downloadFor: (system: string) => (/^[A-Za-z]/u.test(system) ? `下载 ${system} 版` : `下载${system}版`),
  download: '下载',
  choice: { desktop: '桌面端（Mac / Windows）', mobile: '手机端（安卓）' },
  notReleased: (system: string) => (/^[A-Za-z]/u.test(system) ? `${system} 版还没有发布` : `${system}版还没有发布`),
  iphoneBadge: '还没有 iPhone 版',
  copyLink: '复制下载页链接',
  copied: '已复制',
  sectionOne: { number: '1', label: '认识 Muse' },
  sectionOneHeading: ['装在你电脑上的 Muse，', '和团队用同一个管理台。'],
  sectionOneBody: '桌面端在你自己的电脑上干活：读剧本、下素材、剪片子。做好的剧本交到管理台的剧本库，一集一集排好，谁在做、做到哪一步，大家都看得见。',
  sectionOneButton: '看看第一次怎么打开',
  shotList: '剧本库：每部剧的集数、字数、状态和下载都在一屏里。',
  shotDetail: '剧本页：一集一集读，能改的人直接在网页上改，改完存成一个新版本。',
  promoHeading: '看 Muse 怎么干活',
  promoVersion: (version: string) => `Muse ${version}`,
  promoPlay: (title: string) => `播放「${title}」`,
  promoMissing: '视频暂时放不出来，稍后再试。',
  sectionTwo: { number: '2', label: '下载安装包' },
  sectionTwoHeading: '按你的系统下载',
  sectionTwoBody: '安装包没有签名，所以第一次打开时，macOS 和 Windows 都会拦一下，按下面第 3 节放行一次就好。',
  desktopHeading: '桌面端',
  desktopBody: 'Mac 和 Windows 各一个安装包，版本、文件名和校验值分开列。',
  androidHeading: '手机端（安卓）',
  androidBody: '安卓手机装这个；在电脑上看这页时，扫安卓卡片上的二维码。',
  scanToDownload: '用手机扫码下载',
  androidEmpty: '安卓版还没有发布。发布之后，这里会出现安装包、版本号和校验值；在那之前请先用桌面端。',
  androidUnavailable: '安卓版下载信息暂时读不到',
  iphoneTitle: 'iPhone',
  iphoneBody: '还没有 iPhone 版 App。用 Safari 打开管理台，点分享，再点「添加到主屏幕」，就能像 App 一样从桌面打开。',
  version: '版本',
  fileName: '文件名',
  size: '大小',
  checksum: 'SHA-256',
  released: '发布',
  showChecksum: '展开',
  hideChecksum: '收起',
  copyChecksum: '复制校验值',
  noRelease: '数据暂时读不到',
  retry: '重试',
  loading: '正在读取版本信息…',
  yourSystem: '你的系统',
  latest: '最新',
  intelMac: '这台 Mac 是 Intel 芯片，Muse 目前只有 Apple 芯片（M1 及以后）的安装包，装不上。',
  intelMacButton: '只有 Apple 芯片版',
  otherSystem: '认不出你的系统，按需选一个。',
  sectionThree: { number: '3', label: '第一次打开' },
  sectionThreeHeading: ['没签名的包，', '多一次放行。'],
  sectionThreeBody: '证书还没买，这一步跳不过去。只需要做一次，以后更新完再放行一次。',
  macTitle: '在 Mac 上打开',
  macSteps: [
    '打开下载的 dmg，把 Muse 拖进「应用程序」。',
    '第一次打开会被拦下。打开「系统设置 → 隐私与安全性」，往下找到 Muse 那一行，点「仍要打开」，再点「打开」，输入电脑密码。macOS 15 起右键「打开」这条捷径没有了，只走系统设置这一条。',
    '如果提示「已损坏，无法打开」：打开「终端」，粘贴这一行回车，再打开一次：',
  ],
  macCommand: 'xattr -dr com.apple.quarantine /Applications/muse-med.app',
  winTitle: '在 Windows 上打开',
  winSteps: [
    '双击下载的 exe。',
    '弹出蓝色的「Windows 已保护你的电脑」时，点「更多信息」，再点「仍要运行」。',
    '按提示装好，桌面会出现 Muse 图标。',
  ],
  winNote: '如果没有「仍要运行」，可能是公司电脑开了「智能应用控制」或别的管控，请找管理员放行，不要自己改安全设置。',
  androidTitle: '在安卓手机上打开',
  androidSteps: [
    '用手机浏览器下载安装包（在电脑上看这页时，扫安卓卡片上的二维码）。',
    '打开下载好的文件。手机问能不能安装未知应用时，点「设置」，打开「允许来自此来源」，返回再点「安装」。',
    '装好后打开 Muse，用飞书登录，再选你的电脑。电脑上的 Muse 开着，手机才连得上。',
  ],
  verifyTitle: '核对文件下完整了没',
  verifyMac: 'Mac 的「终端」里运行：',
  verifyMacCommand: 'shasum -a 256 ~/Downloads/<文件名>',
  verifyWin: 'Windows 的 PowerShell 里运行：',
  verifyWinCommand: 'Get-FileHash <文件名>',
  verifyNote: '算出来的值跟下载卡片上的一致，就说明文件是完整的。',
  footerNote: '安装包未签名，首次打开需要手动放行。版本、大小和校验值来自发布清单，发新版本时页面自动跟着变。',
  staleNote: '暂时连不上发布清单，下面是上一次读到的版本信息。',
  timeSuffix: '北京时间',
  updatePrefix: '更新于',
  updatedUnknown: '还没有读到发布时间',
} as const

/** Fields keep their structure but widen to plain strings, so the English copy can use its own sentences. */
type Widen<T> = T extends string
  ? string
  : T extends readonly unknown[]
    ? { [K in keyof T]: Widen<T[K]> }
    : T extends (...args: infer A) => infer R
      ? (...args: A) => Widen<R>
      : T extends object
        ? { [K in keyof T]: Widen<T[K]> }
        : T

/** One language's copy; both dictionaries must carry the same keys. */
export type Copy = Widen<typeof zh>

/** The languages the page can render. */
export type Locale = 'zh' | 'en'

/** English copy. Marketing and install sentences use sentence case. */
export const en: Copy = {
  title: 'Download Muse',
  brand: 'Muse desktop',
  nav: { downloads: 'Download', install: 'Install notes' },
  navNote: 'For Mac (Apple silicon), Windows and Android',
  navCta: 'Download Muse',
  menu: 'Menu',
  close: 'Close',
  mainNav: 'Main navigation',
  homeLabel: 'Muse download page',
  eyebrow: 'Muse desktop',
  headline: ['A whole short-drama pipeline,', 'on one computer.'],
  heroLead: 'Muse is a bot: it reads scripts, gathers footage and cuts the finished video, and one word from you is enough.',
  heroBadge: 'Unsigned installer · one extra step on first launch',
  downloadFor: (system: string) => `Download for ${system}`,
  download: 'Download',
  choice: { desktop: 'Desktop (Mac / Windows)', mobile: 'Mobile (Android)' },
  notReleased: (system: string) => `${system} is not released yet`,
  iphoneBadge: 'No iPhone app yet',
  copyLink: 'Copy download page link',
  copied: 'Copied',
  sectionOne: { number: '1', label: 'Meet Muse' },
  sectionOneHeading: ['Muse on your computer,', 'on the same console as your team.'],
  sectionOneBody: 'The desktop app works on your own machine: it reads scripts, downloads footage and cuts video. Finished scripts go to the console script library, episode by episode, so everyone can see who is on what and how far along it is.',
  sectionOneButton: 'See the first launch',
  shotList: 'Script library: episodes, word counts, status and downloads for every show on one screen.',
  shotDetail: 'Script page: read episode by episode, edit on the web when you have access, and save each edit as a new version.',
  promoHeading: 'See Muse at work',
  promoVersion: (version: string) => `Muse ${version}`,
  promoPlay: (title: string) => `Play “${title}”`,
  promoMissing: 'The video cannot play right now; try again later.',
  sectionTwo: { number: '2', label: 'Download installers' },
  sectionTwoHeading: 'Download for your system',
  sectionTwoBody: 'The installers are unsigned, so macOS and Windows both block the first launch. Section 3 walks through the one-time approval.',
  desktopHeading: 'Desktop',
  desktopBody: 'One installer each for Mac and Windows, with its own version, file name and checksum.',
  androidHeading: 'Mobile (Android)',
  androidBody: 'Install this on an Android phone; when you are on a computer, scan the code on the card.',
  scanToDownload: 'Scan with your phone to download',
  androidEmpty: 'The Android app has not been released yet. The installer, version and checksum will appear here once it ships; until then, use the desktop app.',
  androidUnavailable: 'Android download information is temporarily unavailable',
  iphoneTitle: 'iPhone',
  iphoneBody: 'There is no iPhone app yet. Open the console in Safari, tap Share, then Add to Home Screen, and it opens from your home screen like an app.',
  version: 'Version',
  fileName: 'File name',
  size: 'Size',
  checksum: 'SHA-256',
  released: 'Released',
  showChecksum: 'Show',
  hideChecksum: 'Hide',
  copyChecksum: 'Copy checksum',
  noRelease: 'The version information cannot be read right now',
  retry: 'Retry',
  loading: 'Reading version information…',
  yourSystem: 'Your system',
  latest: 'Latest',
  intelMac: 'This Mac uses an Intel chip. Muse currently ships an Apple-silicon installer only (M1 and later), so it cannot be installed here.',
  intelMacButton: 'Apple-silicon installer only',
  otherSystem: 'We cannot tell your system; pick the one you need.',
  sectionThree: { number: '3', label: 'First launch' },
  sectionThreeHeading: ['An unsigned build', 'needs one approval.'],
  sectionThreeBody: 'The certificate is not bought yet, so this step cannot be skipped. It is needed once, then again after each update.',
  macTitle: 'Open it on a Mac',
  macSteps: [
    'Open the downloaded dmg and drag Muse into Applications.',
    'The first launch is blocked. Open System Settings → Privacy & Security, find the Muse row, click Open Anyway, then click Open and enter your Mac password. macOS 15 removed the right-click Open shortcut, so System Settings is the only way.',
    'If it says “Muse is damaged and can’t be opened”, open Terminal, paste this line and press return, then open it again:',
  ],
  macCommand: 'xattr -dr com.apple.quarantine /Applications/muse-med.app',
  winTitle: 'Open it on Windows',
  winSteps: [
    'Double-click the downloaded exe.',
    'When the blue “Windows protected your PC” box appears, click More info, then Run anyway.',
    'Finish the installer; Muse appears on your desktop.',
  ],
  winNote: 'If there is no Run anyway button, Smart App Control or another company policy may be blocking it. Ask an administrator to allow it rather than changing your security settings.',
  androidTitle: 'Open it on an Android phone',
  androidSteps: [
    'Download the installer in your phone browser (on a computer, scan the code on the Android card).',
    'Open the downloaded file. When the phone asks whether to install unknown apps, tap Settings, allow from this source, go back and tap Install.',
    'Open Muse, sign in with Lark, then pick your computer. Muse must be running on that computer for the phone to connect.',
  ],
  verifyTitle: 'Check the download is complete',
  verifyMac: 'In Terminal on a Mac, run:',
  verifyMacCommand: 'shasum -a 256 ~/Downloads/<file name>',
  verifyWin: 'In PowerShell on Windows, run:',
  verifyWinCommand: 'Get-FileHash <file name>',
  verifyNote: 'If the value matches the one on the download card, the file is complete.',
  footerNote: 'The installers are unsigned, so the first launch needs a manual approval. Versions, sizes and checksums come from the release feed, so the page follows each new release automatically.',
  staleNote: 'The release feed is unreachable; the versions below are the last ones read.',
  timeSuffix: 'Beijing time',
  updatePrefix: 'Updated',
  updatedUnknown: 'No release time read yet',
}

/** Both dictionaries by language. */
export const copies: Readonly<Record<Locale, Copy>> = { zh, en }

/**
 * Pick the copy the page renders.
 * @param language The document's declared language (`document.documentElement.lang`).
 * @param search The page's query string; `?lang=en` asks for English explicitly.
 * @returns English when either source starts with `en`, Chinese otherwise.
 */
export function localeOf(language: string | null | undefined, search: string): Locale {
  const asked = new URLSearchParams(search).get('lang')
  return (asked ?? language ?? '').toLowerCase().startsWith('en') ? 'en' : 'zh'
}

/**
 * The copy for one language.
 * @param locale Language chosen by {@link localeOf}.
 * @returns That language's full copy dictionary.
 */
export function copyFor(locale: Locale): Copy {
  return copies[locale]
}
