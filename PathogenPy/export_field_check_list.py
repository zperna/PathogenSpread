"""
Writes a short field-check list from a per-tree risk CSV.
Pure format step: it reads the CSV from run_real_site_tree_risk.py and the
site's known_cases.csv. It does not call compute_risk.

Usage (plain project .venv):
    python export_field_check_list.py [site_folder risk_basename [n]]
No args: top 10 for every site in data/site_registry.json.

Risk scores are relative ranks, not infection probabilities.
Coordinates are UTM 10N meters (EPSG:32610).
"""

import sys
from pathlib import Path

import numpy as np
import pandas as pd

import site_registry

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_ROOT = PROJECT_ROOT / "data"
OUTPUT_DIR = PROJECT_ROOT / "outputs"


def main():
    if len(sys.argv) > 1:
        n = int(sys.argv[3]) if len(sys.argv) > 3 else 10
        write_list(sys.argv[1], sys.argv[2], n)
        return
    # No args: one list for each site in data/site_registry.json.
    for entry in site_registry.load_sites():
        write_list(entry["folder"], f"{entry['prefix']}_tree_risk", 10)


def write_list(site, basename, n):

    trees = pd.read_csv(OUTPUT_DIR / f"{basename}.csv")
    cases = pd.read_csv(DATA_ROOT / site / "known_cases.csv")

    top = trees.sort_values("risk_score", ascending=False).head(n).copy()
    dx = top["x"].values[:, None] - cases["x"].values[None, :]
    dy = top["y"].values[:, None] - cases["y"].values[None, :]
    top["dist_to_nearest_case_m"] = np.sqrt(dx**2 + dy**2).min(axis=1).round(1)
    top.insert(0, "rank", range(1, len(top) + 1))
    top["x"] = top["x"].round(1)
    top["y"] = top["y"].round(1)
    top["risk_score"] = top["risk_score"].round(3)
    top["checked"] = ""
    top["notes"] = ""

    cols = ["rank", "tree_id", "species", "dbh_in", "x", "y", "risk_score",
            "dist_to_nearest_case_m", "checked", "notes"]
    out = OUTPUT_DIR / f"{basename.replace('_tree_risk', '')}_field_check.csv"
    top[cols].to_csv(out, index=False)
    print(f"Wrote {out}")
    print(top[cols[:8]].to_string(index=False))


if __name__ == "__main__":
    main()
