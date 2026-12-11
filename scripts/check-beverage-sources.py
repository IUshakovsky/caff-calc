#!/usr/bin/env python3
"""Audit every source_url in _data/beverages.yml for liveness and drift.

Runs 8 concurrent curl workers with a browser UA (several maker sites
bot-block plain curl). Retries each failure once. Writes:
  docs/beverage-source-audit-YYYY-MM-DD.md  - human report
  docs/beverage-source-audit.json           - machine-readable, for automation
Exit code is always 0; the report is the product.
"""
import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime

import yaml

UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")


def check(url):
    """Returns (status, final_url, error). Retries network failures once."""
    for attempt in (1, 2):
        try:
            r = subprocess.run(
                ["curl", "-sS", "-o", "/dev/null", "-L", "--max-time", "20",
                 "-A", UA, "-w", "%{http_code} %{url_effective}", url],
                capture_output=True, text=True, timeout=30)
            if r.returncode == 0:
                parts = r.stdout.rsplit(" ", 1)
                return int(parts[0]), parts[1].strip(), None
            err = (r.stderr or "").strip()[:120]
        except Exception as e:  # noqa: BLE001
            err = str(e)[:120]
        time.sleep(1)
    return 0, url, err or "unreachable"


# Domains with known automated-access quirks, established 2026-12-11:
# - fdc.nal.usda.gov: SPA serves correct content in browsers despite 404 status
# - pepsicoproductfacts/monsterenergy/redbull: WAF bot-blocks curl AND headless
#   browsers, but pages index fine and work for real users
SPA_ALIVE = {"fdc.nal.usda.gov"}
BOT_PROTECTED = {"www.pepsicoproductfacts.com", "www.monsterenergy.com", "www.redbull.com"}


def domain_of(url):
    from urllib.parse import urlparse
    return urlparse(url).netloc


def main():
    root = subprocess.run(["git", "rev-parse", "--show-toplevel"],
                          capture_output=True, text=True).stdout.strip() or "."
    data = yaml.safe_load(open(f"{root}/_data/beverages.yml"))
    today = date.today()

    jobs = []
    for d in data:
        jobs.append({"slug": d["slug"], "url": d.get("source_url") or "",
                     "source_name": d.get("source_name") or "",
                     "verified": str(d.get("verified", ""))})

    def work(j):
        if not j["url"]:
            return {**j, "status": 0, "final_url": "", "error": "no url"}
        st, fin, err = check(j["url"])
        return {**j, "status": st, "final_url": fin, "error": err}

    with ThreadPoolExecutor(max_workers=8) as ex:
        rows = list(ex.map(work, jobs))

    for r in rows:
        if r["verified"] and r["verified"] != "None":
            try:
                r["age_days"] = (today - datetime.strptime(r["verified"][:10], "%Y-%m-%d").date()).days
            except ValueError:
                r["age_days"] = None
        else:
            r["age_days"] = None

    def classified(r):
        d = domain_of(r["url"])
        bad = r["error"] or r["status"] >= 400 or r["status"] == 0
        if not bad:
            return "ok"
        if d in SPA_ALIVE and r["status"] == 404:
            return "spa-alive"
        if d in BOT_PROTECTED and r["status"] == 403:
            return "bot-protected"
        if r["status"] == 429:
            return "bot-protected"
        return "dead"

    for r in rows:
        r["class"] = classified(r)

    dead = [r for r in rows if r["class"] == "dead"]
    uncertain = [r for r in rows if r["class"] in ("spa-alive", "bot-protected")]
    moved = [r for r in rows if not r["error"] and 200 <= r["status"] < 400
             and r["final_url"].rstrip("/") != r["url"].rstrip("/")]
    stale = sorted([r for r in rows if r["age_days"] and r["age_days"] > 180],
                   key=lambda r: -(r["age_days"] or 0))

    lines = [f"# Beverage source audit — {today}", "",
             f"entries: {len(rows)} | confirmed dead: {len(dead)} | bot-blocked/SPA (manual check): {len(uncertain)} | redirected: {len(moved)} | verified >180d ago: {len(stale)}", ""]
    if dead:
        lines += ["## Dead or unreachable", ""]
        for r in dead:
            lines.append(f"- `{r['slug']}` — HTTP {r['status']} {r['error'] or ''}\n  {r['url']}")
        lines.append("")
    if uncertain:
        lines += ["## Automated-check failures that are probably alive (spot-check by hand)", ""]
        for r in uncertain:
            lines.append(f"- `{r['slug']}` — {r['class']} — {r['url']}")
        lines.append("")
    if moved:
        lines += ["## Redirects (update the URL)", ""]
        for r in moved:
            lines.append(f"- `{r['slug']}` → {r['final_url']}")
        lines.append("")
    if stale:
        lines += ["## Stale verification dates", ""]
        for r in stale[:20]:
            lines.append(f"- `{r['slug']}` — verified {r['verified']} ({r['age_days']}d ago)")
        lines.append("")
    if not (dead or moved or stale):
        lines.append("All sources healthy.")

    out_md = f"{root}/docs/beverage-source-audit-{today}.md"
    open(out_md, "w").write("\n".join(lines))
    json.dump(rows, open(f"{root}/docs/beverage-source-audit.json", "w"), indent=1)
    print("\n".join(lines[:8]))
    print(f"report: {out_md}")


if __name__ == "__main__":
    sys.exit(main())
