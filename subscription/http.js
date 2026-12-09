'use strict';
const http = require('node:http');
function createSubscriptionServer({store,households}) {
  return http.createServer((req,res) => {
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Content-Type','application/json');
    res.setHeader('X-Content-Type-Options','nosniff');
    const send = (status,value) => {res.statusCode=status;res.end(JSON.stringify(value));};
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '')?.[1];
    const session = store.authenticate(token);
    if (!session) return send(401,{error:'Sign-in required'});
    if (req.method !== 'GET') return send(405,{error:'Method not allowed'});
    // Household identity is exclusively server-derived from the session.
    // URL/body-selected household IDs are not accepted by this staging API.
    const routes = {
      '/api/state':()=>households.read(session.household),
      '/api/calendar/upcoming':()=>households.calendar(session.household),
      '/api/settings':()=>households.settings(session.household),
      '/api/notifications':()=>households.notifications(session.household)
    };
    if (!Object.hasOwn(routes,req.url)) return send(404,{error:'Not found'});
    try {send(200,routes[req.url]());} catch {send(503,{error:'Household unavailable'});}
  });
}
module.exports = {createSubscriptionServer};
