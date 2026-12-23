# Phase 3a: Eval Quality (Gate 2b)

This phase runs only when the gate is active for this spec: `gates.eval-quality.enabled: true` in `.claude/sdlc.local.md` and, when the block carries a `risk_levels:` allowlist, the spec's effective risk_level is in the list (see `lib/gates.md` "Risk-level binding").

1. **Dispatch the `speculator:eval-quality-scorer:eval-quality-scorer` agent** with:
   - Spec path
   - Worktree base directory (for test file discovery)
   - The dimension weights, written inline: `gates.eval-quality.weights` from the config if defined, otherwise the weight table in `${CLAUDE_PLUGIN_ROOT}/rubrics/eval-quality.md`
   - The per-dimension minimum, written inline (`gates.eval-quality.per_dimension_minimum`, default 4)
   - Output path: `{spec_dir}/{spec_name}/evidence/gate-2b-eval-quality.yml`

   Do NOT pass the config path or the threshold: a judge that reads the pass threshold before scoring invites score-attraction bias. If that evidence file already exists, read the flags you still need, then delete it before dispatching.

2. **Stamp the scorecard** — this skill, not the scorer. Read the scorecard and write `threshold:` (from `gates.eval-quality.threshold`, default 6.5) and `result:` — `pass` only if `overall` >= threshold AND every dimension >= the minimum AND `flags.blocking` is empty; otherwise `fail`. Do this after every re-dispatch too.

3. **If blocking flags found** → one self-fix cycle:
   1. Read the blocking flags from `gate-2b-eval-quality.yml`
   2. Present the flags to the user with clear remediation guidance:
      - Missing AC coverage: "Add tests for: {uncovered ACs}"
      - Low behavioral specificity: "Tests asserting implementation internals: {test names}"
      - Intent fidelity failures: "Tests that check letter but miss spirit: {AC and description}"
   3. If in guided mode: stop and ask the user to improve tests, then re-run
   4. If in full_auto mode: attempt to improve test coverage for blocking issues, then re-dispatch

4. **If still blocking after self-fix** → escalate to human:
   ```
   Gate 2b (eval quality) found blocking issues after auto-fix attempt:
   {blocking_flags}
   Tests need improvement before the pipeline can continue.
   Guidance: {per-AC remediation from flags}
   ```

5. **Commit** evidence:
   ```
   chore(sdlc): gate 2b — eval quality {pass|fail} ({score})
   ```
