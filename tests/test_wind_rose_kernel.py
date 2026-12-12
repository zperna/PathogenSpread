import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.append(str(Path(__file__).resolve().parents[1] / "PathogenPy"))

from pathogens import PATHOGENS
from spread_engine import _bearing_matrix, _dispersal_kernel, compute_risk, parse_sector_frequencies

DATA_ROOT = Path(__file__).resolve().parents[1] / "data"


def _load_real_wind(site_name):
    with open(DATA_ROOT / site_name / "wind_rose.json") as f:
        return json.load(f)


def test_parse_sector_frequencies_dict_and_list():
    eug = _load_real_wind("site_anthracnose")
    arr = parse_sector_frequencies(eug["sector_frequencies"])
    assert arr.shape == (36,)
    # 355-004 -> center 0 deg -> index 0
    assert arr[0] == pytest.approx(eug["sector_frequencies"]["355-004"])
    # 175-184 -> center 180 deg -> index 18
    assert arr[18] == pytest.approx(eug["sector_frequencies"]["175-184"])
    # 345-354 -> center 350 deg -> index 35
    assert arr[35] == pytest.approx(eug["sector_frequencies"]["345-354"])
    assert np.allclose(parse_sector_frequencies(arr.tolist()), arr)


def test_uniform_rose_and_100_percent_calm_match_isotropic():
    bearings = np.array([[0.0], [45.0], [90.0], [180.0], [270.0], [355.0]])
    dists = np.full_like(bearings, 80.0)
    iso = _dispersal_kernel(dists, decay_rate=0.02, max_dispersal_m=200.0)

    uniform_wind = {"sector_frequencies": [2.5] * 36, "calm_percent": 10.0}
    k_uniform = _dispersal_kernel(dists, 0.02, 200.0, bearing_deg=bearings, wind_bias=uniform_wind)
    assert np.allclose(k_uniform, iso, atol=1e-12)

    eug = _load_real_wind("site_anthracnose")
    calm_wind = {**eug, "calm_percent": 100.0}
    k_calm = _dispersal_kernel(dists, 0.02, 200.0, bearing_deg=bearings, wind_bias=calm_wind)
    assert np.allclose(k_calm, iso, atol=1e-12)


def test_eugene_bimodal_rose_favors_both_north_and_south_over_east_west():
    eug = _load_real_wind("site_anthracnose")
    # Targets at 100 m north (0), east (90), south (180), west (270)
    bearings = np.array([[0.0], [90.0], [180.0], [270.0]])
    dists = np.full_like(bearings, 100.0)
    k = _dispersal_kernel(dists, 0.02, 200.0, bearing_deg=bearings, wind_bias=eug).ravel()
    k_n, k_e, k_s, k_w = k
    assert k_n > k_e and k_n > k_w
    assert k_s > k_e and k_s > k_w


def test_higher_calm_percent_monotonically_reduces_anisotropy():
    creswell = _load_real_wind("site")
    bearings = np.array([[20.0], [110.0]])  # strong downwind vs weak cross-wind
    dists = np.full_like(bearings, 80.0)

    spreads = []
    for calm in (0.0, 25.0, 54.77, 80.0, 100.0):
        w = {**creswell, "calm_percent": calm}
        k = _dispersal_kernel(dists, 0.03, 150.0, bearing_deg=bearings, wind_bias=w).ravel()
        spreads.append(abs(k[0] - k[1]))

    for i in range(len(spreads) - 1):
        assert spreads[i] >= spreads[i + 1]
    assert spreads[-1] == pytest.approx(0.0, abs=1e-12)


def test_circular_wrap_interpolation_is_continuous_across_north():
    # Wind blowing FROM 0 deg (355-004) peaks -> downwind is 180 deg (south)
    # Wind blowing FROM 350 deg (345-354) and 0 deg both high -> 175 deg smoothly blends
    freqs = [1.0] * 36
    freqs[0] = 9.0   # FROM 0 deg -> downwind 180 deg
    freqs[35] = 5.0  # FROM 350 deg -> downwind 170 deg
    wind = {"sector_frequencies": freqs, "calm_percent": 0.0}

    k_170 = _dispersal_kernel(np.array([[80.0]]), 0.02, 200.0, bearing_deg=np.array([[170.0]]), wind_bias=wind)[0, 0]
    k_175 = _dispersal_kernel(np.array([[80.0]]), 0.02, 200.0, bearing_deg=np.array([[175.0]]), wind_bias=wind)[0, 0]
    k_180 = _dispersal_kernel(np.array([[80.0]]), 0.02, 200.0, bearing_deg=np.array([[180.0]]), wind_bias=wind)[0, 0]
    assert k_170 < k_175 < k_180


def test_soil_pathogen_ignores_wind_rose():
    eug = _load_real_wind("site_anthracnose")
    inv = pd.DataFrame([
        {"tree_id": "S", "x": 0.0, "y": 0.0, "species": "oak", "stress_index": 0.0, "infected": True},
        {"tree_id": "N", "x": 0.0, "y": 15.0, "species": "oak", "stress_index": 0.0, "infected": False},
        {"tree_id": "E", "x": 15.0, "y": 0.0, "species": "oak", "stress_index": 0.0, "infected": False},
    ])
    res = compute_risk(inv, PATHOGENS["phytophthora"], environment=None, wind=eug)
    n_risk = res.loc[res["tree_id"] == "N", "risk_score"].iloc[0]
    e_risk = res.loc[res["tree_id"] == "E", "risk_score"].iloc[0]
    assert n_risk == pytest.approx(e_risk, abs=1e-12)


def test_cosine_fallback_when_sector_frequencies_absent():
    wind = {"prevailing_direction_deg": 270.0, "directionality_strength": 0.5}
    dists = np.array([[50.0], [50.0]])
    bearings = np.array([[90.0], [270.0]])  # east (downwind) vs west (upwind)
    k = _dispersal_kernel(dists, 0.02, 100.0, bearing_deg=bearings, wind_bias=wind).ravel()
    assert k[0] == pytest.approx(np.exp(-0.02 * 0.5 * 50.0))
    assert k[1] == pytest.approx(np.exp(-0.02 * 1.5 * 50.0))
