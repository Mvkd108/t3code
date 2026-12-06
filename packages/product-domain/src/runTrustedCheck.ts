// This Promise-based domain boundary also runs outside the Effect server runtime.
// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import {
  computeDefinitionHash,
  type TrustedCheckConfig,
  type TrustedCheckResult,
} from "./trustedCheck.ts";

/** Hard cap on captured stdout/stderr per check. */
const MAX_CAPTURED_OUTPUT = 64 * 1024;

function isWithinPath(parent: string, child: string): boolean {
  const normalizedParent = NodePath.resolve(parent).replace(/[\\/]+$/u, "");
  const normalizedChild = NodePath.resolve(child);
  return (
    normalizedChild === normalizedParent ||
    normalizedChild.startsWith(`${normalizedParent}${NodePath.sep}`)
  );
}

/** Kill the complete spawned process tree, including on Windows. */
function killProcessTree(pid: number): void {
  try {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Promise-based check runner outside the Effect runtime; HostProcess.Platform cannot be injected here.
    if (process.platform === "win32") {
      NodeChildProcess.spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      // detached: true makes the child a process-group leader on POSIX.
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {
    // The process may already be gone; the timeout still records a failure.
  }
}

function bounded(lines: Array<string>): string {
  let total = 0;
  const parts: Array<string> = [];
  for (const line of lines) {
    if (total >= MAX_CAPTURED_OUTPUT) break;
    const slice = line.length > MAX_CAPTURED_OUTPUT ? line.slice(0, MAX_CAPTURED_OUTPUT) : line;
    parts.push(slice);
    total += slice.length;
  }
  return parts.join("");
}

export interface RunTrustedCheckOptions {
  /**
   * Registered worktree root. The check's `directory` must be inside it;
   * traversal outside the registered worktree is refused before spawning.
   */
  readonly rootDir?: string | undefined;
}

/** Server-only execution of an already approved, hash-pinned definition. */
export async function runTrustedCheck(
  config: TrustedCheckConfig,
  boundFingerprint: string,
  options: RunTrustedCheckOptions = {},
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
  if (options.rootDir && !isWithinPath(options.rootDir, config.directory)) {
    throw new Error("Trusted check directory is outside the registered worktree");
  }
  const environment: NodeJS.ProcessEnv = {};
  for (const key of config.environment) {
    if (process.env[key] !== undefined) environment[key] = process.env[key];
  }
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const stdoutLines: Array<string> = [];
    const stderrLines: Array<string> = [];

    const finish = (exitCode: number | null, killed: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - startedMs;
      resolve({
        checkId: config.checkId,
        definitionHash: config.definitionHash,
        command: [...config.command],
        directory: config.directory,
        timeoutMs: config.timeoutMs,
        boundFingerprint,
        startedAt,
        finishedAt: new Date().toISOString(),
        status: killed || exitCode === null ? "failed" : exitCode === 0 ? "passed" : "failed",
        ...(exitCode !== null ? { exitCode } : {}),
        ...(stdoutLines.length > 0 ? { stdout: bounded(stdoutLines) } : {}),
        ...(stderrLines.length > 0 ? { stderr: bounded(stderrLines) } : {}),
        ...(timedOut ? { timedOut } : {}),
        durationMs,
      });
    };

    const child = NodeChildProcess.spawn(executable, args, {
      cwd: config.directory,
      env: environment,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // POSIX process-group leader so the whole tree can be killed.
      // oxlint-disable-next-line t3code/no-global-process-runtime -- Promise-based check runner outside the Effect runtime; HostProcess.Platform cannot be injected here.
      detached: process.platform !== "win32",
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutLines.length < 2000) stdoutLines.push(chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrLines.length < 2000) stderrLines.push(chunk.toString("utf8"));
    });
    timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) killProcessTree(child.pid);
    }, config.timeoutMs);
    timer.unref?.();
    child.once("error", () => finish(null, false));
    child.once("close", (code, signal) => {
      const killed = timedOut || signal !== null;
      finish(killed ? null : code, killed);
    });
  });
}
