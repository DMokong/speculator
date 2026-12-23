// Shadow evidence assembler for the As-Built Knowledge System (SPEC-048, AC6/AC8).
//
// Deterministically merges the generator artifact + mechanical report
// (check.ts, Task 6) + blinded judge scores into gate-2c-asbuilt.yml. This is
// where the blinding contract is mechanically enforced: the judge's YAML
// input may not carry a `threshold` or `result` key anywhere in its object
// tree, and the final pass/fail decision is always stamped
// `result_stamped_by: invoker` — never self-stamped by the judge — with an
// `overall` that anyone can reproduce from the recorded weights and
// dimension scores (AC6).
//
// Also implements the graph-unavailable degraded path (AC8): when the graph
// extraction that produces the mechanical report failed, the mechanical
// veto is skipped rather than silently treated as passed, the report body
// becomes `{ skipped: true }`, and a `graph_unavailable` advisory flag is
// added so the degradation is visible on the evidence artifact itself.
//
// No LLM anywhere in this module: it only reads its own inputs (the
// generator artifact's path, a mechanical-report JSON file, a judge YAML
// file, and the graph manifest) and writes YAML — no model-vendor client,
// no outbound network call of any kind.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { parse, stringify } from "yaml";
import type { MechanicalReport } from "./check";
import { argValue, hasFlag } from "./cli";
import { loadManifest, manifestHash } from "./manifest";

const WEIGHTS = {
  ac_coverage: 0.3,
  accuracy: 0.3,
  spec_fidelity: 0.25,
  scope_containment: 0.15,
} as const;

const DIMENSION_KEYS = ["ac_coverage", "accuracy", "spec_fidelity", "scope_containment"] as const;
type DimensionKey = (typeof DIMENSION_KEYS)[number];
type Dimensions = Record<DimensionKey, number>;

const JUDGE_TOP_LEVEL_KEYS = new Set(["dimensions", "flags", "reasoning"]);
const JUDGE_FLAGS_KEYS = new Set(["blocking", "recommended", "advisory"]);

export interface AssembleOptions {
  artifactPath: string;
  mechanicalPath?: string;
  graphUnavailable?: true;
  judgePath: string;
  /** The two repeat judge files of a borderline run (median-of-3). Exactly two, or absent. */
  judgeRerunPaths?: string[];
  /** A human's decision on a borderline run (reviewer, decision, reason), instead of reruns. */
  humanReviewPath?: string;
  specId: string;
  diffRange: string;
  /** Hash of the audited diff, so a resumed run can tell whether the code changed since run 1. */
  diffSha: string;
  manifestPath?: string;
  threshold: number;
  perDimensionMinimum: number;
  generatorModel: string;
  judgeModel: string;
  outPath: string;
}

interface JudgeFlags {
  blocking: string[];
  recommended: string[];
  advisory: string[];
}

interface ParsedJudge {
  dimensions: Dimensions;
  flags: JudgeFlags;
  reasoning: Record<string, unknown>;
}

/**
 * Rounds `x` to 1 decimal place, half-up (7.45 -> 7.5, never banker's
 * rounding): `Math.floor(x * 10 + 0.5) / 10`. This is exact when `x` is a
 * plain decimal value handed to it directly (as in the unit tests below),
 * but it is NOT safe to feed it the raw result of summing several
 * `weight * dimension` float products — that sum can itself land a hair off
 * the true value (e.g. 2.4499999999999997 instead of the exact 2.45), and
 * the `+ 0.5` fudge does not reliably absorb that noise; it can still round
 * the wrong way across a `.5` boundary. The `overall` score is computed via
 * `computeOverall`, which never goes through float summation at all — see
 * its docstring.
 */
export function roundHalfUp1(x: number): number {
  return Math.floor(x * 10 + 0.5) / 10;
}

/**
 * Integer form of `WEIGHTS`, scaled by 100 (30, 30, 25, 15). Asserted equal
 * to `WEIGHTS * 100` immediately below at module load, so the two
 * representations of the weights can never silently drift apart.
 */
const WEIGHTS_X100: Record<DimensionKey, number> = {
  ac_coverage: 30,
  accuracy: 30,
  spec_fidelity: 25,
  scope_containment: 15,
};

for (const key of DIMENSION_KEYS) {
  if (WEIGHTS_X100[key] !== WEIGHTS[key] * 100) {
    throw new Error(
      `WEIGHTS_X100.${key} (${WEIGHTS_X100[key]}) does not match WEIGHTS.${key} * 100 (${WEIGHTS[key] * 100})`,
    );
  }
}

/**
 * Computes the recorded `overall` score from the four judge dimensions using
 * exact integer arithmetic — never IEEE754 float summation. Every weight is
 * an exact multiple of 0.05, so scaling the whole expression by 100 turns
 * the weighted sum into a plain integer: `S = 30*ac_coverage +
 * 30*accuracy + 25*spec_fidelity + 15*scope_containment`, always a whole
 * number in [100, 1000] for dimensions in [1,10]. Rounding `S / 10` to one
 * decimal place, half-up, is then just integer arithmetic:
 * `tenths = Math.floor((S + 5) / 10)`, `overall = tenths / 10`. This
 * sidesteps the float-summation bug where `WEIGHTS.key * dims.key` terms
 * summed as floats can land a hair below the true value (e.g.
 * 2.4499999999999997 instead of the exact 2.45) and get rounded down across
 * a `.5` threshold boundary — dims `{1,2,5,2}` is the canonical repro: the
 * exact weighted sum is 2.45 (rounds to 2.5), but naive float summation
 * yields 2.4499999999999997 (rounds to 2.4).
 */
export function computeOverall(dims: Dimensions): number {
  const scaled =
    WEIGHTS_X100.ac_coverage * dims.ac_coverage +
    WEIGHTS_X100.accuracy * dims.accuracy +
    WEIGHTS_X100.spec_fidelity * dims.spec_fidelity +
    WEIGHTS_X100.scope_containment * dims.scope_containment;
  const tenths = Math.floor((scaled + 5) / 10);
  return tenths / 10;
}

/**
 * Walks `value`'s full object tree (including arrays and nested objects),
 * throwing the blinding-contract error the moment a key literally named
 * `threshold` or `result` is found at ANY nesting level — not just the top
 * level. This is what makes blinding mechanical rather than a matter of
 * trusting the judge not to peek: a judge file that stamps either key,
 * anywhere, is rejected outright (AC6).
 */
function assertNoStampedKeys(value: unknown, path: string): void {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoStampedKeys(item, `${path}[${i}]`));
    return;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key === "threshold" || key === "result") {
      throw new Error(`judge file must not stamp threshold/result (found key "${key}" at ${path}.${key})`);
    }
    assertNoStampedKeys(val, `${path}.${key}`);
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Parses and validates the judge YAML file at `judgePath` against the exact
 * accepted contract: top-level keys are EXACTLY `dimensions` (4 integers
 * 1-10), `flags` (optional; blocking/recommended/advisory arrays, missing ->
 * empty), and `reasoning` (optional; free-form object, missing -> empty).
 * Throws a clear error for any contract violation, including the blinding
 * check performed first via `assertNoStampedKeys`.
 */
function parseJudgeFile(judgePath: string): ParsedJudge {
  const text = readFileSync(judgePath, "utf8");
  const parsed: unknown = parse(text);

  if (!isPlainObject(parsed)) {
    throw new Error(`judge file at ${judgePath} must parse to a YAML mapping`);
  }

  // Blinding contract first, before anything else: a stamped file is
  // rejected outright regardless of what else it contains.
  assertNoStampedKeys(parsed, "judge");

  const extraTopLevelKeys = Object.keys(parsed).filter((k) => !JUDGE_TOP_LEVEL_KEYS.has(k));
  if (extraTopLevelKeys.length > 0) {
    throw new Error(
      `judge file has unexpected top-level key(s): ${extraTopLevelKeys.join(", ")} (accepted: dimensions, flags, reasoning)`,
    );
  }

  const dimensionsRaw = parsed.dimensions;
  if (!isPlainObject(dimensionsRaw)) {
    throw new Error("judge file must have a 'dimensions' object");
  }
  const dimensionKeys = Object.keys(dimensionsRaw);
  const missingDims = DIMENSION_KEYS.filter((k) => !(k in dimensionsRaw));
  const extraDims = dimensionKeys.filter((k) => !(DIMENSION_KEYS as readonly string[]).includes(k));
  if (missingDims.length > 0 || extraDims.length > 0) {
    throw new Error(
      `judge file dimensions must have exactly ${DIMENSION_KEYS.join(", ")} (missing: ${
        missingDims.join(", ") || "none"
      }; extra: ${extraDims.join(", ") || "none"})`,
    );
  }
  const dimensions = {} as Dimensions;
  for (const key of DIMENSION_KEYS) {
    const value = dimensionsRaw[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10) {
      throw new Error(`judge file dimension '${key}' must be an integer 1-10 (got: ${JSON.stringify(value)})`);
    }
    dimensions[key] = value;
  }

  const flagsRaw = parsed.flags;
  const flags: JudgeFlags = { blocking: [], recommended: [], advisory: [] };
  if (flagsRaw !== undefined) {
    if (!isPlainObject(flagsRaw)) {
      throw new Error("judge file 'flags' must be an object");
    }
    const flagsExtraKeys = Object.keys(flagsRaw).filter((k) => !JUDGE_FLAGS_KEYS.has(k));
    if (flagsExtraKeys.length > 0) {
      throw new Error(`judge file 'flags' has unexpected key(s): ${flagsExtraKeys.join(", ")}`);
    }
    for (const key of ["blocking", "recommended", "advisory"] as const) {
      const value = flagsRaw[key];
      if (value === undefined) continue;
      if (!Array.isArray(value)) {
        throw new Error(`judge file 'flags.${key}' must be an array`);
      }
      flags[key] = value as string[];
    }
  }

  const reasoningRaw = parsed.reasoning;
  const reasoning: Record<string, unknown> = reasoningRaw === undefined ? {} : isPlainObject(reasoningRaw) ? reasoningRaw : (() => {
    throw new Error("judge file 'reasoning' must be an object");
  })();

  return { dimensions, flags, reasoning };
}

/**
 * Half-width of the borderline band around the threshold: about two band-edge
 * test-retest sigmas (0.343), i.e. 6.3-7.7 at the default 7.0 bar. See
 * rubrics/comprehension.md "Measured reliability record".
 */
const BORDERLINE_HALF_WIDTH_TENTHS = 7;

/** True when a single-run `overall` is too close to `threshold` to act on by itself. */
export function isBorderline(overall: number, threshold: number): boolean {
  return Math.round(Math.abs(overall - threshold) * 10) <= BORDERLINE_HALF_WIDTH_TENTHS;
}

export type GateResult = "pass" | "fail" | "unsettled";

interface HumanReview {
  reviewer: string;
  decision: "pass" | "fail";
  reason: string;
}

/** Hash of the comprehension artifact, tying a human decision (and a resume) to the text it was about. */
export function artifactSha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Parses a human-review file: exactly `reviewer`, `decision` (pass|fail),
 * `reason` and `artifact_sha256`, all non-empty. A review of any other
 * artifact text is stale and refused.
 */
function parseHumanReview(path: string, artifactSha: string): HumanReview {
  const parsed: unknown = parse(readFileSync(path, "utf8"));
  if (!isPlainObject(parsed)) {
    throw new Error(`human review file at ${path} must parse to a YAML mapping`);
  }
  const { reviewer, decision, reason, artifact_sha256, ...extra } = parsed;
  const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
  if (
    !filled(reviewer) ||
    !filled(reason) ||
    !filled(artifact_sha256) ||
    (decision !== "pass" && decision !== "fail") ||
    Object.keys(extra).length > 0
  ) {
    throw new Error(
      "human review file must have exactly: reviewer (text), decision (pass|fail), reason (text), artifact_sha256 (text)",
    );
  }
  if (artifact_sha256 !== artifactSha) {
    throw new Error("human review is stale: its artifact_sha256 does not match the current artifact, so ask again");
  }
  return { reviewer, decision, reason };
}

function dimensionsBelowMinimum(run: ParsedJudge, minimum: number): DimensionKey[] {
  return DIMENSION_KEYS.filter((k) => run.dimensions[k] < minimum);
}

/**
 * Combines the three judge runs of a borderline artifact. The run with the
 * median `overall` supplies the dimensions and reasoning, so the recorded
 * overall stays recomputable from one real run; when several runs share the
 * median overall, the lowest run number supplies them. Finding discovery is
 * stochastic at the band edge, so nothing another run found is dropped: its
 * flags are kept (prefixed with the run number), and a dimension below the
 * minimum in ANY run becomes a blocking flag. The median settles only the
 * overall score — it never outvotes a veto.
 */
function combineJudgeRuns(runs: ParsedJudge[], minimum: number): { judge: ParsedJudge; medianRun: number } {
  const overalls = runs.map((run) => computeOverall(run.dimensions));
  const medianIndex = overalls.indexOf([...overalls].sort((a, b) => a - b)[1] as number);
  const median = runs[medianIndex] as ParsedJudge;
  const merge = (key: keyof JudgeFlags) => [
    ...median.flags[key],
    ...runs.flatMap((run, i) => (i === medianIndex ? [] : run.flags[key].map((f) => `judge run ${i + 1}: ${f}`))),
  ];
  const vetoes = runs.flatMap((run, i) =>
    dimensionsBelowMinimum(run, minimum).map(
      (k) => `judge run ${i + 1}: ${k} ${run.dimensions[k]} is below the per-dimension minimum ${minimum}`,
    ),
  );
  return {
    judge: {
      ...median,
      flags: {
        blocking: [...merge("blocking"), ...vetoes],
        recommended: merge("recommended"),
        advisory: merge("advisory"),
      },
    },
    medianRun: medianIndex + 1,
  };
}

/** Renders every mechanical blocking finding (symbol_exists, span_valid) as a flags.blocking string. */
function renderMechanicalBlockingFlags(report: MechanicalReport): string[] {
  const out: string[] = [];
  for (const f of report.symbol_exists) {
    out.push(`mechanical:symbol_exists: ${f.entry} cites ${f.symbol} (symbol not found in graph manifest)`);
  }
  for (const f of report.span_valid) {
    out.push(`mechanical:span_valid: ${f.entry} cites ${f.symbol} (cited ${f.cited}, actual ${f.actual})`);
  }
  return out;
}

/** Renders unexplained_computed entries as advisory strings — only produces entries when the list is non-empty. */
function renderUnexplainedAdvisories(report: MechanicalReport): string[] {
  return report.unexplained_computed.map((symbol) => `mechanical:unexplained: ${symbol}`);
}

/**
 * Assembles the gate-2c-asbuilt.yml evidence object from the generator
 * artifact, mechanical report (or the AC8 graph-unavailable degraded path),
 * and blinded judge scores. Pure function: no CLI side effects (no
 * `console`, no `process.exit`) — contract violations in the judge file are
 * reported by throwing, so callers (including the CLI entry guard below)
 * decide how to surface them.
 */
export function assembleEvidence(opts: AssembleOptions): {
  evidence: Record<string, unknown>;
  result: GateResult;
} {
  // A NaN bar would make every "below" comparison false and silently disable
  // the threshold and the per-dimension veto.
  for (const [name, value] of [
    ["--threshold", opts.threshold],
    ["--per-dimension-minimum", opts.perDimensionMinimum],
  ] as const) {
    if (!Number.isFinite(value) || value < 1 || value > 10) {
      throw new Error(`${name} must be a number from 1 to 10 (got: ${value})`);
    }
  }
  if (!/^[0-9a-f]{40,64}$/.test(opts.diffSha)) {
    throw new Error(`--diff-sha must be a git object hash (got: ${JSON.stringify(opts.diffSha)})`);
  }
  const artifactSha = artifactSha256(opts.artifactPath);
  const rerunPaths = opts.judgeRerunPaths ?? [];
  if (rerunPaths.length !== 0 && rerunPaths.length !== 2) {
    throw new Error(`--judge-reruns takes exactly two judge files (got ${rerunPaths.length})`);
  }
  // Resolved, so ./j2.yml or a symlink cannot count one run twice.
  if (new Set([opts.judgePath, ...rerunPaths].map((p) => realpathSync(p))).size !== rerunPaths.length + 1) {
    throw new Error("--judge-reruns must name judge files from separate dispatches (duplicate path)");
  }
  const judgeRuns = [opts.judgePath, ...rerunPaths].map(parseJudgeFile);
  const firstRun = judgeRuns[0] as ParsedJudge;
  const { judge, medianRun } =
    judgeRuns.length === 3
      ? combineJudgeRuns(judgeRuns, opts.perDimensionMinimum)
      : { judge: firstRun, medianRun: 1 };
  const humanReview = opts.humanReviewPath === undefined ? undefined : parseHumanReview(opts.humanReviewPath, artifactSha);
  const graphUnavailable = opts.graphUnavailable === true;

  let mechanical: MechanicalReport | { skipped: true };
  let mechanicalBlocking: boolean;
  let mechanicalBlockingFlags: string[];
  let unexplainedAdvisories: string[];

  if (graphUnavailable) {
    mechanical = { skipped: true };
    mechanicalBlocking = false; // AC8: the mechanical veto is skipped entirely, never silently "passed".
    mechanicalBlockingFlags = [];
    unexplainedAdvisories = [];
  } else {
    if (opts.mechanicalPath === undefined) {
      throw new Error("assembleEvidence: mechanicalPath is required unless graphUnavailable is set");
    }
    const report = JSON.parse(readFileSync(opts.mechanicalPath, "utf8")) as MechanicalReport;
    mechanical = report;
    mechanicalBlocking = report.blocking;
    mechanicalBlockingFlags = renderMechanicalBlockingFlags(report);
    unexplainedAdvisories = renderUnexplainedAdvisories(report);
  }

  // AC8: a degraded record must never carry a manifest hash, even if a
  // --manifest path was still supplied (that manifest is necessarily stale —
  // the graph extraction it would have come from is the thing that failed).
  // graphUnavailable therefore forces this to null unconditionally, before
  // opts.manifestPath is even inspected.
  let graphManifestHash: string | null;
  if (graphUnavailable) {
    graphManifestHash = null;
  } else if (opts.manifestPath === undefined) {
    throw new Error("assembleEvidence: manifestPath is required unless graphUnavailable is set");
  } else {
    graphManifestHash = manifestHash(loadManifest(opts.manifestPath));
  }

  const overall = computeOverall(judge.dimensions);

  const flags: JudgeFlags = {
    blocking: [...judge.flags.blocking, ...mechanicalBlockingFlags],
    recommended: [...judge.flags.recommended],
    advisory: [...judge.flags.advisory, ...unexplainedAdvisories, ...(graphUnavailable ? ["graph_unavailable"] : [])],
  };

  // A veto is final whatever the score: neither reruns nor a human review of
  // a borderline score may be used to get past one.
  const firstRunVetoed =
    mechanicalBlocking ||
    firstRun.flags.blocking.length > 0 ||
    dimensionsBelowMinimum(firstRun, opts.perDimensionMinimum).length > 0;
  const borderline = !firstRunVetoed && isBorderline(computeOverall(firstRun.dimensions), opts.threshold);
  if (rerunPaths.length > 0 && humanReview !== undefined) {
    throw new Error("--judge-reruns and --human-review are alternatives: pass one, not both");
  }
  if ((rerunPaths.length > 0 || humanReview !== undefined) && !borderline) {
    throw new Error(
      `run 1 was not borderline (${firstRunVetoed ? "it was vetoed" : "its overall is not within 0.7 of the threshold"}), so its result stands: --judge-reruns and --human-review do not apply`,
    );
  }

  const vetoed =
    mechanicalBlocking ||
    flags.blocking.length > 0 ||
    judgeRuns.some((run) => dimensionsBelowMinimum(run, opts.perDimensionMinimum).length > 0);
  let result: GateResult;
  if (vetoed) {
    result = "fail";
  } else if (borderline && judgeRuns.length === 1) {
    result = humanReview?.decision ?? "unsettled";
  } else {
    result = overall >= opts.threshold ? "pass" : "fail";
  }

  const borderlineRecord = {
    state: judgeRuns.length === 3 ? "median_of_3" : humanReview !== undefined ? "human_review" : "unsettled",
    runs: judgeRuns.map((run, i) => ({
      run: i + 1,
      overall: computeOverall(run.dimensions),
      dimensions: { ...run.dimensions },
    })),
    ...(judgeRuns.length === 3 ? { median_run: medianRun } : {}),
    ...(humanReview !== undefined ? { human_review: humanReview } : {}),
  };

  const generatorArtifact = relative(dirname(opts.outPath), opts.artifactPath);

  const evidence: Record<string, unknown> = {
    gate: "comprehension-asbuilt",
    spec_id: opts.specId,
    diff_range: opts.diffRange,
    diff_sha: opts.diffSha,
    graph_manifest_hash: graphManifestHash,
    mode: "shadow",
    mechanical,
    generator: { model: opts.generatorModel, artifact: generatorArtifact, artifact_sha256: artifactSha },
    judge: {
      model: opts.judgeModel,
      dispatch_record: "judge-dispatch.md",
      blinded: true,
    },
    weights: WEIGHTS,
    dimensions: judge.dimensions,
    overall,
    threshold: opts.threshold,
    per_dimension_minimum: opts.perDimensionMinimum,
    ...(borderline ? { borderline: borderlineRecord } : {}),
    result,
    result_stamped_by: "invoker",
    flags,
    reasoning: judge.reasoning,
  };

  if (graphUnavailable) {
    evidence.graph_unavailable = true;
  }

  return { evidence, result };
}

export const CLI_USAGE =
  "bun asbuilt/src/evidence.ts --artifact <p> (--mechanical <p.json> | --graph-unavailable) --judge <p.yml> [--judge-reruns <p2.yml,p3.yml> | --human-review <p.yml>] --spec-id SPEC-NNN --diff-range <r> --diff-sha <sha> [--manifest <p>] --threshold <n> --per-dimension-minimum <n> --generator-model <s> --judge-model <s> --out <p>";

// CLI entry guard — no module-level side effects (importing this file for
// tests must never trigger a CLI run; see claw-8cjf.2 / extract.ts).
if (import.meta.main) {
  const artifactPath = argValue("--artifact");
  const mechanicalPath = argValue("--mechanical");
  const graphUnavailableFlag = hasFlag("--graph-unavailable");
  const judgePath = argValue("--judge");
  const judgeRerunsRaw = argValue("--judge-reruns");
  const humanReviewPath = argValue("--human-review");
  const specId = argValue("--spec-id");
  const diffRange = argValue("--diff-range");
  const diffSha = argValue("--diff-sha");
  const manifestPath = argValue("--manifest");
  const thresholdRaw = argValue("--threshold");
  const perDimensionMinimumRaw = argValue("--per-dimension-minimum");
  const generatorModel = argValue("--generator-model");
  const judgeModel = argValue("--judge-model");
  const outPath = argValue("--out");

  if (
    !artifactPath ||
    !judgePath ||
    !specId ||
    !diffRange ||
    !diffSha ||
    !thresholdRaw ||
    !perDimensionMinimumRaw ||
    !generatorModel ||
    !judgeModel ||
    !outPath ||
    (!graphUnavailableFlag && !mechanicalPath)
  ) {
    console.error(CLI_USAGE);
    console.error("  Note: --manifest is ignored under --graph-unavailable — graph_manifest_hash is always written null.");
    console.error("  Exit codes: 0 = evidence assembled (see stdout for result=pass|fail|unsettled); 2 = usage or contract error.");
    process.exit(2);
  }

  const opts: AssembleOptions = {
    artifactPath,
    judgePath,
    specId,
    diffRange,
    diffSha,
    threshold: Number(thresholdRaw),
    perDimensionMinimum: Number(perDimensionMinimumRaw),
    generatorModel,
    judgeModel,
    outPath,
    ...(judgeRerunsRaw !== undefined ? { judgeRerunPaths: judgeRerunsRaw.split(",") } : {}),
    ...(humanReviewPath !== undefined ? { humanReviewPath } : {}),
    ...(manifestPath !== undefined ? { manifestPath } : {}),
    ...(graphUnavailableFlag ? { graphUnavailable: true as const } : { mechanicalPath }),
  };

  try {
    const { evidence, result } = assembleEvidence(opts);
    mkdirSync(dirname(outPath), { recursive: true });
    const yamlText = stringify(evidence);
    writeFileSync(outPath, yamlText.endsWith("\n") ? yamlText : `${yamlText}\n`);
    // Exit 0 means "evidence was assembled" — pass/fail is a property of the
    // recorded evidence (see stdout), not of the CLI invocation. Only an
    // assembler/contract error (blinding violation, invalid dims, unreadable
    // input) exits non-zero, via the catch below.
    console.log(`Wrote ${outPath} (result=${result})`);
    if (result === "unsettled") {
      console.log(
        `borderline=true (overall ${evidence.overall} is within 0.7 of ${opts.threshold}): not a verdict. Re-judge twice and pass --judge-reruns, or pass --human-review`,
      );
    }
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
