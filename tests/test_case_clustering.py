import random
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "PathogenPy"))

import case_clustering as cc
import site_registry as sr


def test_one_point():
    clusters = cc.cluster_points([(7, 100.0, 200.0)])
    assert len(clusters) == 1
    assert clusters[0]["oids"] == [7]
    assert clusters[0]["grid_side_m"] == 2000


def test_two_near_points_merge():
    clusters = cc.cluster_points([(1, 0, 0), (2, 500, 0)])
    assert len(clusters) == 1
    assert clusters[0]["center_x"] == 250


def test_two_far_points_stay_separate():
    clusters = cc.cluster_points([(1, 0, 0), (2, 3400, 0)])
    assert [c["oids"] for c in clusters] == [[1], [2]]


def test_cluster_grows_past_2km():
    # Chain of points 900 m apart. Span 3600 m gives side 4600 m.
    pts = [(i + 1, i * 900.0, 0.0) for i in range(5)]
    clusters = cc.cluster_points(pts)
    assert len(clusters) == 1
    assert clusters[0]["grid_side_m"] == 3600 + 1000


def test_grid_cap_splits_long_chain():
    # Span would reach 9000 m. Side 10000 m is over the 6000 m cap.
    pts = [(i + 1, i * 900.0, 0.0) for i in range(11)]
    clusters = cc.cluster_points(pts)
    assert len(clusters) > 1
    assert all(c["grid_side_m"] <= cc.MAX_GRID_SIDE_M for c in clusters)
    assert sorted(o for c in clusters for o in c["oids"]) == list(range(1, 12))


def test_three_km_span_gives_four_km_grid():
    pts = [(1, 0, 0), (2, 900, 0), (3, 1800, 0), (4, 2700, 0), (5, 3000, 0)]
    clusters = cc.cluster_points(pts)
    assert len(clusters) == 1
    assert clusters[0]["grid_side_m"] == 4000


def test_input_order_does_not_matter():
    pts = [(i + 1, random.Random(i).uniform(0, 8000), random.Random(i + 99).uniform(0, 8000)) for i in range(30)]
    expected = cc.cluster_points(pts)
    for seed in range(5):
        shuffled = pts[:]
        random.Random(seed).shuffle(shuffled)
        assert cc.cluster_points(shuffled) == expected


def _entry(folder, oids):
    return {"folder": folder, "layer": "L", "pathogen": "p", "prefix": folder,
            "known_cases_name": folder + "_k", "oids": oids, "grid_side_m": 2000}


def test_registry_keeps_folder_when_cluster_grows():
    entries = [_entry("a", [1, 2])]
    clusters = cc.cluster_points([(1, 0, 0), (2, 100, 0), (3, 400, 0)])
    plan, _ = sr.match_clusters("L", "p", clusters, entries)
    assert plan[0][1]["folder"] == "a"
    assert plan[0][1]["oids"] == [1, 2, 3]
    assert plan[0][2] == "changed"


def test_registry_unchanged_status():
    entries = [_entry("a", [1, 2])]
    clusters = cc.cluster_points([(1, 0, 0), (2, 100, 0)])
    plan, _ = sr.match_clusters("L", "p", clusters, entries)
    assert plan[0][2] == "unchanged"


def test_registry_new_far_cluster_gets_new_folder():
    entries = [_entry("a", [1])]
    clusters = cc.cluster_points([(1, 0, 0), (9, 8000, 0)])
    plan, _ = sr.match_clusters("L", "p", clusters, entries)
    by_status = {s: e for _c, e, s in plan}
    assert by_status["unchanged"]["folder"] == "a"
    assert by_status["new"]["folder"] == "site_p_c9"


def test_registry_bridge_point_raises():
    entries = [_entry("a", [1]), _entry("b", [2])]
    clusters = cc.cluster_points([(1, 0, 0), (2, 1800, 0), (3, 900, 0)])
    assert len(clusters) == 1
    with pytest.raises(sr.BridgeError):
        sr.match_clusters("L", "p", clusters, entries)
