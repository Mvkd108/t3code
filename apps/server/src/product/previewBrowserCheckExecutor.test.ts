/**
 * The preview-broker browser-check executor.
 *
 * The load-bearing properties: a snapshot becomes a bounded PNG artifact under
 * the server state dir and never raw page data in evidence; an oversized
 * snapshot is refused rather than written; an `environment-port` recipe
 * navigates through the host's native target; and the recipe viewport is
 * applied. The broker is faked so no desktop runtime is required.
 */

// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type * as Domain from "@review-workspace-next/product-domain";

import { ServerConfig } from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import { BrowserCheckExecutor } from "./browserChecks.ts";
import { PreviewBrowserCheckExecutorLive } from "./previewBrowserCheckExecutor.ts";

interface Recorded {
  readonly operation: string;
  readonly input: unknown;
}

const PNG = "PNGDATA";

function executorLayer(snapshotData: string, operations: Array<Recorded>) {
  const brokerLayer = Layer.succeed(
    PreviewAutomationBroker.PreviewAutomationBroker,
    PreviewAutomationBroker.PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: (({ operation, input }: { operation: string; input: unknown }) => {
        operations.push({ operation, input });
        if (operation === "evaluate") return Effect.succeed("TestBrowser/1.0");
        if (operation === "snapshot") return Effect.succeed({ screenshot: { data: snapshotData } });
        return Effect.succeed({});
      }) as unknown as typeof PreviewAutomationBroker.PreviewAutomationBroker.Service.invoke,
    }),
  );
  const environmentLayer = Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-test")),
      getDescriptor: Effect.die("unused"),
    }),
  );
  return PreviewBrowserCheckExecutorLive.pipe(
    Layer.provide(brokerLayer),
    Layer.provide(environmentLayer),
  );
}

const recipe = (overrides?: Partial<Domain.BrowserCheckRecipe>): Domain.BrowserCheckRecipe => ({
  recipeId: "recipe-exec",
  runId: "plan-1",
  stepId: "impl-0",
  worktreePath: "C:/repo/wt",
  start: { kind: "environment-port", port: 5173 },
  viewport: { width: 1024, height: 768 },
  actions: [],
  assertions: [{ kind: "visible", locator: { kind: "testId", testId: "ok" } }],
  screenshotPolicy: "always",
  ...overrides,
});

it.live("persists a bounded screenshot and maps environment-port navigation", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-browser-exec-" });
      const operations: Array<Recorded> = [];
      const base64 = Buffer.from(PNG).toString("base64");

      const executor = yield* BrowserCheckExecutor.pipe(
        Effect.provide(
          executorLayer(base64, operations).pipe(
            Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
          ),
        ),
      );

      const session = yield* executor.open(recipe());
      yield* Effect.promise(() => session.navigate("http://127.0.0.1:5173/"));
      const artifact = yield* Effect.promise(() => session.captureScreenshot());

      assert.notEqual(artifact, null);
      const bytes = yield* Effect.promise(() => NodeFS.promises.readFile(artifact as string));
      assert.equal(bytes.byteLength, Buffer.from(PNG).byteLength);
      assert.equal(
        artifact?.startsWith(NodePath.join(baseDir, "userdata", "browser-artifacts")),
        true,
      );

      const navigate = operations.find((entry) => entry.operation === "navigate");
      assert.deepEqual(navigate?.input, { target: { kind: "environment-port", port: 5173 } });
      assert.equal(
        operations.some((entry) => entry.operation === "resize"),
        true,
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);

it.live("refuses an oversized screenshot instead of writing it", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-browser-exec-big-" });
      const operations: Array<Recorded> = [];
      // ~2.7M base64 chars → ~2MB decoded, above the 2MB bound.
      const oversized = "A".repeat(3_000_000);

      const executor = yield* BrowserCheckExecutor.pipe(
        Effect.provide(
          executorLayer(oversized, operations).pipe(
            Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
          ),
        ),
      );

      const session = yield* executor.open(recipe({ recipeId: "recipe-big" }));
      const artifact = yield* Effect.promise(() => session.captureScreenshot());
      assert.equal(artifact, null);

      const artifactDir = NodePath.join(baseDir, "userdata", "browser-artifacts");
      const exists = yield* Effect.promise(() =>
        NodeFS.promises
          .readdir(artifactDir)
          .then(() => true)
          .catch(() => false),
      );
      assert.equal(exists, false);
    }),
  ).pipe(Effect.provide(NodeServices.layer)),
);
