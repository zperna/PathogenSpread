# Feature contract: interactive web map

## Problem
The spread engine runs only in Python. Users see static PNG outputs. They cannot pick their own source trees or change parameters and see the result.

## Goal
Make an interactive web map that runs the spread engine in the browser. The user clicks trees to infect them, picks a pathogen, and changes parameters. The map recomputes single-step risk and multi-generation spread live.

This is an illustrative what-if tool. It is not a forecast. Every view must show that caveat.

## Phases
1. **Data export (done).** `webmap/export_web_data.py` writes the browser data and a Python parity fixture.
2. **Engine port (done).** `webmap/engine.js` ports `compute_risk` and `simulate_spread` as a dependency-free ES module.
3. **Parity test (done).** A JavaScript parity script compares `webmap/engine.js` with `webmap/python_reference.json` (runs under macOS `jsc` or Node, and via `pytest`).
4. **Map UI (done).** Leaflet web app in `webmap/` with site and pathogen pickers, click-to-infect, session-only user-added trees, parameter sliders, raster overlays, risk and spread views, and epidemic curve.
5. **Hosting (done).** GitHub Pages via `.github/workflows/pages.yml`, deploying only the static browser assets from `webmap/` after running `node webmap/test_engine_parity.mjs`.

## Scope of phase 1
1. `webmap/export_web_data.py`. It runs in the plain `.venv`. It needs no arcpy.
2. `webmap/site_data.json`. For each of the three real sites:
   - grid metadata, wind summary, known cases,
   - grids as base64: NLCD codes and hillshade (uint8), and the five scored surfaces (float32),
   - per host tree: x and y in metres from the site origin, species index, DBH, and the five scored surfaces (`land_cover`, `soil`, `terrain`, `wetness`, `exposure`) sampled at the tree.
   - It also holds the full `PATHOGENS` config and the species list.
3. `webmap/python_reference.json`. For each site's default pathogen: `compute_risk` output and `simulate_spread` output per tree.

## Inputs
- All sites registered in `data/site_registry.json` (`data/site`, `data/site_redringrot_2`, `data/site_anthracnose`, `data/site_phytophthora`), plus `data/site_eugene` for the Eugene-wide 30 m view.
- `build_host_inventory`, `load_site_grid`, `wind_rose.json`, `pathogens.PATHOGENS`.

## Engine port rules (phase 2 must match Python)
1. Environmental match is the weighted mean of the pathogen's `spatial_weights` surfaces. Skip surfaces the site does not have. Divide by the weights of the present surfaces only.
2. Dispersal is the max over sources, not the sum.
3. The cutoff is exactly `max_dispersal_distance_m`. Wind changes the decay rate, not the cutoff.
4. Wind applies only to `airborne` and `vector` modes. Bearing is `atan2(dx, dy)`, 0 = north. Downwind = `prevailing_direction_deg + 180`.
5. `stress_index` is 0 for all POS trees. Stress has no effect at these sites yet.

## Success criteria (phase 1)
1. The exporter runs in the plain `.venv` and writes both JSON files.
2. The reference reproduces the current runner results: red ring rot 5 trees over 2 generations, anthracnose 27 trees over 6 generations, phytophthora no spread. These counts exclude initial cases.
3. A Python check that uses only `site_data.json` and the five port rules reproduces the reference: risk within 1e-6, `infected_at_step` exact. This shows the exported data is enough for the port.
4. Sampling the float32 grids at each existing tree gives its presampled values within 1e-6.
5. All existing tests still pass.

## Scope of phase 2 and phase 3
1. `webmap/engine.js`. Plain ES module with no build step and no external dependencies. Runs in browsers, macOS `jsc`, and Node.
2. Exports:
   - Base64 grid decoders (`decodeUint8Grid`, `decodeFloat32Grid`, `decodeSiteGrids`) and nearest-neighbor grid sampling (`sampleGridAtPoint`, `sampleSurfacesAtPoint`) for session-only user-added trees.
   - Core helpers matching the five port rules (`computeEnvironmentalMatch`, `dispersalKernel`).
   - `computeRisk(site, pathogenConfig, speciesList, options)` and `simulateSpread(site, pathogenConfig, speciesList, options)`.
3. Supports interactive UI needs without changing default parity:
   - Custom source coordinates or clicked initial-infected host tree IDs.
   - Session-only user-added trees (`{id, x, y, species, dbh_in}`) sampled from the float32 grids while existing trees keep their presampled values.
   - Optional wind override (`null` to disable) and optional `promotionThreshold` / `nSteps` overrides. If `simulateSpread` is called for a pathogen with no `spread_step` (such as `emerald_ash_borer`) and no `promotionThreshold` override, it throws a clear error matching Python.
4. `webmap/test_engine_parity.mjs` and `tests/test_js_engine.py`. Run `webmap/engine.js` against `webmap/site_data.json` and `webmap/python_reference.json` for all three sites, plus edge-case and user-added-tree tests.

## Success criteria (phase 2 and phase 3)
1. `webmap/engine.js` reproduces `webmap/python_reference.json` at all three sites: `risk_score`, `dispersal_score`, and `environmental_match` within `1e-6`, `infected_at_step` exact, `risk_at_infection` within `1e-6`, and `log`/`summary` exact.
2. Decoded float32 grid sampling at every existing tree matches its presampled surface values within `1e-6`.
3. User-added trees, clicked initial-infected host trees, zero-source runs, `nSteps` caps, and missing `spread_step` errors match Python engine semantics.
4. The JS parity suite runs from `.venv/bin/python -m pytest` (using `node` or macOS `jsc`) and all existing tests still pass.

## Scope of phase 4 (Leaflet map UI)
1. `webmap/crs.js`. Pure-JS WGS84 UTM Zone 10N (`EPSG:32610`) ↔ lat/lon conversion (Snyder Transverse Mercator forward and inverse), so `site_data.json` keeps local metre coordinates with no exporter change.
2. `webmap/raster.js`. Renders bottom-up `uint8` (`nlcd`, `hillshade`) and `float32` scored grids flipped north-up to offscreen canvas data URLs for Leaflet `L.imageOverlay`.
3. `webmap/index.html`, `webmap/styles.css`, `webmap/app.js`. Static Leaflet app (`preferCanvas: true` for smooth rendering of 2,330+ trees) with:
   - Visible non-forecast caveat on every view and chart.
   - Basemap switcher (Carto Light, OpenStreetMap, Esri Satellite) and toggleable raster overlay with opacity slider.
   - Site picker (`site_eugene`, `site_anthracnose`, `site`, `site_redringrot_2`, `site_phytophthora`) and pathogen picker (all 4 pathogens).
   - Risk view (single-step hazard) and Spread view (multi-generation steps with generation scrubber and play/pause).
   - Click-to-inspect and click-to-infect on any tree, plus known-case toggle and source reset.
   - Session-only user-added trees (`{id, x, y, species, dbh_in}`) placed by clicking inside the 2 km × 2 km AOI and sampled from the decoded float32 grids.
   - Live parameter sliders (`promotion_threshold`, `max_dispersal_distance_m`, `decay_rate`, wind direction/strength/toggle) and live SVG epidemic curve.

## Success criteria (phase 4)
1. `webmap/crs.js` matches all three sites' `centroid_lat` / `centroid_lon` within `1e-6` degrees and round-trips local `(x, y)` within `1e-6` m.
2. Serving `webmap/` locally renders the Leaflet map, all trees, raster overlays, and epidemic curve with zero console errors.
3. Default counts shown in the UI match the Python reference (`site`: +5, `site_anthracnose`: +27, `site_phytophthora`: 0).
4. Clicking a tree to infect, adding a session-only tree, switching sites/pathogens, and moving parameter sliders update the map and epidemic curve live.

## Scope of phase 5 (GitHub Pages hosting)
1. `.github/workflows/pages.yml` deploys only the static runtime assets (`index.html`, `styles.css`, `app.js`, `engine.js`, `crs.js`, `raster.js`, `site_data.json`, `site_eugene.json`) plus `.nojekyll` to GitHub Pages at `https://zperna.github.io/PathogenSpread/`.
2. The workflow runs `node webmap/test_engine_parity.mjs` on Node 20 before uploading the Pages artifact, gating deploys on all JS parity, CRS, raster, and Eugene-wide checks.
3. `README.md` documents both the GitHub Pages URL and local `python3 -m http.server` preview.

## Open questions
None. All five phases are implemented; enable GitHub Pages with Source = **GitHub Actions** in repository settings after pushing `main`.

## User-added trees (decided 2026-12-07)
1. Users can add trees they find in the field. They click the map and set species and DBH.
2. Added trees last for the current session only. A page reload clears them.
3. An added tree has no presampled surfaces. The browser samples the five scored grids at the tree's cell (nearest neighbour, the same rule as `_sample_grid_at_points`). The export writes all five scored grids as float32 for this.
4. Existing trees keep their presampled values. This keeps exact parity for them.
5. Keep added trees as a plain list of `{id, x, y, species, dbh_in}`. This lets a later version save them in the browser, export them as a file, or share them through a server. Those options are future work, not in scope now.

## Multi-site known-case merge (updated 2026-12-08)
1. `webmap/export_web_data.py` reads `run_real_site_tree_spread.RUNS` (backed by `data/site_registry.json`), so `site_redringrot_2` is exported into `webmap/site_data.json` and `webmap/python_reference.json`.
2. `webmap/export_eugene_web_data.py` merges known cases across all registered sites for the same pathogen (deduplicated by `tree_id`) instead of overwriting per site. On `site_eugene.json`, `red_ring_rot` now holds all 4 known cases (`SITE001` through `SITE004`).
3. `tests/test_web_data.py` and `webmap/test_engine_parity.mjs` verify parity, float32 grid sampling, and CRS projection across all 4 detailed sites plus the 4-case Eugene merge.

## Non-goals
- No change to model code or model output.
- No persistence or server-side storage for user-added trees.
- No calibration or validation of the model.
