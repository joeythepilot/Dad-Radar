'use strict';
// Local, fictional two-household engineering preview. No external providers,
// OAuth tokens, billing or push delivery. Never expose this operator harness.
const path=require('node:path');
const {createStore}=require('./store');
const {createHouseholds,validateSettings}=require('./households');
const {createSubscriptionServer}=require('./http');
(async()=>{
 const directory=path.resolve(__dirname,'../runtime/subscription-demo');
 const store=createStore(path.join(directory,'demo.sqlite'));
 const ids=[
  store.provision(validateSettings({homeAirport:'AVL',baseAirport:'ORD',displayTimeZone:'America/New_York',familyName:'Daddy'})),
  store.provision(validateSettings({homeAirport:'SEA',baseAirport:'SFO',displayTimeZone:'America/Los_Angeles',familyName:'Mama'}))
 ];
 const start=Date.now()+15*60000;
 const households=createHouseholds({store,directory,adapters:id=>({
  getCalendar:async()=>({retrievedAt:new Date().toISOString(),events:[{
   id:'fictional-flight',kind:'flight',status:'confirmed',carrierCode:'UA',flightNumber:id===ids[0]?'101':'202',
   origin:id===ids[0]?'ORD':'SFO',destination:id===ids[0]?'AVL':'SEA',liveLookupCandidates:[id===ids[0]?'UAL101':'UAL202'],
   times:{startUtc:new Date(start).toISOString(),endUtc:new Date(start+3*3600000).toISOString()}
  }]}),getFlight:async()=>({snapshot:null,attempts:[]})
 })});
 await Promise.all(ids.map(id=>households.start(id)));
 const server=createSubscriptionServer({store,households});
 server.listen(4190,'127.0.0.1',()=>{
  console.log('Fictional subscription foundation API: http://127.0.0.1:4190');
  ids.forEach((id,i)=>console.log(JSON.stringify({household:i+1,bearerToken:store.session(id,'owner',3600000),paths:['/api/state','/api/settings','/api/calendar/upcoming','/api/notifications']})));
 });
 server.on('error',error=>{console.error(error.message);households.stop();store.close();process.exitCode=1;});
 function stop(){server.close(()=>{households.stop();store.close();});}
 process.once('SIGINT',stop);process.once('SIGTERM',stop);
})().catch(error=>{console.error(error);process.exitCode=1;});
