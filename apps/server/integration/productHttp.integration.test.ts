/**
 * Product HTTP surface: exercises the durable plan/approval/dispatch flow over
 * real HTTP with the real store and a mocked authenticated operator.
 *
 * The surface is served with `ProductStoreLive` + `ProductDispatchLive` over
 * the host SqlClient and `EnvironmentAuthenticatedAuth` replaced by a test
 * middleware that always authenticates the operator with the required scopes.
 * This proves the wire contract, the handlers, and the durable store end to
 * end without booting the whole host.
 */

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
} from "@t3tools/contracts";
import * as Domain from "@review-workspace-next/product-domain";
import {
  Coordinator,
  CoordinatorContextSupplier,
  CoordinatorLive,
  PipelineSchedulerLive,
  ProductDispatchLive,
  ProductRunLive,
  ProductStore,
  ProductStoreLive,
} from "@review-workspace-next/product-store";
import { ProductHttpApi } from "@review-workspace-next/product-store/http";
import { Harness, makeFakeHarness, makeFakeHarnessState } from "@review-workspace-next/harness";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpApiBuilder from "effect/unstable/httpapi/HttpApiBuilder";
import * as HttpRouter from "effect/unstable/http/HttpRouter";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/unstable/http";

import { deriveServerPaths, ServerConfig } from "../src/config.ts";
import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";
import { productHttpApiLayer } from "../src/product/http.ts";
import { VerificationLive } from "../src/product/verification.ts";
import { ProjectReviewLive } from "../src/product/projectReview.ts";

const OPERATOR_SCOPES = new Set([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]);

/** Always-authenticated operator so the test focuses on the product surface. */
const authenticatedAuthLayer = Layer.succeed(EnvironmentAuthenticatedAuth, (httpEffect) =>
  Effect.provideService(EnvironmentAuthenticatedPrincipal, {
    sessionId: AuthSessionId.make("session-product-http"),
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

it.live("runs the durable plan/approval/dispatch flow over the product HTTP surface", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const rootDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-product-http-",
      });
      const { stateDir, dbPath } = yield* deriveServerPaths(rootDir, undefined).pipe(
        Effect.provideService(Path.Path, path),
      );
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      const workspaceDir = path.join(rootDir, "workspace");
      yield* fileSystem.makeDirectory(workspaceDir, { recursive: true });

      const HarnessLayer = Layer.succeed(
        Harness,
        makeFakeHarness(
          makeFakeHarnessState({
            catalogue: [
              {
                instanceId: "codex",
                driver: "codex",
                displayName: "Codex",
                enabled: true,
                installed: true,
                status: "ready",
                capabilities: ["session-resume"],
                models: [
                  {
                    slug: "gpt-5-codex",
                    name: "GPT-5 Codex",
                    aliases: ["terra"],
                    available: true,
                  },
                ],
              },
            ],
          }),
        ),
      );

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
                  project: { id: "project-1", workspaceRoot: workspaceDir },
                  gitStatus: "clean",
                  checkDefinitions: [],
                  planSummaries: [],
                  runSummaries: [],
                  catalogueSummary: "codex: gpt-5-codex",
                  now: "2026-09-10T00:00:00.000Z",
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
            Layer.provide(makeSqlitePersistenceLive(dbPath)),
          ),
        ),
        Layer.provide(authenticatedAuthLayer),
      );
      const appLayer = HttpRouter.serve(routesLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
        Layer.provideMerge(
          NodeHttpServer.layer(NodeHttp.createServer, {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(ServerConfig.layerTest(workspaceDir, rootDir)),
        Layer.provideMerge(FetchHttpClient.layer),
      );

      // 1. Save a plan via POST /api/product/plans.
      const catalogue: Domain.ModelCatalogue = [
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "ready",
          models: [
            {
              slug: "gpt-5-codex",
              name: "GPT-5 Codex",
              aliases: ["terra"],
              available: true,
            },
          ],
        },
      ];
      const planResult = Domain.planFromRequest(
        { objective: "add a small feature", implementers: [{ model: "terra" }] },
        catalogue,
        "plan-http-1",
        "2026-09-10T00:00:00.000Z",
      );
      assert.equal(planResult._tag, "Success");
      if (planResult._tag !== "Success") throw new Error("expected a plan");
      const plan = planResult.success;

      return yield* Effect.gen(function* () {
        const baseUrl = yield* Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) {
            assert.fail(`Expected TCP address, got ${address}`);
          }
          return `http://127.0.0.1:${address.port}`;
        });

        const saveResponse = yield* jsonPost(`${baseUrl}/api/product/plans`, plan);
        assert.equal(saveResponse.status, 200);

        // 2. Approve via POST /api/product/plans/:planId/approval.
        const approveResponse = yield* jsonPost(
          `${baseUrl}/api/product/plans/plan-http-1/approval`,
          {
            state: "approved",
            approvedAt: "2026-09-10T00:00:00.000Z",
            approvedBy: "operator",
          },
        );
        assert.equal(approveResponse.status, 200);

        // 3. Prepare dispatch via POST /api/product/dispatch/prepare.
        const prepareResponse = yield* jsonPost(`${baseUrl}/api/product/dispatch/prepare`, {
          planId: "plan-http-1",
          stepId: "impl-0",
          threadId: "thread-1",
          commandId: "cmd-1",
          now: "2026-09-10T00:00:00.000Z",
          worktreePath: workspaceDir,
          agentProfiles: ["implementer"],
        });
        assert.equal(prepareResponse.status, 200);
        const prepared = (yield* prepareResponse.json) as {
          readonly providerModelId: string;
        };
        assert.equal(prepared.providerModelId, "gpt-5-codex");

        // 4. Duplicate-command over HTTP is refused with 409.
        const duplicateResponse = yield* jsonPost(`${baseUrl}/api/product/dispatch/prepare`, {
          planId: "plan-http-1",
          stepId: "impl-0",
          threadId: "thread-1",
          commandId: "cmd-2",
          now: "2026-09-10T00:00:00.000Z",
          worktreePath: workspaceDir,
          agentProfiles: ["implementer"],
        });
        assert.equal(duplicateResponse.status, 409);

        // 5. Reconcile via GET /api/product/reconcile shows the in-flight dispatch.
        const reconcileResponse = yield* HttpClient.get(`${baseUrl}/api/product/reconcile`);
        assert.equal(reconcileResponse.status, 200);
        const reconciled = (yield* reconcileResponse.json) as {
          readonly inFlightDispatches: ReadonlyArray<{ readonly commandId: string }>;
        };
        assert.equal(reconciled.inFlightDispatches.length, 1);
        assert.equal(reconciled.inFlightDispatches[0]!.commandId, "cmd-1");
      }).pipe(Effect.provide(appLayer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("recovery decisions resolve an ambiguous run over the product HTTP surface", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const rootDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-product-http-recovery-",
      });
      const { stateDir, dbPath } = yield* deriveServerPaths(rootDir, undefined).pipe(
        Effect.provideService(Path.Path, path),
      );
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      const workspaceDir = path.join(rootDir, "workspace");
      yield* fileSystem.makeDirectory(workspaceDir, { recursive: true });

      const HarnessLayer = Layer.succeed(
        Harness,
        makeFakeHarness(
          makeFakeHarnessState({
            catalogue: [
              {
                instanceId: "codex",
                driver: "codex",
                displayName: "Codex",
                enabled: true,
                installed: true,
                status: "ready",
                capabilities: ["session-resume"],
                models: [
                  {
                    slug: "gpt-5-codex",
                    name: "GPT-5 Codex",
                    aliases: ["terra"],
                    available: true,
                  },
                ],
              },
            ],
          }),
        ),
      );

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
                  project: { id: "project-1", workspaceRoot: workspaceDir },
                  gitStatus: "clean",
                  checkDefinitions: [],
                  planSummaries: [],
                  runSummaries: [],
                  catalogueSummary: "codex: gpt-5-codex",
                  now: "2026-09-10T00:00:00.000Z",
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
            Layer.provide(makeSqlitePersistenceLive(dbPath)),
          ),
        ),
        Layer.provide(authenticatedAuthLayer),
      );
      const appLayer = HttpRouter.serve(routesLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
        Layer.provideMerge(
          NodeHttpServer.layer(NodeHttp.createServer, {
            host: "127.0.0.1",
            port: 0,
          }),
        ),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(ServerConfig.layerTest(workspaceDir, rootDir)),
        Layer.provideMerge(FetchHttpClient.layer),
      );
      const seedLayer = ProductStoreLive.pipe(
        Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
        Layer.provideMerge(NodeServices.layer),
        Layer.provideMerge(ServerConfig.layerTest(workspaceDir, rootDir)),
      );

      const catalogue: Domain.ModelCatalogue = [
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Codex",
          enabled: true,
          installed: true,
          status: "ready",
          models: [
            {
              slug: "gpt-5-codex",
              name: "GPT-5 Codex",
              aliases: ["terra"],
              available: true,
            },
          ],
        },
      ];
      const planResult = Domain.planFromRequest(
        { objective: "add a small feature", implementers: [{ model: "terra" }] },
        catalogue,
        "plan-recovery-1",
        "2026-09-10T00:00:00.000Z",
      );
      assert.equal(planResult._tag, "Success");
      if (planResult._tag !== "Success") throw new Error("expected a plan");
      const plan = planResult.success;
      const approvalRecord: Domain.PlanApproval = {
        ...plan.approval,
        planFingerprint: Domain.computePlanFingerprint(plan),
      };

      return yield* Effect.gen(function* () {
        const baseUrl = yield* Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) {
            assert.fail(`Expected TCP address, got ${address}`);
          }
          return `http://127.0.0.1:${address.port}`;
        });

        yield* Effect.provide(
          Effect.gen(function* () {
            const store = yield* ProductStore;
            yield* store.savePlan(plan);
            yield* store.saveApproval(plan.planId, approvalRecord, "2026-09-10T00:00:00.000Z");
            // Simulate a crash after session creation but before acceptance was
            // recorded: the run sits in needs-recovery-decision with a held lease.
            const acquired = yield* store.acquireWriter(
              workspaceDir,
              plan.planId,
              "2026-09-10T00:00:00.000Z",
            );
            if (!acquired.ok) throw new Error("expected lease");
            yield* store.recordDispatch({
              runId: plan.planId,
              stepId: "impl-0",
              planId: plan.planId,
              commandId: "cmd-recovery",
              threadId: "",
              worktreePath: workspaceDir,
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
              dispatchedAt: "2026-09-10T00:00:00.000Z",
              leaseId: acquired.lease.leaseId,
              leaseHeartbeatToken: acquired.lease.heartbeatToken,
              outcomeStatus: null,
            });
            yield* store.saveRunState({
              runId: plan.planId,
              planId: plan.planId,
              stepId: "impl-0",
              planFingerprint: approvalRecord.planFingerprint!,
              commandId: "cmd-recovery",
              projectId: "project-1",
              harnessSessionId: "session-1",
              worktreePath: workspaceDir,
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
              message: "implement: add a small feature",
              state: "needs-recovery-decision",
              createdAt: "2026-09-10T00:00:00.000Z",
              updatedAt: "2026-09-10T00:00:00.000Z",
            });
          }),
          seedLayer,
        );

        // The run reports its recovery state and the reason over the API.
        const before = yield* HttpClient.get(`${baseUrl}/api/product/runs/plan-recovery-1/impl-0`);
        assert.equal(before.status, 200);
        const beforeBody = (yield* before.json) as {
          readonly run: { readonly state: string; readonly errorDetail?: string };
        };
        assert.equal(beforeBody.run.state, "needs-recovery-decision");

        // The operator decides: fail. The lease is released.
        const decide = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-recovery-1/impl-0/recovery`,
          {
            decision: "fail",
            reason: "the work never landed",
          },
        );
        assert.equal(decide.status, 200, `recovery decide status ${decide.status}`);

        const after = yield* HttpClient.get(`${baseUrl}/api/product/runs/plan-recovery-1/impl-0`);
        const afterBody = (yield* after.json) as {
          readonly run: { readonly state: string; readonly errorDetail?: string };
          readonly events: ReadonlyArray<{ readonly kind: string }>;
        };
        assert.equal(afterBody.run.state, "failed");
        assert.equal(
          afterBody.events.some((event) => event.kind === "recovery-decision"),
          true,
        );

        // A second decision on a non-pending run is refused (conflict).
        const second = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-recovery-1/impl-0/recovery`,
          { decision: "cancel", reason: "too late" },
        );
        assert.equal(second.status, 409);

        // The project-first review surface is wired and authenticated: an
        // unknown project is a 404, and archive of an unknown project is a 404.
        const overviewMissing = yield* HttpClient.get(
          `${baseUrl}/api/product/projects/not-a-project/overview`,
        );
        assert.equal(overviewMissing.status, 404);
        const archiveMissing = yield* jsonPost(
          `${baseUrl}/api/product/projects/not-a-project/worktrees/archive`,
          { worktreePath: "C:/nope" },
        );
        assert.equal(archiveMissing.status, 404);

        // A step's trusted-check contract must survive the wire. If the plan
        // schema drops it, required checks can never be configured through the
        // product's own API and acceptance gating silently never engages.
        const checkedPlan = {
          planId: "plan-checks",
          objective: "a plan with a check contract",
          createdAt: "2026-09-18T00:00:00.000Z",
          steps: [
            {
              id: "impl-0",
              objective: "implement",
              roles: ["implementer"],
              target: {
                providerInstanceId: "test-provider",
                providerDriver: "test",
                providerModelId: "test-model",
                displayModelName: "Test Model",
                agentProfile: "implementer",
                worktreePolicy: { mode: "create-isolated" },
                sessionPolicy: { mode: "fresh", restartSafe: false },
              },
              dependencies: [],
              requestedPermissions: [],
              risks: [],
              requiredChecks: ["git-status"],
              advisoryChecks: ["lint"],
            },
          ],
          approval: { state: "awaiting-approval" },
          requestedPermissions: [],
          risks: [],
        };
        const savedChecked = yield* jsonPost(`${baseUrl}/api/product/plans`, checkedPlan);
        assert.equal(savedChecked.status, 200);
        const reloadedChecked = yield* HttpClient.get(
          `${baseUrl}/api/product/plans/plan-checks`,
        ).pipe(Effect.flatMap((response) => response.json));
        const checkedStep = (
          reloadedChecked as { readonly steps: ReadonlyArray<Record<string, unknown>> }
        ).steps[0];
        assert.deepEqual(checkedStep?.requiredChecks, ["git-status"]);
        assert.deepEqual(checkedStep?.advisoryChecks, ["lint"]);

        // Review-surface refusals are the caller's fault, not the server's: an
        // unknown run is a 404, and a diff path the client invented is a 400
        // that names the problem. Reporting these as 500s hid the reason from
        // the operator and made ordinary refusals look like crashes.
        const reviewMissingRun = yield* HttpClient.get(
          `${baseUrl}/api/product/runs/not-a-plan/not-a-step/review`,
        );
        assert.equal(reviewMissingRun.status, 404);

        const diffMissingRun = yield* jsonPost(
          `${baseUrl}/api/product/runs/not-a-plan/not-a-step/diff`,
          { path: "calc.py" },
        );
        assert.equal(diffMissingRun.status, 404);

        const reviewedMissingRun = yield* jsonPost(
          `${baseUrl}/api/product/runs/not-a-plan/not-a-step/files/reviewed`,
          { path: "calc.py", reviewed: true },
        );
        assert.equal(reviewedMissingRun.status, 404);

        // Framework plan build: a draft plan resolved against the server
        // catalogue with a fingerprint; a missing model is refused, never
        // silently substituted.
        const frameworkPayload = {
          frameworkId: "fw-http",
          version: 1,
          name: "HTTP framework",
          roles: {
            planner: {
              selector: {
                kind: "exact",
                providerInstanceId: "codex",
                providerModelId: "gpt-5-codex",
              },
            },
            prompter: {
              selector: {
                kind: "exact",
                providerInstanceId: "codex",
                providerModelId: "gpt-5-codex",
              },
            },
            implementers: [
              {
                selector: {
                  kind: "exact",
                  providerInstanceId: "codex",
                  providerModelId: "gpt-5-codex",
                },
              },
            ],
            reviewer: {
              selector: {
                kind: "exact",
                providerInstanceId: "codex",
                providerModelId: "gpt-5-codex",
              },
            },
          },
          stages: [
            { role: "implementer", count: 1, dependencies: [], parallelGroup: "" },
            { role: "reviewer", count: 1, dependencies: ["impl-0"], parallelGroup: "" },
          ],
          worktreeStrategy: "isolated-per-writer",
          policy: {
            requiredPermissions: [],
            approvalGates: [],
            trustedChecks: [],
            retryLimit: 0,
            timeoutMs: 60000,
            questionRouting: { implementerToRoles: ["reviewer"], escalateToOperator: [] },
            correctionRouting: "same-worktree",
            fallback: { allowUnavailableFallbackToDefault: false },
          },
          createdAt: "2026-09-13T00:00:00.000Z",
        };
        const saveFramework = yield* jsonPost(
          `${baseUrl}/api/product/frameworks`,
          frameworkPayload,
        );
        assert.equal(saveFramework.status, 200);

        const build = yield* jsonPost(`${baseUrl}/api/product/frameworks/fw-http/build`, {
          objective: "add a feature",
          planId: "plan-built-1",
          projectId: "project-1",
        });
        assert.equal(build.status, 200);
        const builtBody = (yield* build.json) as {
          readonly plan: {
            readonly approval: { readonly state: string };
            readonly steps: ReadonlyArray<{
              readonly target: { readonly providerModelId: string };
            }>;
          };
          readonly planFingerprint: string;
        };
        // The built plan is approval-gated (draft) and uses the exact requested model.
        assert.equal(builtBody.plan.approval.state, "draft");
        assert.equal(builtBody.plan.steps[0]!.target.providerModelId, "gpt-5-codex");
        assert.equal(builtBody.planFingerprint.length, 64);

        // A missing model stops the build: no silent substitution.
        const badFramework = {
          ...frameworkPayload,
          frameworkId: "fw-bad",
          roles: {
            ...frameworkPayload.roles,
            implementers: [
              {
                selector: {
                  kind: "exact",
                  providerInstanceId: "codex",
                  providerModelId: "does-not-exist",
                },
              },
            ],
          },
        };
        const saveBad = yield* jsonPost(`${baseUrl}/api/product/frameworks`, badFramework);
        assert.equal(saveBad.status, 200);
        const buildBad = yield* jsonPost(`${baseUrl}/api/product/frameworks/fw-bad/build`, {
          objective: "add a feature",
          planId: "plan-built-2",
          projectId: "project-1",
        });
        assert.equal(buildBad.status, 400);
      }).pipe(Effect.provide(appLayer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
