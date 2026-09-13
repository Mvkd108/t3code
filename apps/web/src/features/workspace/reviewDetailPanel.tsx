/**
 * Review detail — the per-file review surface for a selected run.
 *
 * Provides summary, paginated files, one-file-at-a-time diff (loaded on demand)
 * with an explicit secondary full unified diff, required/advisory checks kept
 * distinct, activity, review findings, acceptance/correction history, and
 * concrete conflict/merge-readiness explanations. A large change is paginated
 * and only the selected file's diff is ever loaded, so hundreds of rows or diff
 * payloads never materialize. Reviewed state is the server's hash-bound truth.
 */

import { useMemo, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";

import { REVIEW_FILE_PAGE_SIZE, type ReviewDetailState } from "./reviewDetailState";
import type { RunSummaryWire } from "./productApi";

export interface ReviewDetailPanelProps {
  readonly planId: string;
  readonly stepId: string;
  readonly worktreePath: string;
  readonly runState: string;
  readonly accepted: boolean | undefined;
  readonly decidedAt: string | undefined;
  readonly runDetail: RunSummaryWire | null;
  readonly detail: ReviewDetailState;
  readonly onAccept: (accepted: boolean) => void;
}

const runStateLabel: Record<string, string> = {
  prepared: "Prepared",
  dispatching: "Dispatching",
  accepted: "Session accepted",
  running: "Running",
  "blocked-on-question": "Waiting on you",
  "blocked-on-permission": "Waiting on permission",
  "needs-recovery-decision": "Needs a decision",
  completed: "Completed",
  complete: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function checkTone(state: string): "success" | "destructive" | "warning" | "info" | "outline" {
  if (state === "passed") return "success";
  if (state === "failed") return "destructive";
  if (state === "stale") return "warning";
  if (state === "running") return "info";
  return "outline";
}

export function ReviewDetailPanel({
  planId,
  stepId,
  worktreePath,
  runState,
  accepted,
  decidedAt,
  runDetail,
  detail,
  onAccept,
}: ReviewDetailPanelProps) {
  const [page, setPage] = useState(0);
  const [showFullDiff, setShowFullDiff] = useState(false);
  const [showChecks, setShowChecks] = useState(true);
  const [showFindings, setShowFindings] = useState(true);
  const [showActivity, setShowActivity] = useState(true);

  const evidence = detail.review?.evidence ?? null;
  const pageCount = Math.max(1, Math.ceil(detail.files.length / REVIEW_FILE_PAGE_SIZE));
  const pageFiles = useMemo(
    () => detail.files.slice(page * REVIEW_FILE_PAGE_SIZE, (page + 1) * REVIEW_FILE_PAGE_SIZE),
    [detail.files, page],
  );

  const mergeReadiness = detail.review?.mergeReadiness;
  const selectedDiff = detail.selectedFile
    ? (detail.diffByFile[detail.selectedFile] ?? null)
    : null;

  return (
    <section aria-label="Review detail" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          Run
        </span>
        <Badge
          variant={
            runState === "completed" || runState === "complete"
              ? "success"
              : runState === "failed" || runState === "cancelled"
                ? "destructive"
                : "info"
          }
        >
          {runStateLabel[runState] ?? runState}
        </Badge>
        <span className="font-mono text-xs text-muted-foreground">
          {planId} / {stepId}
        </span>
        <span className="font-mono text-xs text-muted-foreground">{worktreePath}</span>
        {accepted === true ? <Badge variant="success">accepted</Badge> : null}
        {accepted === false ? <Badge variant="destructive">rejected</Badge> : null}
        <div className="ml-auto flex gap-2">
          <Button size="sm" disabled={!mergeReadiness?.ready} onClick={() => onAccept(true)}>
            Accept the result
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!mergeReadiness?.ready}
            onClick={() => onAccept(false)}
          >
            Reject with a note
          </Button>
        </div>
      </div>

      {mergeReadiness ? (
        <div
          className={`rounded-lg border p-3 ${
            mergeReadiness.ready
              ? "border-success/30 bg-success/5"
              : "border-warning/40 bg-warning/5"
          }`}
          role="region"
          aria-label="Merge readiness"
        >
          <div className="flex items-center gap-2">
            <Badge variant={mergeReadiness.ready ? "success" : "warning"}>
              {mergeReadiness.ready ? "Merge ready" : "Not ready"}
            </Badge>
            {mergeReadiness.ready ? (
              <span className="text-sm text-success-foreground">
                Git evidence and required checks agree; nothing blocks acceptance.
              </span>
            ) : (
              <ul className="list-inside list-disc text-xs text-muted-foreground">
                {mergeReadiness.reasons.map((reason, index) => (
                  <li key={index}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {evidence ? (
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Summary
            </span>
            <Badge variant="outline">
              {evidence.baseRef} → {evidence.currentRef}
            </Badge>
            <span className="font-mono text-muted-foreground">
              {evidence.diffFingerprint.slice(0, 12)}…
            </span>
            <span className="text-muted-foreground">captured {evidence.capturedAt}</span>
            <span className="text-muted-foreground">
              {evidence.changedFiles.length} changed file
              {evidence.changedFiles.length === 1 ? "" : "s"}
            </span>
            {evidence.conflicts.length > 0 ? (
              <Badge variant="destructive">{evidence.conflicts.length} conflicts</Badge>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-[minmax(16rem,20rem)_1fr]">
        <div className="rounded-lg border border-border bg-card">
          <div className="border-b border-border px-3 py-2">
            <h3 className="text-sm font-medium">Files</h3>
            <p className="text-[10px] text-muted-foreground">
              page {page + 1} of {pageCount} · {detail.files.length} total
            </p>
          </div>
          <ul className="max-h-[28rem] overflow-y-auto p-2">
            {pageFiles.length === 0 ? (
              <li className="px-2 py-4 text-center text-xs text-muted-foreground">
                No changed files.
              </li>
            ) : (
              pageFiles.map((path, offset) => {
                const index = page * REVIEW_FILE_PAGE_SIZE + offset;
                const selected = index === detail.selectedIndex;
                const reviewed = detail.reviewedPaths.has(path);
                return (
                  <li key={path}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => detail.selectFile(index)}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        selected ? "bg-accent text-accent-foreground" : "hover:bg-muted"
                      }`}
                    >
                      <span className="w-14 flex-none">
                        {reviewed ? (
                          <Badge variant="success">reviewed</Badge>
                        ) : (
                          <Badge variant="outline">open</Badge>
                        )}
                      </span>
                      <span className="truncate font-mono">{path}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          {pageCount > 1 ? (
            <div className="flex gap-2 border-t border-border p-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                Previous page
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= pageCount - 1}
                onClick={() => setPage((value) => value + 1)}
              >
                Next page
              </Button>
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <h3 className="text-sm font-medium">Diff</h3>
            {detail.selectedFile ? (
              <>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {detail.selectedFile}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {detail.selectedIndex + 1} of {detail.files.length}
                </span>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!detail.reviewedPaths.has(detail.selectedFile)}
                    onClick={() =>
                      detail.selectedFile && detail.toggleReviewed(detail.selectedFile, false)
                    }
                  >
                    Mark unreviewed
                  </Button>
                  <Button
                    size="sm"
                    disabled={detail.reviewedPaths.has(detail.selectedFile)}
                    onClick={() =>
                      detail.selectedFile && detail.toggleReviewed(detail.selectedFile, true)
                    }
                  >
                    Mark reviewed
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (detail.selectedFile) detail.requestFullDiff(detail.selectedFile);
                      setShowFullDiff((value) => !value);
                    }}
                    aria-pressed={showFullDiff}
                  >
                    {showFullDiff ? "Focused diff" : "Full unified diff"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={detail.selectedIndex === 0}
                    onClick={detail.previousFile}
                  >
                    Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={detail.selectedIndex >= detail.files.length - 1}
                    onClick={detail.nextFile}
                  >
                    Next
                  </Button>
                </div>
              </>
            ) : (
              <span className="text-xs text-muted-foreground">Select a file to read its diff.</span>
            )}
          </div>
          <div className="p-3">
            {detail.selectedFile ? (
              <>
                <div
                  role="region"
                  aria-label={`Diff for ${detail.selectedFile}`}
                  tabIndex={0}
                  className="max-h-[28rem] overflow-auto rounded border border-border bg-background p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onKeyDown={(event) => {
                    if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                      event.preventDefault();
                      detail.previousFile();
                    } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                      event.preventDefault();
                      detail.nextFile();
                    }
                  }}
                >
                  {selectedDiff === null ? (
                    <p className="text-xs text-muted-foreground">Loading diff…</p>
                  ) : (
                    <pre
                      className={`whitespace-pre-wrap font-mono text-[11px] leading-relaxed ${showFullDiff ? "" : "line-clamp-3"}`}
                    >
                      {selectedDiff}
                    </pre>
                  )}
                </div>
                {!showFullDiff ? (
                  <p className="mt-2 text-[10px] text-muted-foreground">
                    The full unified diff for this file is the explicit secondary view.
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-muted-foreground">No file selected.</p>
            )}
          </div>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-3">
          <button
            type="button"
            onClick={() => setShowChecks((value) => !value)}
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={showChecks}
          >
            <span>Checks</span>
            <span className="text-xs text-muted-foreground">
              {detail.requiredChecks.length} required · {detail.advisoryChecks.length} advisory
            </span>
          </button>
          {showChecks ? (
            <div className="mt-2 space-y-2">
              {detail.requiredChecks.length > 0 ? (
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Required
                  </div>
                  <ul className="mt-1 space-y-1">
                    {detail.requiredChecks.map((check) => (
                      <li key={check.checkId} className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge variant={checkTone(check.state)}>{check.state}</Badge>
                        <span>{check.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {detail.advisoryChecks.length > 0 ? (
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Advisory
                  </div>
                  <ul className="mt-1 space-y-1">
                    {detail.advisoryChecks.map((check) => (
                      <li key={check.checkId} className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge variant={checkTone(check.state)}>{check.state}</Badge>
                        <span>{check.label}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {detail.requiredChecks.length === 0 && detail.advisoryChecks.length === 0 ? (
                <p className="text-xs text-muted-foreground">No trusted checks configured.</p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <button
            type="button"
            onClick={() => setShowFindings((value) => !value)}
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={showFindings}
          >
            <span>Review findings</span>
            <span className="text-xs text-muted-foreground">
              {(evidence?.reviewFindings ?? []).length}
            </span>
          </button>
          {showFindings ? (
            <ul className="mt-2 space-y-1">
              {(evidence?.reviewFindings ?? []).length === 0 ? (
                <li className="text-xs text-muted-foreground">No review findings.</li>
              ) : (
                (evidence?.reviewFindings ?? []).map((finding) => (
                  <li key={finding.id} className="flex flex-wrap items-start gap-2 text-xs">
                    <Badge
                      variant={
                        finding.severity === "blocking"
                          ? "destructive"
                          : finding.severity === "warning"
                            ? "warning"
                            : "outline"
                      }
                    >
                      {finding.severity}
                    </Badge>
                    <span>{finding.summary}</span>
                    {finding.path ? (
                      <span className="font-mono text-muted-foreground">{finding.path}</span>
                    ) : null}
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-3">
          <button
            type="button"
            onClick={() => setShowActivity((value) => !value)}
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={showActivity}
          >
            <span>Activity</span>
            <span className="text-xs text-muted-foreground">
              {runDetail?.events.length ?? 0} events
            </span>
          </button>
          {showActivity ? (
            <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
              {(runDetail?.events ?? []).length === 0 ? (
                <li className="text-xs text-muted-foreground">No activity recorded.</li>
              ) : (
                (runDetail?.events ?? []).map((event) => (
                  <li key={event.id} className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="outline">{event.kind}</Badge>
                    <span className="text-muted-foreground">{event.at}</span>
                  </li>
                ))
              )}
            </ul>
          ) : null}
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <h3 className="text-sm font-medium">Acceptance</h3>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            {accepted === true ? (
              <Badge variant="success">Accepted by the operator</Badge>
            ) : accepted === false ? (
              <Badge variant="destructive">Rejected by the operator</Badge>
            ) : (
              <Badge variant="outline">No decision recorded</Badge>
            )}
            {decidedAt ? <span className="text-muted-foreground">{decidedAt}</span> : null}
          </div>
          <p className="mt-2 text-[10px] text-muted-foreground">
            Final acceptance is the operator's decision and is never created by agent completion or
            by the adaptive arrangement.
          </p>
        </div>
      </div>
    </section>
  );
}
