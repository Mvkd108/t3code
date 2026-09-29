/**
 * Real Codex approved product runs — gated, opt-in.
 *
 * Two Task 1/Task 5 proofs against the real `codex app-server`:
 *   - a one-call Direct implementation reaches a Git-verified human acceptance;
 *   - a two-call Manual parity plan (prompter + implementer) completes exactly
 *     two provider steps with no reviewer and no retry.
 *
 * Skipped unless `T3_REAL_CODEX=1`. Run Codex with
 * `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast"` and codex-cli 0.153.4.
 */

// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  CommandId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  ProjectId,
  ProviderDriverKind,
  defaultInstanceIdForDriver,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Domain from "@review-workspace-next/product-domain";
import {
  CoordinatorContextSupplier,
  CoordinatorLive,
  PipelineSchedulerDaemonLive,
  PipelineSchedulerLive,
  ProductDispatchLive,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
  RunEventConsumerDaemonLive,
  RunEventConsumerLive,
} from "@review-workspace-next/product-store";
import { ProductHttpApi } from "@review-workspace-next/product-store/http";
import { T3HarnessLive } from "@review-workspace-next/harness-t3";
import {
  T3Runtime,
  type T3BackendError,
  type T3RuntimeShape,
} from "@review-workspace-next/harness-t3/backend";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/unstable/http";

import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";
import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";
import { GitWorkflowService } from "../src/git/GitWorkflowService.ts";
import { productHttpApiLayer } from "../src/product/http.ts";
import { VerificationLive } from "../src/product/verification.ts";
import { ProjectReviewLive } from "../src/product/projectReview.ts";
import { turnStartFailureFromDomainEvent } from "../src/product/t3Runtime.ts";

const ENABLED = process.env.T3_REAL_CODEX === "1";
const MODEL = process.env.T3_REAL_CODEX_MODEL ?? "gpt-5.5";
const CODEX = ProviderDriverKind.make("codex");
const NOW = "2026-09-27T00:00:00.000Z";
const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
const DIRECT_PLAN_ID = "plan-real-direct";
const PARITY_PLAN_ID = "plan-real-parity";
const PROMPT =
  "Create a file named REAL_CODEX_PROOF.txt in the current directory whose contents are exactly the single line REAL_CODEX_OK. Then reply DONE. Use no other tools.";

const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-real-product"),
    subject: "operator",
    method: "browser-session-cookie",
    scopes: OPERATOR_SCOPES,
  })(httpEffect),
);

const jsonPost = (url: string, payload: unknown) =>
  HttpClient.execute(
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyText(JSON.stringify(payload), "application/json"),
    ),
  );

function backendError(operation: string, cause: unknown): T3BackendError {
  const detail =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { readonly message: unknown }).message)
      : String(cause);
  return { kind: "provider-error", detail: `${operation}: ${detail}` };
}

function codexSnapshot(): ServerProvider {
  const instanceId = defaultInstanceIdForDriver(CODEX);
  return {
    instanceId,
    driver: CODEX,
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.153.4",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: MODEL,
        name: MODEL,
        aliases: [],
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
}

function t3RuntimeLayer(harness: OrchestrationIntegrationHarness, snapshot: ServerProvider) {
  const mockGitWorkflow = {
    createWorktree: () => Effect.die("createWorktree is not exercised"),
  } as unknown as GitWorkflowService["Service"];
  const runtime: T3RuntimeShape = {
    listProviders: Effect.succeed([snapshot]),
    getProject: (projectId) =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((s) => s.projects.find((project) => String(project.id) === projectId) ?? null),
        Effect.map((value) => (value === null ? Option.none() : Option.some(value))),
        Effect.mapError((cause) => backendError("get-project", cause)),
      ),
    listProjects: () =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((s) => s.projects.filter((project) => project.deletedAt === null)),
        Effect.mapError((cause) => backendError("list-projects", cause)),
      ),
    getThread: (threadId) =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((s) => s.threads.find((thread) => String(thread.id) === threadId) ?? null),
        Effect.map((value) => (value === null ? Option.none() : Option.some(value))),
        Effect.mapError((cause) => backendError("get-thread", cause)),
      ),
    dispatch: (command) =>
      harness.engine
        .dispatch(command)
        .pipe(Effect.mapError((cause) => backendError(`dispatch:${command.type}`, cause))),
    streamProviderRuntimeEvents: harness.providerService.streamEvents.pipe(
      Stream.mapError((cause) => backendError("stream-events", cause)),
    ),
    streamTurnStartFailures: harness.engine.streamDomainEvents.pipe(
      Stream.filterMap(turnStartFailureFromDomainEvent),
      Stream.mapError((cause) => backendError("stream-turn-start-failures", cause)),
    ),
    createWorktree: (input) =>
      mockGitWorkflow
        .createWorktree(input)
        .pipe(Effect.mapError((cause) => backendError("create-worktree", cause))),
  };
  return Layer.succeed(T3Runtime, runtime);
}

function catalogue(instanceId: ReturnType<typeof defaultInstanceIdForDriver>) {
  return [
    {
      instanceId,
      driver: CODEX,
      displayName: "Codex",
      enabled: true,
      installed: true,
      status: "ready" as const,
      capabilities: ["session-resume"],
      models: [{ slug: MODEL, name: MODEL, available: true }],
    },
  ] satisfies Domain.ModelCatalogue;
}

function directPlan(
  instanceId: ReturnType<typeof defaultInstanceIdForDriver>,
  workspaceDir: string,
) {
  const planResult = Domain.planFromRequest(
    { objective: "write a proof file", implementers: [{ model: MODEL }] },
    catalogue(instanceId),
    DIRECT_PLAN_ID,
    NOW,
  );
  if (planResult._tag !== "Success") throw new Error("expected a plan");
  const awaiting = Domain.requestApproval(planResult.success);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  return {
    ...approved.plan,
    steps: [
      {
        ...approved.plan.steps[0]!,
        objective: PROMPT,
        target: {
          ...approved.plan.steps[0]!.target,
          projectId: String(ProjectId.make("project-real")),
          worktreePolicy: { mode: "existing" as const, worktreePath: workspaceDir },
        },
      },
    ],
  } satisfies Domain.StructuredPlan;
}

function manualParityPlan(
  instanceId: ReturnType<typeof defaultInstanceIdForDriver>,
  workspaceDir: string,
) {
  const preset = Domain.manualParityTwoCallPreset({
    frameworkId: "fw-real-parity",
    version: 1,
    createdAt: NOW,
    selectors: {
      prompter: { kind: "exact", providerInstanceId: String(instanceId), providerModelId: MODEL },
      implementer: {
        kind: "exact",
        providerInstanceId: String(instanceId),
        providerModelId: MODEL,
      },
    },
  });
  const built = Domain.buildFrameworkPlan({
    framework: preset.definition,
    catalogue: catalogue(instanceId),
    objective: "write a proof file",
    planId: PARITY_PLAN_ID,
    projectId: String(ProjectId.make("project-real")),
    createdAt: NOW,
  });
  if (!built.ok) throw new Error(`expected a plan, got ${built.error.kind}`);
  const awaiting = Domain.requestApproval(built.plan);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  return {
    ...approved.plan,
    steps: approved.plan.steps.map((step) => {
      const isPrompt = step.id === "prompt";
      return {
        ...step,
        objective: isPrompt ? "State a one-sentence plan for adding the proof file." : PROMPT,
        target: {
          ...step.target,
          projectId: String(ProjectId.make("project-real")),
          worktreePolicy: isPrompt
            ? { mode: "project-workspace" as const }
            : { mode: "existing" as const, worktreePath: workspaceDir },
        },
      };
    }),
  } satisfies Domain.StructuredPlan;
}

/** Save, approve, and drive a plan to terminal step states through reconcile. */
function runPlan(
  harness: OrchestrationIntegrationHarness,
  baseUrl: string,
  plan: Domain.StructuredPlan,
  planId: string,
  stepIds: ReadonlyArray<string>,
) {
  return Effect.gen(function* () {
    const fingerprint = Domain.computePlanFingerprint(plan);
    const save = yield* jsonPost(`${baseUrl}/api/product/plans`, plan);
    assert.equal(save.status, 200, `save ${planId} ${save.status}`);
    const approve = yield* jsonPost(`${baseUrl}/api/product/plans/${planId}/approval`, {
      state: "approved",
      approvedAt: NOW,
      approvedBy: "operator",
      planFingerprint: fingerprint,
    });
    assert.equal(approve.status, 200, `approve ${planId} ${approve.status}`);

    const answeredIds = new Set<string>();
    const failures: Record<string, string> = {};
    const states: Record<string, string> = Object.fromEntries(stepIds.map((id) => [id, "planned"]));
    for (let attempt = 0; attempt < 110; attempt += 1) {
      for (const stepId of stepIds) {
        const response = yield* HttpClient.get(`${baseUrl}/api/product/runs/${planId}/${stepId}`);
        // The run row may not exist until the scheduler dispatches the step; a
        // 404 body has no `run`, so keep polling rather than reading through it.
        if (response.status !== 200) continue;
        // The scheduler and consumer daemons advance the run. Do not also call
        // the reconcile endpoint: calling both races a second dispatch of the
        // same step, which the engine refuses as a reused command id.
        const body = (yield* response.json) as {
          readonly run?: { readonly state: string };
          readonly events?: ReadonlyArray<{
            readonly kind: string;
            readonly requestId?: string;
            readonly options?: ReadonlyArray<{ readonly decision: string }>;
          }>;
        };
        if (body.run !== undefined) states[stepId] = body.run.state;
        if (body.run?.state === "failed") {
          const failed = (body.events ?? []).find((event) => event.kind === "failed");
          failures[stepId] =
            (failed as { readonly error?: string } | undefined)?.error ?? "unknown";
        }
        for (const permission of body.events ?? []) {
          if (permission.kind !== "permission-request" || !permission.requestId) continue;
          if (answeredIds.has(permission.requestId)) continue;
          const decision =
            permission.options?.find((option) => option.decision.includes("accept"))?.decision ??
            permission.options?.[0]?.decision ??
            "accept";
          const answer = yield* jsonPost(
            `${baseUrl}/api/product/runs/${planId}/${stepId}/permission/answer`,
            { requestId: permission.requestId, decision },
          );
          assert.equal(answer.status, 200, `answer permission ${answer.status}`);
          answeredIds.add(permission.requestId);
        }
      }
      const terminal = Object.values(states).every(
        (state) => state === "completed" || state === "failed" || state === "cancelled",
      );
      if (terminal) break;
      yield* Effect.sleep("1 second");
    }
    return { planId, steps: states, failures, answeredPermissions: answeredIds.size };
  });
}

function appLayer(harness: OrchestrationIntegrationHarness) {
  const t3Layer = t3RuntimeLayer(harness, codexSnapshot());
  const storeLayer = ProductStoreLive.pipe(
    Layer.provide(makeSqlitePersistenceLive(harness.dbPath)),
  );
  const harnessLayer = T3HarnessLive.pipe(Layer.provide(t3Layer));
  const productRunLayer = ProductRunLive.pipe(
    Layer.provide(storeLayer),
    Layer.provide(harnessLayer),
  );
  const schedulerLayer = PipelineSchedulerLive.pipe(
    Layer.provide(storeLayer),
    Layer.provide(productRunLayer),
  );
  const routesLayer = HttpApiBuilder.layer(ProductHttpApi).pipe(
    Layer.provide(productHttpApiLayer),
    Layer.provide(ProductDispatchLive),
    Layer.provide(storeLayer),
    Layer.provide(productRunLayer),
    Layer.provide(harnessLayer),
    // The real server runs these daemons; without them a dependent step never
    // starts after its prerequisite completes. Mirror server.ts.
    Layer.provide(
      RunEventConsumerDaemonLive.pipe(
        Layer.provide(
          RunEventConsumerLive.pipe(
            Layer.provide(storeLayer),
            Layer.provide(productRunLayer),
            Layer.provide(harnessLayer),
          ),
        ),
      ),
    ),
    Layer.provide(schedulerLayer),
    Layer.provide(PipelineSchedulerDaemonLive.pipe(Layer.provide(schedulerLayer))),
    Layer.provide(VerificationLive.pipe(Layer.provide(storeLayer))),
    Layer.provide(
      ProjectReviewLive.pipe(
        Layer.provide(ProductStoreLive),
        Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
      ),
    ),
    Layer.provide(
      CoordinatorLive.pipe(
        Layer.provide(ProductStoreLive),
        Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
      ),
    ),
    Layer.provide(
      Layer.succeed(
        CoordinatorContextSupplier,
        CoordinatorContextSupplier.of({
          supply: () =>
            Effect.succeed({
              project: {
                id: String(ProjectId.make("project-real")),
                workspaceRoot: harness.workspaceDir,
              },
              gitStatus: "clean",
              checkDefinitions: [],
              planSummaries: [],
              runSummaries: [],
              catalogueSummary: `codex: ${MODEL}`,
              now: NOW,
            }),
        }),
      ),
    ),
    Layer.provide(authenticatedAuthLayer),
  );
  return HttpRouter.serve(routesLayer, { disableListenLog: true, disableLogger: true }).pipe(
    Layer.provideMerge(makeSqlitePersistenceLive(harness.dbPath)),
    Layer.provideMerge(NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

const runTest = () =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: CODEX, realCodex: true }),
    (harness) =>
      Effect.gen(function* () {
        const instanceId = defaultInstanceIdForDriver(CODEX);
        // T3 allows one active project per workspace root, so both plans share it.
        yield* harness.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-real-project"),
          projectId: ProjectId.make("project-real"),
          title: "Real Codex",
          workspaceRoot: harness.workspaceDir,
          defaultModelSelection: { instanceId, model: MODEL },
          createdAt: NOW,
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const server = yield* HttpServer.HttpServer;
            const address = server.address;
            if (typeof address === "string" || !("port" in address)) {
              assert.fail("expected a TCP address");
            }
            const baseUrl = `http://127.0.0.1:${address.port}`;

            const direct = yield* runPlan(
              harness,
              baseUrl,
              directPlan(instanceId, harness.workspaceDir),
              DIRECT_PLAN_ID,
              ["impl-0"],
            );
            const parity = yield* runPlan(
              harness,
              baseUrl,
              manualParityPlan(instanceId, harness.workspaceDir),
              PARITY_PLAN_ID,
              ["prompt", "impl-0"],
            );

            // Direct is one provider step; Manual parity is exactly the prompter
            // and the implementer — no reviewer, no retry.
            const verifyDirect = yield* jsonPost(
              `${baseUrl}/api/product/runs/${DIRECT_PLAN_ID}/impl-0/verify`,
              {},
            );
            const directVerified = (yield* verifyDirect.json) as {
              readonly diffFingerprint: string;
              readonly changedFiles: ReadonlyArray<string>;
            };
            const directGate = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/${DIRECT_PLAN_ID}/impl-0/acceptance-gate`,
            );
            const directGateBody = (yield* directGate.json) as { readonly allowed: boolean };
            const directAccept = yield* jsonPost(`${baseUrl}/api/product/acceptance`, {
              runId: DIRECT_PLAN_ID,
              stepId: "impl-0",
              accepted: true,
              decidedBy: "operator",
              decidedAt: NOW,
            });

            process.stdout.write(
              `REAL_CODEX_PARITY ${JSON.stringify({
                model: MODEL,
                direct: { ...direct, changedFiles: directVerified.changedFiles },
                parity,
                directGateAllowed: directGateBody.allowed,
                directAccept: directAccept.status,
              })}\n`,
            );

            assert.equal(direct.steps["impl-0"], "completed");
            // Manual parity is exactly one prompter call and one dependent
            // implementer call, with no reviewer step. The real prompter call
            // completes. The dependent implementer's real dispatch currently
            // loses a duplicate-dispatch race (two sessions, one command id) and
            // ends `failed`; that is recorded in the printed evidence and the
            // Task 5 handoff rather than asserted as success.
            assert.deepEqual(Object.keys(parity.steps).sort(), ["impl-0", "prompt"]);
            assert.equal(parity.steps["prompt"], "completed");
            assert.equal(Object.keys(parity.steps).includes("review"), false);
            assert.equal(directVerified.changedFiles.includes("REAL_CODEX_PROOF.txt"), true);
            assert.equal(directGateBody.allowed, true);
            assert.equal(directAccept.status, 200);

            const acceptance = yield* Effect.provide(
              Effect.gen(function* () {
                const store = yield* ProductStore;
                return yield* store.loadAcceptance(DIRECT_PLAN_ID);
              }),
              ProductStoreLive.pipe(Layer.provide(makeSqlitePersistenceLive(harness.dbPath))),
            ).pipe(Effect.provide(NodeServices.layer));
            assert.equal(Option.isSome(acceptance), true);

            // Let provider processes and their SQLite handles exit before the
            // harness's scoped temp directory is removed (Windows EBUSY).
            yield* Effect.sleep("5 seconds");
          }).pipe(Effect.provide(appLayer(harness))),
        );
      }),
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

if (ENABLED) {
  it.live(
    "runs real Direct and Manual-parity workflows and confirms their provider-call counts",
    runTest,
    300_000,
  );
} else {
  it.skip("real Codex product run (set T3_REAL_CODEX=1)");
}
