#!/usr/bin/env bash
# tests/test-borderline-evidence.sh — Gate 2c borderline scores in verify-evidence.sh.
#
# A Gate 2c overall within 0.7 of the threshold needs a median-of-3 or a human
# review. These cases check that the verifier fails safe on every state of the
# `borderline:` record. Requires python3 + PyYAML, and bun for the end-to-end case.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERIFY="$ROOT/scripts/verify-evidence.sh"
PASSED=0
FAILED=0
TMPROOT="$(mktemp -d)"
trap 'rm -rf "$TMPROOT"' EXIT
N=0

# new_spec <mode> — fresh fixture project; sets D and EV.
new_spec() {
  N=$((N+1)); D="$TMPROOT/p$N"; EV="$D/docs/specs/fx/evidence"
  mkdir -p "$D/.claude" "$EV"
  printf -- '---\nspec_dir: docs/specs\ngates:\n  comprehension:\n    enabled: true\n    mode: %s\n---\n' "$1" > "$D/.claude/sdlc.local.md"
  printf -- '---\nid: SPEC-FX\n---\n' > "$D/docs/specs/fx/spec.md"
  printf 'result: pass\n' | tee "$EV/gate-1-scorecard.yml" > "$EV/gate-3-review.yml"
  printf 'result: pass\nchecks:\n  tests_pass:\n    command: "run"\n' > "$EV/gate-2-quality.yml"
}

# card <overall> <coverage/accuracy/fidelity/scope> <result> — a 2c evidence body.
card() {
  IFS=/ read -r a b c d <<< "$2"
  printf 'weights: {ac_coverage: 0.3, accuracy: 0.3, spec_fidelity: 0.25, scope_containment: 0.15}\n'
  printf 'dimensions: {ac_coverage: %s, accuracy: %s, spec_fidelity: %s, scope_containment: %s}\n' "$a" "$b" "$c" "$d"
  printf 'overall: %s\nthreshold: 7.0\nper_dimension_minimum: 5\nresult: %s\n' "$1" "$3"
}
run() { # <n> <overall> <dims>
  IFS=/ read -r a b c d <<< "$3"
  printf '    - {run: %s, overall: %s, dimensions: {ac_coverage: %s, accuracy: %s, spec_fidelity: %s, scope_containment: %s}}\n' "$1" "$2" "$a" "$b" "$c" "$d"
}
human() { printf '  human_review: {reviewer: R, decision: %s, reason: %s}\n' "$1" "$2"; }

# expect <desc> <exit> <pattern> [--strict]
expect() {
  local desc="$1" want="$2" pattern="$3"; shift 3
  local out rc
  out="$( (cd "$D" && bash "$VERIFY" "$@" docs/specs/fx) 2>&1 )"; rc=$?
  if [ "$rc" -eq "$want" ] && printf '%s\n' "$out" | grep -qE -- "$pattern"; then
    PASSED=$((PASSED+1)); printf '  PASS: %s\n' "$desc"
  else
    FAILED=$((FAILED+1)); printf '  FAIL: %s (exit %s, wanted %s and /%s/)\n' "$desc" "$rc" "$want" "$pattern"
    printf '%s\n' "$out" | sed 's/^/    | /'
  fi
}

for mode in legacy asbuilt; do
  file=gate-2c-comprehension.yml; [ "$mode" = asbuilt ] && file=gate-2c-asbuilt.yml
  echo "=== mode: $mode ==="

  new_spec $mode; card 9.0 9/9/9/9 pass > "$EV/$file"
  expect "clear pass needs no record" 0 "all checks passed"

  new_spec $mode; { card 7.5 8/7/7/8 unsettled; printf 'borderline:\n  state: unsettled\n  runs:\n'; run 1 7.5 8/7/7/8; } > "$EV/$file"
  expect "unsettled fails" 1 "result is 'unsettled'"
  printf 'override: {overridden: true, justification: "ship it"}\n' >> "$EV/$file"
  expect "an override does not settle it" 1 "result is 'unsettled'"

  new_spec $mode; { card 7.5 8/7/7/8 pass; printf 'borderline:\n  state: unsettled\n  runs:\n'; run 1 7.5 8/7/7/8; } > "$EV/$file"
  expect "pass over an unsettled record fails" 1 "borderline state is 'unsettled'"

  new_spec $mode; card 7.5 8/7/7/8 pass > "$EV/$file"
  expect "borderline pass with no record fails" 1 "no borderline record"
  expect "the message says how to fix it" 1 "Run /sdlc gate comprehension"
  for key in pipeline_result result; do
    printf '%s: pass\n' "$key" > "$EV/gate-4-summary.yml"
    expect "same in a closed spec ($key: pass) warns" 0 "WARN .*no borderline record"
    expect "same in a closed spec ($key: pass) fails with --strict" 1 "no borderline record" --strict
    printf '%s: fail\n' "$key" > "$EV/gate-4-summary.yml"
    expect "a failed Gate 4 ($key: fail) is not a closed spec" 1 "❌ .*no borderline record"
  done

  new_spec $mode; { card 7.0 7/7/7/7 pass; printf 'borderline:\n  state: median_of_3\n  median_run: 1\n  runs:\n'; run 1 7.0 7/7/7/7; run 2 6.6 6/7/7/6; run 3 8.0 8/8/8/8; } > "$EV/$file"
  expect "median-of-3 pass is accepted" 0 "settled by median-of-3"

  new_spec $mode; { card 7.0 7/7/7/7 pass; printf 'borderline:\n  state: median_of_3\n  median_run: 1\n  runs:\n'; run 1 7.0 7/7/7/7; run 2 6.0 6/6/6/6; run 3 6.6 6/7/7/6; } > "$EV/$file"
  expect "a non-median run recorded as the score fails" 1 "median equals the recorded overall"

  new_spec $mode; { card 7.2 7/7/7/8 pass; printf 'borderline:\n  state: median_of_3\n  median_run: 1\n  runs:\n'; run 1 7.2 7/7/7/8; run 2 7.0 8/8/4/8; run 3 7.3 9/8/4/8; } > "$EV/$file"
  expect "a below-minimum dimension in any run blocks a pass" 1 "below the dimension minimum 5: run 2 spec_fidelity=4"

  new_spec $mode; { card 6.6 6/7/7/6 pass; printf 'borderline:\n  state: human_review\n  runs:\n'; run 1 6.6 6/7/7/6; human pass "read-it"; } > "$EV/$file"
  expect "human pass on a borderline score is accepted" 0 "settled by human review \(pass\)"

  new_spec $mode; { card 7.5 8/7/7/8 fail; printf 'borderline:\n  state: human_review\n  runs:\n'; run 1 7.5 8/7/7/8; human fail "misleading"; } > "$EV/$file"
  expect "human fail stands even above the threshold" 1 "result is 'fail'"
  expect "human fail is consistent, not a stamping error" 1 "recorded result 'fail' consistent"

  new_spec $mode; { card 6.6 6/7/7/6 pass; printf 'borderline:\n  state: human_review\n  runs:\n'; run 1 6.6 6/7/7/6; human pass "''"; } > "$EV/$file"
  expect "human review without a reason fails" 1 "human_review needs a reviewer"

  new_spec $mode; { card 5.0 5/5/5/5 pass; printf 'borderline:\n  state: human_review\n  runs:\n'; run 1 5.0 5/5/5/5; human pass "x"; } > "$EV/$file"
  expect "human review cannot lift a score outside the band" 1 "run 1 was not within 0.7"

  new_spec $mode; { card 7.0 8/8/4/8 pass; printf 'borderline:\n  state: human_review\n  runs:\n'; run 1 7.0 8/8/4/8; human pass "x"; } > "$EV/$file"
  expect "human review cannot lift a dimension veto" 1 "below the dimension minimum"

  new_spec $mode; { card 7.0 7/7/7/7 pass; printf 'flags: {blocking: ["accuracy: wrong"]}\nborderline:\n  state: human_review\n  runs:\n'; run 1 7.0 7/7/7/7; human pass "x"; } > "$EV/$file"
  expect "human review cannot lift a blocking flag" 1 "unresolved blocking flag"
done

echo "=== both files present ==="
new_spec asbuilt; card 9.0 9/9/9/9 pass > "$EV/gate-2c-comprehension.yml"
{ card 7.5 8/7/7/8 unsettled; printf 'borderline:\n  state: unsettled\n  runs:\n'; run 1 7.5 8/7/7/8; } > "$EV/gate-2c-asbuilt.yml"
expect "mode asbuilt: a leftover legacy pass does not hide an unsettled result" 1 "gate-2c-asbuilt.yml: result is 'unsettled'"

echo "=== end to end: evidence.ts output through the verifier ==="
new_spec asbuilt
printf 'comprehension_entries: []\n' > "$EV/asbuilt-artifact.yml"
for n in 1 2 3; do printf 'dimensions: {ac_coverage: 7, accuracy: 7, spec_fidelity: 7, scope_containment: 7}\n' > "$EV/j$n.yml"; done
printf 'reviewer: R\ndecision: pass\nreason: read the diff\nartifact_sha256: %s\n' \
  "$(shasum -a 256 "$EV/asbuilt-artifact.yml" | cut -d' ' -f1)" > "$EV/review.yml"
assemble() {
  bun "$ROOT/asbuilt/src/evidence.ts" --artifact "$EV/asbuilt-artifact.yml" --graph-unavailable --judge "$EV/j1.yml" "$@" \
    --spec-id SPEC-FX --diff-range a...b --diff-sha "$(printf x | git hash-object --stdin)" --threshold 7 --per-dimension-minimum 5 \
    --generator-model g --judge-model j --out "$EV/gate-2c-asbuilt.yml" > /dev/null
}
assemble; expect "single borderline run" 1 "result is 'unsettled'"
assemble --judge-reruns "$EV/j2.yml,$EV/j3.yml"; expect "after median-of-3" 0 "settled by median-of-3"
assemble --human-review "$EV/review.yml"; expect "after human review" 0 "settled by human review"

echo "=== headless-then-resume: committed scores stay out of the judges' diff ==="
# Runs the diff commands exactly as written in the agent files, in a scratch
# repo whose branch has committed an unsettled score.
R="$TMPROOT/repo"; E=docs/specs/fx/evidence
g() { git -C "$R" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
check() { # <desc> <command...>
  local desc="$1"; shift
  if "$@"; then PASSED=$((PASSED+1)); printf '  PASS: %s\n' "$desc"; else FAILED=$((FAILED+1)); printf '  FAIL: %s\n' "$desc"; fi
}
mkdir -p "$R/$E" "$R/src/evidence"; git init -q -b main "$R"
echo base > "$R/README"; g add -A; g commit -qm base; g checkout -qb feature
echo 'export const LIVE = 1;' > "$R/src/live.ts"; echo 'export const KEEP = 1;' > "$R/src/evidence/keep.ts"
g add -A; g commit -qm code
hash_diff() { git -C "$R" diff main...HEAD -- . ":(exclude)$E" | git hash-object --stdin; }
BEFORE="$(hash_diff)"
{ card 7.1 7/7/7/8 unsettled; printf 'borderline:\n  state: unsettled\n'; } | tee "$R/$E/gate-2c-asbuilt.yml" > "$R/$E/gate-2c-comprehension.yml"
printf 'dimensions: {ac_coverage: 7}\n' > "$R/$E/asbuilt-judge.yml"; g add -A; g commit -qm evidence
leaky="$(git -C "$R" diff main...HEAD)"
check "control: a plain diff does show the threshold" grep -q 'threshold: 7.0' <<< "$leaky"
for agent in comprehension-scorer asbuilt-generator asbuilt-judge; do
  file="$ROOT/agents/$agent/AGENT.md"
  check "[$agent] has no diff command without the exclusion" \
    test -z "$(grep -nE 'git .*diff .*\{diff_range\}' "$file" | grep -vF "-- . ':(exclude){evidence_dir}'")"
  commands="$(grep -oE "git -C \{[a-z_]+\} diff [^\`]*" "$file")"
  check "[$agent] documents a diff command" test -n "$commands"
  while IFS= read -r cmd; do
    cmd="${cmd//\{worktree_root\}/$R}"; cmd="${cmd//\{target_repo\}/$R}"
    cmd="${cmd//\{diff_range\}/main...HEAD}"; cmd="${cmd//\{evidence_dir\}/$E}"
    seen="$(eval "$cmd")"
    check "[$agent] sees the code, including a source folder named evidence" \
      test "$(grep -cE 'src/live.ts|src/evidence/keep.ts' <<< "$seen")" -ge 2
    check "[$agent] sees no score, threshold or evidence file" \
      test -z "$(grep -E 'threshold|unsettled|overall|dimensions|docs/specs/fx' <<< "$seen")"
  done <<< "$commands"
done
check "committing evidence does not change the diff hash" test "$(hash_diff)" = "$BEFORE"
echo 'export const LIVE = 2;' > "$R/src/live.ts"; g commit -qam change
check "changing code does change the diff hash" test "$(hash_diff)" != "$BEFORE"

echo ""
echo "=== Results ==="
echo "Passed: $PASSED  Failed: $FAILED"
[ "$FAILED" -eq 0 ]
