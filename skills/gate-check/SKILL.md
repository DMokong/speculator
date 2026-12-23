---
name: gate-check
description: >-
  Checks or runs quality gates (1-4) for a specification — verifies whether gate
  evidence exists, or collects new evidence by running tests, code review, or building
  the evidence package. Use when the user says "/sdlc gate", "/spec gate", "check gate",
  "verify gate", "gate status", "are my tests passing?", "check code quality", "is this
  ready to merge?", "run the review", "collect evidence", or wants to verify or produce
  gate evidence.
---

# Check or Run a Gate

You are helping the user verify or run a quality gate for a specification.

## Process

0. **Worktree redirect check**: If the `sdlc` router, `sdlc-run` orchestrator, or `sdlc-close` skill already resolved a worktree base path, use it and skip this check — do not re-ask the user. Otherwise run the **Worktree Redirect Check** from `${CLAUDE_PLUGIN_ROOT}/lib/spec-resolution.md`. If on main and specs exist in worktrees, ask the user which worktree to target and use its absolute path as the base for all file operations below. Gates and evidence live in the worktree — they won't exist on main until merged.

1. **Identify the spec** (follow resolution order from `${CLAUDE_PLUGIN_ROOT}/lib/spec-resolution.md`):
   - If user specified a spec name/path → use it
   - If in a worktree → use the spec matching the worktree name
   - If redirected to a worktree (from step 0) → use specs at `{worktree_path}/docs/specs/`
   - Check for `.active` lock files → skip locked specs
   - Single unlocked spec → use it; multiple → ask the user

2. **Identify the gate**: The user may specify a gate name. Valid gates:
   - `spec-quality` (Gate 1) — check if scorecard exists with `result: pass`
   - `code-quality` (Gate 2) — check test results and coverage evidence
   - `eval-intent` (Gate 2a, opt-in) — check if eval intent scorecard exists with `result: pass` or `result: override-pass`
   - `eval-quality` (Gate 2b, opt-in) — check if eval quality scorecard exists with `result: pass`
   - `comprehension` (Gate 2c, opt-in, experimental) — check if comprehension artifact exists with `result: pass`
   - `review` (Gate 3) — check if review evidence exists
   - `evidence-package` (Gate 4) — check if all prior gates passed

3. **Check gate status**: Look in `{spec_dir}/{spec_name}/evidence/` for the gate's evidence artifact:
   - Gate 1: `gate-1-scorecard.yml` with `result: pass`
   - Gate 2: `gate-2-quality.yml` with all required checks passing
   - Gate 2a: `gate-2a-eval-intent.yml` with `result: pass` or `result: override-pass` (only checked if the gate is active for this spec: `gates.eval-intent.enabled: true` AND, when `risk_levels:` is present on the block, the spec's risk_level is in that list — see `lib/gates.md` "Risk-level binding")
   - Gate 2b: `gate-2b-eval-quality.yml` with `result: pass` (only checked if the gate is active for this spec — same `gates.eval-quality.enabled` + `risk_levels` predicate)
   - Gate 2c: `gate-2c-comprehension.yml` (or `gate-2c-asbuilt.yml` when `mode: asbuilt`) with `result: pass` (only checked if the gate is active for this spec — same `gates.comprehension.enabled` + `risk_levels` predicate)
   - Gate 3: `gate-3-review.yml` with approval recorded
   - Gate 4: `gate-4-summary.yml` with all required gates listed as passed and all opt-in gates active for this spec (2a/2b/2c per `gates.*.enabled` + `risk_levels` in `.claude/sdlc.local.md`) passed (disabled opt-in gates report `n/a`; enabled-but-risk-bound-out gates report `n/a` with a risk-binding rationale)

4. **If gate evidence is missing**: Offer to help produce it:
   - Gate 1 missing → suggest `/sdlc score`
   - Gate 2 missing → guide the user to run tests and collect evidence, then write `gate-2-quality.yml`
   - Gate 2a missing → dispatch eval-authoring skill with spec path, config path, and worktree base
   - Gate 2b missing → dispatch the `speculator:eval-quality-scorer:eval-quality-scorer` agent (see Gate 2b section below)
   - Gate 2c missing → dispatch per the configured mode (see Gate 2c section below): the `speculator:comprehension-scorer:comprehension-scorer` agent as a fresh subagent, or the `asbuilt-gate` skill — never run its logic inline
   - Gate 3 missing → guide the user to run code review, then write `gate-3-review.yml`
   - Gate 4 missing → check all prior gates (required gates plus any enabled opt-in gates), if all pass then write `gate-4-summary.yml`

5. **Report status**: Show which gates are passed, pending, or failed for this spec.

## Gate 2: Collecting Code Quality Evidence

When running Gate 2:

1. **Read the rubric** at `${CLAUDE_PLUGIN_ROOT}/rubrics/code-quality.md` to determine which checks apply and how to evaluate them.
2. **Read the project config** (`.claude/sdlc.local.md`) to see which checks are enabled. The `gates.code-quality` section controls which checks run.
3. **AC traceability** (if `ac_traceability` is enabled): Read the spec's acceptance criteria and the rubric at `${CLAUDE_PLUGIN_ROOT}/rubrics/acceptance-criteria.md`. Map each AC to the code/tests that satisfy it.
4. **Run enabled checks** and collect evidence for each.
5. **Write combined evidence** to `{spec_dir}/{spec_name}/evidence/gate-2-quality.yml`.

### Available Check Types

The following 7 checks can be configured in `gates.code-quality`:

| Check | Config key | Default | Description |
|-------|-----------|---------|-------------|
| AC traceability | `ac_traceability` | `false` | Maps each acceptance criterion to implementing code and tests |
| Tests pass | `tests_required` | `true` | Runs the project's test suite and verifies all tests pass |
| Coverage threshold | `coverage_threshold` | `80` | Verifies test coverage meets the configured percentage |
| Build success | `build_required` | `false` | Verifies the project builds without errors |
| Lint | `lint_required` | `false` | Runs the project's linter and verifies no errors |
| Type check | `type_check_required` | `false` | Runs type checking (e.g., tsc, mypy) and verifies no errors |
| No regressions | *(always on)* | — | Verifies no existing tests broke due to the changes |

Checks marked `false` by default are **optional** — they only run when explicitly enabled in the project config. The "no regressions" check is always performed as part of the test run and cannot be disabled.

## Gate 2b: Collecting Eval Quality Evidence

This gate is opt-in. Only run it when it is active for this spec: `gates.eval-quality.enabled: true` in `.claude/sdlc.local.md` AND, when the block carries a `risk_levels:` allowlist, the spec's effective risk_level (frontmatter `risk_level`, default `medium`; out-of-enum values are fail-safe-active with a warning) is in the list. When the gate is enabled but risk-bound-out, record nothing here — Gate 4 records the `n/a` with its risk-binding rationale.

When running Gate 2b:

1. Follow steps 1-2 of `${CLAUDE_PLUGIN_ROOT}/skills/sdlc-run/references/phase-eval-quality.md`: dispatch the scorer with the weights and minimum written inline and **no config path or threshold**, then stamp `threshold` and `result` yourself.
2. Read the stamped `gate-2b-eval-quality.yml` and present results:
   - Show each dimension score with one-line reasoning
   - Show overall score and pass/fail against threshold
   - Show all flags as actionable feedback
   - If passed: suggest proceeding to Gate 3 (review)
   - If failed: explain which dimensions need improvement and how

## Gate 2c: Collecting Comprehension Evidence

This gate is opt-in. Only run it when it is active for this spec: `gates.comprehension.enabled: true` in `.claude/sdlc.local.md` AND, when the block carries a `risk_levels:` allowlist, the spec's effective risk_level is in the list (same predicate as Gate 2b above; see `lib/gates.md` "Risk-level binding"). When the gate is enabled but risk-bound-out, record nothing here — Gate 4 records the `n/a` with its risk-binding rationale.

**Mode routing (v2.13.0):** read `gates.comprehension.mode` from `.claude/sdlc.local.md` (default `legacy` — no behavior change for existing configs). When `gates.comprehension.mode: asbuilt` is configured, dispatch per `${CLAUDE_PLUGIN_ROOT}/skills/asbuilt-gate/SKILL.md` instead of the steps below — the invoking skill reads the threshold, stamps `result` itself, and re-judges borderline scores (see that skill's Step 6); the evidence file is `evidence/gate-2c-asbuilt.yml` and satisfies Gate 2c when `result: pass`. When `mode` is absent or `legacy`, continue with the steps below unchanged.

When running Gate 2c:

1. Dispatch the `speculator:comprehension-scorer:comprehension-scorer` agent following the dispatch contract in `${CLAUDE_PLUGIN_ROOT}/skills/sdlc-run/references/phase-comprehension.md` — precondition checks, diff-range resolution, and the full agent input table live there. Evidence goes to `{spec_dir}/{spec_name}/evidence/gate-2c-comprehension.yml`.
   - **Cold-read constraint**: the agent reads the spec + diff only — never the implementing session's reasoning, plan, or in-session context. Always dispatch a fresh subagent; never run the agent's logic inline (this matters most when the current session worked on the implementation).
   - **Blinding**: pass the weights and minimum inline — never the config path or the threshold.
2. **Check for a veto, settle, and stamp** per that reference's Step 5, in that order. A dimension below the minimum or a blocking flag is a final `fail`. Otherwise an `overall` within 0.7 of the threshold is stamped `result: unsettled` until a median-of-3 or a human review settles it. `unsettled` does not satisfy the gate.
3. Read the stamped `gate-2c-comprehension.yml` and present results:
   - Show each dimension score with one-line reasoning
   - Show overall score and pass/fail against threshold
   - Show all flags as actionable feedback
   - If passed: suggest proceeding to Gate 3 (review) — the reviewer gets the artifact as claims to verify
   - If failed: route by failing dimension per the phase reference's failure table — artifact-quality dimensions (AC Coverage, Accuracy, Scope Containment) may be re-dispatched **once** with the previous artifact's `flags` block as feedback; a **Spec Fidelity** failure is an implementation problem, not an artifact problem — escalate to the user immediately, do not re-dispatch

## Gate 3: Collecting Review Evidence

When running Gate 3:

1. **Comprehension preamble** (conditional — only when Gate 2c evidence exists with `result: pass`): read whichever applies before evaluating the checklist — `evidence/gate-2c-asbuilt.yml` plus `evidence/asbuilt-artifact.yml` in `mode: asbuilt`, or `evidence/gate-2c-comprehension.yml` in `legacy` mode. It maps each AC to its implementing code and lists unexplained behaviors, which tells you where to look. These are **claims to verify, not facts**: re-verify any claim you rely on, and never skip a checklist item because the artifact "already covered" it. If you dispatch the `speculator:code-reviewer:code-reviewer` agent instead of reviewing inline, pass it the same paths with the framing sentence from `${CLAUDE_PLUGIN_ROOT}/skills/sdlc-run/references/phase-review.md`.
2. **Read the review rubric** at `${CLAUDE_PLUGIN_ROOT}/rubrics/review.md` and evaluate the implementation against each checklist item.
3. **Run the mandatory secrets scan** described in the rubric's Security section — actively grep for hardcoded secrets before evaluating the security dimension.
4. For each checklist area, assess the code and record findings.
5. **Skill description check** (conditional — only when `SKILL.md` or `AGENT.md` files appear in the diff):
   - Run `git diff --name-only` against the base branch to check for modified/added skill files.
   - If **no** skill files are in the diff: set `skill_description: skipped` and continue.
   - If skill files **are** in the diff: for each modified `SKILL.md` or `AGENT.md`:
     1. Read the `description` frontmatter field.
     2. Generate 10 mental eval queries — 5 should-trigger (varied phrasings, including indirect requests) and 5 should-not-trigger near-misses (adjacent domains, keyword overlap but wrong intent).
     3. Evaluate each query: does the description cause the skill to trigger correctly?
     4. Check for undertrigger risk (description too narrow — legitimate uses won't trigger) and overtrigger risk (triggers on unrelated adjacent queries).
     5. Rate as `pass` (triggers reliably, good negative discrimination) or `fail` (undertriggers, overtriggers, or description is vague).
     6. Record any suggested improvements in `observations`.
   - Record the result in `skill_description` in the evidence file.
6. Write evidence to `{spec_dir}/{spec_name}/evidence/gate-3-review.yml` **exactly per the canonical schema in `${CLAUDE_PLUGIN_ROOT}/rubrics/review.md`** ("Evidence Output Format (Canonical Schema)") — do not restate or restructure the schema here; the rubric is the single source of truth, including the `pass | warn | fail` verdict tiers and the `skill_description` conditional check.

> **Note**: A `fail` on `skill_description` is a blocking issue — descriptions that undertrigger render skills useless.

## Gate 4: Evidence Package

When running Gate 4:

1. **Read the evidence-package rubric** at `${CLAUDE_PLUGIN_ROOT}/rubrics/evidence-package.md` and verify each checklist item.
2. **Run the mechanical verifier**: `bash "${CLAUDE_PLUGIN_ROOT}/scripts/verify-evidence.sh" {spec_dir}/{spec_name}`. The script ships inside the plugin — invoke it via `${CLAUDE_PLUGIN_ROOT}`, not a project-relative path. A non-zero exit is a blocking finding — record it and the gate fails. If the script is not present at that path (e.g. a distribution that strips `scripts/`), report "mechanical verifier not found — skipping" and continue (the rubric checks below still apply); never skip silently.
3. Read all prior gate evidence files.
4. Verify all required gates (from project config) have `result: pass`.
5. **Verify opt-in gates per the project config** (`.claude/sdlc.local.md`), using the activation predicate from `lib/gates.md` "Risk-level binding" — a gate is active for this spec iff its `enabled: true` AND (`risk_levels` absent OR the spec's effective risk_level ∈ the list; effective risk_level = frontmatter `risk_level`, default `medium`; out-of-enum ⇒ fail-safe active + warn):
   - If `gates.eval-intent.enabled: true` and the gate is active for this spec → `gate-2a-eval-intent.yml` must exist with `result: pass` or `result: override-pass`
   - If `gates.eval-quality.enabled: true` and the gate is active for this spec → `gate-2b-eval-quality.yml` must exist with `result: pass`
   - If `gates.comprehension.enabled: true` and the gate is active for this spec → `gate-2c-comprehension.yml` (or `gate-2c-asbuilt.yml` when `mode: asbuilt`) must exist with `result: pass`
   - Disabled or absent opt-in gates are `n/a` and do not block
   - **Risk-bound-out gates**: an enabled gate whose `risk_levels` excludes this spec's risk_level is recorded as `n/a` with a rationale naming both sides, e.g. `n/a — risk binding: spec risk_level 'low' not in risk_levels [medium, high, critical]` — never treated as missing
   - **Historical-evidence grace**: for an opt-in gate that was enabled AFTER the spec closed, the evidence file may record `result: n/a` with the rationale `"gate enabled post-closure"` instead of being treated as missing — accept it and note the rationale in the summary
6. **Verify Gate 1 scorecard has no unaddressed blocking flags.** If the scorecard contains blocking flags that were not resolved, the evidence package fails.
7. **If a beads epic exists for this spec, verify all child stories are closed.** Open stories indicate incomplete work.
8. Write a summary to `{spec_dir}/{spec_name}/evidence/gate-4-summary.yml` containing:
   - List of all gates with their results (opt-in gates report `n/a` when disabled)
   - Review warn count in `gates.review.warnings` — the count of `warn` verdicts in gate-3 checks, surfaced so non-blocking findings stay visible at merge time
   - Overall pipeline result (pass only if all required gates pass and all enabled opt-in gates pass)
   - Timestamp
   - Whether work was done in a worktree (check `git worktree list`)
   - Blocking flags status (from Gate 1 scorecard)
   - Beads epic status (if applicable)
9. If all gates pass, we're in a worktree, and we're not already running inside the `/sdlc close` workflow, suggest running `/sdlc close` to merge back to main (when invoked FROM `sdlc-close`, just return the Gate 4 result — the close workflow continues on its own)

## Worktree Awareness

When checking gates, be aware that work may be happening in a git worktree:
- Evidence files are in the worktree's copy of `{spec_dir}/{spec_name}/evidence/`
- The main worktree won't see this evidence until the branch is merged
- This is expected — evidence travels with the feature branch
- **If on main**, step 0 (worktree redirect) ensures you read/write evidence from the correct worktree path
- All file paths (`{spec_dir}/{spec_name}/evidence/`) should be resolved relative to the active base path (worktree or main), not assumed to be relative to cwd
