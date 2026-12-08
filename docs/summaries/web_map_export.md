# Summary: web map data export (phase 1)

Contract: `docs/feature_contracts/web_map.md`. Design note: `docs/notes/web_map_export.md`.

## What changed
1. `webmap/export_web_data.py` was added. It runs in the plain `.venv` in about 4 s.
2. It writes `webmap/site_data.json` (1.49 MB) and `webmap/python_reference.json` (0.21 MB).
3. `tests/test_web_data.py` was added. It has a small Python engine that uses only `site_data.json` and the five port rules. It compares that engine with the reference.
4. No model code was changed.

## Verification
- Command: `.venv/bin/python -m pytest -q`, from the project root.
- Result: 47 passed (43 existing, 4 new).
- Port rules from `site_data.json` alone: risk within 1e-6 and `infected_at_step` exact at all three sites. No tree is within 1e-9 of the threshold in any generation.

| Site | Pathogen | Host trees | Known cases | Newly infected | Generations run |
|---|---|---|---|---|---|
| site | red_ring_rot | 2,147 | 1 | 5 | 2 |
| site_anthracnose | anthracnose | 2,330 | 2 | 27 | 6 |
| site_phytophthora | phytophthora | 1,084 | 1 | 0 | 1 |

"Generations run" includes the final generation that promoted nothing. The new-infection counts match `docs/summaries/test_suite_and_review_2026_11_09.md`.

## Remaining
1. Port the engine to `web/engine.js`. Node is not installed on this machine.
2. Node parity test against `python_reference.json`.
3. Map UI, including user-added trees (see the contract's open questions).
4. Hosting decision.
