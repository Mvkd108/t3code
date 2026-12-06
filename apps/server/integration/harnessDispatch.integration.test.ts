// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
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
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";

import * as Context from "effect/Context";
import * as ProjectStoreV2 from "../src/orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import { runOrchestratorV2Scenario } from "../src/orchestration-v2/testkit/OrchestratorScenario.ts";
import { provideDeterministicTestRuntime } from "../src/orchestration-v2/testkit/DeterministicRuntime.ts";
import {
  makeProductOrchestrationHarness,
  seedProductProject,
  FIXTURE_MODEL,
} from "./ProductOrchestrationHarness.integration.ts";
import { T3RuntimeLive } from "../src/product/t3Runtime.ts";
import { ProviderRegistry } from "../src/provider/ProviderRegistry.ts";
import { layerFromPath as makeSqlitePersistenceLive } from "../src/persistence/Sqlite.ts";
import { GitWorkflowService } from "../src/git/GitWorkflowService.ts";
import { productHttpApiLayer } from "../src/product/http.ts";
import { VerificationLive } from "../src/product/verification.ts";
import { ProjectReviewLive } from "../src/product/projectReview.ts";

const PROJECT_ID = ProjectId.make("project-harness-1");
const NOW = "2026-09-11T00:00:00.000Z";

const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-harness-dispatch"),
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

function codexProviderSnapshot(): ServerProvider {
  const instanceId = defaultInstanceIdForDriver(ProviderDriverKind.make("codex"));
  return {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.153.4",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [
      {
        slug: "gpt-6-luna",
        name: "GPT-6 Luna",
        aliases: ["terra"],
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

const withHarness = <A, E>(
  use: (harness: {
    workspaceDir: string;
    dbPath: string;
    context: Context.Context<
      | Layer.Success<Effect.Success<ReturnType<typeof makeProductOrchestrationHarness>>["layer"]>
      | ProjectStoreV2.ProjectStoreV2
    >;
    engine: Orchestrator.OrchestratorV2["Service"];
    projects: ProjectStoreV2.ProjectStoreV2["Service"];
  }) => Effect.Effect<A, E>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* makeProductOrchestrationHarness(
        "product-harness-http",
        "implement: add a small feature",
      );
      const persistence = makeSqlitePersistenceLive(harness.dbPath).pipe(
        Layer.provide(NodeServices.layer),
      );
      const layer = Layer.mergeAll(
        harness.layer,
        ProjectStoreV2.layer.pipe(Layer.provide(persistence)),
        persistence,
      );
      const context = yield* Layer.build(layer);
      return yield* use({
        ...harness,
        context,
        engine: Context.get(context, Orchestrator.OrchestratorV2),
        projects: Context.get(context, ProjectStoreV2.ProjectStoreV2),
      });
    }),
  ).pipe(provideDeterministicTestRuntime, Effect.provide(NodeServices.layer));

it.live(
  "runs an approved stored plan to exactly one real-engine provider turn over the harness boundary and HTTP surface",
  () =>
    withHarness((harness) =>
      Effect.gen(function* () {
        const provider = ProviderDriverKind.make("codex");
        const instanceId = defaultInstanceIdForDriver(provider);
        const snapshot = codexProviderSnapshot();

        yield* seedProductProject(
          PROJECT_ID,
          harness.workspaceDir,
          { instanceId, model: FIXTURE_MODEL },
          NOW,
        ).pipe(Effect.provide(harness.context));

        const catalogue: Domain.ModelCatalogue = [
          {
            instanceId: String(instanceId),
            driver: String(provider),
            displayName: "Codex",
            enabled: true,
            installed: true,
            status: "ready",
            capabilities: ["session-resume"],
            models: [
              {
                slug: "gpt-6-luna",
                name: "GPT-6 Luna",
                aliases: ["terra"],
                available: true,
              },
            ],
          },
        ];
        const planResult = Domain.planFromRequest(
          { objective: "add a small feature", implementers: [{ model: "terra" }] },
          catalogue,
          "plan-harness-1",
          NOW,
        );
        assert.equal(planResult._tag, "Success");
        if (planResult._tag !== "Success") throw new Error("expected a plan");
        const awaiting = Domain.requestApproval(planResult.success);
        if (!awaiting.ok) throw new Error("expected approval request");
        const approved = Domain.approve(awaiting.plan, "operator", NOW);
        if (!approved.ok) throw new Error("expected approval");
        const approvedPlan: Domain.StructuredPlan = {
          ...approved.plan,
          steps: [
            {
              ...approved.plan.steps[0]!,
              target: {
                ...approved.plan.steps[0]!.target,
                projectId: String(PROJECT_ID),
                worktreePolicy: { mode: "existing", worktreePath: harness.workspaceDir },
              },
            },
          ],
        };
        const fingerprint = Domain.computePlanFingerprint(approvedPlan);

        const t3Layer = T3RuntimeLive.pipe(
          Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([snapshot]) })),
          Layer.provide(
            Layer.mock(GitWorkflowService)({
              createWorktree: () => Effect.die("Test uses its registered worktree"),
            }),
          ),
          Layer.provide(Layer.succeedContext(harness.context)),
        );
        const routesLayer = HttpApiBuilder.layer(ProductHttpApi).pipe(
          Layer.provide(productHttpApiLayer),
          Layer.provide(ProductDispatchLive),
          Layer.provide(
            ProductStoreLive.pipe(Layer.provide(makeSqlitePersistenceLive(harness.dbPath))),
          ),
          Layer.provide(
            ProductRunLive.pipe(
              Layer.provide(
                ProductStoreLive.pipe(Layer.provide(makeSqlitePersistenceLive(harness.dbPath))),
              ),
            ),
          ),
          Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
          Layer.provide(
            PipelineSchedulerLive.pipe(
              Layer.provide(ProductRunLive),
              Layer.provide(ProductStoreLive),
              Layer.provide(T3HarnessLive.pipe(Layer.provide(t3Layer))),
            ),
          ),
          Layer.provide(
            VerificationLive.pipe(
              Layer.provide(
                ProductStoreLive.pipe(Layer.provide(makeSqlitePersistenceLive(harness.dbPath))),
              ),
            ),
          ),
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
                    project: { id: "project-harness-1", workspaceRoot: harness.workspaceDir },
                    gitStatus: "clean",
                    checkDefinitions: [],
                    planSummaries: [],
                    runSummaries: [],
                    catalogueSummary: "codex: gpt-6-luna",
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
            NodeHttpServer.layer(NodeHttp.createServer, {
              host: "127.0.0.1",
              port: 0,
            }),
          ),
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(FetchHttpClient.layer),
        );

        return yield* Effect.scoped(
          Effect.gen(function* () {
            const baseUrl = yield* Effect.gen(function* () {
              const server = yield* HttpServer.HttpServer;
              const address = server.address;
              if (typeof address === "string" || !("port" in address)) {
                assert.fail(`Expected TCP address, got ${address}`);
              }
              return `http://127.0.0.1:${address.port}`;
            });

            const saveResponse = yield* jsonPost(`${baseUrl}/api/product/plans`, approvedPlan);
            assert.equal(saveResponse.status, 200);

            const approveResponse = yield* jsonPost(
              `${baseUrl}/api/product/plans/plan-harness-1/approval`,
              {
                state: "approved",
                approvedAt: NOW,
                approvedBy: "operator",
                planFingerprint: fingerprint,
              },
            );
            assert.equal(approveResponse.status, 200);

            // The pipeline dispatched impl-0 during approval; read the run instead
            // of starting it again (a manual start is now refused as a duplicate).
            const pipelineRunResponse = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/plan-harness-1/impl-0`,
            );
            assert.equal(pipelineRunResponse.status, 200);
            const started = (yield* pipelineRunResponse.json) as {
              readonly run: { readonly state: string; readonly harnessSessionId?: string };
            };
            assert.equal(["running", "completed"].includes(started.run.state), true);
            assert.equal(typeof started.run.harnessSessionId, "string");

            const threadId = ThreadId.make(started.run.harnessSessionId!);
            const native = yield* runOrchestratorV2Scenario({
              name: "product-harness-http",
              commands: [],
              projectionThreadIds: [threadId],
              steps: [{ type: "await_thread_idle", threadId }],
            }).pipe(Effect.provide(harness.context));
            const projection = native.projections.get(threadId)!;
            const thread = projection.thread;
            // Exact approved model/worktree and exactly one native run/turn.
            assert.equal(String(thread.modelSelection.instanceId), String(instanceId));
            assert.equal(thread.modelSelection.model, FIXTURE_MODEL);
            assert.equal(
              Domain.canonicalPath(thread.worktreePath ?? ""),
              Domain.canonicalPath(harness.workspaceDir),
            );
            assert.equal(projection.runs.length, 1);
            assert.equal(projection.providerTurns.length, 1);
            assert.equal(projection.providerTurns[0]!.providerTerminalObserved, true);
            assert.equal(
              projection.messages.some(
                (message) => message.role === "assistant" && !message.streaming,
              ),
              true,
            );
            assert.equal(
              projection.checkpoints.some(
                (checkpoint) =>
                  checkpoint.runId === projection.runs[0]!.id && checkpoint.status === "ready",
              ),
              true,
            );

            const reconcileResponse = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/reconcile`,
            );
            assert.equal(reconcileResponse.status, 200);
            const reconciled = (yield* reconcileResponse.json) as ReadonlyArray<{
              readonly runId: string;
              readonly stepId: string;
              readonly state: string;
            }>;
            assert.equal(reconciled.length, 1);
            assert.equal(reconciled[0]!.state, "completed");

            const getRunResponse = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/plan-harness-1/impl-0`,
            );
            assert.equal(getRunResponse.status, 200);
            const runSummary = (yield* getRunResponse.json) as {
              readonly run: { readonly state: string };
              readonly events: ReadonlyArray<{ readonly kind: string }>;
            };
            assert.equal(runSummary.run.state, "completed");
            assert.equal(
              runSummary.events.some((event) => event.kind === "completed"),
              true,
            );

            // The lease is released only after the proven terminal state, and
            // completion never creates a human acceptance record.
            yield* Effect.provide(
              Effect.gen(function* () {
                const store = yield* ProductStore;
                assert.equal(yield* store.isWriterHeld(harness.workspaceDir), false);
                assert.equal(Option.isNone(yield* store.loadAcceptance("plan-harness-1")), true);
              }),
              Layer.provideMerge(ProductStoreLive, makeSqlitePersistenceLive(harness.dbPath)).pipe(
                Layer.provide(NodeServices.layer),
              ),
            );

            // Repeating the same command must not create another provider turn.
            const duplicateResponse = yield* jsonPost(`${baseUrl}/api/product/runs/start`, {
              planId: "plan-harness-1",
              stepId: "impl-0",
              commandId: "cmd-harness-run-1",
              projectId: String(PROJECT_ID),
            });
            assert.equal(duplicateResponse.status, 409);
            assert.equal(
              (yield* harness.engine.getThreadProjection(threadId)).providerTurns.length,
              1,
            );

            // Full-stack verify → acceptance-gate → accept chain over HTTP.
            const verifyResponse = yield* jsonPost(
              `${baseUrl}/api/product/runs/plan-harness-1/impl-0/verify`,
              {},
            );
            assert.equal(verifyResponse.status, 200);
            const verified = (yield* verifyResponse.json) as {
              readonly diffFingerprint: string;
              readonly changedFiles: ReadonlyArray<string>;
            };
            assert.match(verified.diffFingerprint, /^[0-9a-f]{64}$/u);

            const gateResponse = yield* HttpClient.get(
              `${baseUrl}/api/product/runs/plan-harness-1/impl-0/acceptance-gate`,
            );
            assert.equal(gateResponse.status, 200);
            const gate = (yield* gateResponse.json) as {
              readonly allowed: boolean;
              readonly reasons: ReadonlyArray<string>;
            };
            assert.equal(gate.allowed, true, `gate blocked by: ${gate.reasons.join("; ")}`);

            const acceptResponse = yield* jsonPost(`${baseUrl}/api/product/acceptance`, {
              runId: "plan-harness-1",
              stepId: "impl-0",
              accepted: true,
              decidedBy: "operator",
              decidedAt: NOW,
            });
            assert.equal(acceptResponse.status, 200);

            const acceptance = yield* Effect.provide(
              Effect.gen(function* () {
                const store = yield* ProductStore;
                return yield* store.loadAcceptance("plan-harness-1");
              }),
              Layer.provideMerge(ProductStoreLive, makeSqlitePersistenceLive(harness.dbPath)).pipe(
                Layer.provide(NodeServices.layer),
              ),
            );
            assert.equal(Option.isSome(acceptance), true);
            if (Option.isSome(acceptance)) assert.equal(acceptance.value.accepted, true);
          }).pipe(Effect.provide(appLayer)),
        );
      }),
    ),
);
