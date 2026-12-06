// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { loadClaudeSdk } from "./ClaudeSdk.ts";

describe("operator-supplied Claude SDK", () => {
  it("loads an absolute user entry and reports actionable missing setup", async () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "claude-sdk-loader-"));
    try {
      const entry = NodePath.join(root, "sdk.mjs");
      NodeFS.writeFileSync(entry, "export const query = () => 'user-supplied';");
      const sdk = await loadClaudeSdk(entry);
      expect(sdk.query({ prompt: "test" })).toBe("user-supplied");
      await expect(loadClaudeSdk(NodePath.join(root, "missing.mjs"))).rejects.toThrow(
        "Install @anthropic-ai/claude-agent-sdk separately",
      );
      await expect(loadClaudeSdk("relative/sdk.mjs")).rejects.toThrow("T3CODE_CLAUDE_SDK_PATH");
    } finally {
      if (NodePath.dirname(root) !== NodeOS.tmpdir()) throw new Error("unsafe cleanup");
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
