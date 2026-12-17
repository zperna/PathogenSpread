# Design note: MapLibre GL JS web map migration

Contract: `docs/feature_contracts/web_map_maplibre.md`.

## Approach
1. Use MapLibre GL JS v5 via UNPKG (`maplibre-gl@5/dist/maplibre-gl.css` and `maplibre-gl@5/dist/maplibre-gl.js`) because v5 is the latest major release supporting global `maplibregl` script loading without a bundler.
2. Keep `engine.js`, `raster.js`, and all JSON data untouched. Add `[lon, lat]` helpers to `crs.js` rather than flipping tuples inline across `app.js`.

## Two-source WebGL tree rendering
- `trees-base` (GeoJSON, built once per site load and cached): holds every host tree with `{ idx, sp }` properties (`sp` = integer species index). Two WebGL `circle` layers (`trees-base-nonhost`, `trees-base-susceptible`) filter by `sp` via `map.setFilter(...)`. Switching pathogens updates GPU filters in < 1 ms without re-serializing 45,570 points.
- `trees-active` (GeoJSON, rebuilt on recompute / generation scrub): holds only the subset of trees that need distinct colors or borders right now — positive-risk hosts in Risk view, infected trees (`step <= currentGen`) in Spread view, clicked initial host sources, and session-only user-added trees.
- Three ordered `circle` layers draw from `trees-active` (`trees-active-highlight`, `trees-active-sources`, `trees-active-added`), guaranteeing infected fronts, clicked sources, and user-added trees always render above base trees and scale smoothly with zoom via `interpolate` paint expressions.

## Basemaps and style lifecycle
- Five keyless basemaps:
  - `ofm_positron` (default): OpenFreeMap Positron vector style (`https://tiles.openfreemap.org/styles/positron`).
  - `ofm_liberty`: OpenFreeMap Liberty vector style (`https://tiles.openfreemap.org/styles/liberty`).
  - `esri_topo`: inline MapLibre raster style using Esri World Topo tiles.
  - `osm`: inline MapLibre raster style using OpenStreetMap tiles.
  - `satellite`: inline MapLibre raster style using Esri World Imagery tiles.
- Calling `map.setStyle(...)` resets custom sources and layers. `ensureCustomLayers()` runs on every `style.load` event and re-attaches the raster overlay, AOI box, dispersal rings, and tree sources/layers in deterministic z-order (raster overlay below AOI/rings/trees; on vector styles, the raster overlay sits above land/water polygons or at top of basemap layers, cleanly beneath our trees).

## Hit-testing and markers
- Map clicks in `inspect` / `infect` mode use `map.queryRenderedFeatures` with a pixel bounding box (`10 px` desktop, `22 px` coarse pointer) across the 5 tree circle layers, prioritizing `trees-active-added` > `trees-active-sources` > `trees-active-highlight` > `trees-base-susceptible` > `trees-base-nonhost`, then closest screen distance.
- Known cases (at most 1–4 per site) use DOM `maplibregl.Marker` elements with the existing `.known-case-diamond` styling and `stopPropagation()` on click so their popup does not trigger map click handling.
- Dispersal cutoff rings are generated in UTM metres (`utmCircleRingLonLat`, 64 vertices) and rendered as a dashed GeoJSON line layer.
