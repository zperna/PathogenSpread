# Design note: web map engine port

Contract: `docs/feature_contracts/web_map.md`, phases 2 and 3.

## Approach
1. Write `webmap/engine.js` as a plain ES module with no bundler and no external packages. Keep all web map assets together in `webmap/` rather than splitting into a separate `web/` directory.
2. Add `webmap/package.json` with `{"type": "module"}` so Node treats `webmap/engine.js` as an ES module when run directly, alongside browsers (`<script type="module">`) and macOS JavaScriptCore (`jsc`).
3. Keep the five port rules isolated in small pure functions (`computeEnvironmentalMatch`, `dispersalKernel`) called by both `computeRisk` and `simulateSpread`.
4. Use incremental max in `simulateSpread`: compute the initial best dispersal kernel from initial sources once, then update `best[j]` only from trees newly infected in the current generation. This matches Python's `kernel.max(axis=1)` and avoids recomputing old source pairs on every generation.

## Tree representation and user-added trees
- Existing site trees stay in the columnar arrays exported by `site_data.json` and use their presampled `trees.surfaces` values for exact Python parity.
- Optional session-only user-added trees are passed as `{id, x, y, species, dbh_in}` (matching the contract). `species` accepts either a string host key (e.g. `"douglas_fir"`) or an integer index into `speciesList`. `stress_index` defaults to `0.0`.
- Each user-added tree samples the five float32 grids (`land_cover`, `soil`, `terrain`, `wetness`, `exposure`) at `col = clamp(floor(x / resolution_m), 0, n_cols - 1)`, `row = clamp(floor(y / resolution_m), 0, n_rows - 1)`.
- Callers can pass pre-decoded `decodedGrids` from `decodeSiteGrids(site)` so grid decoding happens once per site load rather than on every slider change.

## Interactive overrides and edge cases
- **Sources:** By default, initial sources come from `site.known_cases`. Callers can pass `includeKnownCases: false`, an explicit `sources: [{x, y}]` list, and/or `initialInfectedIds` (existing or user-added tree IDs clicked by the user).
- **Already-infected host trees:** In `computeRisk`, any host tree in `initialInfectedIds` receives `risk_score = 0`, `dispersal_score = 0`, `susceptibility = 0`, `environmental_match = 0`, and `stress_amplification = 1` (matching `spread_engine.py`). In `simulateSpread`, it starts with `is_initial_case = true`, `infected = true`, `infected_at_step = 0`, `risk_at_infection = null`.
- **Zero sources or zero susceptible targets:** `computeRisk` returns zero risk scores; `simulateSpread` stops immediately with an empty `log` (matching `spread_engine.py` and `spread_simulation.py`).
- **Missing `spread_step` (Emerald Ash Borer):** `simulateSpread` reads `options.promotionThreshold ?? pathogenConfig.spread_step?.promotion_threshold`. If neither is provided, it throws a clear `Error` matching `spread_simulation.py`. Phase 4 UI can either supply a slider threshold or disable spread for EAB.
- **Float32 decoding:** `decodeFloat32Grid` reads little-endian IEEE-754 floats via `DataView` (or direct `Float32Array` view on little-endian hosts) after base64 decoding via `atob` (with `Buffer` fallback in Node).

## Parity verification without Node
- Node is not installed on this machine, but macOS includes JavaScriptCore (`/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc`), which executes ES modules natively.
- `webmap/test_engine_parity.mjs` detects whether it is running under `node` or `jsc`, reads `site_data.json` and `python_reference.json`, and asserts parity and unit cases.
- `tests/test_js_engine.py` invokes `node` if available, else `jsc`, so `.venv/bin/python -m pytest` verifies the real JS engine automatically.
