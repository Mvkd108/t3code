export type ProviderStatus = "ready" | "warning" | "error" | "disabled" | "unknown";

export interface Provider {
  /** Stable provider instance ID (the routing key). */
  readonly instanceId: string;
  /** Provider kind (driver) for this instance. */
  readonly driver: string;
  readonly displayName: string;
  /** Installed provider version reported by discovery; absent when unknown. */
  readonly version?: string | undefined;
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
