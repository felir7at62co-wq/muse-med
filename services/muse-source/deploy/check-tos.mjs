/**
 * Runs the TOS key probe from the service directory with the deployment's own environment file. Prints which step
 * passed and stops with a non-zero code on the first problem. Safe to run before the service is started.
 */
import {readCredentials} from '../tos.mjs';
import {createTosStore} from '../tos.mjs';
import {probeTos} from '../probe.mjs';

const env=process.env;
const needed=['MUSE_SOURCE_TOS_BUCKET','MUSE_SOURCE_TOS_REGION','MUSE_SOURCE_TOS_ENDPOINT','MUSE_SOURCE_TOS_PREFIX','MUSE_SOURCE_TOS_ENV_FILE'];
for(const key of needed)if(!env[key]){console.error(`missing ${key}`);process.exit(2);}
const credentials=await readCredentials(env.MUSE_SOURCE_TOS_ENV_FILE);
const result=await probeTos({bucket:env.MUSE_SOURCE_TOS_BUCKET,region:env.MUSE_SOURCE_TOS_REGION,
 endpoint:env.MUSE_SOURCE_TOS_ENDPOINT,prefix:env.MUSE_SOURCE_TOS_PREFIX},createTosStore,credentials);
for(const step of result.steps)console.log(`${step}: ok`);
if(!result.ok){console.error(result.failed);process.exit(1);}
console.log(`probe object ${result.key} stays for the lifecycle rule to delete`);
