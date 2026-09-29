/**
 * Harness dispatch integration: the complete approved-plan-to-provider-turn
 * path over T3's real orchestration engine, SQLite event infrastructure, a
 * real temporary Git repository, the new provider-neutral harness boundary,
 * and the authenticated product HTTP surface, with a scripted T3 provider.
 *
 * Evidence classification: protocol simulation / local integration. The
 * provider turn is scripted by the in-process TestProviderAdapter; the
 * orchestration engine, event store, reactors, checkpointing, and Git are real.
 * A fake provider can never satisfy the real-provider criterion.
 */

// @effect-diagnostics nodeBuiltinImport:off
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
  EventId,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  defaultInstanceIdForDriver,
  type ServerProvider,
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

import type { TestTurnResponse } from "./TestProviderAdapter.integration.ts";
import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";
import type {
  CheckpointDiffFinalizedReceipt,
  TurnProcessingQuiescedReceipt,
} from "../src/orchestration/Services/RuntimeReceiptBus.ts";
import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";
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

function backendError(operation: string, cause: unknown): T3BackendError {
  const detail =
    typeof cause === "object" && cause !== null && "message" in cause
      ? String((cause as { readonly message: unknown }).message)
      : String(cause);
  return { kind: "provider-error", detail: `${operation}: ${detail}` };
}

function optionFromNullable<A>(value: A | null | undefined): Option.Option<A> {
  return value === null || value === undefined ? Option.none() : Option.some(value);
}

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
        slug: "gpt-5-codex",
        name: "GPT-5 Codex",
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

/** The T3 runtime seam over the integration harness's real services. */
function t3RuntimeLayer(harness: OrchestrationIntegrationHarness, snapshot: ServerProvider) {
  const mockGitWorkflow = {
    createWorktree: () =>
      Effect.die("createWorktree is not exercised by the harness dispatch integration test"),
  } as unknown as GitWorkflowService["Service"];
  const runtime: T3RuntimeShape = {
    listProviders: Effect.succeed([snapshot]),
    getProject: (projectId) =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot_) =>
          optionFromNullable(
            snapshot_.projects.find((project) => String(project.id) === projectId),
          ),
        ),
        Effect.mapError((cause) => backendError("get-project", cause)),
      ),
    listProjects: () =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot_) =>
          snapshot_.projects.filter((project) => project.deletedAt === null),
        ),
        Effect.mapError((cause) => backendError("list-projects", cause)),
      ),
    getThread: (threadId) =>
      harness.snapshotQuery.getSnapshot().pipe(
        Effect.map((snapshot_) =>
          optionFromNullable(snapshot_.threads.find((thread) => String(thread.id) === threadId)),
        ),
        Effect.mapError((cause) => backendError("get-thread", cause)),
      ),
    dispatch: (command) =>
      harness.engine
        .dispatch(command)
        .pipe(Effect.mapError((cause) => backendError(`dispatch:${command.type}`, cause))),
    streamProviderRuntimeEvents: harness.providerService.streamEvents.pipe(
      Stream.mapError((cause) => backendError("stream-events", cause)),
    ),
    streamTurnStartFailures: Stream.empty,
    createWorktree: (input) =>
      mockGitWorkflow
        .createWorktree(input)
        .pipe(Effect.mapError((cause) => backendError("create-worktree", cause))),
  };
  return Layer.succeed(T3Runtime, runtime);
}

const withHarness = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: ProviderDriverKind.make("codex") }),
    use,
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

it.live(
  "runs an approved stored plan to exactly one real-engine provider turn over the harness boundary and HTTP surface",
  () =>
    withHarness((harness) =>
      Effect.gen(function* () {
        const provider = harness.adapterHarness?.provider ?? ProviderDriverKind.make("codex");
        const instanceId = defaultInstanceIdForDriver(provider);
        const snapshot = codexProviderSnapshot();

        yield* harness.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-harness-project"),
          projectId: PROJECT_ID,
          title: "Harness Project",
          workspaceRoot: harness.workspaceDir,
          defaultModelSelection: { instanceId, model: "gpt-5-codex" },
          createdAt: NOW,
        });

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

        const t3Layer = t3RuntimeLayer(harness, snapshot);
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
                    catalogueSummary: "codex: gpt-5-codex",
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

            const turnResponse: TestTurnResponse = {
              events: [
                {
                  type: "turn.started",
                  eventId: EventId.make("evt-harness-1"),
                  provider,
                  createdAt: NOW,
                  threadId: "thread-harness-placeholder",
                  turnId: "fixture-turn-harness",
                },
                {
                  type: "message.delta",
                  eventId: EventId.make("evt-harness-2"),
                  provider,
                  createdAt: NOW,
                  threadId: "thread-harness-placeholder",
                  turnId: "fixture-turn-harness",
                  delta: "Implemented the feature.\n",
                },
                {
                  type: "turn.completed",
                  eventId: EventId.make("evt-harness-3"),
                  provider,
                  createdAt: NOW,
                  threadId: "thread-harness-placeholder",
                  turnId: "fixture-turn-harness",
                  status: "completed",
                },
              ],
            };
            // The approval auto-launches the pipeline (one approval dispatches the
            // dependency-free step), so the session's scripted turn must be queued
            // before the approval is granted.
            yield* harness.adapterHarness!.queueTurnResponseForNextSession(turnResponse);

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
            assert.equal(started.run.state, "running");
            assert.equal(typeof started.run.harnessSessionId, "string");

            const finalizedReceipt = yield* harness.waitForReceipt(
              (receipt): receipt is CheckpointDiffFinalizedReceipt =>
                receipt.type === "checkpoint.diff.finalized" && receipt.checkpointTurnCount === 1,
            );
            if (finalizedReceipt.type !== "checkpoint.diff.finalized") {
              throw new Error("Expected checkpoint.diff.finalized receipt.");
            }
            yield* harness.waitForReceipt(
              (receipt): receipt is TurnProcessingQuiescedReceipt =>
                receipt.type === "turn.processing.quiesced" && receipt.checkpointTurnCount === 1,
            );
            yield* harness.drainProviderRuntime;
            yield* harness.drainCheckpointReactor;

            const thread = yield* harness.waitForThread(
              ThreadId.make(started.run.harnessSessionId!),
              (entry) =>
                entry.session?.status === "ready" &&
                entry.messages.some(
                  (message) => message.role === "assistant" && message.streaming === false,
                ),
            );
            // The exact approved provider/model reached T3.
            assert.equal(String(thread.modelSelection.instanceId), String(instanceId));
            assert.equal(thread.modelSelection.model, "gpt-5-codex");
            assert.equal(
              Domain.canonicalPath(thread.worktreePath ?? ""),
              Domain.canonicalPath(harness.workspaceDir),
            );
            assert.equal(harness.adapterHarness?.getStartCount(), 1);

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
              Layer.provideMerge(ProductStoreLive, makeSqlitePersistenceLive(harness.dbPath)),
            ).pipe(Effect.provide(NodeServices.layer));

            // Repeating the same command must not create another provider turn.
            const duplicateResponse = yield* jsonPost(`${baseUrl}/api/product/runs/start`, {
              planId: "plan-harness-1",
              stepId: "impl-0",
              commandId: "cmd-harness-run-1",
              projectId: String(PROJECT_ID),
            });
            assert.equal(duplicateResponse.status, 409);
            assert.equal(harness.adapterHarness?.getStartCount(), 1);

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
              Layer.provideMerge(ProductStoreLive, makeSqlitePersistenceLive(harness.dbPath)),
            ).pipe(Effect.provide(NodeServices.layer));
            assert.equal(Option.isSome(acceptance), true);
            if (Option.isSome(acceptance)) assert.equal(acceptance.value.accepted, true);
          }).pipe(Effect.provide(appLayer)),
        );
      }),
    ),
);
