/** Retain source links for historical LibTV video derivatives. */
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
/** Plan historical subtitle-erase lookups on native videos.
 * @param root Pinned upstream checkout.
 * @param readSource Current staged source after the CLI planner.
 * @returns History wrappers and their supporting modules.
 */
export function planMuseLibTvPostproduction(root,readSource=path=>readFileSync(path,'utf8')){
 const pending=[];
 for(const [source,target] of [['muse-libtv-postproduction.cjs','backend-node/src/services/museLibTvPostproduction.js'],['muse-libtv-timing.cjs','backend-node/src/services/museLibTvTiming.js']]){
  const file=resolve(root,target);if(existsSync(file))throw new Error('LibTV postproduction file already exists: '+target);pending.push([file,readFileSync(new URL('../extensions/'+source,import.meta.url),'utf8').replaceAll('\r\n','\n')]);
 }
 const video=resolve(root,'backend-node/src/services/videoService.js');pending.push([video,readSource(video)+"\nconst museLibTvApiOriginalGet=module.exports.getById;\nmodule.exports.getById=function(db,id){const value=museLibTvApiOriginalGet(db,id),source=value&&require('./museLibTvPostproduction').generationInputs(db,'video',{id});return source?{...value,libtv_api_source:source,postproduction:source.postproduction}:value};\n"]);return pending;
}
