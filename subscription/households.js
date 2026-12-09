'use strict';
const path = require('node:path');
const {createMasterStateService} = require('../server/master-state-service');
const {lookupAirport} = require('../data/airport-catalog');
const {observeNotifications} = require('./notifications');
function validateSettings(input) {
  const {homeAirport,baseAirport,displayTimeZone,familyName} = input || {};
  if (!lookupAirport(homeAirport) || !lookupAirport(baseAirport)) throw new Error('Known home and base airports required');
  try {new Intl.DateTimeFormat('en',{timeZone:displayTimeZone}).format();} catch {throw new Error('Valid time zone required');}
  if (typeof displayTimeZone !== 'string' || typeof familyName !== 'string' || !familyName.trim() || familyName.length>50) throw new Error('Invalid family settings');
  return {homeAirport,baseAirport,displayTimeZone,familyName:familyName.trim(),homeCity:lookupAirport(homeAirport).city};
}
function createHouseholds({store,directory,adapters,now = Date.now}) {
  const masters = new Map();
  function master(id) {
    if (masters.has(id)) return masters.get(id);
    const settings = validateSettings(store.household(id));
    if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('Invalid household');
    // Private adapters are provisioned by the operator, never supplied by viewers.
    const adapter = adapters(id);
    const service = createMasterStateService({
      ...adapter, now, file:path.join(directory,id,'master-state.json'), settings,
      onPublish(resolved) {if (resolved?.event) observeNotifications(store,id,resolved.event,now());}
    });
    masters.set(id, service);
    return service;
  }
  return {
    async start(id) {return master(id).start();},
    async refresh(id) {return master(id).refreshCalendar();},
    async poll(id) {return master(id).poll();},
    read(id) {return master(id).read();},
    calendar(id) {return master(id).readCalendar();},
    settings(id) {return validateSettings(store.household(id));},
    notifications(id) {return store.notifications(id);},
    stop() {for (const service of masters.values()) service.stop(); masters.clear();}
  };
}
module.exports = {createHouseholds,validateSettings};
