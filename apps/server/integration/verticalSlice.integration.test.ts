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
  ThreadId,
} from "@t3tools/contracts";
import * as Domain from "@review-workspace-next/product-domain";
import * as Result from "effect/Result";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  makeProductOrchestrationHarness,
  FIXTURE_MODEL,
  seedProductProject,
} from "./ProductOrchestrationHarness.integration.ts";
import { runOrchestratorV2Scenario } from "../src/orchestration-v2/testkit/OrchestratorScenario.ts";
import { provideDeterministicTestRuntime } from "../src/orchestration-v2/testkit/DeterministicRuntime.ts";
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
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

it.live("runs the first vertical slice: plan → approve → dispatch → verify → accept", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const harness = yield* makeProductOrchestrationHarness(
        "product-vertical-slice",
        "Add a small feature",
      );
      return yield* Effect.gen(function* () {
        const provider = CODEX_PROVIDER;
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
                slug: FIXTURE_MODEL,
                name: "GPT-6 Luna",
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
        assert.equal(plan.steps[0]!.target.providerModelId, FIXTURE_MODEL);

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

        // Native V2 command processing, Codex protocol replay and checkpoints are real.
        yield* seedProductProject(
          PROJECT_ID,
          harness.workspaceDir,
          { instanceId, model: FIXTURE_MODEL },
          nowIso(),
        );
        const result = yield* runOrchestratorV2Scenario({
          name: "product-vertical-slice",
          commands: [],
          projectionThreadIds: [THREAD_ID],
          steps: [
            {
              type: "dispatch",
              command: {
                type: "thread.create",
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make("cmd-thread-create"),
                threadId: THREAD_ID,
                projectId: PROJECT_ID,
                title: "Integration Thread",
                modelSelection: { instanceId, model: FIXTURE_MODEL },
                interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
                runtimeMode: "approval-required",
                branch: null,
                worktreePath: harness.workspaceDir,
              },
            },
            {
              type: "dispatch",
              command: {
                type: "message.dispatch",
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make("cmd-turn-start-vslice"),
                threadId: THREAD_ID,
                messageId: MessageId.make("msg-user-vslice"),
                text: "Add a small feature",
                attachments: [],
                modelSelection: { instanceId, model: FIXTURE_MODEL },
                dispatchMode: { type: "start_immediately" },
              },
            },
            { type: "await_thread_idle", threadId: THREAD_ID },
          ],
        });
        const projects = yield* ProjectStoreV2;
        const registered = yield* projects.getShell(PROJECT_ID);
        assert.equal(
          Option.isSome(registered) ? registered.value.workspaceRoot : undefined,
          harness.workspaceDir,
        );
        const thread = result.projections.get(THREAD_ID)!;
        assert.equal(thread.thread.worktreePath, harness.workspaceDir);
        assert.equal(thread.thread.modelSelection.model, FIXTURE_MODEL);
        assert.equal(thread.runs.length, 1);
        assert.equal(thread.runs[0]!.status, "completed");
        assert.equal(thread.providerTurns.length, 1);
        assert.equal(thread.providerTurns[0]!.status, "completed");
        assert.isDefined(operationTerminalEvidence(thread, String(thread.runs[0]!.id)));
        assert.equal(
          thread.messages.some(
            (message) =>
              message.role === "assistant" &&
              !message.streaming &&
              message.text.includes("fixture simple ok"),
          ),
          true,
        );
        const startCheckpoint = thread.checkpoints.find(
          (checkpoint) => checkpoint.ordinalWithinScope === 0 && checkpoint.appRunOrdinal === null,
        )!;
        const completedCheckpoint = thread.checkpoints.find(
          (checkpoint) => checkpoint.runId === thread.runs[0]!.id,
        )!;
        assert.equal(startCheckpoint.status, "ready");
        assert.equal(completedCheckpoint.status, "ready");
        // 8. The provider's implementation leaves a change in the isolated
        // worktree. (Simulated: the scripted adapter does not edit files, so
        // the test writes the artifact, exactly as a real provider session's
        // file edits would land in the worktree.)
        NodeFS.writeFileSync(`${harness.workspaceDir}/README.md`, "v1\nimplementation\n", "utf8");

        // 9. Git-authoritative verification: base and current state, changed
        // files, and a stable diff fingerprint.
        const ref0 = startCheckpoint.ref;
        const ref1 = completedCheckpoint.ref;
        assert.equal(
          gitIn(harness.workspaceDir, ["rev-parse", "--verify", ref0]).trim().length > 0,
          true,
        );
        assert.equal(
          gitIn(harness.workspaceDir, ["rev-parse", "--verify", ref1]).trim().length > 0,
          true,
        ); // Changed files = tracked diffs vs HEAD + untracked files. This uses
        // plumbing commands, so no porcelain short-format parsing is involved.
        const tracked = gitIn(harness.workspaceDir, ["diff", "--name-only", "HEAD"])
          .trim()
          .split("\n")
          .filter((path) => path.length > 0)
          .map((path) => changedFileIdentity(harness.workspaceDir, path, "M"));
        const untracked = gitIn(harness.workspaceDir, [
          "ls-files",
          "--others",
          "--exclude-standard",
        ])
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
          providerModelId: FIXTURE_MODEL,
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
        const approvedCheck = { ...check, definitionHash: Domain.computeDefinitionHash(check) };
        const checkResult = yield* Effect.promise(() =>
          Domain.runTrustedCheck(approvedCheck, fingerprint),
        );
        assert.equal(Domain.statusOf(approvedCheck, checkResult, fingerprint), "passed");
        assert.equal(Domain.isCurrentResult(approvedCheck, checkResult, fingerprint), true);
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
        assert.equal(Domain.statusOf(approvedCheck, checkResult, changedFingerprint), "stale");
        assert.equal(Domain.statusOf(approvedCheck, undefined, fingerprint), "missing");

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
      }).pipe(Effect.provide(harness.layer), provideDeterministicTestRuntime);
    }),
  ),
);
