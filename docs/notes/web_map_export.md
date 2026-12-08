# Design note: web map data export

Contract: `docs/feature_contracts/web_map.md`, phase 1.

## Approach
1. For each site, call `build_host_inventory(write_cache=False)`. This does not rewrite the tracked `host_inventory.csv` files.
2. Split the inventory. Host rows are trees. Known-case rows are sources. `build_host_inventory` appends the known cases last, so host order is kept.
3. Call `load_site_grid` for the scored surfaces. Sample each surface at each tree with `spread_engine._sample_grid_at_points`. This is the same function the engine uses, so the samples match exactly.
4. Call `compute_risk` and `simulate_spread` on the full inventory for the reference. Write host rows only, in the same order as `site_data.json`.

## Data layout
- Tree data is columnar (one array per field). This keeps the file small.
- Tree x and y are metres from the grid origin, rounded to 1e-6 m. The kernel changes by less than 1e-7 at that rounding.
- Sampled surfaces are rounded to 1e-9.
- Grids are row-major and bottom-up (row 0 = `origin_y`), the same as the `.npy` files. The browser must flip rows to draw them north-up.
- Scored grids are quantized to uint8 (`round(score * 255)`). They are for display only. The engine must use the per-tree samples, not the grids.
- Hillshade uses sun azimuth 315 degrees and altitude 45 degrees. NaN cells are mid grey.

## Assumptions
1. Known-case species codes (`PsMe`, `PlHi`, `ChLa`) are not engine keys. The engine reads only source positions, so the export stores only id, x, and y for known cases.
2. Default pathogen per site comes from `run_real_site_tree_spread.RUNS`.
3. `simulate_spread` runs to stall with `n_steps=None` (cap 25), as in the runner.
