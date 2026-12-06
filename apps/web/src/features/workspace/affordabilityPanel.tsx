import { useEffect, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { useStableCallback } from "~/hooks/useStableCallback";

import {
  productApi,
  type AffordabilityCategoryWire,
  type AffordabilityWorkflowWire,
  type AffordabilityPaymentWire,
  type AffordabilityMeasurementWire,
  type AffordabilityReportWire,
  type ManualAffordabilityInputWire,
  type AppAffordabilityInputWire,
  type AffordabilityConditionsWire,
  type AffordabilityPlanChoiceWire,
} from "./productApi";

const categories = [
  "small-fix",
  "bounded-feature",
  "multi-file-change",
  "ui-change",
  "correction",
] as const;
const workflows = ["direct", "manual-parity", "additional-review"] as const;
const usageFields = [
  ["totalTokens", "Total tokens"],
  ["inputTokens", "Input tokens"],
  ["outputTokens", "Output tokens"],
  ["reasoningTokens", "Reasoning tokens"],
  ["cachedInputTokens", "Cache read tokens"],
  ["cacheCreationTokens", "Cache write tokens"],
  ["costUsd", "Reported API cost (USD)"],
  ["quotaUnits", "Reported quota units"],
] as const;

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? "").trim();
}

function requiredText(form: FormData, name: string): string {
  const value = text(form, name);
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function fingerprint(form: FormData, name: string): string {
  const value = requiredText(form, name);
  if (!/^[a-f0-9]{64}$/i.test(value))
    throw new Error(`${name} must be a 64-character hexadecimal hash, not task text.`);
  return value.toLowerCase();
}

function choice<T extends string>(form: FormData, name: string, choices: readonly T[]): T {
  const value = text(form, name);
  if (!choices.includes(value as T)) throw new Error(`${name} has an unsupported value.`);
  return value as T;
}

/** Empty measurements stay unknown; zero must be entered explicitly. */
export function measurementNumber(form: FormData, name: string, integer = false): number | null {
  const value = text(form, name);
  if (!value) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (integer && !Number.isSafeInteger(number))) {
    throw new Error(`${name} must be a non-negative ${integer ? "whole number" : "number"}.`);
  }
  return number;
}

function commonInput(form: FormData) {
  return {
    comparisonId: requiredText(form, "comparisonId"),
    taskCategory: choice<AffordabilityCategoryWire>(form, "taskCategory", categories),
    startingGitRef: requiredText(form, "startingGitRef"),
    workflow: choice<AffordabilityWorkflowWire>(form, "workflow", workflows),
    operatorMinutes: measurementNumber(form, "operatorMinutes"),
  };
}

export function manualMeasurementInput(
  form: FormData,
  bucketCount: number,
): ManualAffordabilityInputWire {
  const coverage = choice(form, "coverage", ["complete", "partial", "unknown"]);
  if (coverage === "complete" && form.get("includesAllWork") !== "on") {
    throw new Error(
      "Complete coverage requires including failed turns, retries, corrections and all other work.",
    );
  }
  const counts = Object.fromEntries(
    ["turns", "retries", "corrections", "failedTurns"].map((name) => {
      const value = measurementNumber(form, name, true);
      if (value === null) throw new Error(`${name} is required.`);
      return [name, value];
    }),
  ) as ManualAffordabilityInputWire["counts"];
  const buckets = Array.from({ length: bucketCount }, (_, index) => {
    const prefix = `bucket-${index}-`;
    const paymentMode = choice<AffordabilityPaymentWire>(form, `${prefix}paymentMode`, [
      "subscription",
      "api",
    ]);
    const usage = Object.fromEntries(
      usageFields.map(([field]) => [
        field,
        measurementNumber(form, `${prefix}${field}`, field.endsWith("Tokens")),
      ]),
    ) as ManualAffordabilityInputWire["buckets"][number]["usage"];
    if (paymentMode === "subscription" && usage.costUsd !== null) {
      throw new Error(
        "Subscription buckets cannot contain an inferred dollar cost. Leave API cost unknown.",
      );
    }
    return {
      providerInstanceId: requiredText(form, `${prefix}providerInstanceId`),
      providerModelId: requiredText(form, `${prefix}providerModelId`),
      providerVersion: text(form, `${prefix}providerVersion`) || null,
      effort: text(form, `${prefix}effort`) || null,
      paymentMode,
      usage,
      quotaUnit: text(form, `${prefix}quotaUnit`) || null,
    };
  });
  return {
    ...commonInput(form),
    taskFingerprint: fingerprint(form, "taskFingerprint"),
    completionChecksFingerprint: fingerprint(form, "completionChecksFingerprint"),
    coverage,
    counts,
    buckets,
    planIds: [],
    confounders: text(form, "confounders")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
    quality: {
      accepted: form.get("accepted") === "on",
      regressions: measurementNumber(form, "regressions", true),
    },
    elapsedMs: measurementNumber(form, "elapsedMs"),
  };
}

export function appMeasurementInput(
  form: FormData,
  bucketCount: number,
): AppAffordabilityInputWire {
  const planIds = requiredText(form, "planIds")
    .split(/[,\s]+/)
    .filter(Boolean);
  return {
    ...commonInput(form),
    ...(text(form, "taskFingerprint")
      ? { taskFingerprint: fingerprint(form, "taskFingerprint") }
      : {}),
    ...(text(form, "completionChecksFingerprint")
      ? { completionChecksFingerprint: fingerprint(form, "completionChecksFingerprint") }
      : {}),
    planIds,
    includesAllWork: form.get("includesAllWork") === "on",
    regressions: measurementNumber(form, "regressions", true),
    paymentModes: Array.from({ length: bucketCount }, (_, index) => ({
      providerInstanceId: requiredText(form, `bucket-${index}-providerInstanceId`),
      paymentMode: choice<AffordabilityPaymentWire>(form, `bucket-${index}-paymentMode`, [
        "subscription",
        "api",
      ]),
    })),
  };
}

function Field({
  name,
  label,
  numeric = false,
  required = false,
  defaultValue,
}: {
  readonly name: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly required?: boolean;
  readonly defaultValue?: string | undefined;
}) {
  return (
    <label className="space-y-1 text-xs text-muted-foreground">
      <span className="block">{label}</span>
      <Input
        name={name}
        type={numeric ? "number" : "text"}
        min={numeric ? 0 : undefined}
        step={numeric ? "any" : undefined}
        required={required}
        defaultValue={defaultValue}
        placeholder={numeric ? "Unknown" : undefined}
      />
    </label>
  );
}

function Choice({
  name,
  label,
  values,
  defaultValue,
}: {
  readonly name: string;
  readonly label: string;
  readonly values: ReadonlyArray<string>;
  readonly defaultValue?: string | undefined;
}) {
  return (
    <label className="space-y-1 text-xs text-muted-foreground">
      <span className="block">{label}</span>
      <select
        name={name}
        defaultValue={defaultValue}
        className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {values.map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Copies server-known conditions. Measurements stay blank so unknown is not recorded as zero. */
export function conditionDefaults(conditions: AffordabilityConditionsWire) {
  return {
    taskFingerprint: conditions.taskFingerprint,
    completionChecksFingerprint: conditions.completionChecksFingerprint,
    startingGitRef: conditions.startingGitRef ?? "",
    workflow: conditions.workflow,
    planIds: conditions.relatedPlanIds.join(" "),
    buckets: conditions.buckets.map((bucket) => ({
      providerInstanceId: bucket.providerInstanceId,
      providerModelId: bucket.providerModelId,
      providerVersion: bucket.providerVersion ?? "",
      effort: bucket.effort ?? "",
    })),
  };
}

function known(value: number | null): string {
  return value === null ? "Unknown" : value.toLocaleString();
}

function Pages({
  page,
  count,
  onChange,
}: {
  readonly page: number;
  readonly count: number;
  readonly onChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(count / 10));
  if (pages === 1) return null;
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Button size="sm" variant="outline" disabled={page === 0} onClick={() => onChange(page - 1)}>
        Previous
      </Button>
      <span>
        Page {page + 1} of {pages}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={page >= pages - 1}
        onClick={() => onChange(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}

export function AffordabilityReport({ report }: { readonly report: AffordabilityReportWire }) {
  const [requestedPage, setPage] = useState(0);
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(report.comparisons.length / 10) - 1));
  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Comparison results</h3>
        <Badge variant={report.pilotPass ? "success" : "outline"}>
          {report.pilotPass ? "Five-category pilot passed" : "Pilot not established"}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">{report.scope}</p>
      {report.truncated ? (
        <p role="status" className="text-sm text-warning-foreground">
          This report covers only the most recent 500 records. The incomplete window cannot
          establish a passing pilot.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {report.categories.map((category) => (
          <Badge key={category.taskCategory} variant="outline">
            {category.taskCategory}: {category.passes}/{category.comparisons} passing
          </Badge>
        ))}
      </div>
      <Pages page={page} count={report.comparisons.length} onChange={setPage} />
      {report.comparisons.slice(page * 10, page * 10 + 10).map((comparison) => (
        <article
          key={comparison.comparisonId}
          className="rounded-md border border-border p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-sm">{comparison.comparisonId}</strong>
            <Badge
              variant={
                comparison.verdict === "pass"
                  ? "success"
                  : comparison.verdict === "fail"
                    ? "destructive"
                    : "outline"
              }
            >
              {comparison.verdict}
            </Badge>
          </div>
          <ul className="list-disc pl-4 text-xs text-muted-foreground">
            {comparison.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {comparison.buckets.map((bucket) => (
            <div
              key={[
                bucket.providerInstanceId,
                bucket.providerModelId,
                bucket.paymentMode,
                bucket.effort,
                bucket.quotaUnit,
              ].join("/")}
              className="space-y-2"
            >
              <p className="break-all text-xs font-medium">
                {bucket.providerInstanceId} / {bucket.providerModelId} · {bucket.paymentMode} ·
                Effort: {bucket.effort ?? "Unknown"} · Quota: {bucket.quotaUnit ?? "Unknown"}
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-96 text-left text-xs">
                  <caption className="sr-only">Provider usage comparison, app minus manual</caption>
                  <thead>
                    <tr className="text-muted-foreground">
                      <th scope="col">Reported metric</th>
                      <th scope="col">Manual</th>
                      <th scope="col">App</th>
                      <th scope="col">App − manual</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usageFields.map(([field, label]) => (
                      <tr key={field} className="border-t border-border">
                        <th scope="row" className="py-1 font-normal">
                          {label}
                        </th>
                        <td>{known(bucket.metrics[field].manual)}</td>
                        <td>{known(bucket.metrics[field].app)}</td>
                        <td>{known(bucket.metrics[field].delta)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            Elapsed ms: manual {known(comparison.elapsedMs.manual)}, app{" "}
            {known(comparison.elapsedMs.app)} · Operator minutes: manual{" "}
            {known(comparison.operatorMinutes.manual)}, app {known(comparison.operatorMinutes.app)}
          </p>
        </article>
      ))}
    </div>
  );
}

export function AffordabilityPanel() {
  const [mode, setMode] = useState<"manual" | "app">("app");
  const [baseline, setBaseline] = useState<AffordabilityMeasurementWire | null>(null);
  const [bucketCount, setBucketCount] = useState(1);
  const [measurements, setMeasurements] = useState<ReadonlyArray<AffordabilityMeasurementWire>>([]);
  const [report, setReport] = useState<AffordabilityReportWire | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [plans, setPlans] = useState<ReadonlyArray<AffordabilityPlanChoiceWire>>([]);
  const [selectedPlanId, setSelectedPlanId] = useState("");
  const [conditions, setConditions] = useState<AffordabilityConditionsWire | null>(null);
  const [requestedPage, setPage] = useState(0);
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(measurements.length / 10) - 1));
  const defaults = conditions ? conditionDefaults(conditions) : null;

  const load = useStableCallback(async () => {
    try {
      const [records, result, recordedPlans] = await Promise.all([
        productApi.listAffordabilityMeasurements(),
        productApi.affordabilityReport(),
        productApi.listAffordabilityPlans(),
      ]);
      setMeasurements(records);
      setReport(result);
      setPlans(recordedPlans);
      setError(null);
    } catch (cause) {
      setReport(null);
      setMeasurements([]);
      setError(
        cause instanceof Error
          ? cause.message
          : String((cause as { message?: unknown })?.message ?? cause),
      );
    } finally {
      setLoading(false);
    }
  });
  const refresh = async () => {
    setLoading(true);
    await load();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the affordability records from the server once when the panel mounts
  useEffect(() => {
    void load();
  }, [load]);

  async function save(form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const data = new FormData(form);
      const record =
        mode === "manual"
          ? await productApi.saveManualAffordabilityMeasurement(
              manualMeasurementInput(data, bucketCount),
            )
          : await productApi.captureAppAffordabilityMeasurement(
              appMeasurementInput(data, bucketCount),
            );
      setNotice(`Saved ${record.mode} attempt for ${record.comparisonId}.`);
      await refresh();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : String((cause as { message?: unknown })?.message ?? cause),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Consumption comparison" data-rw="usage" className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Manual versus app consumption</h2>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || loading}
            onClick={() => void refresh()}
          >
            Refresh evidence
          </Button>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          Match the task, starting Git revision, completion checks and workflow. Include
          unsuccessful attempts and corrections. Unknown total token usage cannot prove a passing
          token comparison.
        </p>
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">How the comparison is judged</summary>
          <p className="mt-1">
            Manual records are operator attestations. App usage and acceptance come from linked
            runs. Provider buckets remain separate; subscription dollars are never estimated. Five
            tasks are a pilot, not a universal savings claim.
          </p>
          <p className="mt-1">
            A token comparison may pass while subscription quota usage is unknown. That does not
            establish quota parity; quota is compared only when reported.
          </p>
        </details>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      ) : null}

      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <label className="space-y-1 text-xs text-muted-foreground">
          <span className="block">Recorded run</span>
          <select
            className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            value={selectedPlanId}
            disabled={busy || loading}
            onChange={(event) => {
              const planId = event.target.value;
              setSelectedPlanId(planId);
              if (!planId) {
                setConditions(null);
                return;
              }
              setBusy(true);
              setError(null);
              void productApi
                .affordabilityConditions(planId)
                .then((next) => {
                  setConditions(next);
                  setBucketCount(Math.max(1, next.buckets.length));
                  setNotice(null);
                })
                .catch((cause: unknown) => {
                  setConditions(null);
                  setError(
                    cause instanceof Error ? cause.message : "The recorded run could not be read.",
                  );
                })
                .finally(() => setBusy(false));
            }}
          >
            <option value="">Select a completed or in-progress run</option>
            {plans.map((plan) => (
              <option key={plan.planId} value={plan.planId}>
                {plan.unresolved ? "Unresolved: " : ""}
                {plan.objective} ({plan.workflow})
              </option>
            ))}
          </select>
        </label>
        {plans.length === 0 && !loading ? (
          <p className="text-xs text-muted-foreground">
            No recorded runs yet. Conditions can be entered after a run exists.
          </p>
        ) : null}
        {conditions ? (
          <div className="space-y-2 text-xs text-muted-foreground">
            <p>
              {conditions.objective}. Related plans: {conditions.relatedPlanIds.join(", ")}.
              Starting Git {conditions.startingGitRef ?? "unknown"}.
            </p>
            <ul className="list-disc pl-4">
              {conditions.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>

      <form
        key={`${baseline?.recordId ?? "new"}-${conditions?.planId ?? "none"}-${conditions?.taskFingerprint ?? ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          void save(event.currentTarget);
        }}
        className="rounded-lg border border-border bg-card p-4 space-y-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-medium">Record an attempt</h3>
          <Button
            type="button"
            size="sm"
            variant={mode === "manual" ? "default" : "outline"}
            disabled={busy}
            onClick={() => setMode("manual")}
          >
            Manual record
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "app" ? "default" : "outline"}
            disabled={busy}
            onClick={() => setMode("app")}
          >
            Capture app runs
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field
            name="comparisonId"
            label="Shared comparison ID"
            required
            defaultValue={baseline?.comparisonId}
          />
          <Choice
            name="taskCategory"
            label="Task category"
            values={categories}
            defaultValue={baseline?.taskCategory}
          />
          <Choice
            name="workflow"
            label="Workflow"
            values={workflows}
            defaultValue={defaults?.workflow ?? baseline?.workflow}
          />
          <Field
            name="taskFingerprint"
            label={
              mode === "app"
                ? "Task fingerprint (optional; server derives it)"
                : "Task fingerprint (64-character hash)"
            }
            required={mode === "manual"}
            defaultValue={defaults?.taskFingerprint ?? baseline?.taskFingerprint}
          />
          <Field
            name="startingGitRef"
            label="Common starting Git revision"
            required
            defaultValue={conditions ? defaults?.startingGitRef : baseline?.startingGitRef}
          />
          <Field
            name="completionChecksFingerprint"
            label={
              mode === "app"
                ? "Checks fingerprint (optional; server derives it)"
                : "Checks fingerprint (64-character hash)"
            }
            required={mode === "manual"}
            defaultValue={
              defaults?.completionChecksFingerprint ?? baseline?.completionChecksFingerprint
            }
          />
          <Field name="operatorMinutes" label="Operator minutes" numeric />
          <Field name="regressions" label="Observed regressions (0 if checked and none)" numeric />
          {mode === "manual" ? (
            <Field name="elapsedMs" label="Elapsed milliseconds" numeric />
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          Select a recorded run to fill the task hash, Git revision, checks hash, workflow, and
          provider identity. Manual token, cost, quota, time, and acceptance stay blank until you
          attest them. Comparison IDs look like pilot/small-fix/direct/1; use a new ID for a repeat.
          Leave unobserved values blank; enter zero only when observed.
        </p>
        {mode === "app" ? (
          <div className="space-y-2">
            <Field
              name="planIds"
              label="Linked plan IDs"
              required
              defaultValue={defaults?.planIds}
            />
            <p className="text-xs text-muted-foreground">
              The server reads run usage, failures, acceptance and related corrections. This form
              cannot set a passing acceptance or replace usage receipts.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Choice
                name="coverage"
                label="Measurement coverage"
                values={["unknown", "partial", "complete"]}
              />
              {["turns", "retries", "corrections", "failedTurns"].map((name) => (
                <Field
                  key={name}
                  name={name}
                  label={name === "failedTurns" ? "Failed turns" : name}
                  numeric
                  required
                />
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="accepted" />
              Human accepted the manual result
            </label>
            <label className="block space-y-1 text-xs text-muted-foreground">
              <span>Confounders (one per line)</span>
              <Textarea
                name="confounders"
                placeholder="Changed provider version, unmatched checks, omitted follow-up work…"
              />
            </label>
          </div>
        )}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="includesAllWork" className="mt-1" />I included all planning,
          routing, failed turns, retries, corrections, summaries and browser interpretation for this
          attempt.
        </label>

        {Array.from({ length: bucketCount }, (_, index) => (
          <fieldset
            key={`${mode}-${index}`}
            className="space-y-3 rounded-md border border-border p-3"
          >
            <legend className="px-1 text-sm font-medium">Provider bucket {index + 1}</legend>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field
                name={`bucket-${index}-providerInstanceId`}
                label="Provider instance ID"
                required
                defaultValue={
                  defaults?.buckets[index]?.providerInstanceId ??
                  baseline?.buckets[index]?.providerInstanceId
                }
              />
              <Choice
                name={`bucket-${index}-paymentMode`}
                label="Payment mode"
                values={["subscription", "api"]}
                defaultValue={baseline?.buckets[index]?.paymentMode}
              />
              {mode === "manual" ? (
                <>
                  <Field
                    name={`bucket-${index}-providerModelId`}
                    label="Exact model ID"
                    required
                    defaultValue={
                      defaults?.buckets[index]?.providerModelId ??
                      baseline?.buckets[index]?.providerModelId
                    }
                  />
                  <Field
                    name={`bucket-${index}-providerVersion`}
                    label="Provider version (blank if unknown)"
                    defaultValue={
                      defaults?.buckets[index]?.providerVersion ||
                      baseline?.buckets[index]?.providerVersion ||
                      undefined
                    }
                  />
                  <Field
                    name={`bucket-${index}-effort`}
                    label="Effort (blank if unknown)"
                    defaultValue={
                      defaults?.buckets[index]?.effort ||
                      baseline?.buckets[index]?.effort ||
                      undefined
                    }
                  />
                  <Field
                    name={`bucket-${index}-quotaUnit`}
                    label="Quota unit (if reported)"
                    defaultValue={baseline?.buckets[index]?.quotaUnit ?? undefined}
                  />
                  {usageFields.map(([field, label]) => (
                    <Field key={field} name={`bucket-${index}-${field}`} label={label} numeric />
                  ))}
                </>
              ) : null}
            </div>
            {mode === "manual" ? (
              <p className="text-xs text-muted-foreground">
                Use provider-reported totals. Input, reasoning and cached counts may overlap; they
                are not added together. API cost applies only to API buckets.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Models, versions, effort and usage are read from the linked runs; unavailable
                metadata stays unknown.
              </p>
            )}
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || bucketCount >= 32}
            onClick={() => setBucketCount(bucketCount + 1)}
          >
            Add provider bucket
          </Button>
          {bucketCount > 1 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => setBucketCount(bucketCount - 1)}
            >
              Remove last bucket
            </Button>
          ) : null}
          <Button type="submit" disabled={busy}>
            {busy ? "Saving…" : mode === "manual" ? "Save manual evidence" : "Capture app evidence"}
          </Button>
        </div>
      </form>

      {report ? <AffordabilityReport report={report} /> : null}
      <div className="rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-medium">
          Recorded attempts{loading ? "" : ` (${measurements.length})`}
        </h3>
        <Pages page={page} count={measurements.length} onChange={setPage} />
        {loading ? (
          <p role="status" className="mt-2 text-sm text-muted-foreground">
            Loading consumption evidence…
          </p>
        ) : error && measurements.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Evidence could not be loaded. Refresh to retry.
          </p>
        ) : measurements.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            No evidence recorded yet. Add matched manual and app attempts using the same comparison
            ID.
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            {measurements.slice(page * 10, page * 10 + 10).map((record) => (
              <article
                key={record.recordId}
                className="rounded-md border border-border p-3 space-y-2"
              >
                <div className="flex flex-wrap gap-2 text-sm">
                  <strong>{record.comparisonId}</strong>
                  <Badge variant="outline">{record.mode}</Badge>
                  <Badge variant="outline">{record.coverage} coverage</Badge>
                  <span>
                    {record.taskCategory} · {record.workflow}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {record.source} · {record.recordedAt} · Human accepted:{" "}
                  {record.quality.accepted ? "yes" : "no"} · Regressions:{" "}
                  {known(record.quality.regressions)}
                </p>
                <p className="break-all text-xs text-muted-foreground">
                  Task: {record.taskFingerprint} · Git: {record.startingGitRef} · Checks:{" "}
                  {record.completionChecksFingerprint}
                </p>
                {record.mode === "app" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setBaseline(record);
                      setMode("manual");
                      setBucketCount(Math.max(1, record.buckets.length));
                    }}
                  >
                    Use conditions for manual record
                  </Button>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  Turns: {record.counts.turns} · Retries: {record.counts.retries} · Corrections:{" "}
                  {record.counts.corrections} · Failed turns: {record.counts.failedTurns} · Elapsed
                  ms: {known(record.elapsedMs)} · Operator minutes: {known(record.operatorMinutes)}
                </p>
                {record.buckets.map((bucket) => (
                  <div
                    key={[
                      bucket.providerInstanceId,
                      bucket.providerVersion,
                      bucket.providerModelId,
                      bucket.paymentMode,
                      bucket.effort,
                      bucket.quotaUnit,
                    ].join("/")}
                    className="rounded border border-border p-2 text-xs"
                  >
                    <p className="break-all font-medium">
                      {bucket.providerInstanceId} / {bucket.providerModelId} · {bucket.paymentMode}
                    </p>
                    <p className="text-muted-foreground">
                      Version: {bucket.providerVersion ?? "Unknown"} · Effort:{" "}
                      {bucket.effort ?? "Unknown"} · Quota unit: {bucket.quotaUnit ?? "Unknown"}
                    </p>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                      {usageFields.map(([field, label]) => (
                        <div key={field}>
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd>{known(bucket.usage[field])}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
                {record.confounders.length > 0 ? (
                  <ul className="list-disc pl-4 text-xs text-muted-foreground">
                    {record.confounders.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
