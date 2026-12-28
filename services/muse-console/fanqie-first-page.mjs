/** Deliver the authenticated first ranking screen without waiting for two extra private requests. */
import {createHash} from 'node:crypto';
import {constants,createGzip} from 'node:zlib';
import {escape} from './html.mjs';
import {readerScript} from './fanqie-first-reader.mjs';

// Only an explicit, usable gzip offer opts in. Ambiguous or malformed offers keep the original representation.
function acceptsGzip(value) {
  const entries=String(value??'').split(',').filter(v=>/^\s*gzip(?:\s*;|\s*$)/i.test(v));
  if(entries.length!==1)return false;
  const match=/^\s*gzip\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*)?$/i.exec(entries[0]);
  return Boolean(match)&&Number(match[1]??1)>0;
}

// A full flush ends all matches with earlier bytes. The session's fixed-size form token has its
// own dictionary and cannot be matched by book text on either side. No shared response cache.
function pack(html,offset,length) {
  return new Promise((resolve,reject)=>{
    const parts=[],zip=createGzip({level:5});
    zip.on('data',part=>parts.push(part));
    zip.once('error',reject);
    zip.once('end',()=>resolve(Buffer.concat(parts)));
    zip.write(html.slice(0,offset));
    zip.flush(constants.Z_FULL_FLUSH);
    zip.write(html.slice(offset,offset+length));
    zip.flush(constants.Z_FULL_FLUSH);
    zip.end(html.slice(offset+length));
  });
}

/**
 * Bind the two immutable ranking assets to the release's exact script digest. The script hash
 * covers only local source bytes, never a request, an interpolated value, or an inline handler.
 * @param {Map} files File bodies and content versions loaded at service startup.
 * @param {string} base Console mount point.
 * @returns {Function} Prepare a no-store first page, retaining the external asset path for all other clients.
 */
export function rankingTransport(files,base) {
  const source=files.get('fanqie-ranking.js'),sheet=files.get('fanqie-ranking.css');
  const js=source?.body.toString('utf8')??'',css=sheet?.body.toString('utf8')??'';
  const trusted=js&&css&&!/<\/?script\b|<!--|\r/i.test(js)&&!/<\/style\b/i.test(css);
  const hash=createHash('sha256').update(js).digest('base64');
  const marker='<div id="fq-root" data-base=';
  const readerHash=createHash('sha256').update(readerScript).digest('base64');
  const link='<link href="'+escape(base+'/assets/fanqie-ranking.css?v='+sheet?.version)+'" rel="stylesheet">';
  const file='<script src="'+escape(base+'/assets/fanqie-ranking.js?v='+source?.version)+'" defer></script>';
  return async function prepare(req,html,policy){
    const normal={html,headers:{'content-security-policy':policy,vary:'Cookie, Accept-Encoding'}};
    if(!trusted||req?.method!=='GET'||!acceptsGzip(req.headers?.['accept-encoding'])||
      !policy.includes("script-src 'self';")||!html.endsWith('</body></html>')||
      html.indexOf(link)<0||html.indexOf(link)!==html.lastIndexOf(link)||
      html.indexOf(file)<0||html.indexOf(file)!==html.lastIndexOf(file))return normal;
    const early=html.includes('<section id="fq-arrival" hidden')&&html.indexOf(marker)>=0&&
      html.indexOf(marker)===html.lastIndexOf(marker)&&!/<\/?script\b|<!--|\r/i.test(readerScript);
    const secured=early?html.replace(marker,()=>'<script>'+readerScript+'</script>'+marker):html;
    const markup=secured.replace(file,'').replace(link,()=>'<style>'+css+'</style>')
      // The full-resolution site mark is much larger than a book thumbnail.
      // Load it after first paint; never compete with the reader on a cold visit.
      .replace('<img class="logo" src="'+escape(base+'/assets/muse-logo.png')+'"',
        '<img class="logo" loading="lazy" fetchpriority="low" data-fq-logo')
      .replace('</body></html>',()=>'<script>'+js+'</script></body></html>');
    const token=/ data-csrf="([a-zA-Z0-9_-]{43})"/.exec(markup);
    if(!token||markup.indexOf(token[1])!==markup.lastIndexOf(token[1]))return normal;
    try{
      const encoded=await pack(markup,markup.indexOf(token[1]),token[1].length);
      const allow=early?" 'sha256-"+readerHash+"'":"";
      return {html:encoded,headers:{'content-encoding':'gzip','content-length':String(encoded.length),
        'cache-control':'private, no-store',vary:'Cookie, Accept-Encoding',
        'content-security-policy':policy.replace("script-src 'self';","script-src 'self' 'sha256-"+hash+"'"+allow+";")}};
    }catch{
      // Nothing has been sent yet. A local compression failure must not strand the user.
      return normal;
    }
  };
}
