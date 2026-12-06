/**
 * Review handoff budgeting: full patches when they fit, identity retained when not.
 */

import { assert, it } from "@effect/vitest";

import {
  REVIEW_HANDOFF_MAX_CHARS,
  composeReviewHandoffMessage,
  extractChangedFileStatsFromPatch,
  extractChangedPathsFromPatch,
  reviewHandoffHeaderSummary,
  type ReviewDependencyHandoff,
} from "./reviewHandoff.ts";
import { hashText } from "./fingerprint.ts";

const OBJECTIVE = "review: verify dependency changes";

function dep(
  overrides: Partial<ReviewDependencyHandoff> & Pick<ReviewDependencyHandoff, "dependencyId">,
): ReviewDependencyHandoff {
  return {
    worktreePath: "C:/repo/wt-a",
    baselineRef: "base-a",
    head: "head-a",
    patch: "",
    ...overrides,
  };
}

const SMALL_PATCH = [
  "diff --git a/calc.py b/calc.py",
  "--- a/calc.py",
  "+++ b/calc.py",
  "@@ -1 +1 @@",
  "+multiply",
].join("\n");

it("includes a small patch in full with identity and file paths", () => {
  const message = composeReviewHandoffMessage(OBJECTIVE, [
    dep({ dependencyId: "impl-a", patch: SMALL_PATCH }),
  ]);
  assert.equal(message.length, 407);
  assert.match(message, /worktree C:\/repo\/wt-a/);
  assert.match(message, /baseline base-a/);
  assert.match(message, /HEAD head-a/);
  assert.match(message, new RegExp(`patch sha256:${hashText(SMALL_PATCH)}`));
  assert.match(message, /files: calc\.py/);
  assert.match(message, /\+multiply/);
  assert.match(message, /patch included: \d+ chars; patch omitted: 0 chars/);
  assert.equal(message.length <= REVIEW_HANDOFF_MAX_CHARS, true);
  assert.ok(reviewHandoffHeaderSummary(message)?.startsWith("Review handoff ("));
});

it("omits an oversized patch but keeps identity and inspect instruction", () => {
  const hugePatch = `diff --git a/big.txt b/big.txt\n${"+\n".repeat(20_000)}`;
  const identity = `Dependency impl-big; worktree C:/repo/wt-big; baseline base-a; HEAD head-a; patch sha256:${hashText(hugePatch)}.`;
  const legacy =
    `${OBJECTIVE}\n\nRead-only review of dependency changes:\n${identity}\n${hugePatch}`.slice(
      0,
      REVIEW_HANDOFF_MAX_CHARS,
    );
  const message = composeReviewHandoffMessage(OBJECTIVE, [
    dep({ dependencyId: "impl-big", worktreePath: "C:/repo/wt-big", patch: hugePatch }),
  ]);
  assert.equal(legacy.length, REVIEW_HANDOFF_MAX_CHARS);
  assert.equal(message.length < legacy.length, true);
  assert.match(message, /Dependency impl-big/);
  assert.match(message, /worktree C:\/repo\/wt-big/);
  assert.match(message, /Patch omitted \(big\.txt \+20000\/-0\); inspect worktree C:\/repo\/wt-big/);
  assert.equal(message.includes(hugePatch.slice(0, 80)), false);
  assert.match(message, /patch omitted: \d+ chars/);
  assert.notEqual(message.match(/patch omitted: (\d+) chars/)?.[1], "0");
  assert.equal(message.length <= REVIEW_HANDOFF_MAX_CHARS, true);
});

it("retains the second dependency identity when its patch would have been mid-sliced", () => {
  const firstPatch = `diff --git a/a.txt b/a.txt\n${"+line\n".repeat(8_000)}`;
  const secondPatch = "diff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n+second";
  const message = composeReviewHandoffMessage(OBJECTIVE, [
    dep({
      dependencyId: "impl-a",
      worktreePath: "C:/repo/wt-a",
      baselineRef: "base-a",
      head: "head-a",
      patch: firstPatch,
    }),
    dep({
      dependencyId: "impl-b",
      worktreePath: "C:/repo/wt-b",
      baselineRef: "base-b",
      head: "head-b",
      patch: secondPatch,
    }),
  ]);
  assert.match(message, /Dependency impl-a/);
  assert.match(message, /Dependency impl-b/);
  assert.match(message, /worktree C:\/repo\/wt-b/);
  assert.match(message, /baseline base-b/);
  assert.match(message, /HEAD head-b/);
  assert.match(message, /files: b\.txt/);
  const naiveJoin = [
    OBJECTIVE,
    "",
    "Read-only review of dependency changes:",
    `Dependency impl-a; worktree C:/repo/wt-a; baseline base-a; HEAD head-a; patch sha256:${hashText(firstPatch)}.`,
    firstPatch,
    `Dependency impl-b; worktree C:/repo/wt-b; baseline base-b; HEAD head-b; patch sha256:${hashText(secondPatch)}; files: b.txt.`,
    secondPatch,
  ].join("\n\n");
  assert.equal(naiveJoin.length > REVIEW_HANDOFF_MAX_CHARS, true);
  assert.equal(naiveJoin.slice(0, REVIEW_HANDOFF_MAX_CHARS).includes("Dependency impl-b"), false);
  assert.match(message, /Patch omitted \(a\.txt \+8000\/-0\); inspect worktree C:\/repo\/wt-a/);
  assert.equal(message.length <= REVIEW_HANDOFF_MAX_CHARS, true);
});

it("extracts changed paths, handles empty patches, and bounds message length", () => {
  assert.deepEqual(extractChangedPathsFromPatch(SMALL_PATCH), ["calc.py"]);
  const emptyMessage = composeReviewHandoffMessage(OBJECTIVE, [
    dep({ dependencyId: "impl-empty" }),
  ]);
  assert.match(emptyMessage, /Patch empty\./);

  const beforeChars = composeReviewHandoffMessage(OBJECTIVE, [
    dep({ dependencyId: "impl-a", patch: SMALL_PATCH }),
  ]).length;
  const hugePatch = `diff --git a/x b/x\n${"+\n".repeat(20_000)}`;
  const afterChars = composeReviewHandoffMessage(OBJECTIVE, [
    dep({ dependencyId: "impl-a", patch: SMALL_PATCH }),
    dep({ dependencyId: "impl-huge", patch: hugePatch }),
  ]).length;
  assert.equal(beforeChars <= REVIEW_HANDOFF_MAX_CHARS, true);
  assert.equal(afterChars <= REVIEW_HANDOFF_MAX_CHARS, true);
});

it("refuses when identity and objective still exceed the budget", () => {
  assert.throws(
    () =>
      composeReviewHandoffMessage("x".repeat(REVIEW_HANDOFF_MAX_CHARS + 100), [
        dep({ dependencyId: "impl-a" }),
      ]),
    /after omitting patches/,
  );
});

it("extracts per-file addition and deletion stats without counting diff headers", () => {
  const multiFilePatch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,3 @@",
    "-old line",
    "+new line 1",
    "+new line 2",
    "diff --git a/src/b.ts b/src/b.ts",
    "--- a/src/b.ts",
    "+++ b/src/b.ts",
    "@@ -1 +1 @@",
    "-removed",
  ].join("\n");
  assert.deepEqual(extractChangedFileStatsFromPatch(multiFilePatch), [
    { path: "src/a.ts", additions: 2, deletions: 1 },
    { path: "src/b.ts", additions: 0, deletions: 1 },
  ]);
});
