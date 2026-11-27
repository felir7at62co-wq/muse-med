/**
 * Locate and run the pinned SDK playback helper so App-only episodes resolve without the desktop SDK.
 *
 * The bundled engine keeps its own no-SDK behaviour unless this module installs the
 * `globalThis.__museHongguoSdkPlayback` hook before `upstream/engine.cjs` is required.
 * Helper stdout carries one JSON line; helper stderr carries progress logs and never reaches the model.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Hook name the packaged engine patch calls; a missing or non-function hook means "no SDK source". */
export const SDK_HOOK = '__museHongguoSdkPlayback';
/** Upper bound for one helper payload; the reviewed helper returns well under 64 KiB. */
const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_USER_AGENT_BYTES = 512;
const DEFAULT_TIMEOUT_MS = 90000;
const MIN_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 300000;
const TERMINATE_GRACE_MS = 1500;
/** The helper deadline stays this far inside the engine's SDK source budget so the helper reports first. */
const BUDGET_GUARD_MS = 5000;
const DEFAULT_BUDGET_MS = 60000;
const MIN_BUDGET_MS = 5000;
const MAX_BUDGET_MS = 300000;
const DEFAULT_CONTENT_TYPE = '1004';
const PLATFORM_DIRECTORIES = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64'];
/** POSIX helpers are spawned detached so termination can signal the whole process group. */
const PROCESS_GROUP = process.platform !== 'win32';
const MAC_APP_HELPER = '/Applications/红果短剧.app/Contents/Resources/app.asar.unpacked/build/sdk-playback/darwin-arm64/hongguo-sdk-playback';
const liveChildren = new Set();
let exitCleanupRegistered = false;
let lastResolution = null;
let installed = null;
let publishedBudget = false;
/** Engine patch reads this before its per-provider budgets are created. */
const BUDGET_HOOK = '__museHongguoProviderBudgets';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function sdkError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function debug(env, message) {
    if (env?.MUSE_SDK_DEBUG === '1') console.error(`[sdk-playback] ${message}`);
}

function fileKind(path) {
    if (typeof path !== 'string' || !path) return null;
    try {
        const info = statSync(path);
        return info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
    } catch {
        return null;
    }
}

/** Map platform and architecture to the helper directory and file name the upstream build uses. */
export function sdkPlaybackTarget(platform = process.platform, arch = process.arch) {
    const directory = `${platform}-${arch}`;
    if (!PLATFORM_DIRECTORIES.includes(directory)) return null;
    return Object.freeze({ directory, binary: platform === 'win32' ? 'hongguo-sdk-playback.exe' : 'hongguo-sdk-playback' });
}

function bundledHelper(target, packageRoot) {
    const path = packageRoot
        ? join(packageRoot, 'native', 'sdk-playback', target.directory, target.binary)
        : fileURLToPath(new URL(`../native/sdk-playback/${target.directory}/${target.binary}`, import.meta.url));
    return path.replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2');
}

/**
 * Resolve the helper by the documented precedence: explicit binary, package payload,
 * Python source entry, local macOS app bundle, then nothing.
 * @returns {{level: string, kind: 'binary'|'python', executable: string, prefix: string[], path: string}
 *   | null} plus the per-level attempts on {@link sdkPlaybackDiagnostics}.
 */
export function resolveSdkPlaybackExecutable(options = {}) {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    const arch = options.arch ?? process.arch;
    const attempts = [];
    const skip = (level, kind, path, reason) => {
        attempts.push(Object.freeze({ level, kind, path: path ?? null, reason }));
    };
    const done = source => {
        lastResolution = Object.freeze({ source, attempts: Object.freeze(attempts) });
        debug(env, `resolved level=${source?.level ?? 'none'} path=${source?.path ?? 'none'}`);
        return source;
    };

    const configured = env.MUSE_SDK_PLAYBACK_BIN;
    if (configured) {
        if (!isAbsolute(configured)) skip('env-bin', 'binary', configured, 'MUSE_SDK_PLAYBACK_BIN 必须是绝对路径');
        else if (fileKind(configured) !== 'file') skip('env-bin', 'binary', configured, 'MUSE_SDK_PLAYBACK_BIN 指向的文件不存在');
        else return done(Object.freeze({ level: 'env-bin', kind: 'binary', executable: configured, prefix: [], path: configured }));
    } else skip('env-bin', 'binary', null, '未设置 MUSE_SDK_PLAYBACK_BIN');

    const target = sdkPlaybackTarget(platform, arch);
    if (target) {
        const bundled = bundledHelper(target, options.packageRoot);
        if (fileKind(bundled) === 'file') {
            return done(Object.freeze({ level: 'bundled', kind: 'binary', executable: bundled, prefix: [], path: bundled }));
        }
        skip('bundled', 'binary', bundled, `插件包未含 ${target.directory} 的执行文件`);
    } else skip('bundled', 'binary', null, `没有 ${platform}-${arch} 的平台目录约定`);

    const script = env.MUSE_SDK_PLAYBACK_PY;
    if (script) {
        if (!isAbsolute(script)) skip('env-python', 'python', script, 'MUSE_SDK_PLAYBACK_PY 必须是绝对路径');
        else if (fileKind(script) !== 'file') skip('env-python', 'python', script, 'MUSE_SDK_PLAYBACK_PY 指向的文件不存在');
        else {
            const executable = env.MUSE_SDK_PYTHON || 'python3';
            return done(Object.freeze({ level: 'env-python', kind: 'python', executable, prefix: [script], path: script }));
        }
    } else skip('env-python', 'python', null, '未设置 MUSE_SDK_PLAYBACK_PY');

    if (platform === 'darwin') {
        const helper = options.macAppHelper ?? MAC_APP_HELPER;
        if (fileKind(helper) === 'file') {
            return done(Object.freeze({ level: 'mac-app', kind: 'binary', executable: helper, prefix: [], path: helper }));
        }
        skip('mac-app', 'binary', helper, '本机未安装红果短剧 App 或缺少 SDK 执行文件');
    } else skip('mac-app', 'binary', null, 'macOS 专用兜底，当前平台不适用');

    return done(null);
}

/** Diagnostics of the most recent resolution: chosen level, executable path and every skipped level with its reason. */
export function sdkPlaybackDiagnostics() {
    return lastResolution;
}

/** Helper deadline: explicit milliseconds, else MUSE_SDK_TIMEOUT_MS clamped to 5–300 seconds. */
export function sdkPlaybackTimeout(value, env = process.env) {
    if (Number.isFinite(value) && value > 0) return Math.max(1, Math.round(value));
    const raw = Number(env.MUSE_SDK_TIMEOUT_MS);
    const requested = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TIMEOUT_MS;
    return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(requested)));
}

/**
 * Engine-side budget for the `sdk` provider: an explicit value, else 60 seconds.
 * The patched engine reads this through `globalThis.__museHongguoProviderBudgets`.
 */
export function sdkPlaybackBudget(value) {
    const requested = Number(value);
    const budget = Number.isFinite(requested) && requested > 0 ? Math.round(requested) : DEFAULT_BUDGET_MS;
    return Math.min(MAX_BUDGET_MS, Math.max(MIN_BUDGET_MS, budget));
}

/** Helper deadline: the configured timeout, but always inside the engine budget that would cancel it. */
export function sdkPlaybackDeadline(budgetMs, value, env = process.env) {
    const budget = sdkPlaybackBudget(budgetMs);
    return Math.max(1, Math.min(sdkPlaybackTimeout(value, env), budget - BUDGET_GUARD_MS));
}

/** Cache directory the helper uses for its own digests: MUSE_SDK_CACHE, else the per-user cache directory. */
export function sdkPlaybackCacheDir(options = {}) {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    if (env.MUSE_SDK_CACHE) return resolve(env.MUSE_SDK_CACHE);
    if (platform === 'win32') {
        return join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'hongguo-drama', 'sdk-playback');
    }
    if (platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'hongguo-drama', 'sdk-playback');
    return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'hongguo-drama', 'sdk-playback');
}

const positiveNumber = value => {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
};

/**
 * Measured short edge of one `video_list` row.
 * Portrait clips report the long edge in `vheight` (a 480p row is 480x854), so the cap follows the short edge,
 * exactly like the `quality` setting and the engine's own rendition ranking.
 */
export function sdkPlaybackRowSize(row) {
    if (!isRecord(row)) return null;
    const meta = isRecord(row.video_meta) ? row.video_meta : {};
    const pairs = [[row.vwidth, row.vheight], [meta.vwidth, meta.vheight], [row.width, row.height], [meta.width, meta.height]];
    for (const [width, height] of pairs) {
        const measured = [positiveNumber(width), positiveNumber(height)];
        if (measured.every(Boolean)) return Math.min(...measured);
    }
    for (const value of [row.vheight, meta.vheight, row.height, meta.height, row.vhead, meta.vhead]) {
        const height = positiveNumber(value);
        if (height) return height;
    }
    for (const value of [meta.definition, row.definition, row.quality_desc]) {
        const match = typeof value === 'string' ? /(\d{3,4})\s*p/iu.exec(value) : null;
        if (match) return Number(match[1]);
    }
    return null;
}

/**
 * Keep only the tallest rendition whose short edge fits the cap, before the engine parses the model.
 * An empty result or an unmeasurable model keeps every rendition, so a cap can never leave the source unusable.
 */
export function limitSdkModelHeight(model, maxHeight) {
    const limit = Number.isSafeInteger(maxHeight) && maxHeight > 0 ? maxHeight : null;
    if (!limit || !isRecord(model)) return model;
    const list = model.video_list;
    const entries = Array.isArray(list) ? list.map((row, index) => [index, row])
        : isRecord(list) ? Object.entries(list) : [];
    if (!entries.length) return model;
    let best = null;
    for (const [key, row] of entries) {
        const size = sdkPlaybackRowSize(row);
        if (!size || size > limit) continue;
        if (!best || size > best.size) best = { key, size, row };
    }
    if (!best) return model;
    return { ...model, video_list: Array.isArray(list) ? [best.row] : { [best.key]: best.row } };
}

/** The helper prints one JSON document; progress logs may still share stdout, so scan for the last object line. */
function parsePayload(stdout) {
    for (const line of String(stdout ?? '').split('\n').reverse()) {
        const text = line.trim();
        if (!text.startsWith('{')) continue;
        let payload;
        try {
            payload = JSON.parse(text);
        } catch {
            continue;
        }
        const userAgent = payload?.userAgent;
        if (payload?.ok !== true || !isRecord(payload.model) || typeof userAgent !== 'string' || !userAgent.trim()) {
            throw sdkError('SDK 返回数据无效', 'SDK_INVALID_RESPONSE');
        }
        if (Buffer.byteLength(userAgent) > MAX_USER_AGENT_BYTES) throw sdkError('SDK 返回数据过长', 'SDK_INVALID_RESPONSE');
        return { model: payload.model, userAgent: userAgent.trim() };
    }
    throw sdkError('SDK 未返回 JSON 结果', 'SDK_INVALID_RESPONSE');
}

/**
 * The reviewed helper forks a child with the same argv, so a parent-only kill leaves the grandchild behind.
 * Every helper is detached into its own process group and termination signals that whole group.
 */
function terminateGroup(child) {
    const signal = name => {
        try {
            if (PROCESS_GROUP && child.pid) process.kill(-child.pid, name);
            else child.kill(name);
        } catch {
            try {
                child.kill(name);
            } catch {}
        }
    };
    signal('SIGTERM');
    const force = setTimeout(() => signal('SIGKILL'), TERMINATE_GRACE_MS);
    force.unref?.();
    child.once('close', () => clearTimeout(force));
}

function killGroupNow(child) {
    try {
        if (PROCESS_GROUP && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
    } catch {}
}

function trackChild(child) {
    liveChildren.add(child);
    child.once('close', () => liveChildren.delete(child));
    if (exitCleanupRegistered) return;
    exitCleanupRegistered = true;
    process.once('exit', () => {
        for (const item of liveChildren) killGroupNow(item);
        liveChildren.clear();
    });
}

/** Run one helper invocation and settle on exit, timeout, abort or spawn failure; never on helper stderr. */
function runHelper(source, args, { signal, timeoutMs }) {
    return new Promise((resolvePromise, rejectPromise) => {
        if (signal?.aborted) {
            rejectPromise(sdkError('SDK 取源已取消', 'ERR_CANCELED'));
            return;
        }
        let settled = false;
        let stdout = '';
        let stderr = '';
        let child;
        const finish = callback => value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            callback(value);
        };
        const succeed = finish(resolvePromise);
        const fail = finish(rejectPromise);
        const abandon = error => {
            terminateGroup(child);
            fail(error);
        };
        const onAbort = () => abandon(sdkError('SDK 取源已取消', 'ERR_CANCELED'));
        const timer = setTimeout(() => abandon(sdkError('SDK 取源超时', 'SDK_TIMEOUT')), timeoutMs);
        try {
            child = spawn(source.executable, args, {
                detached: PROCESS_GROUP,
                shell: false,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch {
            fail(sdkError('SDK 执行文件启动失败', 'SDK_SPAWN_FAILED'));
            return;
        }
        trackChild(child);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) {
            onAbort();
            return;
        }
        child.stdout.on('data', chunk => {
            if (settled) return;
            stdout += chunk.toString('utf8');
            if (stdout.length > MAX_STDOUT_BYTES) {
                stdout = '';
                abandon(sdkError('SDK 返回数据过长', 'SDK_INVALID_RESPONSE'));
            }
        });
        child.stderr.on('data', chunk => {
            if (stderr.length < 4096) stderr = (stderr + chunk.toString('utf8')).slice(-4096);
        });
        child.on('error', () => abandon(sdkError('SDK 执行文件启动失败', 'SDK_SPAWN_FAILED')));
        child.on('close', code => {
            if (settled) return;
            if (code !== 0) {
                terminateGroup(child);
                fail(sdkError(`SDK 取源失败（退出码 ${code}）`, 'SDK_HELPER_FAILED'));
                return;
            }
            try {
                succeed(parsePayload(stdout));
            } catch (error) {
                fail(error);
            }
        });
    });
}

/**
 * Resolve one episode through the helper.
 * @param {string} vid Decimal episode video id.
 * @param {object} [options] `signal`, `contentType`, `maxHeight`, `onError`, `timeoutMs` and the resolution seams.
 * @returns {Promise<{model: object, userAgent: string} | null>} `null` when no helper exists on this host.
 */
export async function resolveSdkPlayback(vid, options = {}) {
    const key = String(vid ?? '');
    const report = error => {
        if (error.code === 'ERR_CANCELED') return;
        options.onError?.({ code: error.code, message: error.message });
    };
    try {
        if (!/^[1-9]\d{0,29}$/u.test(key)) throw sdkError('分集编号无效', 'SDK_INVALID_VIDEO');
        if (options.signal?.aborted) throw sdkError('SDK 取源已取消', 'ERR_CANCELED');
        const source = resolveSdkPlaybackExecutable(options);
        if (!source) {
            debug(options.env ?? process.env, 'no helper on this host; the engine keeps its no-SDK behaviour');
            return null;
        }
        const cacheDir = sdkPlaybackCacheDir(options);
        try {
            mkdirSync(cacheDir, { recursive: true });
        } catch {}
        const args = [...source.prefix, '--video', key, '--cache', cacheDir];
        const contentType = String(options.contentType ?? DEFAULT_CONTENT_TYPE);
        if (contentType !== DEFAULT_CONTENT_TYPE) args.push('--content-type', contentType);
        const payload = await runHelper(source, args, {
            signal: options.signal,
            timeoutMs: sdkPlaybackDeadline(options.budgetMs, options.timeoutMs, options.env ?? process.env),
        });
        return { model: limitSdkModelHeight(payload.model, options.maxHeight), userAgent: payload.userAgent };
    } catch (error) {
        const wrapped = error?.code ? error : sdkError(error?.message || 'SDK 取源失败', 'SDK_SPAWN_FAILED');
        report(wrapped);
        throw wrapped;
    }
}

/**
 * Install the engine hook. Idempotent: repeated calls keep one function, refresh the cap and seams,
 * and never stack handlers.
 * @param {object} [options] `sdkMaxHeight` cap plus the resolution seams used by every later call.
 */
export function installSdkPlayback(options = {}) {
    const state = {
        maxHeight: Number.isSafeInteger(options.sdkMaxHeight) && options.sdkMaxHeight > 0 ? options.sdkMaxHeight : null,
        budget: sdkPlaybackBudget(options.sdkSourceBudgetMs),
        options: { ...options },
    };
    publishBudget(state.budget);
    if (installed && globalThis[SDK_HOOK] === installed.hook) {
        installed.maxHeight = state.maxHeight;
        installed.budget = state.budget;
        installed.options = state.options;
        return installed.hook;
    }
    const hook = async (vid, hookOptions = {}) => {
        try {
            return await resolveSdkPlayback(vid, {
                ...installed.options,
                signal: hookOptions.signal,
                contentType: hookOptions.contentType,
                onError: hookOptions.onError,
                maxHeight: installed.maxHeight,
                budgetMs: installed.budget,
            });
        } catch {
            return null;
        }
    };
    installed = { hook, maxHeight: state.maxHeight, budget: state.budget, options: state.options };
    globalThis[SDK_HOOK] = hook;
    return hook;
}

/** Publish the SDK source budget the patched engine reads; the engine default stays 60 seconds. */
function publishBudget(budget) {
    const current = globalThis[BUDGET_HOOK];
    const merged = isRecord(current) ? { ...current } : {};
    merged.sdk = budget;
    globalThis[BUDGET_HOOK] = merged;
    publishedBudget = true;
}

/** Remove the hook, its cap and any published budget; the engine then reports no SDK source again. */
export function uninstallSdkPlayback() {
    if (installed && globalThis[SDK_HOOK] === installed.hook) delete globalThis[SDK_HOOK];
    if (publishedBudget) {
        const current = globalThis[BUDGET_HOOK];
        if (isRecord(current) && current.sdk === installed?.budget) delete globalThis[BUDGET_HOOK];
        else if (isRecord(current)) {
            const merged = { ...current };
            delete merged.sdk;
            if (Object.keys(merged).length) globalThis[BUDGET_HOOK] = merged;
            else delete globalThis[BUDGET_HOOK];
        }
        publishedBudget = false;
    }
    installed = null;
}
