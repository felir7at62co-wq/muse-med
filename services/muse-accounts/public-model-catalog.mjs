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
const MODEL_ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Read `MUSE_PUBLIC_MODEL_IDS`: comma-separated model ids under `PUBLIC_MODEL_ROUTE`, in display order; absence keeps `PUBLIC_MODEL_IDS`.
 * @param {object} env Deployment settings.
 * @returns {readonly string[]} One to twenty distinct ids.
 * @throws {Error} An empty, malformed or repeated id, or more than twenty.
 */
export function resolvePublicModelIds(env={}){
 const value=env.MUSE_PUBLIC_MODEL_IDS;
 if(value===undefined)return PUBLIC_MODEL_IDS;
 const ids=String(value).split(',').map(id=>id.trim());
 if(!ids.length||ids.length>20||ids.some(id=>!MODEL_ID.test(id))||new Set(ids).size!==ids.length)throw Error('MUSE_PUBLIC_MODEL_IDS must list 1 to 20 distinct model ids separated by commas');
 return Object.freeze(ids);
}

/** List the public ids a private model directory does not yet offer under the public route.
 * @param {object|undefined} metadata Private directory metadata.
 * @param {readonly string[]} [ids] Published ids; defaults to `PUBLIC_MODEL_IDS`.
 * @returns {string[]} Missing ids in display order; empty when all of them are offered.
 */
export function missingPublicModels(metadata,ids=PUBLIC_MODEL_IDS){
 const offered=new Set((metadata?.providers?.[PUBLIC_MODEL_ROUTE]?.models??[]).map(model=>model.id));
 return ids.filter(id=>!offered.has(id));
}

/** Project the published providers of a private model directory.
 * @param {object|undefined} metadata Private directory metadata.
 * @param {string} [catalog] Validated policy; `selected` (default) publishes only `ids` from `PUBLIC_MODEL_ROUTE`, with no native DeepSeek section; routes outside the list stay resolvable for saved selections but are never listed.
 * @param {readonly string[]} [ids] Published ids in display order (`resolvePublicModelIds`); defaults to `PUBLIC_MODEL_IDS`.
 * @returns {object|undefined} Metadata with only published providers, or undefined without a directory.
 */
export function publicModelMetadata(metadata,catalog='selected',ids=PUBLIC_MODEL_IDS){
 publicModelCatalog(catalog);
 if(metadata===undefined)return;
 if(catalog==='all'){
  if(!hiddenRoutes.some(route=>Object.hasOwn(metadata.providers??{},route)))return metadata;
  return {...metadata,providers:Object.fromEntries(Object.entries(metadata.providers).filter(([route])=>!hiddenRoutes.includes(route)))};
 }
 const {deepseek,providers:all,...rest}=metadata;void deepseek;void all;
 const source=metadata.providers?.[PUBLIC_MODEL_ROUTE];
 const byId=new Map((source?.models??[]).map(model=>[model.id,model]));
 const models=ids.filter(id=>byId.has(id)).map(id=>byId.get(id));
 return {...rest,providers:models.length?{[PUBLIC_MODEL_ROUTE]:{...source,models}}:{}};
}
