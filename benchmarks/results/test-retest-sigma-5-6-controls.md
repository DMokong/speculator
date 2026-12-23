# Why Sonnet 5.6 scores specs lower than Sonnet 4.6

Control arms for the test-retest study, run 2026-12-24. Same harness (`scripts/sigma_study.py`), same production rubric, same three March 2026 specs, 5 reps per spec, no failed reps. `modelUsage` confirmed the requested model on all 45 new runs.

**Finding: the drop comes from the model, not from effort. No consistent harness effect shows.** No threshold or rubric was changed.

## Overall score, mean (sigma)

| Arm | File | spec-v0 | spec-v1 | spec-v2 |
|---|---|---|---|---|
| Sonnet 4.6, June, effort not pinned | `test-retest-sigma.yml` | 5.98 (0.856) | 7.46 (0.241) | 7.62 (0.179) |
| Sonnet 4.6, now, high | `test-retest-sigma-sonnet-4-6-high.yml` | 5.26 (0.456) | 7.52 (0.268) | 7.68 (0.370) |
| Sonnet 5.6, high | `test-retest-sigma-sonnet-5-6.yml` | 4.14 (0.152) | 5.60 (0.187) | 5.70 (0.255) |
| Sonnet 5.6, medium | `test-retest-sigma-sonnet-5-6-medium.yml` | 4.10 (0.187) | 5.66 (0.207) | 5.86 (0.195) |
| Opus 5.6, high | `test-retest-sigma-opus-5-6-high.yml` | 4.26 (0.134) | 5.74 (0.219) | 5.90 (0.212) |

- **Model:** at the same effort on the same day, Sonnet 5.6 is 1.12, 1.92 and 1.98 points below Sonnet 4.6. The ranges do not overlap on any spec.
- **Effort:** Sonnet 5.6 at medium is within 0.16 of high on every spec.
- **Harness, and June's unpinned effort:** Sonnet 4.6 now is within 0.06 of June on v1 and v2. On v0 it is 0.72 lower, which is within noise for June's sigma of 0.856 but is not ruled out as a real shift.
- **Rubric and prompt:** `rubrics/spec-quality.md` and the scoring prompt are unchanged since the June run. `agents/spec-scorer/AGENT.md` has changed, but this study does not use it.
- **Opus 5.6** is within 0.20 of Sonnet 5.6 on every spec.

## Per-dimension means, averaged over the three specs

| Dimension (weight) | 4.6 June | 4.6 now | 5.6 medium | 5.6 high | Opus 5.6 high | 5.6 high minus 4.6 now | Share of drop |
|---|---|---|---|---|---|---|---|
| Clarity (0.20) | 8.40 | 8.27 | 5.93 | 5.73 | 6.07 | -2.53 | 30% |
| Feasibility (0.15) | 6.93 | 6.93 | 4.40 | 4.40 | 4.13 | -2.53 | 23% |
| Completeness (0.20) | 7.93 | 7.20 | 5.53 | 5.40 | 5.73 | -1.80 | 22% |
| Testability (0.20) | 6.87 | 6.80 | 5.67 | 5.67 | 6.13 | -1.13 | 14% |
| Scope (0.10) | 6.07 | 6.13 | 4.60 | 4.80 | 4.93 | -1.33 | 8% |
| Intent verifiability (0.15) | 4.47 | 4.67 | 4.27 | 4.27 | 3.87 | -0.40 | 4% |

Every dimension fell, but not evenly. Clarity, feasibility and completeness carry about three quarters of the drop; intent verifiability barely moved.

## Real defects, or a different reading of the rubric?

Both. The scorecard has flags but no per-dimension justifications, so linking a flag to a dimension is our reading.

Runs that raised each point (keyword count over the raw replies), `spec-v1` and `spec-v2` together:

| Point | 4.6 now | 5.6 high | 5.6 medium | Opus 5.6 high |
|---|---|---|---|---|
| Learned times are computed in UTC but used as Sydney time | 1/10 | 15/15 | 10/10 | 10/10 |
| Logging "on mount and on refresh" contradicts "on mount" | 0/10 | 15/15 | 10/10 | 7/10 |
| Suburb lookup uses the wrong endpoint | 0/10 | 15/15 | 10/10 | 9/10 |
| 15-call limit leaves out the departure calls | 0/10 | 14/15 | 9/10 | 10/10 |
| CORS assumption is unverified | 8/10 | 14/15 | 10/10 | 9/10 |

Sonnet 5.6 high has 15 runs because its `spec-improved` is byte-identical to `spec-v2`. Sonnet 4.6 raised no blocking flag in these ten runs. The 5.6 models raised 2 to 8 in every run.

**New, real defects (mostly clarity).** We checked the first four rows against the spec text, and the lookup endpoint against the live service: the spec's URL returns 404 and the one Sonnet 5.6 names returns 200. Sonnet 5.6 high on `spec-v1`, which 4.6 scored 8 to 9 for clarity:

> "Pattern time is derived in UTC (`floor(checkedAt / 60000) % 1440`), while suggestions and notifications treat it as local or Sydney time. Suggestions and notifications would be off by 10-11 hours."

> "Behavior logging is contradictory. TripPlanner logs a BehaviorEntry 'on mount and on refresh', but the Behavior Learning section says on mount only."

Sonnet 4.6 noticed the UTC problem once, as an advisory note, and understated it ("pattern times could drift by one hour").

**Same defect, scored harder (feasibility, completeness).** Most 4.6 runs also said the CORS claim was unverified, and still gave feasibility 7 to 8. Sonnet 5.6 gave 4 to 5. The rubric puts "assumptions unverified" at 4-6. All five 4.6 runs on `spec-v1` also noted missing required sections, yet scored completeness 7 to 8, where 5.6 gave 6. Here 5.6 is closer to the rubric's wording.

## Confidence

- **The model is the cause, not effort:** high.
- **The harness is not the cause:** high for v1 and v2, moderate for v0.
- **The new flags are mostly real:** high for the four checked, not assessed for the rest.
- **How the drop splits between new defects and stricter scoring:** low. The data cannot separate them.

## Limits

- Three versions of one spec, written by one model. None scored near 8.3, so nothing here says how 5.6 treats a strong spec.
- The study calls `claude -p` with the full rubric, including its Gate Decision section. The pipeline's `spec-scorer` agent is told to skip that section.
- Raw replies are not committed. The result files hold every score.
