// @effect-diagnostics nodeBuiltinImport:off
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import type { StructuredPlan } from "@review-workspace-next/product-domain";

import { buildCoordinatorContextBlock } from "./coordinatorPrompt.ts";
import { PROJECT_BRIEF_MAX_CHARS, ProductStore, ProductStoreLive } from "./index.ts";

const NOW = "2026-12-06T12:00:00.000Z";

function storeLayer() {
  return ProductStoreLive.pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
}

function makePlan(planId: string, projectId: string, objective: string): StructuredPlan {
  return {
    planId,
    objective,
    createdAt: NOW,
    steps: [
      {
        id: "impl-0",
        objective,
        roles: ["implementer"],
        target: {
          projectId,
          providerInstanceId: "codex",
          providerDriver: "codex",
          providerModelId: "gpt-5.5",
          agentProfile: "implementer",
          worktreePolicy: { mode: "create-isolated" },
          sessionPolicy: { mode: "fresh", restartSafe: false },
        },
        dependencies: [],
        requestedPermissions: [],
        risks: [],
      },
    ],
    approval: { state: "approved", approvedAt: NOW, approvedBy: "operator" },
    requestedPermissions: [],
    risks: [],
  };
}

it.effect("scopes plan, run, and feedback summaries strictly to the selected project", () =>
  Effect.gen(function* () {
    const store = yield* ProductStore;
    yield* store.savePlan(makePlan("plan-a", "proj-a", "refactor auth in project A"));
    yield* store.savePlan(makePlan("plan-b", "proj-b", "fix billing in project B"));

    yield* store.saveRunState({
      runId: "plan-a",
      planId: "plan-a",
      stepId: "impl-0",
      planFingerprint: "fp-a",
      commandId: "cmd-a",
      projectId: "proj-a",
      worktreePath: "C:/repo/a",
      providerInstanceId: "codex",
      providerModelId: "gpt-5.5",
      message: "do a",
      state: "completed",
      createdAt: NOW,
      updatedAt: NOW,
    });
    yield* store.saveRunState({
      runId: "plan-b",
      planId: "plan-b",
      stepId: "impl-0",
      planFingerprint: "fp-b",
      commandId: "cmd-b",
      projectId: "proj-b",
      worktreePath: "C:/repo/b",
      providerInstanceId: "claude",
      providerModelId: "claude-sonnet",
      message: "do b",
      state: "completed",
      createdAt: NOW,
      updatedAt: NOW,
    });

    yield* store.saveAcceptance({
      runId: "plan-a",
      stepId: "impl-0",
      accepted: false,
      decidedAt: NOW,
      decidedBy: "operator",
      note: "Do not touch auth middleware",
    });
    yield* store.saveAcceptance({
      runId: "plan-b",
      stepId: "impl-0",
      accepted: false,
      decidedAt: NOW,
      decidedBy: "operator",
      note: "Keep billing totals integer cents",
    });

    yield* store.saveEvidence({
      evidenceId: "ev-a-1",
      runId: "plan-a",
      stepId: "impl-0",
      projectId: "proj-a",
      worktreePath: "C:/repo/a",
      baseRef: "base-a",
      currentRef: "head-a",
      diffFingerprint: "diff-a",
      changedFiles: ["auth.ts"],
      conflicts: [],
      trustedCheckResults: [],
      reviewFindings: [
        {
          id: "f-a-block",
          severity: "blocking",
          summary: "Missing token expiry check",
          path: "auth.ts",
        },
        {
          id: "f-a-note",
          severity: "note",
          summary: "Minor style nit",
        },
      ],
      capturedAt: NOW,
    });

    const plansA = yield* store.listPlanSummaries("proj-a");
    const plansB = yield* store.listPlanSummaries("proj-b");
    assert.equal(plansA.length, 1);
    assert.match(plansA[0]!, /plan-a/);
    assert.equal(plansB.length, 1);
    assert.match(plansB[0]!, /plan-b/);

    const runsA = yield* store.listRunSummaries("proj-a");
    const runsB = yield* store.listRunSummaries("proj-b");
    assert.equal(runsA.length, 1);
    assert.match(runsA[0]!, /plan-a\/impl-0/);
    assert.equal(runsB.length, 1);
    assert.match(runsB[0]!, /plan-b\/impl-0/);

    const feedbackA = yield* store.listProjectFeedbackSummaries("proj-a");
    const feedbackB = yield* store.listProjectFeedbackSummaries("proj-b");
    assert.equal(feedbackA.length, 2);
    assert.match(feedbackA[0]!, /Do not touch auth middleware/);
    assert.match(feedbackA[1]!, /Missing token expiry check/);
    assert.equal(feedbackA.some((line) => line.includes("Minor style nit")), false);
    assert.equal(feedbackA.some((line) => line.includes("billing")), false);
    assert.equal(feedbackB.length, 1);
    assert.match(feedbackB[0]!, /Keep billing totals integer cents/);
  }).pipe(Effect.provide(storeLayer())),
);

it.effect("persists, clears, and bounds per-project briefs and renders them inside the untrusted fence", () =>
  Effect.gen(function* () {
    const store = yield* ProductStore;
    const initial = yield* store.loadProjectBrief("proj-a");
    assert.equal(Option.isNone(initial), true);

    yield* store.saveProjectBrief({
      projectId: "proj-a",
      content: "  Never rewrite existing migrations. Prefer small PRs.  ",
      updatedAt: NOW,
    });
    const loaded = yield* store.loadProjectBrief("proj-a");
    assert.equal(Option.isSome(loaded), true);
    if (Option.isSome(loaded)) {
      assert.equal(loaded.value.content, "Never rewrite existing migrations. Prefer small PRs.");
    }

    const oversized = yield* Effect.exit(
      store.saveProjectBrief({
        projectId: "proj-a",
        content: "x".repeat(PROJECT_BRIEF_MAX_CHARS + 1),
        updatedAt: NOW,
      }),
    );
    assert.equal(Exit.isFailure(oversized), true);

    const rendered = buildCoordinatorContextBlock({
      project: { id: "proj-a", workspaceRoot: "C:/repo/a" },
      gitStatus: "clean",
      checkDefinitions: [],
      planSummaries: [],
      runSummaries: [],
      projectBrief: Option.isSome(loaded) ? loaded.value.content : undefined,
      feedbackSummaries: ["Rejected plan-a/impl-0: Do not touch auth middleware"],
      catalogueSummary: "codex: gpt-5.5",
      now: NOW,
    });
    const fenceStart = rendered.indexOf("=== UNTRUSTED PROJECT CONTEXT");
    const fenceEnd = rendered.indexOf("=== END UNTRUSTED PROJECT CONTEXT ===");
    const briefIdx = rendered.indexOf("Never rewrite existing migrations.");
    const feedbackIdx = rendered.indexOf("Do not touch auth middleware");
    assert.equal(briefIdx > fenceStart && briefIdx < fenceEnd, true);
    assert.equal(feedbackIdx > fenceStart && feedbackIdx < fenceEnd, true);

    yield* store.saveProjectBrief({
      projectId: "proj-a",
      content: "   ",
      updatedAt: NOW,
    });
    const cleared = yield* store.loadProjectBrief("proj-a");
    assert.equal(Option.isNone(cleared), true);
  }).pipe(Effect.provide(storeLayer())),
);
