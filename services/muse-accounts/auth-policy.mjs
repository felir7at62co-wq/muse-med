/** Deployment policy for retiring legacy password authentication after a Feishu rollout. */

/**
 * Resolve the opt-in Feishu-only login policy without accepting truthy strings.
 * @param {string|undefined} value MUSE_FEISHU_ONLY_LOGIN, omitted, true or false.
 * @param {boolean} feishuEnabled Whether Feishu login is configured.
 * @returns {boolean} Whether new password logins and registrations are refused.
 */
export function resolveFeishuOnlyLogin(value,feishuEnabled){
 if(value!==undefined&&value!=='true'&&value!=='false')throw Error('MUSE_FEISHU_ONLY_LOGIN must be true or false');
 const enabled=value==='true';
 if(enabled&&!feishuEnabled)throw Error('MUSE_FEISHU_ONLY_LOGIN requires configured Feishu login');
 return enabled;
}

/**
 * Resolve whether the login and register pages keep the password form next to the Feishu login button (development site, 2026-12-12).
 * Without Feishu login the form shows anyway.
 * @param {string|undefined} value MUSE_FEISHU_KEEP_PASSWORD_LOGIN: omitted or `off` shows the Feishu button alone, `on` shows both.
 * @returns {boolean} Whether the password form stays when Feishu login is configured.
 * @throws {Error} Any other value.
 */
export function resolveKeepPasswordLogin(value){
 if(value===undefined||value==='off')return false;
 if(value==='on')return true;
 throw Error('MUSE_FEISHU_KEEP_PASSWORD_LOGIN must be on or off');
}

/**
 * Resolve whether anyone may create a password account through `/register` (owner 2026-12-01: closed in production).
 * @param {string|undefined} value MUSE_SELF_REGISTRATION: omitted or `open` keeps registration, `closed` refuses it.
 * @returns {boolean} Whether `/register` creates accounts.
 * @throws {Error} Any other value.
 */
export function resolveSelfRegistration(value){
 if(value===undefined||value==='open')return true;
 if(value==='closed')return false;
 throw Error('MUSE_SELF_REGISTRATION must be open or closed');
}
