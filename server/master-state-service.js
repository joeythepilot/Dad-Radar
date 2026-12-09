"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {createFlightLegGuard} = require("./flight-leg-guard");
const {createSequenceHistoryService} = require("./sequence-history-service");
const {publicHomePointerState} = require('./private-home-position');
const {getAirportCoordinates} = require('../data/airport-catalog');

function createMasterStateService(options) {
  const root = path.join(__dirname, "..");
  const file = options.file || path.join(root, "runtime", "master-state.json");
  const clock = options.now || Date.now;
  const timers = new Set();
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) {}
  const storage = saved.storage && typeof saved.storage === "object" ? saved.storage : {};
  const legGuard = createFlightLegGuard(storage);
  const sequenceHistory = createSequenceHistoryService(storage, {now: clock});
  const operationalTimeoutMs = options.operationalTimeoutMs ?? 10000;
  let envelope = {ok: false, resolved: null, calendarAt: null, liveAt: null,
    calendarOk: false, liveOk: true, publishedAt: null};
  let schedule = null;
  let started = false;
  let stopped = false;
  let calendarPending = null;
  let ready = null;
  let revision = 0;
  let flightRequest = null;
  let flightKey = null;
  let flightAt = -Infinity;

  function persist() {
    try {
      fs.mkdirSync(path.dirname(file), {recursive: true});
      fs.writeFileSync(file + ".tmp", JSON.stringify({version: 1, storage}), {mode: 0o600});
      fs.renameSync(file + ".tmp", file);
    } catch (error) {
      options.report?.("master-storage-error", {message: error.message});
    }
  }

  function publish(resolved) {
    if (stopped) return;
    sequenceHistory.backfill(schedule?.events, schedule?.queryWindow);
    const history = sequenceHistory.update(resolved);
    const publishedResolved = resolved
      ? {...resolved, state: publicHomePointerState(
        {...(resolved.state || {}), sequenceHistory: history}, options.homePosition, getAirportCoordinates)}
      : resolved;
    if (publishedResolved?.state?.livePhase === "ARRIVED" &&
      !publishedResolved.state.flight?.arrivalEstimated && publishedResolved.event) {
      legGuard.complete(publishedResolved.event);
    }
    envelope = {...envelope, ok: true, resolved: publishedResolved, revision: ++revision,
      publishedAt: new Date(clock()).toISOString()};
    persist();
    options.onPublish?.(publishedResolved);
  }

  function operationalWindowIncludes(event, now = clock()) {
    if (event?.kind !== "flight") return false;
    const start = Date.parse(event?.times?.startUtc ?? event?.startUtc ?? "");
    const end = Date.parse(event?.times?.endUtc ?? event?.endUtc ?? "");
    if (!Number.isFinite(start)) return false;
    if (start - now > 12 * 60 * 60 * 1000) return false;
    if (Number.isFinite(end) && now - end > 6 * 60 * 60 * 1000) return false;
    return true;
  }

  function priorOperationalFor(event) {
    if (!Array.isArray(schedule?.events)) return null;
    const id = event?.id;
    const prior = schedule.events.find(candidate =>
      id !== null && id !== undefined && String(candidate?.id) === String(id) &&
      sequenceHistory.eventKey(candidate) === sequenceHistory.eventKey(event));
    return prior?.operational ?? null;
  }

  function operationalPollingDue(event, previous) {
    const now = clock();
    const occurred = value => {
      const time = Date.parse(value ?? "");
      return Number.isFinite(time) && time <= now;
    };
    if (occurred(previous?.actualIn)) return false;
    if (!occurred(previous?.actualOut)) return true;
    if (occurred(previous?.actualOn) || previous?.diverted) return true;

    // OUT hands movement tracking to ADS-B. Retained operational data still
    // supplies airline timing until the arrival checks resume.
    const resolved = envelope.resolved;
    if (resolved?.event && sequenceHistory.eventKey(resolved.event) === sequenceHistory.eventKey(event)) {
      const phase = String(resolved.state?.livePhase ?? resolved.mode ?? "").toUpperCase();
      if (["APPROACH", "LANDING", "TAXI_IN", "ARRIVED", "LANDED", "DIVERTED"].includes(phase)) return true;
      if (Number(resolved.state?.flight?.progress) >= 85) return true;
    }

    const times = values => values.map(value => Date.parse(value ?? "")).filter(Number.isFinite);
    const estimates = times([previous?.estimatedOn, previous?.estimatedIn]);
    const arrivals = estimates.length ? estimates : times([
      previous?.scheduledOn, previous?.scheduledIn, event?.times?.endUtc ?? event?.endUtc
    ]);
    // The clock is also a recovery path when destination ADS-B coverage is poor.
    // With no usable arrival time, keep checking rather than pause indefinitely.
    return !arrivals.length || now >= Math.min(...arrivals) - 30 * 60 * 1000;
  }

  function calendarPlanFor(event) {
    return {
      startUtc: event?.calendarPlan?.startUtc ?? event?.times?.startUtc ?? event?.startUtc ?? null,
      endUtc: event?.calendarPlan?.endUtc ?? event?.times?.endUtc ?? event?.endUtc ?? null
    };
  }

  function withOperational(event, operational) {
    if (!operational) return event;
    return {
      ...event,
      calendarPlan: calendarPlanFor(event),
      operational,
      ...(operational.actualIn
        ? {confirmedArrivalAt: operational.actualIn}
        : {})
    };
  }

  async function boundedOperational(event) {
    const abort = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new Error("FlightAware lookup timed out; publishing the Calendar schedule."));
      }, operationalTimeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([options.getOperational(event, {signal: abort.signal}), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function enrichCalendar(value) {
    if (!value || !Array.isArray(value.events) || typeof options.getOperational !== "function") {
      return value;
    }
    const events = await Promise.all(value.events.map(async event => {
      const previousOperational = priorOperationalFor(event);
      if (!operationalWindowIncludes(event) || !operationalPollingDue(event, previousOperational)) {
        return withOperational(event, previousOperational);
      }
      try {
        const operational = await boundedOperational(event);
        return withOperational(event, operational ?? previousOperational);
      } catch (error) {
        options.report?.("flightaware-operational-error", {
          eventId: event?.id ?? null,
          origin: event?.origin ?? null,
          destination: event?.destination ?? null,
          message: error?.message ?? String(error)
        });
        return withOperational(event, previousOperational);
      }
    }));
    return {...value, events};
  }

  const context = {
    console: options.console || console,
    dadRadarServerMode: true,
    Date: class extends Date {
      constructor(...args) {super(...(args.length ? args : [clock()]));}
      static now() {return clock();}
    },
    Intl, Promise,
    CustomEvent: class {constructor(type, init) {this.type = type; this.detail = init.detail;}},
    localStorage: {
      getItem: key => storage[key] ?? null,
      setItem: (key, value) => {storage[key] = String(value);},
      removeItem: key => {delete storage[key];}
    },
    setInterval(fn, delay) {
      const id = (options.setInterval || setInterval)(fn, delay);
      id?.unref?.(); timers.add(id); return id;
    },
    clearInterval(id) {(options.clearInterval || clearInterval)(id); timers.delete(id);},
    setDadRadarState() {},
    setDadRadarMode(mode) {publish({mode, state: {status: mode}});},
    dadRadarPublishResolved: publish,
    dispatchEvent(event) {
      if (stopped) return;
      const detail = event.detail;
      if (event.type === "dad-radar:calendar-sync") {
        envelope.calendarOk = detail.ok;
        if (detail.ok) envelope.calendarAt = detail.retrievedAt;
      }
      if (event.type === "dad-radar:live-flight-sync") {
        envelope.liveOk = detail.ok;
        if (detail.ok) envelope.liveAt = detail.retrievedAt;
      }
    },
    dadRadarCalendarApi: {getUpcomingEvents(args) {
      if (!calendarPending) calendarPending = Promise.resolve().then(() => options.getCalendar(args))
        .then(enrichCalendar)
        .then(value => {
          schedule = value;
          sequenceHistory.backfill(schedule?.events, schedule?.queryWindow);
          persist();
          return value;
        }).finally(() => {calendarPending = null;});
      return calendarPending;
    }},
    dadRadarLiveFlightApi: {async getFlightSnapshot(event, query) {
      const key = JSON.stringify([event.id, event.origin, event.destination, event.times?.startUtc ?? event.startUtc,
        event.liveLookupCandidates, query.surfaceOnly === true]);
      if (key !== flightKey || !flightRequest || clock() - flightAt >= 30000) {
        flightKey = key;
        flightAt = clock();
        flightRequest = Promise.resolve().then(() => options.getFlight({
        liveLookupCandidates: event.liveLookupCandidates || [], origin: event.origin,
        destination: event.destination, startUtc: event.times?.startUtc ?? event.startUtc,
        ...query
        }));
      }
      const result = await flightRequest;
      if (key !== flightKey) return null;
      for (const attempt of result.attempts || []) options.report?.("provider-attempt", attempt);
      const unavailable = (result.attempts || []).some(attempt =>
        ["error", "cooldown"].includes(attempt.outcome) && attempt.provider !== "flightaware-route");
      if (!result.snapshot && unavailable) throw new Error("Tracking provider unavailable; arrival not inferred from an outage.");
      if (result.snapshot) {
        const match = legGuard.inspect(event, result.snapshot, clock());
        if (match.accepted) return result.snapshot;
        options.report?.("flight-leg-rejected", {provider: result.snapshot.provider, reason: match.reason});
        if (match.uncertain || unavailable) throw new Error("Flight association uncertain; retaining the last matched leg.");
      }
      return result.filedRoute ? {routeOnly: true, filedRoute: result.filedRoute,
        retrievedAt: new Date(clock()).toISOString()} : null;
    }}
  };

  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  for (const source of ["data/airport-catalog.js", "config/settings.js", "models/schedule-state.js",
    "models/operational-schedule-state.js", "models/live-flight-state.js", "services/live-refresh-schedule.js",
    "services/calendar-state-controller.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, source), "utf8"), context, {filename: source});
  }
  if (options.settings) {
    context.householdSettings = options.settings;
    vm.runInContext("Object.assign(dadRadarSettings, householdSettings);", context);
    delete context.householdSettings;
  }
  vm.runInContext("dadRadarSettings.schedule.refreshIntervalMs = 60000;", context);

  return {
    start() {
      if (started) return ready;
      started = true;
      stopped = false;
      ready = context.startCalendarStateController();
      return ready;
    },
    stop() {stopped = true; context.stopCalendarStateController(); persist();},
    read() {return JSON.parse(JSON.stringify(envelope));},
    readCalendar() {return schedule ? JSON.parse(JSON.stringify(schedule)) : null;},
    refreshCalendar: () => context.refreshCalendarState(),
    poll: () => context.refreshLiveFlightState()
  };
}
module.exports = {createMasterStateService};
