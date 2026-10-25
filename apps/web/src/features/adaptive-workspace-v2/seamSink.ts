/**
 * Measurement sink that forwards adaptive-workspace events to Seam.
 *
 * Seam's browser script (`s.js`) adds visitor/session ids and input counters
 * and posts to Seam's `/e` endpoint. Each event becomes `aw.<type>` with the
 * remaining fields as props; `aw.review-completed` is the natural conversion
 * goal. If the script is not loaded, events are dropped.
 */
import type { AdaptiveWorkspaceEvent, AdaptiveWorkspaceEventSink } from "./operatorControls";

export type SeamTrack = (name: string, props: Record<string, unknown>) => void;

declare global {
  interface Window {
    seam?: { track: SeamTrack };
  }
}

const browserTrack: SeamTrack = (name, props) => {
  if (typeof window !== "undefined") window.seam?.track(name, props);
};

export function seamEventSink(track: SeamTrack = browserTrack): AdaptiveWorkspaceEventSink {
  return (event: AdaptiveWorkspaceEvent) => {
    const { type, ...props } = event;
    track(`aw.${type}`, props);
  };
}
