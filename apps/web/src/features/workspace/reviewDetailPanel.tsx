import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { randomUUID } from "~/lib/utils";

import { REVIEW_FILE_PAGE_SIZE, type ReviewDetailState } from "./reviewDetailState";
import { productApi, type RunSummaryWire } from "./productApi";

export interface ReviewDetailPanelProps {
  readonly planId: string;
  readonly stepId: string;
  readonly worktreePath: string;
  readonly runState: string;
  readonly accepted: boolean | undefined;
  readonly decidedAt: string | undefined;
  readonly runDetail: RunSummaryWire | null;
  readonly detail: ReviewDetailState;
  /** Re-runs host verification against Git; a refresh alone only re-reads. */
  readonly onVerify: () => void;
  readonly onAccept: (accepted: boolean) => void;
  /** Run one host-owned browser check; the page refreshes the detail after. */
  readonly onRunBrowserCheck?: ((recipeId: string) => void) | undefined;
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
  if (state === "stale" || state === "not run" || state === "timed out") return "warning";
  if (state === "running") return "info";
  return "outline";
}

/** A browser check informs review: stale or not-run reads as a warning, not a pass. */
function browserCheckTone(
  result: string,
  stale: boolean,
): "success" | "destructive" | "warning" | "info" | "outline" {
  if (stale || result === "not-run") return "warning";
  if (result === "passed") return "success";
  if (result === "failed" || result === "error") return "destructive";
  return "outline";
}

/** Git porcelain status letters, spelled out for the file list. */
const statusLabel: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  "??": "new",
  gone: "gone",
};

const FILE_FILTERS = [
  ["all", "All"],
  ["unreviewed", "Unreviewed"],
  ["reviewed", "Reviewed"],
  ["gone", "Gone"],
] as const;

export function ReviewDetailPanel({
  planId,
  stepId,
  worktreePath,
  runState,
  accepted,
  decidedAt,
  runDetail,
  detail,
  onVerify,
  onAccept,
  onRunBrowserCheck,
}: ReviewDetailPanelProps) {
  const [page, setPage] = useState(0);
  const [showFullDiff, setShowFullDiff] = useState(false);
  const [showChecks, setShowChecks] = useState(true);
  const [showFindings, setShowFindings] = useState(true);
  const [showActivity, setShowActivity] = useState(true);

  const evidence = detail.review?.evidence ?? null;
  const pageCount = Math.max(1, Math.ceil(detail.files.length / REVIEW_FILE_PAGE_SIZE));
  const pageFiles = detail.files.slice(
    page * REVIEW_FILE_PAGE_SIZE,
    (page + 1) * REVIEW_FILE_PAGE_SIZE,
  );

  const mergeReadiness = detail.review?.mergeReadiness;
  const browserChecks = detail.review?.browserChecks ?? [];
  const selectedDiff = detail.selectedFile
    ? (detail.diffByFile[detail.selectedFile] ?? null)
    : null;

  // Disabled controls always say why. When the review surface has no evidence
  // at all, that is itself the reason acceptance is unavailable.
  const acceptBlockedId = `accept-blocked-${planId}-${stepId}`;
  const acceptBlockedReason = mergeReadiness?.ready
    ? null
    : (mergeReadiness?.reasons.join("; ") ??
      "no verification evidence has been captured for this run");

  return (
    <section aria-label="Review detail" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
        <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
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
          <Button
            size="sm"
            disabled={!mergeReadiness?.ready}
            title={acceptBlockedReason ?? undefined}
            aria-describedby={acceptBlockedReason ? acceptBlockedId : undefined}
            onClick={() => onAccept(true)}
          >
            Accept the result
          </Button>
          {/*
            Rejection stays available whatever the evidence says: refusing work
            is exactly what the operator does when it is not merge ready. Only
            acceptance is gated.
          */}
          <Button size="sm" variant="outline" onClick={() => onAccept(false)}>
            Reject with a note
          </Button>
          <Button size="sm" variant="ghost" onClick={onVerify}>
            Re-verify against Git
          </Button>
        </div>
      </div>
      {acceptBlockedReason ? (
        <p id={acceptBlockedId} className="text-xs text-muted-foreground">
          Acceptance is unavailable: {acceptBlockedReason}
        </p>
      ) : null}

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
                {mergeReadiness.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {evidence ? (
        <div className="rounded-lg border border-border bg-card p-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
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
          <div className="space-y-2 border-b border-border px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-medium">Files</h3>
              <p className="text-3xs text-muted-foreground">
                page {page + 1} of {pageCount} · {detail.files.length} of {detail.allFiles.length}
              </p>
            </div>
            <div role="group" aria-label="Filter changed files" className="flex flex-wrap gap-1">
              {FILE_FILTERS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={detail.filter === value}
                  onClick={() => {
                    detail.setFilter(value);
                    setPage(0);
                  }}
                  className={`rounded border px-2 py-0.5 text-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                    detail.filter === value
                      ? "border-primary bg-primary/10 font-medium"
                      : "border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {/*
            Arrow keys move between files without leaving the list, so the whole
            review is operable from the keyboard.
          */}
          <ul
            className="max-h-[28rem] overflow-y-auto p-2"
            aria-label="Changed files"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                detail.nextFile();
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                detail.previousFile();
              }
            }}
          >
            {pageFiles.length === 0 ? (
              <li className="px-2 py-4 text-center text-xs text-muted-foreground">
                {detail.allFiles.length === 0 ? "No changed files." : "No files match this filter."}
              </li>
            ) : (
              pageFiles.map((path, offset) => {
                const index = page * REVIEW_FILE_PAGE_SIZE + offset;
                const selected = index === detail.selectedIndex;
                const reviewed = detail.reviewedPaths.has(path);
                const status = detail.statusByPath[path] ?? "";
                const statusText = statusLabel[status] ?? status;
                return (
                  <li key={path}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      aria-label={`${path}, ${statusText || "changed"}, ${
                        reviewed ? "reviewed" : "not reviewed"
                      }`}
                      onClick={() => detail.selectFile(index)}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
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
                      <span
                        aria-hidden="true"
                        className="w-16 flex-none truncate text-3xs uppercase tracking-wide text-muted-foreground"
                      >
                        {statusText}
                      </span>
                      <span aria-hidden="true" className="truncate font-mono">
                        {path}
                      </span>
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
                <span className="text-3xs text-muted-foreground">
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
                  className="max-h-[28rem] overflow-auto rounded border border-border bg-background p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                      className={`whitespace-pre-wrap font-mono text-2xs leading-relaxed ${showFullDiff ? "" : "line-clamp-3"}`}
                    >
                      {selectedDiff}
                    </pre>
                  )}
                </div>
                {!showFullDiff ? (
                  <p className="mt-2 text-3xs text-muted-foreground">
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
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
                  <div className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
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
                  <div className="text-3xs font-semibold uppercase tracking-wider text-muted-foreground">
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

        <div className="rounded-lg border border-border bg-card p-3 lg:col-span-2">
          <div className="flex items-center justify-between text-sm font-medium">
            <span>Browser checks</span>
            <span className="text-xs text-muted-foreground">
              {browserChecks.length} check{browserChecks.length === 1 ? "" : "s"} · informs review
              only
            </span>
          </div>
          <BrowserCheckSetup
            key={`${planId}/${stepId}`}
            planId={planId}
            stepId={stepId}
            worktreePath={worktreePath}
            refresh={detail.refresh}
          />
          <div className="mt-2 space-y-1">
            {browserChecks.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No browser checks saved for this step.
              </p>
            ) : (
              browserChecks.map((check) => (
                <div key={check.recipeId} className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant={browserCheckTone(check.result, check.stale)}>
                    {check.stale ? "stale" : check.result === "not-run" ? "not run" : check.result}
                  </Badge>
                  <span>{check.name}</span>
                  {check.replayRecipeFingerprint !== undefined ? (
                    <span className="text-muted-foreground">replayed, no browser run</span>
                  ) : null}
                  {check.failureReason !== undefined ? (
                    <span className="text-muted-foreground">{check.failureReason}</span>
                  ) : null}
                  {(check.artifacts ?? []).map((artifact, index) => (
                    <BrowserScreenshot
                      key={`${planId}/${stepId}/${check.recipeId}/${check.capturedAt}/${artifact}`}
                      planId={planId}
                      stepId={stepId}
                      recipeId={check.recipeId}
                      index={index}
                      name={check.name}
                    />
                  ))}
                  {onRunBrowserCheck !== undefined ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto"
                      onClick={() => onRunBrowserCheck(check.recipeId)}
                    >
                      Run
                    </Button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-card p-3">
          <button
            type="button"
            onClick={() => setShowFindings((value) => !value)}
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
            className="flex w-full items-center justify-between text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
          <p className="mt-2 text-3xs text-muted-foreground">
            Final acceptance is the operator's decision and is never created by agent completion or
            by the adaptive arrangement.
          </p>
        </div>
      </div>
    </section>
  );
}

function BrowserCheckSetup({
  planId,
  stepId,
  worktreePath,
  refresh,
}: {
  readonly planId: string;
  readonly stepId: string;
  readonly worktreePath: string;
  readonly refresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="mt-2 text-xs">
      <summary className="cursor-pointer focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        Add a browser check
      </summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const text = String(data.get("text") ?? "").trim();
          setBusy(true);
          setError(null);
          try {
            await productApi.saveBrowserCheck(planId, stepId, {
              recipeId: randomUUID(),
              runId: planId,
              stepId,
              worktreePath,
              name: `Shows ${text}`,
              start: { kind: "url", url: String(data.get("url")) },
              viewport: { width: 1280, height: 900 },
              actions: [],
              assertions: [{ kind: "visible", locator: { kind: "text", text } }],
              screenshotPolicy: "always",
            });
            form.reset();
            await refresh();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="grid gap-1">
          Page URL
          <input
            name="url"
            type="url"
            required
            placeholder="http://localhost:3000"
            className="rounded border border-border bg-background p-1"
          />
        </label>
        <label className="grid gap-1">
          Visible text
          <input
            name="text"
            required
            maxLength={200}
            className="rounded border border-border bg-background p-1"
          />
        </label>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Saving…" : "Save check"}
        </Button>
        {error ? (
          <p role="alert" className="w-full text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </details>
  );
}

function BrowserScreenshot({
  planId,
  stepId,
  recipeId,
  index,
  name,
}: {
  readonly planId: string;
  readonly stepId: string;
  readonly recipeId: string;
  readonly index: number;
  readonly name: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="w-full">
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={async () => {
          if (src) {
            setSrc(null);
            return;
          }
          setBusy(true);
          setError(null);
          try {
            setSrc(await productApi.browserScreenshot(planId, stepId, recipeId, index));
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Loading…" : src ? "Hide screenshot" : "View screenshot"}
      </Button>
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {src ? (
        <a href={src} download={`${recipeId}-${index}.png`}>
          <img
            src={src}
            alt={`${name}: browser check screenshot`}
            className="mt-1 max-h-96 max-w-full rounded border border-border"
          />
        </a>
      ) : null}
    </div>
  );
}
