/**
 * The console's own copy of the organization: names, departments and manager links of every account.
 *
 * The gateway answers its organization view only to administrators, so the copy is refreshed whenever an
 * administrator's request reads it (at most every 5 minutes, see `gateway.mjs`) and kept on disk. Leads, members,
 * the quota job and the viewers file use the last copy; its age is shown on the server status page.
 * Only the fields below are kept: no devices, tasks, prompts or usage.
 */
import {readFileSync} from 'node:fs';
import {writeAtomic} from './access.mjs';

const text=(value,max=200)=>typeof value==='string'&&value.length<=max?value:null;

function member(item){
 const paths=Array.isArray(item?.departmentPaths)?item.departmentPaths.slice(0,16).map(path=>Array.isArray(path)?path.slice(0,16).map(node=>({id:String(node?.id??''),name:text(node?.name)??''})):[]):null;
 return {id:String(item?.id??''),name:text(item?.name)??'',username:text(item?.username)??'',admin:item?.admin===true,disabled:item?.disabled===true,departmentPaths:paths,
  managerName:text(item?.managerName),managerAccountId:text(item?.managerAccountId,64),jobTitle:text(item?.jobTitle)};
}

/**
 * Reduce a gateway organization answer to the stored copy.
 * @param {object} answer `/api/workbench?scope=organization` answer.
 * @param {number} at When it was read.
 * @returns {{at:number,organization:{status:string,departments:Array<{id:string,name:string}>},members:object[]}} Stored copy.
 */
export function organizationCopy(answer,at){
 const departments=Array.isArray(answer?.organization?.departments)?answer.organization.departments.slice(0,2000).map(item=>({id:String(item?.id??''),name:text(item?.name)??''})):[];
 const members=Array.isArray(answer?.members)?answer.members.slice(0,5000).map(member).filter(item=>item.id):[];
 return {at,organization:{status:text(answer?.organization?.status)??'unavailable',departments},members};
}

/**
 * Create the organization store.
 * @param {{path:string}} options File that keeps the last copy across restarts.
 * @returns {{current():object|null,update(answer:object,at:number):void}} Store.
 */
export function createOrganizationStore({path}){
 let copy=null;
 try{copy=JSON.parse(readFileSync(path,'utf8'));if(!Array.isArray(copy?.members))copy=null;}catch{copy=null;}
 return {
  current:()=>copy,
  update(answer,at){
   const next=organizationCopy(answer,at);
   copy=next;
   writeAtomic(path,JSON.stringify(next),0o600);
  },
 };
}
