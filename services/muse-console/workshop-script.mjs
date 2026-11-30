/** Resolves a published Workshop version for a production task draft. */
import {createConsoleSourceReader} from './console-source.mjs';

const SCRIPT_API = '/jubengongfang/v1/script-library';
const STYLES = new Map([['realistic', '仿真人'], ['3d', '3D']]);
const PROJECT_ID = /^[A-Za-z0-9_-]{1,32}$/u;
// Workshop permits up to three million body characters, which can occupy six JSON bytes each.
const SCRIPT_RESPONSE_LIMIT = 24 * 1024 * 1024;

function fail(status, message) {
  return Object.assign(new Error(message), {status});
}

/**
 * Verify one Workshop script/version and return scheduling metadata without its episode text.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch}} options Configured Muse origin, session cookie name and transport.
 * @returns {(cookieHeader:string|undefined,pin:{id:number,version:number,signal?:AbortSignal})=>Promise<{id:number,version:number,title:string,style:string,projectId:string|null}>} Metadata for the exact readable version. The project ID requires a production record for that version. Invalid references, denied reads and upstream failures carry HTTP statuses.
 */
export function createWorkshopScriptReader({origin, cookieName, fetch}) {
  const read = createConsoleSourceReader({origin, cookieName, fetch, limit: SCRIPT_RESPONSE_LIMIT});
  return async (cookieHeader, {id, version, signal}) => {
    if (!Number.isSafeInteger(id) || id <= 0 || id >= 1e10 || !Number.isSafeInteger(version) || version <= 0) {
      throw fail(400, '工坊剧本编号或版本无效。');
    }
    const path = SCRIPT_API + '/' + id + '?version=' + version;
    const result = await read(cookieHeader, {path, signal});
    const script = result?.script;
    const title = typeof script?.title === 'string' ? script.title.trim() : '';
    const style = STYLES.get(script?.style);
    if (script?.id !== id || result?.content?.version !== version || !title || !style) {
      throw fail(502, '工坊未返回对应的剧本版本，请稍后重试。');
    }
    const project = script.status === 'in_production' && script.picked?.version === version ? script.project?.id : null;
    const projectId = typeof project === 'string' && PROJECT_ID.test(project) ? project : null;
    return {id, version, title, style, projectId};
  };
}
