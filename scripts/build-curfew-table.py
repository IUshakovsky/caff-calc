#!/usr/bin/env python3
"""Regenerate _data/curfew_table.yml from _data/beverages.yml.

The static cutoff-time table on /caffeine-curfew/ mirrors the interactive
calculator's defaults: bedtime 11 pm, half-life 5 h, sleep threshold 100 mg,
six-hour minimum gap (Drake 2013). One row per beverage, using its default
serving; drinks under 40 mg are excluded as noise. Ranged entries use the
midpoint of caffeine_mg_low/high and are flagged `ranged`.

Run after adding or editing drinks:

    python3 scripts/build-curfew-table.py
"""
import math
import os

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BEDTIME_MIN = 23 * 60
HALF_LIFE = 5.0
THRESHOLD_MG = 100
MIN_GAP_HOURS = 6.0
MIN_DOSE_MG = 40


def clock(minutes):
    m = int(round(minutes)) % 1440
    h, mm = divmod(m, 60)
    return f"{h % 12 or 12}:{mm:02d} {'am' if h < 12 else 'pm'}"


def main():
    with open(os.path.join(ROOT, "_data", "beverages.yml"), encoding="utf-8") as fh:
        beverages = yaml.safe_load(fh)

    rows = []
    for bev in beverages:
        servings = bev.get("servings") or []
        if not servings:
            continue
        serving = next((s for s in servings if s.get("default")), servings[0])
        if serving.get("caffeine_mg") is not None:
            dose = serving["caffeine_mg"]
            ranged = False
        elif serving.get("caffeine_mg_low") is not None and serving.get("caffeine_mg_high") is not None:
            dose = round((serving["caffeine_mg_low"] + serving["caffeine_mg_high"]) / 2)
            ranged = True
        else:
            continue
        if dose < MIN_DOSE_MG:
            continue

        decay = 0.0 if dose <= THRESHOLD_MG else HALF_LIFE * math.log2(dose / THRESHOLD_MG)
        gap = max(MIN_GAP_HOURS, decay)
        rows.append({
            "slug": bev["slug"],
            "product": bev["product"],
            "label": serving.get("label", ""),
            "dose_mg": dose,
            "ranged": ranged,
            "gap_hours": round(gap, 1),
            "gap_rule": "threshold" if decay > MIN_GAP_HOURS else "six-hours",
            "cutoff": clock(BEDTIME_MIN - gap * 60),
        })

    rows.sort(key=lambda r: -r["dose_mg"])
    out = {
        "bedtime": clock(BEDTIME_MIN),
        "half_life_hours": int(HALF_LIFE),
        "threshold_mg": THRESHOLD_MG,
        "rows": rows,
    }
    path = os.path.join(ROOT, "_data", "curfew_table.yml")
    with open(path, "w", encoding="utf-8") as fh:
        yaml.safe_dump(out, fh, sort_keys=False, allow_unicode=True, width=100)
    print(f"curfew_table: {len(rows)} rows written")


if __name__ == "__main__":
    main()
