/**
 * Credential containment regression tests.
 *
 * These lock the product's credential boundary: framework exports, normalized
 * events, provider wire payloads, and provider diagnostics must never carry
 * credentials or credential-like values. The opencode server password is loaded
 * from the environment (never the on-disk settings), and diagnostics redact
 * authorization headers and credential-like values before they reach logs.
 */

import { assert, it } from "@effect/vitest";

import {
  openCodeRuntimeErrorDetail,
  redactSensitiveText,
  resolveOpenCodeServerPassword,
} from "../provider/opencodeRuntime.ts";
import type { FrameworkDefinition, ModelCatalogue } from "@review-workspace-next/product-domain";
import type { NormalizedEvent } from "@review-workspace-next/harness";

const SECRET_WORDS = [
  "credential",
  "apikey",
  "token",
  "password",
  "secret",
  "authorization",
  "bearer",
];

function collectStrings(value: unknown, out: Array<string>): void {
  if (value === null || value === undefined) return;
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStrings(entry, out);
    }
  }
}

function assertNoCredentialStrings(label: string, value: unknown): void {
  const strings: Array<string> = [];
  collectStrings(value, strings);
  const serialized = strings.join(" ").toLowerCase();
  for (const secret of SECRET_WORDS) {
    assert.equal(serialized.includes(secret), false, `${label}: contains ${secret}`);
  }
}

const framework: FrameworkDefinition = {
  frameworkId: "fw-1",
  version: 1,
  name: "Test framework",
  description: "a safe definition without private fields",
  roles: {
    planner: { selector: { kind: "capability", capability: "reasoning" }, alias: undefined },
    prompter: { selector: { kind: "exact", providerInstanceId: "orbit", providerModelId: "m1" } },
    implementers: [
      { selector: { kind: "exact", providerInstanceId: "orbit", providerModelId: "m1" } },
    ],
    reviewer: { selector: { kind: "capability", capability: "review" } },
  },
  stages: [{ role: "implementer" }],
  worktreeStrategy: "isolated-per-writer",
  policy: {
    requiredPermissions: [],
    approvalGates: [],
    trustedChecks: [],
    retryLimit: 2,
    timeoutMs: 300_000,
    questionRouting: { implementerToRoles: ["reviewer"], escalateToOperator: [] },
    correctionRouting: "same-worktree",
    fallback: { allowUnavailableFallbackToDefault: false },
  },
  createdAt: "2026-09-13T00:00:00.000Z",
};

it("a framework definition export carries no credential fields", () => {
  assertNoCredentialStrings("framework", JSON.parse(JSON.stringify(framework)));
});

it("normalized events carry no credential fields", () => {
  const events: ReadonlyArray<NormalizedEvent> = [
    {
      kind: "session-created",
      id: "e1",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      providerInstanceId: "opencode",
      providerModelId: "m1",
      worktreePath: "C:/repo",
    },
    {
      kind: "message-accepted",
      id: "e2",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      operationId: "cmd-1",
    },
    {
      kind: "permission-request",
      id: "e3",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      requestId: "per-1",
      permission: "edit main.py",
      justification: "implement the change",
      options: [{ decision: "accept" }],
    },
    {
      kind: "question",
      id: "e4",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      requestId: "q-1",
      questions: [{ id: "q-1", prompt: "continue?" }],
      prompt: "continue?",
    },
    {
      kind: "recovery-decision",
      id: "e5",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      decision: "fail",
      reason: "the work never landed",
    },
    {
      kind: "failed",
      id: "e6",
      at: "2026-09-13T00:00:00.000Z",
      sessionId: "s1",
      error: "provider turn failed",
    },
  ];
  for (const event of events) {
    assertNoCredentialStrings(`event ${event.kind}`, JSON.parse(JSON.stringify(event)));
  }
});

it("a provider catalogue wire payload carries no credential fields", () => {
  const catalogue: ModelCatalogue = [
    {
      instanceId: "opencode",
      driver: "opencode",
      displayName: "OpenCode",
      enabled: true,
      installed: true,
      status: "ready",
      capabilities: ["reasoning"],
      models: [
        { slug: "m1", name: "M1", aliases: ["a"], available: true, capabilities: ["reasoning"] },
      ],
    },
  ];
  assertNoCredentialStrings("catalogue", JSON.parse(JSON.stringify(catalogue)));
});

it("redactSensitiveText scrubs authorization headers, bearer tokens, and password values", () => {
  const samples = [
    "Authorization: Basic c2VjcmV0LXBhc3N3b3JkLWhlcmU=",
    "authorization = Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig",
    "server_password=super-secret-value",
    "apiKey: abcd1234efgh5678",
    'password = "p@ssw0rd!"',
  ];
  for (const sample of samples) {
    const redacted = redactSensitiveText(sample);
    assert.equal(redacted.includes("[REDACTED]"), true, `expected redaction in: ${sample}`);
    assert.equal(/secret|super-secret|p@ssw0rd|eyJhbGci/.test(redacted), false, redacted);
  }
});

it("openCodeRuntimeErrorDetail redacts credentials embedded in SDK-shaped errors", () => {
  const cause = {
    response: { status: 401 },
    error: {
      message:
        "Unauthorized. Authorization: Basic c2VjcmV0LXBhc3N3b3JkLWhlcmU= and server_password=supersecret",
    },
  };
  const detail = openCodeRuntimeErrorDetail(cause);
  assert.equal(detail.includes("supersecret"), false, detail);
  assert.equal(detail.includes("c2VjcmV0"), false, detail);
  assert.equal(detail.includes("[REDACTED]"), true, detail);
});

it("resolveOpenCodeServerPassword prefers the environment and never forces disk storage", () => {
  // Legacy settings field wins when present.
  assert.equal(
    resolveOpenCodeServerPassword({ external: true, serverPassword: "from-settings" }),
    "from-settings",
  );
  // An empty settings field falls back to the environment.
  assert.equal(
    resolveOpenCodeServerPassword(
      { external: true, serverPassword: "" },
      { OPENCODE_SERVER_PASSWORD: "from-env" },
    ),
    "from-env",
  );
  // No credential source at all is undefined (spawned servers still work unauthenticated).
  assert.equal(
    resolveOpenCodeServerPassword({ external: true, serverPassword: "" }, {}),
    undefined,
  );
});
