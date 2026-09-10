/**
 * Durable host integration: plans, approvals, check definitions, evidence, and
 * human decisions persist in the T3 host's SQLite, and dispatch validates the
 * stored approved plan, holds a durable canonical worktree lease, pins the
 * exact provider/model, and records the dispatch.
 *
 * Replay: a fresh store instance over the same database reloads the approved
 * plan, the durable lease, and the dispatch record, and never resends an
 * already-dispatched step. Duplicate-command: a second prepareDispatch for the
 * same run/step is refused, and the engine returns the same sequence for the
 * same commandId without starting a second provider turn.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Domain from "@review-workspace-next/product-domain";
import {
  ProductDispatch,
  ProductDispatchLive,
  ProductStore,
  ProductStoreLive,
} from "@review-workspace-next/product-store";
import * as Result from "effect/Result";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as NodeServices from "@effect/platform-node/NodeServices";

import type { TestTurnResponse } from "./TestProviderAdapter.integration.ts";
import {
  gitRefExists,
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";
import { checkpointRefForThreadTurn } from "../src/checkpointing/Utils.ts";
import type {
  CheckpointDiffFinalizedReceipt,
  TurnProcessingQuiescedReceipt,
} from "../src/orchestration/Services/RuntimeReceiptBus.ts";
import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";

const PROJECT_ID = ProjectId.make("project-durable-1");
const THREAD_ID = ThreadId.make("thread-durable-1");
const FIXTURE_TURN_ID = "fixture-turn-durable";
const CODEX_PROVIDER = ProviderDriverKind.make("codex");

function nowIso() {
  return "2026-09-08T00:00:00.000Z";
}

function gitIn(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Run a store-backed program against a fresh store layer over the given db. */
function withStoreLayer<A, E>(
  dbPath: string,
  program: Effect.Effect<A, E, ProductDispatch | ProductStore>,
): Effect.Effect<A, E> {
  return Effect.provide(program, makeStoreLayer(dbPath)).pipe(Effect.orDie);
}

const withHarness = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: CODEX_PROVIDER }),
    use,
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

it.live("runs the durable loop: store plan → approve → dispatch → engine → accept → replay", () =>
  withHarness((harness) =>
    Effect.gen(function* () {
      const provider = harness.adapterHarness?.provider ?? CODEX_PROVIDER;
      const instanceId = defaultInstanceIdForDriver(provider);

      // 1. Controller produces a plan whose implementer resolves exactly.
      const catalogue: Domain.ModelCatalogue = [
        {
          instanceId,
          driver: provider,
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
        "plan-durable-1",
        nowIso(),
      );
      assert.equal(Result.isSuccess(planResult), true);
      if (!Result.isSuccess(planResult)) throw new Error("expected a plan");
      const plan = planResult.success;

      // 2. The durable store accepts the plan and later an approval, then
      //    dispatch validates the stored approved plan and pins the exact
      //    provider/model. A duplicate dispatch of the same run/step is refused.
      const prepared = yield* withStoreLayer(
        harness.dbPath,
        Effect.gen(function* () {
          const store = yield* ProductStore;
          const dispatchService = yield* ProductDispatch;

          yield* store.savePlan(plan);
          const awaiting = Domain.requestApproval(plan);
          if (!awaiting.ok) throw new Error("expected approval request");
          const approved = Domain.approve(awaiting.plan, "operator", nowIso());
          if (!approved.ok) throw new Error("expected approval");
          yield* store.savePlan(approved.plan);
          yield* store.saveApproval(approved.plan.planId, approved.plan.approval, nowIso());

          const result = yield* dispatchService.prepareDispatch({
            planId: approved.plan.planId,
            stepId: "impl-0",
            threadId: String(THREAD_ID),
            commandId: "cmd-durable-1",
            now: nowIso(),
            worktreePath: harness.workspaceDir,
            agentProfiles: new Set(["implementer"]),
          });
          assert.equal(result.providerInstanceId, instanceId);
          assert.equal(result.providerModelId, "gpt-5-codex");
          assert.deepEqual(result.modelSelection, { instanceId, model: "gpt-5-codex" });

          const duplicate = yield* Effect.exit(
            dispatchService.prepareDispatch({
              planId: approved.plan.planId,
              stepId: "impl-0",
              threadId: String(THREAD_ID),
              commandId: "cmd-durable-2",
              now: nowIso(),
              worktreePath: harness.workspaceDir,
              agentProfiles: new Set(["implementer"]),
            }),
          );
          assert.equal(duplicate._tag, "Failure");
          return result;
        }),
      );

      // 3. Replay: a fresh store instance over the same database reloads the
      //    approved plan, the durable lease, and the in-flight dispatch, and
      //    refuses to resend the step.
      yield* withStoreLayer(
        harness.dbPath,
        Effect.gen(function* () {
          const replayStore = yield* ProductStore;
          const replayDispatch = yield* ProductDispatch;

          const reloaded = yield* replayStore.loadPlan("plan-durable-1");
          assert.equal(reloaded._tag, "Some");
          if (reloaded._tag === "Some") {
            assert.equal(reloaded.value.approval.state, "approved");
            assert.equal(reloaded.value.steps[0]!.target.providerModelId, "gpt-5-codex");
          }
          const approvalReloaded = yield* replayStore.loadApproval("plan-durable-1");
          assert.equal(approvalReloaded._tag, "Some");
          const heldAfterReplay = yield* replayStore.isWriterHeld(harness.workspaceDir);
          assert.equal(heldAfterReplay, true);
          const reconciled = yield* replayDispatch.reconcile();
          assert.equal(reconciled.inFlightDispatches.length, 1);
          assert.equal(reconciled.inFlightDispatches[0]!.commandId, "cmd-durable-1");
          const resend = yield* Effect.exit(
            replayDispatch.prepareDispatch({
              planId: "plan-durable-1",
              stepId: "impl-0",
              threadId: String(THREAD_ID),
              commandId: "cmd-durable-3",
              now: nowIso(),
              worktreePath: harness.workspaceDir,
              agentProfiles: new Set(["implementer"]),
            }),
          );
          assert.equal(resend._tag, "Failure");
        }),
      );

      // 4. Dispatch the pinned step on the real engine with the exact model
      //    selection, then wait for the turn to finish.
      const pinnedModelSelection = {
        instanceId: ProviderInstanceId.make(prepared.modelSelection.instanceId),
        model: prepared.modelSelection.model,
      };
      yield* harness.engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-durable"),
        projectId: PROJECT_ID,
        title: "Durable Project",
        workspaceRoot: harness.workspaceDir,
        defaultModelSelection: pinnedModelSelection,
        createdAt: nowIso(),
      });
      yield* harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-durable"),
        threadId: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Durable Thread",
        modelSelection: pinnedModelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: harness.workspaceDir,
        createdAt: nowIso(),
      });

      const turnResponse: TestTurnResponse = {
        events: [
          {
            type: "turn.started",
            eventId: EventId.make("evt-durable-1"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
          },
          {
            type: "message.delta",
            eventId: EventId.make("evt-durable-2"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
            delta: "Implemented the feature.\n",
          },
          {
            type: "turn.completed",
            eventId: EventId.make("evt-durable-3"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
            status: "completed",
          },
        ],
      };
      yield* harness.adapterHarness!.queueTurnResponseForNextSession(turnResponse);

      const firstTurnSequence = yield* harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-durable-1"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-durable-1"),
          role: "user",
          text: "Add a small feature",
          attachments: [],
        },
        modelSelection: pinnedModelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: nowIso(),
      });

      const finalizedReceipt = yield* harness.waitForReceipt(
        (receipt): receipt is CheckpointDiffFinalizedReceipt =>
          receipt.type === "checkpoint.diff.finalized" &&
          receipt.threadId === THREAD_ID &&
          receipt.checkpointTurnCount === 1,
      );
      if (finalizedReceipt.type !== "checkpoint.diff.finalized") {
        throw new Error("Expected checkpoint.diff.finalized receipt.");
      }
      assert.equal(finalizedReceipt.status, "ready");
      yield* harness.waitForReceipt(
        (receipt): receipt is TurnProcessingQuiescedReceipt =>
          receipt.type === "turn.processing.quiesced" &&
          receipt.threadId === THREAD_ID &&
          receipt.checkpointTurnCount === 1,
      );
      yield* harness.drainProviderRuntime;
      yield* harness.drainCheckpointReactor;

      const thread = yield* harness.waitForThread(
        THREAD_ID,
        (entry) =>
          entry.session?.status === "ready" &&
          entry.checkpoints.length === 1 &&
          entry.messages.some(
            (message) => message.role === "assistant" && message.streaming === false,
          ),
      );
      assert.equal(thread.modelSelection.model, "gpt-5-codex");

      // 5. Duplicate-command at the engine layer: the same commandId returns the
      //    same sequence and does not start a second provider turn.
      const sessionCountBefore = harness.adapterHarness?.getStartCount() ?? 0;
      const replaySequence = yield* harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-durable-1"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-durable-1"),
          role: "user",
          text: "Add a small feature",
          attachments: [],
        },
        modelSelection: pinnedModelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: nowIso(),
      });
      assert.equal(replaySequence.sequence, firstTurnSequence.sequence);
      assert.equal(harness.adapterHarness?.getStartCount(), sessionCountBefore);

      // 6. Complete the dispatch: outcome recorded, lease released; then persist
      //    evidence, a check definition, and the human decision.
      yield* withStoreLayer(
        harness.dbPath,
        Effect.gen(function* () {
          const replayStore = yield* ProductStore;
          const replayDispatch = yield* ProductDispatch;
          yield* replayDispatch.completeDispatch({
            runId: "plan-durable-1",
            stepId: "impl-0",
            status: "completed",
            finishedAt: nowIso(),
          });
          assert.equal(yield* replayStore.isWriterHeld(harness.workspaceDir), false);

          NodeFS.writeFileSync(`${harness.workspaceDir}/README.md`, "v1\nimplementation\n", "utf8");
          const ref0 = checkpointRefForThreadTurn(THREAD_ID, 0);
          const ref1 = checkpointRefForThreadTurn(THREAD_ID, 1);
          assert.equal(gitRefExists(harness.workspaceDir, ref0), true);
          assert.equal(gitRefExists(harness.workspaceDir, ref1), true);
          const tracked = gitIn(harness.workspaceDir, ["diff", "--name-only", "HEAD"])
            .trim()
            .split("\n")
            .filter((path) => path.length > 0);
          const fingerprint = Domain.computeDiffFingerprint({
            baseRef: ref1,
            currentRef: "working-tree",
            files: tracked.map((path) => ({
              path,
              status: "M",
              patchHash: NodeCrypto.createHash("sha256").update(path).digest("hex"),
            })),
          });
          const evidence: Domain.VerificationEvidence = {
            evidenceId: "ev-durable-1",
            runId: "plan-durable-1",
            sessionId: "fixture-session-durable",
            providerInstanceId: instanceId,
            providerModelId: "gpt-5-codex",
            projectId: String(PROJECT_ID),
            worktreePath: harness.workspaceDir,
            baseRef: ref1,
            currentRef: "working-tree",
            diffFingerprint: fingerprint,
            changedFiles: tracked,
            conflicts: [],
            trustedCheckResults: [],
            reviewFindings: [],
            capturedAt: nowIso(),
          };
          const check: Domain.TrustedCheckConfig = {
            checkId: "git-status",
            command: ["git", "-C", harness.workspaceDir, "status", "--porcelain"],
            directory: harness.workspaceDir,
            timeoutMs: 30_000,
            environment: ["PATH"],
            required: true,
            definitionHash: "def-hash-durable",
          };
          const approvedCheck = {
            ...check,
            definitionHash: Domain.computeDefinitionHash(check),
          };
          const acceptance: Domain.HumanAcceptance = {
            runId: "plan-durable-1",
            accepted: true,
            decidedAt: nowIso(),
            decidedBy: "operator",
            planId: "plan-durable-1",
          };
          yield* replayStore.saveEvidence(evidence);
          yield* replayStore.saveCheckDefinition(approvedCheck, nowIso());
          yield* replayStore.saveAcceptance(acceptance);
        }),
      );

      // 7. Replay after acceptance: everything persisted survives a fresh store.
      yield* withStoreLayer(
        harness.dbPath,
        Effect.gen(function* () {
          const finalStore = yield* ProductStore;
          const evidenceReloaded = yield* finalStore.loadEvidenceByRun("plan-durable-1");
          assert.equal(evidenceReloaded.length, 1);
          assert.equal(evidenceReloaded[0]!.providerModelId, "gpt-5-codex");
          const acceptanceReloaded = yield* finalStore.loadAcceptance("plan-durable-1");
          assert.equal(acceptanceReloaded._tag, "Some");
          if (acceptanceReloaded._tag === "Some") {
            assert.equal(acceptanceReloaded.value.accepted, true);
          }
          const checksReloaded = yield* finalStore.listCheckDefinitions();
          assert.equal(checksReloaded.length, 1);
          assert.equal(
            checksReloaded[0]!.definitionHash,
            Domain.computeDefinitionHash({
              checkId: "git-status",
              command: ["git", "-C", harness.workspaceDir, "status", "--porcelain"],
              directory: harness.workspaceDir,
              timeoutMs: 30_000,
              environment: ["PATH"],
              required: true,
            }),
          );
          const dispatchReloaded = yield* finalStore.getDispatch("plan-durable-1", "impl-0");
          assert.equal(dispatchReloaded._tag, "Some");
          if (dispatchReloaded._tag === "Some") {
            assert.equal(dispatchReloaded.value.outcomeStatus, "completed");
          }
          assert.equal(yield* finalStore.isWriterHeld(harness.workspaceDir), false);
        }),
      );
    }),
  ),
);

function makeStoreLayer(dbPath: string) {
  return Layer.provideMerge(ProductDispatchLive, ProductStoreLive).pipe(
    Layer.provideMerge(makeSqlitePersistenceLive(dbPath)),
    Layer.provideMerge(NodeServices.layer),
  );
}
