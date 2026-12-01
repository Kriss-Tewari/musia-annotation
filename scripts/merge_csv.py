#!/usr/bin/env python3
"""
Combine CSVs downloaded from the site ("Download CSV" button, or the Google Sheet's
"ratings" tab exported as CSV) into:
  - out/eval_<annotator>.csv : same layout as the "MUSIA Evaluation" sheet
  - out/summary.csv          : mean score per run and criterion, across annotators

Usage:  python scripts/merge_csv.py ratings/*.csv --out out
"""
import argparse, csv, json, statistics
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CRIT = [("visual_quality", "visual quality"), ("consistency", "consistency"), ("relevance", "relevance")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csvs", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, default=Path("out"))
    ap.add_argument("--runs", type=Path, default=ROOT / "config/runs.json")
    a = ap.parse_args()
    runs = json.loads(a.runs.read_text())["runs"]
    names = {r["code"]: r["name"] for r in runs}
    data = defaultdict(lambda: defaultdict(dict))  # who -> story -> code -> row
    for p in a.csvs:
        with open(p, newline="", encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                data[row["annotator"].strip()][row["story_id"]][row["run"]] = row
    a.out.mkdir(parents=True, exist_ok=True)
    scores = defaultdict(lambda: defaultdict(list))
    for who, stories in data.items():
        h1, h2 = ["Stories"], ["Stories"]
        for r in runs:
            h1 += [r["name"], "", ""]
            h2 += [c[1] for c in CRIT]
        lines = [h1, h2]
        for sid in sorted(stories):
            line = [sid]
            for r in runs:
                row = stories[sid].get(r["code"], {})
                for k, _ in CRIT:
                    v = row.get(k, "")
                    line.append(v)
                    if v not in ("", None):
                        scores[r["code"]][k].append(float(v))
            lines.append(line)
        safe = "".join(ch if ch.isalnum() else "_" for ch in who)
        with open(a.out / f"eval_{safe}.csv", "w", newline="") as f:
            csv.writer(f).writerows(lines)
    with open(a.out / "summary.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["run"] + [f"{c[1]} (mean)" for c in CRIT] + ["overall (mean)", "n ratings"])
        for r in runs:
            ms = [statistics.mean(scores[r["code"]][k]) if scores[r["code"]][k] else None for k, _ in CRIT]
            valid = [m for m in ms if m is not None]
            w.writerow([names[r["code"]]] + [f"{m:.2f}" if m is not None else "" for m in ms]
                       + [f"{statistics.mean(valid):.2f}" if valid else "", len(scores[r["code"]]["visual_quality"])])
    print(f"{len(data)} annotator(s) -> {a.out}/")


if __name__ == "__main__":
    main()
