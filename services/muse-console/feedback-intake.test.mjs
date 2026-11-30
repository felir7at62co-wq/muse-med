import test from 'node:test';
import assert from 'node:assert/strict';
import {maskSecrets,fileKind,composeFeedback,maskedNote,fromMuse,museSelfCheck,teamReflection,MASK,MAX_FILE_BYTES} from './feedback-intake.mjs';

const b64=text=>Buffer.from(text).toString('base64');
const PNG=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]);
const draft='a1b2c3d4e5f6a7b8c9d0e1f2';

test('secret-looking values are masked and the words around them stay',()=>{
 const log=[
  'POST /v1/chat Authorization: Bearer abcdefghijklmnop1234',
  'cookie: __Host-muse=s3cr3tvalue; theme=dark',
  'config {"api_key":"sk-abcdefghijklmnopqrstuv","model":"deepseek-v4.1-flash"}',
  'url https://muse.tos-cn-beijing.volces.com/a.mp4?X-Tos-Signature=deadbeefcafe&X-Tos-Expires=3600',
  'login password=hunter2 user=ylk',
  'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.c2lnbmF0dXJlLXBhcnQ',
  '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----',
 ].join('\n');
 const {text,count}=maskSecrets(log);
 for(const secret of ['abcdefghijklmnop1234','s3cr3tvalue','sk-abcdefghijklmnopqrstuv','deadbeefcafe','hunter2','c2lnbmF0dXJlLXBhcnQ','MIIEow'])assert.ok(!text.includes(secret),secret);
 assert.ok(count>=7);
 assert.match(text,/^POST \/v1\/chat Authorization: Bearer \[已打码\]$/m);
 assert.match(text,/"model":"deepseek-v4.1-flash"/);
 assert.match(text,/X-Tos-Expires=3600/);
 assert.match(text,/user=ylk/);
 // Masking again finds nothing new.
 assert.equal(maskSecrets(text).count,0);
});

test('token counts, numbers and placeholders are not masked',()=>{
 const log='input_tokens=500000 output_tokens: 1200 max_tokens=8192\ntoken: 1234\nsession_id: null\nusage {"cache_read_tokens":120000}';
 assert.deepEqual(maskSecrets(log),{text:log,count:0});
});

test('attachments are images, videos or UTF-8 text by their bytes',()=>{
 assert.equal(fileKind(PNG),'image');
 assert.equal(fileKind(Buffer.from([255,216,255,224])),'image');
 assert.equal(fileKind(Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(8)])),'video');
 assert.equal(fileKind(Buffer.from([0x1a,0x45,0xdf,0xa3,1,2])),'video');
 assert.equal(fileKind(Buffer.from('2026-11-30 错误 timeout\n')),'text');
 assert.equal(fileKind(Buffer.from([0x50,0x4b,3,4,0,0])),null,'a zip is refused');
 assert.equal(fileKind(Buffer.from([0xc3,0x28])),null,'bytes that are not UTF-8 are refused');
});

test('a typed entry becomes a gateway request with a title, the masked text and a note of what was masked',()=>{
 const {request,masked}=composeFeedback({text:'  导出剪映草稿时卡住\r\n日志里有 token=abcd1234efgh5678\n',category:'bug',requestId:draft,
  files:[{name:'shot.png',data:PNG.toString('base64')},{name:'muse/main.log',data:b64('ok\nAuthorization: Bearer zzzzzzzzzzzzzzzz\n')}]});
 assert.equal(masked,2);
 assert.equal(request.title,'导出剪映草稿时卡住');
 assert.equal(request.category,'bug');
 assert.equal(request.requestId,'console-'+draft);
 assert.equal(request.body,'导出剪映草稿时卡住\n日志里有 token='+MASK+'\n\n〔已打码〕正文 1 处 · muse_main.log 1 处');
 assert.equal(request.attachments[0].data,PNG.toString('base64'),'an image is sent as it came');
 assert.equal(Buffer.from(request.attachments[1].data,'base64').toString(),'ok\nAuthorization: '+MASK+'\n');
 assert.equal(request.attachments[1].name,'muse_main.log');
 assert.equal(maskedNote(request),'正文 1 处 · muse_main.log 1 处');
 const plain=composeFeedback({text:'x'.repeat(50),category:'suggestion',requestId:draft,files:[]});
 assert.equal(plain.request.title,'x'.repeat(40)+'…');
 assert.equal(plain.masked,0);
 assert.equal(maskedNote(plain.request),null);
});

test('a send without text, with too many or wrong files, or without a draft id is refused by code',()=>{
 const base={text:'有个问题',category:'bug',requestId:draft,files:[]};
 const code=change=>{try{composeFeedback({...base,...change});return null;}catch(error){assert.equal(error.status,400);return error.code;}};
 assert.equal(code({text:'   '}),'feedback_text');
 assert.equal(code({text:'x'.repeat(7601)}),'feedback_text');
 assert.equal(code({category:'praise'}),'feedback_category');
 assert.equal(code({requestId:'short'}),'feedback_id');
 assert.equal(code({files:Array(4).fill({name:'a.txt',data:b64('a')})}),'feedback_files');
 assert.equal(code({files:[{name:'a.txt',data:'not base64!'}]}),'feedback_files');
 assert.equal(code({files:[{name:'big.log',data:Buffer.alloc(MAX_FILE_BYTES+1,97).toString('base64')}]}),'feedback_file_size');
 assert.equal(code({files:[{name:'a.zip',data:Buffer.from([0x50,0x4b,3,4,0,0]).toString('base64')}]}),'feedback_file_type');
 assert.equal(code({}),null);
});

test('entries Muse wrote itself are told apart from people\'s',()=>{
 const tool={body:'Source: Muse Desktop\nTarget: session\nSession: s1\n\nProduct version: 0.4.2\nBuild version: 1\n\nCategory: bug\nFeedback:\n坏了',requestId:'bug-export-1'};
 assert.equal(fromMuse(tool),true);
 assert.equal(fromMuse({...tool,requestId:'ds-bot-start-m3x9'}),false,'the start-failure log a person sends');
 assert.equal(fromMuse({body:'Source: Muse Desktop\nTarget: message\nSession: s1\n\nMessage: m1\nRating: negative\n\nCategory: bug\nFeedback:\n不对'}),false,'the desktop feedback dialog');
 assert.equal(fromMuse({body:'网页上写的',requestId:'0123456789abcdef0123456789abcdef'}),false,'the gateway page');
 assert.equal(fromMuse({body:'管理台写的',requestId:'console-'+draft}),false);
});

test('an idle self-check is told by its Origin line, the team reflection by its title',()=>{
 assert.equal(museSelfCheck({body:'Source: Muse Desktop\nOrigin: Muse automatic idle review\nCategory: bug'}),true);
 assert.equal(museSelfCheck({body:'正文里提到 Origin: Muse automatic idle review 这几个字'}),false,'only as a line of its own');
 assert.equal(museSelfCheck({title:'自查：队列卡住',requestId:'selfcheck-1'}),false);
 assert.equal(teamReflection({title:'改编团队自省 · 11-30'}),true);
 assert.equal(teamReflection({title:'关于改编团队自省'}),false);
});
