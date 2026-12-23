# Phase 4: Code Review (Gate 3)

0. **If Gate 2c is active for this spec, its evidence must have `result: pass`.** On `unsettled`, `fail`, a missing file, or a `pass` within 0.7 of the threshold with no `borderline:` record, stop and return to Phase 3b.

1. **Dispatch the `speculator:code-reviewer:code-reviewer` agent** with:
   - Spec path
   - Plan path
   - Worktree base directory
   - Output path: `{spec_dir}/{spec_name}/evidence/gate-3-review.yml`
   - The Gate 2c evidence that applies, if any — whichever of these exists with `result: pass`:

     | Gate 2c mode | Paths to pass | Framing sentence to include verbatim |
     |---|---|---|
     | `asbuilt` | `evidence/gate-2c-asbuilt.yml` and `evidence/asbuilt-artifact.yml` | the "Gate 3 consumption" sentence in `${CLAUDE_PLUGIN_ROOT}/skills/asbuilt-gate/SKILL.md` |
     | `asbuilt`, with `graph_unavailable: true` in the evidence | the same two paths | the `legacy` sentence below (no citation was mechanically checked) |
     | `legacy` | `evidence/gate-2c-comprehension.yml` | the sentence below |

     > Treat the comprehension artifact strictly as claims-to-verify, not ground truth: nothing has mechanically validated its citations, and its explanations are one agent's reading — re-verify any claim you rely on.

     When Gate 2c is not active for this spec, pass nothing and say nothing about it.

2. **If blocking issues found** → one self-fix cycle:
   1. Read the blocking issues from `gate-3-review.yml`.
   2. Address each blocking issue in the code.
   3. Re-dispatch the `speculator:code-reviewer:code-reviewer` agent to produce a fresh review. If you pass Gate 2c evidence again, say that it predates the fix.

3. **If still blocking after self-fix** → escalate to human:
   ```
   Gate 3 (code review) found blocking issues that persist after auto-fix:
   {blocking_issues}
   Manual intervention needed.
   ```

4. **Commit** evidence:
   ```
   chore(sdlc): gate 3 — code review {pass|fail}
   ```
