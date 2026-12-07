/** A grant reviewed by one login. The receipt uses a separate signature purpose. */
import {timingSafeEqual} from 'node:crypto';
import {formToken} from './forms.mjs';

/**
 * Bind one reviewed grant or a completed receipt to the session.
 * @param {Buffer} secret Console form secret.
 * @param {string} session Verified gateway session.
 * @param {'grant'|'receipt'} purpose Distinct signature domains for a write and a receipt.
 * @param {object} data Reviewed fields or completed receipt.
 * @returns {string} Signed payload suitable for an HTML field or query value.
 */
export function signQuota(secret,session,purpose,data){
 const payload=Buffer.from(JSON.stringify(data)).toString('base64url');
 return payload+'.'+formToken(secret,session+'\0quota:'+purpose+'\0'+payload);
}

/**
 * Read fields signed by this console for this session and purpose.
 * @param {Buffer} secret Console form secret.
 * @param {string} session Verified gateway session.
 * @param {'grant'|'receipt'} purpose Signed operation.
 * @param {string|null} token Posted or linked value.
 * @returns {object|null} Verified fields or null when the token does not match.
 */
export function readQuota(secret,session,purpose,token){
 if(!token||token.length>4096||!/^[-\w]+\.[-\w]{43}$/.test(token))return null;
 const [payload,signature]=token.split('.');
 const expected=formToken(secret,session+'\0quota:'+purpose+'\0'+payload);
 if(!timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return null;
 return JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
}
