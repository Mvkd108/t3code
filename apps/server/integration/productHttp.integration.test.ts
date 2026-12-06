// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import * as NodeChildProcess from "node:child_process";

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
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpServer } from "effect/http";

import { deriveServerPaths, ServerConfig } from "../src/config.ts";
import { layerFromPath as makeSqlitePersistenceLive } from "../src/persistence/Sqlite.ts";
import { productHttpApiLayer } from "../src/product/http.ts";
import { Verification, VerificationLive } from "../src/product/verification.ts";
import { ProjectReviewLive } from "../src/product/projectReview.ts";
import { BrowserChecksLive, BrowserCheckExecutor } from "../src/product/browserChecks.ts";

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
        const conditionsResponse = yield* HttpClient.get(
          `${baseUrl}/api/product/affordability/conditions?planId=plan-http-1`,
        );
        assert.equal(conditionsResponse.status, 200);
        const conditions = (yield* conditionsResponse.json) as {
          readonly planId: string;
          readonly taskFingerprint: string;
          readonly startingGitRef: string | null;
          readonly notes: ReadonlyArray<string>;
        };
        assert.equal(conditions.planId, "plan-http-1");
        assert.equal(conditions.taskFingerprint, Domain.hashText(plan.objective));
        assert.equal(conditions.startingGitRef, null);
        assert.equal("inputTokens" in conditions, false);
        assert.match(conditions.notes.join(" "), /no recorded execution/);
        const missingConditions = yield* HttpClient.get(
          `${baseUrl}/api/product/affordability/conditions?planId=missing-plan`,
        );
        assert.equal(missingConditions.status, 404);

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

        // Manual measurements cannot forge app provenance or overwrite record identities.
        const manual = yield* jsonPost(`${baseUrl}/api/product/affordability/measurements`, {
          recordId: "forged-record",
          mode: "app",
          source: "app-recorded",
          comparisonId: "http-comparison",
          taskCategory: "small-fix",
          taskFingerprint: Domain.hashText("small fix"),
          startingGitRef: "baseline-commit",
          completionChecksFingerprint: Domain.hashText("checks"),
          workflow: "direct",
          coverage: "unknown",
          confounders: [],
          planIds: ["forged-plan"],
          quality: { accepted: true, regressions: null },
          counts: { turns: 1, retries: 0, corrections: 0, failedTurns: 0 },
          buckets: [],
          elapsedMs: null,
          operatorMinutes: null,
        });
        assert.equal(manual.status, 200);
        const manualBody = (yield* manual.json) as Domain.AffordabilityMeasurement;
        assert.notEqual(manualBody.recordId, "forged-record");
        assert.equal(manualBody.mode, "manual");
        assert.equal(manualBody.source, "manual-attested");
        assert.deepEqual(manualBody.planIds, []);
        const ledger = yield* HttpClient.get(`${baseUrl}/api/product/affordability/measurements`);
        assert.equal(ledger.status, 200);
        assert.deepEqual(yield* ledger.json, [manualBody]);
        const report = yield* HttpClient.get(
          `${baseUrl}/api/product/affordability/report?comparisonId=http-comparison`,
        );
        assert.equal(report.status, 200);
        const reportBody = (yield* report.json) as unknown as {
          pilotPass: boolean;
          truncated: boolean;
          comparisons: Domain.AffordabilityComparison[];
        };
        assert.equal(reportBody.pilotPass, false);
        assert.equal(reportBody.truncated, false);
        assert.equal(reportBody.comparisons[0]?.verdict, "inconclusive");
        const invalidCapture = yield* jsonPost(`${baseUrl}/api/product/affordability/capture`, {
          comparisonId: "unknown-run",
          taskCategory: "small-fix",
          startingGitRef: "baseline-commit",
          workflow: "direct",
          planIds: ["missing-plan"],
          operatorMinutes: null,
          regressions: null,
          includesAllWork: true,
          paymentModes: [],
          quality: { accepted: true },
          totalTokens: 0,
        });
        assert.equal(invalidCapture.status, 400);
        const bucket: Domain.AffordabilityBucket = {
          providerInstanceId: "codex",
          providerVersion: "test-1",
          providerModelId: "test-model",
          effort: "high",
          paymentMode: "api",
          quotaUnit: null,
          usage: {
            inputTokens: 8,
            outputTokens: 2,
            totalTokens: 10,
            reasoningTokens: null,
            cachedInputTokens: null,
            cacheCreationTokens: null,
            costUsd: 1,
            quotaUnits: null,
          },
        };
        const rejectedCost = yield* jsonPost(`${baseUrl}/api/product/affordability/measurements`, {
          ...manualBody,
          buckets: [{ ...bucket, paymentMode: "subscription" }],
        });
        assert.equal(rejectedCost.status, 400);

        // A bounded read must not pass a pair whose earlier duplicate was excluded.
        const matched: Domain.AffordabilityMeasurement = {
          ...manualBody,
          recordId: "bounded-manual",
          comparisonId: "bounded-pair",
          coverage: "complete",
          quality: { accepted: true, regressions: 0 },
          buckets: [bucket],
          recordedAt: "2026-09-01T00:00:00.000Z",
        };
        assert.equal(
          Domain.evaluateAffordabilityComparison([
            matched,
            { ...matched, recordId: "bounded-app", mode: "app", source: "app-recorded" },
          ]).verdict,
          "pass",
        );
        yield* Effect.gen(function* () {
          const store = yield* ProductStore;
          yield* store.appendAffordabilityRecord({
            ...matched,
            recordId: "earlier-duplicate",
            recordedAt: "2026-08-01T00:00:00.000Z",
          });
          yield* store.appendAffordabilityRecord(matched);
          yield* store.appendAffordabilityRecord({
            ...matched,
            recordId: "bounded-app",
            mode: "app",
            source: "app-recorded",
          });
          for (let index = 0; index < 497; index++) {
            yield* store.appendAffordabilityRecord({
              ...manualBody,
              recordId: `filler-${index}`,
              comparisonId: `filler-${index}`,
              recordedAt: "2026-08-31T00:00:00.000Z",
            });
          }
        }).pipe(Effect.provide(ProductStoreLive));
        const boundedReport = yield* HttpClient.get(
          `${baseUrl}/api/product/affordability/report?comparisonId=bounded-pair`,
        );
        assert.equal(boundedReport.status, 200);
        const boundedBody = (yield* boundedReport.json) as unknown as {
          pilotPass: boolean;
          truncated: boolean;
          comparisons: Domain.AffordabilityComparison[];
          categories: { passes: number }[];
        };
        assert.equal(boundedBody.truncated, true);
        assert.equal(boundedBody.pilotPass, false);
        assert.equal(boundedBody.comparisons[0]?.verdict, "inconclusive");
        assert.equal(
          boundedBody.categories.every((category) => category.passes === 0),
          true,
        );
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

        // The operator decides: fail. The lease stays held until provider stop is proven.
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

        // A silent run can be force-terminated after acknowledgement. Its
        // worktree lease remains held because the provider may still be live.
        yield* Effect.provide(
          Effect.gen(function* () {
            const store = yield* ProductStore;
            const acquired = yield* store.acquireWriter(
              "C:/repo/force-wt",
              "plan-force-1",
              "2026-09-10T00:00:00.000Z",
            );
            if (!acquired.ok) throw new Error("expected lease");
            yield* store.recordDispatch({
              runId: "plan-force-1",
              stepId: "impl-0",
              planId: "plan-force-1",
              commandId: "cmd-force",
              threadId: "",
              worktreePath: "C:/repo/force-wt",
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
              dispatchedAt: "2026-09-10T00:00:00.000Z",
              leaseId: acquired.lease.leaseId,
              leaseHeartbeatToken: acquired.lease.heartbeatToken,
              outcomeStatus: null,
            });
            yield* store.saveRunState({
              runId: "plan-force-1",
              planId: "plan-force-1",
              stepId: "impl-0",
              planFingerprint: "force-fingerprint",
              commandId: "cmd-force",
              projectId: "project-1",
              harnessSessionId: "session-force",
              worktreePath: "C:/repo/force-wt",
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
              message: "implement: add a small feature",
              state: "running",
              createdAt: "2026-09-10T00:00:00.000Z",
              updatedAt: "2026-09-10T00:00:00.000Z",
            });
          }),
          seedLayer,
        );

        const noAck = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-force-1/impl-0/force-terminate`,
          {
            decision: "cancelled",
            reason: "provider silent",
            acknowledgeProviderMayBeLive: false,
          },
        );
        assert.equal(noAck.status, 400, `unacknowledged force-terminate ${noAck.status}`);

        const forced = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-force-1/impl-0/force-terminate`,
          {
            decision: "cancelled",
            reason: "provider silent for twenty minutes",
            acknowledgeProviderMayBeLive: true,
          },
        );
        assert.equal(forced.status, 200, `force-terminate status ${forced.status}`);
        const forcedAfter = yield* HttpClient.get(
          `${baseUrl}/api/product/runs/plan-force-1/impl-0`,
        );
        const forcedBody = (yield* forcedAfter.json) as {
          readonly run: { readonly state: string };
          readonly events: ReadonlyArray<{ readonly kind: string }>;
        };
        assert.equal(forcedBody.run.state, "cancelled");
        assert.equal(
          forcedBody.events.some((event) => event.kind === "recovery-decision"),
          true,
        );
        const unconfirmed = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-force-1/impl-0/provider-stop`,
          {},
        );
        assert.equal(unconfirmed.status, 200);
        assert.equal((yield* unconfirmed.json) as boolean, false);

        // Framework presets instantiate server-side from the operator's exact
        // selectors. Manual parity dispatches one call and no reviewer.
        const preset = yield* jsonPost(`${baseUrl}/api/product/frameworks/presets`, {
          presetId: "manual-parity",
          frameworkId: "framework-manual",
          version: 1,
          selectors: {
            prompter: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5.6-sol",
            },
            implementer: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5.3-codex",
            },
            efforts: { prompter: "high", implementer: "low" },
          },
        });
        assert.equal(preset.status, 200, `preset status ${preset.status}`);
        const presetBody = (yield* preset.json) as {
          readonly expectedModelCalls: number;
          readonly definition: {
            readonly stages: ReadonlyArray<{ readonly role: string }>;
            readonly roles: {
              readonly prompter: { readonly effort?: string };
              readonly implementers: ReadonlyArray<{ readonly effort?: string }>;
            };
          };
        };
        assert.equal(presetBody.expectedModelCalls, 1);
        assert.equal(
          presetBody.definition.stages.some((stage) => stage.role === "reviewer"),
          false,
        );
        // The pinned effort survives the wire into the definition.
        assert.equal(presetBody.definition.roles.prompter.effort, "high");
        assert.equal(presetBody.definition.roles.implementers[0]?.effort, "low");

        // The deterministic router routes a quick edit to the saved Direct
        // framework; explicit choices and availability are the only inputs.
        const savePreset = yield* jsonPost(
          `${baseUrl}/api/product/frameworks`,
          presetBody.definition,
        );
        assert.equal(savePreset.status, 200, `save preset status ${savePreset.status}`);
        const route = yield* jsonPost(`${baseUrl}/api/product/routing/suggest`, {
          taskType: "quick-edit",
        });
        assert.equal(route.status, 200, `route status ${route.status}`);
        const routeBody = (yield* route.json) as {
          readonly decision: { readonly kind: string; readonly frameworkId?: string };
          readonly candidates: ReadonlyArray<{ readonly frameworkId: string }>;
        };
        assert.equal(routeBody.decision.kind, "routed");
        assert.equal(routeBody.decision.frameworkId, "framework-manual");
        assert.equal(
          routeBody.candidates.some((candidate) => candidate.frameworkId === "framework-manual"),
          true,
        );

        // The proposal is recorded in the durable ledger with no secrets.
        const records = yield* HttpClient.get(`${baseUrl}/api/product/routing/records`);
        assert.equal(records.status, 200, `records status ${records.status}`);
        const recordsBody = (yield* records.json) as ReadonlyArray<{
          readonly recordId: string;
          readonly decisionKind: string;
          readonly reason: string;
        }>;
        assert.equal(recordsBody.length >= 1, true);
        assert.equal(
          recordsBody.some((record) => record.decisionKind === "routed"),
          true,
        );

        // The two-call Manual parity preset builds a plan whose project-workspace
        // prompt step survives the HTTP save path (wire union includes the mode).
        const twoCall = yield* jsonPost(`${baseUrl}/api/product/frameworks/presets`, {
          presetId: "manual-parity-two-call",
          frameworkId: "framework-parity",
          version: 1,
          selectors: {
            prompter: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
            },
            implementer: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5-codex",
            },
          },
        });
        assert.equal(twoCall.status, 200, `two-call preset status ${twoCall.status}`);
        const twoCallBody = (yield* twoCall.json) as { readonly definition: unknown };
        const saveTwoCall = yield* jsonPost(
          `${baseUrl}/api/product/frameworks`,
          twoCallBody.definition,
        );
        assert.equal(saveTwoCall.status, 200, `save two-call status ${saveTwoCall.status}`);
        const built = yield* jsonPost(`${baseUrl}/api/product/frameworks/framework-parity/build`, {
          objective: "add parity",
          planId: "plan-parity",
          projectId: "project-1",
        });
        assert.equal(built.status, 200, `build parity status ${built.status}`);
        const parityBuiltBody = (yield* built.json) as {
          readonly plan: {
            readonly steps: ReadonlyArray<{
              readonly id: string;
              readonly roles: ReadonlyArray<string>;
              readonly target: { readonly worktreePolicy: { readonly mode: string } };
            }>;
          };
        };
        const promptStep = parityBuiltBody.plan.steps.find((step) => step.id === "prompt");
        assert.ok(promptStep);
        assert.equal(promptStep.roles.includes("prompt-creator"), true);
        assert.equal(promptStep.target.worktreePolicy.mode, "project-workspace");

        // A balanced preset without a reviewer selector is refused (400): a
        // preset may never invent one.
        const badPreset = yield* jsonPost(`${baseUrl}/api/product/frameworks/presets`, {
          presetId: "balanced",
          frameworkId: "framework-bad",
          version: 1,
          selectors: {
            prompter: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5.6-sol",
            },
            implementer: {
              kind: "exact",
              providerInstanceId: "codex",
              providerModelId: "gpt-5.3-codex",
            },
          },
        });
        assert.equal(badPreset.status, 400, `bad preset status ${badPreset.status}`);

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
            questionRouting: { implementerToRoles: [], escalateToOperator: [] },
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
          routeRecordId: "route-http-1",
        });
        assert.equal(build.status, 200);
        const builtBody = (yield* build.json) as {
          readonly plan: {
            readonly approval: { readonly state: string };
            readonly steps: ReadonlyArray<{
              readonly target: { readonly providerModelId: string };
            }>;
            readonly routeRecordId?: string;
          };
          readonly planFingerprint: string;
        };
        // The built plan is approval-gated (draft) and uses the exact requested model.
        assert.equal(builtBody.plan.approval.state, "draft");
        assert.equal(builtBody.plan.steps[0]!.target.providerModelId, "gpt-5-codex");
        assert.equal(builtBody.planFingerprint.length, 64);
        // The route link survives the build so acceptance can write the outcome back.
        assert.equal(builtBody.plan.routeRecordId, "route-http-1");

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

it.live("runs a browser check over HTTP and replays it without a second interaction", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const rootDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-product-http-browser-",
      });
      const { stateDir, dbPath } = yield* deriveServerPaths(rootDir, undefined).pipe(
        Effect.provideService(Path.Path, path),
      );
      yield* fileSystem.makeDirectory(stateDir, { recursive: true });
      const workspaceDir = path.join(rootDir, "workspace");
      yield* fileSystem.makeDirectory(workspaceDir, { recursive: true });
      NodeChildProcess.execFileSync("git", ["-C", workspaceDir, "init"], { stdio: "pipe" });
      NodeChildProcess.execFileSync(
        "git",
        [
          "-C",
          workspaceDir,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@local",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "--allow-empty",
          "-m",
          "baseline",
        ],
        { stdio: "pipe" },
      );
      const screenshot = path.join(stateDir, "browser-artifacts", "fixture.png");
      yield* fileSystem.makeDirectory(path.dirname(screenshot), { recursive: true });
      yield* fileSystem.writeFile(screenshot, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));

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

      // The browser is a port: one fake session, and we count how many times the
      // service actually opens it. A replay must not open a second one.
      let opens = 0;
      const executorLayer = Layer.succeed(
        BrowserCheckExecutor,
        BrowserCheckExecutor.of({
          open: () =>
            Effect.sync(() => {
              opens += 1;
              const session: Domain.BrowserCheckSession = {
                browserVersion: "chromium-http",
                navigate: async () => {},
                click: async () => {},
                fill: async () => {},
                press: async () => {},
                pageUrl: async () => "http://127.0.0.1:5173/done",
                assertVisible: async () => true,
                assertText: async () => true,
                captureScreenshot: async () => screenshot,
              };
              return session;
            }),
        }),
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
        Layer.provide(
          BrowserChecksLive.pipe(
            Layer.provide(ProductStoreLive),
            Layer.provide(VerificationLive.pipe(Layer.provide(ProductStoreLive))),
            Layer.provide(executorLayer),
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

      yield* Effect.gen(function* () {
        const baseUrl = yield* Effect.gen(function* () {
          const server = yield* HttpServer.HttpServer;
          const address = server.address;
          if (typeof address === "string" || !("port" in address)) {
            assert.fail(`Expected TCP address, got ${address}`);
          }
          return `http://127.0.0.1:${address.port}`;
        });

        yield* Effect.gen(function* () {
          const store = yield* ProductStore;
          yield* store.saveRunState({
            runId: "plan-browser",
            planId: "plan-browser",
            stepId: "impl-0",
            planFingerprint: "fixture",
            commandId: "fixture",
            worktreePath: workspaceDir,
            message: "fixture",
            state: "completed",
            providerInstanceId: "codex",
            providerModelId: "gpt-5-codex",
            createdAt: "2026-09-10T00:00:00.000Z",
            updatedAt: "2026-09-10T00:00:00.000Z",
          });
          const verification = yield* Verification;
          yield* verification.verifyRun({
            runId: "plan-browser",
            stepId: "impl-0",
            now: "2026-09-10T00:00:00.000Z",
          });
        }).pipe(Effect.provide(VerificationLive.pipe(Layer.provideMerge(ProductStoreLive))));

        const recipe: Domain.BrowserCheckRecipe = {
          recipeId: "recipe-http",
          runId: "plan-browser",
          stepId: "impl-0",
          name: "Result page loads",
          worktreePath: workspaceDir,
          start: { kind: "environment-port", port: 5173 },
          viewport: { width: 1280, height: 800 },
          actions: [],
          assertions: [{ kind: "url", contains: "/done" }],
          screenshotPolicy: "always",
        };
        const saveRecipe = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks`,
          recipe,
        );
        assert.equal(saveRecipe.status, 200, `save recipe status ${saveRecipe.status}`);

        const first = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks/recipe-http/run`,
          {},
        );
        assert.equal(first.status, 200, `first run status ${first.status}`);
        const firstSummary = (yield* first.json) as {
          readonly result: string;
          readonly stale: boolean;
          readonly replayRecipeFingerprint?: string;
        };
        assert.equal(firstSummary.result, "passed");
        assert.equal(firstSummary.stale, false);
        assert.equal(firstSummary.replayRecipeFingerprint, undefined);
        assert.equal(opens, 1);
        const image = yield* HttpClient.get(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks/recipe-http/artifacts/0`,
        );
        assert.equal(image.status, 200);
        assert.equal(yield* image.json, "data:image/png;base64,iVBORw0KGgo=");
        const missingImage = yield* HttpClient.get(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks/recipe-http/artifacts/10`,
        );
        assert.equal(missingImage.status, 404);

        // The same recipe on unchanged code replays: no second browser session.
        const replay = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks/recipe-http/run`,
          {},
        );
        assert.equal(replay.status, 200, `replay status ${replay.status}`);
        const replaySummary = (yield* replay.json) as {
          readonly result: string;
          readonly replayRecipeFingerprint?: string;
        };
        assert.equal(replaySummary.result, "passed");
        assert.equal(typeof replaySummary.replayRecipeFingerprint, "string");
        assert.equal(opens, 1);

        // A recipe the host refuses is a refused request, not a server fault.
        const badRecipe = {
          ...recipe,
          recipeId: "recipe-bad",
          actions: [],
          assertions: [],
        };
        const saveBad = yield* jsonPost(
          `${baseUrl}/api/product/runs/plan-browser/impl-0/browser-checks`,
          badRecipe,
        );
        assert.equal(saveBad.status, 400);

        // Link a real plan to a deterministic route, then reject it, and prove
        // the outcome is written back to the route ledger with honest cost.
        const routeFramework = {
          frameworkId: "fw-link",
          version: 1,
          name: "Link framework",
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
            questionRouting: { implementerToRoles: [], escalateToOperator: [] },
            correctionRouting: "same-worktree",
            fallback: { allowUnavailableFallbackToDefault: false },
          },
          createdAt: "2026-09-27T00:00:00.000Z",
        };
        const savedRouteFramework = yield* jsonPost(
          `${baseUrl}/api/product/frameworks`,
          routeFramework,
        );
        assert.equal(savedRouteFramework.status, 200);

        const suggestion = yield* jsonPost(`${baseUrl}/api/product/routing/suggest`, {
          taskType: "quick-edit",
        });
        assert.equal(suggestion.status, 200);
        const suggestionBody = (yield* suggestion.json) as { readonly recordId?: string };
        assert.equal(typeof suggestionBody.recordId, "string");

        const builtForRoute = yield* jsonPost(`${baseUrl}/api/product/frameworks/fw-link/build`, {
          objective: "add a linked feature",
          planId: "plan-link-1",
          projectId: "project-1",
          routeRecordId: suggestionBody.recordId,
        });
        assert.equal(builtForRoute.status, 200, `route build status ${builtForRoute.status}`);

        const rejection = yield* jsonPost(`${baseUrl}/api/product/acceptance`, {
          runId: "plan-link-1",
          stepId: "impl-0",
          accepted: false,
          decidedAt: "2026-09-27T00:00:00.000Z",
          decidedBy: "operator",
          note: "not this route",
        });
        assert.equal(rejection.status, 200, `rejection status ${rejection.status}`);

        const records = yield* HttpClient.get(`${baseUrl}/api/product/routing/records`);
        assert.equal(records.status, 200);
        const recordRows = (yield* records.json) as ReadonlyArray<{
          readonly recordId: string;
          readonly outcome?: string;
          readonly agentCalls?: number;
        }>;
        const linked = recordRows.find((row) => row.recordId === suggestionBody.recordId);
        assert.equal(linked?.outcome, "rejected");
        assert.equal(linked?.agentCalls, 0);

        // A plan's execution budget is reported and an override is durable.
        const budgetBuild = yield* jsonPost(`${baseUrl}/api/product/frameworks/fw-link/build`, {
          objective: "budgeted feature",
          planId: "plan-budget-1",
          projectId: "project-1",
          budget: { maxAgentCalls: 1, maxCostUsd: 2.5 },
        });
        assert.equal(budgetBuild.status, 200, `budget build status ${budgetBuild.status}`);

        const budgetBefore = yield* HttpClient.get(
          `${baseUrl}/api/product/plans/plan-budget-1/budget`,
        );
        assert.equal(budgetBefore.status, 200);
        const budgetBody = (yield* budgetBefore.json) as {
          readonly budget?: { readonly maxAgentCalls?: number; readonly maxCostUsd?: number };
          readonly dispatchedCalls: number;
          readonly override?: unknown;
        };
        assert.equal(budgetBody.budget?.maxAgentCalls, 1);
        assert.equal(budgetBody.budget?.maxCostUsd, 2.5);
        assert.equal(budgetBody.dispatchedCalls, 0);
        assert.equal(budgetBody.override, undefined);

        const grant = yield* jsonPost(
          `${baseUrl}/api/product/plans/plan-budget-1/budget-override`,
          { reason: "accepted the extra spend", grantedBy: "operator" },
        );
        assert.equal(grant.status, 200, `grant status ${grant.status}`);
        const budgetAfter = yield* HttpClient.get(
          `${baseUrl}/api/product/plans/plan-budget-1/budget`,
        );
        const afterBody = (yield* budgetAfter.json) as {
          readonly override?: { readonly reason?: string };
        };
        assert.equal(afterBody.override?.reason, "accepted the extra spend");
      }).pipe(Effect.provide(appLayer));
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
