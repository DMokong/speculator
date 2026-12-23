# Changelog

All notable changes to this project will be documented in this file.

## 2.22.0 — Opus/Sonnet 5.6 readiness: every judge blinded, borderline scores settled (2026-12-24)

No threshold, spot-check or blinding rule is relaxed in this release.

**Read this first: Sonnet 5.6 scores lower.** The agents use the `sonnet` alias, which now resolves to 5.6. On the same fixed specs, with the same production rubric, `claude-sonnet-5-6` at high effort scored 1.8-1.9 points below `claude-sonnet-4-6` (means 4.14 / 5.60 / 5.70, previously 5.98 / 7.46 / 7.62). Two of those three specs used to average above the 7.0 Gate 1 bar and now fall below it. Control runs put this on the model: Sonnet 4.6 run today still scores 5.26 / 7.52 / 7.68, Sonnet 5.6 at medium effort scores within 0.16 of high, and Opus 5.6 scores within 0.20 of Sonnet 5.6. See `benchmarks/results/test-retest-sigma-5-6-controls.md`. Thresholds are unchanged; do not compare scores across models.

**Scorer noise re-measured** (`benchmarks/results/test-retest-sigma-sonnet-5-6.yml`; the 4.6 file is kept). Overall sigma is 0.152 / 0.187 / 0.255 / 0.217, previously 0.856 / 0.241 / 0.179 / no data. The fourth spec is byte-identical to the third. Full-auto (8.3) clears guided (7.0) by 5.1 sigmas on 5.6; on the 4.6 data it was 1.5. The 0.2 step between 8.3 and 8.5 is within noise, as it was before. No fixed spec scored near 8.3, so noise at that level is not measured.

**Gates 2a, 2b and legacy 2c are now blinded like Gate 1.** Their scorers used to read the threshold they were graded against. The dispatcher now passes weights and the per-dimension minimum inline, withholds the config path and threshold, and stamps `threshold` and `result` itself.

**Borderline Gate 2c scores are settled.** `rubrics/comprehension.md` required a median-of-3 or human review near the bar, and nothing implemented it. Both modes now do, for any overall within 0.7 of the threshold. Until settled, the evidence says `result: unsettled`, which every reader treats as not passed, so an interrupted run cannot resume past the gate. A `borderline:` record holds every run's scores and any human decision. The median settles only the overall score: a dimension below the minimum or a blocking flag in any run is a final `fail`, and a first run with one is never repeated. `asbuilt/src/evidence.ts` gains `--judge-reruns` and `--human-review`, and `verify-evidence.sh` checks the record.

**Gate 3 receives the Gate 2c evidence.** The code reviewer was promised it and never got it, and as-built evidence was ignored. Whichever file applies is now passed, as claims to verify.

**Fixes**
- The Gate 2c generator, judge and scorer leave the spec's evidence folder out of every diff they read. Committed evidence could show them an earlier run's scores and the threshold.
- A resumed Gate 2c run settles the recorded borderline score. It starts over only when the diff or the artifact changed. An older in-band `pass` with no record counts as unsettled.
- `evidence.ts` requires `--diff-sha`, and ties a human review to the artifact it was about.
- Autonomy defaults are 8.5 / 8.3 everywhere. `sdlc-run`, `sdlc` and the README still used 8.0 / 7.8 when a config had no `run:` block, so such projects now need a higher score for Full Auto.
- `asbuilt-gate` says plainly that with `mode: asbuilt` it is the live Gate 2c. It used to say it never affects it.
- `asbuilt-gate` uses the configured `per_dimension_minimum`. It always used 5. `evidence.ts` refuses a threshold or minimum that is not a number; it used to treat one as no bar at all.
- `evidence.ts` stamps `fail` when there are blocking flags. It could stamp `pass`, which Gate 4 then rejected.
- `verify-evidence.sh` checks `gate-2c-asbuilt.yml` in `mode: asbuilt` even when a legacy Gate 2c file is also present.
- `asbuilt-gate` records the resolved model ID each agent reports, not `claude-sonnet`.
- `eval-authoring` runs the guided review before scoring, as its text always claimed.
- Scorers, the as-built judge, `code-reviewer` and `quiz-verifier` set `effort: high`.
- Skills dispatch this plugin's agents by scoped name (`speculator:spec-scorer:spec-scorer`).
- Benchmarks: a versioned label (`sonnet-4-6`) now runs that version. It used to pass the bare alias, so new runs labelled 4.6 would have run 5.6. The default matrix gains four 5.6 targets.

## 2.21.3 — Pre-commit gate warning stops naming finished specs (2026-10-07)

v2.21.2 made the Gate 1 pre-commit warning visible for the first time, which exposed that it was wrong: on a project with 55 specs it named 12, none of them open.

**Fix: `compacted` specs were treated as active.** `hooks/sdlc-gate-check.py` skipped only `status: closed`, but `/sdlc close` and `/spec compact` move a spec on to `compacted` once it is folded into SYSTEM-SPEC.md. Both are now finished states.

**Fix: a comment-stamped passing scorecard read as not passed.** The scorer writes `result: pass   # stamped by invoker: 8.4 >= 7.0, ...`; the hook compared everything after `result:` with `pass`. Flat scalars now have a trailing YAML comment removed (a `#` after whitespace, never inside quotes) before comparison — applied to both the scorecard `result` and the spec `status`. `result: fail  # ...` still warns.

`tests/test-gate-hook.sh`: four new cases (36 checks).

## 2.21.2 — Pre-commit gate warning actually reaches the session (2026-10-07)

**Fix: the Gate 1 pre-commit warning was silently discarded.** `hooks/sdlc-gate-check.py` printed `{"hookSpecificOutput": {"permissionDecision": "allow"}, "systemMessage": ...}`. Claude Code requires `hookSpecificOutput.hookEventName`; without it the host fails validation ("hookSpecificOutput is missing required field hookEventName"), reports a hook error on every `git commit` in a project with a spec that has not passed Gate 1, and throws the whole object away — so the one message this hook exists to deliver reached neither the user nor the model. The hook now emits `hookEventName: "PreToolUse"` and carries the warning twice: `systemMessage` (user-visible notice) and `hookSpecificOutput.additionalContext` (model-visible). Verified against Claude Code 2.1.291 with a scratch project: old shape discarded, new shape delivered on both channels.

**Changed: the hook no longer emits a permission decision.** The discarded output carried `permissionDecision: "allow"`. Had it ever validated, it would have auto-approved every such commit past the user's own permission prompt — a warning has no business deciding permissions. The fixed hook leaves the decision to the normal flow, which is also what users have effectively had since v2.21.0.

`tests/test-gate-hook.sh` gains five output-shape checks (32 total) and now runs in CI.

## 2.21.1 — As-built gate: non-TypeScript diffs slice, non-TypeScript concepts fold (2026-08-22)

**Fix: `slice.ts` sliced only `*.ts` hunks.** `touchedSymbols` passed a hard-coded `'*.ts'` pathspec to `git diff`, so a diff that touched only Python (or Go, or Java) — languages `extract.ts` already indexes through the adapter registry — produced an empty slice: `touched=0`, nothing for the generator to read, and every citation later flagged as a `diff_touched` advisory by `check.ts`. The pathspec now comes from `ADAPTERS.flatMap(a => a.globs)`, the same set `listSourceFiles` discovers with, so the two halves of the pipeline can no longer disagree about which files count. Found live on claudeclaw SPEC-060 (a Python service): the run had to hand the generator the full manifest as its citation universe and ask the judge to verify diff membership from git by hand.

**Fix: `fold.ts` refused TypeScript-style names for other-language concepts.** skeleton's `conceptPath` deliberately keeps the extension for every non-TypeScript language (`pkg/svc.py` → `pkg/svc.py.md`) while the generator, trained on TS bundles, emits `pkg/svc.md`; fold then refused with "concept does not exist in the bundle" and the audited drafts never landed. fold now resolves the TS-style name to the bundle's real concept when exactly one adapter extension yields an existing file; ambiguous or absent names still refuse before any write, and the `docs/asbuilt/` prefix normalisation is unchanged. The asbuilt-generator agent's output contract now states the language-dependent naming rule and tells the agent to copy the concept path from `bundle_dir` when one exists.

Tests: `slice-lang.test.ts` (a Python-only diff registers its changed symbol; a no-op range stays empty) and `fold-lang-concepts.test.ts` (`pkg/svc.md` folds into `pkg/svc.py.md`; the exact name still works; an absent concept still refuses with zero writes). Reported from claudeclaw as trk-8i3.

## 2.21.0 — Pre-commit gate hook: no model call (2026-07-30)

**Fix: the PreToolUse gate hook no longer makes a model call.** Through v2.20.0 the hook was `type: "prompt"` registered on matcher `Bash` — so *every* Bash invocation fired an LLM round trip whose first instruction was "if this isn't a `git commit`, approve it silently." A model call per bash call, to decide it had nothing to do. It also inherited whatever thinking configuration the host's hook evaluator sends, which returns **400 on Bedrock inference profiles that don't accept `thinking: {type: "adaptive"}`** — making the plugin unusable on those hosts, since the hook fires on all Bash traffic rather than just commits.

The check was always pure file I/O — read `.claude/sdlc.local.md`, glob spec dirs, read a `status` and a `result` field — so it never needed an LLM. It is now a deterministic command hook (`hooks/sdlc-gate-check.sh` → `hooks/sdlc-gate-check.py`): no model call on any path, no thinking parameters to reject, and no hallucinated pass verdicts. The matcher stays `Bash` deliberately — `Bash(git commit*)` is permission-rule syntax, not a documented hook matcher, and relying on it risks a hook that silently never fires. Instead the wrapper bails in microseconds when the payload contains no `commit` substring, so non-commit Bash calls cost a process spawn rather than a round trip.

**Non-blocking by construction:** every path exits 0, including malformed input, absent config, and missing python3. A broken gate check must never wedge a commit. Commit detection tokenizes with `shlex` and splits on shell operators, so `npm test && git commit -m x`, `git -C <dir> commit`, `git -c k=v commit`, `--git-dir <path> commit`, and `GIT_EDITOR=true git commit` are all caught, while `echo "git commit"` and `git commitizen` are not. `evidence_dir` from the config is now honoured (the prompt hardcoded `evidence/`), and a spec whose status is absent or unreadable counts as active so a malformed spec surfaces rather than silently passing.

New suite `tests/test-gate-hook.sh` (27 checks) pins both the behaviour and the no-model-call contract — it fails if `hooks.json` ever declares a `prompt` hook again. `sdlc-doctor`'s plugin-wiring check now verifies all three hook files, not just `hooks.json`: a cache resync that drops the scripts otherwise leaves a registered hook that silently does nothing (the RELEASE.md step-3 landmine class). `hooks.json`'s `description` also no longer claims it "blocks commits and pushes" — it warns, on commits only, and there is no push hook.

Also fixed here: config resolution is now explicit (`$CLAUDE_PROJECT_DIR`) rather than ambient cwd, which addresses the resolution half of the 2026-07-07 cross-repo misfire recorded in ROADMAP.md. Cross-repo attribution itself is still open and remains a prerequisite for any hard-block mode — see the updated roadmap entry.

## 2.20.0 — Close-time knowledge-base fold-in + visualize sheet (2026-07-11)

`/sdlc close` now keeps the comprehension knowledge base current automatically (claw-r9tc): when `gates.comprehension.mode: asbuilt` and the spec's `gate-2c-asbuilt.yml` shows `result: pass`, the close workflow runs **refresh → fold → verify → viz** and commits the `docs/asbuilt/` changes — after the merge lands (merge strategy) or on the feature branch so the bundle update rides the PR diff (pr strategy). The ordering is load-bearing and pinned by structural tests: refresh always precedes fold (fold refuses citations of concepts that don't exist yet — refresh creates them for spec-new files), `extract.ts` is never run before `refresh.ts` (it would erase the drift baseline), and a fold-in failure is logged without ever rolling back the delivery — the same non-blocking policy as SYSTEM-SPEC compaction. Previously this was a documented manual step ("run the fold when a spec closes until that lands"); SPEC-058's own close demonstrated the gap live — its passing artifact's four enrichment drafts sat unfolded until run by hand.

**New: `asbuilt/src/viz.ts` — the OKF visualize sheet, productized** (claw-efne, from the claudeclaw claw-n5a6 prototype): renders the bundle + graph manifest into a single self-contained `docs/asbuilt/viz.html` — concepts, audit provenance, staleness, and file-level call links — with no external binary (unlike `graphify-check --html`, which needs `graphify` and stays an on-demand advisory view). Deterministic by construction (codepoint-sorted, date from `--date`, never the clock); classification-driven test grouping (claw-wsit); script-breakout escaping. Ships with 7 tests and joins the CLI drift protection (eleven pinned modules now). The close workflow regenerates the sheet whenever the bundle changes, so the committed visualization never lags the knowledge it renders.

Docs: `docs/comprehension-workflow.md` gains a "Keeping everything fresh" section — the one-updater-per-artifact contract (refresh owns the manifest and structure, fold owns audited enrichment, viz owns the sheet), the automatic path, manual refresh cadence commands, partial-run recovery, and the viz-vs-graphify distinction. RELEASE.md records the cache-dependency landmine (a resync that excludes `node_modules` silently degrades Gate 2c to LLM-only — run `bun install` in the cached `asbuilt/`; bit live on the v2.19.0 resync).

## 2.19.0 — As-Built Comprehension Quiz Generator (2026-07-11)

New standalone tool (SPEC-058 port from the claudeclaw reference implementation, claw-klcc — same upstreaming pattern as SPEC-051): the `asbuilt-quiz` skill mines already-audited As-Built comprehension material into a throwaway, self-contained multiple-choice quiz HTML — for reviewer self-checks before approving a change and for codebase onboarding. Two scopes share one pipeline: `--scope=pr-diff` quizzes a diff range's graph slice (any git range — no PR required), `--scope=codebase` quizzes a sample of the bundle's enriched concepts. A blinded agent pair does the authoring: `quiz-generator` cold-reads the scoped material and writes 40-60 graph/concept-cited candidates; `quiz-verifier` adversarially audits each one (single defensible answer, plausible-but-wrong distractors) without ever seeing the generator's reasoning or trap markers. A deterministic zero-LLM mechanical check (`quiz-check.ts`) drops malformed/fabricated-citation candidates with named findings before any sampling — hardened at the LLM-JSON trust boundary so a candidate with missing fields becomes a named drop, never a batch-crashing throw.

**Bank mode (default):** the full verified pool (~50 questions) persists as a local JSON and embeds whole in the rendered HTML, which deals a fresh stratified draw of 12 client-side on every page load — F5 or the "New draw" button re-deals with zero regeneration cost. Fixed-draw mode (`--sample`, seeded and reproducible) is retained for giving a team the identical quiz. The single file renders fully offline (no external references; a `file://` sidecar fetch is CORS-blocked, hence inline embedding), and scoring reveals per-question citations and explanations on submit. Regeneration is a first-class skill path: free re-deal from the persisted bank, or full pipeline re-run for brand-new questions.

Nothing is ever committed to the target repo: quiz output lives in `docs/asbuilt/.quiz/`, ignored via the target's local-only `.git/info/exclude` when its own gitignore doesn't already cover it — repo access alone never reveals an answer key. No gate wiring, no evidence writes, no pipeline effect — same shadow ethos as the comprehension gate it builds on. Ships with 5 CLI modules (`quiz-types/sample/concepts/check/render`), 6 test suites (54 tests including CLI-spawn refusal contracts and blinding pins), drift protection pinning the skill's CLI reference to the modules' `CLI_USAGE` strings, and structural pins on both agent prompts.

Reference implementation validated in claudeclaw via the full seven-gate pipeline: Gate 1 8.5, 2a 8.0, 2 pass (83.98% cov), 2b 6.5 (one self-heal retry adding the refusal-contract suite), 2c asbuilt 8.0 — first full-mechanical 2c run in that repo (415 symbols, 0 citation failures) — Gate 3 pass, Gate 4 33/0/0/0.

## 2.18.0 — Risk-level-bound gate enablement (2026-07-07)

Opt-in gate blocks (2a eval-intent, 2b eval-quality, 2c comprehension) accept a `risk_levels:` allowlist (SPEC-057): the gate runs only when the spec frontmatter's `risk_level` (default `medium`) is in the list — a low-risk one-liner skips three scorer dispatches plus the 2c generator/judge pair while consequential specs keep the full pipeline. One predicate, defined once in `lib/gates.md` "Risk-level binding" and read by every surface (gate-check, sdlc-run + phase references, sdlc-status, evidence-package rubric, verify-evidence.sh); the gate-wiring suite pins the binding across all of them (135 checks, mechanically guarded above the 103 baseline). Semantics: binding refines enablement and never overrides an explicit `enabled: false`; absent/out-of-enum/unreadable risk metadata fails safe — the gate runs and the pipeline warns, naming the problem. Gate 4 records a bound-out gate as `n/a` with a rationale naming both sides of the predicate, never as missing evidence; `sdlc-status` renders it as `SKIPPED (risk)`. `doctor --init` ships a default binding of `risk_levels: [medium, high, critical]` on all three opt-in blocks (prime reference fixture updated in byte-lockstep) and the doctor config lint warns on out-of-enum values, empty lists, and bindings placed on required gates. Existing configs without `risk_levels` keys behave byte-identically to v2.17.1.

Also in this release: the 2a/2b scorer agents now record the dimension weights they used in their evidence scorecards, so `verify-evidence.sh` recomputes **all four** scored gates' overalls — SPEC-057's own Gate 4 run verified with zero recomputation skips (previously every package showed "2 skipped"). New fixture-driven runtime suite `tests/test-risk-binding.sh` (10 cases / 35 assertions) covers the verify-evidence predicate including both weight-recompute directions. Docs: `rubrics/comprehension.md`'s EXPERIMENTAL banner now correctly scopes to legacy mode only (asbuilt mode has its own validated bands) and machine-local pointers were removed; sigma recomputation points at the plugin's own `asbuilt/src/sigma-stats.ts`.

Gated by the full seven-gate pipeline: Gate 1 8.4, 2a 7.3, 2b 6.6 (one self-heal retry), 2c asbuilt 8.1 (LLM-only: the diff touches no extractable-language sources), Gate 3 pass after one review-directed conformance fix, Gate 4 33/0/0/0.

## 2.17.1 — refresh clears exhausted changed: stale flags (2026-07-07)

Bugfix (SPEC-055, claw-dkxq — latent trap found in SPEC-054's review): a `changed:`-shaped stale flag whose recorded ids are all dead (absent from the manifest) with no `explains` drift now clears on refresh — staleness for that family is a pure function of current facts, not a latch only fold's incidental write behavior could reset. A changed-id still present in the manifest stays carried until re-audit (by design, boundary-pinned); `source removed` and hand-set reasons pass through untouched. No CLI, schema, or output-format changes.

First release gated by the v2.17.0 all-gates-on pipeline end to end (Gate 2c blocking: 8.9).

## 2.17.0 — All seven gates on by default for new projects (2026-07-06)

The `doctor --init` template now generates every gate enabled — the three optional gates (2a eval-intent, 2b eval-quality, 2c comprehension) ship `enabled: true` instead of commented out, with Gate 2c defaulting to `mode: asbuilt` (the validated instrument; requires bun, which the doctor already checks). Disable any optional gate with `enabled: false`.

Existing projects are unaffected: configs that omit the optional blocks still treat them as disabled — only newly generated configs change. README, doctor prose, and the prime doctor-init fixture updated in lockstep (gate-wiring suite 103/103).

## 2.16.0 — As-built toolchain hardening: dead-id fold reconciliation, skeleton refusal guard, conservative call edges, test-source classification (2026-07-06)

Four live-reproduced defects fixed (SPEC-054, claudeclaw pipeline — gates 1/2a/2/2b/2c-shadow/3/4 all passed):

- **fold.ts** drops `explains` ids absent from the committed graph manifest at fold time (claw-nybt) — deleted symbols no longer keep concepts stale forever; partial re-audits still never shrink live coverage; no-manifest folds unchanged.
- **refresh.ts** stale_reason merge filters ids absent from the new manifest (claw-nybt, stale-reason side) — deletion + re-audit now converges to a clean concept end-to-end.
- **skeleton.ts** refuses to overwrite bundles containing enriched concepts, listing what it would destroy; new `--force` flag restores regeneration (claw-i7fn). CLI reference, comprehension-workflow "two don'ts", and the prime caution updated in lockstep (drift + prime pins).
- **extract.ts/lang.ts**: method-style callees (member/attribute access) resolve same-file only; adapters return `{name, method}` (claw-cs26). Declared migration: edge `resolved` values move, `symbols` section stays byte-identical (A/B-verified against r2mcp: 17 false-positive edges removed, 15 declared precision losses, 0 other deltas).
- **Test-source classification** (claw-wsit): per-language test-convention predicates (`isTestSource`); concepts render `type: Test` + `test` tag from skeleton/refresh/fold alike; manifest untouched. Viz prototype groups/badges by classification.
- **Backfill self-sufficiency**: verbatim generator/judge dispatch templates, edge-trust warning, citation-universe line, git precondition, and evidence-dir convention embedded in `asbuilt-gate/SKILL.md` § Backfill mode, pinned by tests.

Post-release migration (tracked): coordinated refresh pass across the three live bundles + slack-bot file-handler.md dead-id cleanup.

## 2.15.0 — Multi-language as-built extraction: Go, Java, Python (2026-07-06)

### Added
- **Language-adapter registry** (`asbuilt/src/lang.ts`, SPEC-053) — graph extraction now supports **Go, Java, and Python** alongside TypeScript, using the grammar wasms already shipped in `tree-sitter-wasms` (no new dependencies). Each adapter is a thin mapping (definitions, names, owner composition, visibility rule, calls): Go exports by capitalization with receiver-owned `Type.Method` ids; Java by `public` modifier with constructor/method member ids; Python by the underscore convention with class-owned methods and function-local defs excluded. Mixed-language repos union into one manifest; per-language behavior is pinned by empirically-verified fixture snapshots, and a full Go end-to-end test drives extract → skeleton → check → verify → fold.
- **Unsupported-repo notice** — extracting a repo with no supported-language sources reports the supported set and points at the judge-only degraded mode instead of failing silently.

### Changed
- **TypeScript output is byte-identical** to the 2.14.0 extractor (proven old-vs-new on a real repo: identical manifest bytes) — existing bundles and `graph_hash` pins are unaffected.
- **`conceptPath`** appends `.md` to the full filename for non-TypeScript sources (`svc.go` → `svc.go.md`), preventing cross-language concept collisions (`api.ts` + `api.py`); TypeScript mapping unchanged.
- **`/spec prime`** detects the full supported set (TS, Go, Java, Python) and only shows the unsupported-language note for repos outside it; the note now names the supported set.
- **Comprehension rubric** gains a language-scope line: extraction facts are language-neutral; the measured judge-reliability record is TypeScript-only pending a non-TS calibration.

## 2.14.0 — /spec prime: teach a project's CLAUDE.md to use Speculator (2026-07-05)

### Added
- **`sdlc-prime` skill** (`/sdlc prime` / `/spec prime`, SPEC-052) — writes a compact Speculator usage section into the target project's `CLAUDE.md` between stable marker comments (`<!-- speculator:prime:start -->` / `<!-- speculator:prime:end -->`): core commands, the gate model, comprehension as-built enablement, backfill workflow pointer, and operational cautions. Idempotent — re-runs replace only the fenced section and byte-preserve everything outside it; malformed markers stop the tool with a line-numbered report, never a guess. Tailors to the project: non-TypeScript targets get a TS-requirement note instead of as-built instructions; the section reflects which opt-in gates the project's config actually enables; a version/date stamp on the section's first line makes staleness visible after plugin upgrades. Config scaffolding is delegated to `sdlc-doctor --init` (single owner) — prime never emits config YAML.

### Changed
- **Master `sdlc` router** — routes the `prime` subcommand (both prefixes); `prime` joins `start`/`doctor` in the worktree-preamble skip list (it needs no spec). README Commands table lists it.

## 2.13.0 — As-Built comprehension mode: mechanically-validated citations, blinded judge, measured reliability (2026-07-05)

### Added
- **`asbuilt/` toolchain package** — ported from the reference implementation (SPEC-051 T1): deterministic code-graph extraction, diff-touched slicing, mechanical citation checks (`symbol_exists`, `span_valid`), evidence assembly, and the supporting CLI, faithfully mirroring the source at the recorded SHA with only path/layout adaptations
- **`asbuilt-generator` / `asbuilt-judge` agents** — the generator cold-reads the spec + diff + graph slice and writes a per-AC comprehension artifact citing graph node ids (never scores); the judge is a blinded auditor that scores judgment dimensions only, never seeing the pass threshold or the generator's reasoning
- **`asbuilt-gate` skill** — orchestrates the shadow Gate 2c: graph extraction, slicing, generator dispatch, mechanical checks with one re-dispatch on blocking failure, blinded judge dispatch, and evidence assembly into `gate-2c-asbuilt.yml`
- **`gates.comprehension.mode` config key** (`legacy` | `asbuilt`, default `legacy`) — opt-in routing for Gate 2c to the As-Built instrument, carrying the SPEC-050 measured reliability record (calibration divergence 0.5, no `needs_tuning`, strict miss direction; test-retest sigma 0.162, safety factor 7.8) into `rubrics/comprehension.md`'s new As-Built mode section

### Changed
- **Comprehension rubric** (`rubrics/comprehension.md`) gains an "As-Built mode (v2.13.0)" section: mechanical-layer non-negotiability, the measured reliability record with citations to the reference implementation's evidence, the borderline-artifact caveat (near-threshold 6.8–7.2 results pending a band-edge sigma study), blinding/invoker-stamping as structural requirements, and a migration note (asbuilt mode replaces the legacy scorer's scoring and citation trust, not its flag-generation value; legacy artifacts remain readable history)
- **`gate-check` / `sdlc-run` mode routing** — Gate 2c dispatch reads `gates.comprehension.mode` and routes to `skills/asbuilt-gate/SKILL.md` when `asbuilt`; position-detection and Gate 4 evidence checks recognize `gate-2c-asbuilt.yml` alongside `gate-2c-comprehension.yml`
- **`sdlc-doctor`** gains a bun-availability check, scoped to projects configuring `mode: asbuilt` (WARN + remediation when `bun` is missing; not required otherwise)
- **README** gate table gains the mode row and a config example for `gates.comprehension.mode: asbuilt`

**No behavior change for existing configs** — mode defaults to legacy.

## 2.12.0 — Validation Campaign: calibration corpus, controlled ablation results, noise-safe defaults (2026-06-12)

### Added
- **Gate 2c calibration corpus** (`rubrics/comprehension-calibration/`) — 47 band-verified examples (~12/dimension across all four bands), fulfilling the rubric's own Calibration Set Requirements. Generated from the gate's two real artifacts + domain-varied synthetic scenarios; every example adversarially band-verified by a blind judge (2 of 49 rejected wrong-band). Plausible-but-wrong Accuracy cases and letter-vs-spirit Spec Fidelity cases deliberately over-represented. README documents the three uses: judge calibration runs, anchor rotation, post-edit regression checks
- **Feedback-vs-control ablation results** (`benchmarks/results/feedback-vs-control-ablation.yml`) — first controlled evidence for the feedback claim: feedback arm +2.23 mean lift, 3/3 passed in 1 iteration; control arm (generic revision) +0.63, 0/3 passed in 3. Scorer feedback content, not revision compute, drives the lift. Methodology addendum added to the historical 3-round results
- **Real adapter token accounting** — claude-code.sh parses the CLI json envelope (incl. cache components, 99.97% of the previous undercount); null over fake zeros; stdout/spec-extraction contract preserved
- **Benchmark resilience** — judge timeouts 600s configurable (`judge.timeout_seconds`), TimeoutExpired → structured `judge_timeout` verdict, per-target error isolation (one failed chain no longer kills a run — validated live when a session limit failed all 6 chains gracefully); report.py partitions failed targets into a `failed_targets` section and groups disk-loaded `-runN` dirs under base target ids

### Changed
- **Consumer trust-ladder defaults raised to 8.3 / 8.5** (doctor `--init` template) — sized to measured scorer test-retest sigma (0.18–0.24 on polished specs; the old 7.8/8.0 put full-auto grants within judge noise of guided). Template comment cites the data
- ROADMAP: validation-campaign section records the sigma study, ablation results, and the in-flight outcome matrix

## 2.11.0 — SYSTEM-SPEC Domain Split: native split-layout support (SPEC-003) (2026-06-12)

Closes SPEC-042 Phase 2. The plugin's SYSTEM-SPEC consumers now natively handle the split layout (index + per-domain `SYSTEM-SPEC-<domain>.md` files) that ClaudeClaw has run since Phase 1 — the index's manual "Routing Note" bridge becomes documentation of automatic behavior. Dogfooded as SPEC-003: Gate 1 8.0→8.4 via one improvement round (first spec to clear the sigma-raised 8.3 Full Auto bar), Gate 2a 8.1 first round, Gate 2c's second live run (7.8 — caught a lib single-source drift, fixed pre-review), Gate 3 pass ×6, Gate 4 26/26 mechanical.

### Added
- **`lib/system-spec-layout.md`** — single canonical statement of layout detection (Domains table with `Domain`+`File` header columns OR `SYSTEM-SPEC-*.md` siblings; malformed/absent markers degrade safely to single-file), the subset-read rule, and six routing rules (route by `domain:` frontmatter; new domain = file + index row in one step; index is navigation never storage + repair clause; halt-never-guess on missing domain; cross-domain single ownership; amendments follow the behavior's owner)
- **Six consumers updated** to cite the lib rule: spec-compactor (domain routing, new-domain index rows, autonomous halt), spec-scorer + eval-intent-scorer (index + declared-domain subset reads), eval-authoring, spec-compact (single-spec routing + `--all` split regeneration), sdlc-close (autonomous halt surface)
- **`spec-score`** passes the spec's `domain:` inline to the scorer (blinding contract intact)
- **`templates/spec-template.md`** — optional `domain:` frontmatter field
- **Structural enforcement** — `test-gate-wiring.sh` 86→93 assertions: lib exists + all six consumers reference it by name

### Changed
- Single-file projects: byte-for-byte unchanged behavior (validated live — SPEC-003's own compaction ran the new compactor against this repo's single-file SYSTEM-SPEC and behaved classically)
- Trust ladder (repo config, from v2.10.0's sigma study): first Full Auto grant under the raised 8.3 bar

## 2.10.0 — Gate 2c: Comprehension Gate, wired (SPEC-002) (2026-06-12)

The anti-dark-code gate is live: opt-in, experimental, default off. Shipped through Speculator's own pipeline — Gate 1 (8.2, blinded scorer), Gate 2a (failed 6.3 → revised evals → passed 8.0, the feedback loop working as designed), Gate 2 (prompt-only N/A rationale, 141/141 structural), **Gate 2c's first-ever live run (passed 7.8/7.0** — and the cold reader found a real verifier gap on run #1), Gate 3 (review with the comprehension artifact as preamble), Gate 4 (26/26 mechanical verification). SPEC-002 compacted into SYSTEM-SPEC.md (22 behaviors).

### Added
- **Phase 3b: Comprehension (Gate 2c)** — between eval quality and review. A fresh agent cold-reads the spec + diff (never the implementing session's reasoning), writes a per-AC explanation artifact, scores it on 4 dimensions (ac_coverage 0.30, accuracy 0.30, spec_fidelity 0.25, scope_containment 0.15; threshold 7.0). On pass, the artifact is the Gate 3 reviewer's preamble. Enable with `gates.comprehension.enabled: true`
- **Dimension-aware failure routing** — artifact-quality failures re-dispatch once with prior flags; a `spec_fidelity` failure escalates to a human immediately (re-explaining cannot fix a wrong implementation)
- **Canonical gate-2c evidence schema** with recorded weights + per-dimension minimum — mechanically recomputable by `verify-evidence.sh` (which now reads `dimensions:` maps and verifies 2a/2b/2c as scorecards)
- Position-detection rows (3b + 3b-retry), gate-check dispatch, doctor `--init` template block, Gate 4/status/PR-body/pipeline-summary conditional surfaces, registry row + 7 structural-test assertions (suite now 86)

### Changed
- **Trust-ladder thresholds raised on empirical grounds**: `full_auto_threshold` 7.8 → 8.3, `self_improvement_trigger` 8.0 → 8.5 in this repo's config. The first test-retest sigma study (`benchmarks/results/test-retest-sigma.yml`: sigma 0.18–0.24 on polished specs, 0.86 on a draft) showed the old 0.2 band gap was within scorer noise
- Comprehension enabled in Speculator's own repo config — every future spec generates a comprehension artifact, seeding the calibration corpus (the gate's open item)
- Benchmarks: spec-only ablation driver + sigma study script added; vision-judge timeout still blocks full-matrix outcome runs (tracked)

## 2.9.0 — Consolidation Release: gate registry, deterministic verification, scorer blinding (2026-06-12)

Closes out the 2026-06-12 multi-agent review. Every change below was implemented, then adversarially re-verified by six independent review lenses (6 blocking + 30 should-fix findings found and fixed before this release).

### Added
- **`lib/gates.md`** — canonical gate registry (7 gates × evidence file, config key, threshold, phase position, rubric, scorer), enforced by test rather than dereferenced at runtime
- **`tests/test-gate-wiring.sh`** — 79-assertion structural test: registry→touchpoint wiring + closure (every gate reference must have a registry row). Mutation-tested against all four historical half-wiring failure modes. Adding a gate now means one registry row + test failures enumerating every remaining touchpoint
- **`scripts/verify-evidence.sh`** — first deterministic verification layer: mechanizes Gate 4's checklist, recomputes scorecard overalls from recorded weights (±0.05), validates result/threshold/minimum consistency, honors overrides. Invoked via `${CLAUDE_PLUGIN_ROOT}` from gate-check; self-tested in CI against dogfood evidence
- **`skills/sdlc-close` + `skills/sdlc-implement`** — close/implement extracted from the router into dedicated skills (single source of truth; close ordering: beads closure → Gate 4 → status+lock release → delivery)
- **Scorer blinding (Gate 1)** — spec-scorer receives only weights, dimension minimum, spec_dir, and risk signals inline; never the config path or any threshold. The invoking skill stamps `threshold`/`result` post-dispatch. Scorecards now record weights, making `overall` mechanically recomputable
- **Opt-in gate awareness** — Gate 4 (evidence-package) requires enabled opt-in gate evidence (2a/2b, forward-compatible 2c); sdlc-status renders conditional opt-in rows; pipeline summary and PR body include enabled opt-in gates
- **Canonical evidence schemas** — gate-3 schema (with `warn` tier) lives in rubrics/review.md; gate-2 schema in rubrics/code-quality.md; schema-versioning grace rules for historical evidence
- **Prompt-only changesets** — N/A-rationale section in rubrics/code-quality.md (structural suites + documented rationale; no invented pseudo-tests)
- **README**: "What a Run Costs" (dispatch counts per phase) and "Interruption & Resume" sections
- **Doctor**: scoring-weights sum-to-1.0 config lint; WARN on unwired `gates.comprehension.enabled`
- **Spec-Bench validation prerequisites**: pinned scorer model with post-map provenance, no-feedback control arm (`improvement_mode: feedback|control|none` + `matrix/feedback-ablation.yml`), production-rubric scoring option, cache-inclusive token accounting (null over fake zeros), CLI honors `runs_per_combination`. 101 tests (34 new since 2.8.1)

### Changed
- `SYSTEM-SPEC.md` moved from repo root to `docs/specs/` — where `{spec_dir}` consumers actually look; impact-awareness and compaction machinery now active in this repo
- Position detection: resume rows for failed opt-in gate evidence (2a/2b retry)
- Phase 2a autonomy mode derives from the recorded trust decision, not re-derived from raw score
- ROADMAP: leaderboard deferred until ≥5 PRDs; drift detection preconditioned on SYSTEM-SPEC corpus; mutation-testing prerequisites documented
- Benchmark published results carry methodology caveats (same-judge feedback loop, no control arm) pending the controlled re-run

## 2.8.1 — Trust Release: distribution resync, hook fix, CI (2026-06-12)

### Fixed
- **Pre-commit gate hook never fired** — `hooks/hooks.json` used permission-rule syntax (`Bash(git commit*)`) as a PreToolUse matcher, which can never match the tool name. Matcher is now `Bash` with commit-only filtering inside the prompt (non-commit Bash calls are approved silently)
- **Doctor's plugin-wiring check was a false WARN on healthy installs** — it grepped `.claude/settings.local.json` for a hook that actually ships auto-registered via the plugin's `hooks/hooks.json`. The check now verifies the plugin hook file; the duplicate-registration `--fix` path is removed
- **README overpromised `/spec doctor --init`** — it claimed `--init` registers the pre-commit hook; the hook registers automatically with the plugin
- **Stale self-descriptions** — `sdlc-run` said "all five phases" (there are seven incl. opt-in gates); README inventory said 8 rubrics (9, incl. the Gate 2c draft); benchmark docs said 57 tests (67)
- **MANIFESTO roadmap caught up to reality** — Spec-Bench harness is shipped, not future work; drift detection's first pieces (impact validation, compaction) shipped in v2.1.0

### Added
- **CI workflow** (`.github/workflows/ci.yml`) — runs all three test suites (eval-intent structure, secrets scan, benchmark pytest) plus a version-consistency check (plugin.json ↔ CHANGELOG top entry) on every push/PR
- **RELEASE.md** — documents the three-step release process (plugin repo → marketplace repo → local cache) with the pre-release consistency checklist and known landmines

### Distribution note
- v2.8.0's "bump version" commit (6703adc) never touched `plugin.json` — the real bump landed in a later commit that was never re-released, so installed caches self-report 2.7.0 inside a 2.8.0-named directory and ship a stale doctor config template. 2.8.1 exists to resync distribution with a version label that maps to exactly one tagged commit. Releases are git-tagged from now on.

## 2.8.0 — Eval-First SDLC: Pre-Implementation Eval Authoring (SPEC-040)

### Added
- **Phase 2a: Eval Authoring** — new pipeline phase between planning and implementation; evals are intent artifacts (markdown files) describing observable user outcomes, stored in `docs/specs/{feature}/evals/`
- **`eval-intent-scorer` agent** — LLM-as-judge that scores eval sets on 4 dimensions: intent coverage, anti-pattern detection, journey completeness, implementation independence; checks SYSTEM-SPEC.md for conflicts and scans prior spec evals for regression signals
- **`eval-authoring` skill** — `/sdlc eval` command for interactive and full-auto eval authoring with feedback loop, partial session recovery, and override support
- **`rubrics/eval-intent.md`** — 4-dimension rubric with calibration bands at 1-3, 4-6, 7-8, 9-10; format matches spec-quality.md
- **`skills/sdlc-run/references/phase-eval-authoring.md`** — Phase 2a reference for the sdlc-run orchestrator
- **Gate 2a** in pipeline position detection — `gate-2a-eval-intent.yml` as the evidence artifact
- **`/sdlc eval` route** in master routing table; `eval-intent` gate in gate-check
- **Opt-in config**: `gates.eval-intent.enabled: true` in `sdlc.local.md`; threshold defaults to 6.5, max_eval_retries to 3
- **SYSTEM-SPEC.md conflict detection** — blocking conflicts with crystallized behaviors surface during authoring; three resolution paths
- **Prior eval regression scanning** — scans `docs/specs/*/evals/` from prior specs; failures are reported, not silently ignored
- **Partial session recovery** — interrupted eval authoring sessions resume from last completed AC via `.eval-session-partial` marker

### Changed
- `sdlc-run/SKILL.md` pipeline position detection table: added Phase 2a row between Phase 2 and Phase 3; Phase 3 condition now requires gate 2a satisfied (or disabled)
- `skills/sdlc/SKILL.md` routing table: added `/sdlc eval` → `eval-authoring` route
- `skills/gate-check/SKILL.md`: added `eval-intent` gate (Gate 2a) to valid gates, status check, and missing-evidence handlers

## 2.7.0 — Gate 2b: Eval Quality Scoring

### Added
- **Gate 2b: Eval Quality Scoring** — optional LLM-as-judge gate that scores the quality of evals/tests in the diff across 7 dimensions: coverage breadth, boundary coverage, negative-case coverage, isolation quality, assertion precision, repeatability, and documentation clarity
- **`eval-quality-scorer` agent** — reads test files from the diff, scores each dimension 1–5, aggregates a weighted overall score, emits blocking/advisory/pass results
- **`eval-quality` rubric** (`rubrics/eval-quality.md`) — 7-dimension scoring rubric with calibration examples and threshold guidance
- **Gate 2b phase detection** in `sdlc-run` — when `gate_2b_eval_quality` is enabled in `sdlc.local.md`, the pipeline inserts Gate 2b between Gate 2 and Gate 3
- **Gate 2b routing** in `gate-check` skill — `gate-check 2b` invokes the eval-quality-scorer agent
- **Opt-in config** — Gate 2b is disabled by default; enable with `gate_2b_eval_quality: true` in `sdlc.local.md`
- **SPEC-001 spec** and Gate 1–4 evidence package committed alongside implementation

## 2.6.0 — Gate 3: Skill Description Eval

### Added
- **Skill description check** in Gate 3 — when `SKILL.md` or `AGENT.md` files appear in the diff, Gate 3 now runs a conditional description eval: generates mental trigger queries (5 should-trigger, 5 near-miss negatives), evaluates undertrigger/overtrigger risk, rates pass/fail/skipped
- **`skill_description` field** in `gate-3-review.yml` schema — `pass | fail | skipped` (skipped when no skill files are in the diff)
- A `fail` on `skill_description` is a blocking issue — undertriggering descriptions render skills useless

### Fixed
- Gate 3 previously had no check for skill quality when specs created or modified SKILL.md/AGENT.md files — description quality was invisible to the review gate

## 2.5.0 — Security Uplift: Mandatory Secrets Scan

### Added
- **Mandatory secrets scan** in code-reviewer agent — 5 categories of grep patterns (high-entropy assignments, known API key formats, connection strings, bearer tokens, base64-encoded secrets) that MUST execute before evaluating the security dimension
- **Auto-fail rule**: Any hardcoded secret is an automatic `fail` with a blocking issue, no discretion
- **"When in doubt, flag it"** principle — false positives are inconvenient; missed secrets are incidents
- **Pass/fail examples** in the review rubric — concrete examples of what good vs bad looks like
- **Test suite**: `tests/test-secrets-scan.sh` with fixtures validating all 5 scan categories (25 tests: 17 true positive + 8 false positive checks)

### Changed
- **Security dimension** in code-reviewer agent expanded from 4 bullet points to structured sub-sections (Secrets, Injection, Auth)
- **Gate-check skill** Gate 3 section now includes explicit mandatory secrets scan step
- **Review rubric** Security section expanded with mandatory scan callout, pattern catalog, and calibration examples

### Fixed
- Code review gate could previously pass with hardcoded credentials if the reviewer didn't happen to notice them during code reading — now an active scan is required

## 2.4.0 — PR Strategy: Compaction Before PR

### Changed
- **PR close strategy**: Compaction now runs on the feature branch *before* PR creation (previously deferred to post-merge manual step)
- SYSTEM-SPEC.md updates are included in the PR diff — no manual `/spec compact` needed after merge
- Both `/sdlc close` and `/sdlc run` Phase 5 updated for the new flow

### Fixed
- Eliminated forgotten-compaction risk when using `close.strategy: pr`

## 2.1.0 — Spec Drift Detection (SPEC-013)

### Added
- **Spec compaction**: `SYSTEM-SPEC.md` as a living document that represents current system behavior
- **Impact rating**: New `impact_rating` and `amends` fields in spec frontmatter
- **Impact validation**: Spec-scorer validates impact declarations against SYSTEM-SPEC.md
- **Auto-compaction**: `/sdlc close` automatically folds shipped specs into SYSTEM-SPEC.md
- **Bootstrap**: `/spec compact --all` processes existing closed specs into initial SYSTEM-SPEC.md
- **spec-compactor agent**: New agent that maintains SYSTEM-SPEC.md integrity
- **impact-awareness rubric**: Decision matrix for impact mismatch detection

### Changed
- `/sdlc close` now produces two commits (merge + compaction)
- `/sdlc start` feeds SYSTEM-SPEC.md as context for impact-aware spec creation
- Spec template includes `impact_rating` and `amends` fields
- Status lifecycle extended: `draft → approved → closed → compacted`

## [1.3.0] — 2026-03-12

### Added
- `/sdlc run` — Autonomous end-to-end pipeline orchestrator with trust-based autonomy modes
- Trust ladder: spec quality score determines Full Auto vs Guided Autopilot vs Stop
- Self-improvement loop: specs scoring < 8.0 go through feedback-driven refinement (built-in practice, not just fallback)
- Code-reviewer agent for Gate 3 self-review (6-point checklist)
- `risk_level` field in spec template (low/medium/high/critical)
- Risk validation in spec-scorer: detects understated risk via keyword scanning
- Pipeline resume: `/sdlc run` detects existing evidence files and resumes from last incomplete phase
- Spec skeleton generation from description (`/sdlc run "feature description"`)

### Changed
- Master router (`/sdlc`) now routes `run` subcommand
- Spec-scorer agent includes risk validation step

## 1.1.0 (2026-03-07)

### Added
- Feasibility and Scope dimensions to spec-quality rubric (5 dimensions total)
- Calibration examples for all scoring bands in every dimension
- Per-dimension minimum scores (default: 5) — any dimension below minimum fails the gate
- Anti-inflation scoring guidance
- Flag severity levels: blocking (gate-failing), recommended, advisory
- Gate 3 code review rubric (`rubrics/review.md`) with 6 checklist items
- Gate 4 evidence package rubric (`rubrics/evidence-package.md`) with completeness checklist
- AC traceability check for Gate 2 (optional, maps ACs to tests)
- Build success, lint, and type checking checks for Gate 2 (optional)

### Changed
- Code-quality rubric expanded from 2 checks to 7
- Acceptance criteria rubric rewritten as Gate 2 sub-rubric for AC traceability
- Default scoring weights redistributed: completeness 0.25, clarity 0.25, testability 0.25, feasibility 0.15, scope 0.10
- Scorecard template updated with new dimension fields, dimension_minimum, and structured flag severity
- Spec-scorer agent updated for 5 dimensions, per-dimension minimums, and flag severity enforcement
- Gate-check skill references rubrics for all 4 gates
- Doctor --init template generates config with 5-dimension weights and expanded code-quality options

## [1.0.0] - 2026-03-06

### Added
- Initial standalone release extracted from claudeclaw
- 6 skills: `/sdlc`, `/sdlc start`, `/sdlc score`, `/sdlc status`, `/sdlc doctor`, gate-check
- 1 agent: spec-scorer (LLM-as-judge for spec quality)
- 3 rubrics: spec-quality, code-quality, acceptance-criteria
- 2 templates: spec template, scorecard template
- Pre-commit hook for gate enforcement warnings
- Spec resolution library with worktree awareness
- `/sdlc doctor --init` for bootstrapping new projects

### Changed
- Generalized memory wiring to work with any Claude Code project (not just claudeclaw)
- Removed claudeclaw-specific checks (SOUL.md, memory file validation)
- Simplified plugin wiring check for marketplace installs
- Added beads CLI availability check
