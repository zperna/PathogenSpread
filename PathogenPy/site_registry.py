"""
Reads and writes data/site_registry.json. This file is the one list of site
grids. Export, wind, run and export-to-GIS scripts all read it.
Pure Python. No arcpy.

See docs/notes/auto_case_clustering.md for the format.
"""

import json
from pathlib import Path

REGISTRY_PATH = Path(__file__).resolve().parent.parent / "data" / "site_registry.json"


class BridgeError(Exception):
    """A new cluster overlaps two or more existing sites. Needs a user decision."""


def load_sites(path=REGISTRY_PATH):
    with open(path) as f:
        return json.load(f)


def save_sites(entries, path=REGISTRY_PATH):
    with open(path, "w") as f:
        json.dump(entries, f, indent=2)
        f.write("\n")


def match_clusters(layer, pathogen, clusters, entries):
    """Matches clusters from one layer to that layer's registry entries.

    Returns (plan, kept_entries). plan is a list of
    (cluster, entry, status). status is "unchanged", "changed" or "new".
    Entries for other layers pass through untouched.
    Raises BridgeError if a cluster overlaps two or more existing entries.
    """
    layer_entries = [e for e in entries if e["layer"] == layer]
    plan = []
    for cluster in clusters:
        oids = set(cluster["oids"])
        hits = [e for e in layer_entries if oids & set(e["oids"])]
        if len(hits) > 1:
            names = ", ".join(e["folder"] for e in hits)
            raise BridgeError(f"{layer}: cluster with OIDs {sorted(oids)} bridges sites {names}")
        if hits:
            entry = dict(hits[0])
            changed = set(entry["oids"]) != oids or entry.get("grid_side_m") != cluster["grid_side_m"]
            entry["oids"] = sorted(oids)
            entry["grid_side_m"] = cluster["grid_side_m"]
            plan.append((cluster, entry, "changed" if changed else "unchanged"))
        else:
            low = cluster["oids"][0]
            entry = {
                "folder": f"site_{pathogen}_c{low}",
                "layer": layer,
                "pathogen": pathogen,
                "prefix": f"{pathogen}_c{low}",
                "known_cases_name": f"{pathogen}_c{low}_known_cases",
                "oids": sorted(oids),
                "grid_side_m": cluster["grid_side_m"],
            }
            plan.append((cluster, entry, "new"))
    other = [e for e in entries if e["layer"] != layer]
    return plan, other
