"""
Checks that webmap/site_data.json holds enough data for the browser engine
port. A small engine here uses only that file and the five port rules in
docs/feature_contracts/web_map.md. It must reproduce
webmap/python_reference.json: risk within 1e-6, infected_at_step exact.

Rerun webmap/export_web_data.py if the model or the data change.
"""

import base64
import json
from pathlib import Path

import numpy as np
import pytest

WEBMAP = Path(__file__).resolve().parents[1] / "webmap"
RISK_TOL = 1e-6
THRESHOLD_FLAG_TOL = 1e-9


@pytest.fixture(scope="module")
def site_data():
    with open(WEBMAP / "site_data.json") as f:
        return json.load(f)


@pytest.fixture(scope="module")
def reference():
    with open(WEBMAP / "python_reference.json") as f:
        return json.load(f)


def env_match(config, surfaces):
    """Rule 1: weighted mean over the surfaces this site has."""
    total, weight_sum = None, 0.0
    for name, weight in config["spatial_weights"].items():
        if name not in surfaces:
            continue
        term = np.asarray(surfaces[name]) * weight
        total = term if total is None else total + term
        weight_sum += weight
    return total / weight_sum


def kernel(config, wind, src_x, src_y, tx, ty):
    """Rules 3 and 4: one source against all targets."""
    dx, dy = tx - src_x, ty - src_y
    dist = np.sqrt(dx * dx + dy * dy)
    rate = config["decay_rate"]
    if config["transmission_mode"] in ("airborne", "vector"):
        bearing = np.degrees(np.arctan2(dx, dy)) % 360
        if wind.get("sector_frequencies") is not None:
            freqs = np.asarray(wind["sector_frequencies"], dtype=float)
            mean_f = float(freqs.mean())
            active_frac = float(np.clip(1.0 - (wind.get("calm_percent") or 0.0) / 100.0, 0.0, 1.0))
            if mean_f > 0.0 and active_frac > 0.0:
                from_deg = (bearing + 180.0) % 360.0
                pos = from_deg / 10.0
                i0 = np.floor(pos).astype(int) % 36
                i1 = (i0 + 1) % 36
                frac = pos - np.floor(pos)
                f = freqs[i0] * (1.0 - frac) + freqs[i1] * frac
                bias = (f - mean_f) / (f + mean_f)
                rate = rate * (1.0 - active_frac * bias)
        else:
            downwind = (wind["prevailing_direction_deg"] + 180) % 360
            rate = rate * (1 - wind["directionality_strength"] * np.cos(np.radians(bearing - downwind)))
    k = np.exp(-rate * dist)
    return np.where(dist > config["max_dispersal_distance_m"], 0.0, k)


def run_port(site, config, species):
    trees = site["trees"]
    tx, ty = np.array(trees["x"]), np.array(trees["y"])
    n = len(tx)
    susceptibility = np.array([
        config["host_susceptibility"].get(sp, 0.0) for sp in (species[i] for i in trees["species"])
    ])
    stress = 1 + (config["stress_multiplier"] - 1) * np.array(trees["stress_index"])
    static = susceptibility * env_match(config, trees["surfaces"]) * stress

    def hazard(best):
        return np.clip(best * static, 0, 1)

    # Rule 2: incremental max. Each generation adds only the new sources.
    best = np.zeros(n)
    for sx, sy in zip(site["known_cases"]["x"], site["known_cases"]["y"]):
        best = np.maximum(best, kernel(config, site["wind"], sx, sy, tx, ty))
    single_step = hazard(best)

    threshold = config["spread_step"]["promotion_threshold"]
    infected_at = [None] * n
    near_threshold = 0
    for step in range(1, 26):
        h = hazard(best)
        open_ = np.array([s is None for s in infected_at])
        near_threshold += int(np.sum(open_ & (np.abs(h - threshold) < THRESHOLD_FLAG_TOL)))
        new = np.where(open_ & (h >= threshold))[0]
        if len(new) == 0:
            break
        for i in new:
            infected_at[i] = step
        for i in new:
            best = np.maximum(best, kernel(config, site["wind"], tx[i], ty[i], tx, ty))
    return single_step, infected_at, near_threshold



ALL_SITES = ["site", "site_redringrot_2", "site_anthracnose", "site_phytophthora"]


@pytest.mark.parametrize("site_name", ALL_SITES)
def test_port_rules_match_python_reference(site_data, reference, site_name):
    site = site_data["sites"][site_name]
    ref = reference["sites"][site_name]
    config = site_data["pathogens"][ref["pathogen"]]

    risk, infected_at, near_threshold = run_port(site, config, site_data["species"])

    # Python gives already-infected trees risk 0. Host rows are never
    # infected at step 0, so every host is a target here.
    assert np.max(np.abs(risk - np.array(ref["risk_score"]))) < RISK_TOL
    assert infected_at == ref["infected_at_step"]
    assert near_threshold == 0, f"{near_threshold} tree(s) within {THRESHOLD_FLAG_TOL} of threshold"


def test_reference_matches_recorded_runner_results(reference):
    """Counts from docs/notes/wind_rose_kernel.md (2026-12-12)."""
    expected = {
        "site": 7,
        "site_redringrot_2": 552,
        "site_anthracnose": 84,
        "site_phytophthora": 0,
    }
    for site_name, n_new in expected.items():
        assert reference["sites"][site_name]["summary"]["n_newly_infected"] == n_new


@pytest.mark.parametrize("site_name", ALL_SITES)
def test_float32_grids_match_tree_samples(site_data, site_name):
    """User-added trees are sampled from the grids. Sampling the grids at
    existing trees must give their presampled values."""
    site = site_data["sites"][site_name]
    grid = site["grid"]
    res, n_rows, n_cols = grid["resolution_m"], grid["n_rows"], grid["n_cols"]
    x, y = np.array(site["trees"]["x"]), np.array(site["trees"]["y"])
    col = np.clip(np.floor(x / res).astype(int), 0, n_cols - 1)
    row = np.clip(np.floor(y / res).astype(int), 0, n_rows - 1)
    for name in site_data["grid_surfaces"]:
        raw = base64.b64decode(site["grids"][name])
        surface = np.frombuffer(raw, dtype="<f4").reshape(n_rows, n_cols)
        sampled = surface[row, col].astype(float)
        assert np.max(np.abs(sampled - np.array(site["trees"]["surfaces"][name]))) < 1e-6, name


def test_site_eugene_merges_known_cases_across_sites():
    """site_eugene.json must merge known cases when a pathogen has multiple registered sites."""
    with open(WEBMAP / "site_eugene.json") as f:
        eugene = json.load(f)
    by_pathogen = eugene["known_cases_by_pathogen"]
    assert by_pathogen["red_ring_rot"]["id"] == ["SITE001", "SITE002", "SITE003", "SITE004"]
    assert len(by_pathogen["red_ring_rot"]["x"]) == 4
    assert len(by_pathogen["red_ring_rot"]["y"]) == 4
    assert len(by_pathogen["anthracnose"]["id"]) == 2
    assert len(by_pathogen["phytophthora"]["id"]) == 1
    assert by_pathogen["emerald_ash_borer"]["id"] == []


def test_split_meta_and_site_files_match_site_data(site_data):
    """meta.json + sites/<name>.json must match site_data.json identically."""
    with open(WEBMAP / "meta.json") as f:
        meta = json.load(f)

    for key in (
        "format_version",
        "caveat",
        "pathogens",
        "species",
        "tree_surfaces",
        "grid_surfaces",
        "grid_encoding",
        "nlcd_legend",
    ):
        assert meta[key] == site_data[key], key

    site_files = meta["site_files"]
    assert "site_eugene" in site_files
    assert (WEBMAP / site_files["site_eugene"]).exists()
    for site_name in ALL_SITES:
        assert site_name in site_files
        per_site_path = WEBMAP / site_files[site_name]
        assert per_site_path.exists()
        with open(per_site_path) as f:
            assert json.load(f) == site_data["sites"][site_name], site_name
