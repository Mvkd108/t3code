/**
 * Review-detail derivations.
 *
 * These decide what the operator is told about trusted checks and which files
 * the review list shows, so they are tested directly rather than through
 * rendered markup.
 */

import { describe, expect, it } from "vite-plus/test";

import { classifyChecks, filterReviewFiles } from "./reviewDetailState";
import type { CheckDefinitionWire } from "./productApi";

const definitions: ReadonlyArray<CheckDefinitionWire> = [
  { checkId: "git-status", required: true } as CheckDefinitionWire,
  { checkId: "unit-tests", required: false } as CheckDefinitionWire,
];

describe("classifyChecks", () => {
  it("invalidates a pass when its definition or Git evidence changes", () => {
    const defs = [{ checkId: "tests", definitionHash: "new" } as CheckDefinitionWire];
    for (const result of [
      { checkId: "tests", status: "passed", definitionHash: "old", boundFingerprint: "git" },
      { checkId: "tests", status: "passed", definitionHash: "new", boundFingerprint: "old-git" },
    ])
      expect(classifyChecks(["tests"], [result], defs, "git").requiredChecks[0]?.state).toBe(
        "stale",
      );
    expect(
      classifyChecks(
        ["tests"],
        [{ checkId: "tests", status: "passed", definitionHash: "new", boundFingerprint: "git" }],
        defs,
        "git",
      ).requiredChecks[0]?.state,
    ).toBe("passed");
  });
  it("treats the step's contract as authoritative, not the global definition flag", () => {
    // `unit-tests` is globally advisory but required by this step, and
    // `git-status` is globally required but not part of this step's contract.
    const { requiredChecks, advisoryChecks } = classifyChecks(
      ["unit-tests"],
      [
        { checkId: "unit-tests", status: "passed" },
        { checkId: "git-status", status: "passed" },
      ],
      definitions,
    );

    expect(requiredChecks.map((check) => check.checkId)).toEqual(["unit-tests"]);
    expect(advisoryChecks.map((check) => check.checkId)).toEqual(["git-status"]);
  });

  it("reports a required check with no result as not run", () => {
    const { requiredChecks } = classifyChecks(
      ["git-status", "never-ran"],
      [{ checkId: "git-status", status: "passed" }],
      definitions,
    );

    expect(requiredChecks).toEqual([
      { checkId: "git-status", label: "git-status", state: "passed" },
      { checkId: "never-ran", label: "never-ran", state: "not run" },
    ]);
  });

  it("keeps an advisory failure out of the required list", () => {
    const { requiredChecks, advisoryChecks } = classifyChecks(
      ["git-status"],
      [
        { checkId: "git-status", status: "passed" },
        { checkId: "unit-tests", status: "failed" },
      ],
      definitions,
    );

    expect(requiredChecks.every((check) => check.state === "passed")).toBe(true);
    expect(advisoryChecks).toEqual([
      { checkId: "unit-tests", label: "unit-tests", state: "failed" },
    ]);
  });
});

describe("filterReviewFiles", () => {
  const files = ["a.ts", "b.ts", "c.ts"];
  const reviewed = new Set(["a.ts"]);
  const statuses = { "a.ts": "M", "b.ts": "??", "c.ts": "gone" };

  it("returns every file untouched for the all filter", () => {
    expect(filterReviewFiles(files, "all", reviewed, statuses)).toEqual(files);
  });

  it("splits reviewed from unreviewed", () => {
    expect(filterReviewFiles(files, "reviewed", reviewed, statuses)).toEqual(["a.ts"]);
    expect(filterReviewFiles(files, "unreviewed", reviewed, statuses)).toEqual(["b.ts", "c.ts"]);
  });

  it("surfaces files that left the change set", () => {
    expect(filterReviewFiles(files, "gone", reviewed, statuses)).toEqual(["c.ts"]);
  });
});

describe("classifyChecks timeout reporting", () => {
  it("reads a timed-out check differently from a plain failure", () => {
    const { requiredChecks, advisoryChecks } = classifyChecks(
      ["slow-check"],
      [
        { checkId: "slow-check", status: "failed", timedOut: true },
        { checkId: "lint", status: "failed" },
      ],
      definitions,
    );

    expect(requiredChecks).toEqual([
      { checkId: "slow-check", label: "slow-check", state: "timed out" },
    ]);
    expect(advisoryChecks).toEqual([{ checkId: "lint", label: "lint", state: "failed" }]);
  });
});
