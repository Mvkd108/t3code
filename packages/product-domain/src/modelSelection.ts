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
