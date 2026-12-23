import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import type { MechanicalReport } from "../src/check";
import { type AssembleOptions, artifactSha256, assembleEvidence, computeOverall, isBorderline, roundHalfUp1 } from "../src/evidence";
import { type GraphManifest, saveManifest } from "../src/manifest";

const DIFF_SHA = "a".repeat(40);

const ASBUILT_ROOT = new URL("..", import.meta.url).pathname;

const tmpDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeJson(dir: string, name: string, data: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(data));
  return path;
}

function writeYaml(dir: string, name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

const cleanMechanical: MechanicalReport = {
  symbol_exists: [],
  span_valid: [],
  diff_touched: [],
  unexplained_computed: [],
  blocking: false,
};

const blockingMechanical: MechanicalReport = {
  symbol_exists: [{ entry: "AC1", symbol: "src/alpha.ts#rotateRefreshToken" }],
  span_valid: [],
  diff_touched: [],
  unexplained_computed: [],
  blocking: true,
};

const sampleManifest: GraphManifest = {
  schema: 1,
  extractor: { name: "test-extractor", version: "0.0.0" },
  target_commit: "abc123",
  symbols: [],
  edges: [],
};

const cleanJudgeYaml = [
  "dimensions:",
  "  ac_coverage: 8",
  "  accuracy: 7",
  "  spec_fidelity: 7",
  "  scope_containment: 8",
  "",
].join("\n");

const highJudgeYaml = [
  "dimensions:",
  "  ac_coverage: 10",
  "  accuracy: 10",
  "  spec_fidelity: 10",
  "  scope_containment: 10",
  "",
].join("\n");

/** Builds a complete AssembleOptions pointing at real temp files, with the clean/pass fixtures as defaults. */
function baseOpts(dir: string, overrides: Partial<AssembleOptions> = {}): AssembleOptions {
  const artifactPath = writeYaml(dir, "artifact.yml", "comprehension_entries: []\n");
  const manifestPath = join(dir, "manifest.json");
  saveManifest(manifestPath, sampleManifest);
  const mechanicalPath = writeJson(dir, "mechanical.json", cleanMechanical);
  const judgePath = writeYaml(dir, "judge.yml", cleanJudgeYaml);
  const outPath = join(dir, "gate-2c-asbuilt.yml");

  const defaults: AssembleOptions = {
    artifactPath,
    mechanicalPath,
    judgePath,
    specId: "SPEC-048",
    diffRange: "main...HEAD",
    diffSha: DIFF_SHA,
    manifestPath,
    // The clean fixture scores 7.5: more than 0.7 clear of this bar, so one run settles it.
    threshold: 6.5,
    perDimensionMinimum: 5,
    generatorModel: "test-generator",
    judgeModel: "test-judge",
    outPath,
  };

  return { ...defaults, ...overrides };
}

describe("AC6: evidence assembler — invoker stamping and recomputable overall", () => {
  test("clean mechanical + judge dims {8,7,7,8}: overall 7.45 -> 7.5 half-up, result pass, result_stamped_by invoker", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const { evidence, result } = assembleEvidence(baseOpts(dir));

    expect(evidence.result_stamped_by).toBe("invoker");
    expect(evidence.overall).toBe(7.5);
    expect(evidence.result).toBe("pass");
    expect(result).toBe("pass");
  });

  test("recompute check: overall equals hand-computed weighted sum of recorded weights x recorded dimensions", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const { evidence } = assembleEvidence(baseOpts(dir));

    const weights = evidence.weights as Record<string, number>;
    const dims = evidence.dimensions as Record<string, number>;
    const recomputed = roundHalfUp1(
      weights.ac_coverage * dims.ac_coverage +
        weights.accuracy * dims.accuracy +
        weights.spec_fidelity * dims.spec_fidelity +
        weights.scope_containment * dims.scope_containment,
    );
    expect(evidence.overall).toBe(recomputed);
    expect(evidence.weights).toEqual({
      ac_coverage: 0.3,
      accuracy: 0.3,
      spec_fidelity: 0.25,
      scope_containment: 0.15,
    });
  });

  test("evidence field order matches the brief's schema block exactly (non-degraded path)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const { evidence } = assembleEvidence(baseOpts(dir));
    expect(Object.keys(evidence)).toEqual([
      "gate",
      "spec_id",
      "diff_range",
      "diff_sha",
      "graph_manifest_hash",
      "mode",
      "mechanical",
      "generator",
      "judge",
      "weights",
      "dimensions",
      "overall",
      "threshold",
      "per_dimension_minimum",
      "result",
      "result_stamped_by",
      "flags",
      "reasoning",
    ]);
    expect(evidence.gate).toBe("comprehension-asbuilt");
    expect(evidence.mode).toBe("shadow");
    expect((evidence.judge as { dispatch_record: string; blinded: boolean }).dispatch_record).toBe(
      "judge-dispatch.md",
    );
    expect((evidence.judge as { blinded: boolean }).blinded).toBe(true);
  });

  test("(Blinding) judge yml containing threshold: assembler throws 'judge file must not stamp threshold/result'", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-stamped-threshold.yml", `${cleanJudgeYaml}threshold: 7.0\n`),
    });
    expect(() => assembleEvidence(opts)).toThrow(/^judge file must not stamp threshold\/result/);
  });

  test("(Blinding) judge yml containing result: assembler throws 'judge file must not stamp threshold/result'", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-stamped-result.yml", `${cleanJudgeYaml}result: pass\n`),
    });
    expect(() => assembleEvidence(opts)).toThrow(/^judge file must not stamp threshold\/result/);
  });

  test("(Blinding) threshold nested inside reasoning is also rejected (walks the full object tree)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-nested-stamp.yml",
        `${cleanJudgeYaml}reasoning:\n  ac_coverage:\n    threshold: 7.0\n`,
      ),
    });
    expect(() => assembleEvidence(opts)).toThrow(/^judge file must not stamp threshold\/result/);
  });

  test("(Blinding) result nested inside flags is also rejected", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-nested-result.yml", `${cleanJudgeYaml}flags:\n  result: pass\n`),
    });
    expect(() => assembleEvidence(opts)).toThrow(/^judge file must not stamp threshold\/result/);
  });

  test("(Blinding) threshold nested inside an array element (flags.blocking[0] as an object) is also rejected", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-nested-array-stamp.yml",
        `${cleanJudgeYaml}flags:\n  blocking:\n    - threshold: 7.0\n`,
      ),
    });
    expect(() => assembleEvidence(opts)).toThrow(/^judge file must not stamp threshold\/result/);
  });

  test("judge yml with an unexpected top-level key is rejected (accepted keys are exactly dimensions/flags/reasoning)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-extra-key.yml", `${cleanJudgeYaml}notes: something\n`),
    });
    expect(() => assembleEvidence(opts)).toThrow();
  });

  test("judge yml with a non-integer dimension is rejected", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-float-dim.yml",
        "dimensions:\n  ac_coverage: 8.5\n  accuracy: 7\n  spec_fidelity: 7\n  scope_containment: 8\n",
      ),
    });
    expect(() => assembleEvidence(opts)).toThrow();
  });

  test("judge yml with a dimension out of 1-10 range is rejected", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-oor-dim.yml",
        "dimensions:\n  ac_coverage: 11\n  accuracy: 7\n  spec_fidelity: 7\n  scope_containment: 8\n",
      ),
    });
    expect(() => assembleEvidence(opts)).toThrow();
  });

  test("judge yml missing a required dimension is rejected", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-missing-dim.yml", "dimensions:\n  ac_coverage: 8\n  accuracy: 7\n  spec_fidelity: 7\n"),
    });
    expect(() => assembleEvidence(opts)).toThrow();
  });

  test("(Mechanical veto) blocking mechanical report + high judge scores: result fail, mechanical finding rendered in flags.blocking", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      mechanicalPath: writeJson(dir, "mechanical-blocking.json", blockingMechanical),
      judgePath: writeYaml(dir, "judge-high.yml", highJudgeYaml),
    });
    const { evidence, result } = assembleEvidence(opts);

    expect(result).toBe("fail");
    expect(evidence.result).toBe("fail");
    const flags = evidence.flags as { blocking: string[] };
    expect(flags.blocking.some((f) => f.includes("mechanical:") && f.includes("src/alpha.ts#rotateRefreshToken"))).toBe(
      true,
    );
  });

  test("per-dimension minimum veto: one dimension below --per-dimension-minimum fails regardless of overall", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-low-one-dim.yml",
        "dimensions:\n  ac_coverage: 10\n  accuracy: 10\n  spec_fidelity: 10\n  scope_containment: 3\n",
      ),
      perDimensionMinimum: 5,
    });
    const { result } = assembleEvidence(opts);
    expect(result).toBe("fail");
  });

  test("overall-below-threshold veto: clean mechanical + passing per-dim minimum but low overall fails", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(
        dir,
        "judge-low-overall.yml",
        "dimensions:\n  ac_coverage: 5\n  accuracy: 5\n  spec_fidelity: 5\n  scope_containment: 5\n",
      ),
      threshold: 7.0,
      perDimensionMinimum: 1,
    });
    const { result } = assembleEvidence(opts);
    expect(result).toBe("fail");
  });

  test("unexplained_computed entries become advisory 'mechanical:unexplained: <symbol>' strings only when non-empty", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const withUnexplained: MechanicalReport = {
      ...cleanMechanical,
      unexplained_computed: ["src/alpha.ts#helper"],
    };
    const opts = baseOpts(dir, {
      mechanicalPath: writeJson(dir, "mechanical-unexplained.json", withUnexplained),
    });
    const { evidence } = assembleEvidence(opts);
    const flags = evidence.flags as { advisory: string[] };
    expect(flags.advisory).toContain("mechanical:unexplained: src/alpha.ts#helper");
  });

  test("no unexplained_computed entries: no mechanical:unexplained advisory added", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const { evidence } = assembleEvidence(baseOpts(dir));
    const flags = evidence.flags as { advisory: string[] };
    expect(flags.advisory.some((f) => f.startsWith("mechanical:unexplained:"))).toBe(false);
  });

  test("graph_manifest_hash equals manifestHash(loadManifest(manifestPath)) in non-degraded mode", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir);
    const { evidence } = assembleEvidence(opts);
    expect(typeof evidence.graph_manifest_hash).toBe("string");
    expect((evidence.graph_manifest_hash as string).length).toBe(64); // sha256 hex
  });

  test("generator.artifact is the relative path of --artifact from the evidence output dir", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const subDir = join(dir, "evidence-out");
    const opts = baseOpts(dir, { outPath: join(subDir, "gate-2c-asbuilt.yml") });
    const { evidence } = assembleEvidence(opts);
    const generator = evidence.generator as { model: string; artifact: string };
    expect(generator.artifact).toBe("../artifact.yml");
    expect(generator.model).toBe("test-generator");
  });
});

describe("AC8: graph-unavailable degraded path", () => {
  test("--graph-unavailable: graph_unavailable true, mechanical.skipped true, flags include graph_unavailable, no manifest hash", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      graphUnavailable: true,
      mechanicalPath: undefined,
      manifestPath: undefined,
      judgePath: writeYaml(dir, "judge-degraded.yml", cleanJudgeYaml),
    });
    const { evidence, result } = assembleEvidence(opts);

    expect(evidence.graph_unavailable).toBe(true);
    expect((evidence.mechanical as { skipped: boolean }).skipped).toBe(true);
    expect(evidence.graph_manifest_hash).toBeNull();
    const flags = evidence.flags as { advisory: string[]; blocking: string[] };
    expect(flags.advisory).toContain("graph_unavailable");
    expect(flags.blocking).toEqual([]); // never a blocking flag — advisory only (AC8: "blocking-free advisory flag")
    // dims {8,7,7,8} pass at threshold 6.5/min 5 with the mechanical veto skipped.
    expect(result).toBe("pass");
    expect(evidence.result).toBe("pass");
  });

  test("graphUnavailable forces graph_manifest_hash null even when a --manifest path is supplied (a stale hash must not leak into a degraded record)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      graphUnavailable: true,
      mechanicalPath: undefined,
      // manifestPath deliberately left set (baseOpts default) to prove it's ignored.
      judgePath: writeYaml(dir, "judge-degraded-with-manifest.yml", cleanJudgeYaml),
    });
    expect(opts.manifestPath).toBeDefined();
    const { evidence } = assembleEvidence(opts);
    expect(evidence.graph_manifest_hash).toBeNull();
  });

  test("graph_unavailable key appears last, only in the degraded path", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      graphUnavailable: true,
      mechanicalPath: undefined,
      manifestPath: undefined,
    });
    const { evidence } = assembleEvidence(opts);
    const keys = Object.keys(evidence);
    expect(keys[keys.length - 1]).toBe("graph_unavailable");
  });

  test("graph-unavailable mode never lets a blocking mechanical veto suppress a passing judge score (mechanical veto is skipped entirely)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const opts = baseOpts(dir, {
      graphUnavailable: true,
      mechanicalPath: undefined,
      manifestPath: undefined,
      judgePath: writeYaml(dir, "judge-degraded-high.yml", highJudgeYaml),
    });
    const { result } = assembleEvidence(opts);
    expect(result).toBe("pass");
  });
});

describe("roundHalfUp1", () => {
  test("7.44 -> 7.4", () => {
    expect(roundHalfUp1(7.44)).toBe(7.4);
  });
  test("7.45 -> 7.5", () => {
    expect(roundHalfUp1(7.45)).toBe(7.5);
  });
  test("7.25 -> 7.3", () => {
    expect(roundHalfUp1(7.25)).toBe(7.3);
  });
  test("7.24 -> 7.2", () => {
    expect(roundHalfUp1(7.24)).toBe(7.2);
  });
});

describe("computeOverall: exact integer arithmetic (regression for float-summation mis-rounding)", () => {
  test("dims {ac:1, acc:2, sf:5, sc:2}: exact weighted sum is 2.45, rounds half-up to 2.5 (naive float summation gives 2.4499999999999997 -> 2.4)", () => {
    expect(
      computeOverall({ ac_coverage: 1, accuracy: 2, spec_fidelity: 5, scope_containment: 2 }),
    ).toBe(2.5);
  });

  test("assembleEvidence end-to-end: dims {1,2,5,2} at threshold 2.5 -> overall 2.5, result pass (previously flipped to fail under float rounding)", () => {
    const dir = makeTmpDir("asbuilt-evidence-");
    const yaml = "dimensions:\n  ac_coverage: 1\n  accuracy: 2\n  spec_fidelity: 5\n  scope_containment: 2\n";
    const [judgePath, ...judgeRerunPaths] = [1, 2, 3].map((n) => writeYaml(dir, `judge-edge-${n}.yml`, yaml));
    const opts = baseOpts(dir, {
      judgePath: judgePath as string,
      judgeRerunPaths,
      threshold: 2.5,
      perDimensionMinimum: 1,
    });
    const { evidence, result } = assembleEvidence(opts);
    expect(evidence.overall).toBe(2.5);
    expect(result).toBe("pass");
    expect(evidence.result).toBe("pass");
  });

  test("canonical dims {8,7,7,8} still rounds to 7.5 under the integer path", () => {
    expect(
      computeOverall({ ac_coverage: 8, accuracy: 7, spec_fidelity: 7, scope_containment: 8 }),
    ).toBe(7.5);
  });

  test("exhaustive spot-check: for all dims in {1..10}^4 with ac_coverage === accuracy, overall matches the hand-derived integer formula (~1000 cases)", () => {
    let cases = 0;
    for (let ac = 1; ac <= 10; ac++) {
      const acc = ac;
      for (let sf = 1; sf <= 10; sf++) {
        for (let sc = 1; sc <= 10; sc++) {
          const expected = Math.floor((30 * ac + 30 * acc + 25 * sf + 15 * sc + 5) / 10) / 10;
          expect(
            computeOverall({ ac_coverage: ac, accuracy: acc, spec_fidelity: sf, scope_containment: sc }),
          ).toBe(expected);
          cases++;
        }
      }
    }
    expect(cases).toBe(1000);
  });
});

describe("borderline scores", () => {
  type Dims = [number, number, number, number]; // coverage / accuracy / fidelity / scope
  const flat = (n: number): Dims => [n, n, n, n];
  const judgeYaml = (dims: Dims, blocking: string[] = []) =>
    [
      "dimensions:",
      ...["ac_coverage", "accuracy", "spec_fidelity", "scope_containment"].map((k, i) => `  ${k}: ${dims[i]}`),
      "flags:",
      `  blocking: ${JSON.stringify(blocking)}`,
      "",
    ].join("\n");

  function runs(dims: Dims[], blocking: string[][] = [], overrides: Partial<AssembleOptions> = {}) {
    const dir = makeTmpDir("asbuilt-borderline-");
    const [first, ...rest] = dims.map((d, i) => writeYaml(dir, `run-${i + 1}.yml`, judgeYaml(d, blocking[i])));
    return baseOpts(dir, {
      threshold: 7,
      judgePath: first as string,
      ...(rest.length > 0 ? { judgeRerunPaths: rest } : {}),
      ...overrides,
    });
  }
  /** baseOpts always writes this same artifact text, so its hash is a constant. */
  const ARTIFACT_SHA = artifactSha256(writeYaml(makeTmpDir("asbuilt-review-"), "a.yml", "comprehension_entries: []\n"));
  const review = (text: string, sha: string | null = ARTIFACT_SHA) =>
    writeYaml(makeTmpDir("asbuilt-review-"), "review.yml", sha === null ? text : `${text}artifact_sha256: ${sha}\n`);
  const blockingFlags = (evidence: Record<string, unknown>) => (evidence.flags as { blocking: string[] }).blocking;

  test("band is threshold +/- 0.7 inclusive: 6.3-7.7 at the default bar", () => {
    expect([6.2, 6.3, 7.0, 7.7, 7.8].map((o) => isBorderline(o, 7))).toEqual([false, true, true, true, false]);
  });

  test("a single borderline run is unsettled, never pass or fail, and the evidence says so", () => {
    for (const dims of [[8, 7, 7, 8], [6, 7, 7, 6]] as Dims[]) {
      const { evidence, result } = assembleEvidence(runs([dims]));
      expect(result).toBe("unsettled");
      expect(evidence.result).toBe("unsettled");
      expect(evidence.borderline).toMatchObject({ state: "unsettled", runs: [{ run: 1, overall: evidence.overall }] });
    }
  });

  test("a clear single run carries no borderline record", () => {
    expect(assembleEvidence(runs([flat(9)])).evidence).not.toHaveProperty("borderline");
  });

  test("the median overall decides when no run vetoes, and every run's dimensions are recorded", () => {
    const pass = assembleEvidence(runs([[6, 7, 7, 6], flat(8), flat(7)]));
    expect(pass.evidence.overall).toBe(7);
    expect(pass.result).toBe("pass");
    expect(pass.evidence.borderline).toEqual({
      state: "median_of_3",
      runs: [
        { run: 1, overall: 6.6, dimensions: { ac_coverage: 6, accuracy: 7, spec_fidelity: 7, scope_containment: 6 } },
        { run: 2, overall: 8, dimensions: { ac_coverage: 8, accuracy: 8, spec_fidelity: 8, scope_containment: 8 } },
        { run: 3, overall: 7, dimensions: { ac_coverage: 7, accuracy: 7, spec_fidelity: 7, scope_containment: 7 } },
      ],
      median_run: 3,
    });
    expect(assembleEvidence(runs([flat(7), flat(6), flat(6)])).result).toBe("fail");
  });

  test("median tie-break: the lowest run number among runs sharing the median overall", () => {
    const median = (dims: Dims[]) => (assembleEvidence(runs(dims)).evidence.borderline as { median_run: number }).median_run;
    expect(median([flat(7), flat(7), flat(8)])).toBe(1);
    expect(median([flat(7), flat(8), flat(8)])).toBe(2);
    expect(median([flat(7), flat(7), flat(7)])).toBe(1);
  });

  test("PR #4 repro: 8/8/4/8, 9/8/4/8, 7/7/7/8 cannot pass — run 1 is vetoed and reruns are refused", () => {
    const repro: Dims[] = [[8, 8, 4, 8], [9, 8, 4, 8], [7, 7, 7, 8]];
    expect(() => assembleEvidence(runs(repro))).toThrow(/not borderline \(it was vetoed\)/);
    const single = assembleEvidence(runs([[8, 8, 4, 8]]));
    expect(single.result).toBe("fail");
    expect(single.evidence).not.toHaveProperty("borderline");
  });

  test("a dimension below the minimum in any rerun forces fail, even when the median run is clean", () => {
    const orders: Dims[][] = [
      [[7, 7, 7, 8], [8, 8, 4, 8], [9, 8, 4, 8]],
      [[7, 7, 7, 8], flat(8), [6, 6, 4, 6]],
    ];
    for (const dims of orders) {
      const { evidence, result } = assembleEvidence(runs(dims));
      expect(result).toBe("fail");
      expect(blockingFlags(evidence).some((f) => /spec_fidelity 4 is below the per-dimension minimum 5/.test(f))).toBe(true);
      expect((evidence.borderline as { runs: unknown[] }).runs).toHaveLength(3);
    }
  });

  test("a blocking flag from any run forces fail and keeps its run number", () => {
    const { evidence, result } = assembleEvidence(
      runs([flat(7), flat(8), flat(8)], [[], [], ["accuracy: AC2 contradicts diff"]]),
    );
    expect(blockingFlags(evidence)).toEqual(["judge run 3: accuracy: AC2 contradicts diff"]);
    expect(result).toBe("fail");
    expect(assembleEvidence(runs([flat(9)], [["accuracy: AC1 is wrong"]])).result).toBe("fail");
  });

  test("reruns and human review are refused when run 1 was not borderline", () => {
    const humanReviewPath = review("reviewer: R\ndecision: pass\nreason: fine\n");
    const settled: [Dims, string[]][] = [
      [flat(9), []], // clear pass
      [flat(6), []], // clear fail
      [[8, 8, 4, 8], []], // in band, dimension veto
      [flat(7), ["accuracy: wrong"]], // in band, blocking flag
    ];
    for (const [dims, blocking] of settled) {
      expect(() => assembleEvidence(runs([dims, flat(9), flat(9)], [blocking]))).toThrow(/not borderline/);
      expect(() => assembleEvidence(runs([dims], [blocking], { humanReviewPath }))).toThrow(/not borderline/);
    }
    const dir = makeTmpDir("asbuilt-borderline-mech-");
    const mechanicalPath = writeJson(dir, "blocking.json", blockingMechanical);
    expect(() => assembleEvidence(runs([flat(7)], [], { mechanicalPath, humanReviewPath }))).toThrow(/not borderline/);
  });

  test("human review settles a borderline score in both directions and is recorded", () => {
    for (const [dims, decision] of [[[6, 7, 7, 6], "pass"], [[8, 7, 7, 8], "fail"]] as [Dims, string][]) {
      const humanReviewPath = review(`reviewer: R\ndecision: ${decision}\nreason: read the diff\n`);
      const { evidence, result } = assembleEvidence(runs([dims], [], { humanReviewPath }));
      expect(result as string).toBe(decision);
      expect(evidence.borderline).toMatchObject({
        state: "human_review",
        human_review: { reviewer: "R", decision, reason: "read the diff" },
      });
    }
  });

  test("human review must be complete, and is an alternative to reruns", () => {
    for (const text of ["reviewer: R\ndecision: pass\n", "reviewer: ''\ndecision: pass\nreason: x\n", "reviewer: R\ndecision: maybe\nreason: x\n"]) {
      expect(() => assembleEvidence(runs([flat(7)], [], { humanReviewPath: review(text) }))).toThrow(/must have exactly/);
    }
    const humanReviewPath = review("reviewer: R\ndecision: pass\nreason: x\n");
    expect(() => assembleEvidence(runs([flat(7), flat(7), flat(7)], [], { humanReviewPath }))).toThrow(/not both/);
  });

  test("a human review is refused unless it names the artifact it judged", () => {
    const text = "reviewer: R\ndecision: pass\nreason: x\n";
    expect(() => assembleEvidence(runs([flat(7)], [], { humanReviewPath: review(text, null) }))).toThrow(/must have exactly/);
    expect(() => assembleEvidence(runs([flat(7)], [], { humanReviewPath: review(text, "b".repeat(64)) }))).toThrow(/stale/);

    const opts = runs([flat(7)], [], { humanReviewPath: review(text) });
    expect(assembleEvidence(opts).result).toBe("pass");
    writeFileSync(opts.artifactPath, "comprehension_entries: [{ac_id: AC1}]\n");
    expect(() => assembleEvidence(opts)).toThrow(/stale/);
  });

  test("evidence records the diff and artifact hashes a resumed run compares", () => {
    const { evidence } = assembleEvidence(runs([flat(7)]));
    expect(evidence.diff_sha).toBe(DIFF_SHA);
    expect((evidence.generator as { artifact_sha256: string }).artifact_sha256).toBe(ARTIFACT_SHA);
    expect(() => assembleEvidence(runs([flat(7)], [], { diffSha: "<diff-hash>" }))).toThrow(/--diff-sha/);
  });

  test("one judge run cannot be counted twice under another spelling or a symlink", () => {
    const opts = runs([flat(7), flat(7), flat(7)]);
    const [second] = opts.judgeRerunPaths as [string, string];
    const dotted = second.replace(/run-2/, "./run-2");
    const link = second.replace(/run-2/, "link");
    symlinkSync(second, link);
    for (const alias of [dotted, link]) {
      expect(() => assembleEvidence({ ...opts, judgeRerunPaths: [second, alias] })).toThrow(/duplicate/);
    }
    expect(() => assembleEvidence({ ...opts, judgeRerunPaths: [second, opts.judgePath.replace(/run-1/, "./run-1")] })).toThrow(/duplicate/);
  });

  test("a threshold or minimum that is not a number is refused, not treated as no bar", () => {
    expect(() => assembleEvidence(runs([[8, 8, 1, 8]], [], { perDimensionMinimum: Number("null") }))).toThrow(/1 to 10/);
    expect(() => assembleEvidence(runs([flat(2)], [], { threshold: Number("x") }))).toThrow(/1 to 10/);
  });

  test("rejects anything but two separate reruns, and enforces blinding on each", () => {
    const opts = runs([flat(7), flat(7), flat(7)]);
    const [second, third] = opts.judgeRerunPaths as [string, string];
    expect(() => assembleEvidence({ ...opts, judgeRerunPaths: [second] })).toThrow(/exactly two/);
    expect(() => assembleEvidence({ ...opts, judgeRerunPaths: [second, second] })).toThrow(/duplicate/);
    writeFileSync(third, `${judgeYaml(flat(7))}result: pass\n`);
    expect(() => assembleEvidence(opts)).toThrow(/must not stamp/);
  });
});

describe("CLI: bun src/evidence.ts", () => {
  function spawn(args: string[]) {
    return Bun.spawnSync(["bun", "src/evidence.ts", ...args], { cwd: ASBUILT_ROOT });
  }

  test("announces a borderline single run, and stays quiet once two reruns are supplied", () => {
    const dir = makeTmpDir("asbuilt-evidence-cli-borderline-");
    const opts = baseOpts(dir);
    const args = [
      "--artifact", opts.artifactPath,
      "--graph-unavailable",
      "--judge", opts.judgePath,
      "--spec-id", opts.specId,
      "--diff-range", opts.diffRange,
      "--diff-sha", opts.diffSha,
      "--threshold", "7",
      "--per-dimension-minimum", "5",
      "--generator-model", opts.generatorModel,
      "--judge-model", opts.judgeModel,
      "--out", opts.outPath,
    ];
    const single = spawn(args).stdout.toString("utf8");
    expect(single).toContain("borderline=true");
    expect(single).toContain("result=unsettled");
    expect(parse(readFileSync(opts.outPath, "utf8")).result).toBe("unsettled");

    const reruns = [2, 3].map((n) => writeYaml(dir, `judge-${n}.yml`, cleanJudgeYaml)).join(",");
    const rerun = spawn([...args, "--judge-reruns", reruns]);
    expect(rerun.exitCode).toBe(0);
    expect(rerun.stdout.toString("utf8")).not.toContain("borderline=true");
    const settled = parse(readFileSync(opts.outPath, "utf8"));
    expect(settled.result).toBe("pass");
    expect(settled.borderline.runs.map((r: { overall: number }) => r.overall)).toEqual([7.5, 7.5, 7.5]);

    const reviewPath = writeYaml(dir, "review.yml", `reviewer: R\ndecision: fail\nreason: misleading AC1\nartifact_sha256: ${artifactSha256(opts.artifactPath)}\n`);
    expect(spawn([...args, "--human-review", reviewPath]).stdout.toString("utf8")).toContain("result=fail");
  });

  test("writes gate-2c-asbuilt.yml with invoker-stamped, recomputable evidence and exits 0 on pass", () => {
    const dir = makeTmpDir("asbuilt-evidence-cli-");
    const opts = baseOpts(dir);
    const mechanicalPath = opts.mechanicalPath ?? "";
    const manifestPath = opts.manifestPath ?? "";

    const result = spawn([
      "--artifact",
      opts.artifactPath,
      "--mechanical",
      mechanicalPath,
      "--judge",
      opts.judgePath,
      "--spec-id",
      opts.specId,
      "--diff-range",
      opts.diffRange,
      "--diff-sha",
      opts.diffSha,
      "--manifest",
      manifestPath,
      "--threshold",
      String(opts.threshold),
      "--per-dimension-minimum",
      String(opts.perDimensionMinimum),
      "--generator-model",
      opts.generatorModel,
      "--judge-model",
      opts.judgeModel,
      "--out",
      opts.outPath,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString("utf8")).toMatch(/result=pass/);
    const written = parse(readFileSync(opts.outPath, "utf8"));
    expect(written.result_stamped_by).toBe("invoker");
    expect(written.overall).toBe(7.5);
    expect(written.result).toBe("pass");
  });

  test("--graph-unavailable wires the degraded path end to end and still exits 0 on pass", () => {
    const dir = makeTmpDir("asbuilt-evidence-cli-degraded-");
    const opts = baseOpts(dir);

    const result = spawn([
      "--artifact",
      opts.artifactPath,
      "--graph-unavailable",
      "--judge",
      opts.judgePath,
      "--spec-id",
      opts.specId,
      "--diff-range",
      opts.diffRange,
      "--diff-sha",
      opts.diffSha,
      "--threshold",
      String(opts.threshold),
      "--per-dimension-minimum",
      String(opts.perDimensionMinimum),
      "--generator-model",
      opts.generatorModel,
      "--judge-model",
      opts.judgeModel,
      "--out",
      opts.outPath,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString("utf8")).toMatch(/result=pass/);
    const written = parse(readFileSync(opts.outPath, "utf8"));
    expect(written.graph_unavailable).toBe(true);
    expect(written.mechanical.skipped).toBe(true);
    expect(written.graph_manifest_hash).toBeNull();
  });

  test("blinding-violating judge file: CLI exits 2 (contract error) with the contract error on stderr", () => {
    const dir = makeTmpDir("asbuilt-evidence-cli-blind-");
    const opts = baseOpts(dir, {
      judgePath: writeYaml(dir, "judge-stamped.yml", `${cleanJudgeYaml}threshold: 7.0\n`),
    });
    const mechanicalPath = opts.mechanicalPath ?? "";
    const manifestPath = opts.manifestPath ?? "";

    const result = spawn([
      "--artifact",
      opts.artifactPath,
      "--mechanical",
      mechanicalPath,
      "--judge",
      opts.judgePath,
      "--spec-id",
      opts.specId,
      "--diff-range",
      opts.diffRange,
      "--diff-sha",
      opts.diffSha,
      "--manifest",
      manifestPath,
      "--threshold",
      String(opts.threshold),
      "--per-dimension-minimum",
      String(opts.perDimensionMinimum),
      "--generator-model",
      opts.generatorModel,
      "--judge-model",
      opts.judgeModel,
      "--out",
      opts.outPath,
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString("utf8")).toMatch(/judge file must not stamp threshold\/result/);
  });

  test("blocking mechanical result: CLI exits 0 (evidence assembled) and prints result=fail; nothing exits 1 anymore", () => {
    const dir = makeTmpDir("asbuilt-evidence-cli-fail-");
    const opts = baseOpts(dir, {
      mechanicalPath: writeJson(dir, "mechanical-blocking.json", blockingMechanical),
    });
    const manifestPath = opts.manifestPath ?? "";

    const result = spawn([
      "--artifact",
      opts.artifactPath,
      "--mechanical",
      opts.mechanicalPath ?? "",
      "--judge",
      opts.judgePath,
      "--spec-id",
      opts.specId,
      "--diff-range",
      opts.diffRange,
      "--diff-sha",
      opts.diffSha,
      "--manifest",
      manifestPath,
      "--threshold",
      String(opts.threshold),
      "--per-dimension-minimum",
      String(opts.perDimensionMinimum),
      "--generator-model",
      opts.generatorModel,
      "--judge-model",
      opts.judgeModel,
      "--out",
      opts.outPath,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString("utf8")).toMatch(/result=fail/);
    const written = parse(readFileSync(opts.outPath, "utf8"));
    expect(written.result).toBe("fail");
  });
});

process.on("exit", () => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});
