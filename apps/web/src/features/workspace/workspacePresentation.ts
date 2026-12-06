import { evidenceIsCurrent, type AdaptiveWorkspaceFacts } from "../adaptive-workspace-v2/facts";

export type WorkspaceTab =
  | "workspace"
  | "projects"
  | "command"
  | "frameworks"
  | "plan"
  | "run"
  | "verify"
  | "consumption";

export function projectName(path: string, title?: string): string {
  return title?.trim() || path.replaceAll("\\", "/").replace(/\/+$/, "").split("/").at(-1) || path;
}

/**
 * How a custody link is drawn. Only Git evidence and the operator make a link
 * `proven`; an agent reporting completion is a `claimed` link, never more.
 */
export type CustodyMark = "open" | "live" | "waiting" | "claimed" | "fault" | "proven";

export interface CustodyLink {
  readonly id: "plan" | "run" | "changes" | "checks" | "acceptance";
  readonly label: string;
  readonly detail: string;
  readonly mark: CustodyMark;
  readonly tab: WorkspaceTab;
}

/** The chain of custody from plan to acceptance, derived only from facts. */
export function custodyChain(facts: AdaptiveWorkspaceFacts | null): ReadonlyArray<CustodyLink> {
  const current = facts !== null && evidenceIsCurrent(facts);
  const files = facts?.change.files ?? [];
  const required = facts?.checks.required ?? [];
  const reviewed = files.filter((file) => file.reviewed).length;
  const passed = required.filter((check) => check.state === "passed").length;
  const approval = facts?.plan.approvalState ?? "none";
  const run = facts?.run.state ?? "none";
  const acceptance = facts?.acceptance.state ?? "none";

  const plan: Pick<CustodyLink, "detail" | "mark"> =
    approval === "approved"
      ? { detail: "Approved by you", mark: "proven" }
      : approval === "awaiting-approval"
        ? { detail: "Waiting for your approval", mark: "waiting" }
        : approval === "revised"
          ? { detail: "Revised, review again", mark: "waiting" }
          : approval === "rejected"
            ? { detail: "Rejected", mark: "fault" }
            : { detail: "No plan yet", mark: "open" };

  const runLink: Pick<CustodyLink, "detail" | "mark"> =
    run === "complete"
      ? { detail: "Agent says it finished", mark: "claimed" }
      : run === "running" || run === "dispatching"
        ? { detail: run === "running" ? "Working" : "Dispatching", mark: "live" }
        : run === "blocked-on-question" || run === "blocked-on-permission"
          ? { detail: "Waiting on you", mark: "waiting" }
          : run === "needs-recovery-decision"
            ? { detail: "Needs a decision", mark: "waiting" }
            : run === "failed" || run === "cancelled"
              ? { detail: run === "failed" ? "Failed" : "Cancelled", mark: "fault" }
              : { detail: run === "planned" ? "Planned" : "Not started", mark: "open" };

  const changes: Pick<CustodyLink, "detail" | "mark"> =
    files.length === 0
      ? { detail: "No changes captured", mark: "open" }
      : !current
        ? { detail: `${files.length} files, unverified revision`, mark: "claimed" }
        : reviewed === files.length
          ? { detail: `${files.length} of ${files.length} files reviewed`, mark: "proven" }
          : { detail: `${reviewed} of ${files.length} files reviewed`, mark: "waiting" };

  const checks: Pick<CustodyLink, "detail" | "mark"> = !current
    ? facts?.evidence.stale
      ? { detail: "Evidence is stale", mark: "claimed" }
      : { detail: "Not verified", mark: "open" }
    : required.length === 0
      ? { detail: "No required checks reported", mark: "open" }
      : required.some((check) => check.state === "failed")
        ? { detail: `${passed} of ${required.length} passed`, mark: "fault" }
        : passed === required.length
          ? { detail: `${passed} of ${required.length} passed`, mark: "proven" }
          : required.some((check) => check.state === "running")
            ? { detail: `${passed} of ${required.length} passed so far`, mark: "live" }
            : { detail: `${passed} of ${required.length} passed`, mark: "waiting" };

  const accept: Pick<CustodyLink, "detail" | "mark"> =
    acceptance === "accepted"
      ? current
        ? { detail: "Accepted this revision", mark: "proven" }
        : { detail: "Accepted an earlier revision", mark: "claimed" }
      : acceptance === "rejected"
        ? { detail: "Corrections requested", mark: "fault" }
        : { detail: "Awaiting your decision", mark: facts?.actions.accept ? "waiting" : "open" };

  return [
    { id: "plan", label: "Plan", tab: "plan", ...plan },
    { id: "run", label: "Run", tab: "run", ...runLink },
    { id: "changes", label: "Changes", tab: "verify", ...changes },
    { id: "checks", label: "Checks", tab: "verify", ...checks },
    { id: "acceptance", label: "Acceptance", tab: "verify", ...accept },
  ];
}

export function attentionLabel(kind: string): string {
  const labels: Record<string, string> = {
    "awaiting-approval": "Plan needs approval",
    "blocked-on-question": "Question for you",
    "blocked-on-permission": "Permission needed",
    "needs-recovery-decision": "Recovery decision",
    "stale-evidence": "Verify changed evidence",
    failed: "Run needs investigation",
    "silent-agent": "Agent may be silent",
    "locked-worktree": "Worktree is locked",
    "ready-for-review": "Ready for your review",
  };
  return labels[kind] ?? kind.replaceAll("-", " ").replaceAll("_", " ");
}
