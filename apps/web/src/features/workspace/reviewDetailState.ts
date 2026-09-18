/**
 * Review detail — live state for the per-file review surface.
 *
 * Wraps the review-detail product endpoints (`GET .../review`, `POST .../diff`,
 * `POST .../files/reviewed`). Diff content is loaded on demand for the selected
 * file only, so a large change never materializes hundreds of diff payloads or
 * rows. Per-file reviewed state is the server's hash-bound truth; the client
 * only ever sends the operator's reviewed/not-reviewed decision.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { productApi, type CheckDefinitionWire, type ReviewDetailWire } from "./productApi";

export interface ReviewDetailState {
  readonly review: ReviewDetailWire | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** Changed files after the operator's filter; selection indexes into this. */
  readonly files: ReadonlyArray<string>;
  /** Every recorded changed file, before filtering. */
  readonly allFiles: ReadonlyArray<string>;
  readonly statusByPath: Readonly<Record<string, string>>;
  readonly filter: ReviewFileFilter;
  readonly setFilter: (filter: ReviewFileFilter) => void;
  readonly selectedIndex: number;
  readonly selectedFile: string | null;
  readonly diffByFile: Readonly<Record<string, string>>;
  readonly reviewedPaths: ReadonlySet<string>;
  readonly requiredChecks: ReadonlyArray<CheckView>;
  readonly advisoryChecks: ReadonlyArray<CheckView>;
  readonly selectFile: (index: number) => void;
  readonly nextFile: () => void;
  readonly previousFile: () => void;
  readonly toggleReviewed: (path: string, reviewed: boolean) => void;
  readonly requestFullDiff: (path: string) => void;
  readonly refresh: () => Promise<void>;
}

const FILE_PAGE_SIZE = 50;

export type ReviewFileFilter = "all" | "unreviewed" | "reviewed" | "gone";

export interface CheckView {
  readonly checkId: string;
  readonly label: string;
  readonly state: string;
}

/**
 * Required versus advisory comes from the step's own contract
 * (`requiredCheckIds`), not from a global definition flag: the same check can be
 * required for one step and advisory for another. A required check with no
 * result is reported as `not run`, because a missing required check blocks
 * acceptance exactly like a failed one.
 */
export function classifyChecks(
  requiredCheckIds: ReadonlyArray<string>,
  results: ReadonlyArray<{
    readonly checkId: string;
    readonly status: string;
    readonly timedOut?: boolean | undefined;
  }>,
  definitions: ReadonlyArray<CheckDefinitionWire>,
): {
  readonly requiredChecks: ReadonlyArray<CheckView>;
  readonly advisoryChecks: ReadonlyArray<CheckView>;
} {
  const defByCheckId = new Map(definitions.map((def) => [def.checkId, def]));
  const resultByCheckId = new Map(results.map((result) => [result.checkId, result]));
  const label = (checkId: string) => defByCheckId.get(checkId)?.checkId ?? checkId;
  const requiredSet = new Set(requiredCheckIds);

  // A check killed by its timeout never passed, and "timed out" tells the
  // operator something different from a plain failure.
  const stateOf = (result: { readonly status: string; readonly timedOut?: boolean | undefined }) =>
    result.timedOut === true ? "timed out" : result.status;

  return {
    requiredChecks: requiredCheckIds.map((checkId) => {
      const result = resultByCheckId.get(checkId);
      return {
        checkId,
        label: label(checkId),
        state: result ? stateOf(result) : "not run",
      };
    }),
    advisoryChecks: results
      .filter((result) => !requiredSet.has(result.checkId))
      .map((result) => ({
        checkId: result.checkId,
        label: label(result.checkId),
        state: stateOf(result),
      })),
  };
}

/** Narrows the changed-file list to the operator's chosen view. */
export function filterReviewFiles(
  allFiles: ReadonlyArray<string>,
  filter: ReviewFileFilter,
  reviewedPaths: ReadonlySet<string>,
  statusByPath: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  if (filter === "all") return allFiles;
  return allFiles.filter((path) => {
    if (filter === "reviewed") return reviewedPaths.has(path);
    if (filter === "unreviewed") return !reviewedPaths.has(path);
    return statusByPath[path] === "gone";
  });
}

export function useReviewDetail(planId: string, stepId: string): ReviewDetailState {
  const [review, setReview] = useState<ReviewDetailWire | null>(null);
  const [checkDefs, setCheckDefs] = useState<ReadonlyArray<CheckDefinitionWire>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [diffByFile, setDiffByFile] = useState<Readonly<Record<string, string>>>({});
  const [filter, setFilter] = useState<ReviewFileFilter>("all");

  const refresh = useCallback(async () => {
    if (!planId || !stepId) return;
    setLoading(true);
    setError(null);
    try {
      const [detail, definitions] = await Promise.all([
        productApi.reviewDetail(planId, stepId),
        productApi.listCheckDefinitions().catch(() => [] as ReadonlyArray<CheckDefinitionWire>),
      ]);
      setReview(detail);
      setCheckDefs(definitions);
      setSelectedIndex((current) =>
        detail.evidence.changedFiles.length > 0
          ? Math.min(current, detail.evidence.changedFiles.length - 1)
          : 0,
      );
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, [planId, stepId]);

  useEffect(() => {
    setReview(null);
    setDiffByFile({});
    setSelectedIndex(0);
    void refresh();
  }, [refresh]);

  const allFiles = useMemo(() => review?.evidence.changedFiles ?? [], [review]);

  const statusByPath = useMemo(() => {
    const map: Record<string, string> = {};
    for (const entry of review?.fileStatuses ?? []) map[entry.filePath] = entry.status;
    return map;
  }, [review]);

  const reviewedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const entry of review?.reviewedFiles ?? []) {
      if (entry.current) set.add(entry.filePath);
    }
    return set;
  }, [review]);

  const files = useMemo(
    () => filterReviewFiles(allFiles, filter, reviewedPaths, statusByPath),
    [allFiles, filter, reviewedPaths, statusByPath],
  );

  const selectedFile =
    files.length > 0 ? (files[Math.min(selectedIndex, files.length - 1)] ?? null) : null;

  const requestFullDiff = useCallback(
    (path: string) => {
      if (!planId || !stepId) return;
      if (diffByFile[path] !== undefined) return;
      setDiffByFile((current) => ({ ...current, [path]: "…" }));
      void productApi
        .perFileDiff(planId, stepId, path)
        .then((result) => {
          setDiffByFile((current) => ({ ...current, [path]: result.diff }));
        })
        .catch(() => {
          setDiffByFile((current) => ({ ...current, [path]: "(diff unavailable)" }));
        });
    },
    [planId, stepId, diffByFile],
  );

  const selectFile = useCallback(
    (index: number) => {
      setSelectedIndex(index);
      const path = files[index];
      if (path) requestFullDiff(path);
    },
    [files, requestFullDiff],
  );

  const nextFile = useCallback(() => {
    if (files.length === 0) return;
    selectFile(Math.min(selectedIndex + 1, files.length - 1));
  }, [files, selectedIndex, selectFile]);

  const previousFile = useCallback(() => {
    if (files.length === 0) return;
    selectFile(Math.max(selectedIndex - 1, 0));
  }, [files, selectedIndex, selectFile]);

  const toggleReviewed = useCallback(
    (path: string, reviewed: boolean) => {
      if (!planId || !stepId) return;
      void productApi.setFileReviewed(planId, stepId, path, reviewed).then(() => void refresh());
    },
    [planId, stepId, refresh],
  );

  const { requiredChecks, advisoryChecks } = useMemo(
    () =>
      classifyChecks(
        review?.requiredCheckIds ?? [],
        review?.evidence.trustedCheckResults ?? [],
        checkDefs,
      ),
    [review, checkDefs],
  );

  // The selected file's diff is fetched on demand, including the one selected
  // for the operator when the review loads or the filter changes. Without this
  // the first file sits on "Loading diff…" until it is clicked, because only an
  // explicit selection used to request content.
  useEffect(() => {
    if (selectedFile) requestFullDiff(selectedFile);
  }, [selectedFile, requestFullDiff]);

  // Changing the filter changes what index 0 means, so selection restarts at
  // the top of the new list rather than pointing at an unrelated file.
  const applyFilter = useCallback((next: ReviewFileFilter) => {
    setFilter(next);
    setSelectedIndex(0);
  }, []);

  return {
    review,
    loading,
    error,
    files,
    allFiles,
    statusByPath,
    filter,
    setFilter: applyFilter,
    selectedIndex,
    selectedFile,
    diffByFile,
    reviewedPaths,
    requiredChecks,
    advisoryChecks,
    selectFile,
    nextFile,
    previousFile,
    toggleReviewed,
    requestFullDiff,
    refresh,
  };
}

export const REVIEW_FILE_PAGE_SIZE = FILE_PAGE_SIZE;

function messageOf(cause: unknown): string {
  if (typeof cause === "object" && cause !== null && "message" in cause) {
    return String((cause as { readonly message: unknown }).message);
  }
  return String(cause);
}
