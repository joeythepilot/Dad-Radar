'use strict';
const {createHash} = require('node:crypto');
function legKey(event) {
  const start = event?.calendarPlan?.startUtc ?? event?.times?.startUtc ?? event?.startUtc;
  if (!event?.origin || !event?.destination || !Number.isFinite(Date.parse(start))) return null;
  return createHash('sha256').update(JSON.stringify([
    event.origin,event.destination,new Date(start).toISOString(),event.carrierCode,event.flightNumber
  ])).digest('hex');
}
function observeNotifications(store, household, event, now = Date.now()) {
  const key = legKey(event), op = event?.operational;
  if (!key || op?.provider !== 'flightaware') return 0;
  const name = store.household(household).familyName;
  let added = 0;
  // Actual timestamps only. A scheduled/estimated arrival or missing aircraft
  // is not a reason to tell a family someone landed. Old history is not replayed.
  for (const [kind,value,body] of [
    ['departure',op.actualOff,`${name} is flying to ${event.destination}.`],
    ['landed',op.actualOn,`${name} has landed at ${event.destination}.`],
    ['at-gate',op.actualIn,`${name} is at the gate at ${event.destination}.`]
  ]) {
    const occurred = Date.parse(value);
    if (!Number.isFinite(occurred) || occurred > now || now-occurred > 10*60000) continue;
    added += Number(store.notify(household,key,kind,occurred,body));
  }
  return added;
}
module.exports = {legKey, observeNotifications};
