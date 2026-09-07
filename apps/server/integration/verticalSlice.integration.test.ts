/**
 * Vertical slice: the first product loop against T3's real orchestration
 * engine.
 *
 *   user request → structured plan → exact model resolution → approval →
 *   isolated worktree (writer lease) → T3 provider session (scripted) →
 *   implementation → Git verification → trusted checks → review → human
 *   acceptance
 *
 * This is a protocol-simulation / local-integration result: the provider turn
 * is scripted by the in-process TestProviderAdapter, but the orchestration
 * engine, SQLite event store, reactors, checkpointing, and Git are real. A
 * fake provider can never satisfy the real-provider criterion; that is
 * covered separately by a real Codex run when authenticated access is
 * available (blocked on this machine by the broken ~/.codex/config.toml).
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
  ThreadId,
} from "@t3tools/contracts";
import * as Domain from "@review-workspace-next/product-domain";
import * as Result from "effect/Result";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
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

const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const FIXTURE_TURN_ID = "fixture-turn";
const CODEX_PROVIDER = ProviderDriverKind.make("codex");

function nowIso() {
  return "2026-09-07T00:00:00.000Z";
}

function gitIn(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function changedFileIdentity(cwd: string, path: string, status: string) {
  const patch = gitIn(cwd, ["diff", "HEAD", "--", path]);
  const patchHash = NodeCrypto.createHash("sha256").update(patch).digest("hex");
  return { path, status, patchHash };
}

const withHarness = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
) =>
  Effect.acquireUseRelease(
    makeOrchestrationIntegrationHarness({ provider: CODEX_PROVIDER }),
    use,
    (harness) => harness.dispose,
  ).pipe(Effect.provide(NodeServices.layer));

it.live("runs the first vertical slice: plan → approve → dispatch → verify → accept", () =>
  withHarness((harness) =>
    Effect.gen(function* () {
      const provider = harness.adapterHarness?.provider ?? CODEX_PROVIDER;
      const instanceId = defaultInstanceIdForDriver(provider);

      // 1. Dynamic model discovery catalogue (from the harness provider).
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

      // 2. Controller produces a structured plan from a natural-language
      // objective; the alias resolves to the exact provider model.
      const request = {
        objective: "add a small feature",
        implementers: [{ model: "terra" }],
      };
      const planResult = Domain.planFromRequest(request, catalogue, "plan-vslice-1", nowIso());
      assert.equal(Result.isSuccess(planResult), true);
      if (!Result.isSuccess(planResult)) throw new Error("expected a plan");
      const plan = planResult.success;
      assert.equal(plan.steps[0]!.target.providerInstanceId, instanceId);
      assert.equal(plan.steps[0]!.target.providerModelId, "gpt-5-codex");

      // 3. Dispatch before approval is prohibited.
      const preApproval = Domain.validatePlan(plan, {
        agentProfiles: new Set(["implementer"]),
      });
      assert.equal(
        preApproval.some((error) => error.kind === "unapproved"),
        true,
      );

      // 4. Approval makes the plan dispatchable.
      const awaiting = Domain.requestApproval(plan);
      if (!awaiting.ok) throw new Error("expected approval request");
      const approved = Domain.approve(awaiting.plan, "operator", nowIso());
      if (!approved.ok) throw new Error("expected approval");
      assert.equal(Domain.isApproved(approved.plan), true);
      const postApproval = Domain.validatePlan(approved.plan, {
        agentProfiles: new Set(["implementer"]),
      });
      assert.deepEqual(postApproval, []);

      // 5. Isolated worktree with a one-writer lease; a second writer is
      // refused on the same worktree.
      const leases = new Domain.LeaseRegistry();
      const lease = leases.acquireWriter(harness.workspaceDir, approved.plan.planId, nowIso());
      if (!lease.ok) throw new Error("expected writer lease");
      const secondWriter = leases.acquireWriter(harness.workspaceDir, "run-2", nowIso());
      assert.equal(secondWriter.ok, false);
      const reader = leases.acquireReader(harness.workspaceDir, "review-1", nowIso());
      assert.equal(reader.ok, false);

      // 6. Seed the project + thread on the real engine, then dispatch the
      // turn with the exact resolved model selection.
      yield* harness.engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-create"),
        projectId: PROJECT_ID,
        title: "Integration Project",
        workspaceRoot: harness.workspaceDir,
        defaultModelSelection: { instanceId, model: "gpt-5-codex" },
        createdAt: nowIso(),
      });
      yield* harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create"),
        threadId: THREAD_ID,
        projectId: PROJECT_ID,
        title: "Integration Thread",
        modelSelection: { instanceId, model: "gpt-5-codex" },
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
            eventId: EventId.make("evt-1"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
          },
          {
            type: "message.delta",
            eventId: EventId.make("evt-2"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
            delta: "Implemented the feature.\n",
          },
          {
            type: "turn.completed",
            eventId: EventId.make("evt-3"),
            provider,
            createdAt: nowIso(),
            threadId: THREAD_ID,
            turnId: FIXTURE_TURN_ID,
            status: "completed",
          },
        ],
      };
      yield* harness.adapterHarness!.queueTurnResponseForNextSession(turnResponse);

      yield* harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-vslice"),
        threadId: THREAD_ID,
        message: {
          messageId: MessageId.make("msg-user-vslice"),
          role: "user",
          text: "Add a small feature",
          attachments: [],
        },
        modelSelection: { instanceId, model: "gpt-5-codex" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: nowIso(),
      });

      // 7. Wait for the turn to complete via runtime receipts (no sleeps).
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
      assert.equal(thread.worktreePath, harness.workspaceDir);
      assert.equal(thread.modelSelection.model, "gpt-5-codex");

      // 8. The provider's implementation leaves a change in the isolated
      // worktree. (Simulated: the scripted adapter does not edit files, so
      // the test writes the artifact, exactly as a real provider session's
      // file edits would land in the worktree.)
      NodeFS.writeFileSync(`${harness.workspaceDir}/README.md`, "v1\nimplementation\n", "utf8");

      // 9. Git-authoritative verification: base and current state, changed
      // files, and a stable diff fingerprint.
      const ref0 = checkpointRefForThreadTurn(THREAD_ID, 0);
      const ref1 = checkpointRefForThreadTurn(THREAD_ID, 1);
      assert.equal(gitRefExists(harness.workspaceDir, ref0), true);
      assert.equal(gitRefExists(harness.workspaceDir, ref1), true);
      // Changed files = tracked diffs vs HEAD + untracked files. This uses
      // plumbing commands, so no porcelain short-format parsing is involved.
      const tracked = gitIn(harness.workspaceDir, ["diff", "--name-only", "HEAD"])
        .trim()
        .split("\n")
        .filter((path) => path.length > 0)
        .map((path) => changedFileIdentity(harness.workspaceDir, path, "M"));
      const untracked = gitIn(harness.workspaceDir, ["ls-files", "--others", "--exclude-standard"])
        .trim()
        .split("\n")
        .filter((path) => path.length > 0)
        .map((path) => changedFileIdentity(harness.workspaceDir, path, "??"));
      const changedFiles = [...tracked, ...untracked];
      assert.equal(changedFiles.length > 0, true);
      const fingerprint = Domain.computeDiffFingerprint({
        baseRef: ref1,
        currentRef: "working-tree",
        files: changedFiles,
      });
      assert.match(fingerprint, /^[0-9a-f]{64}$/u);

      const evidence: Domain.VerificationEvidence = {
        evidenceId: "ev-vslice-1",
        runId: approved.plan.planId,
        sessionId: "fixture-session",
        providerInstanceId: instanceId,
        providerModelId: "gpt-5-codex",
        projectId: String(PROJECT_ID),
        worktreePath: harness.workspaceDir,
        baseRef: ref1,
        currentRef: "working-tree",
        diffFingerprint: fingerprint,
        changedFiles: changedFiles.map((file) => file.path),
        conflicts: [],
        trustedCheckResults: [],
        reviewFindings: [],
        capturedAt: nowIso(),
      };
      assert.deepEqual(evidence.changedFiles, ["README.md"]);

      // 10. A host-controlled trusted check bound to the exact fingerprint.
      const check: Domain.TrustedCheckConfig = {
        checkId: "git-status",
        command: ["git", "-C", harness.workspaceDir, "status", "--porcelain"],
        directory: harness.workspaceDir,
        timeoutMs: 30_000,
        environment: ["PATH"],
        required: true,
        definitionHash: "def-hash-1",
      };
      const checkResult: Domain.TrustedCheckResult = {
        checkId: check.checkId,
        command: check.command,
        directory: check.directory,
        timeoutMs: check.timeoutMs,
        status: "passed",
        exitCode: 0,
        startedAt: nowIso(),
        finishedAt: nowIso(),
        boundFingerprint: fingerprint,
      };
      assert.equal(Domain.statusOf(check, checkResult, fingerprint), "passed");
      assert.equal(Domain.isCurrentResult(checkResult, fingerprint), true);
      // A changed diff marks the result stale; an absent result is missing.
      const changedFingerprint = Domain.computeDiffFingerprint({
        baseRef: ref1,
        currentRef: "working-tree",
        files: [
          ...changedFiles,
          {
            path: "other.ts",
            status: "M",
            patchHash: NodeCrypto.createHash("sha256").update("x").digest("hex"),
          },
        ],
      });
      assert.equal(Domain.statusOf(check, checkResult, changedFingerprint), "stale");
      assert.equal(Domain.statusOf(check, undefined, fingerprint), "missing");

      // 11. Review findings are preserved on the evidence.
      const reviewed: Domain.VerificationEvidence = {
        ...evidence,
        reviewFindings: [
          { id: "finding-1", severity: "note", summary: "looks fine", path: "README.md" },
        ],
      };
      assert.equal(reviewed.reviewFindings[0]!.summary, "looks fine");
      assert.equal(Domain.isEvidenceStale(reviewed, fingerprint), false);

      // 12. Human acceptance is recorded separately from the turn completing.
      // The turn already completed; acceptance is still undecided until the
      // operator acts.
      assert.equal(Domain.isAccepted(undefined), false);
      const acceptance: Domain.HumanAcceptance = {
        runId: approved.plan.planId,
        accepted: true,
        decidedAt: nowIso(),
        decidedBy: "operator",
        planId: approved.plan.planId,
      };
      assert.equal(Domain.isAccepted(acceptance), true);
      assert.equal(acceptance.runId, approved.plan.planId);

      // 13. Release the writer lease after the confirmed terminal state.
      const released = leases.release(lease.lease.leaseId, lease.lease.heartbeatToken, nowIso());
      assert.equal(released.ok, true);
      assert.equal(leases.isWriterHeld(harness.workspaceDir), false);
    }),
  ),
);
