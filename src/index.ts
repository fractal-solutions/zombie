import path from "node:path";
import os from "node:os";
import appHtml from "./index.html";
import {
  deleteCustomer,
  deletePricingPlan,
  deleteRider,
  deleteZone,
  getOverallPricing,
  getPayment,
  getRide,
  insertCustomer,
  insertPricingPlan,
  insertRider,
  insertZone,
  listCustomers,
  listPayments,
  listPricingPlans,
  listRideEvents,
  listRiders,
  listRides,
  listZones,
  metricsSummary,
  setCustomerPlan,
  setOverallPricing,
  setRiderLocation,
} from "./lib/db";
import type { LngLat } from "./lib/geo";
import {
  decideApproval,
  getRunTrace,
  listPendingApprovals,
  listRecentRuns,
  startOnboarding,
  startPayout,
  startTripFlow,
} from "./qflow/flows";

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";

function json(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function fail(message: string, status = 400) {
  return json({ ok: false, error: message }, status);
}

async function body<T = Record<string, any>>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new Error("Invalid JSON body");
  }
}

function asLngLat(value: unknown, label: string): LngLat {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new Error(`${label} must be [lng, lat]`);
  }
  const [lng, lat] = value.map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
    throw new Error(`${label} must contain numbers`);
  }
  return [lng, lat];
}

const NAIROBI_PLACES: Array<{ name: string; area: string; lng: number; lat: number }> = [
  { name: "CBD / Kencom", area: "Nairobi CBD", lng: 36.8252, lat: -1.2864 },
  { name: "GPO Nairobi", area: "Nairobi CBD", lng: 36.8196, lat: -1.2852 },
  { name: "KICC", area: "Nairobi CBD", lng: 36.8227, lat: -1.2887 },
  { name: "University Way", area: "Nairobi CBD", lng: 36.8142, lat: -1.2802 },
  { name: "Kimathi Street", area: "Nairobi CBD", lng: 36.8219, lat: -1.2842 },
  { name: "Westlands", area: "Westlands", lng: 36.8048, lat: -1.2676 },
  { name: "Sarit Centre", area: "Westlands", lng: 36.8006, lat: -1.2625 },
  { name: "Westgate Mall", area: "Westlands", lng: 36.8034, lat: -1.2679 },
  { name: "Parklands", area: "Parklands", lng: 36.8136, lat: -1.2612 },
  { name: "Kilimani", area: "Kilimani", lng: 36.7862, lat: -1.2921 },
  { name: "Yaya Centre", area: "Kilimani", lng: 36.7926, lat: -1.2928 },
  { name: "Adams Arcade", area: "Kilimani", lng: 36.7801, lat: -1.3008 },
  { name: "Lavington", area: "Lavington", lng: 36.7698, lat: -1.2798 },
  { name: "Junction Mall", area: "Lavington", lng: 36.7633, lat: -1.2987 },
  { name: "Upper Hill", area: "Upper Hill", lng: 36.8177, lat: -1.2995 },
  { name: "Community", area: "Upper Hill", lng: 36.8162, lat: -1.3024 },
  { name: "Eastleigh", area: "Eastleigh", lng: 36.8508, lat: -1.2762 },
  { name: "Pangani", area: "Pangani", lng: 36.8388, lat: -1.2734 },
  { name: "Ngara", area: "Ngara", lng: 36.8298, lat: -1.2748 },
  { name: "Industrial Area", area: "Industrial Area", lng: 36.8565, lat: -1.3086 },
  { name: "Enterprise Road", area: "Industrial Area", lng: 36.8442, lat: -1.3105 },
  { name: "South B", area: "South B", lng: 36.8338, lat: -1.3102 },
  { name: "South C", area: "South C", lng: 36.8255, lat: -1.3162 },
  { name: "Nairobi West", area: "Nairobi West", lng: 36.8178, lat: -1.3085 },
  { name: "Langata Road", area: "Langata", lng: 36.7991, lat: -1.3340 },
  { name: "Karen", area: "Karen", lng: 36.7072, lat: -1.3197 },
  { name: "Gigiri", area: "Gigiri", lng: 36.8132, lat: -1.2344 },
  { name: "UN Avenue", area: "Gigiri", lng: 36.8166, lat: -1.2328 },
  { name: "Two Rivers", area: "Runda", lng: 36.7946, lat: -1.2107 },
  { name: "Runda", area: "Runda", lng: 36.8062, lat: -1.2187 },
  { name: "Thika Road Mall", area: "Kasarani", lng: 36.8870, lat: -1.2195 },
  { name: "Kasarani", area: "Kasarani", lng: 36.8984, lat: -1.2218 },
  { name: "Embakasi", area: "Embakasi", lng: 36.8952, lat: -1.3237 },
  { name: "JKIA", area: "Embakasi", lng: 36.9278, lat: -1.3192 },
  { name: "Donholm", area: "Donholm", lng: 36.8965, lat: -1.2931 },
  { name: "Buruburu", area: "Buruburu", lng: 36.8772, lat: -1.2842 },
  { name: "Hurlingham", area: "Hurlingham", lng: 36.7927, lat: -1.2944 },
  { name: "Kileleshwa", area: "Kileleshwa", lng: 36.7812, lat: -1.2787 },
  { name: "Gikomba Market", area: "Gikomba", lng: 36.8402, lat: -1.2861 },
  { name: "Muthaiga", area: "Muthaiga", lng: 36.8338, lat: -1.2547 },
];

type Place = { name: string; area: string; lng: number; lat: number };
const placeCache = new Map<string, { at: number; places: Place[] }>();

function localPlaces(query: string): Place[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return NAIROBI_PLACES.slice(0, 8);
  return NAIROBI_PLACES
    .map((place) => {
      const name = place.name.toLowerCase();
      const hay = `${name} ${place.area.toLowerCase()}`;
      const score = tokens.reduce((total, token) => {
        if (name.startsWith(token)) return total + 4;
        if (name.includes(token)) return total + 2;
        return hay.includes(token) ? total + 1 : total;
      }, 0);
      return { place, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map((entry) => entry.place);
}

async function remotePlaces(query: string): Promise<Place[]> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&countrycodes=ke&accept-language=en&q=${encodeURIComponent(`${query}, Nairobi, Kenya`)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "DispatchDesk/1.0 (Nairobi bike dispatch)" },
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) return [];
  const rows = (await res.json()) as Array<{
    name?: string;
    display_name?: string;
    lat?: string;
    lon?: string;
    address?: Record<string, string>;
  }>;
  return rows
    .map((row) => {
      const address = row.address ?? {};
      const area = address.suburb ?? address.neighbourhood ?? address.city_district
        ?? address.quarter ?? address.village ?? address.town ?? address.county ?? "Nairobi";
      const name = row.name?.trim() || row.display_name?.split(",")[0]?.trim() || query;
      const lng = Number(row.lon);
      const lat = Number(row.lat);
      return { name, area, lng, lat };
    })
    .filter((place) => Number.isFinite(place.lng) && Number.isFinite(place.lat));
}

async function searchPlaces(query: string): Promise<Place[]> {
  const q = query.trim();
  if (!q) return localPlaces("");
  const local = localPlaces(q);
  if (q.length < 3 || local.length >= 3) return local;

  const key = q.toLowerCase();
  const cached = placeCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.places;

  try {
    const remote = await remotePlaces(q);
    const seen = new Set(remote.map((p) => `${p.name.toLowerCase()}|${p.area.toLowerCase()}`));
    const places = [...remote, ...local.filter((p) => !seen.has(`${p.name.toLowerCase()}|${p.area.toLowerCase()}`))].slice(0, 8);
    placeCache.set(key, { at: Date.now(), places });
    return places;
  } catch {
    return local;
  }
}

function bootstrap() {
  return {
    riders: listRiders(),
    zones: listZones(),
    rides: listRides(10000),
    payments: listPayments(10000),
    customers: listCustomers(),
    pricing: { overall: getOverallPricing(), plans: listPricingPlans() },
    events: listRideEvents(undefined, 200),
    approvals: listPendingApprovals(),
    runs: listRecentRuns(),
    metrics: metricsSummary(),
    serverTime: new Date().toISOString(),
  };
}

const liveClients = new Set<any>();

function liveMessage() {
  return JSON.stringify({ type: "bootstrap", data: bootstrap(), at: Date.now() });
}

function broadcast() {
  const message = liveMessage();
  for (const client of liveClients) {
    if (client.readyState === 1) client.send(message);
  }
}

/** Successful mutations publish a fresh snapshot so every open device updates. */
function changed(body: unknown, status = 200) {
  queueMicrotask(broadcast);
  return json(body, status);
}

let server: any = null;
server = Bun.serve({
  hostname,
  port,
  routes: {
    "/*": appHtml,
    "/ws": (req) => (server.upgrade(req) ? undefined : fail("WebSocket upgrade failed", 500)),
    "/maplibre-gl-worker.mjs": async () => {
      const file = Bun.file(
        path.join(process.cwd(), "node_modules", "maplibre-gl", "dist", "maplibre-gl-worker.mjs"),
      );
      if (!(await file.exists())) return fail("MapLibre worker not found", 404);
      return new Response(file, {
        headers: { "Content-Type": "text/javascript; charset=utf-8" },
      });
    },
    "/api/bootstrap": () => json(bootstrap()),
    "/api/health": () => json({ ok: true, db: process.env.DISPATCH_DB ?? "data/dispatch.db" }),
    "/api/trace/:runId": (req) => json(getRunTrace(req.params.runId)),
    "/api/places": async (req) => json({ ok: true, places: await searchPlaces(new URL(req.url).searchParams.get("q") ?? "") }),
    "/api/payments": () => json({ ok: true, payments: listPayments(200) }),
    "/api/pricing": () => json({ ok: true, overall: getOverallPricing(), plans: listPricingPlans() }),
    "/api/pricing/overall": async (req) => {
      try {
        const input = await body(req);
        const overall = setOverallPricing({
          baseFare: Number(input.baseFare),
          perKm: Number(input.perKm),
          minFare: Number(input.minFare),
          multiplier: Number(input.multiplier),
        });
        return changed({ ok: true, overall });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/pricing/plans": {
      GET: () => json({ ok: true, plans: listPricingPlans() }),
      POST: async (req) => {
        try {
          const input = await body(req);
          const name = String(input.name ?? "").trim();
          if (!name) return fail("name is required");
          const plan = insertPricingPlan({
            id: input.id ? String(input.id) : undefined,
            name,
            kind: input.kind === "fixed" ? "fixed" : "full",
            fixedRate: Number(input.fixedRate ?? 0),
            baseFare: Number(input.baseFare ?? 80),
            perKm: Number(input.perKm ?? 35),
            minFare: Number(input.minFare ?? 120),
            multiplier: Number(input.multiplier ?? 1),
          });
          return changed({ ok: true, plan }, 201);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    "/api/pricing/plans/:id": {
      DELETE: (req) => changed({ ok: deletePricingPlan(req.params.id) }),
    },
    "/api/customers": {
      GET: () => json({ ok: true, customers: listCustomers() }),
      POST: async (req) => {
        try {
          const input = await body(req);
          const name = String(input.name ?? "").trim();
          if (!name) return fail("name is required");
          const customer = insertCustomer({
            name,
            phone: input.phone ? String(input.phone) : null,
            note: input.note ? String(input.note) : null,
            planId: input.planId ? String(input.planId) : null,
          });
          return changed({ ok: true, customer }, 201);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    "/api/customers/:id": {
      POST: async (req) => {
        try {
          const input = await body(req);
          const customer = setCustomerPlan(req.params.id, input.planId ? String(input.planId) : null);
          if (!customer) return fail("Customer not found", 404);
          return changed({ ok: true, customer });
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
      DELETE: (req) => changed({ ok: deleteCustomer(req.params.id) }),
    },
    "/api/riders": {
      GET: () => json(listRiders()),
      POST: async (req) => {
        try {
          const input = await body(req);
          const id = input.id ? String(input.id) : crypto.randomUUID();
          const rider = insertRider({
            id,
            name: String(input.name ?? "").trim(),
            phone: String(input.phone ?? "").trim(),
            id_number: input.id_number ? String(input.id_number) : null,
            license_number: input.license_number ? String(input.license_number) : null,
            lat: input.lat == null ? null : Number(input.lat),
            lng: input.lng == null ? null : Number(input.lng),
            color: input.color ? String(input.color) : "#22c55e",
          });
          if (!rider.name || !rider.phone) return fail("name and phone are required");
          let kyc: unknown = null;
          try {
            kyc = await startOnboarding(rider.id);
          } catch (error) {
            return changed(
              {
                ok: true,
                rider,
                kyc: null,
                kycError: error instanceof Error ? error.message : String(error),
              },
              201,
            );
          }
          return changed({ ok: true, rider, kyc }, 201);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    "/api/riders/:id": {
      DELETE: (req) => changed({ ok: deleteRider(req.params.id) }),
    },
    "/api/riders/:id/location": async (req) => {
      try {
        const input = await body(req);
        const lat = Number(input.lat);
        const lng = Number(input.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return fail("lat and lng are required");
        const rider = setRiderLocation(req.params.id, lat, lng);
        if (!rider) return fail("Rider not found", 404);
        return changed({ ok: true, rider });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/riders/approve": async (req) => {
      try {
        const input = await body(req);
        const result = await decideApproval({
          runId: String(input.runId),
          approvalId: String(input.approvalId),
          approved: true,
          by: input.by ? String(input.by) : "manager",
        });
        return changed({ ok: true, result });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/riders/reject": async (req) => {
      try {
        const input = await body(req);
        const result = await decideApproval({
          runId: String(input.runId),
          approvalId: String(input.approvalId),
          approved: false,
          by: input.by ? String(input.by) : "manager",
        });
        return changed({ ok: true, result });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/zones": {
      GET: () => json(listZones()),
      POST: async (req) => {
        try {
          const input = await body(req);
          const polygon = (input.polygon as unknown[]).map((point, i) =>
            asLngLat(point, `polygon[${i}]`),
          );
          if (polygon.length < 3) return fail("polygon needs at least 3 points");
          const pricing = input.pricing ?? {};
          const zone = insertZone({
            id: input.id ? String(input.id) : undefined,
            name: String(input.name ?? "").trim(),
            color: String(input.color ?? "#f97316"),
            polygon,
            pricing: {
              baseFare: Number(pricing.baseFare ?? 80),
              perKm: Number(pricing.perKm ?? 35),
              minFare: Number(pricing.minFare ?? 120),
              multiplier: Number(pricing.multiplier ?? 1),
            },
          });
          if (!zone.name) return fail("name is required");
          return changed({ ok: true, zone }, 201);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    "/api/zones/:id": {
      DELETE: (req) => changed({ ok: deleteZone(req.params.id) }),
    },
    "/api/rides": {
      GET: () => json(listRides(200)),
      POST: async (req) => {
        try {
          const input = await body(req);
          const rideId = input.id ? String(input.id) : crypto.randomUUID();
          const existing = getRide(rideId);
          if (existing) return changed({ ok: true, ride: existing, replayed: true }, 200);

          const riderId = String(input.riderId ?? input.rider_id ?? "");
          const client = String(input.client ?? "Walk-in customer");
          const reason = String(input.reason ?? "General delivery");
          if (!riderId) return fail("riderId is required");

          const result = await startTripFlow({
            rideId,
            riderId,
            client,
            reason,
            origin: asLngLat(input.origin, "origin"),
            destination: asLngLat(input.destination, "destination"),
            originLabel: input.originLabel ? String(input.originLabel) : undefined,
            destinationLabel: input.destinationLabel ? String(input.destinationLabel) : undefined,
            durationMin: input.durationMin == null ? undefined : Number(input.durationMin),
            planId: input.planId ? String(input.planId) : null,
          });
          return changed({ ok: true, result, ride: getRide(rideId) }, 201);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    "/api/payouts/start": async (req) => {
      try {
        const input = await body(req);
        const rideId = String(input.rideId);
        const existing = getPayment(rideId);
        if (existing) return changed({ ok: true, alreadyAuthorized: true, payment: existing });
        const result = await startPayout(rideId, input.requestedBy ? String(input.requestedBy) : "rider");
        return changed({ ok: true, result, payment: getPayment(rideId) }, 201);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/payouts/approve": async (req) => {
      try {
        const input = await body(req);
        const runId = String(input.runId);
        const result = await decideApproval({
          runId,
          approvalId: String(input.approvalId),
          approved: true,
          by: input.by ? String(input.by) : "manager",
        });
        return changed({
          ok: true,
          result,
          payment: getPayment(String(input.rideId ?? runId.replace("payout:", ""))),
        });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
    "/api/payouts/reject": async (req) => {
      try {
        const input = await body(req);
        const result = await decideApproval({
          runId: String(input.runId),
          approvalId: String(input.approvalId),
          approved: false,
          by: input.by ? String(input.by) : "manager",
        });
        return changed({ ok: true, result });
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    },
  },
  fetch(req) {
    return fail(`Not found: ${new URL(req.url).pathname}`, 404);
  },
  websocket: {
    open(client) {
      liveClients.add(client);
      client.send(liveMessage());
    },
    message() {},
    close(client) {
      liveClients.delete(client);
    },
  },
});

const lan = Object.values(os.networkInterfaces()).flat().find((i: any) => i && i.family === "IPv4" && !i.internal)?.address;
console.log(`Zombie ready at http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${server.port}${lan ? ` (LAN: http://${lan}:${server.port})` : ""}`);
