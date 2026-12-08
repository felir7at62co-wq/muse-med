/** Prepare an isolated interpreter with the shipping subtitle rules dependency for source CI. */
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp } from 'node:fs/promises'
import { basename, join } from 'node:path'
import lock from './primary-runtime/lock.json' with { type: 'json' }

const { RUNNER_TEMP, GITHUB_ENV } = process.env
if (!RUNNER_TEMP || !GITHUB_ENV) throw new Error('CI subtitle rules preparation requires RUNNER_TEMP and GITHUB_ENV')

const version = lock.pythonPackages.pypinyin
const wheel = lock.wheels.find(({ url }) => basename(new URL(url).pathname).startsWith(`pypinyin-${version}-`))
if (wheel === undefined) throw new Error('The primary runtime lock does not contain the subtitle rules wheel')

const directory = await mkdtemp(join(RUNNER_TEMP, 'muse-ci-subtitle-rules-'))
execFileSync('python', ['-I', '-m', 'venv', directory], { stdio: 'inherit' })
const interpreter = process.platform === 'win32' ? join(directory, 'Scripts', 'python.exe') : join(directory, 'bin', 'python')
execFileSync(interpreter, ['-I', '-m', 'pip', '--isolated', 'install', '--disable-pip-version-check', '--no-index', '--no-deps',
  `${wheel.url}#sha256=${wheel.sha256}`], { stdio: 'inherit' })
execFileSync(interpreter, ['-I', '-c', 'import sys; from importlib.metadata import version; import pypinyin; sys.exit(version("pypinyin") != sys.argv[1])', version],
  { stdio: 'inherit' })
await appendFile(GITHUB_ENV, `MUSE_SUBTITLE_RULES_PYTHON=${interpreter}\n`, 'utf8')
