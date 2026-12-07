import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createEmbedder,cosine,DEFAULT_MODEL} from './kb-embedding.mjs';

const KEY='ark-test-key-0123456789';
const answer=(body,status=200)=>async()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const vector=[0.5,-0.25,1];

test('an embedder without a key is disabled and refuses to embed',async()=>{
 const embedder=createEmbedder({});
 assert.equal(embedder.enabled,false);
 await assert.rejects(embedder.embed('文字'),/not configured/);
 await assert.rejects(embedder.embedWithUsage('文字'),/not configured/);
});

test('one text goes out as a multimodal text input with the key, and the vector and the billed tokens come back',async()=>{
 const sent=[];
 const embedder=createEmbedder({apiKey:KEY,fetchImpl:async(url,init)=>{sent.push({url:String(url),init});return answer({data:{embedding:vector},usage:{prompt_tokens:7,total_tokens:9}})();}});
 assert.equal(embedder.model,DEFAULT_MODEL);
 assert.deepEqual(await embedder.embedWithUsage('短剧里的换梗'),{vector,tokens:9});
 assert.deepEqual(await embedder.embed('短剧里的换梗'),vector,'embed keeps answering the vector alone');
 assert.equal(sent.length,2);
 assert.equal(sent[0].init.headers.authorization,'Bearer '+KEY);
 assert.deepEqual(JSON.parse(sent[0].init.body),{model:DEFAULT_MODEL,input:[{type:'text',text:'短剧里的换梗'}]},'no dimensions unless asked for');
});

test('dimensions are sent when set, tokens fall back to the prompt count and are null when the provider gives none, and long text is cut',async()=>{
 const bodies=[];
 const usages=[{prompt_tokens:4},{total_tokens:12,prompt_tokens:3},undefined];
 const embedder=createEmbedder({apiKey:KEY,dimensions:1024,fetchImpl:async(url,init)=>{bodies.push(JSON.parse(init.body));return answer({data:{embedding:vector},...usages.length&&usages[0]!==undefined?{usage:usages.shift()}:(usages.shift(),{})})();}});
 assert.equal((await embedder.embedWithUsage('甲')).tokens,4);
 assert.equal((await embedder.embedWithUsage('乙')).tokens,12);
 assert.equal((await embedder.embedWithUsage('丙'.repeat(7000))).tokens,null);
 assert.equal(bodies.every(body=>body.dimensions===1024),true);
 assert.equal(bodies[2].input[0].text.length,6000);
});

test('a refusal names the status and never the key, a 4xx is not retried, a 5xx or 429 is retried once, and a bad vector is refused',async()=>{
 let calls=0;
 const refused=createEmbedder({apiKey:KEY,fetchImpl:async()=>{calls++;return answer({error:{message:`bad key ${KEY}`}},401)();}});
 await assert.rejects(refused.embed('x'),error=>error.status===401&&!error.message.includes(KEY)&&/\[REDACTED\]/.test(error.message));
 assert.equal(calls,1,'a 4xx will not change');
 calls=0;
 const flaky=createEmbedder({apiKey:KEY,fetchImpl:async()=>{calls++;return calls===1?answer({},503)():answer({data:{embedding:vector}})();}});
 assert.deepEqual(await flaky.embed('x'),vector);assert.equal(calls,2);
 calls=0;
 const busy=createEmbedder({apiKey:KEY,fetchImpl:async()=>{calls++;return answer({},429)();}});
 await assert.rejects(busy.embed('x'),error=>error.status===429);assert.equal(calls,2,'one retry, then the failure');
 for(const embedding of [[],['a'],[NaN],undefined,'1,2'])await assert.rejects(createEmbedder({apiKey:KEY,retries:0,fetchImpl:answer({data:{embedding}})}).embed('x'),/no usable embedding/);
 await assert.rejects(createEmbedder({apiKey:KEY}).embed('   '),/text is required/);
});

test('cosine is 1 for the same direction, 0 across lengths or for a zero vector',()=>{
 assert.ok(Math.abs(cosine([1,2,3],[2,4,6])-1)<1e-12);
 assert.equal(cosine([1,0],[0,1]),0);
 assert.equal(cosine([1,2],[1,2,3]),0);
 assert.equal(cosine([0,0],[1,1]),0);
});
