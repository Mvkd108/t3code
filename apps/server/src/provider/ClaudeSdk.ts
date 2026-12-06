// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const SETUP_MESSAGE =
  "Install @anthropic-ai/claude-agent-sdk separately and set T3CODE_CLAUDE_SDK_PATH to its absolute sdk.mjs path on the server.";

/** The SDK is supplied by the operator, never included in a release artifact. */
export async function loadClaudeSdk(sdkPath = process.env.T3CODE_CLAUDE_SDK_PATH) {
  try {
    if (sdkPath !== undefined) {
      if (!NodePath.isAbsolute(sdkPath)) throw new Error("T3CODE_CLAUDE_SDK_PATH must be absolute");
      const sdk = (await import(
        NodeURL.pathToFileURL(sdkPath).href
      )) as typeof import("@anthropic-ai/claude-agent-sdk");
      if (typeof sdk.query !== "function") throw new Error("the SDK entry must export query");
      return sdk;
    }
    // Development installs supply types and the SDK; production installs omit it.
    return await import("@anthropic-ai/claude-agent-sdk");
  } catch (cause) {
    throw new Error(SETUP_MESSAGE, { cause });
  }
}
