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
  readonly files: ReadonlyArray<string>;
  readonly selectedIndex: number;
  readonly selectedFile: string | null;
  readonly diffByFile: Readonly<Record<string, string>>;
  readonly reviewedPaths: ReadonlySet<string>;
  readonly requiredChecks: ReadonlyArray<{
    readonly checkId: string;
    readonly label: string;
    readonly state: string;
  }>;
  readonly advisoryChecks: ReadonlyArray<{
    readonly checkId: string;
    readonly label: string;
    readonly state: string;
  }>;
  readonly selectFile: (index: number) => void;
  readonly nextFile: () => void;
  readonly previousFile: () => void;
  readonly toggleReviewed: (path: string, reviewed: boolean) => void;
  readonly requestFullDiff: (path: string) => void;
  readonly refresh: () => Promise<void>;
}

const FILE_PAGE_SIZE = 50;

export function useReviewDetail(planId: string, stepId: string): ReviewDetailState {
  const [review, setReview] = useState<ReviewDetailWire | null>(null);
  const [checkDefs, setCheckDefs] = useState<ReadonlyArray<CheckDefinitionWire>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [diffByFile, setDiffByFile] = useState<Readonly<Record<string, string>>>({});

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

  const files = useMemo(() => review?.evidence.changedFiles ?? [], [review]);
  const selectedFile =
    files.length > 0 ? (files[Math.min(selectedIndex, files.length - 1)] ?? null) : null;

  const reviewedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const entry of review?.reviewedFiles ?? []) {
      if (entry.current) set.add(entry.filePath);
    }
    return set;
  }, [review]);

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

  const { requiredChecks, advisoryChecks } = useMemo(() => {
    const results = review?.evidence.trustedCheckResults ?? [];
    const defByCheckId = new Map(checkDefs.map((def) => [def.checkId, def]));
    const required: Array<{ checkId: string; label: string; state: string }> = [];
    const advisory: Array<{ checkId: string; label: string; state: string }> = [];
    for (const result of results) {
      const def = defByCheckId.get(result.checkId);
      const label = def?.checkId ?? result.checkId;
      const entry = { checkId: result.checkId, label, state: result.status };
      if (def?.required === false) advisory.push(entry);
      else required.push(entry);
    }
    return { requiredChecks: required, advisoryChecks: advisory };
  }, [review, checkDefs]);

  return {
    review,
    loading,
    error,
    files,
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
