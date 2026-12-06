import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import {
  AFFORDABILITY_TASK_CATEGORIES,
  AffordabilityMeasurementSchema,
  affordabilityPilotReport,
  evaluateAffordabilityComparison,
  type AffordabilityMeasurement,
} from "./affordability.ts";

const decodeMeasurement = Schema.decodeUnknownSync(AffordabilityMeasurementSchema);

function measurement(
  mode: "manual" | "app",
  changes: Partial<AffordabilityMeasurement> = {},
): AffordabilityMeasurement {
  return {
    recordId: `${mode}-1`,
    comparisonId: "comparison-1",
    taskCategory: "small-fix",
    mode,
    source: mode === "manual" ? "manual-attested" : "app-recorded",
    taskFingerprint: "a".repeat(64),
    startingGitRef: "b".repeat(40),
    completionChecksFingerprint: "c".repeat(64),
    workflow: "direct",
    coverage: "complete",
    confounders: [],
    planIds: mode === "app" ? ["plan-1"] : [],
    quality: { accepted: true, regressions: 0 },
    counts: { turns: 2, retries: 1, corrections: 0, failedTurns: 1 },
    buckets: [
      {
        providerInstanceId: "codex",
        providerVersion: "0.153.4",
        providerModelId: "model-1",
        effort: "high",
        paymentMode: "subscription",
        quotaUnit: null,
        usage: {
          inputTokens: 800,
          outputTokens: 200,
          reasoningTokens: 100,
          cachedInputTokens: 600,
          cacheCreationTokens: null,
          totalTokens: 1000,
          costUsd: null,
          quotaUnits: null,
        },
      },
    ],
    elapsedMs: 3000,
    operatorMinutes: 2,
    recordedAt: "2026-10-03T00:00:00Z",
    ...changes,
  };
}

it("matches whole tasks including failed/retry turns without adding overlapping token counters", () => {
  const report = evaluateAffordabilityComparison([measurement("manual"), measurement("app")]);
  assert.equal(report.verdict, "pass");
  assert.deepEqual(report.buckets[0]?.metrics.totalTokens, { manual: 1000, app: 1000, delta: 0 });
  assert.equal(report.buckets[0]?.metrics.costUsd.manual, null);
});

it("fails a known increase and never offsets it using another provider bucket", () => {
  const manual = measurement("manual");
  const base = manual.buckets[0]!;
  const other = {
    ...base,
    providerInstanceId: "claude",
    usage: { ...base.usage, totalTokens: 10000 },
  };
  const report = evaluateAffordabilityComparison([
    { ...manual, buckets: [base, other] },
    measurement("app", {
      buckets: [
        { ...base, usage: { ...base.usage, totalTokens: 1001 } },
        { ...other, usage: { ...other.usage, totalTokens: 100 } },
      ],
    }),
  ]);
  assert.equal(report.verdict, "fail");
  assert.match(report.reasons.join(" "), /codex.*totalTokens increased/);
});

it("keeps unknown or partial consumption inconclusive even when visible totals are cheaper", () => {
  for (const coverage of ["partial", "unknown"] as const) {
    assert.equal(
      evaluateAffordabilityComparison([measurement("manual"), measurement("app", { coverage })])
        .verdict,
      "inconclusive",
    );
  }
  const app = measurement("app");
  assert.equal(
    evaluateAffordabilityComparison([
      measurement("manual"),
      {
        ...app,
        buckets: app.buckets.map((bucket) => ({
          ...bucket,
          usage: { ...bucket.usage, totalTokens: null },
        })),
      },
    ]).verdict,
    "inconclusive",
  );
});

it("labels mismatched task/start/checks/workflow/provider/model/version/effort as confounded", () => {
  const manual = measurement("manual");
  const app = measurement("app");
  const mutations: Partial<AffordabilityMeasurement>[] = [
    { taskFingerprint: "different-task" },
    { startingGitRef: "different-start" },
    { completionChecksFingerprint: "different-checks" },
    { workflow: "additional-review" },
    { confounders: ["untracked planning work"] },
    ...["providerInstanceId", "providerModelId", "providerVersion", "effort"].map((field) => ({
      buckets: app.buckets.map((bucket) => ({ ...bucket, [field]: "different" })),
    })),
    { buckets: app.buckets.map((bucket) => ({ ...bucket, providerVersion: null })) },
    { buckets: app.buckets.map((bucket) => ({ ...bucket, effort: null })) },
  ];
  for (const change of mutations)
    assert.equal(
      evaluateAffordabilityComparison([manual, { ...app, ...change }]).verdict,
      "inconclusive",
    );
  const unknownEffort = { ...app.buckets[0]!, effort: null };
  assert.equal(
    evaluateAffordabilityComparison([
      { ...manual, buckets: [unknownEffort] },
      { ...app, buckets: [unknownEffort] },
    ]).verdict,
    "inconclusive",
  );
});

it("requires comparable accepted quality rather than trading regressions for cheaper tokens", () => {
  assert.equal(
    evaluateAffordabilityComparison([
      measurement("manual"),
      measurement("app", {
        quality: { accepted: true, regressions: 1 },
      }),
    ]).verdict,
    "fail",
  );
  assert.equal(
    evaluateAffordabilityComparison([
      measurement("manual"),
      measurement("app", {
        quality: { accepted: false, regressions: 0 },
      }),
    ]).verdict,
    "fail",
  );
  assert.equal(
    evaluateAffordabilityComparison([
      measurement("manual"),
      measurement("app", {
        quality: { accepted: true, regressions: null },
      }),
    ]).verdict,
    "inconclusive",
  );
});

it("compares reported API spend and same-unit quota without pricing subscription tokens", () => {
  const manual = measurement("manual");
  const base = manual.buckets[0]!;
  const api = { ...base, paymentMode: "api" as const };
  assert.equal(
    evaluateAffordabilityComparison([
      { ...manual, buckets: [api] },
      measurement("app", { buckets: [api] }),
    ]).verdict,
    "inconclusive",
  );
  const paid = { ...api, usage: { ...api.usage, costUsd: 0.02 } };
  assert.equal(
    evaluateAffordabilityComparison([
      { ...manual, buckets: [paid] },
      measurement("app", { buckets: [{ ...paid, usage: { ...paid.usage, costUsd: 0.03 } }] }),
    ]).verdict,
    "fail",
  );
  const quota = { ...base, quotaUnit: "reported-credits", usage: { ...base.usage, quotaUnits: 1 } };
  assert.equal(
    evaluateAffordabilityComparison([
      { ...manual, buckets: [quota] },
      measurement("app", { buckets: [{ ...quota, quotaUnit: "messages" }] }),
    ]).verdict,
    "inconclusive",
  );
});

it("does not cherry-pick duplicates, omitted providers or manually supplied app receipts", () => {
  const manual = measurement("manual");
  const app = measurement("app");
  assert.equal(
    evaluateAffordabilityComparison([manual, app, { ...app, recordId: "app-2" }]).verdict,
    "inconclusive",
  );
  assert.equal(
    evaluateAffordabilityComparison([manual, { ...app, source: "manual-attested" }]).verdict,
    "inconclusive",
  );
  assert.equal(
    evaluateAffordabilityComparison([manual, { ...app, buckets: [] }]).verdict,
    "inconclusive",
  );
  assert.equal(
    evaluateAffordabilityComparison([manual, { ...app, buckets: [...app.buckets, ...app.buckets] }])
      .verdict,
    "inconclusive",
  );
});

it("requires every pilot category and retains failed or inconclusive comparisons", () => {
  assert.equal(affordabilityPilotReport([]).pilotPass, false);
  const records = AFFORDABILITY_TASK_CATEGORIES.flatMap((taskCategory) => [
    measurement("manual", {
      taskCategory,
      comparisonId: taskCategory,
      recordId: `manual-${taskCategory}`,
    }),
    measurement("app", {
      taskCategory,
      comparisonId: taskCategory,
      recordId: `app-${taskCategory}`,
    }),
  ]);
  assert.equal(affordabilityPilotReport(records).pilotPass, true);
  const failed = measurement("app", { comparisonId: "extra", coverage: "unknown" });
  assert.equal(affordabilityPilotReport([...records, failed]).pilotPass, false);
});

it("validates negative/non-finite metrics and bounds stored measurements", () => {
  const original = measurement("manual");
  for (const value of [-1, Number.POSITIVE_INFINITY, Number.NaN]) {
    assert.throws(() =>
      decodeMeasurement({
        ...original,
        operatorMinutes: value,
      }),
    );
  }
  assert.throws(() =>
    decodeMeasurement({
      ...original,
      recordId: "x".repeat(257),
    }),
  );
});
