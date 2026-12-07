/**
 * The knowledge pages of the 公司图 sample the owner approved on 12-04, for console tests: 45 made-up pages in folders
 * with READMEs. 40 are for everyone, 编导一组 is for leads in 一组, 运营一组 for leads in 二组, 第 49 周花钱 for
 * administrators and 主人的备忘 for the owner alone, so the fixture organization's member, lead, administrator and owner
 * read 41, 42, 44 and 45 of them. Every page links its folder's README (or the top README) and the pages it names, so
 * every page a viewer may read is drawn. Pages about a drama, a group or a person also name it in their frontmatter, as
 * the knowledge README tells the Bots to, so the graph joins them to the fixture organization's records: 样例剧 A and
 * 样例剧 B in the script library, the group 组长乙组 and the people 组长乙, 丙 (by account id u3), 丁 and 主人. Only pages that
 * already state a narrower privacy name people, because a page naming people without one is for leads. Each page names
 * its `author` as in the sample, except 剧本助手的规矩, whose author is read from its folder Bot/剧本助手/.
 * @module
 */
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,posix} from 'node:path';

// [key, path, title, privacy, departments, updated, summary, links]; all content is made up.
const ROWS=[
 ['root','README.md','知识库','company','','2026-11-20','云上 Bot 一边干活，一边把弄懂的东西写在这里，连到公司的记录上。','scene open3 dramaA goals'],
 ['tr','转写/README.md','转写','company','','2026-11-20','怎么把成片转成剧本，转得更准更快：ASR、逐帧、场次、口径。',''],
 ['s2f','剧本到成片/README.md','剧本到成片','company','','2026-11-20','剧本里什么写法，拍成片以后效果好或不好。',''],
 ['aud','观众反应/README.md','观众反应','company','','2026-11-20','数据、弹幕、评论说明了什么。',''],
 ['swap','换梗与市场/README.md','换梗与市场','company','','2026-11-20','改编换梗的规律。',''],
 ['mkt','选剧与市场/README.md','选剧与市场','company','','2026-11-20','选题、题材、榜单上学到的。',''],
 ['prod','制作/README.md','制作','company','','2026-11-20','分镜、镜头、成片节奏，什么拍法有效。',''],
 ['dr','剧目/README.md','剧目','company','','2026-11-20','一部剧一页：每集要点、改了什么、走到哪了。',''],
 ['grp','小组/README.md','小组','company','','2026-11-20','一组一页：怎么分工、擅长什么题材、常用哪些 Bot。',''],
 ['sch','排期/README.md','排期','company','','2026-11-20','一次开剧到验收的复盘：卡在哪、为什么逾期。',''],
 ['bot','Bot/README.md','Bot','company','','2026-11-20','每个 Bot 自己的地方：职责、规矩、决定、复盘。',''],
 ['co','公司/README.md','公司','company','','2026-11-20','目标、分工、排期、花钱和结果、周报。',''],
 ['roles','公司/分工.md','分工','company','','2026-11-25','谁管哪一段：小组和 Bot 各自接什么活。','grp bot'],
 ['office','换梗与市场/重生复仇换成职场背景.md','重生复仇换成职场背景','company','','2026-11-26','把古装重生复仇搬到职场，冲突点不变，拍摄成本低一半。','wk48 dramaC'],
 ['dramaC','剧目/样例剧 C.md','样例剧 C','company','','2026-11-26','职场背景的重生复仇，60 集，正在写第 2 版。','office'],
 ['botMk','Bot/选剧 Bot/规矩.md','选剧 Bot 的规矩','company','','2026-11-26','选剧 Bot 自己定的做法：只看上架两周内的榜单。','wk49'],
 ['slow','观众反应/差评多在节奏拖.md','差评多半说节奏拖','company','','2026-11-27','差评里一半以上说节奏拖，集中在交代背景的段落。','cut dramaB'],
 ['wk48','选剧与市场/题材周报-2026-48.md','题材周报 2026 第 48 周','company','','2026-11-27','身份反转还在涨；职场题材开始冒头。','office'],
 ['week48','公司/周报/2026-48.md','周报 2026 第 48 周','company','','2026-11-27','目标完成一成；下周把场次对上率做到八成。','goals wk48'],
 ['vo','转写/口播和画外音分开记.md','口播和画外音分开记','company','','2026-11-28','画外音单独成行并标出来，改编时不会被当成台词。','scene botTr'],
 ['dramaB','剧目/样例剧 B.md','样例剧 B','company','','2026-11-28','逆袭题材 70 集；删掉解释性对白以后节奏明显好了。','cut slow close'],
 ['hook','剧本到成片/一集一个钩子.md','一集一个钩子，钩子放在最后十秒','company','','2026-11-29','每集最后十秒留一个没说完的冲突，下一集开头接上。','open3 peak'],
 ['close','制作/竖屏特写占七成.md','竖屏特写占七成','company','','2026-11-29','完播好的集里，人物特写镜头约占七成。','hook dramaB'],
 ['frame','转写/逐帧只补对白缺口.md','逐帧只补对白的缺口','company','','2026-11-30','逐帧贵，只拿来补 ASR 漏掉的对白，不全片跑。','scene vo'],
 ['cut','剧本到成片/删戏先删解释性对白.md','删戏先删解释性对白','company','','2026-12-01','要压时长时先删交代背景的对白，冲突戏一场不动。','dramaB slow'],
 ['schB','排期/样例剧 B 开剧到验收.md','样例剧 B：开剧到验收','company','','2026-12-01','卡在第 30 集的返工，晚了两天；返工原因记在剧目页。','dramaB close'],
 ['peak','观众反应/弹幕高峰在反转后十秒.md','弹幕高峰在反转后十秒','company','','2026-12-02','身份反转那一场之后十秒，弹幕最多。','rev3 dramaA'],
 ['rev3','换梗与市场/身份反转放在第 3 集前后.md','身份反转放在第 3 集前后','company','','2026-12-02','把原剧第 8 集的身份反转提前到第 3 集前后，前 5 集留得住人。','dramaA wk49'],
 ['team1','小组/编导一组.md','编导一组','leads','一组','2026-12-02','编导一组怎么分工、擅长什么题材、常用哪些 Bot。','wk49 botSc'],
 ['team2','小组/运营一组.md','运营一组','leads','二组','2026-12-02','运营一组怎么分工、盯哪些平台。','slow wk49'],
 ['decScene','Bot/视频转写主编/决定/2026-12-02-场次先按转场切.md','决定：场次先按转场切','company','','2026-12-02','场次先按画面转场切，再用对白校正；12-09 回看对上率。','scene goals'],
 ['scene','转写/场次切分先看转场.md','场次切分先看转场，再看对白','company','','2026-12-03','只靠对白停顿切，会把一场里的长沉默切成两场。','dramaA botTr'],
 ['botTr','Bot/视频转写主编/规矩.md','视频转写主编的规矩','company','','2026-12-03','视频转写主编自己定的做法，一条一行。','scene'],
 ['retroB','Bot/剧本助手/复盘/2026-12-03-样例剧 B 删戏.md','复盘：样例剧 B 删戏','company','','2026-12-03','删了 9 分钟解释性对白，完播没掉。','cut dramaB'],
 ['open3','剧本到成片/开场三秒先给冲突.md','开场三秒先给冲突','company','','2026-12-04','前三秒就出现冲突台词的集，完播好过先交代背景的集。','botSc decOpen rev3'],
 ['wk49','选剧与市场/题材周报-2026-49.md','题材周报 2026 第 49 周','company','','2026-12-04','身份反转和重生复仇在涨，萌宝在退；候选里优先前两类。','rev3 spend49'],
 ['dramaA','剧目/样例剧 A.md','样例剧 A','company','','2026-12-04','80 集短剧；改编版把身份反转提到第 3 集。','rev3 decOpen scene'],
 ['botSc','Bot/剧本助手/规矩.md','剧本助手的规矩','company','','2026-12-04','剧本助手自己定的做法，一条一行；停用的不删。','open3'],
 ['decOpen','Bot/剧本助手/决定/2026-12-04-开场改成冲突先行.md','决定：样例剧 A 开场改成冲突先行','company','','2026-12-04','前 12 集第一句都改成冲突台词，12-11 回看完播。','dramaA open3 goals'],
 ['goals','公司/目标.md','公司目标','company','','2026-12-04','一条目标一节：谁写的、凭什么、怎么量、状态。','dramaA scene'],
 ['plan50','公司/排期/2026-50.md','第 50 周排期','company','','2026-12-04','样例剧 A 出片，样例剧 B 验收。','dramaA dramaB'],
 ['spend49','公司/花钱/2026-49.md','第 49 周花钱','admins','','2026-12-04','钱只链不抄：大头在生成视频，明细见用量页。','dramaA'],
 ['week49','公司/周报/2026-49.md','周报 2026 第 49 周','company','','2026-12-04','目标完成两成；做对的大决定 1 条。','goals botTr decOpen'],
 ['memo','主人库/备忘.md','主人的备忘','owner','','2026-12-04','只有主人看得到；这里的东西不转写进全员能看的页。','dramaA goals'],
 ['n1','观众反应/冲突开场的集完播更高.md','冲突开场的集，完播更高','company','','2026-12-04','样例剧 A 改过开场的 12 集完播更高；12-11 回看日再确认。','open3 decOpen dramaA'],
];

// The records some pages name in their frontmatter (knowledge-pages.mjs REF_FIELDS), by page key.
const A='样例剧 A',B='样例剧 B',GROUP='组长乙组';
const REFS={
 dramaA:{dramas:[A]},decOpen:{dramas:[A]},rev3:{dramas:[A]},peak:{dramas:[A]},n1:{dramas:[A]},
 dramaB:{dramas:[B]},slow:{dramas:[B]},cut:{dramas:[B]},retroB:{dramas:[B]},
 schB:{dramas:[B],groups:[GROUP]},plan50:{dramas:[A,B],groups:[GROUP]},roles:{groups:[GROUP]},
 team1:{groups:[GROUP],people:['组长乙','u3']},team2:{people:['丁']},memo:{people:['主人']},
};

// Who wrote each page, by key, as in the sample; botSc is left to its folder.
const BY={技术管理:'root tr s2f aud swap mkt prod dr grp sch bot co team1 team2 spend49',主理人Muse:'roles week48 schB plan50 week49',
 选剧Bot:'office dramaC botMk wk48 wk49',观众反应Bot:'slow peak n1',视频转写主编:'vo close frame decScene scene botTr goals',
 剧本助手:'dramaB hook cut rev3 retroB open3 dramaA decOpen',主人:'memo'};
const NAMES={主理人Muse:'主理人 Muse',选剧Bot:'选剧 Bot',观众反应Bot:'观众反应 Bot'};
const AUTHORS=new Map(Object.entries(BY).flatMap(([name,keys])=>keys.split(' ').map(key=>[key,NAMES[name]??name])));

/**
 * The sample's pages, each with its key, path in the source, title, privacy, departments, update date, summary, the keys it
 * links, the records its frontmatter names (`refs`, field → values) and its frontmatter `author` (null when not written).
 */
export const SAMPLE_PAGES=Object.freeze(ROWS.map(([key,path,title,privacy,departments,updated,summary,links])=>Object.freeze({key,path,title,privacy,departments:departments?departments.split(' '):[],updated,summary,links:links?links.split(' '):[],refs:REFS[key]??{},author:AUTHORS.get(key)??null})));

const byKey=new Map(SAMPLE_PAGES.map(page=>[page.key,page]));
const folderIndex=new Map(SAMPLE_PAGES.filter(page=>posix.basename(page.path)==='README.md').map(page=>[posix.dirname(page.path),page.key]));
// The README a page sits under: its own folder's for a page, the folder above for a README; the top README for the rest.
function parentOf(page){
 if(page.key==='root')return null;
 let dir=posix.dirname(page.path);if(posix.basename(page.path)==='README.md')dir=posix.dirname(dir);
 for(;;){const key=folderIndex.get(dir);if(key&&key!==page.key)return key;if(dir==='.')return 'root';dir=posix.dirname(dir);}
}
const linkTo=(from,key)=>{const to=byKey.get(key);return '['+to.title+']('+posix.relative(posix.dirname(from.path),to.path).split('/').map(part=>part==='..'?part:encodeURIComponent(part)).join('/')+')';};

/**
 * Write the sample's pages as markdown under `root`, the folder a knowledge source reads.
 * @param {string} root Source folder.
 * @param {{only?:(page:object)=>boolean}} [options] Which pages to write (default all).
 * @returns {Map<string,string>} Each written page's key → its path in the source.
 */
export function writeSamplePages(root,{only=()=>true}={}){
 const written=new Map();
 for(const page of SAMPLE_PAGES.filter(only)){
  const parent=parentOf(page),front=['---','title: '+page.title,'updated: '+page.updated,...page.author?['author: '+page.author]:[],...page.privacy!=='company'?['privacy: '+page.privacy]:[],...page.departments.length?['departments: ['+page.departments.join(', ')+']']:[],
   ...Object.entries(page.refs).map(([field,values])=>field+': ['+values.join(', ')+']'),'---'];
  const body=[page.summary,...page.links.length?['连到：'+page.links.map(key=>linkTo(page,key)).join('、')]:[],...parent?['在 '+linkTo(page,parent)+' 里。']:[]];
  const file=join(root,...page.path.split('/'));
  mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,front.join('\n')+'\n'+body.join('\n\n')+'\n');
  written.set(page.key,page.path);
 }
 return written;
}
