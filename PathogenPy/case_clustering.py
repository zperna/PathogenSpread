"""
Groups known-case points into clusters. One cluster becomes one site grid.
Pure Python. No arcpy, no pandas.

See docs/feature_contracts/auto_case_clustering.md and
docs/notes/auto_case_clustering.md.

Rules:
1. Two groups merge if their closest points are within LINK_DISTANCE_M.
2. A merge is refused if the merged grid would be wider than MAX_GRID_SIDE_M.
3. Grid side = max(MIN_GRID_SIDE_M, span + 2 * GRID_MARGIN_M).
4. The result does not depend on input order.
"""

import math

LINK_DISTANCE_M = 1000.0
MAX_GRID_SIDE_M = 6000.0
MIN_GRID_SIDE_M = 2000.0
GRID_MARGIN_M = 500.0


def grid_side_m(span_m):
    """Square grid side for a cluster with the given span."""
    return max(MIN_GRID_SIDE_M, span_m + 2 * GRID_MARGIN_M)


def _describe(points):
    """points: list of (oid, x, y). Returns the cluster summary dict."""
    xs = [p[1] for p in points]
    ys = [p[2] for p in points]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    return {
        "oids": sorted(p[0] for p in points),
        "center_x": (min(xs) + max(xs)) / 2,
        "center_y": (min(ys) + max(ys)) / 2,
        "span_m": span,
        "grid_side_m": grid_side_m(span),
    }


def cluster_points(points):
    """points: iterable of (oid, x, y) in meters.
    Returns a list of cluster dicts, sorted by lowest OID.
    """
    points = sorted(points, key=lambda p: p[0])
    n = len(points)
    parent = list(range(n))
    members = {i: [points[i]] for i in range(n)}

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    pairs = []
    for i in range(n):
        for j in range(i + 1, n):
            d = math.hypot(points[i][1] - points[j][1], points[i][2] - points[j][2])
            if d <= LINK_DISTANCE_M:
                pairs.append((d, points[i][0], points[j][0], i, j))
    pairs.sort()

    for _d, _oa, _ob, i, j in pairs:
        ri, rj = find(i), find(j)
        if ri == rj:
            continue
        merged = members[ri] + members[rj]
        if _describe(merged)["grid_side_m"] > MAX_GRID_SIDE_M:
            continue
        parent[rj] = ri
        members[ri] = merged
        del members[rj]

    clusters = [_describe(m) for m in members.values()]
    clusters.sort(key=lambda c: c["oids"][0])
    return clusters
