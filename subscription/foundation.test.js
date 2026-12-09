'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {createStore,meteredFetch} = require('./store');
const {createHouseholds,validateSettings} = require('./households');
const {createSubscriptionServer} = require('./http');
const {observeNotifications} = require('./notifications');
const settings = {homeAirport:'AVL',baseAirport:'ORD',displayTimeZone:'America/New_York',familyName:'Daddy'};
function fixture() {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'beacon-households-'));
  const file=path.join(directory,'subscription.sqlite');
  let now=Date.parse('2026-12-09T15:00:00Z');
  const store=createStore(file,{now:()=>now});
  return {directory,file,store,now:()=>now,advance:ms=>now+=ms,
    close(){store.close();fs.rmSync(directory,{recursive:true,force:true});}};
}
test('two real flight controllers, private persistence and HTTP sessions stay isolated',async()=>{
  const f=fixture(),a=f.store.provision(validateSettings(settings));
  const b=f.store.provision(validateSettings({...settings,homeAirport:'SEA',baseAirport:'SFO',displayTimeZone:'America/Los_Angeles',familyName:'Mama'}));
  let reads=0;
  const event=id=>({id:'same-calendar-id',kind:'flight',status:'confirmed',carrierCode:'UA',flightNumber:id===a?'101':'202',
    origin:id===a?'ORD':'SFO',destination:id===a?'AVL':'SEA',liveLookupCandidates:[id===a?'UAL101':'UAL202'],
    times:{startUtc:'2026-12-09T15:15:00Z',endUtc:'2026-12-09T18:00:00Z'}});
  const households=createHouseholds({store:f.store,directory:f.directory,now:f.now,adapters:id=>({
    getCalendar:async()=>{reads++;return {events:[event(id)],retrievedAt:new Date(f.now()).toISOString()};},
    getFlight:async()=>({snapshot:null,attempts:[]}),
    setInterval:()=>({}),clearInterval:()=>{},console:{warn(){},error(){}}
  })});
  const server=createSubscriptionServer({store:f.store,households});
  try {
    await Promise.all([households.start(a),households.start(b)]);
    assert.equal(households.read(a).resolved.state.flight.destination,'AVL');
    assert.equal(households.read(b).resolved.state.flight.destination,'SEA');
    assert.equal(households.settings(a).baseAirport,'ORD');
    assert.equal(households.settings(b).baseAirport,'SFO');
    const original=households.read(a); original.resolved.state.flight.destination='HACK';
    assert.equal(households.read(a).resolved.state.flight.destination,'AVL');
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin=`http://127.0.0.1:${server.address().port}`;
    const owner=f.store.session(a,'owner'),viewer=f.store.session(b,'viewer');
    const get=(url,token)=>fetch(origin+url,{headers:token?{Authorization:`Bearer ${token}`}:{}});
    assert.equal((await get('/api/state')).status,401);
    assert.equal((await get('/api/state','made-up')).status,401);
    const count=reads;
    const [av,bv]=await Promise.all([get('/api/state',owner).then(r=>r.json()),get('/api/state',viewer).then(r=>r.json())]);
    assert.equal(av.resolved.state.flight.destination,'AVL');assert.equal(bv.resolved.state.flight.destination,'SEA');
    assert.equal(reads,count,'Viewing a household does not repoll its providers');
    assert.equal((await get(`/api/state?household=${b}`,owner)).status,404,'Client-selected household is not trusted');
    assert.equal((await get('/api/admin/usage',viewer)).status,404);
    assert.equal((await get('/api/settings',viewer)).headers.get('cache-control'),'private, no-store');
    assert.equal((await fetch(origin+'/api/settings',{method:'POST',headers:{Authorization:`Bearer ${viewer}`},body:'{}'})).status,405);
    f.store.revoke(owner);assert.equal((await get('/api/state',owner)).status,401);
    f.advance(86400001);assert.equal((await get('/api/state',viewer)).status,401);
    assert.notEqual(fs.readFileSync(path.join(f.directory,a,'master-state.json'),'utf8'),fs.readFileSync(path.join(f.directory,b,'master-state.json'),'utf8'));
  } finally {await new Promise(resolve=>server.close(resolve));households.stop();f.close();}
});
test('notification evidence is unique per household, leg and milestone across restart',()=>{
  const f=fixture(),a=f.store.provision(settings),b=f.store.provision({...settings,familyName:'Mama'});
  const event={origin:'ORD',destination:'AVL',carrierCode:'UA',flightNumber:'101',times:{startUtc:'2026-12-09T14:00:00Z'},
    operational:{provider:'flightaware',actualOn:'2026-12-09T14:59:00Z'}};
  try {
    assert.equal(observeNotifications(f.store,a,event,f.now()),1);
    assert.equal(observeNotifications(f.store,a,event,f.now()),0);
    assert.equal(observeNotifications(f.store,b,event,f.now()),1);
    assert.match(f.store.notifications(b)[0].body,/^Mama/);
    f.store.close();
    const reopened=createStore(f.file,{now:f.now});
    try {
      assert.equal(observeNotifications(reopened,a,event,f.now()),0);
      assert.equal(observeNotifications(reopened,a,{...event,operational:{...event.operational,actualOn:'2026-12-09T14:58:30Z'}},f.now()),0,'Timing correction is not another chime');
      assert.equal(observeNotifications(reopened,a,{...event,times:{startUtc:'2026-12-10T14:00:00Z'},operational:{provider:'flightaware',estimatedOn:'2026-12-09T15:01:00Z'}},f.now()),0);
      assert.equal(observeNotifications(reopened,a,{...event,operational:{provider:'flightaware',actualIn:'2026-12-09T14:59:30Z'}},f.now()),1,'Gate arrival is separate from landed');
      assert.equal(observeNotifications(reopened,a,{...event,operational:{provider:'flightaware',actualOff:'2026-12-09T14:00:00Z'}},f.now()),0,'Do not replay historical departure');
      assert.equal(observeNotifications(reopened,a,{...event,operational:{provider:'flightaware',actualIn:'2026-12-09T15:01:00Z'}},f.now()),0,'Future actual timestamps rejected');
    } finally {reopened.close();}
  } finally {fs.rmSync(f.directory,{recursive:true,force:true});}
});
test('metering counts real attempts including HTTP errors and thrown requests, without logging URLs',async()=>{
  const f=fixture();
  try {
    const request=meteredFetch(f.store,'adsb.lol','positions',async(_,mode)=>{f.advance(12);if(mode==='throw')throw new Error('outage');return {ok:mode==='ok'};},f.now);
    await request('https://example.test/private-callsign','ok');
    await request('https://example.test/private-callsign','bad');
    await assert.rejects(request('https://example.test/private-callsign','throw'));
    const usage=f.store.usage();assert.equal(usage[0].requests,3);assert.equal(usage[0].failures,2);assert.equal(usage[0].elapsed,36);
    assert(!JSON.stringify(usage).includes('private-callsign'));
  } finally {f.close();}
});
test('bad settings and unknown households fail closed',()=>{
  const f=fixture();try {
    assert.throws(()=>validateSettings({...settings,displayTimeZone:'made/up'}));
    assert.throws(()=>validateSettings({...settings,homeAirport:'NOT-AIRPORT'}));
    assert.throws(()=>f.store.session('../escape','owner'));
    assert.equal(f.store.authenticate(''),null);
  } finally {f.close();}
});
test('households watching one exact flight share a real ADSB lookup and cannot mutate each other’s snapshot',async()=>{
 const f=fixture();const {createSharedProviders}=require('./providers');let calls=0;
 const providers=createSharedProviders({store:f.store,now:f.now,flightAwareKey:'',fr24Token:'',fetchImpl:async()=>{
  calls++;return {ok:true,json:async()=>({ac:[{flight:'UAL101',hex:'abc123',lat:40,lon:-85,alt_baro:32000,gs:400,seen_pos:0}]})};
 }});
 const event={origin:'ORD',destination:'AVL',startUtc:'2026-12-09T14:00:00Z',liveLookupCandidates:['UAL101']};
 try {
  const [a,b]=await Promise.all([providers.getFlight({...event,id:'private-a'}),providers.getFlight({...event,id:'private-b'})]);
  assert.equal(calls,1);assert.equal(a.snapshot.provider,'adsb.lol');a.snapshot.position.latitude=0;
  assert.equal(b.snapshot.position.latitude,40);assert.equal((await providers.getFlight(event)).snapshot.position.latitude,40);
  assert.equal(calls,1);f.advance(30001);await providers.getFlight(event);assert.equal(calls,2);
  assert.equal(f.store.usage()[0].requests,2);
 } finally {f.close();}
});
