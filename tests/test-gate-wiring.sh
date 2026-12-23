#!/bin/bash
# Test: gate wiring consistency — registry-driven structural test
# Parses the canonical gate fact table in lib/gates.md and asserts, in both
# directions, that every gate is consistently wired across the plugin:
#
#   Layer A (registry -> touchpoints): for each registry row, the rubric file,
#     scorer agent, evidence filename, config key, doctor template block, and
#     sdlc-run pipeline position all exist where they must.
#   Layer B (touchpoints -> registry, closure): every gate evidence filename and
#     "Gate N" label found anywhere in skills/, agents/, or rubrics/ must have a
#     registry row — catches a future half-wired gate that lands WITHOUT
#     updating the registry (the actual Gate 2c failure mode).
#
# Does NOT invoke an LLM — structural checks only.
#
# Usage: bash tests/test-gate-wiring.sh
# Exit code: 0 = all tests pass, 1 = failures detected

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"

REGISTRY="$ROOT/lib/gates.md"
GATE_CHECK="$ROOT/skills/gate-check/SKILL.md"
SDLC_STATUS="$ROOT/skills/sdlc-status/SKILL.md"
SDLC_RUN="$ROOT/skills/sdlc-run/SKILL.md"
SDLC_DOCTOR="$ROOT/skills/sdlc-doctor/SKILL.md"
EVIDENCE_RUBRIC="$ROOT/rubrics/evidence-package.md"

# Allowlist for Layer B: filenames matching the gate evidence pattern that are
# legitimately NOT gates (none currently — gate-4-summary.yml IS a gate row:
# evidence-package). Add one filename per line if a non-gate match ever appears.
ALLOWLIST="
"

PASS=0
FAIL=0

green() { printf "\033[32m%s\033[0m\n" "$1"; }
red()   { printf "\033[31m%s\033[0m\n" "$1"; }
bold()  { printf "\033[1m%s\033[0m\n" "$1"; }

check() {
  local name="$1"
  local condition="$2"
  if eval "$condition" > /dev/null 2>&1; then
    green "  PASS: $name"
    PASS=$((PASS + 1))
  else
    red "  FAIL: $name"
    FAIL=$((FAIL + 1))
  fi
}

# Extract column N (1-based, ignoring the leading empty field) from a table row,
# trimming surrounding whitespace.
col() {
  awk -F'|' -v n="$(( $2 + 1 ))" '{ gsub(/^[ \t]+|[ \t]+$/, "", $n); print $n }' <<< "$1"
}

bold "=== Registry Structure ==="
check "registry file exists" "[ -f '$REGISTRY' ]"
check "registry declares enforcement by this test" "grep -q 'test-gate-wiring.sh' '$REGISTRY'"
check "registry warns against runtime dereferencing" "grep -qi 'inline' '$REGISTRY'"
check "registry says add the row FIRST when adding a gate" "grep -q 'FIRST' '$REGISTRY'"

# Pull data rows from between the table markers: skip header + separator rows.
TABLE=$(sed -n '/GATE-TABLE-START/,/GATE-TABLE-END/p' "$REGISTRY" || true)
ROWS=$(grep -E '^\| [a-z][a-z-]+ \|' <<< "$TABLE" || true)
ROW_COUNT=$(grep -c . <<< "$ROWS" || true)
check "registry has exactly 7 gate rows" "[ '$ROW_COUNT' -eq 7 ]"

bold "=== Layer A: Registry → Touchpoints ==="
while IFS= read -r row; do
  [ -z "$row" ] && continue
  id=$(col "$row" 1)
  label=$(col "$row" 2)
  evidence=$(col "$row" 3)
  config=$(col "$row" 4)
  threshold=$(col "$row" 5)
  phase=$(col "$row" 6)
  rubric=$(col "$row" 7)
  scorer=$(col "$row" 8)

  # Fact checks that apply to every row, including comprehension:
  check "[$id] rubric file exists ($rubric)" "[ -f '$ROOT/$rubric' ]"
  # Threshold lives in invoker-facing surfaces (registry + doctor --init template),
  # NOT necessarily in the rubric — the Gate 1 rubric's Gate Decision section is
  # invoker-only and the blinded scorer skips it, so do not require the threshold
  # literal in rubric files (that would cement a blinding leak).
  if [[ "$threshold" =~ ^[0-9]+\.[0-9]+$ ]]; then
    check "[$id] threshold $threshold appears in gate registry" "grep -qF '$threshold' '$REGISTRY'"
  fi

  # Scorer agent exists (when the registry names one)
  case "$scorer" in
    *none*|*"NOT WIRED"*) : ;;
    *) check "[$id] scorer agent exists (agents/$scorer/AGENT.md)" "[ -f '$ROOT/agents/$scorer/AGENT.md' ]" ;;
  esac

  # Evidence filename appears in every consumer surface
  check "[$id] evidence file '$evidence' in gate-check" "grep -qF '$evidence' '$GATE_CHECK'"
  check "[$id] evidence file '$evidence' in sdlc-status" "grep -qF '$evidence' '$SDLC_STATUS'"
  check "[$id] evidence file '$evidence' in evidence-package rubric" "grep -qF '$evidence' '$EVIDENCE_RUBRIC'"

  # Opt-in gates: config key wired everywhere + doctor template block
  if [[ "$config" == *".enabled"* ]]; then
    keyre="gates\.$id\.enabled"
    check "[$id] config key gates.$id.enabled in gate-check" "grep -qE '$keyre' '$GATE_CHECK'"
    check "[$id] config key gates.$id.enabled in sdlc-status" "grep -qE '$keyre' '$SDLC_STATUS'"
    check "[$id] config key gates.$id.enabled in evidence-package rubric" "grep -qE '$keyre' '$EVIDENCE_RUBRIC'"
    check "[$id] gate block in sdlc-doctor --init template" "grep -qF '$id:' '$SDLC_DOCTOR'"
    # SPEC-057: risk-level binding must be handled wherever the enabled key is read
    # (one predicate — lib/gates.md "Risk-level binding" — read by every surface).
    check "[$id] risk_levels handled in gate-check" "grep -q 'risk_levels' '$GATE_CHECK'"
    check "[$id] risk_levels handled in sdlc-status" "grep -q 'risk_levels' '$SDLC_STATUS'"
    check "[$id] risk_levels handled in evidence-package rubric" "grep -q 'risk_levels' '$EVIDENCE_RUBRIC'"
    check "[$id] risk_levels default binding in sdlc-doctor --init template" "grep -qF 'risk_levels: [medium, high, critical]' '$SDLC_DOCTOR'"
    check "[$id] registry marks config key risk_levels-bindable" "grep -qF 'gates.$id.enabled (opt-in; risk_levels-bindable)' '$REGISTRY'"
  fi

  # Threshold appears in the doctor --init template for score-thresholded gates
  if [[ "$threshold" =~ ^[0-9]+\.[0-9]+$ ]]; then
    check "[$id] threshold '$threshold' in sdlc-doctor --init template" "grep -qF 'threshold: $threshold' '$SDLC_DOCTOR'"
  fi

  # Gates with a pipeline phase appear in sdlc-run's position-detection section
  if [[ "$phase" != *"NOT WIRED"* ]]; then
    check "[$id] evidence file '$evidence' in sdlc-run position detection" "grep -qF '$evidence' '$SDLC_RUN'"
    check "[$id] phase string '$phase' in sdlc-run" "grep -qF '$phase' '$SDLC_RUN'"
  fi
done <<< "$ROWS"

bold "=== Layer B: Touchpoints → Registry (closure) ==="
# Every gate evidence filename referenced anywhere must have a registry row.
DISCOVERED_FILES=$(grep -rhoE 'gate-[0-9][abc]?-[a-z-]+\.yml' "$ROOT/skills" "$ROOT/agents" "$ROOT/rubrics" 2>/dev/null | sort -u || true)
while IFS= read -r f; do
  [ -z "$f" ] && continue
  if grep -qFx "$f" <<< "$ALLOWLIST"; then
    green "  SKIP (allowlisted): $f"
    continue
  fi
  check "closure: evidence file '$f' has a registry row" "grep -qF '| $f |' '$REGISTRY'"
done <<< "$DISCOVERED_FILES"

# Every "Gate N[abc]" label referenced anywhere must have a registry row.
DISCOVERED_LABELS=$(grep -rhoE 'Gate [0-9][abc]?' "$ROOT/skills" "$ROOT/agents" "$ROOT/rubrics" 2>/dev/null | sort -u || true)
while IFS= read -r lbl; do
  [ -z "$lbl" ] && continue
  n="${lbl#Gate }"
  check "closure: label '$lbl' has a registry row" "grep -qE '^\| [a-z][a-z-]+ \| $n \|' '$REGISTRY'"
done <<< "$DISCOVERED_LABELS"

bold "=== Gate 2c As-Built Mode Routing (SPEC-051 T3) ==="
# gates.comprehension.mode: asbuilt is an additive routing option on top of
# the legacy Gate 2c dispatch — these assertions confirm the routing text,
# the shadow-gate skill/agents it dispatches to, and the rubric section it
# cites all exist, without re-parsing the registry table (mode is a value
# within the existing comprehension row, not a new gate row).
PHASE_COMPREHENSION="$ROOT/skills/sdlc-run/references/phase-comprehension.md"
ASBUILT_GATE_SKILL="$ROOT/skills/asbuilt-gate/SKILL.md"
ASBUILT_GENERATOR_AGENT="$ROOT/agents/asbuilt-generator/AGENT.md"
ASBUILT_JUDGE_AGENT="$ROOT/agents/asbuilt-judge/AGENT.md"
COMPREHENSION_RUBRIC="$ROOT/rubrics/comprehension.md"

check "gate-check SKILL.md mentions mode: asbuilt routing" "grep -q 'mode: asbuilt' '$GATE_CHECK'"
check "phase-comprehension.md mentions mode: asbuilt routing" "grep -q 'mode: asbuilt' '$PHASE_COMPREHENSION'"
check "skills/asbuilt-gate/SKILL.md exists" "[ -f '$ASBUILT_GATE_SKILL' ]"
check "agents/asbuilt-generator/AGENT.md exists" "[ -f '$ASBUILT_GENERATOR_AGENT' ]"
check "agents/asbuilt-judge/AGENT.md exists" "[ -f '$ASBUILT_JUDGE_AGENT' ]"
check "rubrics/comprehension.md contains 'As-Built mode' heading" "grep -q '## As-Built mode' '$COMPREHENSION_RUBRIC'"

# Gate 4's authoritative evidence checks must also recognize gate-2c-asbuilt.yml
# as an alternative to gate-2c-comprehension.yml — otherwise a spec running
# gates.comprehension.mode: asbuilt would fail Gate 4 / show wrong status
# despite a passing shadow gate (the SPEC-051 T3 review gap this guards against).
check "rubrics/evidence-package.md mentions gate-2c-asbuilt.yml" "grep -qF 'gate-2c-asbuilt.yml' '$EVIDENCE_RUBRIC'"
check "scripts/verify-evidence.sh mentions gate-2c-asbuilt.yml" "grep -qF 'gate-2c-asbuilt.yml' '$ROOT/scripts/verify-evidence.sh'"
check "skills/sdlc-status/SKILL.md mentions gate-2c-asbuilt.yml" "grep -qF 'gate-2c-asbuilt.yml' '$SDLC_STATUS'"

bold "=== Risk-Level Binding (SPEC-057) ==="
# The activation predicate (enabled + risk_levels allowlist) is defined once in
# lib/gates.md "Risk-level binding" and mirrored into every consumer surface.
# These assertions catch per-surface predicate drift — the failure mode where a
# runner skips a bound-out gate but a verifier still demands its evidence.
check "registry defines the Risk-level binding section" "grep -qF '### Risk-level binding' '$REGISTRY'"
check "sdlc-run phase guards mention risk_levels" "grep -q 'risk_levels' '$SDLC_RUN'"
check "phase-evidence.md conditional rows mention risk_levels" "grep -q 'risk_levels' '$ROOT/skills/sdlc-run/references/phase-evidence.md'"
check "verify-evidence.sh implements the risk-binding predicate" "grep -q 'risk_levels' '$ROOT/scripts/verify-evidence.sh'"
check "verify-evidence.sh fail-safes on out-of-enum risk_level" "grep -qF 'fail-safe' '$ROOT/scripts/verify-evidence.sh'"
check "sdlc-status defines the SKIPPED (risk) display" "grep -qF 'SKIPPED (risk)' '$SDLC_STATUS'"
check "doctor lints risk_levels misuse" "grep -qF 'Config lint — risk_levels' '$SDLC_DOCTOR'"
# The three lint scenarios are pinned individually — a single header grep would
# pass even if a scenario were dropped (Gate 2b finding, SPEC-057).
check "doctor lint scenario: out-of-enum value" "grep -qF \"unrecognized value\" '$SDLC_DOCTOR'"
check "doctor lint scenario: empty list suggests enabled: false" "grep -qF 'use enabled: false if you mean to turn the gate off' '$SDLC_DOCTOR'"
check "doctor lint scenario: risk_levels on required gates is inert" "grep -qF 'required gates have no enable switch' '$SDLC_DOCTOR'"
# Semantic anchors for the predicate's direction (refine, never override) —
# keyword presence alone would pass with the semantics written backwards.
check "registry pins refine-never-override direction" "grep -qF 'never overrides an explicit off' '$REGISTRY'"
check "verify-evidence.sh pins never-re-activates direction" "grep -qF 'never re-activates' '$ROOT/scripts/verify-evidence.sh'"
check "gate-check phrases activation as 'active for this spec'" "grep -qF 'active for this spec' '$GATE_CHECK'"
check "evidence rubric pins the risk-binding rationale format" "grep -qF \"risk binding: spec risk_level\" '$EVIDENCE_RUBRIC'"
check "risk-binding fixture test exists" "[ -f '$ROOT/tests/test-risk-binding.sh' ]"
check "risk-binding fixture test passes" "bash '$ROOT/tests/test-risk-binding.sh'"
# Doctor --init template and the prime reference fixture must agree byte-for-byte
# (the generated-config coupling that has bitten releases before).
TEMPLATE_EXTRACT="$(awk '/^## --init Flag/{f=1} f && /^```yaml$/{b=1; next} b && /^```$/{exit} b{print}' "$SDLC_DOCTOR")"
FIXTURE_CONTENT="$(cat "$ROOT/tests/fixtures/prime/doctor-init.reference.md")"
check "doctor --init template byte-identical to prime reference fixture" "[ \"\$TEMPLATE_EXTRACT\" = \"\$FIXTURE_CONTENT\" ]"

bold "=== Judge Blinding, Effort and Dispatch Names (v2.22.0) ==="
# No scorer may be told where the config is or what the bar is; the invoking
# skill stamps threshold/result. (asbuilt-judge is pinned in agents.test.ts.)
for scorer in spec-scorer eval-intent-scorer eval-quality-scorer comprehension-scorer; do
  f="$ROOT/agents/$scorer/AGENT.md"
  check "[$scorer] is told it receives no threshold" "grep -qF 'You will NOT receive the project config path or any pass threshold' '$f'"
  check "[$scorer] names no config path or threshold value" "! grep -qE 'sdlc\.local\.md|config_path|\b(6\.5|7\.0|8\.3|8\.5)\b' '$f'"
done
for rubric in spec-quality eval-intent eval-quality comprehension; do
  check "[$rubric] Gate Decision section is marked invoker-only" "grep -A2 -E '^##+ Gate Decision' '$ROOT/rubrics/$rubric.md' | grep -qF 'Invoker-only'"
done
for dispatcher in skills/spec-score/SKILL.md skills/eval-authoring/SKILL.md skills/sdlc-run/references/phase-eval-quality.md skills/sdlc-run/references/phase-comprehension.md; do
  check "dispatcher withholds the threshold ($dispatcher)" "grep -qiE 'do not pass the config' '$ROOT/$dispatcher'"
  check "dispatcher stamps the result ($dispatcher)" "grep -qF 'flags.blocking' '$ROOT/$dispatcher'"
done
for judge in spec-scorer eval-intent-scorer eval-quality-scorer comprehension-scorer asbuilt-judge code-reviewer quiz-verifier; do
  check "[$judge] frontmatter sets effort: high" "awk '/^---\$/{n++; next} n==1' '$ROOT/agents/$judge/AGENT.md' | grep -qx 'effort: high'"
done
# Plugin agents in agents/<name>/AGENT.md register as speculator:<name>:<name>.
for dir in "$ROOT"/agents/*/; do
  a="$(basename "$dir")"
  check "[$a] dispatched by its scoped name" "grep -rqF 'speculator:$a:$a' '$ROOT/skills'"
done

bold "=== Gate 2c Evidence Use and Borderline Scores (v2.22.0) ==="
PHASE_REVIEW="$ROOT/skills/sdlc-run/references/phase-review.md"
for f in gate-2c-comprehension.yml gate-2c-asbuilt.yml asbuilt-artifact.yml; do
  check "phase-review.md passes $f" "grep -qF '$f' '$PHASE_REVIEW'"
  check "gate-check Gate 3 reads $f" "sed -n '/^## Gate 3/,/^## Gate 4/p' '$GATE_CHECK' | grep -qF '$f'"
done
check "code-reviewer treats 2c evidence as claims" "grep -qF 'claims to verify, not facts' '$ROOT/agents/code-reviewer/AGENT.md'"
check "asbuilt-gate implements median-of-3" "grep -qF -- '--judge-reruns evidence/asbuilt-judge-2.yml,evidence/asbuilt-judge-3.yml' '$ASBUILT_GATE_SKILL'"
check "legacy gate implements median-of-3" "grep -qF 'median-of-3' '$PHASE_COMPREHENSION'"
check "asbuilt-gate has no hardcoded per-dimension minimum" "! grep -qE -- '--per-dimension-minimum [0-9]' '$ASBUILT_GATE_SKILL'"
check "asbuilt-gate documents the human-review route" "grep -qF -- '--human-review evidence/asbuilt-human-review.yml' '$ASBUILT_GATE_SKILL'"
check "legacy gate checks for a veto before the borderline rule" "[ \$(grep -n '^### Check for a veto' '$PHASE_COMPREHENSION' | cut -d: -f1) -lt \$(grep -n '^### Settle a borderline score' '$PHASE_COMPREHENSION' | cut -d: -f1) ]"
for f in "$ASBUILT_GATE_SKILL" "$PHASE_COMPREHENSION"; do
  check "repeat judges get private output directories (${f#"$ROOT"/})" "grep -qF 'mktemp -d' '$f' && grep -qF 'Name neither the first directory nor' '$f'"
done
for f in "$SDLC_RUN" "$ROOT/skills/sdlc-status/SKILL.md" "$PHASE_REVIEW" "$GATE_CHECK" "$PHASE_COMPREHENSION" "$ASBUILT_GATE_SKILL" "$ROOT/scripts/verify-evidence.sh" "$ROOT/rubrics/comprehension.md"; do
  check "handles result: unsettled (${f#"$ROOT"/})" "grep -q 'unsettled' '$f'"
done
check "asbuilt-gate checks for an unsettled score before Step 1" "[ \$(grep -n '^## Before Step 1' '$ASBUILT_GATE_SKILL' | cut -d: -f1) -lt \$(grep -n '^## Step 1 ' '$ASBUILT_GATE_SKILL' | cut -d: -f1) ]"
for f in "$ASBUILT_GATE_SKILL" "$PHASE_COMPREHENSION"; do
  check "passes evidence_dir and compares diff_sha (${f#"$ROOT"/})" "grep -qF 'evidence_dir' '$f' && grep -qF 'diff_sha' '$f' && grep -qF \"':(exclude)<evidence_dir>'\" '$f'"
  check "human review needs AskUserQuestion and is barred headless (${f#"$ROOT"/})" "grep -qF 'AskUserQuestion' '$f' && grep -qF 'headless runs may' '$f'"
done
for f in "$SDLC_RUN" "$PHASE_REVIEW" "$PHASE_COMPREHENSION" "$ASBUILT_GATE_SKILL" "$ROOT/skills/sdlc-status/SKILL.md" "$ROOT/lib/gates.md"; do
  check "in-band pass without a record is not a pass (${f#"$ROOT"/})" "tr '\n' ' ' < '$f' | grep -qE 'no \`borderline:\` *record|with a \`borderline:\` record'"
done
check "asbuilt-gate states the live case" "grep -qF 'this IS the live Gate 2c' '$ASBUILT_GATE_SKILL'"
check "asbuilt-gate stamps resolved model IDs" "! grep -qE -- '--(judge|generator)-model claude-sonnet( |\$)' '$ASBUILT_GATE_SKILL'"

bold "=== Autonomy Defaults and Eval Order (v2.22.0) ==="
for f in "$SDLC_DOCTOR" "$ROOT/skills/sdlc-run/references/phase-scoring.md" "$ROOT/README.md"; do
  check "8.5 / 8.3 defaults in ${f#"$ROOT"/}" "grep -qE 'self_improvement_trigger: 8\.5' '$f' && grep -qE 'full_auto_threshold: 8\.3' '$f'"
done
check "sdlc-run trust ladder uses 8.5 / 8.3" "grep -qF 'self_improvement_trigger (8.5)' '$SDLC_RUN' && grep -qF 'full_auto_threshold (8.3)' '$SDLC_RUN'"
check "no 8.0 / 7.8 autonomy defaults left in skills" "! grep -rqE '(^|[^v0-9.])(8\.0|7\.8)([^0-9]|\$)' '$ROOT/skills'"
check "guided eval review comes before scoring" "[ \$(grep -n '^### .*Guided mode checkpoint' '$ROOT/skills/eval-authoring/SKILL.md' | cut -d: -f1) -lt \$(grep -n '^### .*Score the eval set' '$ROOT/skills/eval-authoring/SKILL.md' | cut -d: -f1) ]"

bold "=== System-Spec Layout Consistency (SPEC-003) ==="
# Single-source rule (SPEC-003 R1 / Risk 2): the split-vs-single-file detection
# markers and domain routing rules live ONLY in lib/system-spec-layout.md, and
# every SYSTEM-SPEC consumer must cite that file by name rather than restate
# the rules — restated copies would drift.
LAYOUT_REF="$ROOT/lib/system-spec-layout.md"
check "layout reference exists (lib/system-spec-layout.md)" "[ -f '$LAYOUT_REF' ]"

LAYOUT_CONSUMERS="
agents/spec-compactor/AGENT.md
agents/spec-scorer/AGENT.md
agents/eval-intent-scorer/AGENT.md
skills/eval-authoring/SKILL.md
skills/spec-compact/SKILL.md
skills/sdlc-close/SKILL.md
"
while IFS= read -r consumer; do
  [ -z "$consumer" ] && continue
  check "layout consumer cites system-spec-layout.md ($consumer)" "grep -qF 'system-spec-layout.md' '$ROOT/$consumer'"
done <<< "$LAYOUT_CONSUMERS"

bold "=== Results ==="
TOTAL=$((PASS + FAIL))
echo "Passed: $PASS / $TOTAL"
# SPEC-057 AC5: the suite must have GROWN past its pre-risk-binding baseline —
# a silent mass-deletion of checks must not report success.
BASELINE=103
if [ "$TOTAL" -le "$BASELINE" ]; then
  red "FAIL: total checks ($TOTAL) did not exceed the pre-SPEC-057 baseline ($BASELINE)"
  exit 1
fi
[ "$FAIL" -eq 0 ] && green "All tests passed." || { red "$FAIL test(s) failed."; exit 1; }
