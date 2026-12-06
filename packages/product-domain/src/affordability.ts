import * as Schema from "effect/Schema";

export const AFFORDABILITY_TASK_CATEGORIES = [
  "small-fix",
  "bounded-feature",
  "multi-file-change",
  "ui-change",
  "correction",
] as const;

const Identifier = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const Fingerprint = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Count = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const Amount = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const NullableCount = Schema.NullOr(Count);
const NullableAmount = Schema.NullOr(Amount);

/** Totals are reported independently: reasoning/cache counts can overlap other counts. */
export const AffordabilityUsageSchema = Schema.Struct({
  inputTokens: NullableCount,
  outputTokens: NullableCount,
  reasoningTokens: NullableCount,
  cachedInputTokens: NullableCount,
  cacheCreationTokens: NullableCount,
  totalTokens: NullableCount,
  costUsd: NullableAmount,
  quotaUnits: NullableAmount,
});

export const AffordabilityBucketSchema = Schema.Struct({
  providerInstanceId: Identifier,
  providerVersion: Schema.NullOr(Identifier),
  providerModelId: Identifier,
  effort: Schema.NullOr(Identifier),
  paymentMode: Schema.Literals(["subscription", "api"]),
  usage: AffordabilityUsageSchema,
  quotaUnit: Schema.NullOr(Identifier),
});

/** Whole-task measurement including unsuccessful attempts; contains no task text or logs. */
export const AffordabilityMeasurementSchema = Schema.Struct({
  recordId: Identifier,
  comparisonId: Identifier,
  taskCategory: Schema.Literals(AFFORDABILITY_TASK_CATEGORIES),
  mode: Schema.Literals(["manual", "app"]),
  source: Schema.Literals(["manual-attested", "app-recorded"]),
  taskFingerprint: Fingerprint,
  startingGitRef: Identifier,
  completionChecksFingerprint: Fingerprint,
  workflow: Schema.Literals(["direct", "manual-parity", "additional-review"]),
  coverage: Schema.Literals(["complete", "partial", "unknown"]),
  confounders: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  ).check(Schema.isMaxLength(32)),
  planIds: Schema.Array(Identifier).check(Schema.isMaxLength(100)),
  quality: Schema.Struct({ accepted: Schema.Boolean, regressions: NullableCount }),
  counts: Schema.Struct({ turns: Count, retries: Count, corrections: Count, failedTurns: Count }),
  buckets: Schema.Array(AffordabilityBucketSchema).check(Schema.isMaxLength(32)),
  elapsedMs: NullableAmount,
  operatorMinutes: NullableAmount,
  recordedAt: Identifier,
});

export type AffordabilityMeasurement = typeof AffordabilityMeasurementSchema.Type;
export type AffordabilityBucket = typeof AffordabilityBucketSchema.Type;
export type AffordabilityTaskCategory = (typeof AFFORDABILITY_TASK_CATEGORIES)[number];
export type AffordabilityVerdict = "pass" | "fail" | "inconclusive";

export interface AffordabilityMetricDelta {
  readonly manual: number | null;
  readonly app: number | null;
  readonly delta: number | null;
}

export interface AffordabilityBucketComparison {
  readonly providerInstanceId: string;
  readonly providerModelId: string;
  readonly effort: string | null;
  readonly paymentMode: "subscription" | "api";
  readonly quotaUnit: string | null;
  readonly metrics: Record<keyof AffordabilityBucket["usage"], AffordabilityMetricDelta>;
}

export interface AffordabilityComparison {
  readonly comparisonId: string;
  readonly taskCategory: AffordabilityTaskCategory | null;
  readonly verdict: AffordabilityVerdict;
  readonly reasons: ReadonlyArray<string>;
  readonly recordIds: ReadonlyArray<string>;
  readonly buckets: ReadonlyArray<AffordabilityBucketComparison>;
  readonly elapsedMs: AffordabilityMetricDelta;
  readonly operatorMinutes: AffordabilityMetricDelta;
}

const delta = (manual: number | null, app: number | null): AffordabilityMetricDelta => ({
  manual,
  app,
  delta: manual === null || app === null ? null : app - manual,
});

const bucketKey = (bucket: AffordabilityBucket): string =>
  JSON.stringify([
    bucket.providerInstanceId,
    bucket.providerModelId,
    bucket.effort,
    bucket.paymentMode,
  ]);

/** No cherry-picking: repeated measurements need their own matched comparison id. */
export function evaluateAffordabilityComparison(
  records: ReadonlyArray<AffordabilityMeasurement>,
): AffordabilityComparison {
  const manual = records.filter((record) => record.mode === "manual");
  const app = records.filter((record) => record.mode === "app");
  const reasons: string[] = [];
  const failures: string[] = [];
  const buckets: AffordabilityBucketComparison[] = [];
  const result = (): AffordabilityComparison => ({
    comparisonId: records[0]?.comparisonId ?? "",
    taskCategory: records[0]?.taskCategory ?? null,
    verdict: reasons.length ? "inconclusive" : failures.length ? "fail" : "pass",
    reasons: [...reasons, ...failures],
    recordIds: records.map((record) => record.recordId),
    buckets,
    elapsedMs: delta(manual[0]?.elapsedMs ?? null, app[0]?.elapsedMs ?? null),
    operatorMinutes: delta(manual[0]?.operatorMinutes ?? null, app[0]?.operatorMinutes ?? null),
  });
  if (manual.length !== 1 || app.length !== 1) {
    reasons.push(
      "Exactly one manual and one app whole-task measurement are required; repeat with a new comparison id.",
    );
    return result();
  }
  const baseline = manual[0]!;
  const candidate = app[0]!;
  for (const field of [
    "comparisonId",
    "taskCategory",
    "taskFingerprint",
    "startingGitRef",
    "completionChecksFingerprint",
    "workflow",
  ] as const) {
    if (baseline[field] !== candidate[field]) reasons.push(`Unmatched ${field}.`);
  }
  for (const record of [baseline, candidate]) {
    if (record.source !== (record.mode === "manual" ? "manual-attested" : "app-recorded")) {
      reasons.push(`${record.mode}: invalid measurement source.`);
    }
    if (record.coverage !== "complete")
      reasons.push(`${record.mode}: whole-task usage coverage is ${record.coverage}.`);
    reasons.push(...record.confounders.map((reason) => `${record.mode}: ${reason}`));
    if (!record.quality.accepted) {
      if (record.mode === "manual") reasons.push("manual: accepted quality is not established.");
      else failures.push("App outcome was not accepted.");
    }
    if (record.quality.regressions === null)
      reasons.push(`${record.mode}: regression count is unknown.`);
    if (!record.buckets.length) reasons.push(`${record.mode}: provider usage is missing.`);
    if (record.counts.turns === 0) reasons.push(`${record.mode}: no consumed turns were recorded.`);
    if (
      record.counts.failedTurns > record.counts.turns ||
      record.counts.retries > record.counts.turns ||
      record.counts.corrections > record.counts.turns
    )
      reasons.push(`${record.mode}: turn counts are inconsistent.`);
    const keys = record.buckets.map(bucketKey);
    if (new Set(keys).size !== keys.length)
      reasons.push(`${record.mode}: duplicate provider/model/effort buckets.`);
  }
  if (
    baseline.quality.regressions !== null &&
    candidate.quality.regressions !== null &&
    candidate.quality.regressions > baseline.quality.regressions
  ) {
    failures.push("App accepted outcome has more regressions than the manual outcome.");
  }
  const appBuckets = new Map(candidate.buckets.map((bucket) => [bucketKey(bucket), bucket]));
  for (const left of baseline.buckets) {
    const right = appBuckets.get(bucketKey(left));
    if (!right) {
      reasons.push(
        `Unmatched provider/model/effort: ${left.providerInstanceId}/${left.providerModelId}.`,
      );
      continue;
    }
    appBuckets.delete(bucketKey(left));
    const name = `${left.providerInstanceId}/${left.providerModelId}`;
    if (left.providerVersion === null || right.providerVersion === null)
      reasons.push(`${name}: provider version is unknown.`);
    else if (left.providerVersion !== right.providerVersion)
      reasons.push(`${name}: provider versions differ.`);
    if (left.effort === null || right.effort === null)
      reasons.push(`${name}: effort setting is unknown.`);
    if (left.quotaUnit !== right.quotaUnit) reasons.push(`${name}: quota units differ.`);
    const metrics = Object.fromEntries(
      Object.keys(left.usage).map((key) => {
        const metric = key as keyof AffordabilityBucket["usage"];
        return [metric, delta(left.usage[metric], right.usage[metric])];
      }),
    ) as AffordabilityBucketComparison["metrics"];
    buckets.push({
      providerInstanceId: left.providerInstanceId,
      providerModelId: left.providerModelId,
      effort: left.effort,
      paymentMode: left.paymentMode,
      quotaUnit: left.quotaUnit,
      metrics,
    });
    // A reported total includes overlapping component counts; never reconstruct one from them.
    for (const metric of ["totalTokens", "costUsd", "quotaUnits"] as const) {
      const measurement = metrics[metric];
      const required =
        metric === "totalTokens" ||
        (metric === "costUsd" && left.paymentMode === "api") ||
        measurement.manual !== null ||
        measurement.app !== null;
      if (!required) continue;
      if (measurement.delta === null)
        reasons.push(`${name}: ${metric} is unknown on one or both sides.`);
      else if (measurement.delta > 0)
        failures.push(`${name}: ${metric} increased by ${measurement.delta}.`);
      if (metric === "quotaUnits" && left.quotaUnit === null)
        reasons.push(`${name}: quota unit is unknown.`);
    }
  }
  if (appBuckets.size) reasons.push("App has additional unmatched provider/model/effort buckets.");
  return result();
}

export function affordabilityPilotReport(records: ReadonlyArray<AffordabilityMeasurement>) {
  const groups = new Map<string, AffordabilityMeasurement[]>();
  for (const record of records) {
    const group = groups.get(record.comparisonId) ?? [];
    group.push(record);
    groups.set(record.comparisonId, group);
  }
  const comparisons = [...groups.values()].map(evaluateAffordabilityComparison);
  const categories = AFFORDABILITY_TASK_CATEGORIES.map((taskCategory) => {
    const selected = comparisons.filter((comparison) => comparison.taskCategory === taskCategory);
    return {
      taskCategory,
      comparisons: selected.length,
      passes: selected.filter((comparison) => comparison.verdict === "pass").length,
    };
  });
  return {
    comparisons,
    categories,
    pilotPass:
      categories.every((category) => category.passes > 0) &&
      comparisons.every((comparison) => comparison.verdict === "pass"),
    scope:
      "Observed matched tasks only; the five-category pilot does not establish universal savings.",
  };
}
