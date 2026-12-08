# Summary: web map engine port and parity test (phases 2 and 3)

Contract: `docs/feature_contracts/web_map.md`. Design note: `docs/notes/web_map_engine.md`.

## What changed
1. `webmap/engine.js` was added. It is a dependency-free ES module porting `compute_risk` and `simulate_spread`, base64 grid decoders (`uint8` and little-endian `float32`), nearest-neighbor grid sampling for session-only user-added trees, clicked initial-infected host trees, and parameter overrides.
2. `webmap/package.json` was added (`{"type": "module"}`) so Node loads `webmap/engine.js` as an ES module alongside browsers and macOS `jsc`.
3. `webmap/test_engine_parity.mjs` was added. It verifies all three sites against `webmap/python_reference.json`, float32 grid sampling against presampled tree surfaces, user-added trees, clicked initial host trees, zero-source runs, `nSteps` limits, missing `spread_step` errors (`emerald_ash_borer`), and port rules 1, 3, and 4.
4. `tests/test_js_engine.py` was added so `.venv/bin/python -m pytest` runs `webmap/test_engine_parity.mjs` automatically using `node` when available, or macOS `jsc` otherwise.
5. `docs/feature_contracts/web_map.md` was updated to standardize on `webmap/engine.js` and record Phase 2 and Phase 3 scope and criteria. No Python model code was changed.

## Verification
- Direct JS run: `/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc webmap/test_engine_parity.mjs` -> 12/12 JS tests passed.
- Full test suite: `.venv/bin/python -m pytest -v` -> 51 passed in 0.67 s (50 existing, 1 new JS parity suite test).

| Site | Pathogen | Max `risk_score` diff | Max `dispersal_score` diff | Max `environmental_match` diff | `infected_at_step` | JS runtime (`computeRisk` + `simulateSpread`) |
|---|---|---|---|---|---|---|
| site | red_ring_rot | 1.29e-9 | 4.03e-9 | 2.19e-10 | exact | 3 ms |
| site_anthracnose | anthracnose | 9.49e-10 | 7.24e-9 | 2.00e-10 | exact | 3 ms |
| site_phytophthora | phytophthora | 0.00e+0 | 0.00e+0 | 3.08e-10 | exact | < 1 ms |

## Remaining
1. Phase 4: Interactive Map UI (site and pathogen pickers, click-to-infect, session-only user-added trees, parameter sliders, risk and spread views, epidemic curve, and visible non-forecast caveat).
2. Phase 5: Hosting decision (GitHub Pages with Leaflet vs standalone canvas/artifact).
