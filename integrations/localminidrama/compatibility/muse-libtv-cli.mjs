/** Retain source links for media imported by the retired LibTV CLI. */
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
/** Plan historical CLI origin lookups on native generations.
 * @param root Pinned companion source root.
 * @param readSource Current staged source after budget and LibTV API planners.
 * @returns Validated replacements without launching a process or reading credentials.
 */
export function planMuseLibTvCli(root,readSource=path=>readFileSync(path,'utf8')){
 const result=[];for(const[owned,destination]of [['muse-libtv-cli.cjs','backend-node/src/services/museLibTvCli.js'],['muse-libtv-cli-media.cjs','backend-node/src/services/museLibTvCliMedia.js']]){const file=resolve(root,destination);if(existsSync(file))throw Error('Muse LibTV CLI owned file already exists: '+destination);result.push([file,readFileSync(new URL('../extensions/'+owned,import.meta.url),'utf8')]);}
 for(const kind of ['image','video']){const file=resolve(root,'backend-node/src/services/'+kind+'Service.js'),value=readSource(file);if(value.includes('museLibTvCliOriginalGet'))throw Error('Muse LibTV CLI lineage already installed');result.push([file,value+`\nconst museLibTvCliOriginalGet=module.exports.getById;\nmodule.exports.getById=function(db,id){const value=museLibTvCliOriginalGet(db,id);return value?{...value,libtv_cli_source:require('./museLibTvCli').generationOrigin(db,'${kind}',id)}:value};\n`]);}
 const assetFile=resolve(root,'backend-node/src/services/assetService.js');result.push([assetFile,readSource(assetFile)+`\nconst museLibTvCliAudioOriginalGet=module.exports.getById;\nmodule.exports.getById=function(db,id){const value=museLibTvCliAudioOriginalGet(db,id);return value?.type==='audio'?{...value,libtv_cli_source:require('./museLibTvCli').generationOrigin(db,'audio',id)}:value};\n`]);
 return result;
}
