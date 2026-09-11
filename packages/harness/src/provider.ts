/**
 * Provider-neutral provider and model discovery shapes.
 *
 * The harness contract is the single provider-neutral vocabulary the product
 * depends on. T3 is one implementation: `@review-workspace-next/harness-t3`
 * translates T3's `ServerProvider`/`ServerProviderModel` snapshots into these
 * shapes, and no T3 type ever leaks upward past that translation.
 *
 * A provider model identifier (`slug`) is provider truth and must survive any
 * translation unchanged. Aliases are product display data and are resolved
 * only when unambiguous.
 */

export type ProviderStatus = "ready" | "warning" | "error" | "disabled" | "unknown";

export interface Provider {
  /** Stable provider instance ID (the routing key). */
  readonly instanceId: string;
  /** Provider kind (driver) for this instance. */
  readonly driver: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly installed: boolean;
  /** Authentication/health state. */
  readonly status: ProviderStatus;
  /** Optional health/auth detail, safe for display. */
  readonly detail?: string | undefined;
  /** Capabilities this provider instance actually supports. */
  readonly capabilities?: ReadonlyArray<string> | undefined;
  readonly models: ReadonlyArray<Model>;
}

export interface Model {
  /** Stable provider model identifier (provider truth). */
  readonly slug: string;
  /** Display name. */
  readonly name: string;
  /** Display aliases; product data, never provider truth. */
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly available: boolean;
  readonly isDefault?: boolean | undefined;
  /** Reasoning/effort settings the model accepts. */
  readonly supportedReasoningSettings?: ReadonlyArray<string> | undefined;
  readonly capabilities?: ReadonlyArray<string> | undefined;
}

export type ProviderCatalogue = ReadonlyArray<Provider>;
