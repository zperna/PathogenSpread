# Summary: MapLibre GL JS web map migration

Contract: `docs/feature_contracts/web_map_maplibre.md`. Design note: `docs/notes/web_map_maplibre.md`.

## What changed
1. `webmap/crs.js` gained `[lon, lat]` helpers (`localToLonLat`, `siteBoundsLonLat`, `siteImageCornersLonLat`, `utmCircleRingLonLat`) while keeping all existing `[lat, lon]` exports intact.
2. `webmap/index.html` swapped Leaflet 1.9.4 for MapLibre GL JS v5 via UNPKG CDN and updated the basemap dropdown to include keyless **OpenFreeMap Positron (Vector Light)** (default), **OpenFreeMap Liberty (Vector Streets)**, **Esri World Topo**, **OpenStreetMap**, and **Esri World Imagery (Satellite)**.
3. `webmap/styles.css` replaced `.leaflet-bottom` with `.maplibregl-ctrl-bottom-left`/`.maplibregl-ctrl-bottom-right` and added `.maplibregl-popup` and `.maplibregl-canvas` cursor styling.
4. `webmap/app.js` replaced the custom 2D `TreeCanvasLayer` and all Leaflet APIs with MapLibre GL JS:
   - Two-source WebGL circle architecture: `trees-base` (cached once per site with instant GPU species filtering via `map.setFilter`) + `trees-active` (only positive-risk, infected, clicked-source, and session-only added trees, keeping live slider drags fast).
   - Native `type: "image"` source with exact 4-corner UTM coordinates (`siteImageCornersLonLat`) and nearest-neighbor raster resampling for all 7 site grid overlays.
   - GeoJSON line layers for the AOI boundary and 64-vertex UTM dispersal cutoff rings.
   - `maplibregl.Marker` for known cases, `maplibregl.Popup` for tree inspection, and `map.queryRenderedFeatures` hit-testing with coarse-pointer touch padding.
   - Style-reload lifecycle (`style.load` -> `syncAllMapLayers`) preserving all overlays, sources, rings, and added trees across vector/raster basemap switches.
5. `webmap/test_engine_parity.mjs` added tests for `localToLonLat`, `siteBoundsLonLat`, `siteImageCornersLonLat`, and `utmCircleRingLonLat` across all four detailed sites.
6. Zero changes to `webmap/engine.js`, `webmap/raster.js`, exported site JSONs, or Python model code.

## Verification
- JS engine, CRS, raster, wind-rose, and Eugene-wide suite (`jsc webmap/test_engine_parity.mjs`): **23/23 passed**.
- Full test suite (`.venv/bin/python -m pytest -q`): **75 passed in 0.97 s**.
- Static audit: 0 Leaflet references left in `webmap/index.html`, `webmap/styles.css`, and `webmap/app.js`; 81/81 DOM IDs verified; `webmap/app.js` parses cleanly as an ES module.
- Local preview server started on `http://127.0.0.1:8766/`.

## Remaining
1. Interactive smoke test in your browser at `http://127.0.0.1:8766/` (basemap switching, smooth pinch/pan over 45,570 trees, click-to-inspect/infect, add-tree mode, raster overlays, mobile viewport).
2. Commit and push to `main` (GitHub Actions will deploy automatically via `.github/workflows/pages.yml`).
