---
name: asbuilt-gate
description: >-
  Use when the user says "asbuilt gate", "shadow comprehension gate", or "run
  the asbuilt shadow gate", or when Gate 2c runs with
  `gates.comprehension.mode: asbuilt`. Orchestrates the As-Built Knowledge
  System's Gate 2c (SPEC-048): extracts the deterministic code graph, slices
  the diff-touched neighborhood, dispatches the asbuilt-generator agent to
  write a comprehension artifact citing graph node ids, runs mechanical
  checks against those citations, dispatches the blinded asbuilt-judge agent
  to score the artifact's semantics, and assembles gate-2c-asbuilt.yml
  evidence. With `mode: asbuilt` this IS the live Gate 2c and its result
  decides the gate; otherwise it is a shadow run that decides nothing.
---

# asbuilt-gate — as-built comprehension gate dispatch

**Live or shadow?** Read `gates.comprehension` in `.claude/sdlc.local.md`:

- **Live** — the gate is active for this spec and `mode: asbuilt`.
  `evidence/gate-2c-asbuilt.yml` is the Gate 2c evidence. A `fail` stops the
  pipeline and Gate 4 checks this file.
- **Shadow** — anything else (`mode: legacy`, no `mode`, or the gate is not
  active). The run records evidence for comparison and decides nothing; Gate 2c,
  if active, is decided by `evidence/gate-2c-comprehension.yml`.

Tell the user which case this run is. The steps are the same in both. The
evidence file's `mode: shadow` field is a fixed schema label and does not
answer this question.

This skill is the **invoking session's** orchestration checklist. It is the
only place that knows the pass/fail threshold, the CLI contracts, and the
retry policy — the two agents it dispatches each know only their own narrow
job. Dispatch them by their scoped names, `speculator:asbuilt-generator:asbuilt-generator`
and `speculator:asbuilt-judge:asbuilt-judge`; the steps below shorten these to
**asbuilt-generator** and **asbuilt-judge**. Follow the seven steps
in order; do not skip a step without following its named escape hatch.

The `asbuilt/` package ships inside this plugin at `${CLAUDE_PLUGIN_ROOT}/asbuilt/`
— every CLI in this checklist lives under `asbuilt/src/` there and is invoked
as `bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/<tool>.ts`. `<repo>` is the target
repository/worktree the spec's diff applies to (often the same worktree this
skill is running in). Evidence files are written under the spec's own
evidence directory, e.g. `docs/specs/{feature}/evidence/` (per
`.claude/sdlc.local.md`'s `evidence_dir: evidence`, resolved relative to the
spec directory) — every path below written as `evidence/asbuilt-*` means that
directory.

### CLI reference (exact invocations, eleven `asbuilt/src/*.ts` modules)

The invocations below are each module's own `CLI_USAGE` string, printed
verbatim — the repo-root-relative form the module itself prints on a usage
error. When the steps below actually dispatch one of these tools, the
invoking session prefixes `${CLAUDE_PLUGIN_ROOT}/` onto the path, since this
skill isn't necessarily running from inside the plugin's own directory.

- Extract: `bun asbuilt/src/extract.ts --target <repo> [--out <path>]`
- Skeleton: `bun asbuilt/src/skeleton.ts --target <repo> [--force]`
- Verify: `bun asbuilt/src/verify.ts --target <repo>`
- Slice: `bun asbuilt/src/slice.ts --target <repo> --manifest <path> --diff-range <range>`
- Check: `bun asbuilt/src/check.ts --manifest <p> --artifact <p> --target <repo> --diff-range <r> [--exclude <json>]`
- Evidence: `bun asbuilt/src/evidence.ts --artifact <p> (--mechanical <p.json> | --graph-unavailable) --judge <p.yml> [--judge-reruns <p2.yml,p3.yml> | --human-review <p.yml>] --spec-id SPEC-NNN --diff-range <r> --diff-sha <sha> [--manifest <p>] --threshold <n> --per-dimension-minimum <n> --generator-model <s> --judge-model <s> --out <p>` — degraded path replaces `--mechanical <p.json>` with `--graph-unavailable` (then `--manifest` is ignored, hash recorded null).
- Fold: `bun asbuilt/src/fold.ts --evidence <gate-2c-asbuilt.yml> --target <repo> --spec-id SPEC-NNN [--provenance fully-audited|accuracy-audited] [--date YYYY-MM-DD] [--allow-unchecked]`
- Refresh: `bun asbuilt/src/refresh.ts --target <repo> [--date YYYY-MM-DD]`
- Graphify-check: `bun asbuilt/src/graphify-check.ts --target <repo> [--graphify-bin <path>] [--html]`
- Sigma-stats: `bun asbuilt/src/sigma-stats.ts --runs <runs.yml>`
- Viz: `bun asbuilt/src/viz.ts --target <repo> --date YYYY-MM-DD [--out <path>]`

The steps below spell these out with concrete paths (`${CLAUDE_PLUGIN_ROOT}`
prefix, evidence-directory targets) for this gate specifically.

---

## Before Step 1 — Resume an unsettled score

Do this first, before anything is extracted or regenerated. A borderline score
that is already recorded must be settled, not replaced: starting again would let
repeated runs re-roll it.

1. Resolve `<repo>`, `diff_range`, and `<evidence_dir>` (this spec's evidence
   folder, relative to `<repo>`). Compute the diff hash:

   ```
   git -C <repo> diff <diff_range> -- . ':(exclude)<evidence_dir>' | git hash-object --stdin
   ```

2. Read `evidence/gate-2c-asbuilt.yml`. If it is missing on disk but committed
   with `result: unsettled`, an earlier settling run was interrupted: restore it,
   `evidence/asbuilt-artifact.yml` and `evidence/asbuilt-judge.yml` from `HEAD`.
3. The score is unsettled if `result: unsettled`, **or** if `result: pass` with
   `overall` within 0.7 of `threshold` and no `borderline:` record (evidence
   from before v2.22.0). Otherwise continue with Step 1.
4. If the recorded `diff_sha` equals the hash from (1) **and**
   `generator.artifact_sha256` equals `shasum -a 256 evidence/asbuilt-artifact.yml`,
   nothing has changed. Skip Steps 1–5 and go to "Borderline scores" in Step 6
   with that artifact and that judge run as run 1. Reuse the model IDs recorded
   in the evidence.
5. If either differs or is not recorded, the score belongs to other code or
   another artifact. Say so, and start over at Step 1.

## Step 1 — Resolve context and extract the graph manifest

Resolve: the spec's `spec_path`, its `diff_range` (e.g. `main...HEAD`),
`<repo>` (the target repo/worktree), the spec's `spec_id` (e.g. `SPEC-048`),
the evidence directory, and `<evidence_dir>` with the diff hash from the section
above. (If the evidence directory is outside `<repo>`, it cannot appear in the
diff: use the folder name `evidence` for `<evidence_dir>`, which excludes
nothing.)

Extract the graph manifest at the diff range's new side (the ref/worktree
state the range diffs *to* — manifest line numbers must match that side):

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/extract.ts --target <repo>
```

This writes `<repo>/docs/asbuilt/.graph-manifest.json` by default (or wherever
`--out <path>` points) and prints `symbols=<n> edges=<n> hash=<sha>` on
success.

When `<repo>` is the spec's own worktree, pass `--out evidence/asbuilt-manifest.json`
— the manifest is run evidence, and the additive guarantee (Step 7) then
holds by construction. External target repos keep the default
`<repo>/docs/asbuilt/.graph-manifest.json`.

**On extraction failure** (non-zero exit — e.g. the target repo's language
isn't supported by the extractor, or the command errors for any other
reason): there is no graph to slice and no mechanical facts to check. This
degrades the run to **LLM-only mode** — it does **not** skip the LLM layers.
Skip Step 2 (slice) and Step 4 (mechanical checks) only. Steps 3 (generator)
and 5 (judge) still run, on a narrower evidentiary basis:

1. Write a stub mechanical report to `evidence/asbuilt-mechanical.json`,
   recording plainly that the mechanical layer never ran rather than
   fabricating a clean result:
   ```json
   {
     "symbol_exists": [],
     "span_valid": [],
     "diff_touched": [],
     "unexplained_computed": [],
     "blocking": false,
     "graph_unavailable": true
   }
   ```
2. **Step 3, modified:** dispatch **asbuilt-generator** exactly as in Step 3
   below (fresh, cold dispatch) but WITHOUT `slice_json_path` — there is no
   slice to give it. Tell it explicitly, as part of the dispatch prompt:
   *"graph unavailable: cite `code_locations` as `{symbol: '<file>#<functionName>'}`
   derived directly from reading the diff (best-effort naming), lines from
   the diff hunks; the verbatim-id rule is suspended for this run."* The
   agent still writes a real `evidence/asbuilt-artifact.yml` — this is a
   genuine comprehension artifact, not a stub.
3. **Step 4 is skipped entirely** — there is no manifest for `check.ts` to
   check citations against. The stub written in (1) stands in for a
   mechanical report; nothing runs `check.ts` in this path.
4. **Step 5, modified:** dispatch **asbuilt-judge** exactly as in Step 5
   below (fresh dispatch, verbatim-audit-trail-first discipline unchanged),
   passing `mechanical_report_path` = `evidence/asbuilt-mechanical.json` (the
   stub from step 1 — it tells the judge the mechanical layer was *skipped*,
   not that it *passed*). The judge audits semantics as normal and scores
   real dimensions. This run does **not** get a hardcoded stub judge file —
   that pattern is reserved for the separate, legitimate case in Step 4 below
   where the artifact is still mechanically blocking after one retry (a
   mechanically *false* artifact, not a merely *unchecked* one).
5. Skip directly to **Step 6**, invoking `evidence.ts` with `--graph-unavailable`
   (this is the AC8 degraded path — no `--mechanical`, no `--manifest`; the
   assembler records `graph_manifest_hash: null` and adds a `graph_unavailable`
   advisory flag automatically). `--judge` points at the judge's real output
   from step 4 above, not a stub.

**Tell the user.** Whatever session invokes this skill must state the
degradation prominently in its own user-facing summary of the run — e.g.
"graph unavailable — mechanical layer skipped, LLM-only audit" — so a
degraded run is never mistaken downstream for a fully mechanically-verified
one.

## Step 2 — Slice the diff-touched neighborhood

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/slice.ts --target <repo> --manifest <manifest-path> --diff-range <diff_range> > evidence/asbuilt-slice.json
```

This prints the slice JSON (`touched`, `neighborhood`, `files`) to stdout —
redirect it to `evidence/asbuilt-slice.json`. This file is both an evidence
artifact and the generator's input.

## Step 3 — Dispatch asbuilt-generator (fresh, cold)

Dispatch **asbuilt-generator** (`speculator:asbuilt-generator:asbuilt-generator`)
via the Agent tool as a fresh dispatch — no prior session context, no
implementer reasoning, no existing legacy comprehension artifact in the
prompt (the cold-read rule the agent enforces on its own side only works if
you don't hand it contaminated context on this side). Give it exactly:

- `spec_path`
- `diff_range`
- `target_repo` (`<repo>`) and `evidence_dir` (`<evidence_dir>`, which the agent
  leaves out of every diff it reads)
- `slice_json_path` (`evidence/asbuilt-slice.json`)
- `bundle_dir` (the OKF skeleton bundle directory from Task 3, if one exists
  for this repo)
- `output_path` (`evidence/asbuilt-artifact.yml`)

The agent writes `evidence/asbuilt-artifact.yml` and ends its reply with
`model: <id>`. Keep that ID for Step 6.

## Step 4 — Run mechanical checks; ONE re-dispatch on blocking failure

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/check.ts --manifest <manifest-path> --artifact evidence/asbuilt-artifact.yml --target <repo> --diff-range <diff_range> > evidence/asbuilt-mechanical.json
```

Exit code `1` means the report's `blocking` field is `true` (a
`symbol_exists` or `span_valid` failure — a fabricated or misspanned
citation). Exit code `0` means clean; proceed to Step 5.

**If blocking:** dispatch **asbuilt-generator ONE more time** (same fresh-
dispatch discipline as Step 3), this time also passing
`retry_failure_report` = the JSON from `evidence/asbuilt-mechanical.json`, so
it can fix exactly the named entries. Re-run the `check.ts` command above.

**If still blocking after the one retry:** do not spend judge tokens on an
artifact whose citations are mechanically false — skip Step 5 (no
`asbuilt-judge` dispatch) and instead write `evidence/asbuilt-judge.yml`
yourself:

```yaml
dimensions: { ac_coverage: 1, accuracy: 1, spec_fidelity: 1, scope_containment: 1 }
flags:
  blocking: ["mechanical", "judge_skipped: mechanical_blocking"]
reasoning:
  accuracy: "not judged — mechanically false"
```

(`judge_skipped: mechanical_blocking` is recorded inside `flags.blocking` —
not as a new top-level or `flags`-level key — because the assembler's judge-
file contract accepts only `dimensions`/`flags`/`reasoning` at the top level
and only `blocking`/`recommended`/`advisory` inside `flags`; a string added
to `flags.blocking` satisfies that contract while still landing in the final
evidence's `flags.blocking` array for anyone auditing the run.) Then proceed
directly to Step 6 with this skill-authored file as `--judge`.

## Step 5 — Compose and dispatch the judge, verbatim audit trail first

Compose the judge dispatch prompt: the input paths (`artifact_path`,
`spec_path`, `diff_range`, `target_repo`, `evidence_dir`, `mechanical_report_path` =
`evidence/asbuilt-mechanical.json`) plus the rubric band summaries — nothing
else. **Before dispatching, save it verbatim to `evidence/judge-dispatch.md`**
— save it verbatim, exactly as composed, with nothing added or removed after
the fact. This is the AC6 audit record, and it must contain **no threshold**
and **no generator reasoning**, only file paths and rubric bands. Save it
verbatim first; dispatch second — never the other order, so the audit record
can never drift from what the judge actually saw.

**Clear earlier scores out of the folder the judge reads.** Delete any
`evidence/gate-2c-asbuilt.yml`, `evidence/asbuilt-judge*.yml` and
`evidence/asbuilt-human-review.yml` left by an earlier attempt: they hold a
stamped threshold, a result, another judge's scores, or a decision about another
artifact. (An unsettled score never reaches this step: see "Before Step 1".)

Then dispatch **asbuilt-judge** (`speculator:asbuilt-judge:asbuilt-judge`)
(fresh dispatch, same discipline as the generator). Its output →
`evidence/asbuilt-judge.yml`. Its reply ends with `model: <id>`; keep that ID
for Step 6.

## Step 6 — Assemble the evidence

Read the threshold from `.claude/sdlc.local.md`'s `gates.comprehension.threshold`
(default `7.0` if the key is absent) and the minimum from
`gates.comprehension.per_dimension_minimum` (default `5` if absent) — **the
invoker reads config; the agents never do.** This is the one step in this whole flow where config is
consulted at all, and it happens entirely on this side of the dispatch
boundary.

For `--generator-model` and `--judge-model`, record the resolved model ID each
agent reported (e.g. `claude-sonnet-5-6`), never a family name or alias: scores
from different versions are not comparable. If an agent reported none, record
`unknown`. When Step 4 skipped the judge, record `none` for the judge.

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/evidence.ts \
  --artifact evidence/asbuilt-artifact.yml \
  --mechanical evidence/asbuilt-mechanical.json \
  --judge evidence/asbuilt-judge.yml \
  --spec-id <spec_id> \
  --diff-range <diff_range> \
  --diff-sha <diff-hash> \
  --manifest <manifest-path> \
  --threshold <threshold-from-config> \
  --per-dimension-minimum <minimum-from-config> \
  --generator-model <generator-model-id> \
  --judge-model <judge-model-id> \
  --out evidence/gate-2c-asbuilt.yml
```

**Degraded path** (Step 1's extraction failure only): drop `--mechanical` and
`--manifest`, add `--graph-unavailable` instead. `--artifact` and `--judge`
here are the real outputs of Steps 3 and 5 run in LLM-only mode (per Step 1's
degraded-path instructions) — not skill-authored stubs:

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/evidence.ts \
  --artifact evidence/asbuilt-artifact.yml \
  --graph-unavailable \
  --judge evidence/asbuilt-judge.yml \
  --spec-id <spec_id> \
  --diff-range <diff_range> \
  --diff-sha <diff-hash> \
  --threshold <threshold-from-config> \
  --per-dimension-minimum <minimum-from-config> \
  --generator-model <generator-model-id> \
  --judge-model <judge-model-id> \
  --out evidence/gate-2c-asbuilt.yml
```

Exit `0` means evidence was assembled; stdout reports
`result=pass|fail|unsettled`. In a live run `pass` or `fail` is the Gate 2c
verdict; in a shadow run it is only recorded. `unsettled` is not a verdict (see
below).
Exit `2` means a contract error (a malformed judge
file, a blinding violation) — fix the judge file and re-run this step; do
not hand-edit `gate-2c-asbuilt.yml` to work around an exit `2`.

**A veto is final.** A mechanical block, a blocking flag, or any dimension below
the minimum gives `result=fail` whatever the overall score. It never triggers
repeat judging, and the assembler refuses `--judge-reruns` and `--human-review`
for it. Report the fail.

**Borderline scores (median-of-3).** With no veto, an overall within 0.7 of the
threshold (6.3–7.7 at the default 7.0) gives `result=unsettled` and prints
`borderline=true`: one judge run cannot settle it, whether it is above or below
the bar. The gate stays closed until you settle it in one of two ways.

*Either* judge twice more:

1. Make three separate private directories with `mktemp -d`, outside the repo.
   **Move** `evidence/asbuilt-judge.yml` into the first and **delete**
   `evidence/gate-2c-asbuilt.yml`, so no score, threshold or result is left where
   the next judges read.
2. Dispatch **asbuilt-judge** twice, in parallel, with the prompt saved in
   `evidence/judge-dispatch.md` and only the output path changed: one file in the
   second directory, one in the third. Name neither the first directory nor the
   other judge's. Do not tell the judges why. The artifact stays the same; do not
   re-run the generator.
3. When **both** have finished, move the three files to
   `evidence/asbuilt-judge.yml`, `evidence/asbuilt-judge-2.yml` and
   `evidence/asbuilt-judge-3.yml`.
4. Re-run the same `evidence.ts` command with
   `--judge-reruns evidence/asbuilt-judge-2.yml,evidence/asbuilt-judge-3.yml`
   added. The median overall decides, unless any run has a dimension below the
   minimum or a blocking flag: that forces `fail`. When runs share the median
   overall, the lowest run number supplies the recorded scores. Every run's
   scores and flags are recorded.

If a dispatch fails, move run 1's file back, re-run the Step 6 command to restore
the `unsettled` record, and report the gate as not settled.

*Or*, in an interactive session only, have a person decide. Ask with
`AskUserQuestion`: name the artifact path, the single-run score and the
threshold, and offer pass, fail, or judge twice more. Ask for their reason. Write
their answer to `evidence/asbuilt-human-review.yml` with exactly these keys, and
re-run the same command with
`--human-review evidence/asbuilt-human-review.yml` added:

```yaml
reviewer: <the person who answered>
decision: pass | fail
reason: <their reason>
artifact_sha256: <shasum -a 256 of evidence/asbuilt-artifact.yml>
```

The decision becomes the result in both directions and is recorded under
`borderline.human_review`. The assembler refuses a review of any other artifact
text; ask again rather than editing the hash.

**No agent may write a human review without that answer, and headless runs may
not use this route at all.** If a headless run cannot judge twice more, leave
`result: unsettled`, commit it, and stop with instructions.

## Step 7 — What this skill writes

This skill touches **only**:

- `evidence/asbuilt-*` (slice, artifact, mechanical report, judge runs, human review)
- `evidence/asbuilt-manifest.json` (when the target is the spec worktree)
- `evidence/judge-dispatch.md`
- `evidence/gate-2c-asbuilt.yml`

It never writes to plugin files, never modifies the spec or the code under
review, and never touches any other gate's evidence file. In particular, it
never writes or reads `evidence/gate-2c-comprehension.yml`, which belongs to the
legacy scorer.

What the run *decides* depends on the case above: live, its result is the
Gate 2c verdict; shadow, it observes and records without affecting any gate.

## Backfill mode (Phase 3.5)

Backfill enriches existing skeleton concepts for a future cold reader when
there is no spec driving the work — a standalone knowledge-base pass, not a
gate run against a diff. It reuses the same generator → judge → evidence →
fold pipeline as Steps 3/5/6/(fold), with three deliberate differences:

**Precondition:** the target must be a git repository with at least one
commit. `extract.ts` discovers source files via `git ls-files`, which needs
both a `.git` directory and a first commit to enumerate anything — an
uncommitted working tree yields an empty file list and a degenerate
manifest. If auditing an uncommitted tree, make it git-native first:
`git init && git add -A && git commit` a throwaway copy, then point
backfill at that copy.

1. **Dispatch asbuilt-generator with no spec.** Give it the concepts to
   enrich instead of a `spec_path`, plus this instruction verbatim:
   *"backfill dispatch: enrich these concepts for a future cold reader;
   there are no ACs; produce enrichment_drafts plus one comprehension_entry
   per concept citing its main symbols."* The agent still writes a real
   `evidence/asbuilt-artifact.yml` — this is a genuine comprehension
   artifact, not a stub.
2. **Diff range is `HEAD...HEAD`** — empty, since backfill has no diff to
   scope against. Step 4's mechanical checks still run unchanged and still
   validate every citation's existence and span against the manifest; with
   an empty range, every cited symbol shows up as a `diff_touched`
   advisory (nothing was "touched" by a no-op diff). That's expected and
   harmless here, not a failure signal — backfill isn't diff-scoped work.
3. **Dispatch asbuilt-judge for an accuracy-only audit.** Tell it
   explicitly that this is an **accuracy-only audit**: `spec_fidelity` is
   scored as the substance of the explanation itself, since there is no
   spec to check fidelity against. `ac_coverage`, `accuracy`, and
   `scope_containment` score as usual.

Assemble the evidence exactly as in Step 6 (same `evidence.ts` invocation,
same threshold config read from `.claude/sdlc.local.md`). Then fold it in
with `--provenance accuracy-audited` in place of the default
`fully-audited`, and a `BACKFILL-<slug>` id in place of a real `SPEC-NNN`
(there is no spec backing this run):

```
bun ${CLAUDE_PLUGIN_ROOT}/asbuilt/src/fold.ts --evidence evidence/gate-2c-asbuilt.yml --target <repo> --spec-id BACKFILL-<slug> --provenance accuracy-audited
```

`fold.ts` enforces the provenance-downgrade rule on its own (SPEC-049 R3):
an `accuracy-audited` fold refuses, unmodified, against a concept already
marked `fully-audited` — backfill only fills empty shelves, it never
repaints ones a real spec has already audited. A later gate fold for a
spec that touches the same concept upgrades it to `fully-audited` through
the normal Step 6 flow.

### Cold-session dispatch templates (verbatim)

Everything above describes the *shape* of the two dispatches; a cold
session with only this plugin installed — no access to any prior
campaign's evidence directory — needs the actual prompt text to run one.
The two templates below are copied verbatim from a real production
dispatch record (`BACKFILL-r2mcp-02`), with only the campaign-specific
paths and concept list swapped for placeholders (`<repo>`, `<N>`,
`<slug>`, `<file>`) — the instructional wording itself is untouched. The
generator template also carries the edge-trust warning wording that later
campaigns (starting with `BACKFILL-slackbot-01`, claw-cs26) add to every
dispatch; `r2mcp-02` predates it, but no cold-session dispatch should go
out without it — method-style call edges across files always resolve to
`null` in the manifest now (same-file matches only; a member call's
receiver type can't be proven from a bare name alone), so an unresolved
edge is not evidence of "no caller," and a *resolved* one still deserves
the same scrutiny the warning describes.

**Generator dispatch:**

```
backfill dispatch: enrich these concepts for a future cold reader; there are no ACs; produce enrichment_drafts plus one comprehension_entry per concept citing its main symbols.

There is no spec and no diff for this dispatch (diff_range HEAD...HEAD, empty by design — you are explaining code as it stands, not a change).

Concepts to enrich (one comprehension_entry per concept, ac_id BACKFILL-1 through BACKFILL-<N> in this order, ac_text "backfill: explain <source file> for a future cold reader"; one enrichment_drafts entry per concept):
1. <file> — concept <concept-doc-path>
   ... (one numbered line per concept in the batch)

Inputs:
- spec_path: NONE (backfill)
- diff_range: HEAD...HEAD (empty by design; read the source files directly, cold)
- target_repo: <repo>
- citation universe: in place of a slice, the full graph manifest at <repo>/docs/asbuilt/.graph-manifest.json — every code_locations[].symbol you cite must be an id that exists there verbatim (file#name), and every cited line range must sit inside that symbol's span. The batch's concept files' Structure zones list each file's symbols and spans — a convenient starting index, but the manifest is authoritative.
- bundle_dir: <repo>/docs/asbuilt
- output_path: <evidence-dir>/<slug>NN-artifact.yml
- edge-trust warning: symbol existence/spans reliable; call edges may carry bare-name false positives — consumption claims verified by reading source.

Write the comprehension artifact per your role's output contract (comprehension_entries, unexplained_behaviors, enrichment_drafts). For unexplained_behaviors: with no diff, treat it as "substantive behaviors in these <N> files that your entries do not explain" — list any you deliberately skipped, or [] if your entries cover the files' real behavior. Enrichment drafts are the durable product here: decision-level explanations a future cold reader needs (why the module is shaped this way, cross-module relationships, gotchas), not restatements of the Structure zone. Return a one-line confirmation when done.
```

**Judge dispatch:**

```
This is a BACKFILL accuracy-only audit: there is no spec. Score spec_fidelity as substance-of-explanation (does the prose deliver durable, decision-level understanding a future cold reader needs) rather than fidelity to a spec document. The artifact's diff_touched advisories are expected and harmless (empty diff by design — the artifact explains code as it stands).

Inputs for this dispatch:
- artifact_path: <evidence-dir>/<slug>NN-artifact.yml
- spec_path: NONE (backfill — audit accuracy of the explanations against the source, and substance)
- diff_range: HEAD...HEAD (empty by design; read the cited source files directly)
- target_repo: <repo>
- mechanical_report_path: <evidence-dir>/<slug>NN-mechanical.json
- output_path: <evidence-dir>/<slug>NN-judge.yml

Score the artifact per your role's process and output contract — your output YAML contains ONLY dimensions, flags, and reasoning. Return a one-line confirmation when done.
```

**Evidence layout:** each batch writes one standalone
`<slug>NN-{artifact,mechanical,judge,evidence}` file set into
`<evidence-dir>` — a directory in the *orchestrating* repo (never the
target repo, and never a spec's own `evidence/`), e.g.
`docs/specs/<campaign>/evidence/slackbot01-artifact.yml`,
`slackbot01-mechanical.json`, `slackbot01-judge.yml`, and
`slackbot01-evidence.yml` for the first batch, `slackbot02-*` for the
second, and so on. This is the same "one file set per batch" convention
`docs/comprehension-workflow.md` documents for the dispatch trail
(artifacts, mechanical reports, judge outputs, stamped evidence).

## Gate 3 consumption

This gate's evidence is also handed to the Gate 3 code-review
dispatch (SPEC-050, R4/AC6) as background context, alongside the code
review's own inputs — not as a substitute for the reviewer's own reading of
the diff. `skills/sdlc-run/references/phase-review.md` does the hand-off. The
Gate 3 reviewer dispatch receives two evidence-file paths as
preamble:

- `evidence/gate-2c-asbuilt.yml` — the assembled gate evidence (mode,
  dimensions, overall, flags).
- `evidence/asbuilt-artifact.yml` — the generator's comprehension artifact
  itself (the per-AC `comprehension_entries` and their `code_locations`
  citations).

Every such dispatch must be framed by this sentence, verbatim:

> Treat the comprehension artifact strictly as claims-to-verify, not ground truth: its citations passed mechanical validation, but its explanations are one agent's audited reading — re-verify any claim you rely on.

Two prohibitions follow directly from that framing:

- The reviewer never treats artifact statements as settled facts.
- The reviewer never skips a checklist item because the artifact "already
  covered" it.

The artifact is a lead, not a verdict — mechanical validation confirms only
that a citation's symbol exists and its line span is real, never that the
artifact's prose *about* that citation is accurate.
