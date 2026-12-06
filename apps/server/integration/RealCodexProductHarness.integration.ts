// Existing fork code: retain new checker style advice during the upstream API migration.
// @effect-diagnostics processEnvInEffect:warning
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Schema from "effect/Schema";
import { CodexSettings } from "@t3tools/contracts";
import * as PortScanner from "../src/preview/PortScanner.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, type ModelSelection, type ServerProvider } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ServerConfig from "../src/config.ts";
import * as Persistence from "../src/persistence/Sqlite.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../src/orchestration-v2/ProviderSessionManager.ts";
import * as CodexAdapter from "../src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import {
  layerWithRegistry,
  makeReplayServerConfig,
} from "../src/orchestration-v2/testkit/ProviderReplayHarness.ts";
import { ProviderRegistry } from "../src/provider/ProviderRegistry.ts";
import { GitWorkflowService } from "../src/git/GitWorkflowService.ts";
import { T3RuntimeLive } from "../src/product/t3Runtime.ts";
import { seedProductProject } from "./ProductOrchestrationHarness.integration.ts";

const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

/** An opt-in live boundary over the same V2 engine and host harness seam as production. */
export const makeRealCodexProductHarness = Effect.gen(function* () {
  const homePath = process.env.T3_REAL_CODEX_HOME;
  if (!homePath || !NodePath.isAbsolute(homePath)) {
    return yield* Effect.die(
      new Error(
        "Set T3_REAL_CODEX_HOME to a separately authenticated isolated absolute Codex home.",
      ),
    );
  }
  const workspaceDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-real-product-v2-"));
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", ["-C", workspaceDir, ...args], { stdio: "pipe" });
  git(["init", "--initial-branch=main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Product live gate"]);
  NodeFS.writeFileSync(NodePath.join(workspaceDir, "README.md"), "Real provider gate\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "Initial live fixture"]);
  const config = yield* makeReplayServerConfig("real-product-v2").pipe(
    Effect.provide(NodeServices.layer),
  );
  const dbPath = config.dbPath;
  const persistence = Persistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
  const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    CodexAdapter.createCodexAdapterV2({
      instanceId: CodexAdapter.CODEX_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment: [],
      enabled: true,
      config: yield* decodeCodexSettings({
        setupMode: "existing",
        binaryPath: process.env.T3_REAL_CODEX_BINARY ?? "codex",
        homePath,
        launchArgs: process.env.T3CODE_CODEX_LAUNCH_ARGS ?? "",
        shadowHomePath: "",
      }),
    }).pipe(Effect.map((adapter) => [adapter])),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ServerConfig.ServerConfig, config),
        IdAllocator.layer,
        NodeServices.layer,
        NodeCrypto.layer,
        PortScanner.layerTest,
        CodexAdapter.layerAppServerClientFactory.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              PortScanner.layerTest,
              Layer.succeed(
                ProviderEventLoggers.ProviderEventLoggers,
                ProviderEventLoggers.NoOpProviderEventLoggers,
              ),
            ),
          ),
        ),
      ),
    ),
  );
  const runtimeLayer = layerWithRegistry(
    { name: "real-product-v2", runtimePolicyOverride: { cwd: workspaceDir } },
    registry,
    { databaseLayer: persistence, runEffectWorker: true },
  );
  const layer = Layer.mergeAll(
    runtimeLayer,
    ProjectStore.layer.pipe(Layer.provide(persistence)),
    persistence,
  );
  const scope = yield* Scope.make();
  const context = yield* Layer.build(layer).pipe(
    Effect.provideService(Scope.Scope, scope),
    Effect.onError(() => Scope.close(scope, Exit.void)),
  );
  const engine = Context.get(context, Orchestrator.OrchestratorV2);
  const projects = Context.get(context, ProjectStore.ProjectStoreV2);
  const sessions = Context.get(context, ProviderSessionManager.ProviderSessionManagerV2);
  return {
    workspaceDir,
    dbPath,
    engine,
    projects,
    sessions,
    layer: Layer.succeedContext(context),
    dispose: Scope.close(scope, Exit.void),
    seedProject: (projectId: ProjectId, selection: ModelSelection) =>
      Effect.gen(function* () {
        const now = DateTime.formatIso(yield* DateTime.now);
        return yield* seedProductProject(projectId, workspaceDir, selection, now).pipe(
          Effect.provide(context),
        );
      }),
    t3RuntimeLayer: (snapshot: ServerProvider) =>
      T3RuntimeLive.pipe(
        Layer.provide(Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed([snapshot]) })),
        Layer.provide(
          Layer.mock(GitWorkflowService)({
            createWorktree: () => Effect.die("Live gate uses its registered temporary worktree"),
          }),
        ),
        Layer.provide(Layer.succeedContext(context)),
      ),
  };
});

export type RealCodexProductHarness = Effect.Success<typeof makeRealCodexProductHarness>;
