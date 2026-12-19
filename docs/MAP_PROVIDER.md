# Map provider decision (Nairobi, Kenya)

## Recommendation

Use **MapLibre GL JS + OpenFreeMap** for the base map, and keep our own zones/trips as GeoJSON in SQLite.

```ts
style: "https://tiles.openfreemap.org/styles/liberty"
```

OpenFreeMap serves vector tiles derived from OpenStreetMap. The public instance is free, has no API keys, no registration and no published request/view cap. It explicitly allows commercial use. Attribution is added automatically by MapLibre; keep it visible.

## Why not the obvious alternatives

### `tile.openstreetmap.org` raster tiles

OpenStreetMap data is free, but the OSMF tile servers are donation-funded and their [Tile Usage Policy](https://operations.osmfoundation.org/policies/tiles/) prohibits bulk/prefetch/offline use, requires careful caching, valid identification and has no SLA. Commercial apps can be blocked. Good for casual viewing, bad as the default tile backend for an operations dashboard.

### Google Maps / Mapbox

Excellent Nairobi data, but API-key based and billable. Not "free enough" for a first version where we want unlimited internal dashboards.

### Nominatim geocoding

Nominatim is useful for geocoding, but the public service has strict usage expectations. We therefore do **not** depend on it in the MVP: the manager/rider clicks the map to set trip coordinates and can type a human label. If autocomplete is added later, put it behind our own cached/rate-limited endpoint or self-host.

### Routing / distance

Public demo routers are not production services. The MVP computes distance with haversine over stored coordinates, plus duration estimates and zone pricing. When real routing is needed, self-host OSRM/Valhalla or use a paid provider. This keeps the data model ready for future pricing models.

## Accuracy in Nairobi

OpenStreetMap coverage in Nairobi is generally good for streets, buildings and landmarks, but it is community-maintained and will not match Google's polish everywhere. For this product the base map is context; the commercially important geometry is **our own zone polygons and trip coordinates**, stored in SQLite and rendered as GeoJSON. Those remain accurate regardless of tile provider.

## Sources checked (18 Dec 2026)

- OpenFreeMap: https://openfreemap.org/ (free, no API keys, no view/request limits, commercial use allowed)
- OpenFreeMap Quick Start: https://openfreemap.org/quick_start/ (`https://tiles.openfreemap.org/styles/liberty`)
- OSMF Tile Usage Policy: https://operations.osmfoundation.org/policies/tiles/
- MapLibre GL JS docs: https://maplibre.org/maplibre-gl-js/docs/
- Nominatim API overview: https://nominatim.org/release-docs/latest/api/Overview/

## Implementation in this repo

- `src/frontend/MapView.tsx` initializes MapLibre with the OpenFreeMap Liberty style centered on Nairobi.
- `src/index.ts` serves the MapLibre worker at `/maplibre-gl-worker.mjs` from `node_modules`.
- Zones, riders and trips are GeoJSON sources refreshed from `/api/bootstrap`.
