from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1] / "PathogenPy"))

import numpy as np

from pathogens import PATHOGENS
from spread_engine import compute_risk, compute_risk_raster
from spatial_inputs import (
    NLCD_SCORE_MAP,
    generate_synthetic_spatial_surfaces,
    load_site_grid,
    score_land_cover_for_pathogen,
)
from synthetic_data import generate_douglas_fir_grove_inventory


def test_spatial_surface_generation():
    env = generate_synthetic_spatial_surfaces(area_size_m=1200, resolution_m=50, seed=13)

    assert "land_cover" in env
    assert "nlcd_codes" not in env
    assert env["land_cover"].min() >= 0.0
    assert env["land_cover"].max() <= 1.0
    assert "soil" in env
    assert "terrain" in env
    assert "moisture" in env
    assert "temp" in env


def test_compute_risk_with_spatial_inputs():
    inventory = generate_douglas_fir_grove_inventory(n_trees=60, n_index_cases=3, seed=11)
    environment = generate_synthetic_spatial_surfaces(area_size_m=1200, resolution_m=50, seed=13)

    result = compute_risk(inventory, PATHOGENS["red_ring_rot"], environment)

    assert "risk_score" in result.columns
    assert "environmental_match" in result.columns
    assert result.loc[~result["infected"], "risk_score"].max() > 0


def test_every_pathogen_has_valid_nlcd_score_map():
    for name, cfg in PATHOGENS.items():
        lc_map = cfg.get("land_cover_scores")
        assert isinstance(lc_map, dict) and lc_map, name
        for code in NLCD_SCORE_MAP:
            assert code in lc_map, f"{name} missing NLCD code {code}"
            assert 0.0 <= lc_map[code] <= 1.0, f"{name} code {code} out of range"

    anth = PATHOGENS["anthracnose"]["land_cover_scores"]
    rrr = PATHOGENS["red_ring_rot"]["land_cover_scores"]
    eab = PATHOGENS["emerald_ash_borer"]["land_cover_scores"]

    assert anth[41] > anth[42]
    assert anth[21] > anth[42] and anth[22] > anth[42]
    assert rrr[42] > rrr[41]
    assert eab[90] >= max(eab.values())


def test_real_site_uses_pathogen_land_cover_scores():
    site_dir = Path(__file__).resolve().parents[1] / "data" / "site_anthracnose"
    env = load_site_grid(site_dir)
    assert "nlcd_codes" in env

    anth_cfg = PATHOGENS["anthracnose"]
    legacy_cfg = {k: v for k, v in anth_cfg.items() if k != "land_cover_scores"}

    anth_lc = score_land_cover_for_pathogen(env["nlcd_codes"], anth_cfg)
    legacy_lc = score_land_cover_for_pathogen(env["nlcd_codes"], legacy_cfg)
    assert anth_lc.mean() > legacy_lc.mean()

    src = np.array([[env["origin_x"] + 1000.0, env["origin_y"] + 1000.0]])
    r_anth = compute_risk_raster(anth_cfg, env, src)
    r_legacy = compute_risk_raster(legacy_cfg, env, src)
    assert r_anth.max() > r_legacy.max()
