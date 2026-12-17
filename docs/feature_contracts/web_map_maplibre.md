# Feature contract: MapLibre GL JS web map migration

## Problem
The interactive web map uses Leaflet 1.9.4 with a custom 2D `<canvas>` layer (`TreeCanvasLayer`) that only redraws on `moveend`/`zoomend` and relies solely on raster tile basemaps. On mobile pinch-zoom and desktop drag over the 45,570-tree Eugene site, trees snap after gestures rather than moving continuously at 60 fps.

## Goal
Replatform the map rendering layer in `webmap/` from Leaflet 1.9.4 to **MapLibre GL JS v5** (build-free CDN ES module setup) while preserving 100% of existing UI features, mobile responsiveness, engine parity, and data files.

## Scope
1. `webmap/crs.js`: keep all existing exports unchanged; add `[lon, lat]` helpers (`localToLonLat`, `siteBoundsLonLat`, `siteImageCornersLonLat`, `utmCircleRingLonLat`) for MapLibre's `[lon, lat]` convention, exact 4-corner image overlays, and UTM dispersal rings.
2. `webmap/index.html` and `webmap/styles.css`: swap Leaflet CDN links for MapLibre GL JS v5 CDN links, update basemap picker to include keyless OpenFreeMap vector styles (`Positron`, `Liberty`) alongside Esri Topo, OpenStreetMap, and Esri Satellite, and update map control/popup CSS rules.
3. `webmap/app.js`: replace Leaflet map/layer calls with MapLibre GL JS:
   - Two-source WebGL tree architecture: one static GeoJSON source (`trees-base`) built once per site with instant GPU species filtering, plus one small dynamic GeoJSON source (`trees-active`) for positive-risk, infected, clicked-source, and session-only added trees so live slider drags stay fast.
   - Native `type: "image"` source using exact 4-corner UTM bounds for raster overlays (`hillshade`, `nlcd`, and the 5 scored surfaces).
   - GeoJSON line layers for the AOI boundary and UTM dispersal cutoff rings.
   - `maplibregl.Marker` for known cases and `maplibregl.Popup` for tree inspection.
   - `map.queryRenderedFeatures` hit-testing with coarse-pointer padding on touch devices.
4. `webmap/test_engine_parity.mjs`: add unit checks for the new `crs.js` helpers.

## Success criteria
1. Zero changes to `webmap/engine.js`, `webmap/raster.js`, `webmap/meta.json`, `webmap/site_eugene.json`, `webmap/sites/*.json`, or any Python model code.
2. All 75+ `pytest` tests and all JS parity tests pass, including new tests for `localToLonLat`, `siteImageCornersLonLat`, and `utmCircleRingLonLat`.
3. Every DOM element ID bound in `webmap/app.js` matches `webmap/index.html`, and `webmap/app.js` parses cleanly as an ES module with zero Leaflet references left.
4. All existing features work across desktop and mobile: all 5 sites (defaulting to All of Eugene), all 4 pathogens, Spread vs Risk views, generation scrubber & playback, 36-sector wind rose & manual wind sliders, per-pathogen NLCD overlays, Inspect/Infect/Add Tree modes, session-only added trees, basemap switching, and the non-forecast caveat.

## Non-goals
- No build step, bundler, or npm dependencies.
- No change to spread math, wind rose math, or exported site JSON schemas.
- No 3D DEM terrain extrusion in this pass (can be layered on later now that MapLibre is in place).
