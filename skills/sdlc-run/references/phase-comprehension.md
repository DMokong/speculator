# Phase 3b: Comprehension (Gate 2c)

This phase runs when the gate is active for this spec: `gates.comprehension.enabled: true` in `.claude/sdlc.local.md` and, when the block carries a `risk_levels:` allowlist, the spec's effective risk_level is in the list (see `lib/gates.md` "Risk-level binding").
It executes after Gate 2 (Code Quality) and Gate 2b (Eval Quality, if active),
and before Gate 3 (Code Review).

> **Why a separate phase, not part of Gate 3?** Gate 3 evaluates *code quality*
> (correctness, security, readability). Gate 2c evaluates whether the
> implementation can be *explained in spec terms* — and whether what the code
> does still matches the spec's intent. Different question, different artifact.
> Gate 3 consumes Gate 2c's artifact as preamble (see "Downstream effect" below).

---

## 0. Mode routing (v2.13.0)

Before following Steps 1-6 below, read `gates.comprehension.mode` from
`.claude/sdlc.local.md` (default `legacy` — no behavior change for existing
configs). When `gates.comprehension.mode: asbuilt` is configured, dispatch
per `${CLAUDE_PLUGIN_ROOT}/skills/asbuilt-gate/SKILL.md` instead — the
invoking skill reads the threshold and stamps `result` itself, and re-judges
borderline scores (see that skill's Step 6); the evidence file is `evidence/gate-2c-asbuilt.yml` and
satisfies Gate 2c when `result: pass`. That skill checks for an unsettled score
before it regenerates anything; do not skip that check. When `mode` is absent or `legacy`,
continue with Steps 1-6 below unchanged.

## 1. Check for existing evidence

Look for an unsettled score first. If the file is missing on disk but committed
with `result: unsettled`, an earlier settling run was interrupted: restore it from
`HEAD`.

**Unsettled** means `result: unsettled`, or `result: pass` with `overall` within
0.7 of `threshold` and no `borderline:` record (evidence from before v2.22.0). Do
not skip the phase and do not proceed to Gate 3. Resolve the diff and its hash
(step 3), then:

- **`diff_sha` in the file equals the current hash:** go to "Settle a borderline
  score" in step 5 with the recorded run as run 1. Do not start over: that would
  let repeated runs re-roll the score.
- **It differs, or none is recorded:** run 1 read other code. Never mix runs over
  different diffs. Say so, delete the file and any `comprehension-run-*.yml`, and
  start over at step 2.

Otherwise, if the file exists with `result: pass`, skip this phase and proceed to
Gate 3. The artifact persists across pipeline runs and should not be regenerated
unless the diff has changed.

If the file exists with `result: fail`, treat this run as a re-attempt: read the
`flags` block if you will pass it as feedback, then delete the file before
dispatching. Its stamped `threshold` and `result` would unblind the scorer.

## 2. Verify preconditions

Before dispatching, confirm:

1. `evidence/gate-2-quality.yml` exists with `result: pass`
2. Either gate 2b is not active for this spec (`gates.eval-quality.enabled: false`/absent, or risk-bound-out by its `risk_levels` allowlist) **OR**
   `evidence/gate-2b-eval-quality.yml` exists with `result: pass`

If a precondition is missing, do not dispatch — surface which prior gate is
incomplete and stop. Gate 2c reads the diff cold, but it depends on Gate 2's
verdict that the code at least runs and Gate 2b's verdict that the tests are
trustworthy instruments.

## 3. Resolve the diff

Gate 2c needs a diff to read. Resolve it in this order:

1. **Worktree mode (preferred):** if `git rev-parse --show-toplevel` differs
   from the main worktree, use `git diff main...HEAD` from inside the worktree.
2. **Single-commit mode:** if on main and a single feature commit is being
   evaluated, use `git diff HEAD~1 HEAD`.
3. **Explicit-range mode:** if the user invoked `/sdlc gate comprehension --diff-range A..B`,
   use that range.
4. **Ask the user** if none of the above resolves cleanly.

Pass the resolved diff range (not the full diff text) to the agent — the agent
re-runs `git diff` itself, so the call stays reproducible.

Every diff the agent reads must leave out this spec's evidence folder: committed
evidence can hold an earlier run's scores and the threshold. Pass the folder as
`evidence_dir`, and compute the diff hash the same way:

```
git -C <worktree_root> diff <diff_range> -- . ':(exclude)<evidence_dir>' | git hash-object --stdin
```

## 4. Dispatch the comprehension-scorer agent

Dispatch the `speculator:comprehension-scorer:comprehension-scorer` agent with these inputs:

| Input | Value |
|---|---|
| `spec_path` | `docs/specs/{feature}/spec.md` |
| `diff_range` | the range resolved in step 3 (e.g. `main...HEAD`) |
| `worktree_root` | absolute path to the worktree (or main, if not in one) |
| `evidence_dir` | `docs/specs/{feature}/evidence`, relative to `worktree_root` (the agent leaves it out of every diff) |
| `system_spec_path` | `{spec_dir}/SYSTEM-SPEC.md` (may not exist; agent handles missing) |
| `rubric_path` | `${CLAUDE_PLUGIN_ROOT}/rubrics/comprehension.md` |
| `output_path` | `docs/specs/{feature}/evidence/gate-2c-comprehension.yml` |
| `weights` | written inline: `gates.comprehension.weights` from the config if defined, otherwise the rubric's Default Weights |
| `per_dimension_minimum` | written inline: `gates.comprehension.per_dimension_minimum`, default 5 |

**Do NOT pass the config path or the threshold.** A judge that reads the pass
threshold before scoring invites score-attraction bias.

The agent generates the comprehension artifact (Phase A) and scores it
(Phase B) in a single dispatch — see the agent's `AGENT.md` for the internal
contract.

### Cold-read constraint

The dispatching context MUST NOT include the implementing agent's reasoning,
plan, or commit messages beyond what is visible in the diff. The agent's
value comes from reading fresh — if the dispatcher has been working on the
implementation in this session, dispatch a *fresh subagent* rather than
running the agent's logic inline. From `sdlc-run` in full-auto mode this is
satisfied automatically because the orchestrator launches scoring agents
without inheriting the implementer's chain of thought. From interactive
`/sdlc gate comprehension`, the gate-check skill must dispatch a subagent.

## 5. Handle the result

Work through these in order. The veto check comes first.

### Check for a veto

If any dimension is below the minimum, or `flags.blocking` is not empty, stamp
`threshold:` and `result: fail` now and go to the `result: fail` table below. A
veto is final whatever the overall score: it never triggers the borderline rule.
In particular, **Spec Fidelity below the minimum: escalate, do not re-dispatch.**

### Settle a borderline score (median-of-3)

Read `gates.comprehension.threshold` (default 7.0). With no veto, an `overall`
within 0.7 of it (6.3–7.7 at the default) cannot be settled by one run: a retest
can land on the other side. This applies to near-passes and near-fails alike.

First stamp `threshold:`, `result: unsettled`, and these records, so an
interrupted run cannot resume past the gate:

```yaml
diff_sha: <the hash from step 3>
borderline:
  state: unsettled          # then median_of_3 or human_review
  runs:                     # every run, in order
    - {run: 1, overall: 7.1, dimensions: {ac_coverage: 7, accuracy: 7, spec_fidelity: 7, scope_containment: 8}}
```

Then settle it in one of two ways.

*Either* score twice more:

1. Make three separate private directories with `mktemp -d`, outside the repo.
   **Move** `gate-2c-comprehension.yml` into the first, so no score, threshold or
   result is left where the next scorers read.
2. Dispatch the scorer twice, in parallel, with the same prompt and only
   `output_path` changed: one file in the second directory, one in the third.
   Name neither the first directory nor the other scorer's. Do not tell the
   scorers why.
3. When **both** have finished, move the three files to
   `evidence/comprehension-run-1.yml`, `-run-2.yml` and `-run-3.yml`, and copy the
   run with the median `overall` to `gate-2c-comprehension.yml`. When runs share
   the median overall, use the lowest run number.
4. Copy every flag from the other two runs into the matching list, prefixed
   `run N: `. For every dimension below the minimum in **any** run, add a blocking
   flag naming the run, the dimension and the score.
5. Record `borderline:` with `state: median_of_3`, `median_run: N`, and all three
   entries under `runs`.

If a dispatch fails, move run 1's file back and leave it `unsettled`.

*Or*, in an interactive session only, have a person decide. Ask with
`AskUserQuestion`: name the artifact path, the single-run score and the
threshold, and offer pass, fail, or score twice more. Ask for their reason. Record
`state: human_review` and `human_review: {reviewer, decision, reason}`
(`decision` is `pass` or `fail`) beside `runs`.

**No agent may fill this in without that answer, and headless runs may not use
this route at all.** If a headless run cannot score twice more, leave
`result: unsettled`, commit it, and stop with instructions.

### Stamp the result

This skill — not the scorer — writes `threshold:` and `result:` into
`gate-2c-comprehension.yml`:

- `fail` if any dimension in **any** run is below the minimum, or
  `flags.blocking` is not empty. No median and no human review changes this.
- otherwise the human's `decision`, if one settled a borderline score
- otherwise `pass` if `overall` >= threshold, else `fail`

Then route on `result` and on which (if any) dimension is below the minimum.

### `result: pass`

Proceed to Gate 3. `references/phase-review.md` passes this evidence to the
code reviewer as claims to verify.

### `result: fail`

Failure modes split into two classes — handle them differently:

| Failing dimension | Class | Action |
|-------------------|-------|--------|
| AC Coverage | Artifact-quality | Re-dispatch may succeed (agent missed entries). Offer re-dispatch with feedback. |
| Accuracy | Artifact-quality | Re-dispatch may succeed (agent's description was wrong). Offer re-dispatch. |
| Scope Containment | Artifact-quality | Re-dispatch may succeed (agent missed unexplained behaviors). Offer re-dispatch. |
| **Spec Fidelity** | **Implementation** | Re-dispatch will NOT help. The artifact correctly describes an implementation that misses spec intent. Escalate to human. |

If ONLY Spec Fidelity is below the minimum: escalate immediately, do not
re-dispatch.

If any artifact-quality dimension is below the minimum AND Spec Fidelity is
also below the minimum: escalate. The implementation needs work; fixing the
artifact would only document the wrong thing more carefully.

If only artifact-quality dimensions fail: in interactive mode, ask the user
whether to re-dispatch with the previous artifact's flags as feedback. In
headless mode, commit the failing evidence and exit with instructions.

### Re-dispatch with feedback

When re-dispatching after an artifact-quality failure, pass the previous
artifact's `flags` block as additional context, then delete the stamped file and
any `evidence/comprehension-run-*.yml` before dispatching. The agent's instructions
include a "previous-attempt feedback" branch that consumes this and targets
the named issues.

Maximum feedback re-dispatches per pipeline run: **1** (the two borderline
repeats above are measurements, not retries, and do not count). Avoid loops; if one re-dispatch
doesn't get the artifact above threshold, escalate.

## 6. Commit

### On pass
```
chore(sdlc): phase 3b — comprehension gate pass ({score}/10)
```

### On fail (after escalation decision)
```
chore(sdlc): phase 3b — comprehension gate fail ({score}/10), {dimension} below minimum
```

The fail-commit is intentional. The artifact is a useful record of what was
wrong, and committing it lets a follow-up session pick up where this one
stopped.

---

## Downstream effect: Gate 3 consumes the artifact

When Gate 2c passes, the Gate 3 dispatch hands the evidence to the
code reviewer, who reads it before evaluating the 6-point checklist. The
reviewer enters with these leads, each a claim to verify:

- A per-AC map of where the implementing code lives (no need to grep blind)
- A list of unexplained behaviors and their classifications (scope-creep
  signals already surfaced)
- The Spec Fidelity finding (one scorer's reading of whether intent matches)

This makes Gate 3 faster (less re-derivation) and richer (Gate 3 can spend
its budget on code-quality concerns rather than re-asking "what does this
code do"). `references/phase-review.md` (pipeline) and
`skills/gate-check/SKILL.md` (standalone Gate 3) do the hand-off.

---

## Failure recovery from previous incomplete run

If `gate-2c-comprehension.yml` exists with no `result` field (interrupted
write) or with malformed YAML, treat the file as absent and re-dispatch.
Log a warning to the user noting the prior incomplete artifact was discarded.
