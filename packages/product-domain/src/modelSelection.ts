/**
 * Model selection request, before any resolution against a provider catalogue.
 *
 * The `model` value may be a display alias (e.g. "Fable", "Opus") or an exact
 * provider model identifier. The `provider` value may be a display name
 * ("Claude"), a provider kind ("claudeAgent"), or an instance id. Resolution
 * must never silently substitute a different model.
 *
 * The discoverable catalogue is the provider-neutral harness contract
 * (`@review-workspace-next/harness`); the product depends on those types, never
 * on T3 orchestration types. T3 is one implementation of the harness.
 */

import type {
  Model as DiscoveredModel,
  Provider as DiscoveredProvider,
  ProviderCatalogue as ModelCatalogue,
} from "@review-workspace-next/harness";

export type { DiscoveredModel, DiscoveredProvider, ModelCatalogue };

export interface ModelSelectionRequest {
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  /** Reasoning/effort request, kept as requested; resolved when supported. */
  readonly reasoning?: string | undefined;
}
