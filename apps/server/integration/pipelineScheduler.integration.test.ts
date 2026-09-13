/**
 * Pipeline scheduler HTTP surface integration.
 *
 * One approval launches the complete approved pipeline over the real product
 * HTTP surface: dependency-free steps are dispatched together, a dependent
 * waits for its prerequisites, and the pipeline reports per-step state. Steps
 * are completed through the durable run service the same way the background
 * event consumer would.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/unstable/http";

import * as Domain from "@review-workspace-next/product-domain";
import {
  CoordinatorContextSupplier,
  CoordinatorLive,
  PipelineSchedulerLive,
  ProductDispatchLive,
  ProductRun,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
} from "@review-workspace-next/product-store";
import { ProductHttpApi } from "@review-workspace-next/product-store/http";
import {
  Harness,
  makeFakeHarness,
  makeFakeHarnessState,
  type FakeHarnessState,
} from "@review-workspace-next/harness";
import { productHttpApiLayer } from "../src/product/http.ts";
import { VerificationLive } from "../src/product/verification.ts";
import { ProjectReviewLive } from "../src/product/projectReview.ts";

const NOW = "2026-09-11T00:00:00.000Z";
const PROJECT_ID = "project-1";
const PROJECT_ROOT = "C:/repo/project-one";

const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-pipeline-http"),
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

function multiStepPlan(): Domain.StructuredPlan {
  const draft: Domain.StructuredPlan = {
    planId: "plan-pipeline-http",
    objective: "run a fan-out pipeline",
    createdAt: NOW,
    steps: [
      {
        id: "impl-a",
        objective: "implement part a",
        roles: ["implementer"],
        target: {
          providerInstanceId: "fictional-orbit",
          providerDriver: "orbit",
          providerModelId: "orbit-nova-9",
          displayModelName: "Nova 9",
          agentProfile: "implementer",
          projectId: PROJECT_ID,
          worktreePolicy: { mode: "create-isolated" },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      },
      {
        id: "impl-b",
        objective: "implement part b",
        roles: ["implementer"],
        target: {
          providerInstanceId: "fictional-orbit",
          providerDriver: "orbit",
          providerModelId: "orbit-nova-9",
          displayModelName: "Nova 9",
          agentProfile: "implementer",
          projectId: PROJECT_ID,
          worktreePolicy: { mode: "create-isolated" },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: ["impl-a"],
        requestedPermissions: [],
        risks: [],
      },
    ],
    approval: { state: "draft" },
    requestedPermissions: [],
    risks: [],
  };
  const awaiting = Domain.requestApproval(draft);
  if (!awaiting.ok) throw new Error("expected approval request");
  const approved = Domain.approve(awaiting.plan, "operator", NOW);
  if (!approved.ok) throw new Error("expected approval");
  return approved.plan;
}

it.live("one approval launches the fan-out pipeline over the product HTTP surface", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const state: FakeHarnessState = makeFakeHarnessState({
        catalogue: [
          {
            instanceId: "fictional-orbit",
            driver: "orbit",
            displayName: "Orbit",
            enabled: true,
            installed: true,
            status: "ready",
            capabilities: ["session-resume"],
            models: [
              {
                slug: "orbit-nova-9",
                name: "Nova 9",
                aliases: ["astra"],
                available: true,
                supportedReasoningSettings: ["minimal", "high"],
              },
            ],
          },
        ],
        projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: PROJECT_ROOT }]]),
      });
      const HarnessLayer = Layer.succeed(Harness, makeFakeHarness(state));

      const routesLayer = HttpApiBuilder.layer(ProductHttpApi).pipe(
        Layer.provide(productHttpApiLayer),
        Layer.provide(ProductDispatchLive),
        Layer.provide(ProductStoreLive),
        Layer.provide(ProductRunLive.pipe(Layer.provide(ProductStoreLive))),
        Layer.provide(VerificationLive.pipe(Layer.provide(ProductStoreLive))),
        Layer.provide(
          ProjectReviewLive.pipe(Layer.provide(ProductStoreLive), Layer.provide(HarnessLayer)),
        ),
        Layer.provide(
          CoordinatorLive.pipe(Layer.provide(ProductStoreLive), Layer.provide(HarnessLayer)),
        ),
        Layer.provide(
          Layer.succeed(
            CoordinatorContextSupplier,
            CoordinatorContextSupplier.of({
              supply: () =>
                Effect.succeed({
                  project: { id: PROJECT_ID, workspaceRoot: PROJECT_ROOT },
                  gitStatus: "clean",
                  checkDefinitions: [],
                  planSummaries: [],
                  runSummaries: [],
                  catalogueSummary: "fictional-orbit: orbit-nova-9",
                  now: NOW,
                }),
            }),
          ),
        ),
        Layer.provide(HarnessLayer),
        Layer.provide(
          PipelineSchedulerLive.pipe(
            Layer.provide(ProductRunLive),
            Layer.provide(ProductStoreLive),
            Layer.provide(HarnessLayer),
            Layer.provide(NodeSqliteClient.layerMemory()),
          ),
        ),
        Layer.provide(authenticatedAuthLayer),
      );
      const appLayer = HttpRouter.serve(routesLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provideMerge(NodeSqliteClient.layerMemory()),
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

          // The authenticated project list reflects the registered project.
          const projectsResponse = yield* HttpClient.get(`${baseUrl}/api/product/projects`);
          assert.equal(projectsResponse.status, 200);
          const projectList = (yield* projectsResponse.json) as ReadonlyArray<{
            readonly projectId: string;
            readonly workspaceRoot: string;
          }>;
          assert.equal(
            projectList.some((entry) => entry.projectId === PROJECT_ID),
            true,
          );

          const saveResponse = yield* jsonPost(`${baseUrl}/api/product/plans`, multiStepPlan());
          assert.equal(saveResponse.status, 200);

          // Approving launches the pipeline in the same call.
          const plan = multiStepPlan();
          const approveResponse = yield* jsonPost(
            `${baseUrl}/api/product/plans/plan-pipeline-http/approval`,
            {
              state: "approved",
              approvedAt: NOW,
              approvedBy: "operator",
              planFingerprint: Domain.computePlanFingerprint(plan),
            },
          );
          assert.equal(approveResponse.status, 200);

          // impl-a was dispatched by approval; impl-b waits for it.
          let pipelineResponse = yield* HttpClient.get(
            `${baseUrl}/api/product/plans/plan-pipeline-http/pipeline`,
          );
          assert.equal(pipelineResponse.status, 200);
          let pipeline = (yield* pipelineResponse.json) as {
            readonly _tag: "Some";
            readonly value: {
              readonly state: string;
              readonly steps: ReadonlyArray<{
                readonly stepId: string;
                readonly state: string;
              }>;
            };
          };
          assert.equal(pipeline.value.state, "running");
          assert.equal(
            pipeline.value.steps.find((step) => step.stepId === "impl-a")?.state,
            "in-flight",
          );
          assert.equal(
            pipeline.value.steps.find((step) => step.stepId === "impl-b")?.state,
            "pending",
          );

          // Complete impl-a the way the event consumer would, then impl-b dispatches.
          const refreshLayer = ProductRunLive.pipe(
            Layer.provideMerge(ProductStoreLive),
            Layer.provideMerge(Layer.succeed(Harness, makeFakeHarness(state))),
            Layer.provideMerge(NodeSqliteClient.layerMemory()),
          );
          yield* Effect.provide(
            Effect.gen(function* () {
              const store = yield* ProductStore;
              const run = yield* ProductRun;
              const loaded = yield* store.loadRunState("plan-pipeline-http", "impl-a");
              if (loaded._tag === "Some" && loaded.value.harnessSessionId) {
                const session = state.sessions.get(loaded.value.harnessSessionId);
                if (session) {
                  session.latestTurn = { state: "completed", turnId: "turn-a", at: NOW };
                }
              }
              yield* run.refreshRun({ runId: "plan-pipeline-http", stepId: "impl-a", now: NOW });
            }),
            refreshLayer,
          );
          // A scheduler tick (the production daemon scans every two seconds)
          // dispatches the now-ready dependent step.
          const tickResponse = yield* jsonPost(
            `${baseUrl}/api/product/plans/plan-pipeline-http/start`,
            {},
          );
          assert.equal(tickResponse.status, 200);

          pipelineResponse = yield* HttpClient.get(
            `${baseUrl}/api/product/plans/plan-pipeline-http/pipeline`,
          );
          pipeline = (yield* pipelineResponse.json) as {
            readonly _tag: "Some";
            readonly value: {
              readonly state: string;
              readonly steps: ReadonlyArray<{ readonly stepId: string; readonly state: string }>;
            };
          };
          assert.equal(
            pipeline.value.steps.find((step) => step.stepId === "impl-b")?.state,
            "in-flight",
          );
          assert.equal(state.calls.createSession.length, 2);

          // Cancellation is exposed and does not claim rollback.
          const cancelResponse = yield* jsonPost(
            `${baseUrl}/api/product/plans/plan-pipeline-http/cancel`,
            {},
          );
          assert.equal(cancelResponse.status, 200);
          const cancelled = (yield* cancelResponse.json) as { readonly state: string };
          assert.equal(cancelled.state, "cancelled");

          // Run history lists the dispatched steps with their terminal states.
          const historyResponse = yield* HttpClient.get(
            `${baseUrl}/api/product/plans/plan-pipeline-http/runs`,
          );
          assert.equal(historyResponse.status, 200);
          const history = (yield* historyResponse.json) as ReadonlyArray<{
            readonly stepId: string;
            readonly state: string;
            readonly worktreePath: string;
          }>;
          assert.equal(history.length >= 2, true);
          assert.equal(
            history.some((entry) => entry.stepId === "impl-a" && entry.worktreePath.length > 0),
            true,
          );
        }).pipe(Effect.provide(appLayer)),
      );
    }),
  ),
);
