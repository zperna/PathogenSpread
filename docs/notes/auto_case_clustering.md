# Design note: automatic case clustering

Contract: `docs/feature_contracts/auto_case_clustering.md`.

## Approach
1. `PathogenPy/case_clustering.py` is a pure module. It has no arcpy and no pandas.
   - `grid_side_m(span)` returns `max(MIN_GRID_SIDE_M, span + 2 * GRID_MARGIN_M)`.
   - `cluster_points(points)` takes `(oid, x, y)` tuples in meters. It returns clusters sorted by lowest OID. Each cluster has `oids`, `center_x`, `center_y` and `grid_side_m`.
2. Merge rule: single linkage. All point pairs are sorted by `(distance, oid_a, oid_b)`. The sort makes the result independent of input order. A pair merges two groups if the distance is at most `LINK_DISTANCE_M` and the merged grid side is at most `MAX_GRID_SIDE_M`.
3. `PathogenPy/site_registry.py` reads and writes `data/site_registry.json`. It has no arcpy.
   - `match_clusters(clusters, entries)` links each cluster to an existing registry entry by shared OIDs.
   - No shared OID: new entry, folder `<pathogen>_c<lowest OID>`.
   - One entry shared: the cluster keeps that folder. The OID list and grid change.
   - Two or more entries shared: a bridge. The function raises `BridgeError`. The export stops.
4. `export_site_layers.py` reads every point of a layer, clusters the points, matches them to the registry, exports one grid per cluster, and writes the registry. A `--plan` flag prints the plan and exports nothing.
5. Other scripts read the registry through `site_registry.load_sites()`. They keep no site list.

## Registry format
`data/site_registry.json` is a list of entries:

| key | meaning |
|---|---|
| `folder` | folder under `data/` |
| `layer` | feature class in `PathogenProject.gdb` |
| `pathogen` | key in `pathogens.py` |
| `prefix` | output basename prefix. Files are `<prefix>_risk`, `<prefix>_tree_risk`, `<prefix>_tree_spread`. |
| `known_cases_name` | basename of the known-cases shapefile in `outputs/gis/` |
| `oids` | member OBJECTIDs |
| `grid_side_m` | last exported grid side |

The first registry holds the 4 existing grids. It keeps their current folder names and prefixes. This is why the existing files do not change.

## Assumptions
1. OBJECTIDs in a feature class stay stable. A deleted and re-added point gets a new OBJECTID and counts as a new case.
2. All coordinates are projected to UTM 10N meters before clustering. Distances are straight-line.
3. A point removed from a layer stays in its registry entry. The export reports it. It does not edit the registry.

## Verification (2026-11-24)
| criterion | result |
|---|---|
| 1. Current data gives the 4 existing grids | PASS. `export_site_layers.py --plan` lists `site`, `site_redringrot_2`, `site_phytophthora`, `site_anthracnose`, all "unchanged", all 2000 m. |
| 2. Re-export changes no existing data | PASS for science data. A forced `--all` export left every `.npy`, `.json` and `.csv` under `data/` identical in git. The `.tif` files are identical too. Only `gis_reference/*.tif.xml` changed (creation timestamp). `.tfw` and `.aux.xml` show line-ending warnings only. Re-running the risk, tree risk, spread, shapefile and field-check scripts changed no tracked file in `outputs/`. |
| 3. Unit tests | PASS. `tests/test_case_clustering.py`, 11 tests: one point, near points, far points, a cluster past 2 km, the grid cap split, shuffled input order, and 4 registry cases (grow, unchanged, new, bridge). |
| 4. Join and new-folder behavior | Covered by the registry unit tests. Not tested against the live layer. |
| 5. No hardcoded site list | PASS. The wind, risk raster, tree risk, spread, shapefile, field-check and import scripts read `data/site_registry.json`. |
| 6. Points inside the grid with 500 m margin | By construction (`grid_side_m = max(2000, span + 1000)`). Not checked on exported arrays. |
| 7. 3 km span gives a 4 km grid | PASS in unit test `test_three_km_span_gives_four_km_grid`. A real 4 km export was not run. |

## Remaining
1. A grid larger than 2 km has not been exported. Run time and DEM download cost are unknown (contract open question).
2. The `gis_reference/*.tif.xml` timestamp changes are not staged. They are noise.
3. A new far-apart case must still be exported with `export_site_layers.py`, then the run scripts. The run scripts do not call the export.
4. New sites need `fetch_wind_rose.py` to run once. It fetches for every site in the registry.
