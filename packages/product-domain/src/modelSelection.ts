/**
 * ModelSelectionRequest captures what the user asked for, before any
 * resolution against a provider catalogue.
 *
 * The `model` value may be a display alias (e.g. "Fable", "Opus") or an exact
 * provider model identifier. The `provider` value may be a display name
 * ("Claude"), a driver kind ("claudeAgent"), or an instance id. Resolution
 * must never silently substitute a different model.
 */

export interface ModelSelectionRequest {
  readonly provider?: string | undefined;
  readonly model?: string | undefined;
  /** Reasoning/effort request, kept as requested; resolved when supported. */
  readonly reasoning?: string | undefined;
}

/**
 * The discoverable provider catalogue, decoupled from any concrete T3 shape.
 * An adapter maps the hosting provider snapshot into this shape.
 */
export interface DiscoveredModel {
  readonly slug: string;
  readonly name: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly available: boolean;
  readonly isDefault?: boolean | undefined;
}

export interface DiscoveredProvider {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  /** Host status string from the probe (ready/error/disabled/...). */
  readonly status: string;
  readonly models: ReadonlyArray<DiscoveredModel>;
}

export type ModelCatalogue = ReadonlyArray<DiscoveredProvider>;
