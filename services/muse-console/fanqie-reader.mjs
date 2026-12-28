/** Public response projection. Internal ranking, version checks and reservations retain full source evidence. */
import {manages} from './access.mjs';
import {metricOnlyBatches} from './fanqie-metrics.mjs';

const branches=['book','items','fresh','benchmarks','tracking','pairs','candidates','candidateLeads','original',
 'candidate','task','tasks','history','references','referenceBooks','current','saved'];
const object=value=>value!==null&&typeof value==='object';

// Copy only the paths containing catalog rows. Large frozen archive and image buffers are never traversed.
function rows(value){
 if(!object(value))return value;
 if(Array.isArray(value))return value.map(rows);
 const result={...value};
 delete result.fieldSources;
 delete result.conflicts;
 for(const key of branches)if(object(value[key]))result[key]=rows(value[key]);
 return result;
}

/**
 * Keep a reader's real amounts, per-field dates and old editions while suppressing internal metadata.
 * @param {object} ctx Current server-authenticated account.
 * @param {object} value Catalog, book, or reserve response about to leave the service.
 * @returns {object} A scoped copy for readers, or the unchanged value for an authorized maintainer.
 */
export function readerContent(ctx,value){
 if(manages(ctx.scope)||!object(value))return value;
 const result=rows(value);
 if(result.batch||result.batches?.length){
  const hidden=metricOnlyBatches(ctx.state,ctx.now);
  if(hidden.has(result.batch))result.batch=null;
  if(result.batches?.length)result.batches=result.batches.filter(item=>!hidden.has(item.batch));
 }
 return result;
}
