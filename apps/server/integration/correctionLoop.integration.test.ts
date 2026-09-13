/**
 * Correction loop HTTP surface integration.
 *
 * After verification the reviewer may add a blocking finding (acceptance
 * blocked). "Request correction" creates an explicitly linked correction plan
 * that reuses the same registered worktree and marks the findings addressed.
 * The correction plan is a draft: only a human approval can launch it.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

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

function runGit(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initRepo(dir: string): void {
  runGit(dir, ["init", "--initial-branch=main"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "v1\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "Initial"]);
}

const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-correction-http"),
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

function completedPlan(worktree: string): Domain.StructuredPlan {
  const draft: Domain.StructuredPlan = {
    planId: "plan-corr-http",
    objective: "add a feature",
    createdAt: NOW,
    steps: [
      {
        id: "impl-0",
        objective: "implement the feature",
        roles: ["implementer"],
        target: {
          providerInstanceId: "fictional-orbit",
          providerDriver: "orbit",
          providerModelId: "orbit-nova-9",
          displayModelName: "Nova 9",
          agentProfile: "implementer",
          projectId: PROJECT_ID,
          worktreePolicy: { mode: "existing", worktreePath: worktree },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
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

it.live("a blocking finding blocks acceptance until a linked correction run is created", () =>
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

          const worktree = yield* Effect.promise(async () => {
            const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "corr-"));
            const repo = NodePath.join(dir, "repo");
            NodeFS.mkdirSync(repo, { recursive: true });
            initRepo(repo);
            NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "v1\nchange\n", "utf8");
            return repo;
          });

          // Seed a completed run against the real temporary worktree.
          yield* Effect.provide(
            Effect.gen(function* () {
              const store = yield* ProductStore;
              yield* store.savePlan(completedPlan(worktree));
              yield* store.saveApproval(
                "plan-corr-http",
                {
                  state: "approved",
                  approvedAt: NOW,
                  approvedBy: "operator",
                  planFingerprint: Domain.computePlanFingerprint(completedPlan(worktree)),
                },
                NOW,
              );
              yield* store.saveRunState({
                runId: "plan-corr-http",
                planId: "plan-corr-http",
                stepId: "impl-0",
                planFingerprint: Domain.computePlanFingerprint(completedPlan(worktree)),
                commandId: "cmd-corr-1",
                harnessSessionId: "session-corr-1",
                projectId: PROJECT_ID,
                worktreePath: worktree,
                providerInstanceId: "fictional-orbit",
                providerModelId: "orbit-nova-9",
                message: "implement",
                state: "completed",
                createdAt: NOW,
                updatedAt: NOW,
                terminalAt: NOW,
              });
            }),
            ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())),
          );

          // Capture current Git evidence first.
          const verifyResponse = yield* jsonPost(
            `${baseUrl}/api/product/runs/plan-corr-http/impl-0/verify`,
            {},
          );
          assert.equal(verifyResponse.status, 200);
          const verified = (yield* verifyResponse.json) as { readonly diffFingerprint: string };
          assert.match(verified.diffFingerprint, /^[0-9a-f]{64}$/u);

          // A blocking review finding blocks acceptance.
          const findingResponse = yield* jsonPost(
            `${baseUrl}/api/product/runs/plan-corr-http/impl-0/review-findings`,
            {
              id: "finding-block-1",
              severity: "blocking",
              summary: "the change needs rework",
              path: "README.md",
            },
          );
          assert.equal(findingResponse.status, 200);
          const gateBlocked = yield* HttpClient.get(
            `${baseUrl}/api/product/runs/plan-corr-http/impl-0/acceptance-gate`,
          );
          const blocked = (yield* gateBlocked.json) as { readonly allowed: boolean };
          assert.equal(blocked.allowed, false);

          // Request correction: creates a linked draft plan on the same worktree
          // and marks the finding addressed.
          const correctionResponse = yield* jsonPost(
            `${baseUrl}/api/product/runs/plan-corr-http/impl-0/correction`,
            {
              planId: "plan-corr-http-fix",
              findingIds: ["finding-block-1"],
              objective: "rework the feature per review",
            },
          );
          assert.equal(correctionResponse.status, 200);
          const correction = (yield* correctionResponse.json) as { readonly planId: string };
          assert.equal(correction.planId, "plan-corr-http-fix");

          yield* Effect.provide(
            Effect.gen(function* () {
              const store = yield* ProductStore;
              // The correction plan is a draft (approval still required).
              const plan = yield* store.loadPlan("plan-corr-http-fix");
              assert.equal(plan._tag === "Some", true);
              if (plan._tag === "Some") {
                assert.equal(plan.value.approval.state, "draft");
                assert.equal(plan.value.parentRunId, "plan-corr-http");
                // Same registered worktree.
                assert.equal(plan.value.steps[0]?.target.worktreePolicy.mode, "existing");
                if (plan.value.steps[0]?.target.worktreePolicy.mode === "existing") {
                  assert.equal(plan.value.steps[0].target.worktreePolicy.worktreePath, worktree);
                }
              }
            }),
            ProductStoreLive.pipe(Layer.provideMerge(NodeSqliteClient.layerMemory())),
          );

          // The addressed finding no longer blocks acceptance (evidence is still
          // current because the correction run has not changed the worktree yet).
          const gateOpen = yield* HttpClient.get(
            `${baseUrl}/api/product/runs/plan-corr-http/impl-0/acceptance-gate`,
          );
          const open = (yield* gateOpen.json) as {
            readonly allowed: boolean;
            readonly reasons: ReadonlyArray<string>;
          };
          assert.equal(
            open.allowed,
            true,
            `expected the gate to open after correction, got: ${open.reasons.join("; ")}`,
          );
        }).pipe(Effect.provide(appLayer)),
      );
    }),
  ),
);
