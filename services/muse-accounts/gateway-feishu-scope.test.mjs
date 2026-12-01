import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyFeishuOrganizationSync} from './gateway.mjs';

test('the deployment switch sets or keeps the sign-in organization scopes',()=>{
 const config={appId:'cli_x',appType:'custom'};
 assert.equal(applyFeishuOrganizationSync(config,undefined),config);
 assert.equal(applyFeishuOrganizationSync(config,''),config);
 assert.deepEqual(applyFeishuOrganizationSync(config,'off'),{appId:'cli_x',appType:'custom',organizationSync:false});
 assert.deepEqual(applyFeishuOrganizationSync({...config,organizationSync:false},'on'),{appId:'cli_x',appType:'custom',organizationSync:true});
 assert.equal(applyFeishuOrganizationSync(undefined,'off'),undefined);
 assert.throws(()=>applyFeishuOrganizationSync(config,'false'),/on or off/);
});
