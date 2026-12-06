import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { FrameworkBuilderPanel } from "./frameworkBuilder";
import type { ProviderWire } from "./productApi";

const providers: ReadonlyArray<ProviderWire> = [
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    installed: true,
    status: "ready",
    models: [{ slug: "gpt-5.3-codex", name: "GPT-5.3 Codex", available: true }],
  },
];

describe("FrameworkBuilderPanel", () => {
  it("offers the three preset tiers with their call budgets", () => {
    const markup = renderToStaticMarkup(
      <FrameworkBuilderPanel
        providers={providers}
        projectId="project-1"
        onPlanBuilt={vi.fn()}
        onError={vi.fn()}
      />,
    );
    expect(markup).toContain("Direct implementation");
    expect(markup).toContain("1 dispatched call, no reviewer, no retries");
    expect(markup).toContain("Budget balanced");
    expect(markup).toContain("Full review");
    expect(markup).toContain("Manual parity");
    expect(markup).toContain("Suggest a route");
    expect(markup).toContain("Preview preset");
  });
});
