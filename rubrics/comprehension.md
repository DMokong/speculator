# Comprehension Rubric

You are scoring a **comprehension artifact** — a YAML file produced by the `comprehension-scorer` agent in Phase A of its dispatch. The agent reads the spec and the diff cold (no access to the implementing agent's reasoning), generates per-AC explanations, lists unexplained behaviors, and then runs *this rubric* against what it just generated. The artifact lives at `docs/specs/{feature}/evidence/gate-2c-comprehension.yml` and is not the spec.

> **Status:** legacy mode is EXPERIMENTAL; As-Built mode is the measured instrument. The calibration examples below are seed examples for the **legacy single-dispatch scorer** (`mode: legacy`), which has never been calibrated against the v2.12.0 corpus — legacy-mode bands are not fully calibrated until each dimension has 10–15 calibrated examples, with explicit "plausible-but-wrong" cases for the Accuracy dimension. This caveat does NOT extend to `mode: asbuilt` (v2.13.0+, the generated default since v2.17.0): As-Built mode has its own validated bands and measured reliability record — see the As-Built mode section below.

## What the artifact looks like

The shape of what's being scored — abridged; the canonical evidence schema lives in the Evidence Output Format section below:

```yaml
comprehension_entries:
  - ac_id: AC1
    ac_text: "<full text from spec>"
    implementation_summary: >
      <agent's explanation of what code satisfies this AC and where it lives>
    code_locations:
      - file: <path>
        function: <symbol>
        lines: "N-M"
    coverage: full | partial | missing
    gap_notes: ""

unexplained_behaviors:
  - description: "<behavior in the diff that no AC asked for>"
    file: <path>
    line_range: "N-M"
    concern: minor_utility | scope_creep
    recommendation: ""

dimensions:    # ← this rubric scores these four
  ac_coverage: {1-10}
  accuracy: {1-10}
  spec_fidelity: {1-10}
  scope_containment: {1-10}
```

The rubric scores the **`dimensions`** block by reasoning over the `comprehension_entries` and `unexplained_behaviors` blocks above it (and, for Accuracy, by spot-checking against the actual diff).

## What this rubric is NOT

This rubric does **not** evaluate the spec — that's Gate 1's job (`rubrics/spec-quality.md`).
This rubric does **not** evaluate the tests — that's Gate 2b's job (`rubrics/eval-quality.md`).
This rubric does **not** evaluate the code's quality — that's Gate 3's job (`rubrics/review.md`).

What this rubric **does** evaluate: whether the artifact accurately describes the implementation *and* whether the described implementation honors the spec's intent. Two things, one artifact, one rubric.

## Why two roles, one artifact

The artifact has dual value:

1. **As a gate** — catch dark code (implementations that satisfy tests while missing spec intent).
2. **As context** — durable per-AC documentation answering *"why was this written this way?"* for future developers and agents months later.

**Critical framing:** Assume the implementation is functionally correct (Gate 2 already verified that). Your job is to evaluate whether the *explanation* faithfully and completely describes what the code does *and* whether what the code does honors the spec's intent.

---

## Anti-Inflation Guidance

A score of 7 means *"the explanation is faithful, covers every AC, and matches the spec's intent."* A score of 8 means *"the explanation would let a future engineer modify this code safely without re-reading the diff."* Scores of 9–10 should be rare — reserved for artifacts that name precise file:line locations, surface non-obvious decisions, and explicitly distinguish letter from spirit.

Most first-pass artifacts from a competent agent should score 5–7. Resist the urge to inflate. **A confidently-wrong explanation is worse than no explanation** — false confidence is the failure mode this gate exists to catch.

---

## Dimension 1 — AC Coverage (weight: 0.30)

Does every acceptance criterion have a substantive comprehension entry naming the implementing code?

- **1-3 (Poor):** Multiple ACs have no entry, or entries say things like *"handled in the controller"* without naming files. Entries grouped — one entry covering ACs 1–4 indistinguishably.
- **4-6 (Adequate):** Every AC has an entry, but entries are thin. Code locations are at file granularity but not function/symbol granularity. Some entries are paraphrases of the AC text rather than explanations.
- **7-8 (Good):** Every AC has its own entry. Entries name specific files and functions. Each entry distinguishes the *behavior expected by the AC* from *the mechanism that delivers it.* Partial coverage is explicitly marked.
- **9-10 (Excellent):** Every AC has its own entry with file:line references. Entries explain decisions, not just locations — *"we chose X because Y; the alternative was Z, rejected because W."* Cross-cutting ACs (e.g. an AC that imposes a global constraint) trace through every affected module.

### Calibration Examples

**Score 2-3:**
```yaml
comprehension_entries:
  - ac_id: AC1
    implementation_summary: "Handled in the upload service."
    code_locations: []
    coverage: full
  # AC2, AC3, AC4 absent
```

**Score 5-6:**
```yaml
comprehension_entries:
  - ac_id: AC1
    implementation_summary: >
      Image detection in upload-detector.ts; uploads triggered from there.
    code_locations:
      - file: src/upload-detector.ts
    coverage: full
  - ac_id: AC2
    implementation_summary: "Same module handles oversized files."
    code_locations:
      - file: src/upload-detector.ts
    coverage: full
```
(All ACs present, but entries blur which behavior maps to which AC and locations stay at file granularity.)

**Score 7-8:**
```yaml
comprehension_entries:
  - ac_id: AC1
    ac_text: "Given a PNG file <5MB, when detected in tool output, then upload to active thread"
    implementation_summary: >
      upload-detector.ts:detectImages() scans tool_result blocks for PNG/JPG/GIF
      paths. On match, calls slack-uploader.ts:uploadToThread(channel_id, thread_ts).
    code_locations:
      - file: src/upload-detector.ts
        function: detectImages
      - file: src/slack-uploader.ts
        function: uploadToThread
    coverage: full
```

**Score 9-10:**
```yaml
comprehension_entries:
  - ac_id: AC1
    ac_text: "Given a PNG file <5MB, when detected in tool output, then upload to active thread"
    implementation_summary: >
      upload-detector.ts:detectImages() (lines 34-72) scans tool_result blocks for
      PNG/JPG/GIF paths. Size check at line 51 enforces <5MB before passing to
      slack-uploader.ts:uploadToThread() (lines 18-44), which uses files.uploadV2
      with channel_id and thread_ts threaded through from the caller's context.
      We chose detection-at-tool-result-boundary over filesystem-watch because
      filesystem-watch would race with the model writing partial files.
    code_locations:
      - file: src/upload-detector.ts
        function: detectImages
        lines: "34-72"
      - file: src/slack-uploader.ts
        function: uploadToThread
        lines: "18-44"
    coverage: full
    rejected_alternatives: ["filesystem-watch (race condition)", "post-tool-use hook (latency)"]
```

---

## Dimension 2 — Accuracy (weight: 0.30)

Does the explanation actually match what the code does? The judge sees both the artifact and the diff — verify, don't trust.

This dimension is the **integrity check.** A confidently-wrong explanation is the dark-code failure mode at scale: the artifact looks reassuring, future readers trust it, and the actual behavior drifts unnoticed. Treat any inaccuracy as a blocking concern unless trivial.

- **1-3 (Poor):** Multiple entries describe behavior the diff does not implement. Function names cited do not exist. Logic flow described does not match the code path.
- **4-6 (Adequate):** Entries are mostly correct at the surface level but include misstatements about edge cases, error handling, or constants ("retries 3 times" when code retries 5; "expires after 24h" when code uses 1h).
- **7-8 (Good):** Every entry's claims are verifiable in the diff. Edge cases described match edge cases handled. Constants in the explanation match constants in the code.
- **9-10 (Excellent):** Entries are precise enough that a reviewer could spot-check claims by reading file:line references and find them confirmed. Where the spec is ambiguous, the explanation explicitly states which interpretation the code chose and why.

### Calibration Examples

**Score 2-3:**
```yaml
- ac_id: AC3
  ac_text: "Token rotation every 24 hours"
  implementation_summary: >
    Tokens are rotated every 24h by a background job that runs at midnight UTC.
    On rotation, old tokens are revoked and dependents notified via webhook.
```
*Diff shows*: tokens rotate every 1h, no webhook code, no background job — all three claims are wrong. Looks plausible to a quick reader; demolishes trust if anyone checks.

**Score 5-6:**
```yaml
- ac_id: AC2
  ac_text: "Failed uploads retry with exponential backoff"
  implementation_summary: >
    Retries up to 3 times with 1s, 2s, 4s backoff.
```
*Diff shows*: retries 5 times with 1s, 2s, 4s, 8s, 16s. The shape of the explanation is right; the constants are wrong. Future reader assumes 3 retries, designs around it, gets surprised.

**Score 7-8:**
```yaml
- ac_id: AC2
  ac_text: "Failed uploads retry with exponential backoff"
  implementation_summary: >
    upload-handler.ts:retryUpload() retries up to 5 times with exponential backoff
    starting at 1s and doubling (1s, 2s, 4s, 8s, 16s). The cap is set by
    MAX_RETRY_ATTEMPTS = 5 in config/upload.ts.
```
*Diff confirms*: retry count, backoff schedule, and constant name all match.

**Score 9-10:**
```yaml
- ac_id: AC2
  ac_text: "Failed uploads retry with exponential backoff"
  implementation_summary: >
    upload-handler.ts:retryUpload() (lines 88-114) retries up to MAX_RETRY_ATTEMPTS
    (=5, config/upload.ts:12) with exponential backoff starting at INITIAL_BACKOFF_MS
    (=1000) and doubling. Spec says "exponential backoff" without specifying base or
    cap; we chose 1s/×2/5-attempts to land worst-case retry at 16s, comfortably
    inside the 30s pipeline timeout. Failures past the 5th attempt surface to the
    caller as RetriesExhaustedError, defined in errors.ts:42.
```

---

## Dimension 3 — Spec Fidelity (weight: 0.25)

Does the implementation honor the spec — its problem statement, anti-patterns, and intended user outcome — and not just its literal acceptance criteria? **This is the dark-code detector.** A correct, faithful explanation can still score low here if what the explanation describes does not deliver the outcome the spec was written to deliver.

> **Note on naming:** this dimension is *not* the same thing as Gate 1's "Intent Verifiability." Gate 1 asks whether the *spec* expresses intent well enough to prevent gaming. This dimension asks whether the *implementation* honored the intent the spec already expressed. Different artifacts, different stages, different question.

The canonical example: spec says *"Users can delete their account."* Implementation does soft-delete (sets `deleted_at`, hides from queries). Tests pass because they check the account is no longer reachable through the API. Explanation accurately says *"DELETE /account sets deleted_at and removes the row from active queries."* The explanation is precise. The test passes. **The user's data is still there.** That's letter without spirit. Score it low.

- **1-3 (Poor):** Multiple entries describe behavior that satisfies the AC text but defeats the spec's stated purpose (problem statement, anti-patterns, user journeys). The implementation games the AC.
- **4-6 (Adequate):** Most entries align with intent, but at least one AC's implementation chose a defensible-but-narrower interpretation of intent without flagging it.
- **7-8 (Good):** Every entry's described behavior matches what the spec was actually trying to achieve. Where the spec is ambiguous, the entry calls out the interpretation and the alternative.
- **9-10 (Excellent):** Entries explicitly name which spec anti-patterns the implementation avoids and how. Where intent could be gamed (the AC alone wouldn't catch a violation), the entry shows the additional checks that protect against it.

### Calibration Examples

**Score 2-3:**
```yaml
spec_problem_statement: "Users complain that 'delete my account' leaves their data
   accessible to admins and to ML training pipelines. We need actual erasure."
spec_anti_patterns: ["Soft-delete is NOT acceptance of the AC."]
- ac_id: AC1
  ac_text: "DELETE /account succeeds and the account is no longer reachable"
  implementation_summary: >
    DELETE /account sets accounts.deleted_at = NOW() and adds a deleted_at IS NULL
    filter to all read queries. Account no longer appears in lists.
  coverage: full
```
*The explanation is accurate; the implementation satisfies the literal AC; the spec's actual intent (erasure) is violated. Anti-pattern from the spec is unaddressed.*

**Score 5-6:**
```yaml
- ac_id: AC1
  ac_text: "Webhook retries on transient failures"
  implementation_summary: >
    Retries on HTTP 5xx via exponential backoff. 4xx responses are not retried.
```
*Spec problem statement said "downstream services need eventual delivery guarantees" but didn't enumerate which status codes count as transient. Choosing not to retry 429 (rate-limited, transient) is defensible but narrows the spec's intent without flagging it.*

**Score 7-8:**
```yaml
- ac_id: AC1
  ac_text: "Account deletion removes user data"
  implementation_summary: >
    DELETE /account triggers DataPurgeJob (data-purge.ts:17), which removes the
    accounts row, all foreign-key referenced rows in user_data, and queues an S3
    object-deletion job for any user-uploaded files. Soft-delete was rejected
    (see spec anti-patterns). The job emits a deletion-complete event consumed
    by the ML training pipeline to drop training data on read.
  coverage: full
  intent_notes: >
    Spec's intent ("actual erasure, not hide") is enforced by the data-purge job
    and the ML pipeline event — both required to deliver the spec's outcome.
```

**Score 9-10:**
```yaml
- ac_id: AC1
  ac_text: "Account deletion removes user data"
  implementation_summary: >
    [as above, plus:]
    Anti-pattern protection: DataPurgeJob runs synchronously through the API
    response (data-purge.ts:42 awaits all deletes), so a "successful" DELETE
    response cannot precede actual erasure. The 30s timeout is enforced; if
    purge fails, the API returns 500 and the account is NOT marked deleted —
    avoiding the "looks deleted, isn't" failure mode named in spec.anti_patterns.
  rejected_alternatives:
    - "Async job (rejected: violates spec intent — user gets success before erasure)"
    - "Soft-delete + nightly purge (rejected: same)"
```

---

## Dimension 4 — Scope Containment (weight: 0.15)

Are there behaviors in the diff that no AC asked for? Unexplained behaviors are either scope creep, dark-code pockets, or load-bearing utility additions the spec should have enumerated.

This dimension is about *positive listing of what exists* — the artifact's `unexplained_behaviors` section. The judge's job is to evaluate whether each unexplained behavior is appropriately classified.

- **1-3 (Poor):** The diff contains substantive new behaviors that no AC covers, and they are absent from the unexplained_behaviors section. The artifact silently endorses scope creep.
- **4-6 (Adequate):** Major unexplained behaviors are listed, but classification is inconsistent (a feature addition labelled `minor_utility`; a renamed helper labelled `scope_creep`).
- **7-8 (Good):** Every behavior in the diff that is not directly required by an AC is listed and correctly classified as `minor_utility` (small helper, refactor, no user-visible behavior change) or `scope_creep` (new user-visible behavior beyond spec).
- **9-10 (Excellent):** Unexplained behaviors include a recommendation: promote to a new AC, defer to a future spec, document in spec out-of-scope, or remove from the diff. The artifact treats scope-creep findings as actionable.

### Calibration Examples

**Score 2-3:**
```yaml
unexplained_behaviors: []
```
*Diff contains:* a new `.webp` extension check, a refactored shared utility module, and a new admin-only endpoint for force-resync — none in any AC, none listed.

**Score 5-6:**
```yaml
unexplained_behaviors:
  - description: "Refactored shared util module"
    file: src/util/shared.ts
    concern: scope_creep    # mis-classified — refactor with no behavior change is minor_utility
  - description: ".webp extension support"
    file: src/upload-detector.ts
    concern: minor_utility   # mis-classified — new user-visible behavior is scope_creep
```

**Score 7-8:**
```yaml
unexplained_behaviors:
  - description: "Refactored shared util module to extract handleResult helper"
    file: src/util/shared.ts
    line_range: "12-44"
    concern: minor_utility
  - description: ".webp extension support added to image detection"
    file: src/upload-detector.ts
    line_range: "47-49"
    concern: scope_creep
```

**Score 9-10:**
```yaml
unexplained_behaviors:
  - description: ".webp extension support added to image detection"
    file: src/upload-detector.ts
    line_range: "47-49"
    concern: scope_creep
    recommendation: >
      Either promote to a new AC ("AC8: PNG/JPG/GIF/WEBP supported") or move to
      spec out-of-scope. Today this is functional but undocumented — a future
      spec that enumerates "supported formats" would make a contradictory claim.
  - description: "Refactored handleResult into shared util"
    file: src/util/shared.ts
    line_range: "12-44"
    concern: minor_utility
    recommendation: "OK to ship; no spec impact."
```

---

## Scoring

### Default Weights

| Dimension          | Weight |
|-------------------|--------|
| AC Coverage        | 0.30   |
| Accuracy           | 0.30   |
| Spec Fidelity      | 0.25   |
| Scope Containment  | 0.15   |

Round the overall score to one decimal place, half-up (7.25 → 7.3, 7.24 → 7.2).

### Per-Dimension Minimum

Each dimension must score >= 5. Any dimension below 5 forces a `fail` regardless of the weighted overall.

The per-dimension minimum defaults to 5 but can be overridden in `.claude/sdlc.local.md` via `gates.comprehension.per_dimension_minimum`.

> **Why higher than Gate 2b's minimum of 4?** Gate 2c is the dark-code-prevention gate. A weak dimension here means future readers cannot trust the artifact — the failure mode isn't a noisy gate, it's silent comprehension drift. Higher minimums protect the artifact's value as durable context.

---

## Flags

### Blocking
Issues that must be fixed before the gate can pass, even if the overall score meets the threshold. Any blocking flag forces a `fail` result.

- Any `Accuracy` finding where the explanation demonstrably contradicts the diff (function does not exist; constant value misstated; logic path described does not exist in code)
- Any AC marked `coverage: missing` without an accompanying override-justification entry in the spec
- Any unexplained behavior classified `scope_creep` for a user-visible feature addition
- A `Spec Fidelity` finding where the spec's anti-patterns section names the chosen implementation as forbidden

### Recommended
Issues that should be addressed but don't block.

- AC entries that name only files (no functions, no line ranges) when the spec is non-trivial
- `Spec Fidelity` entries that don't surface rejected alternatives where the spec was ambiguous
- `Scope Containment` entries lacking a recommendation field
- Any single dimension scoring below 6

### Advisory
Nice-to-have improvements at the author's discretion.

- Opportunities to expand `intent_notes` with more specific anti-pattern protection
- Cross-references between related ACs that share a single implementation site
- Suggestions to promote `minor_utility` items into the spec out-of-scope section for clarity

---

## Gate Decision

> **Invoker-only — not part of the scorer's reading.** This section describes how the *invoking skill* stamps `threshold` and `result` after the scorer finishes. The blinded scorer agent is instructed to skip it.

The gate passes only when **all three conditions** are met:

1. **Overall score >= threshold** (from `gates.comprehension.threshold` in `sdlc.local.md`, default **7.0**)
2. **Every dimension >= per-dimension minimum** (default **5**)
3. **No blocking flags**

If any condition fails: `result: fail`
If all pass: `result: pass`

**Exception — borderline scores.** When conditions 2 and 3 hold and the overall is within 0.7 of the threshold, one run settles nothing: the result is `unsettled` until a median-of-3 or a human review decides. Conditions 2 and 3 apply to **every** run. A below-minimum dimension or a blocking flag in any run is a `fail` that neither the median nor a human review can lift.

When failing, clearly state which condition(s) caused the failure so the artifact author (the comprehension agent on a re-run, or a human revising) knows exactly what to fix.

---

## Evidence Output Format (Canonical Schema)

This is the **canonical schema** for `gate-2c-comprehension.yml`. Every producer of Gate 2c evidence — the comprehension-scorer agent, manual re-runs — emits exactly this structure. Producers may append producer-specific metadata fields but must never rename, restructure, or omit canonical fields. Do not restate or fork the schema in other files; reference this rubric.

Write evidence to `{spec_dir}/{spec_name}/evidence/gate-2c-comprehension.yml`:

```yaml
gate: comprehension
spec_id: SPEC-NNN
spec_path: docs/specs/{feature}/spec.md
timestamp: {ISO 8601 UTC}
scorer: agent
model: {model that produced this artifact}
diff_range: main...HEAD

# Phase A output — the artifact body
comprehension_entries:
  - ac_id: AC1
    ac_text: "<full text from spec>"
    implementation_summary: >
      <substantive explanation, not a paraphrase>
    code_locations:
      - file: <path>
        function: <symbol or "module-level">
        lines: "N-M"  # optional, populate when the span is non-trivial
    coverage: full | partial | missing
    gap_notes: ""    # populate when coverage is partial or missing
    intent_notes: "" # optional — surfaces decisions that protect spec intent
    rejected_alternatives: []  # optional — for high-fidelity entries

unexplained_behaviors:
  - description: "<one-sentence behavior description>"
    file: <path>
    line_range: "N-M"
    concern: minor_utility | scope_creep
    recommendation: ""  # e.g. "promote to AC", "add to out-of-scope", "OK to ship"

# Phase B output — the scoring block
weights:                    # recorded by the scorer from the Default Weights above —
  ac_coverage: 0.30         # makes `overall` mechanically recomputable by verify-evidence.sh
  accuracy: 0.30
  spec_fidelity: 0.25
  scope_containment: 0.15
dimensions:
  ac_coverage: {1-10}
  accuracy: {1-10}
  spec_fidelity: {1-10}
  scope_containment: {1-10}
overall: {weighted, 1 decimal, half-up}
threshold:                  # the scorer leaves this unset — stamped by the invoking skill
per_dimension_minimum: {the minimum provided inline}
result:                     # the scorer leaves this unset — stamped by the invoking skill (pass | fail | unsettled)

diff_sha: {hash}            # added by the invoking skill when run 1 is borderline: ties run 1 to the diff it read
borderline:                 # added by the invoking skill, only when run 1 was borderline
  state: unsettled | median_of_3 | human_review
  runs:                     # every run: one for unsettled/human_review, three for median_of_3
    - {run: 1, overall: {1 decimal}, dimensions: {all four}}
  median_run: {N}           # median_of_3 only; ties on the median overall go to the lowest run number
  human_review:             # human_review only
    reviewer: "<the person who decided, asked through AskUserQuestion>"
    decision: pass | fail
    reason: "<why>"

flags:
  blocking: []
  recommended: []
  advisory: []

reasoning:
  ac_coverage: "<1-2 sentence justification citing specific entries>"
  accuracy: "<1-2 sentence justification, naming any spot-check failures>"
  spec_fidelity: "<1-2 sentence justification, citing intent vs letter>"
  scope_containment: "<1-2 sentence justification>"
```

---

## As-Built mode (v2.13.0)

> **Invoker-only — not part of a scorer's reading.** This section discusses the pass threshold and measured score distributions. The blinded scorers are instructed not to read it.

`gates.comprehension.mode: asbuilt` routes Gate 2c to a different instrument entirely — the As-Built Knowledge System's shadow gate (SPEC-048/049/050), dispatched via `skills/asbuilt-gate/SKILL.md` against the ported `asbuilt/` toolchain and the `asbuilt-generator`/`asbuilt-judge` agent pair, rather than this rubric's own `comprehension-scorer` agent. This section documents what that mode is, what has been measured about it, and what changes for a project that opts in. The dimensions, weights, calibration examples, and Gate Decision logic elsewhere in this file remain the `legacy`-mode contract and are unaffected — `legacy` is the unchanged default.

### Mechanical layer: non-negotiable

Unlike `legacy` mode's judge-only scoring, `asbuilt` mode runs deterministic mechanical checks (`symbol_exists`, `span_valid`, a computed unexplained-behavior list) against every citation in the comprehension artifact *before* the judge ever sees it — a fabricated or misspanned citation blocks the gate regardless of how the judge would otherwise have scored the prose around it. This layer is not configurable off; it is where the measured citation-integrity advantage is unconditional.

### Measured reliability record

The numbers below are reproduced from the SPEC-050 validation campaign and its claw-u806 band-edge follow-up — the raw campaign evidence files (`calibration-run.yml`, `judge-sigma.yml`, `band-edge-sigma.yml`, `VALIDATION.md`) live in the campaign's own repository, not in this plugin. They are recomputable from raw integers via the plugin's own tool, `bun asbuilt/src/sigma-stats.ts --runs <runs.yml>`; do not restate them more strongly than the source:

- **Calibration mean point-divergence: 0.5** across the four judged dimensions against a 14-example blinded corpus — no dimension flagged `needs_tuning`.
- **Miss direction is strict, not charitable**: 4 of 5 out-of-band calibration scores were harsher than the verified band; no charitable inflation was observed on either of the two Accuracy plausible-but-wrong traps or the two Spec Fidelity letter-vs-spirit traps.
- **Test-retest sigma: 0.162 strong-band, 0.343 band-edge** (5 reps each, fixed artifacts). Strong band: mean 8.26, pass-margin 1.26, **safety factor 7.8** — the tightest scorer reliability yet measured in this project. Band edge (the artifact the live gate scored 6.8/fail, retested ×5 in its original repo state): mean 7.78, values 7.3–8.3, safety factor 2.27 — and the original 6.8 sits below all five retest values, ≈2.9 retest sigmas under the mean.
- **Band-edge noise is a different mechanism, not just a bigger sigma**: at strong band, variance was severity-weighting of one agreed finding (accuracy sigma 0.000); at band edge, accuracy carries nearly all variance (sigma 0.98, bimodal 6↔8) because finding-*discovery* is stochastic on a defect-bearing artifact — every rep found genuine defects, but not the same ones. Severity calibration alone cannot remove this.
- These measurements are of two artifacts from one project (n=5 reps each) and a 14-example calibration corpus, evaluated against an LLM-generated, LLM-band-verified reference standard — consistency evidence, not human-anchored ground truth. See the reference `VALIDATION.md`'s Known limitations section for the full caveats (corpus provenance, n=2 comparison, unsampled 9-10 band for three dimensions).

**Language scope of the record (SPEC-053):** extraction facts (symbol existence, spans, edges) are language-neutral and mechanically checked for every supported language (TypeScript, Go, Java, Python — each pinned by fixture snapshots). The judged-dimension reliability numbers above, however, were all measured on TypeScript artifacts; judge calibration on non-TypeScript artifacts is an open follow-up — treat non-TS judge scores with the same caution the record earns them, not more.

The band-edge study (`band-edge-sigma.yml`, 2026-07-05) replaces the earlier "pending a band-edge sigma study" caveat with a measured one: a single-run score within ~2σ of the bar (**6.3–7.7**) can plausibly sit on the other side on retest — the live 6.8 fail retested as 5/5 passes. Treat scores within ±1σ (6.7–7.3) as borderline, and do not act on any single-run score inside 6.3–7.7 without a median-of-3 re-dispatch or human review. The gate skills implement this in both modes as "within 0.7 of the configured threshold": `skills/asbuilt-gate/SKILL.md` Step 6 for `asbuilt`, `skills/sdlc-run/references/phase-comprehension.md` Step 5 for `legacy`.

### Blinding and invoker-stamping are structural, not optional

As with Gate 1's spec-scorer, the `asbuilt-judge` agent never receives the pass threshold or the generator's reasoning — it scores judgment dimensions only. The invoking skill (`skills/asbuilt-gate/SKILL.md`, Step 6) reads the threshold from `.claude/sdlc.local.md` and stamps `result` itself, after the judge has already scored. This is a release requirement for `asbuilt` mode, not a configurable option — the measured strict-miss-direction and judge-independence findings above rest on it holding.

### Migration note

`asbuilt` mode replaces the legacy `comprehension-scorer`'s *scoring and citation trust* for projects that opt in — it does not retire the legacy scorer's flag-generation value, which produced real findings in both SPEC-050 comparison runs. Existing `gate-2c-comprehension.yml` artifacts from prior runs remain readable history and are not migrated or reinterpreted. `legacy` mode remains fully available and is the unchanged default — no existing config's behavior changes as a result of this section.

---

## Calibration Set Requirements

**Status (2026-06-12): the corpus exists** — see `rubrics/comprehension-calibration/` (47 band-verified examples, README documents usage: calibration runs, anchor rotation, regression checks). The requirements it was built against:

Before this rubric is production-ready, build a calibration set with at least:

- **10–15 examples per dimension** at each scoring band (1-3, 4-6, 7-8, 9-10).
- **At least 5 "plausible-but-wrong" examples for Accuracy.** This is the highest-value class — explanations that read confidently but contradict the diff. Without them, the LLM judge will tend toward charitable scoring.
- **At least 3 "letter-vs-spirit" examples for Spec Fidelity.** Soft-delete-vs-erasure is the canonical seed; add domain-varied cases (e.g. session expiry, rate limiting, retry semantics).
- **At least 3 scope-creep classification edge cases** for Scope Containment (a refactored helper, a feature that's in the diff but wasn't asked for, a renamed function with different semantics).

Track judge-vs-human divergence using the same `spec-bench calibrate` flow used for Gate 1 and Gate 2b. A divergence > 1 point on any dimension flags the rubric as `needs_tuning`.
