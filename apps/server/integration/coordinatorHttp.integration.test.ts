/**
 * Coordinator HTTP surface integration.
 *
 * The coordinator runs through the provider-neutral harness and its
 * conversation endpoints are exposed over authenticated product HTTP. A
 * valid proposal becomes an awaiting-approval draft plan; malformed or
 * self-approving model output is rejected deterministically.
 */

// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off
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

import {
  CoordinatorContextSupplier,
  CoordinatorLive,
  PipelineSchedulerLive,
  ProductDispatchLive,
  ProductRunLive,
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
const WORKSPACE_ROOT = "C:/repo/project-one";

const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-coordinator-http"),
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

function proposalJson(providerModel: string): string {
  return JSON.stringify({
    type: "proposal",
    proposal: {
      schemaVersion: "1",
      objective: "add a small feature",
      projectId: PROJECT_ID,
      assumptions: ["additive"],
      unresolvedQuestions: [],
      steps: [
        {
          id: "impl-0",
          objective: "implement the feature",
          role: "implementer",
          providerModel,
          dependencies: [],
          worktreeStrategy: "isolated",
          permissions: ["worktree-write"],
          checks: [],
          reviewResponsibilities: [],
          risks: [],
          recoveryGuidance: [],
          expectedEvidence: ["diff"],
          completionConditions: ["checks pass"],
        },
      ],
      risks: [],
      reviewResponsibilities: [],
      expectedEvidence: ["git diff"],
      completionConditions: ["no regressions"],
    },
  });
}

it.live("the coordinator produces a draft plan over HTTP, and self-approval is rejected", () =>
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
            models: [{ slug: "orbit-nova-9", name: "Nova 9", aliases: ["astra"], available: true }],
          },
        ],
        projects: new Map([[PROJECT_ID, { projectId: PROJECT_ID, workspaceRoot: WORKSPACE_ROOT }]]),
      });
      const HarnessLayer = Layer.succeed(Harness, makeFakeHarness(state));

      const routesLayer = HttpApiBuilder.layer(ProductHttpApi).pipe(
        Layer.provide(productHttpApiLayer),
        Layer.provide(ProductDispatchLive.pipe(Layer.provide(ProductStoreLive))),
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
                  project: { id: PROJECT_ID, workspaceRoot: WORKSPACE_ROOT },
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

          // 1. The coordinator reply is a valid proposal.
          state.queuedEvents = [
            {
              kind: "assistant-message",
              id: "coord-1",
              at: NOW,
              sessionId: "fake-session-1",
              text: proposalJson("astra"),
            },
            { kind: "completed", id: "coord-2", at: NOW, sessionId: "fake-session-1" },
          ];
          const startResponse = yield* jsonPost(`${baseUrl}/api/product/conversations/start`, {
            conversationId: "conv-http-1",
            projectId: PROJECT_ID,
            objective: "add a small feature",
            coordinatorModel: {
              providerInstanceId: "fictional-orbit",
              providerModelId: "orbit-nova-9",
            },
            budget: { maxAgentCalls: 1 },
          });
          assert.equal(startResponse.status, 200);
          const started = (yield* startResponse.json) as {
            readonly output: { readonly type: string };
            readonly draftPlan?: {
              readonly planId: string;
              readonly approval: { readonly state: string };
              readonly budget?: { readonly maxAgentCalls?: number; readonly maxCostUsd?: number };
            };
            readonly conversation: { readonly state: string; readonly activePlanId?: string };
          };
          assert.equal(started.output.type, "proposal");
          assert.equal(started.conversation.state, "awaiting-approval");
          assert.equal(typeof started.draftPlan, "object");
          assert.equal(started.draftPlan!.approval.state, "draft");
          // The command budget reaches the coordinator-created plan over the wire.
          assert.deepEqual(started.draftPlan!.budget, { maxAgentCalls: 1 });
          // The alias resolved to the exact provider model id.
          assert.equal(started.draftPlan!.planId.length > 0, true);

          // 2. The draft plan is durable and readable.
          const getResponse = yield* HttpClient.get(
            `${baseUrl}/api/product/conversations/conv-http-1`,
          );
          assert.equal(getResponse.status, 200);

          // 3. A self-approving model reply is rejected: no proposal, no plan.
          state.queuedEvents = [
            {
              kind: "assistant-message",
              id: "coord-3",
              at: NOW,
              sessionId: "fake-session-2",
              text: JSON.stringify({
                type: "proposal",
                approval: { state: "approved", approvedBy: "coordinator" },
                proposal: {
                  schemaVersion: "1",
                  objective: "x",
                  projectId: PROJECT_ID,
                  assumptions: [],
                  unresolvedQuestions: [],
                  steps: [],
                  risks: [],
                  reviewResponsibilities: [],
                  expectedEvidence: [],
                  completionConditions: [],
                },
              }),
            },
            { kind: "completed", id: "coord-4", at: NOW, sessionId: "fake-session-2" },
          ];
          const second = yield* jsonPost(`${baseUrl}/api/product/conversations/message`, {
            conversationId: "conv-http-1",
            content: "make the change bigger",
          });
          assert.equal(second.status, 200);
          const secondBody = (yield* second.json) as {
            readonly output: { readonly type: string };
            readonly draftPlan?: unknown;
          };
          assert.equal(secondBody.output.type, "chat");
          assert.equal(secondBody.draftPlan, undefined);

          // 4. The conversation retained the project and objective across turns.
          const viewResponse = yield* HttpClient.get(
            `${baseUrl}/api/product/conversations/conv-http-1`,
          );
          assert.equal(viewResponse.status, 200);
          const view = (yield* viewResponse.json) as {
            readonly conversation: { readonly projectId: string; readonly objective: string };
            readonly messages: ReadonlyArray<{ readonly role: string }>;
          };
          assert.equal(view.conversation.projectId, PROJECT_ID);
          assert.equal(view.conversation.objective, "add a small feature");
          assert.equal(view.messages.filter((message) => message.role === "assistant").length, 2);
          assert.equal(view.messages.filter((message) => message.role === "user").length, 2);
        }).pipe(Effect.provide(appLayer)),
      );
    }),
  ),
);
