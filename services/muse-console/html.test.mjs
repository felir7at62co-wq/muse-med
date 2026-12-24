/** Formatting and link rules shared by the console's server-rendered pages. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {compactCount,pageQuery,truthyQuery} from './html.mjs';
import {dot} from './pages/data.mjs';

test('board and reserve counts distinguish missing observations and keep unit precision',()=>{
 const counts=[null,undefined,0,12.7,9999,10000,12600,9999000,10001000,100000000,123456789];
 assert.deepEqual(counts.map(compactCount),['—','—','0','13','9,999','1万','1.3万','999.9万','1,000万','1.0亿','1.2亿']);
});

test('board and reserve links retain zero and false while connector and script links omit them',()=>{
 const empty={cursor:null,date:undefined,filter:''};
 const values={...empty,page:0,open:false,q:'a +&',id:'0',active:true};
 assert.equal(pageQuery(values),'?page=0&open=false&q=a+%2B%26&id=0&active=true');
 assert.equal(truthyQuery(values),'?q=a+%2B%26&id=0&active=true');
 assert.equal(pageQuery(empty),'');
 assert.equal(truthyQuery({page:0,open:false}),'');
});

test('progress escapes both the status class and the displayed label',()=>{
 assert.equal(dot('a"b','<x>&'),'<span class="sd a&quot;b"><i></i>&lt;x&gt;&amp;</span>');
});
