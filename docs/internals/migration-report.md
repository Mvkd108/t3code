# T3 foundation migration — implementation report

Date: 2026-09-07

Status: **PARTIAL**

Continuation verified September 8: the product-domain remains a library used
by tests, not a feature reachable in the running app. Trusted-check execution
now spawns an actual process and binds its result to the approved definition
hash and diff; the engine integration test no longer assigns its passing check
result manually. Durable host approval/storage, UI integration, bounded check
logs, process-tree cancellation, and real-provider end-to-end proof remain.
The September 7 tables below describe the original migration checkpoint.

Continuation September 10: durable host storage is now implemented as a new
`@review-workspace-next/product-store` package that composes over the T3
host's `SqlClient.SqlClient` and runs its own additive migrations in a private
`review_migrations` table. Plans, approvals, check definitions, evidence,
human acceptances, canonical-path worktree leases, and dispatch records
persist in the host's SQLite. `ProductDispatch.prepareDispatch` validates the
stored approved plan, holds a durable writer lease, pins the exact
provider/model, and records the dispatch; `completeDispatch` records the
outcome and releases the lease; `reconcile` is the restart-replay surface. A
server integration test (`apps/server/integration/durableDispatch.integration
.test.ts`) runs the full loop against the real engine and proves replay and
duplicate-command behavior. The store is not yet composed into the running
server or an HTTP surface, and the live-provider criterion is still blocked by
the machine's `~/.codex/config.toml` (owner decision) plus the Codex usage
window. See `C:\Users\madha\projects\review-workspace\context\sessions\
2026-09-10-durable-host.md`.

Continuation September 11 (second slice): the product now depends on a
provider-neutral harness contract instead of T3 orchestration types. Two new
packages implement the boundary: `@review-workspace-next/harness` (provider,
model, session, and normalized-event types plus the `Harness` service contract,
with zero T3 imports) and `@review-workspace-next/harness-t3` (the T3
implementation translating T3 services/contracts onto the harness, including a
minimal T3-typed `T3Runtime` seam whose live wiring lives in
`apps/server/src/product/t3Runtime.ts`). `product-domain` now imports its
catalogue types from the harness contract and still has no T3 imports.
`ProductRun` (`packages/product-store/src/ProductRun.ts`) is the production
dispatch execution service. See
`C:\Users\madha\projects\review-workspace\context\sessions\2026-09-11-harness-dispatch.md`.

Continuation September 11/12 (coordinator, background events, verification,
workspace): a model-driven coordinator (`Coordinator` in product-store) runs
through the harness with the exact user-selected provider/model, produces a
versioned structured proposal parsed deterministically (injection, self-approval,
and raw-command attempts rejected), and converts it into an approval-gated draft
plan. A server-owned background consumer (`RunEventConsumer`) persists normalized
events idempotently and advances runs durably without UI refreshes, with
restart resume and lease release on every terminal path. A host `Verification`
service records git evidence, diff fingerprints, conflicts, and trusted-check
results (safe process handling: bounded output, timeout kills the whole tree,
traversal refused, failures never reinterpreted), and gates human acceptance on
terminal state, current evidence, passed required checks, and no unresolved
conflicts or blocking findings. The product HTTP surface gains provider
catalogue, coordinator conversation, verification, and acceptance-gate
endpoints. A custom `Review Workspace` interface is served at `/workspace` in
`apps/web` with command, plan, run, and verify surfaces. Deterministic
integration tests prove the full path over the real engine, SQLite, a real Git
worktree, the harness boundary, and authenticated HTTP with a scripted
provider. The live-provider criterion remains blocked by the machine's
`~/.codex/config.toml`; protocol-simulation/local-integration is the highest
evidence achieved. See
`C:\Users\madha\projects\review-workspace\context\sessions\2026-09-11-coordinator-workspace.md`.

The checkpoint is not self-cleared. This report is submitted for independent
review by a different frontier model. Exact base and ending commits:

- Upstream baseline: `8b2838e0e8a73d3fa6476940445c372e47b99db4`
- Fork branch: `codex/t3-foundation`
- Slice base (harness boundary + production dispatch): `2e5c99b0e`
- Ending commit: to be recorded on commit (ahead of `upstream/main` by local
  commits; nothing pushed to `origin` or `upstream`).

## Preservation

- Original branch: `main` at `802a033e4d2a3fab9621e9d2f2a00519990047ad`
  (before preservation).
- Safety branch: `codex/pre-t3-migration-20260907` in the original repo at
  `C:\Users\madha\projects\review-workspace`.
- Checkpoint commit: `07e3c3f694ad425f32f927d9d85de32597deb0f3` —
  `checkpoint: preserve pre-T3-migration state (2026-09-07)` (637 files,
  18,145 insertions). All tracked modifications and untracked product work
  (conductor core/schema, codex/claude/opencode adapters, command center,
  context docs, dogfood ledger) are committed. No credentials, caches, build
  output, or private session data were included.
- Backup: `C:\Users\madha\projects\backups\review-workspace-20260907.bundle`
  (714 KB, `git bundle verify` → "records a complete history", "is okay").
  Contains all branches, tags, and remotes needed to recover the project.
- Worktrees: 1 (the main working copy); none removed, none registered new.
- The original repository is intact and was not replaced by T3.

## Fork foundation

- Local successor path: `C:\Users\madha\projects\review-workspace-next`.
- Origin: `https://github.com/Mvkd108/t3code.git` (authenticated fork created
  via `gh repo fork pingdotgg/t3code --clone=false`; GitHub CLI 2.97.0 as
  `Mvkd108`).
- Upstream: `https://github.com/pingdotgg/t3code.git` (official repository).
- Exact upstream commit: `8b2838e0e8a73d3fa6476940445c372e47b99db4`
  (`refs/heads/main`).
- License/attribution: `LICENSE` preserved verbatim (MIT, Copyright (c) 2026
  T3 Tools Inc.); `THIRD_PARTY_NOTICES.md` documents the fork basis;
  `docs/internals/fork-foundation.md` records the upstream-sync procedure.
- Rebranding: README banner + product name "Review Workspace Next" (internal
  prototype); T3 attribution not removed.
- Pushed publicly: nothing. The fork exists on GitHub but contains only the
  upstream baseline; all 6 differentiated commits are local-only.

## Baseline verification

Environment: Windows 11, Node 24.20.0 (vite-plus managed), pnpm 11.10.0,
`vp` 0.3.0, git 2.53.0, codex-cli 0.153.4.

| Check              | Command                                     | Exit | Result                                                                              |
| ------------------ | ------------------------------------------- | ---- | ----------------------------------------------------------------------------------- |
| Install            | `vp i`                                      | 0    | OK (mobile needed one retry after a network timeout)                                |
| Typecheck          | `vp run -r --concurrency-limit 2 typecheck` | 0    | 15 packages PASS                                                                    |
| Lint               | `vp lint`                                   | 0    | 612 warnings / 0 errors                                                             |
| Packages tests     | `vp run -r test`                            | 1    | only Windows-environment failures (below)                                           |
| Server tests       | `vp run --filter t3 test`                   | 1    | 287/293 files, 4117/4202 tests pass; 3 files / 19 tests fail (Windows env)          |
| Web tests          | `vp run --filter @t3tools/web test`         | 0    | 338 files / 4207 tests PASS                                                         |
| Desktop tests      | `vp run --filter @t3tools/desktop test`     | 0    | 73+1 files / 818+11 PASS (after `ensure:electron`)                                  |
| Scripts tests      | `vp run --filter @t3tools/scripts test`     | 0    | 19 files / 259 PASS                                                                 |
| Mobile tests       | `vp run --filter @t3tools/mobile test`      | 1    | 2 CRLF failures (Windows autocrlf)                                                  |
| Web build          | `vp run --filter @t3tools/web build`        | 0    | PASS                                                                                |
| Desktop build      | `vp run build:desktop` + preload verify     | 0    | PASS                                                                                |
| Local run          | `vp run dev:server --home-dir <temp>`       | —    | server listens; pairing URL issued                                                  |
| Provider discovery | WS RPC probe vs running server              | 0    | Claude ready/authenticated with model catalogue; Codex error surfaced as diagnostic |

Recorded environment failures (all reproducible, all Windows-only, consistent
with upstream's own note that "nothing in the suite passes on Windows yet"):

1. `apps/mobile/src/features/threads/checkout-new-task-branch.test.ts` (2):
   git `core.autocrlf=true` yields `feature\r\n` vs expected `feature\n`.
2. `apps/server/src/provider/Layers/ProviderRegistry.test.ts`
   (`checkClaudeProviderStatus`, 12): mock spawn sees an extra `--version`
   probe from the `.cmd` shim resolution.
3. `apps/server/src/provider/providerMaintenance.test.ts` (6): npm/pnpm/
   Homebrew path-ownership lookups resolve differently on Windows.
4. `apps/server/src/project/AgentSessionScanner.test.ts` (1): two case-variant
   identities collapse on a case-insensitive NTFS filesystem.

Plus parallel-run flakes in scripts/web/desktop under `vp run -r` that pass
when run individually.

## Migration map

Complete table in `docs/internals/migration-map.md`. Summary:

| Classification                  | Capabilities                                                                                                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use T3 unchanged                | Provider discovery; dynamic model discovery; model selection; session lifecycle; durable events/commands; restart recovery; permission handling; projects; Git inspection; diffs; checkpoints; desktop packaging; security/local data |
| Extend T3                       | Model selection pinning (`ResolvedExecutionTarget`); plan approval gate (hard, via product domain); parallel fan-out (leases + N threads); stale-result detection (compare `diffHash`)                                                |
| Rewrite against T3 abstractions | Trusted checks; review/merge-readiness state; human acceptance                                                                                                                                                                        |
| Port existing behavior          | Controller (validated structured plan); one-writer lease registry                                                                                                                                                                     |
| Retire as duplicated            | Provider adapters (codex/claude/opencode); session identity store; conductor run store (T3 event log + receipts replace it); cockpit shell                                                                                            |
| Defer                           | Mobile product changes; Grok/Cursor/Antigravity specifics; T3 Connect; marketing site                                                                                                                                                 |

## Implemented vertical slice

### Durable product store + HTTP surface (2026-09-10/11)

`packages/product-store` persists plans, approvals, check definitions,
evidence, human acceptances, canonical-path worktree leases, and dispatch
records in the host SQLite (private `review_migrations` table). Dispatch
validates the stored approved plan, holds a durable writer lease, pins the
exact provider/model, and records the dispatch; replay and duplicate-command
behavior are proven. The store is composed into `apps/server` and exposed as
`ProductHttpApi` (`packages/product-store/src/http.ts`, 13 endpoints under
`/api/product/*`, gated by `EnvironmentAuthenticatedAuth` + the orchestration
scopes), with handlers in `apps/server/src/product/http.ts` and an end-to-end
HTTP integration test (`integration/productHttp.integration.test.ts`). The
product branch in `makeRoutesLayer` self-contains its `SqlClient` via
`PersistenceLayerLive` so the running server's requirement surface is
unchanged. See `sessions/2026-09-11-product-http-surface.md` in the context
record.

`apps/server/integration/verticalSlice.integration.test.ts` runs the full
loop against T3's real orchestration engine, SQLite event store, reactors,
checkpointing, and Git, with a scripted in-process provider.

| Stage                  | Implementation                                                                                                                  | Evidence                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| User request           | composer objective → `planFromRequest`                                                                                          | `objective: "add a small feature"`                                                                   |
| Structured plan        | `StructuredPlan` (step, roles, target, permissions)                                                                             | plan produced, structural validation clean                                                           |
| Exact model resolution | alias `terra` → `codex` / `gpt-5-codex`                                                                                         | `plan.steps[0].target.providerModelId === "gpt-5-codex"`                                             |
| Approval required      | `validatePlan` reports `unapproved` before approval; `approve` after                                                            | asserted both directions                                                                             |
| T3 provider session    | `thread.create` + `thread.turn.start` with pinned `ModelSelection {instanceId:"codex", model:"gpt-5-codex"}` on the real engine | turn completes; `thread.session.status === "ready"`, `thread.modelSelection.model === "gpt-5-codex"` |
| Isolated worktree      | one-writer lease on the worktree; second writer and reader refused                                                              | asserted                                                                                             |
| Implementation         | scripted turn (protocol simulation); change written to worktree                                                                 | `git diff --name-only HEAD` → `README.md`                                                            |
| Git verification       | checkpoint refs 0/1 exist; fingerprint over changed files                                                                       | SHA-256 64-hex fingerprint                                                                           |
| Trusted checks         | `git status`-style host check bound to fingerprint                                                                              | passed/current; `stale` when fingerprint changes; `missing` when absent                              |
| Review                 | `ReviewFinding` preserved on evidence                                                                                           | asserted                                                                                             |
| Human acceptance       | `HumanAcceptance` distinct from completion                                                                                      | asserted; completion ≠ acceptance                                                                    |
| Restart/lease release  | lease released after terminal state                                                                                             | asserted                                                                                             |

Result: unit test / protocol simulation / local integration. It also passes
inside the full server suite.

Real provider evidence:

- A real authenticated Codex run succeeded via the CLI: `codex exec --model
  gpt-5.4-mini "Reply with exactly: ok"` → reply `ok`, 9,306 tokens, session
  `01a07d21-5787-7cf3-a932-e36387042a80`.
- A real Codex run through T3's orchestration is blocked by the `codex
  app-server` config parser: `~/.codex/config.toml:8:16: unknown variant
  'default'` (reproduced by T3's own provider probe). Fixing it requires
  editing the operator's config, which is forbidden. Recorded as an
  environment failure.

## Model resolution

- Requested: display alias `terra` (no provider named).
- Discovered: catalogue entry `codex` / `gpt-5-codex` (`name: "GPT-5 Codex"`,
  aliases `["terra"]`, available).
- Resolved: provider instance `codex`, driver `codex`, exact model id
  `gpt-5-codex`, displayed name `GPT-5 Codex`.
- Approval evidence: the plan preview carries the resolved target before
  approval; the approved plan's serialized target is immutable; a catalogue
  change after approval does not mutate it (asserted in
  `resolution.test.ts`).
- Unknown/ambiguous/unavailable/collision cases all block with typed errors;
  no silent substitution (tested: future model `astra-9-super` → unknown,
  `luna` → ambiguous, `claude-opus-4-5` → unavailable, `terra` across two
  codex instances → provider-collision).

## Git and verification evidence

- Worktree: `harness.workspaceDir` (real git repo); one-writer lease held
  during execution and released after the terminal state.
- Base: checkpoint ref `refs/.../turn/0`; current: `turn/1` + working tree.
- Changes: `git diff --name-only HEAD` → `README.md` (modified); patch hash
  per file via `git diff HEAD -- <path>`.
- Diff fingerprint: SHA-256 over {baseRef, currentRef, ordered files}.
- Trusted checks: `git status`-style check bound to the fingerprint →
  `passed`/current; `stale` after a diff change; `missing` when absent.
- Review state: `ReviewFinding` preserved on the evidence record; evidence
  stale when the current fingerprint differs.
- Human acceptance state: separate record (`accepted: true`, `decidedBy:
  operator`); distinct from turn completion.

## Test-integrity declaration

- No existing T3 test, script, assertion, timeout, worker setting, or
  acceptance criterion was changed, deleted, skipped, or weakened.
- T3's test discovery was not reduced; the new product package and the new
  integration test are additive and run under the existing tooling.
- No test-only production success paths were added. The only production code
  added is `packages/product-domain` (a new workspace package) and a
  `devDependency` edge from `apps/server` to it.
- Failures are not hidden: parallel-run flakes in scripts/web/desktop were
  re-run individually and reported; Windows environment failures are
  documented with mechanisms; the real Codex-through-T3 run is recorded as
  blocked, not as complete.
- No hardcoded model answers: provider/model names appear only as catalogue
  test data (`terra`, `fable`, etc.), never in orchestration logic.

## Changed components (grouped by responsibility)

- **Domain layer** (`packages/product-domain`, new): AgentProfile, model
  selection + discovery catalogue shape, dynamic resolution (alias → exact
  id, no silent substitution), ResolvedExecutionTarget, StructuredPlan, plan
  lifecycle (approve/reject/revise, immutable after approval), plan
  validation (unknown profile, cycles, two-writers, missing capability,
  unapproved gate), diff fingerprint + staleness, trusted checks (config +
  results, five states, fingerprint binding), verification evidence, human
  acceptance, worktree leases (canonical-path keyed, heartbeat, restart-safe
  serialization), and a minimal general-purpose controller.
- **Server integration** (`apps/server/integration/verticalSlice.integration
  .test.ts`, new): the first vertical slice against the real engine.
- **Docs**: THIRD_PARTY_NOTICES.md, docs/internals/fork-foundation.md,
  docs/internals/migration-map.md, README rebrand banner.
- **Attribution**: LICENSE untouched.

## Upstream maintenance impact

Likely merge-conflict areas on future `upstream` merges:

- `apps/server/integration/` — T3 adds engine integration tests here; our
  vertical slice file is additive and merges cleanly, but the harness
  interface (`OrchestrationEngineHarness.integration.ts`) may change.
- `apps/server/package.json` — dependency lists churn upstream.
- `pnpm-workspace.yaml` / `pnpm-lock.yaml` — both sides mutate; merge conflicts
  are mechanical.
- `packages/contracts/` — our domain imports T3 contracts by type; if T3
  renames `ModelSelection`/`ServerProvider`, the domain adapters move.

How to keep the fork thin: keep all differentiation in `packages/product-domain`
and additive server integration tests; do not edit T3's decider/projectors;
merge upstream via `git merge upstream/main` (never rebase the differentiated
commits); prefer type-only imports from `@t3tools/contracts`.

## Deferred work (intentionally not migrated)

- Web UI: command composer, plan preview, approval/revision actions, run
  timeline, Verify view, accept/reject surfaces built on T3's components.
- Automatic trusted-check execution on run completion.
- Real Codex session through T3 orchestration (blocked by the operator's
  `~/.codex/config.toml`; unblocking requires an owner decision).
- Framework builder; reviewer-advice routing into the run's review phase.
- Mobile product changes; Grok/Cursor/Antigravity specifics; T3 Connect;
  marketing-site rebrand; npm publication.

## Recommendation

**ADOPT WITH CONDITIONS.**

Evidence for adoption:

- T3 provides, with no porting, the durable substrate the product needs:
  provider adapters, model discovery with aliases, sessions, event log +
  decider + projectors + reactors, restart recovery, permissions, projects,
  worktrees, Git, diffs, checkpoints, desktop packaging, and environment auth.
  The product's differentiated machinery (controller, exact pinning, leases,
  fingerprint staleness, trusted checks, human acceptance) fits cleanly as an
  additive domain package, proven end-to-end against the real engine.
- The migration map shows most existing Review Workspace orchestration work is
  retired as duplicated, so the fork stays thin.

Conditions:

1. The product must keep the fork thin (new `@review-workspace-next/*`
   packages; no edits to T3's decider/projectors).
2. The real-provider criterion is not yet met through T3's orchestration: the
   machine's `~/.codex/config.toml` blocks `codex app-server`. Re-run the
   vertical slice with a real provider after the config is fixed (an owner
   decision).
3. The full web vertical slice (composer → plan preview → approval → Verify
   view) is deferred; the server-side loop is proven but the UI slice is not.
4. Upstream Windows test gaps must be tracked separately; they are not
   migration-caused.

## Evidence artifacts

- `docs/internals/fork-foundation.md` — baseline, remotes, sync, evidence.
- `docs/internals/migration-map.md` — full use/extend/port/rewrite/retire/defer
  table.
- `packages/product-domain/src/*.test.ts` — 55 behavioral tests.
- `apps/server/integration/verticalSlice.integration.test.ts` — the slice.
- Backup bundle `C:\Users\madha\projects\backups\review-workspace-20260907.bundle`
  (verified).
