/** Read the dated selection lists without promoting them to verified books or making a reserve writable. */
import {createHash} from 'node:crypto';
import {constants, closeSync, fstatSync, openSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {adxDay} from './fanqie-date.mjs';
import {bands, bookObservation, fields, label, reject} from './fanqie-catalog-rules.mjs';

const invalid = () => { throw Error('Invalid Fanqie selection archive'); };
const accepted = ['bookId','title','author','kind','topic','tier','wordsDisplay','readersDisplay',
  'listed','adapting','picked','oldLive','finished','coverDigest'];

function safeRead(file, size) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > size || !info.size) invalid();
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

// The exported human-facing value is not an exact counter. Use its scale only when sorting.
function quantity(input, words) {
  if (input == null) return {exact:null,display:null,order:null};
  const raw = label(input, 28);
  const numeric = raw.replace(words ? /字$/u : /人$/u, '');
  if (!/^(?:\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,4})?万?$/u.test(numeric)) invalid();
  const approximate = numeric.endsWith('万');
  const amount = Number(numeric.replace(/[,万]/gu, '')) * (approximate ? 10000 : 1);
  if (!Number.isSafeInteger(Math.round(amount)) || Math.abs(amount-Math.round(amount))>1e-6 || (words && amount<1)) invalid();
  return {exact:approximate?null:amount,display:raw,order:Math.round(amount)};
}

function row(raw, edition) {
  fields(raw, accepted);
  const {wordsDisplay,readersDisplay,coverDigest,...metadata} = raw;
  const words=quantity(wordsDisplay,true), readers=quantity(readersDisplay,false);
  const oldLive=metadata.kind==='oldLive'||metadata.oldLive===true;
  const book=bookObservation({...metadata,kind:metadata.kind==='oldLive'?'main':metadata.kind??'reference',
    oldLive,source:edition.sourceLabel,checkedAt:0,words:words.exact,readers:readers.exact,verified:false}, true);
  if (coverDigest!=null && (typeof coverDigest!=='string'||!/^[a-f0-9]{64}$/u.test(coverDigest))) invalid();
  const derived=bands({...book,readers:readers.order,words:words.order});
  if (words.exact==null) {
    derived.previewGap=null;
    if (book.kind==='short') derived.length='short';
    else if (book.kind==='main'||book.kind==='preview') derived.length='long';
  }
  return {...book,...derived,checkedAt:null,sourceDate:edition.sourceDate,snapshotBatch:edition.batch,historical:true,
    historicalCover:Boolean(coverDigest),eligible:false,hasPair:false,pairs:[],candidates:[],
    readersApproximate:readers.exact==null&&readers.display!=null,readersDisplay:readers.display,
    wordsApproximate:words.exact==null&&words.display!=null,wordsDisplay:words.display,
    readerEstimate:readers.exact==null?readers.order:null,firstBatch:edition.batch,
    url:'https://fanqienovel.com/page/'+book.bookId};
}

/**
 * Read once at startup. The dated editions have an identity namespace separate from live batches.
 * @param {string|null} file Optional server-owned JSON file. Images are addressed only by their hash.
 * @returns {object|null} Immutable-in-use book snapshots, oldest first, and the local cover reader.
 */
export function loadFanqieHistory(file) {
  if (!file) return null;
  const input=JSON.parse(safeRead(file,16*1024*1024));
  fields(input,['version','editions']);
  if(input.version!==1||!Array.isArray(input.editions)||!input.editions.length||input.editions.length>120)invalid();
  const keys=new Set(),covers=new Map(),editions=[];
  for(const item of input.editions){
    fields(item,['batch','sourceDate','sourceLabel','books']);
    const {batch,sourceDate,sourceLabel}=item;
    if(typeof batch!=='string'||!/^history-[a-z0-9-]{1,64}$/.test(batch)||keys.has(batch)||!adxDay(sourceDate)
       ||sourceDate<(editions.at(-1)?.sourceDate??'')||!Array.isArray(item.books)||item.books.length>5000)invalid();
    keys.add(batch);
    const edition={batch,sourceDate,sourceLabel:label(sourceLabel,60),books:new Map()};
    for(const raw of item.books){
      const book=row(raw,edition);
      if(edition.books.has(book.bookId))invalid();
      edition.books.set(book.bookId,book);
      if(raw.coverDigest)covers.set(book.bookId,raw.coverDigest);
    }
    editions.push(edition);
  }
  function cover(bookId){
    const digest=covers.get(bookId);
    if(!digest)return null;
    const data=safeRead(join(dirname(file),'covers',digest+'.jpg'),512*1024);
    if(data.length<4||data.readUInt16BE(0)!==0xffd8||data.readUInt16BE(data.length-2)!==0xffd9||
      createHash('sha256').update(data).digest('hex')!==digest)invalid();
    return data;
  }
  return {editions,keys,cover};
}

/**
 * Reapply the viewer's restrictions before counts, filtering, pagination and exact lookups.
 * @param {object} ctx Signed-in console context.
 * @param {object[]} live All current rows, including exclusions, before visibility filtering.
 * @param {object} options Selected batch and optional exact ID.
 * @returns {object} Historical portion of the list and the selected book's dated observations.
 */
export function archivedSelections(ctx,live,{requested,bookId}) {
  const archive=ctx.config?.fanqieHistory;
  if(!archive)return {books:[],batches:[],history:[],selected:false};
  const held=new Set(live.filter(b=>ctx.fanqieVisible&&!ctx.fanqieVisible(b)).map(b=>b.bookId));
  const occupied=new Set(live.map(b=>b.bookId));
  const latest=new Map(),first=new Map(),batches=[],history=[];
  let snapshot;
  for(const {batch,sourceLabel,sourceDate,books} of archive.editions) {
    const rows=[];
    for(const book of books.values()){
      if(held.has(book.bookId)||(ctx.fanqieVisible&&!ctx.fanqieVisible(book)))continue;
      if(book.bookId===bookId)history.push({batch,at:null,book});
      const listed=book.kind!=='reference';
      if(listed&&!first.has(book.bookId))first.set(book.bookId,batch);
      const entry={...book,firstBatch:first.get(book.bookId)??null};
      if(listed||!first.has(book.bookId))latest.set(book.bookId,entry);
      rows.push(entry);
    }
    if(batch===requested)snapshot=rows;
    const admitted=rows.filter(b=>b.kind!=='reference');
    if(admitted.length)batches.push({batch,sourceDate,label:sourceLabel,historical:true,status:'complete',
      count:admitted.filter(b=>b.firstBatch===batch&&!occupied.has(b.bookId)).length,size:admitted.length});
  }
  if(requested?.startsWith('history-')&&!archive.keys.has(requested))reject('invalid_batch','请核对历史书单日期。');
  return {books:snapshot??[...latest.values()].filter(b=>!occupied.has(b.bookId)),batches:batches.reverse(),
    history:history.reverse(),selected:Boolean(snapshot)};
}
