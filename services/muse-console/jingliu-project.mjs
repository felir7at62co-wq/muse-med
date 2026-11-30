/** Checks the viewer's access to an exact Jingliu project before using its schedule association. */
import {createConsoleSourceReader} from './console-source.mjs';

const PROJECT_ID = /^[A-Za-z0-9_-]{1,32}$/u;

/**
 * Read Jingliu project metadata with the viewer's Muse session.
 * @param {{origin:string,cookieName:string,fetch?:typeof fetch}} options Muse origin, session cookie name and optional transport.
 * @returns {(cookieHeader:string|undefined, request:{id:string,signal?:AbortSignal})=>Promise<{id:string,title:string,style?:string}>} Reader that rejects inaccessible, missing or invalid metadata with an HTTP status.
 */
export function createJingliuProjectReader(options) {
 const read = createConsoleSourceReader(options);
 return async (cookieHeader, {id, signal}) => {
  if (typeof id !== 'string' || !PROJECT_ID.test(id)) throw Object.assign(Error('镜流项目编号无效。'), {status:404});
  const project = await read(cookieHeader, {path:`/jingliu/fwp/v2/projects/${id}`, signal});
  if (project?.id !== id || typeof project.title !== 'string' || !project.title.trim()) {
   throw Object.assign(Error('镜流返回的项目资料无效。'), {status:502});
  }
  const style = typeof project.art_style === 'string' ? project.art_style.trim() : '';
  return {id, title:project.title.trim(), ...(style ? {style} : {})};
 };
}
