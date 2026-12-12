"""
Exports the data the browser web map needs, plus a Python parity fixture
for the JavaScript engine port.

Writes:
- webmap/site_data.json: pathogen config, species list, and per-site grids,
  wind, known cases, and per-tree data.
- webmap/python_reference.json: compute_risk and simulate_spread results per
  tree, for each site's default pathogen.

See docs/feature_contracts/web_map.md and docs/notes/web_map_export.md.

Run with the plain project .venv from the project root. No arcpy is needed:
    .venv/bin/python webmap/export_web_data.py
"""

import base64
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "PathogenPy"))

from pathogens import PATHOGENS  # noqa: E402
from run_real_site_tree_spread import RUNS, load_wind  # noqa: E402
from site_tree_inventory import build_host_inventory  # noqa: E402
from spatial_inputs import NLCD_SCORE_MAP, load_site_grid, score_land_cover_for_pathogen  # noqa: E402
from spread_engine import _sample_grid_at_points, compute_risk, parse_sector_frequencies  # noqa: E402
from spread_simulation import simulate_spread  # noqa: E402

DATA_ROOT = PROJECT_ROOT / "data"
OUT_DIR = PROJECT_ROOT / "webmap"

# Surfaces sampled at every tree. The browser engine computes
# environmental_match from these samples only.
TREE_SURFACES = ["land_cover", "soil", "terrain", "wetness", "exposure"]
# Scored surfaces written as float32 grids. The browser samples these for
# user-added trees and uses them for display. Existing trees use their
# presampled values instead, for exact parity.
GRID_SURFACES = TREE_SURFACES

XY_DECIMALS = 6
SURFACE_DECIMALS = 9

HILLSHADE_AZIMUTH_DEG = 315.0
HILLSHADE_ALTITUDE_DEG = 45.0

NLCD_NAMES = {
    11: "Open water",
    21: "Developed, open space",
    22: "Developed, low intensity",
    23: "Developed, medium intensity",
    24: "Developed, high intensity",
    31: "Barren land",
    41: "Deciduous forest",
    42: "Evergreen forest",
    43: "Mixed forest",
    52: "Shrub/scrub",
    71: "Grassland/herbaceous",
    81: "Pasture/hay",
    82: "Cultivated crops",
    90: "Woody wetlands",
    95: "Emergent herbaceous wetlands",
}

CAVEAT = "Illustrative what-if, not a forecast"


def _b64_uint8(array):
    """Row-major, bottom-up uint8 grid as base64 text."""
    return base64.b64encode(np.ascontiguousarray(array, dtype=np.uint8).tobytes()).decode("ascii")


def _b64_float32(array):
    """Row-major, bottom-up little-endian float32 grid as base64 text."""
    return base64.b64encode(np.ascontiguousarray(array, dtype="<f4").tobytes()).decode("ascii")


def hillshade(slope_degrees, aspect_degrees):
    """
    Standard hillshade (0-255) from slope and aspect grids, both in degrees.
    Aspect is clockwise from north. Flat cells (aspect -1) have slope 0, so
    the aspect term drops out. NaN cells (edge NoData) are mid grey.
    """
    zenith = np.radians(90.0 - HILLSHADE_ALTITUDE_DEG)
    azimuth = np.radians(HILLSHADE_AZIMUTH_DEG)
    slope = np.radians(slope_degrees)
    aspect = np.radians(np.where(aspect_degrees < 0, 0.0, aspect_degrees))
    shade = np.cos(zenith) * np.cos(slope) + np.sin(zenith) * np.sin(slope) * np.cos(azimuth - aspect)
    shade = np.clip(shade, 0.0, 1.0) * 255
    shade = np.where(np.isfinite(shade), shade, 128)
    return np.round(shade).astype(np.uint8)


def _float_list(values, decimals):
    return [round(float(v), decimals) for v in values]


def _nullable_float(value, decimals):
    """None for NA/NaN, else a rounded float."""
    return None if pd.isna(value) else round(float(value), decimals)


def build_site(site_name, pathogen_key, species_index):
    """Returns (site_entry, reference_entry)."""
    site_dir = DATA_ROOT / site_name
    with open(site_dir / "grid_meta.json") as f:
        meta = json.load(f)
    with open(site_dir / "wind_rose.json") as f:
        wind_rose = json.load(f)

    inventory = build_host_inventory(site_dir, write_cache=False)
    environment = load_site_grid(site_dir)
    wind = load_wind(site_dir)
    pathogen_config = PATHOGENS[pathogen_key]
    landcover_codes = np.load(site_dir / "landcover.npy")
    pathogen_land_cover = score_land_cover_for_pathogen(landcover_codes, pathogen_config)

    origin_x = meta["origin_x"]
    origin_y = meta["origin_y"]

    is_known = inventory["infected"].astype(bool).to_numpy()
    # build_host_inventory appends known cases after the hosts. The reference
    # relies on host rows coming first, in this order.
    n_hosts = int((~is_known).sum())
    if is_known[:n_hosts].any():
        raise RuntimeError(f"{site_name}: known cases are not all after the host rows")

    hosts = inventory.iloc[:n_hosts]
    known = inventory.iloc[n_hosts:]
    host_xy_abs = hosts[["x", "y"]].to_numpy(dtype=float)

    trees = {
        "id": hosts["tree_id"].astype(str).tolist(),
        "x": _float_list(host_xy_abs[:, 0] - origin_x, XY_DECIMALS),
        "y": _float_list(host_xy_abs[:, 1] - origin_y, XY_DECIMALS),
        "species": [species_index[sp] for sp in hosts["species"]],
        "dbh_in": [_nullable_float(v, 1) for v in hosts["dbh_in"]],
        "stress_index": _float_list(hosts["stress_index"].astype(float), 6),
        "surfaces": {},
    }
    for name in TREE_SURFACES:
        surface_grid = pathogen_land_cover if name == "land_cover" else environment[name]
        samples = _sample_grid_at_points(
            surface_grid, environment["resolution_m"], host_xy_abs, origin_x, origin_y
        )
        trees["surfaces"][name] = _float_list(samples, SURFACE_DECIMALS)

    slope = np.load(site_dir / "slope_degrees.npy").astype(float)
    aspect = np.load(site_dir / "aspect_degrees.npy").astype(float)
    grids = {
        "nlcd": _b64_uint8(np.clip(landcover_codes, 0, 255)),
        "hillshade": _b64_uint8(hillshade(slope, aspect)),
    }
    for name in GRID_SURFACES:
        surface_grid = pathogen_land_cover if name == "land_cover" else environment[name]
        grids[name] = _b64_float32(surface_grid)

    site_entry = {
        "name": site_name,
        "default_pathogen": pathogen_key,
        "grid": {
            "origin_x": origin_x,
            "origin_y": origin_y,
            "resolution_m": meta["resolution_m"],
            "n_rows": meta["n_rows"],
            "n_cols": meta["n_cols"],
            "crs": meta["crs"],
            "row_order": "bottom-up (row 0 = origin_y)",
            "centroid_lat": meta.get("centroid_lat"),
            "centroid_lon": meta.get("centroid_lon"),
        },
        "wind": {
            "prevailing_direction_deg": wind["prevailing_direction_deg"],
            "directionality_strength": wind["directionality_strength"],
            "station_id": wind_rose.get("station_id"),
            "station_name": wind_rose.get("station_name"),
            "distance_km": wind_rose.get("distance_km"),
            "calm_percent": wind_rose.get("calm_percent"),
            "sector_frequencies": (
                _float_list(parse_sector_frequencies(wind["sector_frequencies"]), 6)
                if wind.get("sector_frequencies") is not None
                else None
            ),
        },
        "known_cases": {
            "id": known["tree_id"].astype(str).tolist(),
            "x": _float_list(known["x"].astype(float) - origin_x, XY_DECIMALS),
            "y": _float_list(known["y"].astype(float) - origin_y, XY_DECIMALS),
        },
        "trees": trees,
        "grids": grids,
    }

    reference_entry = build_reference(inventory, n_hosts, pathogen_key, environment, wind)
    return site_entry, reference_entry


def build_reference(inventory, n_hosts, pathogen_key, environment, wind):
    """compute_risk and simulate_spread outputs for the host rows."""
    config = PATHOGENS[pathogen_key]
    threshold = config["spread_step"]["promotion_threshold"]

    risk_df = compute_risk(inventory, config, environment, wind=wind)
    result, log = simulate_spread(inventory, config, environment, wind=wind, n_steps=None)

    host_risk = risk_df.iloc[:n_hosts]
    host_result = result.iloc[:n_hosts]

    infected_at_step = [None if pd.isna(v) else int(v) for v in host_result["infected_at_step"]]
    risk_at_infection = [None if pd.isna(v) else float(v) for v in host_result["risk_at_infection"]]

    n_initial = int(result["is_initial_case"].sum())
    n_final = int(result["infected"].sum())
    return {
        "pathogen": pathogen_key,
        "promotion_threshold": threshold,
        "n_steps": None,
        "wind_applied": config["transmission_mode"] in ("airborne", "vector"),
        "risk_score": [float(v) for v in host_risk["risk_score"]],
        "dispersal_score": [float(v) for v in host_risk["dispersal_score"]],
        "environmental_match": [float(v) for v in host_risk["environmental_match"]],
        "infected_at_step": infected_at_step,
        "risk_at_infection": risk_at_infection,
        "log": [
            {"step": e["step"], "n_new": len(e["newly_infected"]),
             "cumulative_infected": e["cumulative_infected"]}
            for e in log
        ],
        "summary": {
            "n_initial_cases": n_initial,
            "n_newly_infected": n_final - n_initial,
            "n_cumulative_infected": n_final,
            "generations_with_spread": sum(1 for e in log if e["newly_infected"]),
            # Includes the final generation that promoted nothing.
            "generations_run": len(log),
        },
    }


def main():
    species = sorted({
        sp for config in PATHOGENS.values() for sp in config["host_susceptibility"]
    })
    species_index = {sp: i for i, sp in enumerate(species)}

    sites = {}
    references = {}
    for pathogen_key, site_name, _ in RUNS:
        site_entry, reference_entry = build_site(site_name, pathogen_key, species_index)
        sites[site_name] = site_entry
        references[site_name] = reference_entry
        s = reference_entry["summary"]
        print(f"[{site_name}] {pathogen_key}: {len(site_entry['trees']['id'])} host trees, "
              f"{s['n_initial_cases']} known case(s), +{s['n_newly_infected']} infected over "
              f"{s['generations_with_spread']} generation(s), cumulative {s['n_cumulative_infected']}")

    site_data = {
        "format_version": 1,
        "caveat": CAVEAT,
        "pathogens": PATHOGENS,
        "species": species,
        "tree_surfaces": TREE_SURFACES,
        "grid_surfaces": GRID_SURFACES,
        "grid_encoding": {
            "nlcd": "uint8", "hillshade": "uint8",
            **{name: "float32 little-endian" for name in GRID_SURFACES},
        },
        "nlcd_legend": {
            str(code): {"name": NLCD_NAMES.get(code, str(code)), "score": score}
            for code, score in NLCD_SCORE_MAP.items()
        },
        "sites": sites,
    }
    reference = {
        "format_version": 1,
        "note": "Per-tree results in the same order as site_data.json sites[*].trees.",
        "sites": references,
    }

    OUT_DIR.mkdir(exist_ok=True)
    sites_dir = OUT_DIR / "sites"
    sites_dir.mkdir(exist_ok=True)

    site_path = OUT_DIR / "site_data.json"
    ref_path = OUT_DIR / "python_reference.json"
    meta_path = OUT_DIR / "meta.json"

    with open(site_path, "w") as f:
        json.dump(site_data, f, separators=(",", ":"))
    with open(ref_path, "w") as f:
        json.dump(reference, f, separators=(",", ":"))

    site_files = {}
    for site_name, site_entry in sites.items():
        per_site_path = sites_dir / f"{site_name}.json"
        with open(per_site_path, "w") as f:
            json.dump(site_entry, f, separators=(",", ":"))
        site_files[site_name] = f"sites/{site_name}.json"
    if (OUT_DIR / "site_eugene.json").exists():
        site_files["site_eugene"] = "site_eugene.json"

    meta_payload = {
        "format_version": site_data["format_version"],
        "caveat": site_data["caveat"],
        "pathogens": site_data["pathogens"],
        "species": site_data["species"],
        "tree_surfaces": site_data["tree_surfaces"],
        "grid_surfaces": site_data["grid_surfaces"],
        "grid_encoding": site_data["grid_encoding"],
        "nlcd_legend": site_data["nlcd_legend"],
        "site_files": site_files,
    }
    with open(meta_path, "w") as f:
        json.dump(meta_payload, f, separators=(",", ":"))

    print(f"Wrote {site_path.relative_to(PROJECT_ROOT)} ({site_path.stat().st_size / 1e6:.2f} MB)")
    print(f"Wrote {ref_path.relative_to(PROJECT_ROOT)} ({ref_path.stat().st_size / 1e6:.2f} MB)")
    print(f"Wrote {meta_path.relative_to(PROJECT_ROOT)} ({meta_path.stat().st_size / 1e3:.1f} KB) + {len(sites)} per-site files")


if __name__ == "__main__":
    main()
