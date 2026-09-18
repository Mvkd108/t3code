import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vite-plus/test";

import {
  codexAppServerArgs,
  codexExecLaunchArgs,
  resolveCodexLaunchArgs,
} from "./codexLaunchArgs.ts";

describe("resolveCodexLaunchArgs", () => {
  it("uses T3CODE_CODEX_LAUNCH_ARGS before configured settings", () => {
    NodeAssert.equal(
      resolveCodexLaunchArgs(" --strict-config ", { T3CODE_CODEX_LAUNCH_ARGS: "--enable foo" }),
      "--enable foo",
    );
  });

  it("uses configured settings when T3CODE_CODEX_LAUNCH_ARGS is empty", () => {
    NodeAssert.equal(
      resolveCodexLaunchArgs(" --strict-config ", { T3CODE_CODEX_LAUNCH_ARGS: "   " }),
      "--strict-config",
    );
  });

  it("ignores whitespace-only environment values", () => {
    NodeAssert.equal(resolveCodexLaunchArgs("", { T3CODE_CODEX_LAUNCH_ARGS: "   " }), "");
  });

  /**
   * A curated environment that does not carry the override must not be treated
   * as "the operator set nothing". The session path passed exactly such an
   * environment, so an operator-set override reached provider discovery and was
   * silently dropped for the session that runs the turn — codex reported
   * `ready` while every dispatched run stalled.
   */
  it("finds nothing when a curated environment omits the override", () => {
    NodeAssert.equal(resolveCodexLaunchArgs("", { PATH: "/usr/bin" }), "");
  });

  it("callers must fall back to the process environment themselves", () => {
    const processEnv = { T3CODE_CODEX_LAUNCH_ARGS: "--config service_tier=fast" };
    const curated = { PATH: "/usr/bin" };

    // What the session path used to do: the override is lost.
    NodeAssert.equal(resolveCodexLaunchArgs("", curated), "");

    // What both the probe path and the session path now do.
    NodeAssert.equal(
      resolveCodexLaunchArgs("", { ...processEnv, ...curated }),
      "--config service_tier=fast",
    );
  });
});

describe("codexAppServerArgs", () => {
  it("returns the app-server command for empty launch args", () => {
    NodeAssert.deepStrictEqual(codexAppServerArgs(""), ["app-server"]);
  });

  it("appends parsed launch args after app-server", () => {
    NodeAssert.deepStrictEqual(codexAppServerArgs("--strict-config --enable foo"), [
      "app-server",
      "--strict-config",
      "--enable",
      "foo",
    ]);
  });
});

describe("codexExecLaunchArgs", () => {
  it("keeps shared codex flags and omits app-server-only flags", () => {
    NodeAssert.deepStrictEqual(
      codexExecLaunchArgs('--strict-config --enable foo --listen off --config model="gpt 5"'),
      ["--strict-config", "--enable", "foo", "--config", "model=gpt 5"],
    );
  });

  it("does not pair value-taking flags with adjacent flags", () => {
    NodeAssert.deepStrictEqual(codexExecLaunchArgs("--config --strict-config --enable --disable"), [
      "--strict-config",
    ]);
  });
});
