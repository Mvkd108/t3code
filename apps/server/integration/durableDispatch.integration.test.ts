import * as Option from "effect/Option";
import { ProjectStoreV2 } from "../src/orchestration-v2/ProjectStore.ts";
import { operationTerminalEvidence } from "../src/product/nativeStopEvidence.ts";

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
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

import {
  makeProductOrchestrationHarness,
  FIXTURE_MODEL,
  seedProductProject,
} from "./ProductOrchestrationHarness.integration.ts";
import { runOrchestratorV2Scenario } from "../src/orchestration-v2/testkit/OrchestratorScenario.ts";
import { provideDeterministicTestRuntime } from "../src/orchestration-v2/testkit/DeterministicRuntime.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import { layerFromPath as makeSqlitePersistenceLive } from "../src/persistence/Sqlite.ts";

const PROJECT_ID = ProjectId.make("project-durable-1");
const THREAD_ID = ThreadId.make("thread-durable-1");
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

it.live("runs the durable loop: store plan → approve → dispatch → engine → accept → replay", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* makeProductOrchestrationHarness(
        "product-durable-dispatch",
        "Add a small feature",
      );
      const completed = yield* Effect.scoped(
        Effect.gen(function* () {
          const provider = CODEX_PROVIDER;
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
                  slug: FIXTURE_MODEL,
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
              assert.equal(result.providerModelId, FIXTURE_MODEL);
              assert.deepEqual(result.modelSelection, { instanceId, model: FIXTURE_MODEL });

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
                assert.equal(reloaded.value.steps[0]!.target.providerModelId, FIXTURE_MODEL);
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

          // Native V2 receipt and exact replayed provider turn, on the same durable SQLite.
          const engine = yield* Orchestrator.OrchestratorV2;
          const pinnedModelSelection = {
            instanceId: ProviderInstanceId.make(prepared.modelSelection.instanceId),
            model: prepared.modelSelection.model,
          };
          yield* seedProductProject(
            PROJECT_ID,
            harness.workspaceDir,
            pinnedModelSelection,
            nowIso(),
          );
          yield* engine.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cmd-thread-durable"),
            threadId: THREAD_ID,
            projectId: PROJECT_ID,
            title: "Durable Thread",
            modelSelection: pinnedModelSelection,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            runtimeMode: "approval-required",
            branch: null,
            worktreePath: harness.workspaceDir,
          });
          const command = {
            type: "message.dispatch" as const,
            createdBy: "user" as const,
            creationSource: "web" as const,
            commandId: CommandId.make("cmd-durable-1"),
            threadId: THREAD_ID,
            messageId: MessageId.make("msg-durable-1"),
            text: "Add a small feature",
            attachments: [],
            modelSelection: pinnedModelSelection,
            dispatchMode: { type: "start_immediately" as const },
          };
          const firstTurnSequence = yield* engine.dispatch(command);
          const result = yield* runOrchestratorV2Scenario({
            name: "product-durable-dispatch",
            commands: [],
            projectionThreadIds: [THREAD_ID],
            steps: [{ type: "await_thread_idle", threadId: THREAD_ID }],
          });
          const thread = result.projections.get(THREAD_ID)!;
          assert.deepEqual(thread.runs[0]!.modelSelection, pinnedModelSelection);
          assert.equal(thread.runs[0]!.status, "completed");
          assert.equal(thread.providerTurns.length, 1);
          assert.equal(thread.providerTurns[0]!.status, "completed");
          assert.isDefined(operationTerminalEvidence(thread, String(thread.runs[0]!.id)));
          assert.equal(
            thread.messages.some((message) => message.role === "assistant" && !message.streaming),
            true,
          );
          const startCheckpoint = thread.checkpoints.find(
            (checkpoint) =>
              checkpoint.ordinalWithinScope === 0 && checkpoint.appRunOrdinal === null,
          )!;
          const completedCheckpoint = thread.checkpoints.find(
            (checkpoint) => checkpoint.runId === thread.runs[0]!.id,
          )!;
          assert.equal(startCheckpoint.status, "ready");
          assert.equal(completedCheckpoint.status, "ready");

          // Duplicate native command returns its durable receipt without enqueueing another turn.
          const replaySequence = yield* engine.dispatch(command);
          assert.equal(replaySequence.sequence, firstTurnSequence.sequence);
          assert.deepEqual(
            replaySequence.storedEvents.map((event) => event.event.id),
            firstTurnSequence.storedEvents.map((event) => event.event.id),
          );
          const replayProjection = yield* engine.getThreadProjection(THREAD_ID);
          assert.equal(replayProjection.runs.length, 1);
          assert.equal(replayProjection.attempts.length, 1);
          assert.equal(replayProjection.providerTurns.length, 1);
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

              NodeFS.writeFileSync(
                `${harness.workspaceDir}/README.md`,
                "v1\nimplementation\n",
                "utf8",
              );
              const ref0 = startCheckpoint.ref;
              const ref1 = completedCheckpoint.ref;
              assert.equal(
                gitIn(harness.workspaceDir, ["rev-parse", "--verify", ref0]).trim().length > 0,
                true,
              );
              assert.equal(
                gitIn(harness.workspaceDir, ["rev-parse", "--verify", ref1]).trim().length > 0,
                true,
              );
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
                  patchHash: NodeCrypto.createHash("sha256")
                    .update(gitIn(harness.workspaceDir, ["diff", "HEAD", "--", path]))
                    .digest("hex"),
                })),
              });
              const evidence: Domain.VerificationEvidence = {
                evidenceId: "ev-durable-1",
                runId: "plan-durable-1",
                sessionId: "fixture-session-durable",
                providerInstanceId: instanceId,
                providerModelId: FIXTURE_MODEL,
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
              assert.equal(evidenceReloaded[0]!.providerModelId, FIXTURE_MODEL);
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
          return {
            command,
            sequence: firstTurnSequence.sequence,
            eventIds: firstTurnSequence.storedEvents.map((event) => event.event.id),
          };
        }).pipe(Effect.provide(harness.layer), provideDeterministicTestRuntime),
      );
      // Reopen the native runtime too: the persisted command receipt survives its process lifetime.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          const receipt = yield* engine.dispatch(completed.command);
          assert.equal(receipt.sequence, completed.sequence);
          assert.deepEqual(
            receipt.storedEvents.map((event) => event.event.id),
            completed.eventIds,
          );
          const projects = yield* ProjectStoreV2;
          const registered = yield* projects.getShell(PROJECT_ID);
          assert.equal(
            Option.isSome(registered) ? registered.value.workspaceRoot : undefined,
            harness.workspaceDir,
          );
          const restored = yield* engine.getThreadProjection(THREAD_ID);
          assert.equal(restored.runs.length, 1);
          assert.equal(restored.runs[0]!.status, "completed");
          assert.equal(restored.attempts.length, 1);
          assert.equal(restored.providerTurns.length, 1);
        }).pipe(Effect.provide(harness.layer), provideDeterministicTestRuntime),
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
