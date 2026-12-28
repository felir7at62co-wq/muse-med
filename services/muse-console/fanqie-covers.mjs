/** Private, versioned cover grants for the already-filtered web projection. No image network access. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {reject} from './fanqie-catalog-rules.mjs';

const digest = text => createHash('sha256').update(text).digest('hex').slice(0,24);
const bookId = value => typeof value==='string' && /^\d{19}$/.test(value);
const dramaId = value => typeof value==='string' && /^\d{18,20}$/.test(value);
const clean = s => typeof s==='string' ? s.normalize('NFKC').trim() : '';
const valid = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
const unavailable = () => reject('permission_changed','书单或访问权限已更新。',403);

function jpeg(pic) {
  if (typeof pic!=='string' || pic.length>131095) return false;
  const match=valid.exec(pic);
  if (!match) return false;
  const buf=Buffer.from(match[1],'base64');
  return buf.length>=5 && buf[0]===255 && buf[1]===216 && buf[2]===255 &&
    buf.at(-2)===255 && buf.at(-1)===217 && buf.toString('base64')===match[1];
}

// A release can omit supplementary artwork. A malformed file must not enable guessed associations.
function loadFacts() {
  let bytes;
  try { bytes=readFileSync(new URL('./fanqie-reference/cover-facts.json',import.meta.url)); }
  catch (error) { if (error.code==='ENOENT') return {books:[],dramas:[],version:'base'}; throw error; }
  const data=JSON.parse(bytes);
  if (data?.version!==1 || !Array.isArray(data.books) || !Array.isArray(data.dramas)) {
    throw Error('Invalid Fanqie cover manifest');
  }
  return {books:data.books,dramas:data.dramas,version:digest(bytes)};
}
const extra=loadFacts();
/** Include the installed cover manifest in the immutable reference version. */
export const artworkVersion=extra.version;
const indexes=new WeakMap();

// Index only original book and exact parent/drama pairs, never an alias by itself. A picture
// shared between unrelated identities or a drama claimed by two books is not evidence for either.
function artwork(archive) {
  if (indexes.has(archive)) return indexes.get(archive);
  const books=new Map(),dramas=new Map(),owners=new Map(),photos=new Map();
  function put(map,key,record) {
    if (!bookId(record.bookId) || !clean(record.title) || !jpeg(record.pic)) return;
    const hash=digest(record.pic), identity=(map===books?'b':'d')+key;
    const prior=map.get(key);
    if (map.has(key) && (!prior || prior.hash!==hash || prior.bookId!==record.bookId ||
        clean(prior.title)!==clean(record.title) || clean(prior.author)!==clean(record.author))) {
      map.set(key,null);
    } else map.set(key,{...record,hash,identity});
    photos.set(hash,photos.has(hash)&&photos.get(hash)!==identity?null:identity);
  }
  function drama(row) {
    if (!dramaId(row.dramaId) || !bookId(row.bookId) || row.bookId===row.dramaId) return;
    const prior=owners.get(row.dramaId);
    owners.set(row.dramaId,prior===undefined||prior===row.bookId?row.bookId:null);
    put(dramas,row.dramaId,row);
  }
  for (const b of [...archive.shelf,...archive.pairs]) {
    put(books,b.key,{bookId:b.key,title:b.title,author:b.author,pic:b.pic});
    for (const d of b.dr??[]) drama({bookId:b.key,dramaId:d.id,title:d.name,pic:d.pic});
  }
  for (const row of extra.books) put(books,row.bookId,row);
  for (const row of extra.dramas) drama(row);
  for (const [id,row] of books) if (!row || photos.get(row.hash)!==row.identity) books.delete(id);
  for (const [id,row] of dramas) if (!row || photos.get(row.hash)!==row.identity || owners.get(id)!==row.bookId) dramas.delete(id);
  const index={books,dramas};
  indexes.set(archive,index);
  return index;
}

function matches(row,record) {
  return record && !row.historicalOnly && clean(row.title)===clean(record.title) &&
    !(clean(row.author) && clean(record.author) && clean(row.author)!==clean(record.author));
}

/**
 * Resolve an exact verified book thumbnail for the legacy selection and reserve screens.
 * @param {object} ctx Filtered console view.
 * @param {object} book Already selected book with its current title and author.
 * @returns {string|null} JPEG payload or no image when unverified.
 */
export function storedBookImage(ctx,book) {
  if (!ctx.fanqieArchive || !book || book.historical || !ctx.fanqieVisible(book)) return null;
  const record=artwork(ctx.fanqieArchive).books.get(book.bookId);
  return matches(book,record) && ctx.fanqieVisible(record) ? record.pic.slice(23) : null;
}

/**
 * Resolve an already-filtered drama under the exact registered original on the legacy reserve.
 * @param {object} ctx Current viewer and exclusions.
 * @param {object} book Authorised original.
 * @param {object} drama Visible current edition.
 * @returns {string|null} Verified JPEG payload, never the book jacket.
 */
export function storedDramaImage(ctx,book,drama) {
  if (!ctx.fanqieArchive || !book || book.historical || book.historicalOnly || !ctx.fanqieVisible(book) ||
      !drama || drama.bookId!==book.bookId || !ctx.fanqieVisible(drama)) return null;
  const record=artwork(ctx.fanqieArchive).dramas.get(drama.dramaId);
  return record?.bookId===book.bookId && matches(drama,record) && ctx.fanqieVisible(record) ? record.pic.slice(23) : null;
}

// A connection's data_version tracks commits by other connections; total_changes covers its own writes.
// Also require the exact same export connection. Reopening the export always forces a fresh projection.
const changes=db=>{
  const {data_version,schema_version,n}=db.prepare(
    'SELECT data_version,schema_version,total_changes() AS n FROM pragma_data_version,pragma_schema_version').get();
  if (![data_version,schema_version,n].every(Number.isSafeInteger)) unavailable();
  return [data_version,schema_version,n].join('/');
};
function stamp(ctx,exam) {
  const records=exam ? ctx.records?.()??null : null;
  return {records,state:changes(ctx.state),spend:records&&changes(records)};
}
const unchanged=(a,b)=>a.state===b.state && a.records===b.records && a.spend===b.spend;
const accounts=new WeakMap();
const owner=ctx=>digest(JSON.stringify([ctx.me.id,ctx.scope.id,ctx.scope.role,ctx.readsScripts,
  ctx.config.fanqieIP,ctx.viewer?.session??null]));
function ledger(ctx) {
  if (!accounts.has(ctx.state)) accounts.set(ctx.state,new Map());
  return accounts.get(ctx.state);
}
function getGrant(ctx,version) {
  const g=ledger(ctx).get(owner(ctx));
  return g && version && g.version===version && g.archive===(ctx.fanqieArchive??ctx.config.fanqieArchive) &&
    g.history===ctx.config.fanqieHistory ? g : null;
}
function revision(ctx) {
  return JSON.stringify(ctx.state.prepare(`SELECT
    (SELECT max(seq) FROM fanqie_catalog_log) AS books,
    (SELECT max(rowid) FROM fanqie_edition_versions) AS editions,
    (SELECT max(rowid) FROM fanqie_original_aliases) AS aliases`).get());
}

/**
 * Bind an authorization decision to the database connections before evaluating exclusions.
 * @param {object} ctx Fresh authenticated request before fanqieView.
 * @returns {object} Per-request marker used only for granting images.
 */
export function beginCovers(ctx) {
  const exam=!!ctx.state.prepare('SELECT 1 FROM exam_dramas WHERE opened_at IS NULL LIMIT 1').get();
  return stamp(ctx,exam);
}
function issue(ctx,version) {
  const key=owner(ctx), map=ledger(ctx), now=stamp(ctx,ctx.hasExam);
  if (ctx.coverStart && !unchanged(ctx.coverStart,now)) unavailable();
  const g=getGrant(ctx,version);
  if (g && unchanged(now,g.stamp)) return g;
  if (map.size>=96) map.delete(map.keys().next().value);
  const result={version,archive:ctx.fanqieArchive,history:ctx.config.fanqieHistory,
    exam:!!ctx.hasExam,stamp:now,revision:revision(ctx),keys:new Map()};
  map.set(key,result);
  return result;
}

/**
 * Attach local picture references to visible records only. Clone changed parts of the projection
 * so an attached viewer key can never be retained in the shared archive, catalog or MCP result.
 * @param {object} ctx Filtered request context.
 * @param {string} version Current viewer and archive fingerprint.
 * @param {object[]} rows Already permitted page items or candidates.
 * @returns {object[]} Web projection with optional coverKey fields.
 */
export function withCovers(ctx,version,rows) {
  if (!rows.length || !ctx.fanqieArchive || (!ctx.hasExam && extra.version==='base')) return rows;
  const index=artwork(ctx.fanqieArchive);
  const grant=issue(ctx,version);
  function key(record) {
    const value=digest(version+'|'+record.identity+'|'+record.hash);
    grant.keys.set(value,record);
    return '@'+value;
  }
  function book(row,related=true) {
    if (!row || row.historicalOnly || !ctx.fanqieVisible(row)) return row;
    const slot=index.books.get(row.bookId), result={...row};
    if (matches(row,slot) && ctx.fanqieVisible(slot)) result.coverKey=key(slot);
    for (const prop of ['editions','currentEditions']) {
      const ed=row[prop];
      if (!ed?.items?.length || ed.bookId && ed.bookId!==row.bookId) continue;
      result[prop]={...ed,items:ed.items.map(d=>{
        const pic=index.dramas.get(d.dramaId);
        if (!pic || pic.bookId!==row.bookId || d.bookId && d.bookId!==row.bookId || !matches(d,pic) ||
            !ctx.fanqieVisible(pic)) return d;
        return {...d,coverKey:key(pic)};
      })};
    }
    if (related) for (const prop of ['candidateLeads','candidates','pairs']) {
      const peer=prop==='pairs'?'original':'candidate';
      if (!row[prop]?.length) continue;
      result[prop]=row[prop].map(p=>p.historicalOnly || !p[peer] || p[peer].bookId!==p[peer+'Id'] ||
        (peer==='candidate'?p.originalId:p.candidateId)!==row.bookId ? p : {...p,[peer]:book(p[peer],false)});
    }
    return result;
  }
  return rows.map(row=>book(row));
}

function validate(ids) {
  if (typeof ids!=='string'||!/^[a-f0-9]{24}(?:,[a-f0-9]{24}){0,23}$/.test(ids))
    reject('invalid_request','请核对封面编号。');
  return ids.split(',');
}

/**
 * Read grants after identity verification. Any underlying change rejects the fast path; no full
 * board replay or arbitrary lookup by book, title, hash or drama ID is permitted.
 * @param {object} ctx Current signed-in account with fresh role and records connection.
 * @param {{version:string,ids:string}} query Viewer version and up to 24 opaque keys.
 * @param {boolean} [checked] The caller has freshly recomputed this reader's complete archive version.
 * @returns {object|null} Only the requested authorized images, or null to redo visibility checks.
 */
export function grantedCovers(ctx,{version,ids},checked=false) {
  const keys=validate(ids);
  const grant=getGrant(ctx,version);
  if (!grant) return null;
  const current=stamp(ctx,grant.exam);
  if (!unchanged(grant.stamp,current)) {
    // An unrelated console write must not require replaying the whole ranking. Only the
    // slow path has rechecked the full viewer version and rebuilt the exclusion predicate.
    if (!checked || !ctx.fanqieVisible || ctx.hasExam!==grant.exam || grant.stamp.records!==current.records ||
        grant.revision!==revision(ctx) || ctx.coverStart && !unchanged(ctx.coverStart,current)) return null;
    // Recheck *all* previously issued IDs before advancing the fast-path marker. A later
    // batch must not inherit an untested key from a changed source or held drama family.
    for (const [id,row] of grant.keys) if (!ctx.fanqieVisible(row)) grant.keys.delete(id);
    grant.stamp=current;
  }
  const covers={};
  for (const id of keys) {
    const record=grant.keys.get(id);
    if (!record) {
      if (!grant.exam && !checked) return null; // The slower reader can merge older archive keys.
      continue;
    }
    if (!ctx.fanqieVisible || ctx.fanqieVisible(record)) covers[id]=record.pic;
  }
  return {archiveVersion:version,covers};
}

/**
 * Return a small first-screen subset independent of the unfiltered archive.
 * @param {object} ctx Fresh signed-in request.
 * @param {object} page Filtered ranking response.
 * @returns {object|undefined} Viewer-owned JPEG cache, absent if no image is verifiable.
 */
export function firstCovers(ctx,page) {
  const grant=getGrant(ctx,page.archiveVersion);
  if (!grant) return;
  const covers={};
  let budget=72*1024;
  for (const row of page.items.slice(0,5)) {
    const pictures=[row,...(row.currentEditions??row.editions)?.items?.slice(0,3)??[],
      ...[...row.candidates??[],...row.candidateLeads??[]].slice(0,2).map(r=>r.candidate)];
    for (const item of pictures) {
      const id=item?.coverKey?.slice(1),pic=grant.keys.get(id)?.pic;
      if (pic && pic.length<=budget && !Object.hasOwn(covers,id)) {
        covers[id]=pic;
        budget-=pic.length;
      }
    }
  }
  if (budget<72*1024) return covers;
}
