# Zombie — DispatchDesk

Zombie is a mobile-first dispatch control app for a Nairobi bike fleet. It is built with Bun, React and [qflow](https://www.npmjs.com/package/@fractal-solutions/qflow), with SQLite for local state and MapLibre + OpenFreeMap for free vector maps.

> Product note: there is no M-Pesa integration. Payouts are local manager authorizations only, and a ride can be authorized once.

## What it does

- **Rider mode**
  - Log a trip from the fullscreen map: search a place, use your current location, or tap the map for pickup/destination.
  - Pick a contracted customer or enter a custom client; reason is preset to delivery.
  - Pick a general pricing plan, or keep the default to use the overall plan/zone pricing. Choosing a contracted customer autofills their plan.
  - See trip history, payout state and rider KYC status.
- **Manager mode**
  - Live map of riders, zones and recent trips, with toggles to show/hide each layer.
  - Draw/edit pricing zones from a bottom drawer.
  - **Manage** section with Riders / Customers / Pricing tabs: edit the overall plan and create reusable plans that are either **fixed rate** (flat amount per trip) or **full configuration** (base fare, per-km, minimum, multiplier).
  - Assign a plan to any contracted customer; riders get it automatically when they select that client.
  - Add riders, approve/reject KYC, authorize/reject payouts.
  - Trips dashboard with distance, fares, duration, payout totals and rider/customer context; inspect payout details in the UI.
- **Live updates** via WebSocket (`/ws`) with a 15-second poll/focus fallback — no manual refresh.

## Requirements

- [Bun](https://bun.sh) 1.4+
- Internet access for OpenFreeMap tiles: `https://tiles.openfreemap.org/styles/liberty`

No Google/Mapbox/MapTiler key is needed.

## Run locally

From the project root:

```powershell
bun install
bun run dev
```

Then open:

- Desktop: <http://localhost:3000>
- Phone on the same Wi‑Fi: <http://10.127.79.188:3000> (or the LAN IP printed in the terminal)

The dev server binds to `0.0.0.0` by default so phones on the same network can connect. If Windows Firewall blocks it, allow inbound TCP port 3000.

Useful scripts:

```powershell
bun run dev        # bun --hot src/index.ts
bun run start      # bun src/index.ts
bun run build      # frontend production bundle in dist/
bun run typecheck  # tsc --noEmit
```

## Configuration

Environment variables (all optional):

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Server bind host. Set `HOST=127.0.0.1` to limit to local machine. |
| `PORT` | `3000` | HTTP/WebSocket port. |
| `DISPATCH_DB` | `data/dispatch.db` | App SQLite database. |
| `QFLOW_DB` | `data/qflow-runs.db` | Durable workflow checkpoints. |

Example (PowerShell):

```powershell
$env:PORT=4000
$env:DISPATCH_DB="data/demo-dispatch.db"
bun run dev
```

## Seeding / demo data

Seeding runs automatically on first start (only when tables are empty):

- Zones: CBD, Westlands, Kilimani, Eastleigh, Industrial Area, South C
- Riders: Wanjiku Njeri, Brian Otieno, Asha Mohamed, Kiptoo Chemutai, Peter Mwangi (KYC verified)
- Customers: Java House, Yaya Centre Pharmacy, I&M Bank Tower, Sarit Centre
- Pricing plans: Flat 450 (fixed), Express (full), Budget (full); overall plan defaults to `80 + 35/km`, minimum `120`
- Trips: six realistic Nairobi deliveries; one pre-authorized payout

The seeded data is for demo purposes. Zones are approximate and meant to be edited from the map.

### Reset to a clean seed

Stop the server, delete the database files, then start again:

```powershell
Remove-Item data\dispatch.db, data\qflow-runs.db -Force -ErrorAction SilentlyContinue
bun run dev
```

Do **not** delete these files if you want to keep live test data. Deleting `data/dispatch.db` removes riders, trips, zones, customers and payments; deleting `data/qflow-runs.db` removes workflow/approval checkpoints.

## How the app is organized

- `src/index.ts` — Bun HTTP/WebSocket server, REST endpoints, LAN URL logging, local place search.
- `src/frontend/App.tsx` — mobile app shell, role switcher, map drawers, trip/payout/queue/rider/zone views.
- `src/frontend/MapView.tsx` — MapLibre map, rider markers, zones, routes, draft polygon.
- `src/frontend/styles.css` — single app design system/stylesheet.
- `src/lib/db.ts` — SQLite schema, queries, seed data.
- `src/lib/geo.ts` — haversine distance, zone detection, fare/pricing helpers.
- `src/qflow/flows.ts` — internal durable workflows and replay-safe side effects.

Internally, qflow runs durable workflows (`kyc:<riderId>`, `ride:<rideId>`, `payout:<rideId>`). These implementation details are intentionally not shown in the UI.

## Payout model

- No payment gateway.
- `/api/payouts/start` starts a manager approval request.
- `/api/payouts/approve` resumes the workflow, writes `ride_payments` and marks the ride `authorized`.
- Idempotency is enforced by `ride_payments.ride_id PRIMARY KEY` plus qflow `ReplaySafeNode`, so the same ride cannot be paid twice.

## License

MIT
