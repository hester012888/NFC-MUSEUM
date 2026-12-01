import {normalizeUid} from './uid.mjs';
const DEFAULT_POINTS={
 '82305414A7FDC826':'P001','82305414A7FDC834':'P002',
 '82305414A7FDC850':'P003','82305414A7FDC879':'P004'
};
export async function readLegacyArrivals(uid,{endpoint,map=DEFAULT_POINTS}={}){
 if(!endpoint)return [];
 const url=new URL(endpoint);
 if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.protocol!=='http:')throw Error('旧进度接口必须是本机HTTP地址');
 url.searchParams.set('uid',uid);
 const response=await fetch(url,{signal:AbortSignal.timeout(4000),redirect:'error'});
 if(!response.ok)throw Error('旧后台进度请求失败');
 const payload=await response.json();
 if(payload.success===false||payload.code&&![0,200,'0','200'].includes(payload.code)||!Array.isArray(payload.data?.records))throw Error('旧后台进度格式不符');
 if(payload.data.uid&&normalizeUid(payload.data.uid)!==uid)throw Error('旧后台卡号不一致');
 return [...new Set(payload.data.records.map(record=>{
   if(typeof record.dn!=='string')return null;
   if(record.eventType&&record.eventType!=='CHECKIN')return null;
   return map[record.dn.trim().toUpperCase()]||null;
 }).filter(Boolean))];
}
