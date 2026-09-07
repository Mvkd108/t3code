import { describe, expect, it } from "vite-plus/test";
import { computeDefinitionHash, statusOf, type TrustedCheckConfig } from "./trustedCheck.ts";
import { runTrustedCheck } from "./runTrustedCheck.ts";

function check(script: string): TrustedCheckConfig {
  const definition = {
    checkId: "node-check",
    command: [process.execPath, "-e", script],
    directory: process.cwd(),
    timeoutMs: 5000,
    environment: [],
    required: true,
  };
  return { ...definition, definitionHash: computeDefinitionHash(definition) };
}

describe("trusted check process execution", () => {
  it("records the actual exit status and approved definition", async () => {
    const config = check("process.exit(0)");
    const result = await runTrustedCheck(config, "diff-1");
    expect(result.exitCode).toBe(0);
    expect(result.definitionHash).toBe(config.definitionHash);
    expect(statusOf(config, result, "diff-1")).toBe("passed");
    expect(statusOf(config, result, "diff-2")).toBe("stale");
  });

  it("records a nonzero process result as failed", async () => {
    const result = await runTrustedCheck(check("process.exit(7)"), "fp");
    expect(result.exitCode).toBe(7);
    expect(result.status).toBe("failed");
  });

  it("passes shell punctuation literally as an argument", async () => {
    const original = check('process.exit(process.argv[1] === "hello & echo unexpected" ? 0 : 1)');
    const definition = { ...original, command: [...original.command, "hello & echo unexpected"] };
    const config = { ...definition, definitionHash: computeDefinitionHash(definition) };
    expect((await runTrustedCheck(config, "fp")).status).toBe("passed");
  });

  it("refuses modified commands before executing them", async () => {
    const config = check("process.exit(0)");
    await expect(runTrustedCheck({ ...config, command: ["unapproved"] }, "fp")).rejects.toThrow(
      "approved hash",
    );
  });

  it("does not inherit unapproved environment variables", async () => {
    const key = "RW_CHECK_TEST_PRIVATE_VALUE";
    const previous = process.env[key];
    process.env[key] = "must-not-reach-check";
    try {
      const result = await runTrustedCheck(check(`process.exit(process.env.${key} ? 1 : 0)`), "fp");
      expect(result.status).toBe("passed");
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("bounds a process that never finishes", async () => {
    const definition = { ...check("setInterval(() => {}, 1000)"), timeoutMs: 100 };
    const config = { ...definition, definitionHash: computeDefinitionHash(definition) };
    const result = await runTrustedCheck(config, "fp");
    expect(result.status).toBe("failed");
    expect(result.exitCode).not.toBe(0);
  });

  it("records an executable launch failure", async () => {
    const definition = { ...check(""), command: ["missing-review-workspace-executable-724719"] };
    const config = { ...definition, definitionHash: computeDefinitionHash(definition) };
    expect((await runTrustedCheck(config, "fp")).status).toBe("failed");
  });
});
