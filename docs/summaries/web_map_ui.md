# Summary: Leaflet interactive web map UI (phase 4)

Contract: `docs/feature_contracts/web_map.md`. Design note: `docs/notes/web_map_ui.md`.

## What changed
1. `webmap/crs.js` was added. Closed-form WGS84 UTM Zone 10N (`EPSG:32610`) <-> lat/lon transform matching `PathogenPy/crs_transform.py`, with one Newton refinement step on footpoint latitude for sub-micron round-trip accuracy.
2. `webmap/raster.js` was added. Renders bottom-up `uint8` (`hillshade`, `nlcd`) and scored grids flipped north-up to PNG data URLs for Leaflet `L.imageOverlay`, with matching legends.
3. `PathogenPy/fetch_eugene_layers.py` and `webmap/export_eugene_web_data.py` were added to expand the AOI to all of Eugene (`data/site_eugene/`, 582×482 at 30 m covering 14.46 km × 17.46 km) using public USGS 3DEP elevation, MRLC NLCD 2016 (affine-aligned via GeoTIFF `ModelTransformationTag`), and USDA NRCS Soil Data Access (2,086 SSURGO polygons), exporting `webmap/site_eugene.json` (45,570 host trees, `uint16` normalized scored grids, 6.05 MB).
4. `webmap/engine.js` was extended with `decodeUint16NormalizedGrid`, on-the-fly grid sampling when `trees.surfaces` is omitted, and a 2D spatial grid hash so `computeRisk` + `simulateSpread` across all 45,570 trees run in 12–18 ms.
5. `webmap/index.html`, `webmap/styles.css`, and `webmap/app.js` were added. Static Leaflet 1.9.4 app with a custom high-DPI `TreeCanvasLayer` (smooth rendering and click hit-testing across 45,570 trees) and:
   - Persistent non-forecast caveat badge in the header and epidemic curve card.
   - Four keyless basemaps (Esri World Topo default, Esri Light Gray Canvas, OpenStreetMap, Esri World Imagery satellite).
   - Site picker defaulting to **All of Eugene (45,570 trees · 30 m)** alongside the three detailed 2 km (10 m) sites; per-pathogen known cases on `site_eugene`.
   - Pathogen picker (all 4 pathogens, with scenario default threshold `0.05` for `emerald_ash_borer`), Spread vs Risk views, generation scrubber, and Play/Pause animation.
   - Three click modes: **Inspect**, **Infect**, and **Add Tree** (session-only `{id, x, y, species, dbh_in}` trees sampled live from decoded grids).
   - Live parameter sliders (`promotion_threshold`, `max_dispersal_distance_m`, `decay_rate`, wind toggle/direction/strength with live downwind compass arrow), raster overlay selector + opacity slider, dispersal cutoff rings, and live SVG epidemic curve.
6. `webmap/test_engine_parity.mjs` verifies 3-site Python parity, CRS centroid/round-trip accuracy, raster north-up flips, and the 45,570-tree Eugene site (including spatial-index agreement against direct pairwise kernel).

## Verification
- JS parity, CRS, raster, and Eugene-wide suite (`/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc webmap/test_engine_parity.mjs`): **17/17 passed**.
- Full pytest suite (`.venv/bin/python -m pytest -v`): **51 passed**.
- Cross-validation of `data/site_eugene/` (30 m) against the three 10 m ArcGIS site exports: `91–94%` exact soil drainage class (`r = 0.82–0.96`), NLCD open water overlaps SSURGO Willamette River channel `80.5%`.
- Static DOM binding audit: 60/60 element IDs in `webmap/app.js` verified against `webmap/index.html`; `webmap/app.js` parses cleanly as an ES module.
- Live server running on `http://127.0.0.1:8765/` (`python3 -m http.server 8765 --bind 127.0.0.1 --directory webmap`).

## Remaining
1. Quick interactive smoke test in a browser, on the live site `https://zperna.github.io/PathogenSpread/` or locally at `http://127.0.0.1:8765/`.

Phase 5 (GitHub Pages hosting) is done. See `docs/summaries/web_map_hosting.md`. On 2026-12-08 the live URL returned HTTP 200.
