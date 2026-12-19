export type LngLat = [number, number];

export type ZonePricing = {
  baseFare: number;
  perKm: number;
  minFare: number;
  multiplier: number;
};

export type ZoneRecord = {
  id: string;
  name: string;
  color: string;
  polygon_json: string;
  pricing_json: string;
  created_at?: string;
};

export type Zone = Omit<ZoneRecord, "polygon_json" | "pricing_json"> & {
  polygon: LngLat[];
  pricing: ZonePricing;
};

export type RideMetrics = {
  distanceKm: number;
  durationMin: number;
  originZoneId: string | null;
  destinationZoneId: string | null;
  originZoneName: string | null;
  destinationZoneName: string | null;
  multiplier: number;
  estimatedFare: number;
};

const EARTH_RADIUS_KM = 6371;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(a: LngLat, b: LngLat): number {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

/** Ray casting. Polygon points are [lng, lat]. */
export function pointInPolygon(point: LngLat, polygon: LngLat[]): boolean {
  if (!polygon || polygon.length < 3) return false;
  const [x, y] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function zoneFromRecord(record: ZoneRecord): Zone {
  return {
    id: record.id,
    name: record.name,
    color: record.color,
    created_at: record.created_at,
    polygon: JSON.parse(record.polygon_json) as LngLat[],
    pricing: JSON.parse(record.pricing_json) as ZonePricing,
  };
}

export function computeRideMetrics({
  origin,
  destination,
  zones,
  durationMin,
}: {
  origin: LngLat;
  destination: LngLat;
  zones: Zone[];
  durationMin?: number;
}): RideMetrics {
  const distanceKm = Number(haversineKm(origin, destination).toFixed(2));
  const originZone = zones.find((zone) => pointInPolygon(origin, zone.polygon)) ?? null;
  const destinationZone =
    zones.find((zone) => pointInPolygon(destination, zone.polygon)) ?? null;
  const multiplier = Math.max(
    originZone?.pricing.multiplier ?? 1,
    destinationZone?.pricing.multiplier ?? 1,
  );
  const base = originZone?.pricing ?? destinationZone?.pricing ?? {
    baseFare: 80,
    perKm: 35,
    minFare: 120,
    multiplier: 1,
  };
  const estimatedFare = Math.max(
    base.minFare,
    Math.round(base.baseFare + distanceKm * base.perKm * multiplier),
  );

  return {
    distanceKm,
    durationMin: durationMin ?? Math.max(4, Math.round(distanceKm * 3.4)),
    originZoneId: originZone?.id ?? null,
    destinationZoneId: destinationZone?.id ?? null,
    originZoneName: originZone?.name ?? null,
    destinationZoneName: destinationZone?.name ?? null,
    multiplier,
    estimatedFare,
  };
}
