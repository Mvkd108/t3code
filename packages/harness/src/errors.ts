/**
 * Typed harness failures.
 *
 * Provider-specific failures are normalized into these typed failures at the
 * harness boundary. The product never needs to interpret a T3 or provider
 * error shape.
 */

export type HarnessError =
  | { readonly kind: "unsupported-operation"; readonly operation: string }
  | { readonly kind: "provider-not-found"; readonly providerInstanceId: string }
  | { readonly kind: "model-not-found"; readonly providerModelId: string }
  | { readonly kind: "model-unavailable"; readonly providerModelId: string }
  | { readonly kind: "session-not-found"; readonly sessionId: string }
  | { readonly kind: "session-creation-failed"; readonly detail?: string | undefined }
  | { readonly kind: "message-not-accepted"; readonly detail?: string | undefined }
  | { readonly kind: "delivery-ambiguous"; readonly sessionId: string }
  | { readonly kind: "provider-failed"; readonly detail: string }
  | { readonly kind: "invalid-input"; readonly detail: string }
  | { readonly kind: "worktree-creation-failed"; readonly detail?: string | undefined };
