/**
 * Dynamic model resolution.
 *
 * Discovery and resolution use the provider catalogue only. No provider or
 * model name is hardcoded here: aliases, exact slugs, and future models are
 * ordinary catalogue data. Resolution never silently substitutes a model:
 * missing, ambiguous, or unavailable targets block with a typed error, and
 * any approved target stays immutable.
 */

import * as Result from "effect/Result";

import type {
  ModelCatalogue,
  DiscoveredModel,
  DiscoveredProvider,
  ModelSelectionRequest,
} from "./modelSelection.ts";
import type { ResolvedExecutionTarget } from "./executionTarget.ts";

export type ResolutionError =
  | {
      readonly kind: "unknown-provider";
      readonly term: string;
      readonly known: ReadonlyArray<string>;
    }
  | {
      readonly kind: "provider-collision";
      readonly term: string;
      readonly candidates: ReadonlyArray<string>;
    }
  | { readonly kind: "provider-unavailable"; readonly provider: string; readonly reason: string }
  | { readonly kind: "unknown-model"; readonly term: string; readonly known: ReadonlyArray<string> }
  | {
      readonly kind: "ambiguous-alias";
      readonly term: string;
      readonly candidates: ReadonlyArray<string>;
    }
  | { readonly kind: "model-unavailable"; readonly model: string; readonly provider: string }
  | { readonly kind: "missing-model"; readonly provider: string };

export type Resolution = Result.Result<ResolvedExecutionTarget, ResolutionError>;

const norm = (value: string) => value.trim().toLowerCase();

export interface ResolveOptions {
  /**
   * Explicit user-approved fallback: when the requested model is unavailable
   * on the requested provider, allow the provider's default model. The
   * substitution is always visible in the returned target (the caller shows
   * requested vs resolved before dispatch).
   */
  readonly allowUnavailableFallbackToDefault?: boolean | undefined;
}

export function resolveModelSelection(
  request: ModelSelectionRequest,
  catalogue: ModelCatalogue,
  options: ResolveOptions = {},
): Resolution {
  const enabled = catalogue.filter((provider) => provider.enabled && provider.installed);

  // Candidate providers: either the explicitly named one, or every enabled
  // provider when the request does not name one.
  let candidates: Array<DiscoveredProvider>;
  if (request.provider) {
    const term = request.provider;
    const byInstanceId = catalogue.filter((p) => norm(p.instanceId) === norm(term));
    const byDriver = catalogue.filter((p) => norm(p.driver) === norm(term));
    const byDisplay = catalogue.filter((p) => norm(p.displayName) === norm(term));
    const ordered =
      byInstanceId.length > 0 ? byInstanceId : byDriver.length > 0 ? byDriver : byDisplay;
    if (ordered.length === 0) {
      return Result.fail({
        kind: "unknown-provider",
        term,
        known: catalogue.map((p) => p.displayName),
      });
    }
    if (ordered.length > 1) {
      return Result.fail({
        kind: "provider-collision",
        term,
        candidates: ordered.map((p) => p.instanceId),
      });
    }
    const provider = ordered[0]!;
    if (!provider.enabled || !provider.installed) {
      return Result.fail({
        kind: "provider-unavailable",
        provider: provider.displayName,
        reason: `status=${provider.status}`,
      });
    }
    candidates = [provider];
  } else {
    candidates = enabled;
    if (candidates.length === 0) {
      return Result.fail({
        kind: "unknown-provider",
        term: "",
        known: catalogue.map((p) => p.displayName),
      });
    }
  }

  if (!request.model) {
    // No model requested: the named provider's default model, if any.
    if (request.provider) {
      const defaults = candidates[0]!.models.filter(
        (m) => m.isDefault === true || m.isDefault === undefined,
      );
      const model = defaults[0];
      if (!model) {
        return Result.fail({ kind: "missing-model", provider: candidates[0]!.displayName });
      }
      if (!model.available) {
        return Result.fail({
          kind: "model-unavailable",
          model: model.slug,
          provider: candidates[0]!.displayName,
        });
      }
      return Result.succeed(buildTarget(request, candidates[0]!, model));
    }
    return Result.fail({ kind: "missing-model", provider: "no provider named" });
  }

  const term = request.model;
  // 1. Exact provider model identifier match.
  const exact: Array<{ provider: DiscoveredProvider; model: DiscoveredModel }> = [];
  for (const provider of candidates) {
    for (const model of provider.models) {
      if (model.slug === term) {
        exact.push({ provider, model });
      }
    }
  }
  if (exact.length === 1) {
    return finish(exact[0]!, request, options);
  }
  if (exact.length > 1) {
    return Result.fail({
      kind: "provider-collision",
      term,
      candidates: exact.map((entry) => entry.provider.instanceId),
    });
  }

  // 2. Alias match; only unambiguous aliases resolve.
  const aliasMatches: Array<{ provider: DiscoveredProvider; model: DiscoveredModel }> = [];
  for (const provider of candidates) {
    for (const model of provider.models) {
      if (model.aliases?.some((alias) => norm(alias) === norm(term))) {
        aliasMatches.push({ provider, model });
      }
    }
  }
  const distinctModels = new Map(
    aliasMatches.map((entry) => [`${entry.provider.instanceId}:${entry.model.slug}`, entry]),
  ).size;
  if (aliasMatches.length === 0) {
    return Result.fail({
      kind: "unknown-model",
      term,
      known: catalogue.flatMap((p) => p.models.map((m) => m.slug)),
    });
  }
  if (distinctModels > 1) {
    return Result.fail({
      kind: "ambiguous-alias",
      term,
      candidates: [
        ...aliasMatches.map((entry) => `${entry.provider.displayName}/${entry.model.slug}`),
      ],
    });
  }
  const single = aliasMatches[0]!;
  return finish(single, request, options);
}

function finish(
  entry: { provider: DiscoveredProvider; model: DiscoveredModel },
  request: ModelSelectionRequest,
  options: ResolveOptions,
): Resolution {
  const { provider, model } = entry;
  if (!model.available) {
    if (options.allowUnavailableFallbackToDefault) {
      const fallback = provider.models.find((candidate) => candidate.isDefault === true);
      if (fallback && fallback.available) {
        return Result.succeed(buildTarget(request, provider, fallback));
      }
    }
    return Result.fail({
      kind: "model-unavailable",
      model: model.slug,
      provider: provider.displayName,
    });
  }
  return Result.succeed(buildTarget(request, provider, model));
}

function buildTarget(
  request: ModelSelectionRequest,
  provider: DiscoveredProvider,
  model: DiscoveredModel,
): ResolvedExecutionTarget {
  return {
    providerInstanceId: provider.instanceId,
    providerDriver: provider.driver,
    providerModelId: model.slug,
    displayModelName: model.name,
    ...(request.reasoning ? { reasoning: request.reasoning } : {}),
    agentProfile: "implementer",
    worktreePolicy: { mode: "create-isolated" },
    sessionPolicy: { mode: "fresh", restartSafe: false },
  };
}
