# Homing Beacon subscription foundation — December 9, 2026

Status: engineering candidate on a separate branch. Not a public service or a
production Pi deployment. The approved app appearance and artwork remain.

## Implemented first slice

- Two household instances of the existing production flight-state engine, with
  validated separate home/base/time-zone settings and independent disk state.
- SQLite household/session records. Opaque bearer tokens are hashed at rest,
  expire and can be revoked. The local API derives household identity from the
  session, never a requested household ID. Owner and viewer sessions currently
  share read-only endpoints; there is no self-service provisioning endpoint.
- Durable candidate notification events for actual departure, landed and
  at-gate timestamps. Uniqueness is per household/leg/milestone; timing
  corrections/restarts cannot reinsert the same milestone. Scheduled estimates,
  missing positions and history older than ten minutes don't generate events.
- A fetch wrapper counts actual HTTP attempts, failures and time by provider,
  operation and day. No requests are priced by guessing a fallback percentage;
  URLs, identifiers, tokens and private calendars are not stored in these totals.
  The subscription adapter wires metering into the existing ADSB, FR24 and
  FlightAware services, coalesces concurrent exact-flight queries, copies shared
  results before household use, and rechecks ADSB first after a fallback.
  Sponsor keys can be supplied server-side. No real credentials were used.
  Production hookup and reconciliation against billed resultsets/credits remain
  necessary. It is not a measured production cost report.
- Mobile HTML now includes its veil before remote assets. The console keeps its
  layout but remains invisible/inert until authoritative server state, mounted
  photographic panels, selected visible images, CSS/SVG artwork and fonts are
  ready. Two paint frames settle before reveal. Slow/error cases retain the cover
  and expose retry; an arbitrary elapsed time never reveals unfinished hardware.

## Run locally

Node 22.13+ (SQLite API) or Node 24. Run `npm ci` at the repository root.

```
npm run test:subscription
npm run subscription:demo
```

The fictional API listens on **127.0.0.1:4190**. It prints two one-hour test
bearer tokens. Use each token in an `Authorization: Bearer TOKEN` header to GET
`/api/state`, `/api/settings`, `/api/calendar/upcoming` or `/api/notifications`.
Each household has a different fictional route. No calendar, provider, billing
or push account is contacted. Files live under ignored `runtime/subscription-demo`.
This API intentionally has no browser console, cookies, public signup or TLS;
it is an operator-only engineering preview, not suitable for public exposure.

## Tests and acceptance

`npm run test:subscription` exercises two real state controllers and their HTTP
sessions, cross-household denial, read isolation, expiry/revocation, distinct
persisted checkpoints, notification deduplication across database restart,
actual/estimated/old/future timestamp boundaries and metered HTTP failures.

The standard family browser suite adds a held-back real photographic panel
request: the cover must remain until that panel arrives, then reveal a complete
console. That proof runs on hosted Chromium and WebKit under the existing
verification protocol. Deterministic readiness tests independently exercise
state, image-decode and font waits, plus broken-asset retry. A source test pass
alone is not a real-iPhone visual acceptance.

## Next slices

1. Real account provisioning, owner/viewer invitations, recovery and revocation;
   scoped calendar authorization, encrypted credentials and a durable settings
   store. Today's adapter boundary has no production OAuth/token storage.
2. Global-feed acquisition, measured capacity and billed-credit/resultset
   reconciliation. Per-flight coalescing, metered adapters and primary rechecks
   exist only in the subscription path; no global feed or production fallback
   change has been installed in this slice.
3. Notification preferences, quiet hours, significant-delay/cancellation/
   diversion/homeward rules, device registration, APNs/FCM or Web Push delivery,
   retry/outbox policy and expired-device cleanup. Candidate events are **not
   sent notifications**, and uniqueness in our ledger does not guarantee
   exactly-once delivery by a push provider. At-gate and landed preferences must
   avoid redundant family interruptions. No notifications are sent in this code.
4. Real-device foreground/background/silent/Focus sound tests, fixing the
   reported scratchy/repeated appliance chime separately, and native packaging.
5. Hosted staging, billing, account deletion/export, backups, operating tools
   and a small private beta. Owner approves subscriptions/pricing separately.

Preserve the live Pi and approved design. International chart/weather coverage
and the existing chime defect are not fixed by this foundation.
