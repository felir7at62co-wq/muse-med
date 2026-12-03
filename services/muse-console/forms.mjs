/**
 * Form posts from console pages. A post is accepted only when it comes from the site's own origin, carries a token
 * bound to the viewer's session, and stays small; everything else is refused before any change is made.
 */
import {createHmac,createHash,timingSafeEqual} from 'node:crypto';

/** Largest form body accepted, in bytes. */
export const MAX_FORM_BYTES=16_384;
/** Largest body of the feedback input box's form: three 2 MiB attachments in base64, percent-encoded, plus the text. */
export const MAX_FEEDBACK_FORM_BYTES=12*1024*1024;
/** Largest body of the form that saves one episode edited on the web; percent-encoded, a Chinese character takes nine bytes. */
export const MAX_EDIT_FORM_BYTES=2*1024*1024;
/** Largest 上传剧本 form: a script of up to a million characters, each Chinese character nine bytes once form-encoded. */
export const MAX_UPLOAD_FORM_BYTES=10*1024*1024;

/**
 * Token for the forms on pages shown to one session.
 * @param {Buffer} secret Form secret from the state database.
 * @param {string} session The viewer's session cookie value.
 * @returns {string} URL-safe token.
 */
export function formToken(secret,session){
 return createHmac('sha256',secret).update(createHash('sha256').update(session).digest()).digest('base64url');
}

/**
 * Read and check one posted form.
 * @param {import('node:http').IncomingMessage} req Request.
 * @param {{secret:Buffer,session:string,publicOrigin:string,max?:number}} check Form secret, the viewer's session, the site origin and the largest body in bytes (default MAX_FORM_BYTES).
 * @returns {Promise<URLSearchParams>} Form fields without the token.
 */
export async function readForm(req,{secret,session,publicOrigin,max=MAX_FORM_BYTES}){
 const refuse=code=>Object.assign(Error(code),{status:403});
 if(req.headers.origin!==publicOrigin)throw refuse('form_origin');
 if(!String(req.headers['content-type']??'').startsWith('application/x-www-form-urlencoded'))throw Object.assign(Error('form_type'),{status:415});
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error('form_too_large'),{status:413});chunks.push(chunk);}
 const form=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
 const sent=Buffer.from(form.get('csrf')??''),expected=Buffer.from(formToken(secret,session));
 if(sent.length!==expected.length||!timingSafeEqual(sent,expected))throw refuse('form_token');
 form.delete('csrf');
 return form;
}
