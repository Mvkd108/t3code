/**
 * Real Codex approved product run — gated, opt-in.
 *
 * The capstone Task 1 proof: save an approved plan whose implementer is the real
 * Codex provider on an account-supported model, dispatch it through the product
 * HTTP surface, answer the provider's write permission, let the real provider
 * change the workspace, verify the change against Git, and record human
 * acceptance. Skipped unless `T3_REAL_CODEX=1`.
 *
 * Run Codex with `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast"` and a
 * codex-cli new enough for the vendored protocol (0.153.4 verified).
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
  PipelineSchedulerLive,
  ProductDispatchLive,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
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
const PROJECT_ID = ProjectId.make("project-real-product");
const PLAN_ID = "plan-real-product";
const STEP_ID = "impl-0";
const NOW = "2026-09-27T00:00:00.000Z";
const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);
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

function planFor(instanceId: ReturnType<typeof defaultInstanceIdForDriver>, workspaceDir: string) {
  const planResult = Domain.planFromRequest(
    { objective: "write a proof file", implementers: [{ model: MODEL }] },
    [
      {
        instanceId,
        driver: CODEX,
        displayName: "Codex",
        enabled: true,
        installed: true,
        status: "ready",
        capabilities: ["session-resume"],
        models: [{ slug: MODEL, name: MODEL, available: true }],
      },
    ],
    PLAN_ID,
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
          projectId: String(PROJECT_ID),
          worktreePolicy: { mode: "existing" as const, worktreePath: workspaceDir },
        },
      },
    ],
  } satisfies Domain.StructuredPlan;
}

const runTest = () =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: CODEX, realCodex: true }),
    (harness) =>
      Effect.gen(function* () {
        const instanceId = defaultInstanceIdForDriver(CODEX);
        const snapshot = codexSnapshot();
        const plan = planFor(instanceId, harness.workspaceDir);
        const fingerprint = Domain.computePlanFingerprint(plan);

        yield* harness.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-real-product-project"),
          projectId: PROJECT_ID,
          title: "Real Codex product run",
          workspaceRoot: harness.workspaceDir,
          defaultModelSelection: { instanceId, model: MODEL },
          createdAt: NOW,
        });

        const t3Layer = t3RuntimeLayer(harness, snapshot);
        const storeLayer = ProductStoreLive.pipe(
          Layer.provide(makeSqlitePersistenceLive(harness.dbPath)),
        );
        const routesLayer = HttpApiBuilder.layer(ProductHttpApi).pipe(
          Layer.provide(productHttpApiLayer),
          Layer.provide(ProductDispatchLive),
          Layer.provide(storeLayer),
          Layer.provide(ProductRunLive.pipe(Layer.provide(storeLayer))),
          Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
          Layer.provide(
            PipelineSchedulerLive.pipe(
              Layer.provide(ProductRunLive),
              Layer.provide(ProductStoreLive),
              Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
            ),
          ),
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
                    project: { id: String(PROJECT_ID), workspaceRoot: harness.workspaceDir },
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
        const appLayer = HttpRouter.serve(routesLayer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(
          Layer.provideMerge(makeSqlitePersistenceLive(harness.dbPath)),
          Layer.provideMerge(
            NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
          ),
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(FetchHttpClient.layer),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const server = yield* HttpServer.HttpServer;
            const address = server.address;
            if (typeof address === "string" || !("port" in address)) {
              assert.fail("expected a TCP address");
            }
            const baseUrl = `http://127.0.0.1:${address.port}`;

            const save = yield* jsonPost(`${baseUrl}/api/product/plans`, plan);
            assert.equal(save.status, 200, `save plan ${save.status}`);
            const approve = yield* jsonPost(`${baseUrl}/api/product/plans/${PLAN_ID}/approval`, {
              state: "approved",
              approvedAt: NOW,
              approvedBy: "operator",
              planFingerprint: fingerprint,
            });
            assert.equal(approve.status, 200, `approve ${approve.status}`);

            const runUrl = `${baseUrl}/api/product/runs/${PLAN_ID}/${STEP_ID}`;
            const answeredIds = new Set<string>();
            let state = "running";
            let lastError: string | null = null;
            for (let attempt = 0; attempt < 110; attempt += 1) {
              // The background consumer is not started in this layer; reconcile
              // is the product's own on-demand path that applies provider events
              // and advances the run durably.
              const reconcile = yield* HttpClient.get(`${baseUrl}/api/product/runs/reconcile`);
              assert.equal(reconcile.status, 200, `reconcile ${reconcile.status}`);
              const response = yield* HttpClient.get(runUrl);
              const body = (yield* response.json) as {
                readonly run: { readonly state: string };
                readonly events: ReadonlyArray<{
                  readonly kind: string;
                  readonly requestId?: string;
                  readonly error?: string;
                  readonly options?: ReadonlyArray<{ readonly decision: string }>;
                }>;
              };
              state = body.run.state;
              const permissions = body.events.filter(
                (event) => event.kind === "permission-request" && event.requestId,
              );
              for (const permission of permissions) {
                const requestId = permission.requestId!;
                if (answeredIds.has(requestId)) continue;
                const decision =
                  permission.options?.find((option) => option.decision.includes("accept"))
                    ?.decision ??
                  permission.options?.[0]?.decision ??
                  "accept";
                const answer = yield* jsonPost(
                  `${baseUrl}/api/product/runs/${PLAN_ID}/${STEP_ID}/permission/answer`,
                  { requestId, decision },
                );
                assert.equal(answer.status, 200, `answer permission ${answer.status}`);
                answeredIds.add(requestId);
              }
              if (state === "failed") {
                lastError = body.events.find((event) => event.kind === "failed")?.error ?? null;
              }
              if (attempt % 15 === 0) {
                process.stderr.write(
                  `real-product attempt=${attempt} state=${state} events=${body.events
                    .map((event) => event.kind)
                    .slice(-6)
                    .join(",")} permissions=${answeredIds.size}\n`,
                );
              }
              if (state === "completed" || state === "failed" || state === "cancelled") break;
              yield* Effect.sleep("1 second");
            }
            const answered = answeredIds.size > 0;

            const verify = yield* jsonPost(
              `${baseUrl}/api/product/runs/${PLAN_ID}/${STEP_ID}/verify`,
              {},
            );
            const verifyBody = (yield* verify.json) as {
              readonly diffFingerprint: string;
              readonly changedFiles: ReadonlyArray<string>;
            };
            const gate = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/${PLAN_ID}/${STEP_ID}/acceptance-gate`,
            );
            const gateBody = (yield* gate.json) as {
              readonly allowed: boolean;
              readonly reasons: ReadonlyArray<string>;
            };
            const accept = yield* jsonPost(`${baseUrl}/api/product/acceptance`, {
              runId: PLAN_ID,
              stepId: STEP_ID,
              accepted: true,
              decidedBy: "operator",
              decidedAt: NOW,
            });

            process.stdout.write(
              `REAL_CODEX_PRODUCT ${JSON.stringify({
                model: MODEL,
                state,
                answeredPermission: answered,
                changedFiles: verifyBody.changedFiles,
                diffFingerprint: verifyBody.diffFingerprint,
                gateAllowed: gateBody.allowed,
                gateReasons: gateBody.reasons,
                acceptStatus: accept.status,
                lastError,
              })}\n`,
            );

            assert.equal(state, "completed", `run ended ${state}: ${lastError ?? ""}`);
            assert.equal(answered, true, "expected a provider write-permission");
            assert.equal(verifyBody.changedFiles.includes("REAL_CODEX_PROOF.txt"), true);
            assert.equal(gateBody.allowed, true, gateBody.reasons.join("; "));
            assert.equal(accept.status, 200);

            const acceptance = yield* Effect.provide(
              Effect.gen(function* () {
                const store = yield* ProductStore;
                return yield* store.loadAcceptance(PLAN_ID);
              }),
              storeLayer,
            ).pipe(Effect.provide(NodeServices.layer));
            assert.equal(Option.isSome(acceptance), true);
          }).pipe(Effect.provide(appLayer)),
        );
      }),
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

if (ENABLED) {
  it.live(
    "runs a real Codex approved product run through a change, Git verify, and acceptance",
    runTest,
    240_000,
  );
} else {
  it.skip("real Codex product run (set T3_REAL_CODEX=1)");
}
