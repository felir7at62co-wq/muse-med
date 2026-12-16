/** Deployment-owned book metadata and separately identified adaptations. No remote lookup or SDK. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {novelBook} from './novel-verify.mjs';

const invalid=()=>{throw new TypeError('授权书目或剧书关联无效，请核对版本、来源、书号和剧号。');};
const object=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>fields.includes(key));
const identifier=id=>typeof id==='string'&&/^\d{1,30}$/u.test(id);
const keyOf=(source,id)=>source+':'+id;
const cleanTitle=value=>typeof value==='string'&&value.trim()&&value.length<=512&&!/[\p{Cc}\p{Cs}]/u.test(value);

function relation(row,books){
 const {verified}=row??{};
 const detail=row?.series!==undefined;
 if(detail?!object(row,['series','verified'])||!object(row.series,['id','title','related_novel_book_id','novel'])
           :!object(row,['series_id_str','series_title','related_novel_book_id','novel','verified']))invalid();
 const source=detail?row.series:row;
 const seriesId=detail?source.id:source.series_id_str,seriesTitle=detail?source.title:source.series_title;
 if(!identifier(seriesId)||seriesTitle!==undefined&&!cleanTitle(seriesTitle))invalid();
 const {related_novel_book_id:relatedId,novel}=source;
 if(relatedId!==undefined&&!identifier(relatedId)||novel!==undefined&&(!object(novel,['book_id','title'])
    ||!identifier(novel.book_id)||!cleanTitle(novel.title))||!relatedId&&!novel)invalid();
 const reported={seriesId,...seriesTitle?{seriesTitle}:{},...relatedId?{relatedId}:{},...novel?{detailId:novel.book_id,title:novel.title}:{}};
 if(relatedId&&novel&&relatedId!==novel.book_id)return {...reported,status:'conflict'};
 if(!verified)return {...reported,status:'pending'};
 if(!object(verified,['source','bookId'])||typeof verified.bookId!=='string'||typeof verified.source!=='string')invalid();
 const book=books.get(keyOf(verified.source,verified.bookId));
 if(!book)invalid();
 if((relatedId??novel.book_id)!==book.bookId||novel&&![book.title,book.originalTitle].includes(novel.title))return {...reported,status:'conflict'};
 return {...reported,status:'verified',bookId:book.bookId,source:book.source};
}

/** Validate an authorized metadata export. A drama title is never used to infer authorship or a book ID.
 * @param {object} value Reviewed version-one export.
 * @param {object[]} [approved] Metadata from the licensed edition loader, never supplied by a tool.
 * @returns {object} Distinct platform book records and exact series links.
 */
export function novelIndex(value,approved=[]){
 if(!object(value,['version','books','hongguo'])||value.version!==1||!Array.isArray(value.books)||value.books.length>100000
   ||value.hongguo!==undefined&&(!Array.isArray(value.hongguo)||value.hongguo.length>100000))invalid();
 const books=new Map(),links=new Map();
 for(const row of value.books){
  if(!object(row,['source','bookId','title','author','originalTitle','chapterCount'])||!['fanqie','qimao'].includes(row.source))invalid();
  const book=novelBook({...row,chapterCount:row.chapterCount??null},row.source),key=keyOf(row.source,row.bookId);
  if(!book||books.has(key)||!cleanTitle(book.author))invalid();
  books.set(key,book);
 }
 for(const row of approved){
  const book=novelBook(row,'fanqie');
  if(!book||!cleanTitle(book.author)||book.edition!=='approved'||!book.chapterCount)invalid();
  const key=keyOf(book.source,book.bookId),entry=books.get(key);
  if(entry&&(entry.author!==book.author||![entry.title,entry.originalTitle].includes(book.title)))invalid();
  books.set(key,{...book,originalTitle:entry?.title===book.title?entry.originalTitle:entry?.title??null});
 }
 for(const row of value.hongguo??[]){
  const entry=relation(row,books);
  if(links.has(entry.seriesId))invalid();
  links.set(entry.seriesId,entry);
 }
 return {books:[...books.values()],links,lookup:(source,id)=>books.get(keyOf(source,id))};
}

/** Refuse symlinks, writable shared files, malformed UTF-8 and oversize imports before listening.
 * @param {string} path Absolute, trusted deployment path.
 * @param {object[]} [approved] Independently validated edition headers.
 * @returns {Promise<object|null>} Validated metadata, or no index when unconfigured.
 */
export async function readNovelIndex(path,approved=[]){
 if(!path)return approved.length?novelIndex({version:1,books:[]},approved):null;
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||(stat.mode&0o022)!==0||stat.size>16*1024*1024)invalid();
  const raw=await file.readFile();
  if(raw.length!==stat.size)invalid();
  return novelIndex(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),approved);
 }catch(error){void error;invalid();}
 finally{await file.close();}
}
