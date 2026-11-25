# Feature contract: automatic case clustering into site grids

## Problem
`export_site_layers.py` builds one 2 km grid for each case layer. It centers the grid on the midpoint of all points. If points are far apart, the midpoint grid covers none of them. This happened on 2026-11-24, when RedRingRot gained 3 points about 3.4 km from the first.

The 2026-11-24 fix is manual. A person must list OBJECTIDs in `CASE_LAYERS`. A person must also add the new site to five more scripts. A missed step fails silently or breaks a run.

The standing rule is: cases that are far apart get their own grid (see memory note `new-grid-per-disparate-cluster`). The rule should not depend on a person remembering the steps.

## Goal
Group each case layer's points into clusters by distance. Build one grid per cluster. Keep one registry file that every script reads for the list of sites. A new observed case then needs only a new point in the layer, then a re-export.

## Scope
1. **Clustering function, new.** A pure function in `PathogenPy/case_clustering.py`. It takes points (OBJECTID, x, y in meters) and returns clusters. No arcpy. No new dependency.
2. **Site registry, new.** `data/site_registry.json`. One entry for each grid: folder name, source feature class, pathogen key, output basename prefix, member OBJECTIDs. `export_site_layers.py` writes it. All other scripts read it.
3. **`export_site_layers.py`, changed.** Replaces the manual `CASE_LAYERS` OBJECTID lists. It reads each layer, clusters the points, and exports one grid per cluster.
4. **Registry readers, changed.** `fetch_wind_rose.py`, `run_real_site_risk_raster.py`, `run_real_site_tree_risk.py`, `run_real_site_tree_spread.py`, `export_tree_points.py`, `export_field_check_list.py` and `import_risk_raster.py` read the registry. They no longer keep their own site lists.

## Clustering rule
1. Two groups merge when their closest points are at most `LINK_DISTANCE_M` apart. Default: 1000 m. One value applies to all pathogens (decided 2026-11-24).
2. A merge is refused if the merged grid would be wider than `MAX_GRID_SIDE_M`. Default: 6000 m. This caps run time and DEM download size. Refused groups stay separate, even if they are within link distance.
3. Result does not depend on input order.
4. A single point is a valid cluster.

## Grid size rule
The grid grows with the cluster (decided 2026-11-24).
1. Span = the larger of the cluster's x range and y range.
2. Grid side = `max(2000 m, span + 2 x GRID_MARGIN_M)`. `GRID_MARGIN_M` default: 500 m.
3. The grid is square. It is centered on the middle of the cluster's bounding box. Cell size stays 10 m.
4. All current clusters span under 1000 m. Their grids stay 2 km, so they do not change.

## Naming and stability
1. A cluster folder name is `<layer slug>_c<lowest OBJECTID in the cluster>`. The lowest OBJECTID does not change when cases are added later. The folder name stays stable as the cluster grows.
2. Existing folders keep their names through registry entries: `site`, `site_phytophthora`, `site_anthracnose`, `site_redringrot_2`. Output basenames also stay as they are.
3. A new point that falls within link distance of an existing cluster joins it. The grid re-centers and grows to fit the new bounding box. The export reports this as a change. The old outputs for that folder are overwritten. No dated copy is kept (decided 2026-11-24). Git history holds earlier versions.
4. A new point that bridges two existing clusters would merge them. The export stops and reports it. It does not merge without confirmation from the user.

## Inputs
- Point layers `RedRingRot`, `Phytophthora`, `Anthracnose` in `PathogenProject.gdb`.
- The existing registry, if it exists.

## Outputs
- `PathogenPy/case_clustering.py` and `data/site_registry.json`.
- One `data/<folder>/` for each cluster, in the format the current export writes.
- Changes to the scripts listed in Scope item 4.
- A unit test file for the clustering function.
- A design note and a verification note.

## Success criteria
1. On the current data, clustering gives exactly the existing 4 grids: `site` (RedRingRot OID 1), `site_redringrot_2` (OIDs 2 to 4), `site_phytophthora`, `site_anthracnose`.
2. Re-exporting with no new points leaves every existing file in `data/` and `outputs/` byte-identical in git.
3. Unit tests pass for: one point, two near points, two far points, a chain that would exceed the grid size cap, a cluster that grows past 2 km, a bridge point, and shuffled input order.
4. Adding a synthetic point 500 m from an existing cluster joins that cluster. Adding one 8 km away creates a new folder. No other site changes.
5. No site list remains hardcoded in any script that reads the registry.
6. Every cluster's points lie inside its exported grid with at least 500 m margin.
7. A synthetic cluster with a 3000 m span exports a grid of 4000 m per side.

## Non-goals
1. No removal of cases. A deleted point leaves its cluster and folder as they are. The export reports it.
2. No change to the 10 m cell size. The 2 km size is now a minimum, not a fixed value.
3. No change to model behavior. This is a data-layout change only. A short verification note is still required.
4. No merging of grids. Each cluster stays its own grid, with its own wind rose and its own outputs.
5. No automatic ArcGIS Pro project edits. The user adds new layers to the map and saves from the Pro UI.

## Definition of done
1. This contract exists.
2. A design note records the clustering rule and the registry format.
3. `case_clustering.py`, the registry, and the reader changes exist.
4. Tests pass in the plain `.venv`. The export runs under Pro's Python.
5. The verification note records success criteria 1 to 7.
6. An update summary lists what remains.

## Decisions (2026-11-24)
1. One link distance (1000 m) for all pathogens. A per-pathogen value is a later change if needed.
2. The grid grows with the cluster.
3. No dated copy of old outputs when a grid changes.

## Open question
1. Is 6000 m a sound `MAX_GRID_SIDE_M`? A 6 km grid has 360,000 cells at 10 m. The first large export will show the real run time and DEM download cost.
