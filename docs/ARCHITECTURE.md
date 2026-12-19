# DispatchDesk architecture

## Shape

```text
Bun.serve
  ├─ /                      React SPA via Bun HTML import
  ├─ /api/*                 JSON API
  ├─ /ws                    live bootstrap snapshots (WebSocket)
  ├─ /maplibre-gl-worker.mjs
  └─ data/dispatch.db       application state (bun:sqlite)

qflow SQLiteCheckpointer
  └─ data/qflow-runs.db     run state, approvals, side effects, traces
```

React UI uses `fetch('/api/bootstrap')` for the initial load and reconnects to `/ws` for live snapshots. Every successful mutation publishes a fresh snapshot to all open clients; a 15-second poll and visibility/focus refresh act as fallback. The UI is mobile-first: one active screen at a time, a fixed bottom navigation bar and natural document scrolling so cards are never clipped.

## SQLite tables (application state)

- `riders`: id, name, phone, id_number, license_number, kyc_status, location, color.
- `zones`: id, name, color, `polygon_json`, `pricing_json`.
- `rides`: id, rider_id, client, reason, origin/destination coords + labels, distance, duration, origin/destination zone, fare estimate, payout_status.
- `ride_events`: immutable metric/event snapshots for later price modelling and debugging.
- `ride_payments`: one row per ride (`ride_id` PRIMARY KEY), amount, status, run id, operation id, authorization metadata.

## qflow workflows

### 1. KYC onboarding

`runId = kyc:<riderId>`

```text
LoadRiderNode -> WaitForApprovalNode -> VerifyRiderNode
                                   \-> RejectRiderNode
```

`WaitForApprovalNode` uses `approvalId: "{{riderId}}"`. The manager can approve/reject days later; the run resumes from SQLite.

### 2. Trip logging

`runId = ride:<rideId>`

```text
LoadTripInputNode -> ComputeRideMetricsNode -> ReplaySafeNode(kind=ride) -> done
```

The final node inserts the ride and an event snapshot. `operationId: "{{rideId}}"` means a replay returns the already-inserted ride instead of duplicating it.

### 3. Payout authorization

`runId = payout:<rideId>`

```text
LoadPayoutRideNode -> WaitForApprovalNode -> ReplaySafeNode(kind=payout) -> FinalizePayoutNode
                                        \-> RejectPayoutNode
```

The replay-safe node inserts into `ride_payments` with `ride_id` as a PRIMARY KEY. Two protections apply:

1. qflow reserves `payout:<rideId>` before executing and replays completed results.
2. SQLite rejects a second row for the same ride.

When a real M-Pesa/Bank gateway is added, replace only the `execute()` callback inside the replay-safe node. The durable run id, approval gate, operation id and database uniqueness stay the same.

## Pricing model

Zones store `baseFare`, `perKm`, `minFare` and `multiplier`. A trip uses the higher multiplier of origin/destination zones:

```text
fare = max(minFare, baseFare + distanceKm * perKm * multiplier)
```

Distance currently uses haversine. All computed inputs are stored in `rides` and `ride_events`, so a later model can replace the formula without losing history.

## Free-map choice

See `docs/MAP_PROVIDER.md`. MapLibre + OpenFreeMap gives unlimited-key-free vector tiles based on OSM. Our own zone and trip GeoJSON is first-party data in SQLite.
