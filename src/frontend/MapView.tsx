import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import type { Feature, FeatureCollection } from "geojson";
import type { LngLat, Zone } from "../lib/geo";
import type { Ride, Rider as RiderRow } from "../lib/db";

maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

export type MapLayers = { zones: boolean; rides: boolean; riders: boolean };

export type MapViewProps = {
  zones: Zone[];
  riders: RiderRow[];
  rides: Ride[];
  draftPolygon: LngLat[];
  selectedZoneId: string | null;
  zoneMode: boolean;
  layers: MapLayers;
  onMapClick?: (coords: LngLat) => void;
  onDraftChange?: (polygon: LngLat[]) => void;
  onRiderMove?: (riderId: string, coords: LngLat) => void;
};

const ZONE_LAYER_IDS = ["zone-fill", "zone-outline", "zone-label"];
const RIDE_LAYER_IDS = ["ride-lines", "ride-origin", "ride-destination"];

function applyLayerVisibility(map: MlMap, layers: MapLayers) {
  for (const id of ZONE_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layers.zones ? "visible" : "none");
  }
  for (const id of RIDE_LAYER_IDS) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", layers.rides ? "visible" : "none");
  }
}

export default function MapView({
  zones,
  riders,
  rides,
  draftPolygon,
  selectedZoneId,
  zoneMode,
  layers,
  onMapClick,
  onDraftChange,
  onRiderMove,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const readyRef = useRef(false);
  const ridersRef = useRef(riders);
  const zonesRef = useRef(zones);
  const ridesRef = useRef(rides);
  const selectedZoneIdRef = useRef(selectedZoneId);
  const zoneModeRef = useRef(zoneMode);
  const layersRef = useRef(layers);
  const callbacksRef = useRef({ onMapClick, onDraftChange, onRiderMove });

  ridersRef.current = riders;
  zonesRef.current = zones;
  ridesRef.current = rides;
  selectedZoneIdRef.current = selectedZoneId;
  zoneModeRef.current = zoneMode;
  layersRef.current = layers;
  callbacksRef.current = { onMapClick, onDraftChange, onRiderMove };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: "https://tiles.openfreemap.org/styles/liberty",
      center: [36.8219, -1.2921],
      zoom: 11.6,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true }), "top-right");

    map.on("load", () => {
      if (!mapRef.current) return;
      map.addSource("zones", {
        type: "geojson",
        data: zoneCollection(zonesRef.current),
      });
      map.addLayer({
        id: "zone-fill",
        type: "fill",
        source: "zones",
        paint: {
          "fill-color": ["coalesce", ["get", "color"], "#f97316"],
          "fill-opacity": ["case", ["==", ["get", "id"], selectedZoneId], 0.3, 0.14],
        },
      });
      map.addLayer({
        id: "zone-outline",
        type: "line",
        source: "zones",
        paint: {
          "line-color": ["coalesce", ["get", "color"], "#f97316"],
          "line-width": ["case", ["==", ["get", "id"], selectedZoneId], 4, 2],
        },
      });
      try {
        map.addLayer({
          id: "zone-label",
          type: "symbol",
          source: "zones",
          layout: {
            "text-field": ["get", "name"],
            "text-size": 13,
            "text-font": ["Noto Sans Regular"],
          },
          paint: { "text-color": "#111827", "text-halo-color": "#fff", "text-halo-width": 1.5 },
        });
      } catch {
        // Font availability depends on style; labels are non-critical.
      }

      map.addSource("rides", {
        type: "geojson",
        data: rideCollection(ridesRef.current),
      });
      map.addLayer({
        id: "ride-lines",
        type: "line",
        source: "rides",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["case", ["==", ["get", "payout_status"], "authorized"], "#16a34a", "#2563eb"],
          "line-width": 2.5,
          "line-opacity": 0.72,
          "line-dasharray": [2, 1],
        },
      });
      map.addLayer({
        id: "ride-origin",
        type: "circle",
        source: "rides",
        paint: { "circle-radius": 4, "circle-color": "#0f172a" },
      });
      map.addLayer({
        id: "ride-destination",
        type: "circle",
        source: "rides",
        paint: { "circle-radius": 4, "circle-color": "#f59e0b" },
      });

      map.addSource("draft", {
        type: "geojson",
        data: draftCollection(draftPolygonRef.current),
      });
      map.addLayer({
        id: "draft-fill",
        type: "fill",
        source: "draft",
        paint: { "fill-color": "#f97316", "fill-opacity": 0.12 },
      });
      map.addLayer({
        id: "draft-outline",
        type: "line",
        source: "draft",
        paint: { "line-color": "#f97316", "line-width": 2, "line-dasharray": [2, 1] },
      });
      map.addLayer({
        id: "draft-points",
        type: "circle",
        source: "draft",
        filter: ["==", "$type", "Point"],
        paint: { "circle-radius": 5, "circle-color": "#f97316" },
      });
      applyLayerVisibility(map, layersRef.current);
      readyRef.current = true;
    });

    map.on("click", (event) => {
      const coords: LngLat = [event.lngLat.lng, event.lngLat.lat];
      if (zoneModeRef.current) {
        callbacksRef.current.onDraftChange?.([...draftPolygonRef.current, coords]);
      }
      callbacksRef.current.onMapClick?.(coords);
    });

    let moved: Record<string, maplibregl.Marker> = {};
    const syncMarkers = () => {
      const next: Record<string, maplibregl.Marker> = {};
      if (layersRef.current.riders) for (const rider of ridersRef.current) {
        if (rider.lat == null || rider.lng == null) continue;
        const marker = moved[rider.id] ?? new maplibregl.Marker({
          color: rider.color,
          draggable: true,
        });
        marker.setLngLat([rider.lng, rider.lat]);
        const kyc = rider.kyc_status === "verified" ? "✓ Verified" : rider.kyc_status === "pending" ? "KYC pending" : "KYC rejected";
        marker.setPopup(
          new maplibregl.Popup({ offset: 20 }).setHTML(
            `<strong>${escapeHtml(rider.name)}</strong><br/>${escapeHtml(rider.phone)}<br/>${kyc}`,
          ),
        );
        marker.on("dragend", () => {
          const lngLat = marker.getLngLat();
          callbacksRef.current.onRiderMove?.(rider.id, [lngLat.lng, lngLat.lat]);
        });
        marker.addTo(map);
        next[rider.id] = marker;
      }
      for (const [id, marker] of Object.entries(moved)) {
        if (!next[id]) marker.remove();
      }
      moved = next;
    };

    map.on("load", syncMarkers);
    markerSyncRef.current = syncMarkers;

    return () => {
      map.remove();
      mapRef.current = null;
      markerSyncRef.current = null;
    };
  }, []);

  const markerSyncRef = useRef<(() => void) | null>(null);
  const draftPolygonRef = useRef(draftPolygon);
  draftPolygonRef.current = draftPolygon;

  const whenReady = (apply: (map: MlMap) => void) => {
    const map = mapRef.current;
    if (!map) return;
    const run = () => {
      if (!mapRef.current || mapRef.current !== map) return;
      try {
        if (!map.isStyleLoaded()) {
          map.once("idle", () => {
            try { apply(map); } catch { /* map may be mid-teardown */ }
          });
          return;
        }
        apply(map);
      } catch {
        // Style can be transiently unavailable during reload/HMR.
      }
    };
    if (readyRef.current) run();
    else map.once("load", () => {
      readyRef.current = true;
      run();
    });
  };

  useEffect(() => {
    whenReady((map) => applyLayerVisibility(map, layers));
  }, [layers]);

  useEffect(() => {
    whenReady((map) => {
      const source = map.getSource("zones") as GeoJSONSource | undefined;
      source?.setData(zoneCollection(zones));
      if (map.getLayer("zone-fill")) {
        map.setPaintProperty("zone-fill", "fill-opacity", [
          "case", ["==", ["get", "id"], selectedZoneId], 0.3, 0.14,
        ] as any);
      }
      if (map.getLayer("zone-outline")) {
        map.setPaintProperty("zone-outline", "line-width", [
          "case", ["==", ["get", "id"], selectedZoneId], 4, 2,
        ] as any);
      }
    });
  }, [zones, selectedZoneId]);

  useEffect(() => {
    whenReady((map) => {
      const source = map.getSource("rides") as GeoJSONSource | undefined;
      source?.setData(rideCollection(rides));
    });
  }, [rides]);

  useEffect(() => {
    whenReady((map) => {
      const source = map.getSource("draft") as GeoJSONSource | undefined;
      source?.setData(draftCollection(draftPolygon));
    });
  }, [draftPolygon]);

  useEffect(() => {
    markerSyncRef.current?.();
  }, [riders, layers.riders]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = zoneMode ? "crosshair" : "";
  }, [zoneMode]);

  return <div className="map-canvas" ref={containerRef} />;
}

function zoneCollection(zones: Zone[]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: zones.map((zone) => ({
      type: "Feature",
      properties: { id: zone.id, name: zone.name, color: zone.color },
      geometry: {
        type: "Polygon",
        coordinates: [[...zone.polygon, zone.polygon[0]]],
      },
    })),
  };
}

function rideCollection(rides: Ride[]): FeatureCollection {
  const features: Feature[] = [];
  for (const ride of rides.slice(0, 80)) {
    const from: [number, number] = [ride.origin_lng, ride.origin_lat];
    const to: [number, number] = [ride.destination_lng, ride.destination_lat];
    features.push({
      type: "Feature",
      properties: { id: ride.id, payout_status: ride.payout_status },
      geometry: { type: "LineString", coordinates: [from, to] },
    });
    features.push({
      type: "Feature",
      properties: { role: "origin" },
      geometry: { type: "Point", coordinates: from },
    });
    features.push({
      type: "Feature",
      properties: { role: "destination" },
      geometry: { type: "Point", coordinates: to },
    });
  }
  return { type: "FeatureCollection", features };
}

function draftCollection(polygon: LngLat[]): FeatureCollection {
  const features: Feature[] = polygon.map((point) => ({
    type: "Feature",
    properties: {},
    geometry: { type: "Point", coordinates: point },
  }));
  if (polygon.length >= 2) {
    features.push({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: polygon },
    });
  }
  return { type: "FeatureCollection", features };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}
