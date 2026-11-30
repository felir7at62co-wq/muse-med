/** Expose the five company models, or every configured provider by explicit opt-in, while retaining private route resolution. */
const catalogs=['selected','all'];
// Reroute target of saved yunying/gpt-6.1-sol sessions in global-models.mjs; never listed on its own.
const hiddenRoutes=['jubian-gpt'];

/** Validate a public catalog policy.
 * @param {string} catalog `selected` lists only the company's five models; `all` lists every configured provider.
 * @returns {string} The validated policy.
 * @throws {Error} Any other value.
 */
export function publicModelCatalog(catalog){
 if(!catalogs.includes(catalog))throw Error('Invalid public model catalog: expected selected or all');
 return catalog;
}

/** Read `MUSE_PUBLIC_MODEL_CATALOG`; absence keeps the selected company models.
 * @param {object} env Deployment settings.
 * @returns {string} `selected` or `all`.
 * @throws {Error} The setting is present with any other value, including an empty one.
 */
export function resolvePublicModelCatalog(env={}){
 const value=env.MUSE_PUBLIC_MODEL_CATALOG;
 if(value===undefined)return 'selected';
 if(!catalogs.includes(value))throw Error('MUSE_PUBLIC_MODEL_CATALOG must be selected or all; remove it to publish only the selected company models');
 return value;
}

/** Neutral provider name sent to clients; model names are their ids. */
export const PUBLIC_PROVIDER_NAME='Muse';

/** Replace every provider and model display name in public metadata with the neutral name and the model id.
 * @param {object|undefined} meta Public metadata (providers and optional native deepseek section).
 * @returns {object|undefined} A copy with neutral names; ids, capacities and listed routes unchanged.
 */
export function neutralModelNames(meta){
 if(!meta)return meta;
 const models=list=>list.map(model=>({...model,name:model.id}));
 return {...meta,...meta.deepseek?{deepseek:{...meta.deepseek,models:models(meta.deepseek.models)}}:{},
  providers:Object.fromEntries(Object.entries(meta.providers??{}).map(([id,provider])=>[id,{...provider,displayName:PUBLIC_PROVIDER_NAME,models:models(provider.models)}]))};
}

/** Route the company's published models come from; the private directory keeps one entry per public id under it. */
export const PUBLIC_MODEL_ROUTE='jubian';

/** Default list of the models the `selected` catalog publishes, in display order; `MUSE_PUBLIC_MODEL_IDS` replaces it. The first is the default for an account that has not chosen one. */
export const PUBLIC_MODEL_IDS=Object.freeze(['deepseek-v4.1-flash','deepseek-v4.1-flash-abliterated','gpt-6-astra']);
const MODEL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/,ROUTE_ID=/^[a-z][a-z0-9-]{0,63}$/;
// A published entry is `<route>/<model id>`, or a bare model id under PUBLIC_MODEL_ROUTE.
const entry=value=>{const at=value.indexOf('/');return at<0?{route:PUBLIC_MODEL_ROUTE,id:value}:{route:value.slice(0,at),id:value.slice(at+1)};};

/** Read `MUSE_PUBLIC_MODEL_IDS`: comma-separated entries in display order, each `<route>/<model id>` or a bare id under `PUBLIC_MODEL_ROUTE`; absence keeps `PUBLIC_MODEL_IDS`.
 * @param {object} env Deployment settings.
 * @returns {readonly string[]} One to sixty-four distinct entries.
 * @throws {Error} An empty, malformed or repeated entry, or more than sixty-four.
 */
export function resolvePublicModelIds(env={}){
 const value=env.MUSE_PUBLIC_MODEL_IDS;
 if(value===undefined)return PUBLIC_MODEL_IDS;
 const ids=String(value).split(',').map(id=>id.trim());
 const keys=ids.map(id=>{const {route,id:model}=entry(id);return ROUTE_ID.test(route)&&MODEL_ID.test(model)?route+'/'+model:undefined;});
 if(!ids.length||ids.length>64||keys.some(key=>key===undefined)||new Set(keys).size!==keys.length)throw Error('MUSE_PUBLIC_MODEL_IDS must list 1 to 64 distinct entries (<route>/<model id> or a bare id) separated by commas');
 return Object.freeze(ids);
}

/** Read `MUSE_PUBLIC_MODEL_ROLES`: `|`-separated `<entry>=<role>` pairs giving a published model the one-line role clients show
 * and Muse's model choice reads (entries as in `MUSE_PUBLIC_MODEL_IDS`); absence gives no roles.
 * @param {object} env Deployment settings.
 * @returns {Map<string,string>} `<route>/<model id>` to its role (1-80 characters, no control characters or `|`).
 * @throws {Error} A malformed pair, an empty or overlong role, or a repeated entry.
 */
export function resolvePublicModelRoles(env={}){
 const value=env.MUSE_PUBLIC_MODEL_ROLES,roles=new Map();if(value===undefined||value==='')return roles;
 for(const part of String(value).split('|')){
  const at=part.indexOf('='),item=part.slice(0,at).trim(),role=part.slice(at+1).trim(),{route,id}=entry(item);
  if(at<1||!ROUTE_ID.test(route)||!MODEL_ID.test(id)||!role||[...role].length>80||/[\x00-\x1f\x7f]/.test(role)||roles.has(route+'/'+id))
   throw Error('MUSE_PUBLIC_MODEL_ROLES must list <entry>=<role> pairs separated by |, each role 1 to 80 characters');
  roles.set(route+'/'+id,role);
 }
 return roles;
}

/** Read `MUSE_TEXT_ONLY_MODELS`: comma-separated entries (as in `MUSE_PUBLIC_MODEL_IDS`) of models that take text only, whatever
 * the directory lists as their input; absence or an empty value names none.
 * @param {object} env Deployment settings.
 * @returns {Set<string>} `<route>/<model id>` keys.
 * @throws {Error} A malformed or repeated entry, or more than sixty-four.
 */
export function resolveTextOnlyModels(env={}){
 const value=env.MUSE_TEXT_ONLY_MODELS;if(value===undefined||value==='')return new Set();
 const keys=String(value).split(',').map(item=>{const {route,id}=entry(item.trim());return ROUTE_ID.test(route)&&MODEL_ID.test(id)?route+'/'+id:undefined;});
 if(keys.length>64||keys.some(key=>key===undefined)||new Set(keys).size!==keys.length)throw Error('MUSE_TEXT_ONLY_MODELS must list 1 to 64 distinct entries (<route>/<model id> or a bare id) separated by commas');
 return new Set(keys);
}

/** List the public ids a private model directory does not yet offer under the public route.
 * @param {object|undefined} metadata Private directory metadata.
 * @param {readonly string[]} [ids] Published ids; defaults to `PUBLIC_MODEL_IDS`.
 * @returns {string[]} Missing ids in display order; empty when all of them are offered.
 */
export function missingPublicModels(metadata,ids=PUBLIC_MODEL_IDS){
 return ids.filter(item=>{const {route,id}=entry(item);return !(metadata?.providers?.[route]?.models??[]).some(model=>model.id===id);});
}

/** Project the published providers of a private model directory.
 * @param {object|undefined} metadata Private directory metadata.
 * @param {string} [catalog] Validated policy; `selected` (default) publishes only the `ids` entries (bare ids from `PUBLIC_MODEL_ROUTE`), with no native DeepSeek section; routes outside the list stay resolvable for saved selections but are never listed.
 * @param {readonly string[]} [ids] Published ids in display order (`resolvePublicModelIds`); defaults to `PUBLIC_MODEL_IDS`.
 * @param {Map<string,string>} [roles] `resolvePublicModelRoles`; a role becomes the published model's `description`.
 * @returns {object|undefined} Metadata with only published providers, or undefined without a directory.
 */
export function publicModelMetadata(metadata,catalog='selected',ids=PUBLIC_MODEL_IDS,roles=new Map()){
 publicModelCatalog(catalog);
 if(metadata===undefined)return;
 if(catalog==='all'){
  if(!hiddenRoutes.some(route=>Object.hasOwn(metadata.providers??{},route)))return metadata;
  return {...metadata,providers:Object.fromEntries(Object.entries(metadata.providers).filter(([route])=>!hiddenRoutes.includes(route)))};
 }
 const {deepseek,providers:all,...rest}=metadata;void deepseek;void all;
 // Routes appear in the order of their first entry, models in entry order; the first model listed is the default.
 const providers={};
 for(const item of ids){
  const {route,id}=entry(item),source=Object.hasOwn(metadata.providers??{},route)?metadata.providers[route]:undefined;
  const model=source?.models?.find(candidate=>candidate.id===id);if(!model)continue;
  const role=roles.get(route+'/'+id);
  (providers[route]??={...source,models:[]}).models.push(role?{...model,description:role}:model);
 }
 return {...rest,providers};
}
