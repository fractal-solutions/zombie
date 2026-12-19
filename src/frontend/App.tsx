import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import MapView, { type MapLayers } from "./MapView";
import type { LngLat, PricingPlan, Zone } from "../lib/geo";
import type { Customer, Payment, Ride, Rider } from "../lib/db";

type Approval = {
  runId: string;
  flowName: string;
  approvalId: string;
  prompt: string | null;
  metadata: unknown;
  createdAt: string | null;
};

type Run = {
  runId: string;
  flowName?: string;
  status?: string;
  step?: number;
  updatedAt?: string;
};

type Bootstrap = {
  riders: Rider[];
  zones: Zone[];
  rides: Ride[];
  payments: Payment[];
  customers: Customer[];
  pricing: { overall: PricingPlan; plans: PricingPlan[] };
  events: unknown[];
  approvals: Approval[];
  runs: Run[];
  metrics: {
    rideCount: number;
    totalDistanceKm: number;
    avgDistanceKm: number;
    avgFare: number;
    totalEstimatedFare: number;
    byDestinationZone: Record<string, number>;
  };
  serverTime: string;
};

type Place = { name: string; area: string; lng: number; lat: number };
type Role = "manager" | "rider";
type View = "map" | "queue" | "riders" | "zones" | "trips";
type PickTarget = "none" | "origin" | "destination" | "rider" | "zone";
type IconName = "map" | "check" | "users" | "zones" | "trips";
type FleetTab = "riders" | "customers" | "pricing";
type TripTab = "trips" | "payouts";
type ActivityItem = {
  id: string;
  tone: string;
  title: string;
  meta: string;
  when?: string;
  view: View;
  rideId?: string;
  tab?: TripTab;
};
type ConfirmState = { title: string; message: string; confirmLabel?: string; onConfirm: () => void };

const fmtMoney = (value: number) => `KES ${Number(value ?? 0).toLocaleString("en-KE")}`;
const fmtKm = (value: number) => `${Number(value ?? 0).toLocaleString("en-KE", { maximumFractionDigits: 1 })} km`;
const fmtWhen = (value?: string | null) => {
  if (!value) return "Just now";
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-KE", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};
const shortId = (value: string) => value.length > 10 ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;

const managerNav: Array<{ id: View; label: string; icon: IconName }> = [
  { id: "map", label: "Map", icon: "map" },
  { id: "queue", label: "Queue", icon: "check" },
  { id: "riders", label: "Manage", icon: "users" },
  { id: "zones", label: "Zones", icon: "zones" },
  { id: "trips", label: "Trips", icon: "trips" },
];
const riderNav: Array<{ id: View; label: string; icon: IconName }> = [
  { id: "map", label: "Map", icon: "map" },
  { id: "trips", label: "My trips", icon: "trips" },
];

const storageKeys = { role: "zombie.role", view: "zombie.view", rider: "zombie.rider" };

const emptyPlanForm = {
  name: "",
  kind: "full" as "full" | "fixed",
  fixedRate: "450",
  baseFare: "80",
  perKm: "35",
  minFare: "120",
  multiplier: "1",
};

function storedValue(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function remember(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* noop */ }
}

function initialRole(): Role {
  return storedValue(storageKeys.role) === "rider" ? "rider" : "manager";
}
function initialView(role: Role): View {
  const saved = storedValue(storageKeys.view);
  const allowed = role === "manager" ? managerNav : riderNav;
  return allowed.some((item) => item.id === saved) ? (saved as View) : "map";
}

async function api<T = any>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options?.headers ?? {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data as T;
}

export default function App() {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [role, setRole] = useState<Role>(initialRole);
  const [view, setView] = useState<View>(() => initialView(role));
  const [activeRiderId, setActiveRiderId] = useState<string>(() => storedValue(storageKeys.rider) ?? "");
  const [connected, setConnected] = useState(false);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  // map / pick
  const [pickTarget, setPickTarget] = useState<PickTarget>("none");
  const [draftPolygon, setDraftPolygon] = useState<LngLat[]>([]);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [origin, setOrigin] = useState<LngLat | null>(null);
  const [destination, setDestination] = useState<LngLat | null>(null);
  const [originLabel, setOriginLabel] = useState("");
  const [destinationLabel, setDestinationLabel] = useState("");

  // drawers / overlays
  const [tripOpen, setTripOpen] = useState(false);
  const [zoneOpen, setZoneOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [selectedRideId, setSelectedRideId] = useState<string | null>(null);
  const [detailRideId, setDetailRideId] = useState<string | null>(null);

  // search
  const [originQuery, setOriginQuery] = useState("");
  const [destQuery, setDestQuery] = useState("");
  const [originResults, setOriginResults] = useState<Place[]>([]);
  const [destResults, setDestResults] = useState<Place[]>([]);

  // forms
  const [zoneName, setZoneName] = useState("");
  const [zoneColor, setZoneColor] = useState("#3b82f6");
  const [zonePricing, setZonePricing] = useState({ baseFare: 80, perKm: 35, minFare: 120, multiplier: 1 });
  const [newRider, setNewRider] = useState({ name: "", phone: "", id_number: "", license_number: "", lat: "", lng: "" });
  const [trip, setTrip] = useState({ client: "", reason: "Delivery", durationMin: "" });
  const [clientMode, setClientMode] = useState<"select" | "custom">("select");
  const [tripPlanId, setTripPlanId] = useState("");
  const [newCustomer, setNewCustomer] = useState({ name: "", phone: "", planId: "" });
  const [planForm, setPlanForm] = useState(emptyPlanForm);
  const [planEditId, setPlanEditId] = useState<string | null>(null);
  const [overallForm, setOverallForm] = useState({ baseFare: "80", perKm: "35", minFare: "120", multiplier: "1" });
  const [fleetTab, setFleetTab] = useState<FleetTab>("riders");
  const [mapLayers, setMapLayers] = useState<MapLayers>({ zones: true, rides: true, riders: true });
  const [tripTab, setTripTab] = useState<TripTab>("trips");
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);

  const notifRef = useRef<HTMLDivElement>(null);
  const searchSeq = useRef<Record<"origin" | "dest", number>>({ origin: 0, dest: 0 });
  const searchTimers = useRef<Record<"origin" | "dest", number | undefined>>({ origin: undefined, dest: undefined });

  const refresh = useCallback(async (silent = false) => {
    try {
      const next = await api<Bootstrap>("/api/bootstrap");
      setData(next);
      setLastSync(Date.now());
      if (!silent) setError("");
    } catch (caught) {
      if (!silent) setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let stopped = false;
    const connect = () => {
      if (stopped) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socket.onopen = () => setConnected(true);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message?.type === "bootstrap" && message.data) {
            setData(message.data as Bootstrap);
            setLastSync(Date.now());
          }
        } catch { /* ignore */ }
      };
      socket.onerror = () => socket?.close();
      socket.onclose = () => { setConnected(false); if (!stopped) retry = window.setTimeout(connect, 1500); };
    };
    connect();
    const poll = window.setInterval(() => void refresh(true), 15_000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(true); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      stopped = true;
      if (retry) window.clearTimeout(retry);
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      socket?.close();
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => { remember(storageKeys.role, role); }, [role]);
  useEffect(() => { remember(storageKeys.view, view); }, [view]);
  useEffect(() => { if (activeRiderId) remember(storageKeys.rider, activeRiderId); }, [activeRiderId]);

  useEffect(() => {
    if (!data?.riders.length) return;
    if (!data.riders.some((r) => r.id === activeRiderId)) setActiveRiderId(data.riders[0].id);
  }, [data, activeRiderId]);

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) setNotifOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      if (searchTimers.current.origin) window.clearTimeout(searchTimers.current.origin);
      if (searchTimers.current.dest) window.clearTimeout(searchTimers.current.dest);
    };
  }, []);

  const riders = data?.riders ?? [];
  const zones = data?.zones ?? [];
  const rides = data?.rides ?? [];
  const payments = data?.payments ?? [];
  const customers = data?.customers ?? [];
  const plans = data?.pricing?.plans ?? [];
  const overall = data?.pricing?.overall ?? null;
  const approvals = data?.approvals ?? [];
  const activeRider = riders.find((r) => r.id === activeRiderId) ?? null;
  const nav = role === "manager" ? managerNav : riderNav;

  useEffect(() => {
    if (!overall) return;
    setOverallForm({
      baseFare: String(overall.baseFare),
      perKm: String(overall.perKm),
      minFare: String(overall.minFare),
      multiplier: String(overall.multiplier),
    });
  }, [overall?.baseFare, overall?.perKm, overall?.minFare, overall?.multiplier]);

  useEffect(() => { if (!nav.some((item) => item.id === view)) setView("map"); }, [nav, view]);

  const kycApprovals = useMemo(() => approvals.filter((a) => a.flowName === "rider-kyc"), [approvals]);
  const payoutApprovals = useMemo(() => approvals.filter((a) => a.flowName === "payout-authorization"), [approvals]);
  const unpaidRides = useMemo(() => rides.filter((r) => r.payout_status === "unpaid"), [rides]);
  const visibleRides = useMemo(() => (role === "rider" ? rides.filter((r) => r.rider_id === activeRiderId) : rides), [rides, role, activeRiderId]);
  const selectedRide = useMemo(() => rides.find((r) => r.id === selectedRideId) ?? null, [rides, selectedRideId]);
  const detailRide = useMemo(() => rides.find((r) => r.id === detailRideId) ?? null, [rides, detailRideId]);
  const detailRider = useMemo(() => riders.find((r) => r.id === detailRide?.rider_id) ?? null, [riders, detailRide?.rider_id]);
  const detailPayment = useMemo(() => payments.find((p) => p.ride_id === detailRideId) ?? null, [payments, detailRideId]);

  useEffect(() => {
    if (visibleRides.length && !visibleRides.some((r) => r.id === detailRideId)) {
      setDetailRideId(visibleRides[0].id);
    }
  }, [visibleRides, detailRideId]);

  const metrics = data?.metrics;
  const authorizedTotal = useMemo(() => payments.filter((p) => p.status === "authorized").reduce((s, p) => s + p.amount, 0), [payments]);
  const pendingPayoutAmount = useMemo(() => unpaidRides.reduce((s, r) => s + r.estimated_fare, 0), [unpaidRides]);
  const verifiedCount = riders.filter((r) => r.kyc_status === "verified").length;
  const pendingKycCount = riders.filter((r) => r.kyc_status === "pending").length;
  const avgDuration = rides.length ? Math.round(rides.reduce((s, r) => s + r.duration_min, 0) / rides.length) : 0;
  const topZone = useMemo(() => {
    const entries = Object.entries(metrics?.byDestinationZone ?? {}).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return "—";
    const [id, count] = entries[0];
    const z = zones.find((zone) => zone.id === id);
    return `${z?.name ?? (id === "outside-zone" ? "Outside zones" : id)} (${count})`;
  }, [metrics, zones]);

  const notifCount = kycApprovals.length + payoutApprovals.length;
  const recentActivity = useMemo(() => {
    const items: ActivityItem[] = [];
    for (const a of kycApprovals.slice(0, 3)) items.push({ id: `k-${a.runId}`, tone: "warn", title: "KYC review needed", meta: a.prompt ?? "Rider onboarding", when: a.createdAt ?? undefined, view: "queue" });
    for (const a of payoutApprovals.slice(0, 3)) {
      const rideId = a.runId.replace("payout:", "");
      const ride = rides.find((r) => r.id === rideId);
      const rider = riders.find((r) => r.id === ride?.rider_id);
      items.push({ id: `p-${a.runId}`, tone: "warn", title: "Payout awaiting approval", meta: `${rider?.name ?? "Rider"} · ${ride ? fmtMoney(ride.estimated_fare) : "Ride payout"}`, when: a.createdAt ?? undefined, view: "queue", rideId });
    }
    for (const p of payments.slice(0, 4)) {
      const ride = rides.find((r) => r.id === p.ride_id);
      const rider = riders.find((r) => r.id === ride?.rider_id);
      items.push({ id: `pay-${p.ride_id}`, tone: "ok", title: `Payout authorized · ${rider?.name ?? "Rider"}`, meta: `${fmtMoney(p.amount)} · ${ride?.client ?? shortId(p.ride_id)} · by ${p.authorized_by ?? "manager"}`, when: p.created_at, view: "trips", rideId: p.ride_id, tab: "payouts" });
    }
    for (const r of rides.slice(0, 4)) items.push({ id: `ride-${r.id}`, tone: "info", title: `${r.client}`, meta: `${r.origin_label ?? "Origin"} → ${r.destination_label ?? "Destination"} · ${fmtMoney(r.estimated_fare)}`, when: r.created_at, view: "trips", rideId: r.id, tab: "trips" });
    return items.slice(0, 8);
  }, [kycApprovals, payoutApprovals, payments, rides, riders]);

  function openActivity(item: ActivityItem) {
    setNotifOpen(false);
    setView(item.view);
    if (item.rideId) setDetailRideId(item.rideId);
    if (item.tab) setTripTab(item.tab);
  }

  async function mutate<T>(action: () => Promise<T>, message: string): Promise<T | undefined> {
    setBusy(true);
    try {
      const result = await action();
      setNotice(message);
      setError("");
      await refresh(true);
      return result;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setNotice("");
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  function switchRole(next: Role) {
    setRole(next);
    setView("map");
    setPickTarget("none");
    setTripOpen(false);
    setZoneOpen(false);
    setNotifOpen(false);
    setError("");
  }

  function openTripDrawer() {
    setZoneOpen(false);
    setTripOpen(true);
    setView("map");
  }
  function openZoneDrawer() {
    setTripOpen(false);
    setZoneOpen(true);
    setMapLayers((prev) => ({ ...prev, zones: true }));
    setView("map");
  }

  function resetZone() {
    setSelectedZoneId(null);
    setZoneName("");
    setZoneColor("#3b82f6");
    setZonePricing({ baseFare: 80, perKm: 35, minFare: 120, multiplier: 1 });
    setDraftPolygon([]);
    setPickTarget("none");
  }

  function resetPlanForm() {
    setPlanEditId(null);
    setPlanForm(emptyPlanForm);
  }

  function editPlan(plan: PricingPlan) {
    setPlanEditId(plan.id ?? null);
    setPlanForm({
      name: plan.name ?? "",
      kind: plan.kind,
      fixedRate: String(plan.fixedRate),
      baseFare: String(plan.baseFare),
      perKm: String(plan.perKm),
      minFare: String(plan.minFare),
      multiplier: String(plan.multiplier),
    });
  }

  function selectZone(zone: Zone) {
    setSelectedZoneId(zone.id);
    setZoneName(zone.name);
    setZoneColor(zone.color);
    setZonePricing(zone.pricing);
    setDraftPolygon(zone.polygon);
    setPickTarget("zone");
    openZoneDrawer();
  }

  function search(which: "origin" | "dest", q: string) {
    if (which === "origin") setOriginQuery(q); else setDestQuery(q);
    const seq = ++searchSeq.current[which];
    if (searchTimers.current[which]) window.clearTimeout(searchTimers.current[which]);
    searchTimers.current[which] = window.setTimeout(() => {
      void api<{ places: Place[] }>(`/api/places?q=${encodeURIComponent(q)}`)
        .then((res) => {
          if (seq !== searchSeq.current[which]) return;
          if (which === "origin") setOriginResults(res.places ?? []);
          else setDestResults(res.places ?? []);
        })
        .catch(() => {
          if (seq !== searchSeq.current[which]) return;
          if (which === "origin") setOriginResults([]);
          else setDestResults([]);
        });
    }, 180);
  }

  function pickPlace(which: "origin" | "dest", place: Place) {
    searchSeq.current[which]++;
    if (searchTimers.current[which]) window.clearTimeout(searchTimers.current[which]);
    const coords: LngLat = [place.lng, place.lat];
    if (which === "origin") {
      setOrigin(coords);
      setOriginLabel(place.name);
      setOriginQuery(place.name);
      setOriginResults([]);
      setPickTarget("none");
    } else {
      setDestination(coords);
      setDestinationLabel(place.name);
      setDestQuery(place.name);
      setDestResults([]);
      setPickTarget("none");
    }
  }

  function handleMapClick(coords: LngLat) {
    if (pickTarget === "origin") {
      searchSeq.current.origin++;
      if (searchTimers.current.origin) window.clearTimeout(searchTimers.current.origin);
      setOrigin(coords);
      if (!originLabel) setOriginLabel("Pinned location");
      setOriginQuery(`${coords[1].toFixed(4)}, ${coords[0].toFixed(4)}`);
      setPickTarget("none");
      setNotice("Pickup pinned.");
    } else if (pickTarget === "destination") {
      searchSeq.current.dest++;
      if (searchTimers.current.dest) window.clearTimeout(searchTimers.current.dest);
      setDestination(coords);
      if (!destinationLabel) setDestinationLabel("Pinned location");
      setDestQuery(`${coords[1].toFixed(4)}, ${coords[0].toFixed(4)}`);
      setPickTarget("none");
      setNotice("Destination pinned.");
    } else if (pickTarget === "rider") {
      setNewRider((c) => ({ ...c, lng: String(coords[0].toFixed(6)), lat: String(coords[1].toFixed(6)) }));
      setPickTarget("none");
      setView("riders");
      setNotice("Rider location pinned.");
    } else if (pickTarget === "zone") {
      // handled by draft change via MapView
    } else {
      // tap on map with no pick target: if a ride is selected, deselect
      setSelectedRideId(null);
    }
  }

  function useMyLocation() {
    searchSeq.current.origin++;
    if (searchTimers.current.origin) window.clearTimeout(searchTimers.current.origin);
    if (!("geolocation" in navigator)) {
      setError("This browser does not support location sharing.");
      return;
    }
    if (!window.isSecureContext) {
      setError("Location sharing needs HTTPS or localhost. Open the app on localhost or over HTTPS to use this button.");
      return;
    }
    setNotice("Getting your location…");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const coords: LngLat = [position.coords.longitude, position.coords.latitude];
        setOrigin(coords);
        setOriginLabel("My location");
        setOriginQuery("My location");
        setOriginResults([]);
        setPickTarget("none");
        setNotice("Pickup set to your current location.");
        setError("");
      },
      (err) => {
        setError(err.code === 1
          ? "Location permission was denied. Allow location access and try again."
          : "Could not find your location. Try again or pin the pickup on the map.");
        setNotice("");
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    );
  }

  const decideApproval = (approval: Approval, approved: boolean) => {
    const isKyc = approval.flowName === "rider-kyc";
    void mutate(
      () => api(isKyc ? (approved ? "/api/riders/approve" : "/api/riders/reject") : (approved ? "/api/payouts/approve" : "/api/payouts/reject"), {
        method: "POST",
        body: JSON.stringify({ ...approval, rideId: approval.runId.replace("payout:", "") }),
      }),
      approved ? (isKyc ? "KYC approved" : "Payout authorized") : (isKyc ? "KYC rejected" : "Payout rejected"),
    );
  };

  const canSubmitTrip = !!activeRider && !!origin && !!destination && activeRider.kyc_status === "verified" && !busy;

  const submitTrip = () => {
    if (!activeRider || !origin || !destination) return;
    void mutate(() => api<{ ride?: Ride }>("/api/rides", {
      method: "POST",
      body: JSON.stringify({
        riderId: activeRider.id,
        client: trip.client || "Customer",
        reason: trip.reason || "Delivery",
        origin,
        destination,
        originLabel: originLabel || "Pickup",
        destinationLabel: destinationLabel || "Drop-off",
        durationMin: trip.durationMin ? Number(trip.durationMin) : undefined,
        planId: tripPlanId || null,
      }),
    }), "Trip logged").then((res) => {
      if (!res?.ride?.id) return;
      setOrigin(null); setDestination(null); setOriginLabel(""); setDestinationLabel("");
      setOriginQuery(""); setDestQuery(""); setTrip({ client: "", reason: "Delivery", durationMin: "" });
      setClientMode("select");
      setTripPlanId("");
      setTripOpen(false);
      setDetailRideId(res.ride.id);
      setSelectedRideId(res.ride.id);
      setView("trips");
    });
  };
  // --- views ---

  const mapView = (
    <section className="view view-map">
      <div className="map-full">
        <MapView
          zones={zones}
          riders={riders}
          rides={visibleRides.slice(0, 60)}
          draftPolygon={draftPolygon}
          selectedZoneId={selectedZoneId}
          zoneMode={pickTarget === "zone"}
          layers={mapLayers}
          onMapClick={handleMapClick}
          onDraftChange={setDraftPolygon}
          onRiderMove={(riderId, coords) =>
            void mutate(
              () => api(`/api/riders/${encodeURIComponent(riderId)}/location`, {
                method: "POST",
                body: JSON.stringify({ lat: coords[1], lng: coords[0] }),
              }),
              "Rider location updated",
            )
          }
        />

        <div className="map-overlay">
          <div className="map-overlay-left">
            <span className="map-pill live"><span className="dot" />{connected ? "Live" : "Syncing"}</span>
            {([["zones", "Zones", zones.length], ["rides", "Trips", visibleRides.length], ["riders", "Riders", riders.length]] as [keyof MapLayers, string, number][]).map(([layer, label, count]) => (
              <button
                key={layer}
                className={`map-pill layer-toggle ${mapLayers[layer] ? "on" : ""}`}
                aria-pressed={mapLayers[layer]}
                onClick={() => setMapLayers((prev) => ({ ...prev, [layer]: !prev[layer] }))}
                title={`${mapLayers[layer] ? "Hide" : "Show"} ${label.toLowerCase()} on the map`}
              >
                <span className="dot" />{label} <b>{count}</b>
              </button>
            ))}
          </div>
        </div>

        {pickTarget !== "none" && !(tripOpen && (pickTarget === "origin" || pickTarget === "destination")) && !(zoneOpen && pickTarget === "zone") && (
          <div className="pick-banner">
            <span className="pulse-dot" />
            <span>
              {pickTarget === "origin" && "Tap the map to set pickup"}
              {pickTarget === "destination" && "Tap the map to set destination"}
              {pickTarget === "rider" && "Tap the map to place rider"}
              {pickTarget === "zone" && `Tap to add zone points (${draftPolygon.length})`}
            </span>
            <button className="link-btn" onClick={() => setPickTarget("none")}>Cancel</button>
          </div>
        )}

        {selectedRide && !tripOpen && !zoneOpen && (
          <div className="ride-widget">
            <div className="ride-widget-top">
              <div>
                <p className="eyebrow">Trip</p>
                <strong>{selectedRide.client}</strong>
                <p className="rw-route">{selectedRide.origin_label ?? "Origin"} → {selectedRide.destination_label ?? "Destination"}</p>
              </div>
              <button className="icon-btn" onClick={() => setSelectedRideId(null)} aria-label="Close">×</button>
            </div>
            <div className="rw-grid">
              <span><small>Fare</small>{fmtMoney(selectedRide.estimated_fare)}</span>
              <span><small>Distance</small>{selectedRide.distance_km} km</span>
              <span><small>Duration</small>{selectedRide.duration_min} min</span>
              <span><small>Payout</small><em className={`status-text ${selectedRide.payout_status}`}>{selectedRide.payout_status}</em></span>
            </div>
            <div className="rw-meta">{selectedRide.reason} · {riders.find((r) => r.id === selectedRide.rider_id)?.name ?? selectedRide.rider_id}</div>
          </div>
        )}

        <div className="map-fab-row">
          {role === "rider" ? (
            <button className="fab primary" onClick={openTripDrawer}>
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14"/></svg>
              <span>New trip</span>
            </button>
          ) : (
            <>
              <button className={`fab ${zoneOpen ? "active" : ""}`} onClick={() => (zoneOpen ? setZoneOpen(false) : openZoneDrawer())}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 2 3 7l9 5 9-5-9-5Z"/><path d="m3 17 9 5 9-5"/><path d="m3 12 9 5 9-5"/></svg>
                <span>Zone</span>
              </button>
              <button className="fab" onClick={() => { setView("queue"); }}>
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>
                <span>Queue</span>
                {notifCount > 0 && <b className="fab-badge">{notifCount}</b>}
              </button>
            </>
          )}
        </div>

        {/* Rider trip drawer */}
        {role === "rider" && tripOpen && (pickTarget === "origin" || pickTarget === "destination") ? (
          <div className="sheet sheet-peek">
            <div className="sheet-peek-row">
              <div>
                <strong>{pickTarget === "origin" ? "Pick pickup on map" : "Pick destination on map"}</strong>
                <small>Tap the map to drop the pin. The drawer will reopen.</small>
              </div>
              <button className="primary compact-btn" onClick={() => setPickTarget("none")}>Done</button>
            </div>
          </div>
        ) : role === "rider" && tripOpen && (
          <div className="sheet">
            <div className="sheet-handle" />
            <div className="sheet-head">
              <div>
                <p className="eyebrow">New trip</p>
                <h3>Where to?</h3>
              </div>
              <button className="icon-btn" onClick={() => { setTripOpen(false); setPickTarget("none"); }} aria-label="Close">×</button>
            </div>
            <div className="sheet-body">
              <div className="account-strip">
                <span className="avatar-sm" style={{ background: activeRider?.color ?? "#888" }}>{(activeRider?.name ?? "?").slice(0, 1)}</span>
                <div className="account-strip-info">
                  <select value={activeRiderId} onChange={(e) => setActiveRiderId(e.target.value)}>
                    {riders.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                  </select>
                  <span className={`status-text ${activeRider?.kyc_status ?? "pending"}`}>KYC {activeRider?.kyc_status ?? "pending"}</span>
                </div>
              </div>

              {activeRider?.kyc_status !== "verified" && (
                <p className="inline-warn">KYC must be verified before logging trips.</p>
              )}

              <div className="search-block">
                <label>Pickup</label>
                <div className="search-row">
                  <input
                    value={originQuery}
                    onChange={(e) => search("origin", e.target.value)}
                    onFocus={() => { if (!originQuery) search("origin", ""); }}
                    placeholder="Search a place or tap map"
                  />
                  <button className="map-pick-btn location-btn" onClick={useMyLocation} title="Use my current location">
                    <CrosshairIcon />
                  </button>
                  <button className={`map-pick-btn ${pickTarget === "origin" ? "active" : ""}`} onClick={() => setPickTarget(pickTarget === "origin" ? "none" : "origin")} title="Pick on map">
                    <PinIcon />
                  </button>
                </div>
                {originResults.length > 0 && pickTarget !== "origin" ? (
                  <div className="search-results">
                    {originResults.map((p) => (
                      <button key={`${p.name}-${p.lat}`} className="search-result" onClick={() => pickPlace("origin", p)}>
                        <PinIcon /><span><strong>{p.name}</strong><small>{p.area}</small></span>
                      </button>
                    ))}
                  </div>
                ) : originQuery.length >= 2 && pickTarget !== "origin" ? (
                  <p className="hint">No matches for “{originQuery}”. Try another name or tap the map.</p>
                ) : null}
                {origin && <p className="coord-hint">Pinned: {originLabel || "Pickup"} ({origin[1].toFixed(4)}, {origin[0].toFixed(4)})</p>}
              </div>

              <div className="search-block">
                <label>Destination</label>
                <div className="search-row">
                  <input
                    value={destQuery}
                    onChange={(e) => search("dest", e.target.value)}
                    onFocus={() => { if (!destQuery) search("dest", ""); }}
                    placeholder="Search a place or tap map"
                  />
                  <button className={`map-pick-btn ${pickTarget === "destination" ? "active" : ""}`} onClick={() => setPickTarget(pickTarget === "destination" ? "none" : "destination")} title="Pick on map">
                    <PinIcon />
                  </button>
                </div>
                {destResults.length > 0 && pickTarget !== "destination" ? (
                  <div className="search-results">
                    {destResults.map((p) => (
                      <button key={`${p.name}-${p.lat}`} className="search-result" onClick={() => pickPlace("dest", p)}>
                        <PinIcon /><span><strong>{p.name}</strong><small>{p.area}</small></span>
                      </button>
                    ))}
                  </div>
                ) : destQuery.length >= 2 && pickTarget !== "destination" ? (
                  <p className="hint">No matches for “{destQuery}”. Try another name or tap the map.</p>
                ) : null}
                {destination && <p className="coord-hint">Pinned: {destinationLabel || "Destination"} ({destination[1].toFixed(4)}, {destination[0].toFixed(4)})</p>}
              </div>

              <div className="form-grid compact">
                <label>Client
                  <select value={clientMode === "custom" ? "__custom__" : trip.client} onChange={(e) => {
                    const v = e.target.value;
                    if (v === "__custom__") {
                      setClientMode("custom");
                      setTrip({ ...trip, client: "" });
                      setTripPlanId("");
                    } else {
                      const customer = customers.find((c) => c.name === v);
                      setClientMode("select");
                      setTrip({ ...trip, client: v });
                      setTripPlanId(customer?.plan_id ?? "");
                    }
                  }}>
                    <option value="">Select client</option>
                    {customers.map((c) => <option key={c.id} value={c.name}>{c.name}</option>)}
                    <option value="__custom__">+ Custom client...</option>
                  </select>
                </label>
                <label>Reason
                  <select value={trip.reason} onChange={(e) => setTrip({ ...trip, reason: e.target.value })}>
                    <option>Delivery</option>
                    <option>Pickup</option>
                    <option>Document drop-off</option>
                    <option>Errand</option>
                    <option>Other</option>
                  </select>
                </label>
                <label>Pricing plan
                  <select value={tripPlanId} onChange={(e) => setTripPlanId(e.target.value)}>
                    <option value="">Overall / zone pricing</option>
                    {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.kind === "fixed" ? " (fixed)" : ""}</option>)}
                  </select>
                </label>
              </div>
              {clientMode === "custom" && (
                <label style={{ marginTop: 10 }}>Custom client name<input value={trip.client} onChange={(e) => setTrip({ ...trip, client: e.target.value })} placeholder="Enter client name" /></label>
              )}
              <p className="hint">
                {tripPlanId
                  ? `Using ${plans.find((p) => p.id === tripPlanId)?.name ?? "selected plan"}.`
                  : `No plan selected — fares use the overall plan (${overall ? `${fmtMoney(overall.baseFare)} + ${fmtMoney(overall.perKm)}/km` : "configured by manager"}) unless a pricing zone applies.`}
              </p>

              <button className="primary block-btn" disabled={!canSubmitTrip} onClick={submitTrip}>
                {busy ? "Saving..." : "Log trip"}
              </button>
            </div>
          </div>
        )}

        {/* Manager zone drawer */}
        {role === "manager" && zoneOpen && pickTarget === "zone" ? (
          <div className="sheet sheet-peek">
            <div className="sheet-peek-row">
              <div>
                <strong>Drawing zone · {draftPolygon.length} point{draftPolygon.length === 1 ? "" : "s"}</strong>
                <small>Tap the map to add corners. {draftPolygon.length < 3 ? `Add ${3 - draftPolygon.length} more to save.` : "Ready to save when you’re done."}</small>
              </div>
              <div className="peek-actions">
                <button className="ghost-btn compact-btn" onClick={() => setDraftPolygon((p) => p.slice(0, -1))} disabled={draftPolygon.length === 0}>Undo</button>
                <button className="primary compact-btn" onClick={() => setPickTarget("none")}>Done</button>
              </div>
            </div>
          </div>
        ) : role === "manager" && zoneOpen && (
          <div className="sheet">
            <div className="sheet-handle" />
            <div className="sheet-head">
              <div>
                <p className="eyebrow">Zone manager</p>
                <h3>{selectedZoneId ? "Edit zone" : "Create a zone"}</h3>
              </div>
              <div className="sheet-head-actions">
                {selectedZoneId && <button className="ghost-btn danger-text" onClick={() => void mutate(() => api(`/api/zones/${encodeURIComponent(selectedZoneId)}`, { method: "DELETE" }).then(() => resetZone()), "Zone deleted")}>Delete</button>}
                <button className="icon-btn" onClick={() => { setZoneOpen(false); setPickTarget("none"); }} aria-label="Close">×</button>
              </div>
            </div>
            <div className="sheet-body">
              <div className="zone-chip-row">
                {zones.map((z) => (
                  <button key={z.id} className={`zone-chip ${selectedZoneId === z.id ? "active" : ""}`} onClick={() => selectZone(z)}>
                    <span className="dot" style={{ background: z.color }} />{z.name}
                  </button>
                ))}
                <button className={`zone-chip ${!selectedZoneId ? "active" : ""}`} onClick={resetZone}>+ New</button>
              </div>

              <div className="step-card">
                <div className="step-num">1</div>
                <div>
                  <strong>Name & pricing</strong>
                  <small>Set how this zone is identified and priced.</small>
                </div>
              </div>
              <div className="form-grid compact">
                <label>Zone name<input value={zoneName} onChange={(e) => setZoneName(e.target.value)} placeholder="e.g. Kilimani" /></label>
                <label>Color<input type="color" value={zoneColor} onChange={(e) => setZoneColor(e.target.value)} /></label>
                <label>Base fare (KES)<input type="number" value={zonePricing.baseFare} onChange={(e) => setZonePricing({ ...zonePricing, baseFare: Number(e.target.value) })} /></label>
                <label>Per km (KES)<input type="number" value={zonePricing.perKm} onChange={(e) => setZonePricing({ ...zonePricing, perKm: Number(e.target.value) })} /></label>
                <label>Min fare (KES)<input type="number" value={zonePricing.minFare} onChange={(e) => setZonePricing({ ...zonePricing, minFare: Number(e.target.value) })} /></label>
                <label>Multiplier<input type="number" step="0.05" value={zonePricing.multiplier} onChange={(e) => setZonePricing({ ...zonePricing, multiplier: Number(e.target.value) })} /></label>
              </div>

              <div className="step-card" style={{ marginTop: 14 }}>
                <div className="step-num">2</div>
                <div>
                  <strong>Draw the area</strong>
                  <small>Tap “Draw on map”, then tap the map to place corners. Use at least 3 points.</small>
                </div>
              </div>
              <div className="draw-row">
                <div className="draw-status">
                  <span className={`draw-dot ${draftPolygon.length >= 3 ? "on" : ""}`} />
                  <span>{draftPolygon.length} point{draftPolygon.length === 1 ? "" : "s"} {draftPolygon.length >= 3 ? "· ready to save" : `· need ${Math.max(0, 3 - draftPolygon.length)} more`}</span>
                </div>
                <div className="draw-actions">
                  <button className="primary compact-btn" onClick={() => setPickTarget("zone")}>Draw on map</button>
                  <button className="ghost-btn compact-btn" onClick={() => setDraftPolygon((p) => p.slice(0, -1))} disabled={draftPolygon.length === 0}>Undo</button>
                  <button className="ghost-btn compact-btn" onClick={() => setDraftPolygon([])} disabled={draftPolygon.length === 0}>Clear</button>
                </div>
              </div>

              <button
                className="primary block-btn"
                disabled={busy || draftPolygon.length < 3 || !zoneName.trim()}
                onClick={() => void mutate(() => api("/api/zones", { method: "POST", body: JSON.stringify({ id: selectedZoneId ?? undefined, name: zoneName, color: zoneColor, polygon: draftPolygon, pricing: zonePricing }) }).then(() => { resetZone(); setZoneOpen(false); }), selectedZoneId ? "Zone updated" : "Zone created")}
              >
                {selectedZoneId ? "Save changes" : "Save zone"}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
  const requestPayout = (rideId: string) => void mutate(
    () => api("/api/payouts/start", { method: "POST", body: JSON.stringify({ rideId }) }),
    "Payout sent for approval",
  );

  const queueView = (
    <section className="view view-page">
      <div className="queue-head">
        <div>
          <p className="eyebrow">Manager</p>
          <h1>Queue</h1>
        </div>
        <span className={`queue-total ${notifCount + unpaidRides.length ? "" : "clear"}`}>
          {notifCount + unpaidRides.length
            ? `${notifCount + unpaidRides.length} need${notifCount + unpaidRides.length === 1 ? "s" : ""} your action`
            : "All clear"}
        </span>
      </div>

      <div className="page-scroll queue-scroll">
        {notifCount === 0 && unpaidRides.length === 0 && (
          <div className="queue-all-clear">
            <span className="clear-mark">✓</span>
            <div>
              <strong>Nothing waiting</strong>
              <p>Approvals and payout requests will show up here when they need you.</p>
            </div>
          </div>
        )}

        {payoutApprovals.length + kycApprovals.length > 0 && (
          <section className="queue-section">
            <div className="queue-section-head">
              <h2>Needs your approval</h2>
              <span className="queue-count">{payoutApprovals.length + kycApprovals.length}</span>
            </div>
            <div className="action-cards">
              {payoutApprovals.map((a) => {
                const rideId = a.runId.replace("payout:", "");
                const ride = rides.find((r) => r.id === rideId);
                const rider = riders.find((r) => r.id === ride?.rider_id);
                return (
                  <article className="action-card warn" key={`p-${a.runId}:${a.approvalId}`}>
                    <div className="action-top">
                      <span className="action-kind">Payout approval</span>
                      <time>{fmtWhen(a.createdAt)}</time>
                    </div>
                    <h3>Authorize {rider?.name ?? "rider"}’s payout</h3>
                    <p className="action-context">
                      <strong>{ride ? fmtMoney(ride.estimated_fare) : "Payout"}</strong>
                      {ride ? ` · ${ride.client} · ${ride.origin_label ?? "Origin"} → ${ride.destination_label ?? "Destination"}` : ` · ${a.prompt ?? "Payout request"}`}
                    </p>
                    <div className="action-buttons">
                      <button className="primary compact-btn" disabled={busy} onClick={() => decideApproval(a, true)}>Authorize payout</button>
                      <button className="ghost-btn compact-btn" disabled={busy} onClick={() => decideApproval(a, false)}>Reject</button>
                    </div>
                  </article>
                );
              })}
              {kycApprovals.map((a) => {
                const rider = riders.find((r) => `kyc:${r.id}` === a.runId);
                return (
                  <article className="action-card info" key={`k-${a.runId}:${a.approvalId}`}>
                    <div className="action-top">
                      <span className="action-kind">KYC review</span>
                      <time>{fmtWhen(a.createdAt)}</time>
                    </div>
                    <h3>Verify {rider?.name ?? "rider"}’s documents</h3>
                    <p className="action-context">
                      {rider?.phone ?? a.prompt ?? "Rider onboarding"}
                      {rider?.license_number ? ` · License ${rider.license_number}` : ""}
                    </p>
                    <div className="action-buttons">
                      <button className="primary compact-btn" disabled={busy} onClick={() => decideApproval(a, true)}>Approve KYC</button>
                      <button className="ghost-btn compact-btn" disabled={busy} onClick={() => decideApproval(a, false)}>Reject</button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        <section className="queue-section">
          <div className="queue-section-head">
            <h2>Unpaid trips</h2>
            <span className="queue-count">{unpaidRides.length}</span>
          </div>
          {unpaidRides.length === 0 ? (
            <p className="hint">All trips are paid out.</p>
          ) : (
            <div className="action-cards">
              {unpaidRides.map((ride) => {
                const rider = riders.find((r) => r.id === ride.rider_id);
                return (
                  <article className="action-card" key={ride.id}>
                    <div className="action-top">
                      <span className="action-kind">Ready for payout</span>
                      <time>{fmtWhen(ride.created_at)}</time>
                    </div>
                    <h3>{rider?.name ?? "Rider"} · {fmtMoney(ride.estimated_fare)}</h3>
                    <p className="action-context">{ride.client} · {ride.origin_label ?? "Origin"} → {ride.destination_label ?? "Destination"} · {ride.distance_km} km</p>
                    <div className="action-buttons">
                      <button className="primary compact-btn" disabled={busy} onClick={() => requestPayout(ride.id)}>Request payout</button>
                      <button className="ghost-btn compact-btn" onClick={() => { setDetailRideId(ride.id); setTripTab("trips"); setView("trips"); }}>View trip</button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </section>
  );

  const ridersPanel = (
    <>
      <Panel title="Add rider" subtitle="Creates the rider and starts KYC review">
        <div className="form-grid compact">
          <label>Name<input value={newRider.name} onChange={(e) => setNewRider({ ...newRider, name: e.target.value })} placeholder="Full name" /></label>
          <label>Phone<input value={newRider.phone} onChange={(e) => setNewRider({ ...newRider, phone: e.target.value })} placeholder="+254..." /></label>
          <label>ID number<input value={newRider.id_number} onChange={(e) => setNewRider({ ...newRider, id_number: e.target.value })} /></label>
          <label>License<input value={newRider.license_number} onChange={(e) => setNewRider({ ...newRider, license_number: e.target.value })} /></label>
        </div>
        <div className="row">
          <button className={pickTarget === "rider" ? "active" : ""} onClick={() => { setView("map"); setPickTarget("rider"); setZoneOpen(false); setTripOpen(false); }}>
            {pickTarget === "rider" ? "Picking on map…" : (newRider.lat ? "Location pinned" : "Pin location on map")}
          </button>
          <button className="primary" disabled={busy || !newRider.name.trim() || !newRider.phone.trim()}
            onClick={() => void mutate(() => api("/api/riders", { method: "POST", body: JSON.stringify({ ...newRider, lat: newRider.lat ? Number(newRider.lat) : null, lng: newRider.lng ? Number(newRider.lng) : null }) }).then(() => setNewRider({ name: "", phone: "", id_number: "", license_number: "", lat: "", lng: "" })), "Rider added")}>
            Add rider
          </button>
        </div>
        {newRider.lat && <p className="hint">Pinned: {Number(newRider.lat).toFixed(4)}, {Number(newRider.lng).toFixed(4)}</p>}
      </Panel>

      <Panel title="Fleet" badge={riders.length} subtitle="Open a rider's trip form or remove them from the fleet">
        <div className="list">
          {riders.map((rider) => (
            <div className="list-row" key={rider.id}>
              <span className="avatar-sm" style={{ background: rider.color }}>{rider.name.slice(0, 1)}</span>
              <div className="list-main">
                <strong>{rider.name}</strong>
                <small>{rider.phone} · {rider.license_number || "No license"}</small>
              </div>
              <div className="list-actions">
                <span className={`status-pill ${rider.kyc_status}`}>{rider.kyc_status}</span>
                <button className="ghost-btn compact-btn" onClick={() => { setActiveRiderId(rider.id); setRole("rider"); setView("map"); openTripDrawer(); }}>Open</button>
                <button className="ghost-btn compact-btn danger-text" onClick={() => setConfirm({
                  title: "Remove rider?",
                  message: `${rider.name} and all of their trips, payouts and events will be permanently removed. This cannot be undone.`,
                  confirmLabel: "Remove rider",
                  onConfirm: () => { void mutate(() => api(`/api/riders/${encodeURIComponent(rider.id)}`, { method: "DELETE" }), "Rider removed"); },
                })}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );

  const customersPanel = (
    <Panel title="Contracted customers" subtitle="Clients riders can select, with their own pricing plan" badge={customers.length}>
      <div className="form-grid compact" style={{ marginBottom: 12 }}>
        <label>Customer name<input value={newCustomer.name} onChange={(e) => setNewCustomer({ ...newCustomer, name: e.target.value })} placeholder="Business or person" /></label>
        <label>Phone (optional)<input value={newCustomer.phone} onChange={(e) => setNewCustomer({ ...newCustomer, phone: e.target.value })} placeholder="+254..." /></label>
        <label>Pricing plan
          <select value={newCustomer.planId} onChange={(e) => setNewCustomer({ ...newCustomer, planId: e.target.value })}>
            <option value="">Overall / zone pricing</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.kind === "fixed" ? " (fixed)" : ""}</option>)}
          </select>
        </label>
      </div>
      <button className="primary compact-btn" disabled={busy || !newCustomer.name.trim()} onClick={() => void mutate(() => api("/api/customers", { method: "POST", body: JSON.stringify(newCustomer) }).then(() => setNewCustomer({ name: "", phone: "", planId: "" })), "Customer saved")}>Add customer</button>
      <div className="list" style={{ marginTop: 14 }}>
        {customers.length === 0 ? <p className="hint">No saved customers yet.</p> : customers.map((c) => {
          const cPlan = plans.find((p) => p.id === c.plan_id);
          return (
            <div className="list-row" key={c.id}>
              <div className="list-main">
                <strong>{c.name}</strong>
                <small>{c.phone || "No phone"}{c.note ? ` · ${c.note}` : ""}</small>
                <small className="muted">Plan: {cPlan ? `${cPlan.name}${cPlan.kind === "fixed" ? " (fixed)" : ""}` : "Overall / zone pricing"}</small>
              </div>
              <div className="list-actions">
                <select className="plan-select" value={c.plan_id ?? ""} aria-label={`Pricing plan for ${c.name}`} onChange={(e) => void mutate(() => api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "POST", body: JSON.stringify({ planId: e.target.value }) }), "Customer plan updated")}>
                  <option value="">Overall / zone</option>
                  {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.kind === "fixed" ? " (fixed)" : ""}</option>)}
                </select>
                <button className="ghost-btn compact-btn danger-text" onClick={() => setConfirm({
                  title: "Remove customer?",
                  message: `${c.name} will be removed from the customer list. Riders will no longer be able to select them.`,
                  confirmLabel: "Remove customer",
                  onConfirm: () => { void mutate(() => api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "DELETE" }), "Customer removed"); },
                })}>Remove</button>
              </div>
            </div>
          );
        })}
      </div>
    </Panel>
  );

  const pricingPanel = (
    <>
      <Panel title="Overall pricing" subtitle="Default fares when a trip has no selected plan or zone">
        <div className="form-grid compact">
          <label>Base fare (KES)<input type="number" value={overallForm.baseFare} onChange={(e) => setOverallForm({ ...overallForm, baseFare: e.target.value })} /></label>
          <label>Per km (KES)<input type="number" value={overallForm.perKm} onChange={(e) => setOverallForm({ ...overallForm, perKm: e.target.value })} /></label>
          <label>Minimum fare (KES)<input type="number" value={overallForm.minFare} onChange={(e) => setOverallForm({ ...overallForm, minFare: e.target.value })} /></label>
          <label>Multiplier<input type="number" step="0.05" value={overallForm.multiplier} onChange={(e) => setOverallForm({ ...overallForm, multiplier: e.target.value })} /></label>
        </div>
        <button className="primary compact-btn" style={{ marginTop: 12 }} disabled={busy}
          onClick={() => void mutate(() => api("/api/pricing/overall", { method: "POST", body: JSON.stringify({
            baseFare: Number(overallForm.baseFare), perKm: Number(overallForm.perKm),
            minFare: Number(overallForm.minFare), multiplier: Number(overallForm.multiplier),
          }) }), "Overall pricing saved")}>
          Save overall plan
        </button>
        <p className="hint">Preview: {fmtMoney(Number(overallForm.baseFare) || 0)} + {fmtMoney(Number(overallForm.perKm) || 0)} per km, minimum {fmtMoney(Number(overallForm.minFare) || 0)}, ×{overallForm.multiplier || 1}.</p>
      </Panel>

      <Panel title="General pricing plans" subtitle="Selectable when logging a trip or assigned to a contracted customer" badge={plans.length}>
        <div className="form-grid compact">
          <label>Plan name<input value={planForm.name} onChange={(e) => setPlanForm({ ...planForm, name: e.target.value })} placeholder="e.g. Airport express" /></label>
          <label>Plan type
            <select value={planForm.kind} onChange={(e) => setPlanForm({ ...planForm, kind: e.target.value as "full" | "fixed" })}>
              <option value="full">Full configuration</option>
              <option value="fixed">Fixed rate</option>
            </select>
          </label>
          {planForm.kind === "fixed" ? (
            <label>Fixed rate (KES)<input type="number" value={planForm.fixedRate} onChange={(e) => setPlanForm({ ...planForm, fixedRate: e.target.value })} /></label>
          ) : (
            <>
              <label>Base fare (KES)<input type="number" value={planForm.baseFare} onChange={(e) => setPlanForm({ ...planForm, baseFare: e.target.value })} /></label>
              <label>Per km (KES)<input type="number" value={planForm.perKm} onChange={(e) => setPlanForm({ ...planForm, perKm: e.target.value })} /></label>
              <label>Minimum fare (KES)<input type="number" value={planForm.minFare} onChange={(e) => setPlanForm({ ...planForm, minFare: e.target.value })} /></label>
              <label>Multiplier<input type="number" step="0.05" value={planForm.multiplier} onChange={(e) => setPlanForm({ ...planForm, multiplier: e.target.value })} /></label>
            </>
          )}
        </div>
        <div className="row">
          <button className="primary compact-btn" disabled={busy || !planForm.name.trim()}
            onClick={() => void mutate(() => api("/api/pricing/plans", { method: "POST", body: JSON.stringify({ id: planEditId ?? undefined, ...planForm }) }).then(resetPlanForm), planEditId ? "Plan updated" : "Plan created")}>
            {planEditId ? "Update plan" : "Add plan"}
          </button>
          {planEditId && <button className="ghost-btn compact-btn" onClick={resetPlanForm}>Cancel edit</button>}
        </div>

        <div className="list" style={{ marginTop: 14 }}>
          {plans.length === 0 ? <p className="hint">No general plans yet.</p> : plans.map((plan) => (
            <div className="list-row" key={plan.id}>
              <div className="list-main">
                <strong>{plan.name}</strong>
                <small>{plan.kind === "fixed"
                  ? `Fixed ${fmtMoney(plan.fixedRate)} per trip`
                  : `${fmtMoney(plan.baseFare)} + ${fmtMoney(plan.perKm)}/km · min ${fmtMoney(plan.minFare)} · ×${plan.multiplier}`}</small>
              </div>
              <div className="list-actions">
                <button className="ghost-btn compact-btn" onClick={() => editPlan(plan)}>Edit</button>
                <button className="ghost-btn compact-btn danger-text" onClick={() => setConfirm({
                  title: "Remove plan?",
                  message: `${plan.name} will be deleted. Customers assigned to it will fall back to overall/zone pricing.`,
                  confirmLabel: "Remove plan",
                  onConfirm: () => { void mutate(() => api(`/api/pricing/plans/${encodeURIComponent(plan.id ?? "")}`, { method: "DELETE" }), "Plan removed"); },
                })}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );

  const ridersView = (
    <section className="view view-page">
      <div className="sub-tabs" role="tablist" aria-label="Manage section">
        {([["riders", "Riders"], ["customers", "Customers"], ["pricing", "Pricing"]] as [FleetTab, string][]).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={fleetTab === id} className={fleetTab === id ? "active" : ""} onClick={() => setFleetTab(id)}>{label}</button>
        ))}
      </div>

      <div className="page-scroll fleet-scroll">
        {fleetTab === "riders" && ridersPanel}
        {fleetTab === "customers" && customersPanel}
        {fleetTab === "pricing" && pricingPanel}
      </div>
    </section>
  );

  const zonesView = (
    <section className="view view-page">
      <div className="page-head compact">
        <div>
          <p className="eyebrow">Manager</p>
          <h1>Zones</h1>
        </div>
        <button className="primary compact-btn" onClick={openZoneDrawer}>Draw zone</button>
      </div>
      <div className="page-scroll">
        <div className="zone-cards">
          {zones.map((zone) => (
            <button key={zone.id} className="zone-card" onClick={() => selectZone(zone)}>
              <div className="zone-card-top">
                <span className="dot lg" style={{ background: zone.color }} />
                <div>
                  <strong>{zone.name}</strong>
                  <small>{zone.polygon.length} points</small>
                </div>
              </div>
              <div className="zone-card-stats">
                <span><small>Base</small>{fmtMoney(zone.pricing.baseFare)}</span>
                <span><small>Per km</small>{fmtMoney(zone.pricing.perKm)}</span>
                <span><small>Min</small>{fmtMoney(zone.pricing.minFare)}</span>
                <span><small>Mult</small>x{zone.pricing.multiplier}</span>
              </div>
            </button>
          ))}
          {zones.length === 0 && <p className="hint">No zones yet. Draw one on the map.</p>}
        </div>
      </div>
    </section>
  );

  const tripsView = (
    <section className="view view-page">
      {role === "manager" ? (
        <div className="sub-tabs trips-tabs" role="tablist" aria-label="Trip records">
          {([["trips", "Trips", visibleRides.length], ["payouts", "Payouts", payments.length]] as [TripTab, string, number][]).map(([id, label, count]) => (
            <button key={id} role="tab" aria-selected={tripTab === id} className={tripTab === id ? "active" : ""} onClick={() => setTripTab(id)}>
              {label} <b>{count}</b>
            </button>
          ))}
        </div>
      ) : (
        <div className="page-head compact">
          <div>
            <h1>My trips</h1>
          </div>
          <button className="primary compact-btn" onClick={openTripDrawer}>New trip</button>
        </div>
      )}

      <div className="page-scroll trip-scroll">
        <section className={`latest-trip ${detailRide ? "" : "empty"}`}>
          {!detailRide ? (
            <div className="latest-empty">
              <span className="latest-icon">↗</span>
              <div>
                <strong>No trip selected</strong>
                <p>Log a trip or pick one from the list to see its fare and payout here.</p>
              </div>
            </div>
          ) : (
            <>
              <div className="latest-head">
                <div className="latest-rider">
                  <span className="avatar-sm" style={{ background: detailRider?.color ?? "#888" }}>
                    {(detailRider?.name ?? "?").slice(0, 1)}
                  </span>
                  <div>
                    <small>Latest trip</small>
                    <strong>{detailRider?.name ?? "Rider"}</strong>
                  </div>
                </div>
                <div className="latest-fare">
                  <strong>{fmtMoney(detailRide.estimated_fare)}</strong>
                  <span className={`status-pill ${detailRide.payout_status}`}>{detailRide.payout_status}</span>
                </div>
              </div>

              <div className="latest-route">
                <span className="route-dot origin" />
                <span>{detailRide.origin_label ?? "Origin"}</span>
                <span className="route-arrow">→</span>
                <span className="route-dot dest" />
                <span>{detailRide.destination_label ?? "Destination"}</span>
              </div>

              <div className="latest-meta">
                <span>{detailRide.client}</span>
                <span>{detailRide.distance_km} km</span>
                <span>{detailRide.duration_min} min</span>
                {detailRide.pricing_plan_name && <span>{detailRide.pricing_plan_name}</span>}
                <span>{fmtWhen(detailRide.created_at)}</span>
              </div>

              <div className={`latest-payout ${detailPayment ? "done" : ""}`}>
                {detailPayment ? (
                  <>
                    <span className="payout-mark">✓</span>
                    <div>
                      <strong>Authorized · {fmtMoney(detailPayment.amount)}</strong>
                      <small>by {detailPayment.authorized_by ?? "manager"} · {fmtWhen(detailPayment.created_at)} · Ref {shortId(detailPayment.run_id)}</small>
                    </div>
                  </>
                ) : (
                  <>
                    <span className="payout-mark">!</span>
                    <div>
                      <strong>{detailRide.payout_status === "pending" ? "Payout awaiting approval" : "Payout not authorized yet"}</strong>
                      <small>{role === "manager" ? "Send it for approval from here." : "It will show here once the manager authorizes it."}</small>
                    </div>
                    {role === "manager" && detailRide.payout_status === "unpaid" && (
                      <button className="primary compact-btn" disabled={busy}
                        onClick={() => void mutate(() => api("/api/payouts/start", { method: "POST", body: JSON.stringify({ rideId: detailRide.id }) }), "Payout sent for approval")}>
                        Request payout
                      </button>
                    )}
                  </>
                )}
              </div>

              <div className="latest-actions">
                <button className="ghost-btn compact-btn" onClick={() => { setSelectedRideId(detailRide.id); setView("map"); }}>Show on map</button>
              </div>
            </>
          )}
        </section>

        <div className="metric-strip">
          <span><small>Trips</small><strong>{metrics?.rideCount ?? 0}</strong></span>
          <span><small>Distance</small><strong>{fmtKm(metrics?.totalDistanceKm ?? 0)}</strong></span>
          <span><small>Avg fare</small><strong>{fmtMoney(metrics?.avgFare ?? 0)}</strong></span>
          <span><small>Avg time</small><strong>{avgDuration} min</strong></span>
          {role === "manager" && (
            <>
              <span><small>Authorized</small><strong>{fmtMoney(authorizedTotal)}</strong></span>
              <span><small>Pending</small><strong>{fmtMoney(pendingPayoutAmount)}</strong></span>
            </>
          )}
        </div>

        {role === "manager" && tripTab === "payouts" ? (
          <Panel title="Authorized payouts" badge={payments.length} subtitle="Who got paid and for which trip">
            <div className="record-table">
              {payments.length === 0 ? <p className="hint">No payouts authorized yet.</p> : payments.map((p) => {
                const ride = rides.find((r) => r.id === p.ride_id);
                const rider = riders.find((r) => r.id === ride?.rider_id);
                return (
                  <button className={`trip-row ${detailRideId === p.ride_id ? "selected" : ""}`} key={p.ride_id} onClick={() => setDetailRideId(p.ride_id)}>
                    <div className="trip-row-head">
                      <span className="avatar-sm" style={{ background: rider?.color ?? "#888" }}>{(rider?.name ?? "?").slice(0, 1)}</span>
                      <div className="trip-row-name">
                        <strong>{rider?.name ?? "Rider"}</strong>
                        <small>{ride?.client ?? `Ride ${shortId(p.ride_id)}`}</small>
                      </div>
                      <div className="trip-row-side">
                        <span className="trip-fare">{fmtMoney(p.amount)}</span>
                        <span className="status-pill authorized">authorized</span>
                      </div>
                    </div>
                    <div className="trip-route">{ride ? `${ride.origin_label ?? "Origin"} → ${ride.destination_label ?? "Destination"}` : shortId(p.ride_id)}</div>
                    <div className="trip-meta">
                      <span>By {p.authorized_by ?? "manager"}</span>
                      <span>{fmtWhen(p.created_at)}</span>
                      <span>Ref {shortId(p.run_id)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </Panel>
        ) : (
          <Panel title={role === "manager" ? "All trips" : "Trip history"} badge={visibleRides.length} subtitle="Select a trip to inspect its payout">
            <div className="record-table">
              {visibleRides.length === 0 ? <p className="hint">No trips yet.</p> : visibleRides.map((ride) => {
                const rider = riders.find((r) => r.id === ride.rider_id);
                const primary = role === "manager" ? (rider?.name ?? "Rider") : ride.client;
                const secondary = role === "manager" ? ride.client : (rider?.name ?? "Rider");
                return (
                  <button className={`trip-row ${detailRideId === ride.id ? "selected" : ""}`} key={ride.id} onClick={() => setDetailRideId(detailRideId === ride.id ? null : ride.id)}>
                    <div className="trip-row-head">
                      <span className="avatar-sm" style={{ background: rider?.color ?? "#888" }}>{(rider?.name ?? "?").slice(0, 1)}</span>
                      <div className="trip-row-name">
                        <strong>{primary}</strong>
                        <small>{secondary}</small>
                      </div>
                      <div className="trip-row-side">
                        <span className="trip-fare">{fmtMoney(ride.estimated_fare)}</span>
                        <span className={`status-pill ${ride.payout_status}`}>{ride.payout_status}</span>
                      </div>
                    </div>
                    <div className="trip-route">{ride.origin_label ?? "Origin"} → {ride.destination_label ?? "Destination"}</div>
                    <div className="trip-meta">
                      <span>{ride.distance_km} km</span>
                      <span>{ride.duration_min} min</span>
                      {ride.pricing_plan_name && <span>{ride.pricing_plan_name}</span>}
                      <span>{fmtWhen(ride.created_at)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </Panel>
        )}
      </div>
    </section>
  );

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand-mark" aria-label="Zombie">
          <svg className="z-mark" viewBox="0 0 32 32" width="22" height="22" aria-hidden="true">
            <path d="M7 7h18L7 25h18" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="square" strokeLinejoin="miter" />
            <path d="M10 10h11" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.5" />
          </svg>
        </div>

        <div className="header-center">
          <div className="role-switch" role="tablist" aria-label="Role">
            {(["manager", "rider"] as Role[]).map((item) => (
              <button key={item} className={role === item ? "active" : ""} onClick={() => switchRole(item)} role="tab" aria-selected={role === item}>
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="header-right">
          <span className={`live-dot ${connected ? "on" : ""}`} title={lastSync ? `Synced ${new Date(lastSync).toLocaleTimeString()}` : "Connecting"} />
          <div className="notif-wrap" ref={notifRef}>
            <button className={`icon-btn notif-btn ${notifOpen ? "active" : ""}`} onClick={() => setNotifOpen((v) => !v)} aria-label="Notifications">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 3a5 5 0 0 0-5 5v2.5l-1.5 2.5h13L17 10.5V8a5 5 0 0 0-5-5Z"/><path d="M9 16a3 3 0 0 0 6 0"/></svg>
              {notifCount > 0 && <b className="notif-badge">{notifCount}</b>}
            </button>
            {notifOpen && (
              <div className="popover">
                <div className="popover-head">
                  <strong>Activity</strong>
                  <span className="muted">{notifCount ? `${notifCount} pending` : "All clear"}</span>
                </div>
                <div className="popover-list">
                  {recentActivity.length === 0 ? <p className="hint">No activity yet.</p> : recentActivity.map((item) => (
                    <button className="popover-item" key={item.id} onClick={() => openActivity(item)} title={`Open ${item.title}`}>
                      <span className={`popover-dot ${item.tone}`} />
                      <div>
                        <strong>{item.title}</strong>
                        <small>{item.meta}</small>
                      </div>
                      <time>{fmtWhen(item.when)}</time>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {(error || notice) && (
        <div className={`toast ${error ? "error" : "success"}`} role="status">
          <span>{error || notice}</span>
          <button onClick={() => { setError(""); setNotice(""); }} aria-label="Dismiss">×</button>
        </div>
      )}

      <main className="app-main">
        {!data ? (
          <div className="loading-state">
            <div className="skeleton skeleton-title" />
            <div className="skeleton skeleton-line" />
            <div className="skeleton skeleton-line short" />
            <p className="hint">Loading live fleet data…</p>
          </div>
        ) : (
          <>
            {view === "map" && mapView}
            {view === "queue" && queueView}
            {view === "riders" && ridersView}
            {view === "zones" && zonesView}
            {view === "trips" && tripsView}
          </>
        )}
      </main>

      {confirm && (
        <div className="modal-backdrop" role="presentation" onClick={() => setConfirm(null)}>
          <div className="modal-card" role="dialog" aria-modal="true" aria-label={confirm.title} onClick={(e) => e.stopPropagation()}>
            <strong>{confirm.title}</strong>
            <p>{confirm.message}</p>
            <div className="modal-actions">
              <button className="ghost-btn compact-btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="primary compact-btn danger-btn" onClick={() => { const action = confirm.onConfirm; setConfirm(null); action(); }}>{confirm.confirmLabel ?? "Confirm"}</button>
            </div>
          </div>
        </div>
      )}

      <nav className="bottom-nav" aria-label="Main navigation">
        {nav.map((item) => (
          <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => { setView(item.id); if (item.id !== "map") { setPickTarget("none"); } }} aria-current={view === item.id ? "page" : undefined}>
            <Icon name={item.icon} />
            <span>{item.label}</span>
            {item.id === "queue" && notifCount > 0 && <em>{notifCount}</em>}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Panel({ title, subtitle, badge, children }: { title: string; subtitle?: string; badge?: number; children: React.ReactNode }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {badge ? <span className="badge">{badge}</span> : null}
      </div>
      <div className="panel-body">{children}</div>
    </section>
  );
}

function MetricCard({ label, value, tone, small }: { label: string; value: string; tone: "ink" | "green" | "warn"; small?: boolean }) {
  return (
    <div className={`metric-card ${tone} ${small ? "small" : ""}`}>
      <small>{label}</small>
      <strong>{value}</strong>
    </div>
  );
}

function PinIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10Z" />
      <circle cx="12" cy="11" r="2.5" />
    </svg>
  );
}

function CrosshairIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </svg>
  );
}

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    map: <><path d="M3 6.5 9 3l6 3.5 6-3.5V17.5L15 21l-6-3.5L3 21Z" /><path d="M9 3v14.5M15 6.5V21" /></>,
    check: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>,
    users: <><path d="M16 21v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1" /><circle cx="9.5" cy="7.5" r="3" /><path d="M21 21v-1a4 4 0 0 0-3-3.87M16 4.13a3 3 0 0 1 0 5.75" /></>,
    zones: <><path d="M12 2 3 7l9 5 9-5-9-5Z" /><path d="m3 17 9 5 9-5" /><path d="m3 12 9 5 9-5" /></>,
    trips: <><path d="M14 2H7a2 2 0 0 0-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2V8Z" /><path d="M14 2v6h6" /><path d="M9 13h6M9 17h4" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}
