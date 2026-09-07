// This Promise-based domain boundary also runs outside the Effect server runtime.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off
import * as NodeChildProcess from "node:child_process";
import {
  computeDefinitionHash,
  type TrustedCheckConfig,
  type TrustedCheckResult,
} from "./trustedCheck.ts";

/** Server-only execution of an already approved, hash-pinned definition. */
export async function runTrustedCheck(
  config: TrustedCheckConfig,
  boundFingerprint: string,
): Promise<TrustedCheckResult> {
  config = structuredClone(config);
  if (!config.definitionHash || computeDefinitionHash(config) !== config.definitionHash) {
    throw new Error("Trusted check definition does not match its approved hash");
  }
  const [executable, ...args] = config.command;
  if (!executable || !Number.isSafeInteger(config.timeoutMs) || config.timeoutMs <= 0) {
    throw new Error("Trusted check requires an executable and a positive timeout");
  }
  if (!boundFingerprint) throw new Error("Trusted check requires a diff fingerprint");
  const environment: NodeJS.ProcessEnv = {};
  for (const key of config.environment) {
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  }
  const startedAt = new Date().toISOString();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      resolve({
        checkId: config.checkId,
        definitionHash: config.definitionHash,
        command: [...config.command],
        directory: config.directory,
        timeoutMs: config.timeoutMs,
        boundFingerprint,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: exitCode === 0 ? "passed" : "failed",
        ...(exitCode === null ? {} : { exitCode }),
      });
    };
    const child = NodeChildProcess.spawn(executable, args, {
      cwd: config.directory,
      env: environment,
      shell: false,
      windowsHide: true,
      stdio: "ignore",
      timeout: config.timeoutMs,
      killSignal: "SIGKILL",
    });
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });
}
