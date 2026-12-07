/**
 * The 考题 fingerprint vectors every checker is tested against: a made-up drama under exam, its original, and texts with
 * what each must hit. exam-guard.test.mjs builds this state, writes its fingerprint document with SALT and compares it
 * with fixtures/exam-guard.json; muse-account's knowledge-guard spec and cloud-muse's test_kb_guard.py check the cases in
 * that file against the same document. All content is made up.
 * @module
 */
import {addVersion,dramaKey} from '../scripts.mjs';
import {addExam,openExamAsRoot} from '../exams.mjs';

/** The fixed salt of the fixture document. */
export const SALT=Buffer.from('muse-exam-guard!','utf8');

/** The held drama's original, two episodes. */
export const ORIGINAL=['清晨的码头起了雾，林小满背着旧帆布包站在栈桥尽头，等那艘每月只来一次的渡轮。她手里攥着父亲留下的铜怀表，表盖内侧刻着一行小字：潮水退去的时候，回到灯塔下面。',
 '三年前父亲出海再没回来，镇上的人都说他早就沉在了暗礁里，只有她不信。渡轮的汽笛响了两声，雾里慢慢显出一个高大的影子，船头站着一个穿灰色风衣的男人，正低头看一张泛黄的海图。'];

const owner=now=>({scope:{role:'owner'},me:{id:'u0'},now});

/**
 * Fill a console state database: a 剧壳 original and a transcription with a 红果 id of the 考题 「星河尽头的约定」 (剧壳 0625,
 * also called 「约定」, too short to look for), a 学习 entry and an opened 考题 on other dramas, which the document leaves out.
 * @param {import('node:sqlite').DatabaseSync} state State database with every console schema.
 * @returns {{exam:number}} The held entry's id.
 */
export function seedVectors(state){
 addVersion(state,{scriptKey:'shell:0625',meta:{title:'星河尽头的约定',kind:'shell',status:'final',dramaKey:dramaKey('星河尽头的约定'),
  origin:{shellId:'0625',originalTitle:'星河尽头的约定',onlineTitle:'星河尽头的约定'}},
  episodes:ORIGINAL.map((content,index)=>({order:index+1,title:`第${index+1}集`,content})),submittedBy:'剧壳导入',submittedAt:1,source:'shell'});
 addVersion(state,{scriptKey:'folder:星河尽头的约定',meta:{title:'星河尽头的约定',kind:'transcribe',status:'final',workId:'hongguo:7400000000000000001'},
  episodes:[{order:1,title:'第1集',content:'雾里的码头，女孩等船。'}],submittedBy:'转写1',submittedAt:2,source:'folder'});
 addVersion(state,{scriptKey:'folder:海边的旧灯塔',meta:{title:'海边的旧灯塔',kind:'transcribe',status:'final'},
  episodes:[{order:1,title:'第1集',content:'灯塔的光一夜没灭。'}],submittedBy:'转写2',submittedAt:3,source:'folder'});
 addExam({state,...owner(10)},{category:'learn',hide:'script',names:'海边的旧灯塔'});
 const {entry:done}=addExam({state,...owner(11)},{category:'exam',hide:'script',names:'已经考完的剧'});
 openExamAsRoot(state,{id:done.id,actor:'exam-open',now:12});
 const {entry}=addExam({state,...owner(13)},{category:'exam',hide:'script',names:'星河尽头的约定\n约定',shells:'0625'});
 return {exam:entry.id};
}
