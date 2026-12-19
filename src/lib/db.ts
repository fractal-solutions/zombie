import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import {
  computeRideMetrics,
  zoneFromRecord,
  DEFAULT_PRICING,
  type LngLat,
  type PricingPlan,
  type ZoneRecord,
} from "./geo";

const dbPath = process.env.DISPATCH_DB ?? path.join(process.cwd(), "data", "dispatch.db");
mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

db.exec(`
  CREATE TABLE IF NOT EXISTS riders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    id_number TEXT,
    license_number TEXT,
    kyc_status TEXT NOT NULL DEFAULT 'pending',
    kyc_run_id TEXT,
    lat REAL,
    lng REAL,
    online INTEGER NOT NULL DEFAULT 1,
    color TEXT NOT NULL DEFAULT '#22c55e',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS zones (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    polygon_json TEXT NOT NULL,
    pricing_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS rides (
    id TEXT PRIMARY KEY,
    rider_id TEXT NOT NULL REFERENCES riders(id),
    client TEXT NOT NULL,
    reason TEXT NOT NULL,
    origin_lat REAL NOT NULL,
    origin_lng REAL NOT NULL,
    destination_lat REAL NOT NULL,
    destination_lng REAL NOT NULL,
    origin_label TEXT,
    destination_label TEXT,
    distance_km REAL NOT NULL,
    duration_min REAL NOT NULL,
    origin_zone_id TEXT,
    destination_zone_id TEXT,
    estimated_fare REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'logged',
    payout_status TEXT NOT NULL DEFAULT 'unpaid',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ride_events (
    id TEXT PRIMARY KEY,
    ride_id TEXT NOT NULL REFERENCES rides(id),
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ride_payments (
    ride_id TEXT PRIMARY KEY REFERENCES rides(id),
    amount REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'authorized',
    run_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    authorized_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pricing_plans (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'full',
    fixed_rate REAL NOT NULL DEFAULT 0,
    base_fare REAL NOT NULL DEFAULT 80,
    per_km REAL NOT NULL DEFAULT 35,
    min_fare REAL NOT NULL DEFAULT 120,
    multiplier REAL NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS rides_rider_idx ON rides(rider_id);
  CREATE INDEX IF NOT EXISTS ride_events_ride_idx ON ride_events(ride_id);
`);

export type Rider = {
  id: string;
  name: string;
  phone: string;
  id_number: string | null;
  license_number: string | null;
  kyc_status: "pending" | "verified" | "rejected";
  kyc_run_id: string | null;
  lat: number | null;
  lng: number | null;
  online: number;
  color: string;
  created_at?: string;
};

export type Ride = {
  id: string;
  rider_id: string;
  client: string;
  reason: string;
  origin_lat: number;
  origin_lng: number;
  destination_lat: number;
  destination_lng: number;
  origin_label: string | null;
  destination_label: string | null;
  distance_km: number;
  duration_min: number;
  origin_zone_id: string | null;
  destination_zone_id: string | null;
  estimated_fare: number;
  pricing_plan_id: string | null;
  pricing_plan_name: string | null;
  pricing_kind: string | null;
  status: string;
  payout_status: string;
  created_at?: string;
};

export type RideInput = Omit<
  Ride,
  "status" | "payout_status" | "created_at"
> & {
  status?: string;
  payout_status?: string;
};

export type Payment = {
  ride_id: string;
  amount: number;
  status: string;
  run_id: string;
  operation_id: string;
  authorized_by: string | null;
  created_at?: string;
};

export type Customer = {
  id: string;
  name: string;
  phone: string | null;
  note: string | null;
  plan_id: string | null;
  created_at?: string;
};

type ZoneRow = ZoneRecord;

type PricingRow = {
  id: string;
  name: string;
  kind: "full" | "fixed";
  fixed_rate: number;
  base_fare: number;
  per_km: number;
  min_fare: number;
  multiplier: number;
  created_at?: string;
};

const all = <T>(sql: string, ...params: any[]): T[] =>
  db.query(sql).all(...params) as T[];
const one = <T>(sql: string, ...params: any[]): T | null =>
  (db.query(sql).get(...params) as T | undefined) ?? null;

/** Keep databases created before pricing plans usable. */
function ensureColumn(table: string, column: string, definition: string) {
  const columns = all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
ensureColumn("customers", "plan_id", "TEXT");
ensureColumn("rides", "pricing_plan_id", "TEXT");
ensureColumn("rides", "pricing_plan_name", "TEXT");
ensureColumn("rides", "pricing_kind", "TEXT");

export function listZones() {
  return all<ZoneRow>("SELECT * FROM zones ORDER BY name").map(zoneFromRecord);
}

export function getZone(id: string) {
  const row = one<ZoneRow>("SELECT * FROM zones WHERE id = ?", id);
  return row ? zoneFromRecord(row) : null;
}

export function insertZone(input: {
  id?: string;
  name: string;
  color: string;
  polygon: LngLat[];
  pricing: { baseFare: number; perKm: number; minFare: number; multiplier: number };
}) {
  const id = input.id ?? crypto.randomUUID();
  db.query(
    `INSERT INTO zones (id, name, color, polygon_json, pricing_json)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       color = excluded.color,
       polygon_json = excluded.polygon_json,
       pricing_json = excluded.pricing_json`,
  ).run(
    id,
    input.name,
    input.color,
    JSON.stringify(input.polygon),
    JSON.stringify(input.pricing),
  );
  return getZone(id)!;
}

export function deleteZone(id: string) {
  return db.query("DELETE FROM zones WHERE id = ?").run(id).changes > 0;
}

export function listRiders() {
  return all<Rider>("SELECT * FROM riders ORDER BY created_at, name");
}

export function getRider(id: string) {
  return one<Rider>("SELECT * FROM riders WHERE id = ?", id);
}

export function insertRider(input: {
  id?: string;
  name: string;
  phone: string;
  id_number?: string | null;
  license_number?: string | null;
  lat?: number | null;
  lng?: number | null;
  color?: string;
  kyc_status?: "pending" | "verified" | "rejected";
  kyc_run_id?: string | null;
}) {
  const id = input.id ?? crypto.randomUUID();
  db.query(
    `INSERT INTO riders (
      id, name, phone, id_number, license_number, kyc_status, kyc_run_id,
      lat, lng, online, color
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
  ).run(
    id,
    input.name,
    input.phone,
    input.id_number ?? null,
    input.license_number ?? null,
    input.kyc_status ?? "pending",
    input.kyc_run_id ?? null,
    input.lat ?? null,
    input.lng ?? null,
    input.color ?? "#22c55e",
  );
  return getRider(id)!;
}

export function setRiderKyc(id: string, status: Rider["kyc_status"]) {
  db.query("UPDATE riders SET kyc_status = ? WHERE id = ?").run(status, id);
  return getRider(id);
}

export function setRiderLocation(id: string, lat: number, lng: number) {
  db.query("UPDATE riders SET lat = ?, lng = ?, online = 1 WHERE id = ?").run(lat, lng, id);
  return getRider(id);
}

/** Removes a rider together with their trips, events and payout records. */
export function deleteRider(id: string) {
  db.query(
    "DELETE FROM ride_payments WHERE ride_id IN (SELECT id FROM rides WHERE rider_id = ?)",
  ).run(id);
  db.query(
    "DELETE FROM ride_events WHERE ride_id IN (SELECT id FROM rides WHERE rider_id = ?)",
  ).run(id);
  db.query("DELETE FROM rides WHERE rider_id = ?").run(id);
  return db.query("DELETE FROM riders WHERE id = ?").run(id).changes > 0;
}

export function listRides(limit = 100) {
  return all<Ride>("SELECT * FROM rides ORDER BY created_at DESC, rowid DESC LIMIT ?", limit);
}

export function getRide(id: string) {
  return one<Ride>("SELECT * FROM rides WHERE id = ?", id);
}

export function insertRide(input: RideInput) {
  db.query(
    `INSERT INTO rides (
      id, rider_id, client, reason,
      origin_lat, origin_lng, destination_lat, destination_lng,
      origin_label, destination_label,
      distance_km, duration_min, origin_zone_id, destination_zone_id,
      estimated_fare, pricing_plan_id, pricing_plan_name, pricing_kind,
      status, payout_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.rider_id,
    input.client,
    input.reason,
    input.origin_lat,
    input.origin_lng,
    input.destination_lat,
    input.destination_lng,
    input.origin_label ?? null,
    input.destination_label ?? null,
    input.distance_km,
    input.duration_min,
    input.origin_zone_id ?? null,
    input.destination_zone_id ?? null,
    input.estimated_fare,
    input.pricing_plan_id ?? null,
    input.pricing_plan_name ?? null,
    input.pricing_kind ?? null,
    input.status ?? "logged",
    input.payout_status ?? "unpaid",
  );
  return getRide(input.id)!;
}

export function insertRideEvent(event: {
  id?: string;
  ride_id: string;
  event_type: string;
  payload: unknown;
}) {
  const id = event.id ?? crypto.randomUUID();
  db.query(
    "INSERT INTO ride_events (id, ride_id, event_type, payload_json) VALUES (?, ?, ?, ?)",
  ).run(id, event.ride_id, event.event_type, JSON.stringify(event.payload));
  return id;
}

export function listRideEvents(rideId?: string, limit = 200) {
  return rideId
    ? all<{ id: string; ride_id: string; event_type: string; payload_json: string; created_at?: string }>(
        "SELECT * FROM ride_events WHERE ride_id = ? ORDER BY created_at DESC LIMIT ?",
        rideId,
        limit,
      )
    : all<{ id: string; ride_id: string; event_type: string; payload_json: string; created_at?: string }>(
        "SELECT * FROM ride_events ORDER BY created_at DESC LIMIT ?",
        limit,
      );
}

export function setRidePayoutStatus(rideId: string, status: string) {
  db.query("UPDATE rides SET payout_status = ? WHERE id = ?").run(status, rideId);
  return getRide(rideId);
}

export function insertPayment(input: {
  ride_id: string;
  amount: number;
  run_id: string;
  operation_id: string;
  authorized_by?: string | null;
}) {
  db.query(
    `INSERT INTO ride_payments (
      ride_id, amount, status, run_id, operation_id, authorized_by
    ) VALUES (?, ?, 'authorized', ?, ?, ?)`,
  ).run(
    input.ride_id,
    input.amount,
    input.run_id,
    input.operation_id,
    input.authorized_by ?? "manager",
  );
  return getPayment(input.ride_id)!;
}

export function getPayment(rideId: string) {
  return one<Payment>("SELECT * FROM ride_payments WHERE ride_id = ?", rideId);
}

export function listPayments(limit = 100) {
  return all<Payment>("SELECT * FROM ride_payments ORDER BY created_at DESC LIMIT ?", limit);
}

export function metricsSummary() {
  const rides = listRides(10000);
  const count = rides.length;
  const totalDistance = rides.reduce((sum, ride) => sum + ride.distance_km, 0);
  const totalFare = rides.reduce((sum, ride) => sum + ride.estimated_fare, 0);
  const byZone: Record<string, number> = {};
  for (const ride of rides) {
    const key = ride.destination_zone_id ?? "outside-zone";
    byZone[key] = (byZone[key] ?? 0) + 1;
  }
  return {
    rideCount: count,
    totalDistanceKm: Number(totalDistance.toFixed(1)),
    avgDistanceKm: count ? Number((totalDistance / count).toFixed(2)) : 0,
    avgFare: count ? Math.round(totalFare / count) : 0,
    totalEstimatedFare: Math.round(totalFare),
    byDestinationZone: byZone,
  };
}

/* --- Pricing plans --- */

function planFromRow(row: PricingRow): PricingPlan {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind === "fixed" ? "fixed" : "full",
    fixedRate: row.fixed_rate,
    baseFare: row.base_fare,
    perKm: row.per_km,
    minFare: row.min_fare,
    multiplier: row.multiplier,
  };
}

export function listPricingPlans() {
  return all<PricingRow>("SELECT * FROM pricing_plans ORDER BY name").map(planFromRow);
}

export function getPricingPlan(id: string) {
  const row = one<PricingRow>("SELECT * FROM pricing_plans WHERE id = ?", id);
  return row ? planFromRow(row) : null;
}

export function insertPricingPlan(input: {
  id?: string;
  name: string;
  kind: "full" | "fixed";
  fixedRate?: number;
  baseFare?: number;
  perKm?: number;
  minFare?: number;
  multiplier?: number;
}) {
  const id = input.id ?? crypto.randomUUID();
  const kind = input.kind === "fixed" ? "fixed" : "full";
  db.query(
    `INSERT INTO pricing_plans (id, name, kind, fixed_rate, base_fare, per_km, min_fare, multiplier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name=excluded.name, kind=excluded.kind, fixed_rate=excluded.fixed_rate,
       base_fare=excluded.base_fare, per_km=excluded.per_km,
       min_fare=excluded.min_fare, multiplier=excluded.multiplier`,
  ).run(
    id,
    input.name.trim(),
    kind,
    Math.max(0, Number(input.fixedRate ?? 0) || 0),
    Math.max(0, Number(input.baseFare ?? DEFAULT_PRICING.baseFare) || 0),
    Math.max(0, Number(input.perKm ?? DEFAULT_PRICING.perKm) || 0),
    Math.max(0, Number(input.minFare ?? DEFAULT_PRICING.minFare) || 0),
    Number(input.multiplier ?? 1) || 1,
  );
  return getPricingPlan(id)!;
}

export function deletePricingPlan(id: string) {
  db.query("UPDATE customers SET plan_id = NULL WHERE plan_id = ?").run(id);
  return db.query("DELETE FROM pricing_plans WHERE id = ?").run(id).changes > 0;
}

export function getOverallPricing(): PricingPlan {
  const row = one<{ value: string }>("SELECT value FROM settings WHERE key = 'overall_pricing'");
  if (!row) return { ...DEFAULT_PRICING };
  try {
    const parsed = JSON.parse(row.value) as Partial<PricingPlan>;
    return { ...DEFAULT_PRICING, ...parsed, kind: "full", fixedRate: 0 };
  } catch {
    return { ...DEFAULT_PRICING };
  }
}

export function setOverallPricing(plan: Partial<PricingPlan>) {
  const value: PricingPlan = {
    ...getOverallPricing(),
    baseFare: Math.max(0, Number(plan.baseFare ?? 0) || 0),
    perKm: Math.max(0, Number(plan.perKm ?? 0) || 0),
    minFare: Math.max(0, Number(plan.minFare ?? 0) || 0),
    multiplier: Number(plan.multiplier ?? 1) || 1,
  };
  db.query(
    "INSERT INTO settings (key, value) VALUES ('overall_pricing', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
  ).run(JSON.stringify(value));
  return value;
}

/* --- Contracted customers --- */

export function listCustomers() {
  return all<Customer>("SELECT * FROM customers ORDER BY name");
}

export function getCustomer(id: string) {
  return one<Customer>("SELECT * FROM customers WHERE id = ?", id);
}

export function findCustomerByName(name: string) {
  const trimmed = name.trim().toLowerCase();
  return all<Customer>("SELECT * FROM customers").find((c) => c.name.trim().toLowerCase() === trimmed) ?? null;
}

export function insertCustomer(input: {
  id?: string;
  name: string;
  phone?: string | null;
  note?: string | null;
  planId?: string | null;
}) {
  const id = input.id ?? crypto.randomUUID();
  db.query(
    `INSERT INTO customers (id, name, phone, note, plan_id) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name=excluded.name, phone=excluded.phone, note=excluded.note, plan_id=excluded.plan_id`,
  ).run(id, input.name.trim(), input.phone?.trim() || null, input.note?.trim() || null, input.planId || null);
  return getCustomer(id)!;
}

export function setCustomerPlan(id: string, planId: string | null) {
  db.query("UPDATE customers SET plan_id = ? WHERE id = ?").run(planId || null, id);
  return getCustomer(id);
}

export function deleteCustomer(id: string) {
  return db.query("DELETE FROM customers WHERE id = ?").run(id).changes > 0;
}

function seed() {
  if (!one<{ key: string }>("SELECT key FROM settings WHERE key = 'overall_pricing'")) {
    setOverallPricing(DEFAULT_PRICING);
  }
  if (all<{ count: number }>("SELECT COUNT(*) AS count FROM pricing_plans")[0].count === 0) {
    insertPricingPlan({
      id: "plan-flat-450",
      name: "Flat 450",
      kind: "fixed",
      fixedRate: 450,
    });
    insertPricingPlan({
      id: "plan-express",
      name: "Express",
      kind: "full",
      baseFare: 120,
      perKm: 45,
      minFare: 200,
      multiplier: 1.25,
    });
    insertPricingPlan({
      id: "plan-budget",
      name: "Budget",
      kind: "full",
      baseFare: 60,
      perKm: 28,
      minFare: 90,
      multiplier: 0.9,
    });
  }
  if (all<{ count: number }>("SELECT COUNT(*) AS count FROM customers")[0].count === 0) {
    [
      ["cust-java", "Java House", "+254 20 444 0000", "Cafe chain", "plan-flat-450"],
      ["cust-yaya", "Yaya Centre Pharmacy", "+254 20 387 0000", "Pharmacy deliveries", null],
      ["cust-im", "I&M Bank Tower", "+254 20 322 1000", "Corporate documents", "plan-express"],
      ["cust-sarit", "Sarit Centre", "+254 20 374 0000", "Mall office deliveries", null],
    ].forEach(([id, name, phone, note, planId]) =>
      insertCustomer({ id: id as string, name: name as string, phone: phone as string, note: note as string, planId: planId as string | null }),
    );
  }
  if (all<{ count: number }>("SELECT COUNT(*) AS count FROM zones")[0].count === 0) {
    insertZone({
      id: "zone-cbd",
      name: "CBD",
      color: "#f97316",
      polygon: [
        [36.812, -1.296], [36.836, -1.296], [36.838, -1.278], [36.816, -1.274], [36.812, -1.296],
      ],
      pricing: { baseFare: 100, perKm: 42, minFare: 150, multiplier: 1.35 },
    });
    insertZone({
      id: "zone-westlands",
      name: "Westlands",
      color: "#3b82f6",
      polygon: [
        [36.788, -1.272], [36.826, -1.274], [36.829, -1.250], [36.792, -1.247], [36.788, -1.272],
      ],
      pricing: { baseFare: 90, perKm: 38, minFare: 140, multiplier: 1.2 },
    });
    insertZone({
      id: "zone-kilimani",
      name: "Kilimani",
      color: "#a855f7",
      polygon: [
        [36.778, -1.302], [36.819, -1.300], [36.822, -1.276], [36.782, -1.274], [36.778, -1.302],
      ],
      pricing: { baseFare: 85, perKm: 36, minFare: 130, multiplier: 1.1 },
    });
    insertZone({
      id: "zone-eastleigh",
      name: "Eastleigh",
      color: "#eab308",
      polygon: [
        [36.831, -1.294], [36.863, -1.290], [36.866, -1.266], [36.833, -1.268], [36.831, -1.294],
      ],
      pricing: { baseFare: 80, perKm: 34, minFare: 120, multiplier: 1.0 },
    });
    insertZone({
      id: "zone-industrial",
      name: "Industrial Area",
      color: "#14b8a6",
      polygon: [
        [36.838, -1.322], [36.880, -1.318], [36.884, -1.296], [36.842, -1.300], [36.838, -1.322],
      ],
      pricing: { baseFare: 75, perKm: 31, minFare: 110, multiplier: 0.9 },
    });
    insertZone({
      id: "zone-southc",
      name: "South C",
      color: "#ec4899",
      polygon: [
        [36.775, -1.324], [36.815, -1.322], [36.820, -1.302], [36.779, -1.300], [36.775, -1.324],
      ],
      pricing: { baseFare: 78, perKm: 32, minFare: 115, multiplier: 0.95 },
    });
  }

  if (all<{ count: number }>("SELECT COUNT(*) AS count FROM riders")[0].count === 0) {
    [
      ["rider-wnj", "Wanjiku Njeri", "+254 712 340 118", "34127890", "DL-0742-NRB", 36.8219, -1.2865, "#2f855a"],
      ["rider-bot", "Brian Otieno", "+254 723 551 904", "29744106", "DL-1108-NRB", 36.8048, -1.2642, "#3b82f6"],
      ["rider-amd", "Asha Mohamed", "+254 710 882 315", "33219054", "DL-0963-NRB", 36.8385, -1.2812, "#d97757"],
      ["rider-kch", "Kiptoo Chemutai", "+254 701 667 442", "31800572", "DL-0521-NRB", 36.7862, -1.3008, "#7c6f9b"],
      ["rider-pmw", "Peter Mwangi", "+254 734 209 776", "28566319", "DL-1337-NRB", 36.8621, -1.3072, "#0f766e"],
    ].forEach((r) =>
      insertRider({
        id: r[0] as string,
        name: r[1] as string,
        phone: r[2] as string,
        id_number: r[3] as string,
        license_number: r[4] as string,
        lng: r[5] as number,
        lat: r[6] as number,
        color: r[7] as string,
        kyc_status: "verified",
      }),
    );
  }

  if (all<{ count: number }>("SELECT COUNT(*) AS count FROM rides")[0].count === 0) {
    const zones = listZones();
    const seedTrips: Array<{
      id: string;
      rider_id: string;
      client: string;
      reason: string;
      origin: LngLat;
      destination: LngLat;
      origin_label: string;
      destination_label: string;
      payout_status?: string;
    }> = [
      {
        id: "ride-1001", rider_id: "rider-wnj", client: "Java House Kimathi", reason: "Lunch order delivery",
        origin: [36.8219, -1.2865], destination: [36.8288, -1.2818],
        origin_label: "Kimathi Street", destination_label: "Pangani", payout_status: "authorized",
      },
      {
        id: "ride-1002", rider_id: "rider-bot", client: "Sarit Centre office", reason: "Document drop-off",
        origin: [36.8048, -1.2642], destination: [36.8006, -1.2625],
        origin_label: "Westlands", destination_label: "Sarit Centre",
      },
      {
        id: "ride-1003", rider_id: "rider-amd", client: "Yaya Centre pharmacy", reason: "Prescription pickup",
        origin: [36.7926, -1.2928], destination: [36.7874, -1.3001],
        origin_label: "Yaya Centre", destination_label: "Kilimani",
      },
      {
        id: "ride-1004", rider_id: "rider-kch", client: "AutoXpress Enterprise Rd", reason: "Parts delivery",
        origin: [36.8238, -1.2998], destination: [36.8565, -1.3086],
        origin_label: "South B", destination_label: "Industrial Area",
      },
      {
        id: "ride-1005", rider_id: "rider-pmw", client: "Mama Oliech Restaurant", reason: "Customer order",
        origin: [36.7840, -1.3004], destination: [36.8062, -1.3155],
        origin_label: "Kilimani", destination_label: "South C",
      },
      {
        id: "ride-1006", rider_id: "rider-wnj", client: "I&M Bank Tower", reason: "Envelope delivery",
        origin: [36.8201, -1.2849], destination: [36.8142, -1.2802],
        origin_label: "CBD", destination_label: "University Way",
      },
    ];

    for (const trip of seedTrips) {
      const metrics = computeRideMetrics({
        origin: trip.origin,
        destination: trip.destination,
        zones,
      });
      insertRide({
        id: trip.id,
        rider_id: trip.rider_id,
        client: trip.client,
        reason: trip.reason,
        origin_lat: trip.origin[1],
        origin_lng: trip.origin[0],
        destination_lat: trip.destination[1],
        destination_lng: trip.destination[0],
        origin_label: trip.origin_label,
        destination_label: trip.destination_label,
        distance_km: metrics.distanceKm,
        duration_min: metrics.durationMin,
        origin_zone_id: metrics.originZoneId,
        destination_zone_id: metrics.destinationZoneId,
        estimated_fare: metrics.estimatedFare,
        pricing_plan_id: null,
        pricing_plan_name: null,
        pricing_kind: null,
        payout_status: trip.payout_status ?? "unpaid",
      });
      insertRideEvent({
        ride_id: trip.id,
        event_type: "ride_seeded",
        payload: metrics,
      });
      if (trip.payout_status === "authorized") {
        insertPayment({
          ride_id: trip.id,
          amount: metrics.estimatedFare,
          run_id: `payout:${trip.id}`,
          operation_id: `payout:${trip.id}`,
        });
      }
      setRiderLocation(trip.rider_id, trip.destination[1], trip.destination[0]);
    }
  }
}

seed();
