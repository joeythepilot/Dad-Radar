'use strict';
const {DatabaseSync} = require('node:sqlite');
const {randomBytes, createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const hash = value => createHash('sha256').update(value).digest('hex');
function createStore(file, {now = Date.now} = {}) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const db = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS households(id TEXT PRIMARY KEY, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, household TEXT NOT NULL REFERENCES households(id), role TEXT NOT NULL CHECK(role IN ('owner','viewer')), expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notifications(household TEXT NOT NULL REFERENCES households(id), leg TEXT NOT NULL, kind TEXT NOT NULL, occurred INTEGER NOT NULL, created INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(household,leg,kind));
    CREATE TABLE IF NOT EXISTS usage(day TEXT NOT NULL, provider TEXT NOT NULL, operation TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, elapsed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,provider,operation));`);
  function household(id) {
    const row = db.prepare('SELECT settings FROM households WHERE id=?').get(id);
    if (!row) throw new Error('Unknown household');
    return JSON.parse(row.settings);
  }
  function provision(settings) {
    const id = randomBytes(16).toString('hex');
    db.prepare('INSERT INTO households VALUES(?,?)').run(id, JSON.stringify(settings));
    return id;
  }
  return {
    household, provision,
    session(id, role, lifetimeMs = 86400000) {
      household(id);
      if (!['owner','viewer'].includes(role) || !Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) throw new Error('Invalid session');
      const token = randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(token), id, role, now()+lifetimeMs);
      return token;
    },
    authenticate(token) {
      if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
      return db.prepare('SELECT household,role FROM sessions WHERE hash=? AND expires>?').get(hash(token), now()) || null;
    },
    revoke(token) {db.prepare('DELETE FROM sessions WHERE hash=?').run(hash(token));},
    notify(id, leg, kind, occurred, body) {
      return db.prepare('INSERT OR IGNORE INTO notifications VALUES(?,?,?,?,?,?)').run(id,leg,kind,occurred,now(),body).changes === 1;
    },
    notifications(id) {
      return db.prepare('SELECT leg,kind,occurred,body FROM notifications WHERE household=? ORDER BY created,kind').all(id);
    },
    recordUsage(provider, operation, failed, elapsed) {
      db.prepare(`INSERT INTO usage VALUES(?,?,?,1,?,?) ON CONFLICT(day,provider,operation) DO UPDATE SET requests=requests+1,failures=failures+excluded.failures,elapsed=elapsed+excluded.elapsed`)
        .run(new Date(now()).toISOString().slice(0,10), provider, operation, Number(failed), elapsed);
    },
    usage() {return db.prepare('SELECT * FROM usage ORDER BY day,provider,operation').all();},
    close() {db.close();}
  };
}
// Counts actual HTTP attempts, not inferred provider costs or response resultsets.
function meteredFetch(store, provider, operation, fetchImpl = fetch, now = Date.now) {
  if (!/^[a-z0-9.-]{1,40}$/.test(provider) || !/^[a-z0-9.-]{1,40}$/.test(operation)) throw new Error('Invalid usage label');
  return async (...args) => {
    const start = now(); let failed = true;
    try {const response = await fetchImpl(...args); failed = !response.ok; return response;}
    finally {store.recordUsage(provider, operation, failed, Math.max(0,Math.round(now()-start)));}
  };
}
module.exports = {createStore, meteredFetch};
