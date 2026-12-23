#!/usr/bin/env python3
"""Test-retest sigma study for the Gate 1 spec-scorer (LLM-as-judge).

Scores a FIXED set of spec files N times each with the production rubric and
pinned scorer model, then reports per-dimension and overall standard deviation.
This isolates pure scorer variance (the specs never change), unlike the
3-round benchmark data where each round scored a freshly generated spec.

Motivation (2026-06-12 review): the trust ladder resolves small distinctions
(full_auto 8.3 vs self_improvement 8.5) on a single-dispatch judge, so its
test-retest sigma has to be known. The study reports; it never changes a
threshold.

Each result file belongs to one scorer model. Write a new file for a new model
and keep the old one: results/test-retest-sigma.yml is claude-sonnet-4-6.

Usage: uv run python scripts/sigma_study.py --out results/<new-file>.yml
           [--model claude-sonnet-5-6] [--effort high] [--reps 5] [--jobs 6]
"""

import argparse
import statistics
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
from spec_bench.scoring import score_spec  # noqa: E402

BENCH_DIR = Path(__file__).resolve().parent.parent

# Fixed corpus: distinct quality levels from the March 2026 run (v0 raw draft,
# v1/v2 revisions, improved final) — spread matters so sigma isn't measured at
# a single band.
FIXED_SPECS = [
    BENCH_DIR / "runs/bench-2026-03-28-001/specs/cc-vanilla-sonnet/spec-v0.md",
    BENCH_DIR / "runs/bench-2026-03-28-001/specs/cc-vanilla-sonnet/spec-v1.md",
    BENCH_DIR / "runs/bench-2026-03-28-001/specs/cc-vanilla-sonnet/spec-v2.md",
    BENCH_DIR / "runs/bench-2026-03-28-001/specs/cc-vanilla-sonnet/spec-improved.md",
]

BAND_GAP = 0.2  # self_improvement_trigger (8.5) - full_auto_threshold (8.3)
AUTONOMY_MARGIN = 1.3  # full_auto_threshold (8.3) - guided_threshold (7.0)
MAX_JOBS = 6


def score_once(spec: Path, rep: int, model: str, effort: str, workdir: Path):
    """Return the scores of one dispatch, or None if it failed."""
    label = f"{spec.parent.name}/{spec.stem}"
    try:
        result = score_spec(
            spec, workdir / f"{spec.stem}-{rep}", version=rep,
            model=model, rubric_source="production", effort=effort,
        )
    except Exception as e:  # noqa: BLE001 — record and continue; partial data is still data
        print(f"{label} rep {rep + 1} failed: {str(e)[:300]}", flush=True)
        return None
    print(f"{label} rep {rep + 1} overall: {result['scores'].get('overall')}", flush=True)
    return result["scores"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--reps", type=int, default=5)
    ap.add_argument("--out", required=True)
    ap.add_argument("--model", default="claude-sonnet-5-6")
    ap.add_argument("--effort", default="high", help="matches agents/spec-scorer frontmatter")
    ap.add_argument("--jobs", type=int, default=MAX_JOBS, choices=range(1, MAX_JOBS + 1))
    args = ap.parse_args()
    if Path(args.out).exists():
        print(f"refusing to overwrite {args.out}", file=sys.stderr)
        return 1

    specs = [p for p in FIXED_SPECS if p.is_file()]
    if not specs:
        print("no fixed specs found", file=sys.stderr)
        return 1

    study = {}
    with tempfile.TemporaryDirectory() as td, ThreadPoolExecutor(args.jobs) as pool:
        futures = {
            spec: [
                pool.submit(score_once, spec, rep, args.model, args.effort, Path(td))
                for rep in range(args.reps)
            ]
            for spec in specs
        }
        for spec in specs:
            label = spec.parent.name + "/" + spec.stem
            runs = [r for r in (f.result() for f in futures[spec]) if r is not None]
            if len(runs) < 2:
                study[label] = {"error": f"only {len(runs)} successful reps"}
                continue
            dims = sorted({k for r in runs for k in r if isinstance(r[k], (int, float))})
            entry = {"reps": len(runs), "scores": {}}
            for d in dims:
                vals = [r[d] for r in runs if isinstance(r.get(d), (int, float))]
                entry["scores"][d] = {
                    "values": vals,
                    "mean": round(statistics.mean(vals), 3),
                    "sigma": round(statistics.stdev(vals), 3) if len(vals) > 1 else None,
                    "range": round(max(vals) - min(vals), 3),
                }
            study[label] = entry

    overall_sigmas = [
        e["scores"]["overall"]["sigma"]
        for e in study.values()
        if isinstance(e, dict) and e.get("scores", {}).get("overall", {}).get("sigma") is not None
    ]
    summary = {
        "scorer_model": args.model,
        "scorer_effort": args.effort,
        "rubric_source": "production",
        "reps_per_spec": args.reps,
        "overall_sigma_per_spec": overall_sigmas,
        "overall_sigma_max": max(overall_sigmas) if overall_sigmas else None,
        "trust_ladder_band_gap": BAND_GAP,
        "band_gap_exceeded": (max(overall_sigmas) > BAND_GAP) if overall_sigmas else None,
        "autonomy_margin": AUTONOMY_MARGIN,
        "autonomy_margin_in_sigmas": (
            round(AUTONOMY_MARGIN / max(overall_sigmas), 1)
            if overall_sigmas and max(overall_sigmas) > 0 else None
        ),
        "interpretation": (
            "band_gap is self_improvement_trigger (8.5) - full_auto_threshold (8.3); "
            "autonomy_margin is full_auto_threshold (8.3) - guided_threshold (7.0). "
            "If overall_sigma_max > trust_ladder_band_gap, a single score cannot "
            "tell the 8.3 and 8.5 bands apart."
        ),
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        yaml.safe_dump({"summary": summary, "per_spec": study}, f, sort_keys=False)
    print(f"\nwrote {out}")
    print(f"overall sigma per spec: {overall_sigmas} (band gap {BAND_GAP})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
