# Summary: web map data export (phase 1)

Contract: `docs/feature_contracts/web_map.md`. Design note: `docs/notes/web_map_export.md`.

## What changed
1. `webmap/export_web_data.py` was added. It runs in the plain `.venv` in about 4 s.
2. It writes `webmap/site_data.json` (4.05 MB, 1.7 MB gzipped) and `webmap/python_reference.json` (0.21 MB). The five scored grids are float32, so the browser can sample them for session-only user-added trees.
3. `tests/test_web_data.py` was added. It has a small Python engine that uses only `site_data.json` and the five port rules. It compares that engine with the reference.
4. No model code was changed.

## Verification
- Command: `.venv/bin/python -m pytest -q`, from the project root.
- Result: 50 passed (43 existing, 7 new).
- Grid sampling at existing trees gives the presampled values within 1e-6 at all three sites, for all five surfaces.
- Port rules from `site_data.json` alone: risk within 1e-6 and `infected_at_step` exact at all three sites. No tree is within 1e-9 of the threshold in any generation.

| Site | Pathogen | Host trees | Known cases | Newly infected | Generations run |
|---|---|---|---|---|---|
| site | red_ring_rot | 2,147 | 1 | 5 | 2 |
| site_redringrot_2 | red_ring_rot | 2,360 | 3 | 644 | 21 |
| site_anthracnose | anthracnose | 2,330 | 2 | 27 | 6 |
| site_phytophthora | phytophthora | 1,084 | 1 | 0 | 1 |

"Generations run" includes the final generation that promoted nothing.

## Multi-site update (2026-12-08)
1. Fixed `webmap/export_eugene_web_data.py` to merge known cases per pathogen across all registered sites (deduplicated by `tree_id`) instead of overwriting. `webmap/site_eugene.json` (6.05 MB) now includes all 4 `red_ring_rot` known cases (`SITE001` to `SITE004`).
2. Re-ran `webmap/export_web_data.py` to include `site_redringrot_2` in `webmap/site_data.json` (5.45 MB) and `webmap/python_reference.json` (0.31 MB).
3. Added `site_redringrot_2` to `SITE_ORDER` and `SITE_LABELS` in `webmap/app.js`.
4. Extended `tests/test_web_data.py` and `webmap/test_engine_parity.mjs` to cover all 4 detailed sites and the merged Eugene known cases.
5. Verification: `.venv\Scripts\pytest.exe tests/ -v` passed (64 passed, 1 skipped because `node` is not installed locally; GitHub Actions runs `webmap/test_engine_parity.mjs`). Verified `site_redringrot_2` float32 grids are finite and centroid coordinates match the UTM formula within `1e-9` degrees.
6. Re-check on macOS (2026-12-08): `.venv/bin/python -m pytest -q` gave 65 passed, 0 skipped. The JS parity suite ran under macOS `jsc`.
