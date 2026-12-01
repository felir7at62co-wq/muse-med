import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canonical,normalize,sha256,FIELDS,DATA_COLUMNS,LIST_COLUMNS,RESULT_GROUP} from './entry.mjs';
import {base} from './fixtures.mjs';

test('canonical JSON sorts keys and keeps nulls',()=>{
 assert.equal(canonical({b:1,a:[2,{d:null,c:'x'}]}),'{"a":[2,{"c":"x","d":null}],"b":1}');
 assert.equal(canonical(null),'null');
});

test('the same row gives the same content hash whatever the key order',()=>{
 const a=normalize(base());
 const b=normalize(Object.fromEntries(Object.entries(base()).reverse()));
 assert.equal(a.ok,true);
 assert.equal(a.contentHash,b.contentHash);
 assert.equal(a.contentHash,sha256(canonical(a.row)));
});

test('every field of the row is present in the stored form, empty ones as null',()=>{
 const checked=normalize(base());
 assert.deepEqual(Object.keys(checked.row),Object.keys(FIELDS));
 assert.equal(checked.row.payer_dept_lead_chain,null);
 assert.equal(checked.row.cost_micros,1400);
});

test('a row that is not an object is refused',()=>{
 for(const bad of [null,undefined,'x',1,[]])assert.equal(normalize(bad).ok,false);
});

test('error messages name rules and fields, never values',()=>{
 const secret='sk-should-not-appear';
 const checked=normalize(base({asker_id:secret,channel:secret,input_tokens:'many'}));
 assert.equal(checked.ok,false);
 assert.ok(!JSON.stringify(checked).includes(secret));
});

test('text longer than the limit or with control characters is refused',()=>{
 assert.equal(normalize(base({source_key:'x'.repeat(201)})).ok,false);
 assert.equal(normalize(base({supplier_account:'a\nb'})).ok,false);
 assert.equal(normalize(base({payer_dept_path_ids:['ok','']})).ok,false);
 assert.equal(normalize(base({payer_dept_path_ids:Array.from({length:33},()=>'d')})).ok,false);
});

test('money and usage must be whole non-negative numbers',()=>{
 assert.equal(normalize(base({cost_micros:1.5})).ok,false);
 assert.equal(normalize(base({cost_micros:-1})).ok,false);
 assert.equal(normalize(base({input_tokens:Number.NaN})).ok,false);
 assert.equal(normalize(base({finished_at:1})).ok,false);
});

test('result group, list columns and stored columns are consistent',()=>{
 for(const name of RESULT_GROUP)assert.ok(DATA_COLUMNS.includes(name),name);
 assert.deepEqual([...LIST_COLUMNS].sort(),['asker_dept_lead_chain','asker_dept_path_ids','asker_dept_path_names','payer_dept_lead_chain','payer_dept_path_ids','payer_dept_path_names']);
 assert.ok(!DATA_COLUMNS.includes('ref_source_key'));
});
