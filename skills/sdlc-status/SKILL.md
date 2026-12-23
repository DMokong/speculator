---
name: sdlc-status
description: >-
  Shows cross-worktree pipeline status — displays where each spec stands in the 4-gate
  quality pipeline, including specs across all worktrees. Use when the user says "/sdlc
  status", "/spec status", "show pipeline status", "where am I in the sdlc", "what gates
  have passed", "how's the feature going?", "what's left to do?", "progress check", or
  wants to see the current state of their spec's quality pipeline.
---

# SDLC Pipeline Status

Show the user where their spec currently stands in the quality pipeline.

## Process

1. **Show worktree context**: Run `git worktree list` and show the current workspace:
   - If in a worktree: `Worktree: {name} (branch: {branch})`
   - If on main: `Workspace: main`

2. **Read project config**: Get `spec_dir` from `.claude/sdlc.local.md`. Also read the opt-in gate switches: `gates.eval-intent.enabled` (Gate 2a), `gates.eval-quality.enabled` (Gate 2b), and `gates.comprehension.enabled` (Gate 2c), plus any `risk_levels:` allowlist on those blocks — together with each spec's frontmatter `risk_level` (default `medium`) these control which conditional rows appear and how they render in the status display (step 5; predicate in `lib/gates.md` "Risk-level binding").

3. **Find active specs — including across worktrees**:
   a. List specs in the local `{spec_dir}/` (current workspace).
   b. **If on main**, also scan all worktrees for specs:
      ```bash
      MAIN_WT=$(git worktree list | head -1 | awk '{print $1}')
      git worktree list --porcelain | grep "^worktree " | sed 's/worktree //' | while read wt; do
        [ "$wt" = "$MAIN_WT" ] && continue
        ls "$wt"/docs/specs/*/spec.md 2>/dev/null
      done
      ```
   c. Merge results — show all specs with their location (main vs worktree name).

4. **For each spec, check gate evidence**: Look in the spec's evidence directory using the correct base path (worktree or main). Evidence files per gate: `gate-1-scorecard.yml`, `gate-2a-eval-intent.yml`, `gate-2-quality.yml`, `gate-2b-eval-quality.yml`, `gate-2c-comprehension.yml` (or `gate-2c-asbuilt.yml` when `gates.comprehension.mode: asbuilt`), `gate-3-review.yml`, `gate-4-summary.yml`.

5. **Display status**: Show a clear pipeline view for each active spec. Rows appear in pipeline execution order: Gate 1, Gate 2a, Gate 2, Gate 2b, Gate 2c, Gate 3, Gate 4. Opt-in gate rows (2a/2b/2c) are conditional:
   - Config block present with `enabled: true` and the gate active for this spec (no `risk_levels`, or the spec's risk_level is in the list) → render the row with PASS/FAIL/UNSETTLED/PENDING based on evidence
   - Config block present with `enabled: true` but risk-bound-out for this spec (`risk_levels` present and the spec's risk_level not in it) → render the row as `SKIPPED (risk)`
   - Config block present with `enabled: false` → render the row as SKIPPED (any `risk_levels` key is inert on a disabled gate)
   - Config block absent → omit the row entirely

```
Workspace: main
Active worktrees: memory-phase-1-5, add-user-auth

📍 On main:
  (no active specs)

📍 Worktree: memory-phase-1-5 (branch: feat/memory-phase-1-5)
  SPEC-001: memory-phase-1-5-enhancements (status: approved)
    Gate 1: Spec Quality      PASS (8.5/10, threshold 7.0)
    Gate 2a: Eval Intent      PENDING (opt-in, enabled)
    Gate 2: Code Quality      PENDING
    Gate 2b: Eval Quality     SKIPPED (opt-in, disabled)
    Gate 3: Review            PENDING
    Gate 4: Evidence Package  PENDING

📍 Worktree: add-user-auth (branch: feat/add-user-auth)
  SPEC-002: add-user-auth (status: draft)
    Gate 1: Spec Quality     PENDING
```

(In this example, `gates.eval-intent.enabled: true` and `gates.eval-quality.enabled: false` in `.claude/sdlc.local.md`; no `gates.comprehension` block exists, so no Gate 2c row is shown.)

Use these indicators:
- PASS — evidence exists, result is pass (for Gate 2a, `override-pass` also counts as PASS)
- FAIL — evidence exists, result is fail
- UNSETTLED — Gate 2c evidence exists with `result: unsettled`, or with `result: pass`, an `overall` within 0.7 of its `threshold` and no `borderline:` record: a borderline score awaiting a median-of-3 or human review. Not a pass; treat it as the first pending gate and suggest `/sdlc gate comprehension`
- PENDING — no evidence yet
- SKIPPED — gate not required in project config (also used for opt-in gates with `enabled: false`)
- SKIPPED (risk) — opt-in gate enabled but risk-bound-out for this spec: the block's `risk_levels` allowlist excludes the spec's effective risk_level (out-of-enum risk_level values are fail-safe: treat the gate as active and render PENDING, noting the unrecognized value)

6. **Suggest next action**: Based on the first pending gate for each spec, suggest what the user should do next. If on main, remind them to switch to the appropriate worktree (or launch a new session there) to continue work.
