/**
 * Framework builder: create a versioned workflow template from a preset tier
 * and the operator's exact role models, then build an approval-gated plan.
 *
 * The preset preview comes from the server (`POST /api/product/frameworks/presets`)
 * so the browser never duplicates preset policy. The expected model-call count
 * is shown before anything is saved or approved; the manual-parity tier adds no
 * reviewer and no retry. Planner/prompter roles are stored but this builder
 * does not execute them.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Separator } from "~/components/ui/separator";

import {
  productApi,
  type FrameworkPresetWire,
  type FrameworkSelectorWire,
  type FrameworkWire,
  type PlanWire,
  type ProviderWire,
  type RouteRecordWire,
  type RouteSuggestionWire,
} from "./productApi";

export interface FrameworkBuilderPanelProps {
  readonly providers: ReadonlyArray<ProviderWire>;
  readonly projectId: string;
  readonly onPlanBuilt: (plan: PlanWire, planFingerprint: string) => void;
  readonly onError: (message: string) => void;
}

type PresetId = "manual-parity" | "manual-parity-two-call" | "balanced" | "full-review";

const PRESETS: ReadonlyArray<{
  readonly id: PresetId;
  readonly label: string;
  readonly hint: string;
}> = [
  {
    id: "manual-parity",
    label: "Direct implementation",
    hint: "1 dispatched call, no reviewer, no retries",
  },
  {
    id: "manual-parity-two-call",
    label: "Manual parity",
    hint: "2 dispatched calls: prompt generation plus implementer",
  },
  { id: "balanced", label: "Budget balanced", hint: "2 dispatched calls, one reviewer" },
  {
    id: "full-review",
    label: "Full review",
    hint: "3 dispatched calls, two writers plus reviewer",
  },
];

interface ModelOption {
  readonly value: string;
  readonly label: string;
}

function modelOptions(providers: ReadonlyArray<ProviderWire>): ReadonlyArray<ModelOption> {
  return providers.flatMap((provider) =>
    provider.models
      .filter((model) => model.available)
      .map((model) => ({
        value: `${provider.instanceId}::${model.slug}`,
        label: `${provider.displayName} · ${model.name}`,
      })),
  );
}

function exactSelector(value: string): FrameworkSelectorWire {
  const [providerInstanceId, providerModelId] = value.split("::");
  return {
    kind: "exact",
    providerInstanceId: providerInstanceId ?? "",
    providerModelId: providerModelId ?? "",
  };
}

function modelReasoning(
  providers: ReadonlyArray<ProviderWire>,
  value: string,
): ReadonlyArray<string> {
  const [instanceId, slug] = value.split("::");
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  return provider?.models.find((model) => model.slug === slug)?.supportedReasoningSettings ?? [];
}

function selectorLabel(selector: unknown): string {
  if (typeof selector !== "object" || selector === null || !("kind" in selector))
    return "unresolved";
  const candidate = selector as {
    readonly kind: string;
    readonly providerInstanceId?: string;
    readonly providerModelId?: string;
    readonly capability?: string;
  };
  if (candidate.kind === "exact") {
    return `${candidate.providerInstanceId}/${candidate.providerModelId}`;
  }
  return `capability:${candidate.capability ?? "?"}`;
}

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}

/** Parse the optional budget inputs; an empty or invalid field is simply unset. */
function parsedBudget(
  calls: string,
  cost: string,
): { readonly maxAgentCalls?: number; readonly maxCostUsd?: number } | undefined {
  const maxAgentCalls = Number.parseInt(calls, 10);
  const maxCostUsd = Number.parseFloat(cost);
  const budget = {
    ...(Number.isFinite(maxAgentCalls) && maxAgentCalls > 0 ? { maxAgentCalls } : {}),
    ...(Number.isFinite(maxCostUsd) && maxCostUsd > 0 ? { maxCostUsd } : {}),
  };
  return Object.keys(budget).length > 0 ? budget : undefined;
}

export function FrameworkBuilderPanel({
  providers,
  projectId,
  onPlanBuilt,
  onError,
}: FrameworkBuilderPanelProps) {
  const [frameworks, setFrameworks] = useState<ReadonlyArray<FrameworkWire>>([]);
  const [presetId, setPresetId] = useState<PresetId>("manual-parity");
  const [frameworkId, setFrameworkId] = useState("framework-manual-parity");
  const [prompter, setPrompter] = useState("");
  const [implementer, setImplementer] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [secondary, setSecondary] = useState("");
  const [prompterEffort, setPrompterEffort] = useState("");
  const [implementerEffort, setImplementerEffort] = useState("");
  const [reviewerEffort, setReviewerEffort] = useState("");
  const [secondaryEffort, setSecondaryEffort] = useState("");
  const [objective, setObjective] = useState("add a small feature");
  const [budgetCalls, setBudgetCalls] = useState("");
  const [budgetCost, setBudgetCost] = useState("");
  const [preview, setPreview] = useState<FrameworkPresetWire | null>(null);
  const [saved, setSaved] = useState(false);
  const [working, setWorking] = useState(false);
  const [routeTaskType, setRouteTaskType] = useState("quick-edit");
  const [routeSuggestion, setRouteSuggestion] = useState<RouteSuggestionWire | null>(null);
  const [routeRecords, setRouteRecords] = useState<ReadonlyArray<RouteRecordWire>>([]);

  const options = useMemo(() => modelOptions(providers), [providers]);
  const prompterSettings = modelReasoning(providers, prompter);
  const implementerSettings = modelReasoning(providers, implementer);
  const reviewerSettings = modelReasoning(providers, reviewer);
  const secondarySettings = modelReasoning(providers, secondary);

  useEffect(() => {
    const first = options[0]?.value ?? "";
    const second = options[1]?.value ?? first;
    setPrompter((current) => current || first);
    setImplementer((current) => current || second);
    setReviewer((current) => current || first);
    setSecondary((current) => current || second);
  }, [options]);

  const refreshFrameworks = useCallback(async () => {
    try {
      setFrameworks(await productApi.listFrameworks());
    } catch (cause) {
      onError(messageOf(cause));
    }
  }, [onError]);

  const refreshRouteRecords = useCallback(async () => {
    try {
      setRouteRecords(await productApi.listRouteRecords());
    } catch (cause) {
      onError(messageOf(cause));
    }
  }, [onError]);

  useEffect(() => {
    void refreshFrameworks();
    void refreshRouteRecords();
  }, [refreshFrameworks, refreshRouteRecords]);

  const selectPreset = (next: PresetId) => {
    setPresetId(next);
    setPreview(null);
    setSaved(false);
    if (frameworkId.startsWith("framework-")) setFrameworkId(`framework-${next}`);
  };

  const nextVersion = useMemo(
    () =>
      frameworks
        .filter((framework) => framework.frameworkId === frameworkId)
        .reduce((max, framework) => Math.max(max, framework.version), 0) + 1,
    [frameworks, frameworkId],
  );

  const suggestRoute = async () => {
    setWorking(true);
    try {
      setRouteSuggestion(await productApi.suggestRoute({ taskType: routeTaskType }));
      await refreshRouteRecords();
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setWorking(false);
    }
  };

  const previewPreset = async () => {
    setWorking(true);
    try {
      const efforts = {
        ...(prompterEffort ? { prompter: prompterEffort } : {}),
        ...(implementerEffort ? { implementer: implementerEffort } : {}),
        ...((presetId === "balanced" || presetId === "full-review") && reviewerEffort
          ? { reviewer: reviewerEffort }
          : {}),
        ...(presetId === "full-review" && secondaryEffort
          ? { secondaryImplementer: secondaryEffort }
          : {}),
      };
      const result = await productApi.instantiateFrameworkPreset({
        presetId,
        frameworkId,
        version: nextVersion,
        selectors: {
          prompter: exactSelector(prompter),
          implementer: exactSelector(implementer),
          ...(presetId === "balanced" || presetId === "full-review"
            ? { reviewer: exactSelector(reviewer) }
            : {}),
          ...(presetId === "full-review"
            ? { secondaryImplementer: exactSelector(secondary || implementer) }
            : {}),
          ...(Object.keys(efforts).length > 0 ? { efforts } : {}),
        },
      });
      setPreview(result);
      setSaved(false);
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setWorking(false);
    }
  };

  const saveFramework = async () => {
    if (!preview) return;
    setWorking(true);
    try {
      await productApi.saveFramework(preview.definition);
      setSaved(true);
      await refreshFrameworks();
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setWorking(false);
    }
  };

  const buildPlan = async () => {
    if (!preview || !objective.trim()) return;
    setWorking(true);
    try {
      if (!saved) {
        await productApi.saveFramework(preview.definition);
        setSaved(true);
      }
      const built = await productApi.buildFrameworkPlan(preview.definition.frameworkId, {
        objective: objective.trim(),
        planId: `plan-${Date.now().toString(36)}`,
        projectId,
        ...(parsedBudget(budgetCalls, budgetCost) !== undefined
          ? { budget: parsedBudget(budgetCalls, budgetCost) }
          : {}),
      });
      onPlanBuilt(built.plan, built.planFingerprint);
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setWorking(false);
    }
  };

  /**
   * Build directly from a saved route suggestion and stamp the plan with the
   * route record id, so the accepted/rejected outcome is written back to the
   * ledger. This is what links a deterministic proposal to what actually ran.
   */
  const buildFromRoute = async () => {
    const decision = routeSuggestion?.decision;
    if (!decision || decision.kind === "no-route" || !objective.trim()) return;
    setWorking(true);
    try {
      const built = await productApi.buildFrameworkPlan(decision.frameworkId, {
        objective: objective.trim(),
        planId: `plan-${Date.now().toString(36)}`,
        projectId,
        routeRecordId: routeSuggestion.recordId,
        ...(parsedBudget(budgetCalls, budgetCost) !== undefined
          ? { budget: parsedBudget(budgetCalls, budgetCost) }
          : {}),
      });
      onPlanBuilt(built.plan, built.planFingerprint);
    } catch (cause) {
      onError(messageOf(cause));
    } finally {
      setWorking(false);
    }
  };

  const needsReviewer = presetId === "balanced" || presetId === "full-review";
  const needsSecondary = presetId === "full-review";

  return (
    <div className="space-y-4" aria-live="polite">
      <section
        aria-label="Existing frameworks"
        className="rounded-lg border border-border bg-card p-4"
      >
        <h2 className="text-sm font-medium">Frameworks</h2>
        {frameworks.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            No frameworks yet. Create one from a preset below.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {frameworks.map((framework) => (
              <li
                key={`${framework.frameworkId}@${framework.version}`}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <Badge variant="outline">{framework.frameworkId}</Badge>
                <Badge variant="secondary">v{framework.version}</Badge>
                <span>{framework.name}</span>
                {framework.presetId ? <Badge variant="info">{framework.presetId}</Badge> : null}
                <span className="text-xs text-muted-foreground">
                  {framework.stages.map((stage) => stage.role).join(" → ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Suggested route" className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-medium">Suggest a route</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          A deterministic choice from your saved frameworks. An explicit framework always wins; a
          missing one is refused rather than substituted.
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">
            Task type
            <select
              className="mt-1 h-9 rounded-md border border-input bg-background px-2 text-sm"
              value={routeTaskType}
              onChange={(event) => setRouteTaskType(event.target.value)}
            >
              {["quick-edit", "multi-file-change", "review-only", "investigation", "unknown"].map(
                (taskType) => (
                  <option key={taskType} value={taskType}>
                    {taskType}
                  </option>
                ),
              )}
            </select>
          </label>
          <Button size="sm" disabled={working} onClick={() => void suggestRoute()}>
            Suggest
          </Button>
        </div>
        {routeSuggestion ? (
          <div role="status">
            <p className="mt-2 text-sm">
              {routeSuggestion.decision.kind === "no-route"
                ? `No route: ${routeSuggestion.decision.reason}`
                : `Use ${routeSuggestion.decision.frameworkId}${
                    routeSuggestion.decision.kind === "routed"
                      ? ` (${routeSuggestion.decision.presetId}, ${routeSuggestion.decision.expectedAgentCalls} calls)`
                      : " (explicit)"
                  } — ${routeSuggestion.decision.reason}`}
            </p>
            {routeSuggestion.candidates.length > 0 ? (
              <ul aria-label="Ranked candidates" className="mt-1 space-y-0.5 text-xs">
                {routeSuggestion.candidates.map((candidate) => (
                  <li key={candidate.frameworkId} className="text-muted-foreground">
                    {candidate.frameworkId} · {candidate.presetId} · {candidate.expectedAgentCalls}{" "}
                    calls{candidate.withinBudget ? "" : " · over budget"}
                  </li>
                ))}
              </ul>
            ) : null}
            {routeSuggestion.decision.kind !== "no-route" ? (
              <Button
                size="sm"
                className="mt-2"
                disabled={working || !objective.trim()}
                onClick={() => void buildFromRoute()}
              >
                Build plan from this route
              </Button>
            ) : null}
          </div>
        ) : null}
        {routeRecords.length > 0 ? (
          <div className="mt-3">
            <h3 className="text-xs font-medium text-muted-foreground">Recent routes</h3>
            <ul aria-label="Recent routes" className="mt-1 space-y-0.5 text-xs">
              {routeRecords.slice(0, 5).map((record) => (
                <li key={record.recordId} className="text-muted-foreground">
                  <span className="font-mono">{record.taskType}</span> →{" "}
                  {record.decisionKind === "no-route"
                    ? "no route"
                    : `${record.frameworkId}${record.presetId ? ` (${record.presetId})` : ""}`}
                  {record.outcome ? ` · ${record.outcome}` : ""}
                  {record.agentCalls !== undefined ? ` · ${record.agentCalls} calls` : ""}
                  {record.tokens !== undefined ? ` · ${record.tokens} tokens` : ""}
                  {record.latencyMs !== undefined
                    ? ` · ${(record.latencyMs / 1000).toFixed(1)}s`
                    : ""}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section
        aria-label="Create a framework"
        className="rounded-lg border border-border bg-card p-4"
      >
        <h2 className="text-sm font-medium">Create a framework</h2>
        <fieldset className="mt-2 space-y-2" disabled={working}>
          <legend className="text-xs text-muted-foreground">Preset tier</legend>
          {PRESETS.map((preset) => (
            <label key={preset.id} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="preset-tier"
                checked={presetId === preset.id}
                onChange={() => selectPreset(preset.id)}
              />
              <span className="font-medium">{preset.label}</span>
              <span className="text-xs text-muted-foreground">{preset.hint}</span>
            </label>
          ))}
        </fieldset>

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="text-xs text-muted-foreground">
            Framework id
            <Input
              className="mt-1"
              value={frameworkId}
              onChange={(event) => setFrameworkId(event.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Objective
            <Input
              className="mt-1"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Max agent calls (optional ceiling)
            <Input
              className="mt-1"
              inputMode="numeric"
              placeholder="unset"
              value={budgetCalls}
              onChange={(event) => setBudgetCalls(event.target.value)}
            />
          </label>
          <label className="text-xs text-muted-foreground">
            Max reported cost USD (optional ceiling)
            <Input
              className="mt-1"
              inputMode="decimal"
              placeholder="unset"
              value={budgetCost}
              onChange={(event) => setBudgetCost(event.target.value)}
            />
          </label>
          <RoleSelect
            label="Prompter (saved for future handoff; not run here)"
            value={prompter}
            options={options}
            onChange={setPrompter}
          />
          <RoleSelect
            label="Implementer"
            value={implementer}
            options={options}
            onChange={setImplementer}
          />
          {needsReviewer ? (
            <RoleSelect
              label="Reviewer"
              value={reviewer}
              options={options}
              onChange={setReviewer}
            />
          ) : null}
          {needsSecondary ? (
            <RoleSelect
              label="Second implementer"
              value={secondary}
              options={options}
              onChange={setSecondary}
            />
          ) : null}
          <EffortSelect
            label="Prompter effort (saved; not run here)"
            value={prompterEffort}
            settings={prompterSettings}
            onChange={setPrompterEffort}
          />
          <EffortSelect
            label="Implementer effort"
            value={implementerEffort}
            settings={implementerSettings}
            onChange={setImplementerEffort}
          />
          {needsReviewer ? (
            <EffortSelect
              label="Reviewer effort"
              value={reviewerEffort}
              settings={reviewerSettings}
              onChange={setReviewerEffort}
            />
          ) : null}
          {needsSecondary ? (
            <EffortSelect
              label="Second implementer effort"
              value={secondaryEffort}
              settings={secondarySettings}
              onChange={setSecondaryEffort}
            />
          ) : null}
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={working || !prompter || !implementer}
            onClick={() => void previewPreset()}
          >
            Preview preset
          </Button>
        </div>
      </section>

      {preview ? (
        <section
          aria-label="Preset preview"
          className="rounded-lg border border-border bg-card p-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium">{preview.name}</h2>
            <Badge variant="info">{preview.expectedModelCalls} dispatched agent calls</Badge>
            <Badge variant="outline">v{preview.definition.version}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{preview.description}</p>
          <Separator className="my-3" />
          <ul className="space-y-1 text-sm">
            <li>
              Saved prompter (not dispatched by this builder):{" "}
              {roleText(preview.definition.roles.prompter)}
            </li>
            {preview.definition.roles.implementers.map((role, index) => (
              <li key={`impl-${index}`}>
                Implementer {index + 1}: {roleText(role)}
              </li>
            ))}
            {preview.definition.stages.some((stage) => stage.role === "reviewer") ? (
              <li>Reviewer: {roleText(preview.definition.roles.reviewer)}</li>
            ) : (
              <li className="text-muted-foreground">
                No reviewer — this tier adds no reviewer call.
              </li>
            )}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={working || saved}
              onClick={() => void saveFramework()}
            >
              {saved ? "Saved" : "Save framework"}
            </Button>
            <Button
              size="sm"
              disabled={working || !objective.trim()}
              onClick={() => void buildPlan()}
            >
              Build plan for approval
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function roleText(role: {
  readonly selector: unknown;
  readonly effort?: string | undefined;
}): string {
  const base = selectorLabel(role.selector);
  return role.effort !== undefined && role.effort.length > 0
    ? `${base} · effort ${role.effort}`
    : base;
}

function EffortSelect({
  label,
  value,
  settings,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly settings: ReadonlyArray<string>;
  readonly onChange: (value: string) => void;
}) {
  if (settings.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {label}: this model reports no reasoning-effort settings.
      </p>
    );
  }
  return (
    <label className="text-xs text-muted-foreground">
      {label}
      <select
        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">provider default</option>
        {settings.map((setting) => (
          <option key={setting} value={setting}>
            {setting}
          </option>
        ))}
      </select>
    </label>
  );
}

function RoleSelect({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<ModelOption>;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="text-xs text-muted-foreground">
      {label}
      <select
        className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.length === 0 ? <option value="">no available models</option> : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
