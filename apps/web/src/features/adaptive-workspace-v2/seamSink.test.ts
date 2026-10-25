import { describe, expect, it } from "vite-plus/test";

import { EMPTY_OVERRIDES } from "./operatorControls";
import { seamEventSink } from "./seamSink";

describe("the Seam measurement sink", () => {
  it("sends each event as aw.<type> with its fields as props", () => {
    const sent: [string, Record<string, unknown>][] = [];
    const sink = seamEventSink((name, props) => sent.push([name, props]));
    sink({ type: "surface-shown", fingerprint: "fp", mode: "adaptive" });
    sink({ type: "arrangement-overridden", overrides: EMPTY_OVERRIDES });
    sink({ type: "review-completed", accepted: true, fingerprint: "fp" });
    expect(sent).toEqual([
      ["aw.surface-shown", { fingerprint: "fp", mode: "adaptive" }],
      ["aw.arrangement-overridden", { overrides: EMPTY_OVERRIDES }],
      ["aw.review-completed", { accepted: true, fingerprint: "fp" }],
    ]);
  });

  it("drops events when Seam's script is not loaded", () => {
    expect(() => seamEventSink()({ type: "mode-changed", mode: "standard" })).not.toThrow();
  });
});
