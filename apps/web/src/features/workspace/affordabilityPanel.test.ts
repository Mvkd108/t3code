import { describe, expect, it } from "vite-plus/test";

import {
  appMeasurementInput,
  conditionDefaults,
  manualMeasurementInput,
  measurementNumber,
} from "./affordabilityPanel";

function manualForm() {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    comparisonId: "fix-1",
    taskCategory: "small-fix",
    taskFingerprint: "a".repeat(64),
    startingGitRef: "git-head",
    completionChecksFingerprint: "b".repeat(64),
    workflow: "direct",
    coverage: "unknown",
    turns: "2",
    retries: "1",
    corrections: "0",
    failedTurns: "1",
    "bucket-0-providerInstanceId": "codex",
    "bucket-0-providerModelId": "exact-model",
    "bucket-0-paymentMode": "subscription",
  }))
    form.set(key, value);
  return form;
}

describe("affordability evidence entry", () => {
  it("preserves missing measurements and provider metadata as unknown, never zero", () => {
    const record = manualMeasurementInput(manualForm(), 1);
    expect(record.buckets[0]?.usage).toEqual({
      totalTokens: null,
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      cachedInputTokens: null,
      cacheCreationTokens: null,
      costUsd: null,
      quotaUnits: null,
    });
    expect(record.buckets[0]?.providerVersion).toBeNull();
    expect(record.buckets[0]?.effort).toBeNull();
    expect(record.quality).toEqual({ accepted: false, regressions: null });
    expect(record.counts).toEqual({ turns: 2, retries: 1, corrections: 0, failedTurns: 1 });
  });

  it("keeps explicitly measured zeros and overlapping token categories separate", () => {
    const form = manualForm();
    form.set("bucket-0-totalTokens", "10");
    form.set("bucket-0-inputTokens", "8");
    form.set("bucket-0-reasoningTokens", "4");
    form.set("bucket-0-cachedInputTokens", "8");
    form.set("bucket-0-cacheCreationTokens", "0");
    form.set("regressions", "0");
    const record = manualMeasurementInput(form, 1);
    expect(record.buckets[0]?.usage.totalTokens).toBe(10);
    expect(record.buckets[0]?.usage.cacheCreationTokens).toBe(0);
    expect(record.quality.regressions).toBe(0);
  });

  it("refuses inferred subscription dollars", () => {
    const form = manualForm();
    form.set("bucket-0-costUsd", "0.01");
    expect(() => manualMeasurementInput(form, 1)).toThrow("Subscription buckets");
    form.set("bucket-0-paymentMode", "api");
    expect(manualMeasurementInput(form, 1).buckets[0]?.usage.costUsd).toBe(0.01);
  });

  it("requires whole-task attestation for complete manual coverage", () => {
    const form = manualForm();
    form.set("coverage", "complete");
    expect(() => manualMeasurementInput(form, 1)).toThrow("Complete coverage requires");
    form.set("includesAllWork", "on");
    expect(manualMeasurementInput(form, 1).coverage).toBe("complete");
  });

  it.each(["-1", "Infinity", "NaN", "1.5"])("rejects invalid token counts: %s", (value) => {
    const form = manualForm();
    form.set("bucket-0-totalTokens", value);
    expect(() => manualMeasurementInput(form, 1)).toThrow("non-negative whole number");
  });

  it("does not silently discard an unknown payment mode or missing task identity", () => {
    const form = manualForm();
    form.set("bucket-0-paymentMode", "free");
    expect(() => manualMeasurementInput(form, 1)).toThrow("unsupported value");
    form.set("bucket-0-paymentMode", "subscription");
    form.set("taskFingerprint", " ");
    expect(() => manualMeasurementInput(form, 1)).toThrow("taskFingerprint is required");
  });

  it("app capture supplies links and declarations without client-authored usage or acceptance", () => {
    const form = manualForm();
    form.set("planIds", "plan-a, plan-b\nplan-c");
    form.set("accepted", "on");
    form.set("bucket-0-totalTokens", "0");
    const payload = appMeasurementInput(form, 1);
    expect(payload.planIds).toEqual(["plan-a", "plan-b", "plan-c"]);
    expect(payload.includesAllWork).toBe(false);
    expect(payload).not.toHaveProperty("quality");
    expect(payload).not.toHaveProperty("buckets");
    expect(payload.paymentModes).toEqual([
      { providerInstanceId: "codex", paymentMode: "subscription" },
    ]);
  });

  it("allows app capture to derive hashes, and refuses persisting task text as a fingerprint", () => {
    const form = manualForm();
    form.set("planIds", "plan-a");
    form.delete("taskFingerprint");
    form.delete("completionChecksFingerprint");
    expect(appMeasurementInput(form, 1)).not.toHaveProperty("taskFingerprint");
    expect(appMeasurementInput(form, 1)).not.toHaveProperty("completionChecksFingerprint");
    form.set("taskFingerprint", "Please implement my private feature");
    expect(() => appMeasurementInput(form, 1)).toThrow("not task text");
  });

  it("normalizes hashes without changing case-sensitive provider and model identities", () => {
    const form = manualForm();
    form.set("taskFingerprint", "A".repeat(64));
    form.set("bucket-0-providerInstanceId", "MyProvider");
    form.set("bucket-0-providerModelId", "Model-V4");
    const record = manualMeasurementInput(form, 1);
    expect(record.taskFingerprint).toBe("a".repeat(64));
    expect(record.buckets[0]?.providerInstanceId).toBe("MyProvider");
    expect(record.buckets[0]?.providerModelId).toBe("Model-V4");
  });

  it("preserves decimal time and rejects an omitted required count", () => {
    const form = manualForm();
    form.set("operatorMinutes", "2.5");
    expect(measurementNumber(form, "operatorMinutes")).toBe(2.5);
    form.delete("failedTurns");
    expect(() => manualMeasurementInput(form, 1)).toThrow("failedTurns is required");
  });

  it("prefills conditions without copying measurements", () => {
    const filled = conditionDefaults({
      planId: "plan-1",
      relatedPlanIds: ["plan-1", "correction-1"],
      objective: "repair the latch",
      taskFingerprint: "a".repeat(64),
      completionChecksFingerprint: "b".repeat(64),
      startingGitRef: null,
      workflow: "direct",
      buckets: [
        {
          providerInstanceId: "codex",
          providerModelId: "gpt-5.5",
          providerVersion: null,
          effort: null,
        },
      ],
      notes: ["A root run's recorded Git baseline differs or is unknown."],
    });
    expect(filled.startingGitRef).toBe("");
    expect(filled.planIds).toBe("plan-1 correction-1");
    expect(filled.buckets[0]).toEqual({
      providerInstanceId: "codex",
      providerModelId: "gpt-5.5",
      providerVersion: "",
      effort: "",
    });
    expect(filled).not.toHaveProperty("usage");
    expect(JSON.stringify(filled)).not.toContain("totalTokens");
  });
});
