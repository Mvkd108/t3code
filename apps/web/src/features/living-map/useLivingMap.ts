import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";

import {
  productApi,
  type PlanWire,
  type ProjectInfoWire,
  type ProjectSessionActivityWire,
} from "../workspace/productApi";
import { buildLivingMap, type LivingMap } from "./livingMapModel";

const POLL_MS = 4000;
const NO_PLANS: ReadonlyMap<string, PlanWire> = new Map();

interface LivingMapSource {
  readonly activity: ReadonlyArray<ProjectSessionActivityWire>;
  readonly projects: ReadonlyArray<ProjectInfoWire>;
  readonly plans: ReadonlyMap<string, PlanWire>;
  readonly loadedAt: number;
}

export interface LivingMapState {
  readonly map: LivingMap | null;
  readonly plans: ReadonlyMap<string, PlanWire>;
  readonly error: string | null;
  readonly refresh: () => Promise<void>;
}

function messageOf(cause: unknown): string {
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { readonly message: unknown }).message;
    if (typeof message === "string") return message;
  }
  return "The workspace server did not answer.";
}

export function useLivingMap(): LivingMapState {
  const [source, setSource] = useState<LivingMapSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plansRef = useRef(new Map<string, PlanWire>());
  const projectsRef = useRef<ReadonlyArray<ProjectInfoWire> | null>(null);

  const refresh = useStableCallback(async () => {
    try {
      const activity = await productApi.sessionActivity();
      const known = new Set((projectsRef.current ?? []).map((project) => project.projectId));
      if (projectsRef.current === null || activity.some((item) => !known.has(item.projectId))) {
        projectsRef.current = await productApi.projects();
      }
      const projects = projectsRef.current;
      const planIds = new Set<string>();
      for (const snapshot of activity) {
        for (const run of snapshot.runs) planIds.add(run.planId);
        for (const item of snapshot.attention) planIds.add(item.planId);
      }
      const unknown = [...planIds].filter((planId) => !plansRef.current.has(planId));
      const loaded = await Promise.all(
        unknown.map((planId) =>
          productApi.loadPlan(planId).then(
            (plan) => ({ planId, plan }),
            () => ({ planId, plan: null }),
          ),
        ),
      );
      for (const { planId, plan } of loaded) {
        if (plan) plansRef.current.set(planId, plan);
      }
      setSource({ activity, projects, plans: new Map(plansRef.current), loadedAt: Date.now() });
      setError(null);
    } catch (cause) {
      setError(messageOf(cause));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the product session-activity feed while the page is visible, the same feed the notification coordinator reads
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (document.visibilityState === "visible") await refresh();
      if (!stopped) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const map = source
    ? buildLivingMap({
        activity: source.activity,
        projects: source.projects,
        plans: source.plans,
        now: source.loadedAt,
      })
    : null;

  return { map, plans: source?.plans ?? NO_PLANS, error, refresh };
}
