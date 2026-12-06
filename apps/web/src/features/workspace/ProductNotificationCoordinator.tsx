import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { sessionToastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { productApi, type ProjectSessionActivityWire } from "./productApi";
import { attentionLabel, projectName } from "./workspacePresentation";

const ATTENTION_KINDS = new Set([
  "awaiting-approval",
  "blocked-on-question",
  "blocked-on-permission",
  "needs-recovery-decision",
  "failed",
]);

export function projectSessionAlerts(
  previous: ProjectSessionActivityWire | undefined,
  current: ProjectSessionActivityWire,
) {
  if (!previous) return [];
  const attentionKey = (item: ProjectSessionActivityWire["attention"][number]) =>
    JSON.stringify([
      item.kind,
      item.planId,
      item.stepId,
      item.planFingerprint,
      item.requestId,
      item.detail,
    ]);
  const oldAttention = new Set(previous.attention.map(attentionKey));
  const alerts = current.attention
    .filter((item) => ATTENTION_KINDS.has(item.kind) && !oldAttention.has(attentionKey(item)))
    .map((item) => ({
      title: attentionLabel(item.kind),
      planId: item.planId,
      stepId: item.stepId,
      type: item.kind === "failed" ? "error" : "warning",
    }));
  for (const run of current.runs) {
    const oldRun = previous.runs.find(
      (item) => item.runId === run.runId && item.stepId === run.stepId,
    );
    if (
      run.state === "completed" &&
      (oldRun?.state !== "completed" || oldRun.terminalAt !== run.terminalAt)
    ) {
      alerts.push({
        title: "Agent finished",
        planId: run.planId,
        stepId: run.stepId,
        type: "success",
      });
    }
  }
  return alerts;
}

/** Read-only monitoring also covers projects outside the selected workspace. */
export function ProductNotificationCoordinator() {
  const enabled = useClientSettings((settings) => settings.inAppNotificationsEnabled);
  const navigate = useNavigate();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the server session-activity feed on a timer while notifications are enabled and raises imperative toasts for new alerts
  useEffect(() => {
    if (!enabled) return;
    const previous = new Map<string, ProjectSessionActivityWire>();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const snapshots = await productApi.sessionActivity();
        if (stopped) return;
        const ids = new Set(snapshots.map((project) => project.projectId));
        for (const id of previous.keys()) if (!ids.has(id)) previous.delete(id);
        for (const current of snapshots) {
          const projectId = current.projectId;
          const alerts = projectSessionAlerts(previous.get(projectId), current);
          previous.set(projectId, current);
          if (document.visibilityState !== "visible" || !document.hasFocus()) continue;
          for (const alert of alerts) {
            const run = current.runs.find(
              (item) => item.planId === alert.planId && item.stepId === alert.stepId,
            );
            const id = sessionToastManager.add({
              title: alert.title,
              type: alert.type,
              description: [
                projectName(current.workspaceRoot),
                run?.providerInstanceId,
                alert.stepId ?? alert.planId,
              ]
                .filter(Boolean)
                .join(" · "),
              data: { hideCopyButton: true },
              actionProps: {
                children: "Open session",
                onClick: () => {
                  sessionToastManager.close(id);
                  void navigate({
                    to: "/workspace",
                    search: {
                      workspaceProjectId: projectId,
                      planId: alert.planId,
                      ...(alert.stepId ? { stepId: alert.stepId } : {}),
                      notification: String(id),
                    },
                  });
                },
              },
            });
          }
        }
      } catch {
        // Reconnect establishes a new baseline instead of replaying old alerts.
        previous.clear();
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 5000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [enabled, navigate]);
  return null;
}
