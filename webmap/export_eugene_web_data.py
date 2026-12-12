"""
Exports the Eugene-wide 30 m site data (all 45,570 mapped POS host trees +
7 raster grids + per-pathogen known cases) to webmap/site_eugene.json.

Kept separate from webmap/site_data.json so the 3 detailed 10 m sites and
Python parity fixture remain unchanged, and the browser can lazy-load
site_eugene.json cleanly.

Run with the plain project .venv from the project root:
    .venv/bin/python webmap/export_eugene_web_data.py
"""

import base64
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "PathogenPy"))
sys.path.insert(0, str(PROJECT_ROOT / "webmap"))

from crs_transform import stateplane_or_south_ift_to_utm10n  # noqa: E402
from export_web_data import GRID_SURFACES, hillshade  # noqa: E402
from pathogens import PATHOGENS  # noqa: E402
from run_real_site_tree_spread import RUNS, load_wind  # noqa: E402
from shapefile_reader import read_point_shapefile  # noqa: E402
from spatial_inputs import load_known_cases, load_site_grid, score_land_cover_for_pathogen  # noqa: E402
from species_crosswalk import to_engine_species  # noqa: E402
from spread_engine import parse_sector_frequencies  # noqa: E402

DATA_ROOT = PROJECT_ROOT / "data"
EUGENE_DIR = DATA_ROOT / "site_eugene"
POS_SHAPEFILE_STEM = DATA_ROOT / "POS_Trees_Master" / "POS_Trees_Master"
OUT_PATH = PROJECT_ROOT / "webmap" / "site_eugene.json"

XY_DECIMALS = 2  # 1 cm precision, keeps 45k-tree JSON compact


def _b64_uint8(array):
    return base64.b64encode(np.ascontiguousarray(array, dtype=np.uint8).tobytes()).decode("ascii")


def _b64_uint16_norm(array):
    """Encode 0-1 float grid as little-endian uint16 (0..65535, ~1.5e-5 precision)."""
    clipped = np.clip(np.nan_to_num(array, nan=0.5), 0.0, 1.0)
    quantized = np.round(clipped * 65535.0).astype("<u2")
    return base64.b64encode(np.ascontiguousarray(quantized).tobytes()).decode("ascii")


def _parse_dbh(raw):
    try:
        v = float(raw)
        return None if pd.isna(v) else round(v, 1)
    except (TypeError, ValueError):
        return None


def main():
    with open(EUGENE_DIR / "grid_meta.json") as f:
        meta = json.load(f)
    with open(EUGENE_DIR / "wind_rose.json") as f:
        wind_rose = json.load(f)

    environment = load_site_grid(EUGENE_DIR)
    wind = load_wind(EUGENE_DIR)

    origin_x = meta["origin_x"]
    origin_y = meta["origin_y"]
    width_m = meta["n_cols"] * meta["resolution_m"]
    height_m = meta["n_rows"] * meta["resolution_m"]

    species = sorted({
        sp for config in PATHOGENS.values() for sp in config["host_susceptibility"]
    })
    species_index = {sp: i for i, sp in enumerate(species)}

    # Gather all standing mapped host trees inside the Eugene 30 m grid box
    ids, xs, ys, sp_idx, dbhs = [], [], [], [], []
    for feat in read_point_shapefile(POS_SHAPEFILE_STEM):
        if feat.get("site_typ") != "T":
            continue
        engine_sp = to_engine_species(feat.get("Tree_speci", ""))
        if engine_sp is None:
            continue
        x_m, y_m = stateplane_or_south_ift_to_utm10n(feat["x"], feat["y"])
        lx = x_m - origin_x
        ly = y_m - origin_y
        if not (0.0 <= lx <= width_m and 0.0 <= ly <= height_m):
            continue
        ids.append(f"POS{feat.get('OBJECTID', '')}")
        xs.append(round(lx, XY_DECIMALS))
        ys.append(round(ly, XY_DECIMALS))
        sp_idx.append(species_index[engine_sp])
        dbhs.append(_parse_dbh(feat.get("diameter")))

    # Collect and merge known cases per pathogen across all registered sites
    known_by_pathogen = {key: {"id": [], "x": [], "y": []} for key in PATHOGENS}
    seen_ids = {key: set() for key in PATHOGENS}
    for pathogen_key, site_name, _ in RUNS:
        df = load_known_cases(DATA_ROOT / site_name / "known_cases.csv")
        src = df[df["infected"]]
        bucket = known_by_pathogen.setdefault(pathogen_key, {"id": [], "x": [], "y": []})
        seen = seen_ids.setdefault(pathogen_key, set())
        for _, row in src.iterrows():
            tid = str(row["tree_id"])
            if tid in seen:
                continue
            seen.add(tid)
            bucket["id"].append(tid)
            bucket["x"].append(round(float(row["x"]) - origin_x, XY_DECIMALS))
            bucket["y"].append(round(float(row["y"]) - origin_y, XY_DECIMALS))

    # Encode grids (uint8 for nlcd & hillshade, uint16 normalized for 5 scored surfaces)
    landcover_codes = np.load(EUGENE_DIR / "landcover.npy")
    default_land_cover = score_land_cover_for_pathogen(landcover_codes, PATHOGENS["anthracnose"])
    slope = np.load(EUGENE_DIR / "slope_degrees.npy").astype(float)
    aspect = np.load(EUGENE_DIR / "aspect_degrees.npy").astype(float)
    grids = {
        "nlcd": _b64_uint8(np.clip(landcover_codes, 0, 255)),
        "hillshade": _b64_uint8(hillshade(slope, aspect)),
    }
    for name in GRID_SURFACES:
        surface_grid = default_land_cover if name == "land_cover" else environment[name]
        grids[name] = _b64_uint16_norm(surface_grid)

    site_entry = {
        "format_version": 1,
        "name": "site_eugene",
        "default_pathogen": "anthracnose",
        "grid_encoding": {
            "nlcd": "uint8",
            "hillshade": "uint8",
            **{name: "uint16 normalized" for name in GRID_SURFACES},
        },
        "grid": {
            "origin_x": origin_x,
            "origin_y": origin_y,
            "resolution_m": meta["resolution_m"],
            "n_rows": meta["n_rows"],
            "n_cols": meta["n_cols"],
            "crs": meta["crs"],
            "row_order": "bottom-up (row 0 = origin_y)",
            "centroid_lat": meta["centroid_lat"],
            "centroid_lon": meta["centroid_lon"],
        },
        "wind": {
            "prevailing_direction_deg": wind["prevailing_direction_deg"],
            "directionality_strength": wind["directionality_strength"],
            "station_id": wind_rose.get("station_id"),
            "station_name": wind_rose.get("station_name"),
            "distance_km": wind_rose.get("distance_km"),
            "calm_percent": wind_rose.get("calm_percent"),
            "sector_frequencies": (
                [round(float(v), 6) for v in parse_sector_frequencies(wind["sector_frequencies"])]
                if wind.get("sector_frequencies") is not None
                else None
            ),
        },
        "known_cases": known_by_pathogen["anthracnose"],
        "known_cases_by_pathogen": known_by_pathogen,
        "trees": {
            "id": ids,
            "x": xs,
            "y": ys,
            "species": sp_idx,
            "dbh_in": dbhs,
        },
        "grids": grids,
    }

    with open(OUT_PATH, "w") as f:
        json.dump(site_entry, f, separators=(",", ":"))

    size_mb = OUT_PATH.stat().st_size / 1e6
    print(f"Wrote {OUT_PATH.relative_to(PROJECT_ROOT)} ({len(ids):,} host trees, {size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
