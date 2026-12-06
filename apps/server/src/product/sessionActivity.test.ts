import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Domain from "@review-workspace-next/product-domain";
import { Harness, makeFakeHarness, makeFakeHarnessState } from "@review-workspace-next/harness";
import { ProductStore, ProductStoreLive } from "@review-workspace-next/product-store";
import { sessionActivity } from "./sessionActivity.ts";

const NOW = "2026-10-11T00:00:00Z";
const harness = makeFakeHarness(
  makeFakeHarnessState({
    projects: new Map([
      ["a", { projectId: "a", workspaceRoot: "C:/does-not-exist/a" }],
      ["b", { projectId: "b", workspaceRoot: "C:/does-not-exist/b" }],
    ]),
  }),
);
const layer = Layer.mergeAll(
  ProductStoreLive.pipe(Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  Layer.succeed(Harness, harness),
);
const plan: Domain.StructuredPlan = {
  planId: "plan-a",
  objective: "A bounded task",
  createdAt: NOW,
  steps: [
    {
      id: "impl",
      objective: "Implement",
      roles: ["implementer"],
      dependencies: [],
      requestedPermissions: [],
      risks: [],
      target: {
        providerInstanceId: "codex",
        providerDriver: "codex",
        providerModelId: "model",
        displayModelName: "Model",
        agentProfile: "implementer",
        projectId: "a",
        worktreePolicy: { mode: "existing", worktreePath: "C:/does-not-exist/a" },
        sessionPolicy: { mode: "fresh", restartSafe: false },
      },
    },
  ],
  approval: { state: "draft" },
  requestedPermissions: [],
  risks: [],
};

it.effect(
  "scopes alerts to their registered project without Git, provider work or transcript disclosure",
  () =>
    Effect.gen(function* () {
      const store = yield* ProductStore;
      yield* store.savePlan(plan);
      const run = {
        runId: "run-a",
        planId: plan.planId,
        stepId: "impl",
        planFingerprint: Domain.computePlanFingerprint(plan),
        commandId: "cmd",
        projectId: "a",
        harnessSessionId: "session-a",
        worktreePath: "C:/does-not-exist/a",
        providerInstanceId: "codex",
        providerModelId: "model",
        message: "Private task text",
        state: "blocked-on-question" as const,
        createdAt: NOW,
        updatedAt: NOW,
      };
      yield* store.saveRunState(run);
      yield* store.saveRunEvent(run.runId, {
        kind: "question",
        id: "event-1",
        at: NOW,
        sessionId: "session-a",
        requestId: "question-1",
        questions: [],
        prompt: "Private question",
      });
      // A different session in the same plan must not supply this step's request.
      yield* store.saveRunEvent(run.runId, {
        kind: "question",
        id: "event-other",
        at: NOW,
        sessionId: "session-b",
        requestId: "other",
        questions: [],
        prompt: "Another session",
      });
      let activity = yield* sessionActivity;
      assert.equal(
        activity[0]!.attention.find((item) => item.kind === "blocked-on-question")?.requestId,
        "question-1",
      );
      assert.equal(
        activity[0]!.attention.some((item) => item.kind === "awaiting-approval"),
        true,
      );
      assert.equal(activity[1]!.runs.length, 0);
      assert.equal(activity[1]!.attention.length, 0);
      assert.equal(JSON.stringify(activity).includes("Private"), false);
      yield* store.saveRunEvent(run.runId, {
        kind: "question",
        id: "event-2",
        at: NOW,
        sessionId: "session-a",
        requestId: "question-2",
        questions: [],
        prompt: "Next question",
      });
      activity = yield* sessionActivity;
      assert.equal(
        activity[0]!.attention.find((item) => item.kind === "blocked-on-question")?.requestId,
        "question-2",
      );
      yield* store.saveRunState({ ...run, state: "blocked-on-permission", projectId: undefined });
      yield* store.saveRunEvent(run.runId, {
        kind: "permission-request",
        id: "permission-event",
        at: NOW,
        sessionId: "session-a",
        requestId: "permission-1",
        permission: "write files",
        options: [],
      });
      activity = yield* sessionActivity;
      assert.equal(
        activity[0]!.attention.find((item) => item.kind === "blocked-on-permission")?.requestId,
        "permission-1",
      );
      yield* store.saveRunState({ ...run, projectId: "unregistered" });
      activity = yield* sessionActivity;
      assert.equal(activity[0]!.runs.length, 0);
      yield* store.saveRunState({ ...run, state: "completed", terminalAt: NOW });
      activity = yield* sessionActivity;
      assert.equal(activity[0]!.runs[0]!.state, "completed");
      assert.equal(
        activity[0]!.attention.some((item) => item.kind === "blocked-on-question"),
        false,
      );
      assert.equal(activity[0]!.runs[0]!.accepted, undefined);
      assert.equal(activity[0]!.runs[0]!.evidenceStale, undefined);
    }).pipe(Effect.provide(layer)),
);
