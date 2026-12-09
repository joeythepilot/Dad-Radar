'use strict';
const {createHash}=require('node:crypto');
const live=require('../server/live-flight-provider-service');
const operational=require('../server/flightaware-operational-service');
const {meteredFetch}=require('./store');
// Flight metadata is shared; private calendar IDs, names and credentials are not
// cache keys or values. This is bounded per-flight reuse, not the global feed.
function flightKey(event,surfaceOnly=false) {
 const start=event.times?.startUtc ?? event.startUtc;
 if (!event.origin || !event.destination || !Number.isFinite(Date.parse(start))) throw new Error('Exact scheduled leg required');
 return createHash('sha256').update(JSON.stringify([
  event.origin,event.destination,new Date(start).toISOString(),event.carrierCode||'',event.flightNumber||'',
  [...new Set(event.liveLookupCandidates||[])].sort(),surfaceOnly
 ])).digest('hex');
}
function createSharedProviders({store,fetchImpl=fetch,now=Date.now,flightAwareKey,fr24Token,adsbKey}) {
 const cache=new Map(),pending=new Map(),routeCache=new Map(),operationalCache=new Map();
 const adsbFetch=meteredFetch(store,'adsb.lol','positions',(url,options)=>fetchImpl(url,{...options,headers:{...options.headers,...(adsbKey?{'x-api-key':adsbKey}:{})}}),now);
 const fr24Fetch=meteredFetch(store,'fr24','positions',fetchImpl,now);
 const statusFetch=meteredFetch(store,'flightaware','status',fetchImpl,now);
 const routeFetch=(url,options)=>meteredFetch(store,'flightaware',
  new URL(url).pathname.endsWith('/route')?'route':'route-flight-info',fetchImpl,now)(url,options);
 return {
  async getFlight(event) {
   const key=flightKey(event,event.surfaceOnly===true),saved=cache.get(key);
   if (pending.has(key)) return structuredClone(await pending.get(key));
   if (saved && saved.until>now()) return structuredClone(saved.value);
   const request=live.getLiveFlightSnapshot({
    origin:event.origin,destination:event.destination,startUtc:event.times?.startUtc??event.startUtc,
    liveLookupCandidates:event.liveLookupCandidates,surfaceOnly:event.surfaceOnly===true,
    // Intentional subscription-path policy: recheck the primary on each cycle.
    provider:null
   },{
    now,adsbOptions:{fetchImpl:adsbFetch},fr24Options:{apiToken:fr24Token,fetchImpl:fr24Fetch},
    routeOptions:{apiKey:flightAwareKey,fetchImpl:routeFetch,cache:routeCache}
   }).then(value=>{
    // An outage must be retried, not converted to a successful cached result.
    if (!value.attempts?.some(a=>a.outcome==='error'||a.outcome==='cooldown')) {
     if (cache.size>=1024) cache.delete(cache.keys().next().value);
     cache.set(key,{value:structuredClone(value),until:now()+30000});
    }
    return value;
   }).finally(()=>pending.delete(key));
   pending.set(key,request);return structuredClone(await request);
  },
  async getOperational(event,options={}) {
   const id=flightKey(event), key='operational:'+id;
   if (!pending.has(key)) {
    const request=operational.getOperationalStatus({...event,id},{apiKey:flightAwareKey,fetchImpl:statusFetch,
     now,cache:operationalCache,signal:options.signal}).finally(()=>pending.delete(key));
    pending.set(key,request);
   }
   return structuredClone(await pending.get(key));
  }
 };
}
module.exports={createSharedProviders,flightKey};
