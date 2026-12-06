# Fork foundation

This document records how the Review Workspace Next fork of T3 Code is
configured, what upstream baseline it pins, and how to keep it in sync.

## Remotes

- `origin` → `https://github.com/Mvkd108/t3code.git` (the authenticated fork,
  created via `gh repo fork pingdotgg/t3code --clone=false`).
- `upstream` → `https://github.com/pingdotgg/t3code.git` (the official
  repository).

Nothing proprietary or differentiated has been pushed to either remote.

## Upstream baseline

- Branch: `codex/t3-foundation`
- Upstream commit: `8b2838e0e8a73d3fa6476940445c372e47b99db4`
- Upstream ref: `refs/heads/main` of `pingdotgg/t3code`
- Commit subject: `feat(web): group onboarding project import by repository (#10493)`
- Fork `origin/main` matched upstream at the same commit when this branch was
  created (`git checkout -b codex/t3-foundation upstream/main`).

## October 9 upstream update

The update integrates upstream `784b5625f9e228cca8dd67e6e24e402325672544`
(`refactor(provider-core): MCP provider sessions live in a McpProviderSessions service (#17446)`).
The original fork baseline above remains the provenance boundary.

## License and attribution

- `LICENSE` is the unmodified T3 Code MIT license, Copyright (c) 2026 T3 Tools
  Inc. It is preserved verbatim.
- `THIRD_PARTY_NOTICES.md` documents that this product is a fork of T3 Code,
  reproduces the MIT license text, and states the internal prototype brand
  ("Review Workspace Next") so T3 Code's identity is not presented as ours.

## Upstream-sync procedure

Keep the fork thin: all differentiated work lives in the `codex/t3-foundation`
branch (and downstream feature branches). Never rewrite the upstream baseline
by rebasing committed differentiation onto upstream; use merge or cherry-pick
for specific fixes.

To sync from upstream:

```sh
git fetch upstream
# Inspect what moved.
git log --oneline upstream/main..origin/main  # diverged local work, if any
# Merge the new baseline into the foundation branch.
git checkout codex/t3-foundation
git merge upstream/main
```

Conflict-prone areas (see the migration map and the upstream maintenance
impact section of the migration report):

- `apps/server/src/provider/` — provider adapters and registry.
- `packages/contracts/` — RPC, settings, and orchestration schemas.
- `apps/server/src/orchestration/` — decider, projector, reactors.
- `apps/web/src/` — client surfaces shared with the command center.

Prefer additive extensions in new packages/modules over editing upstream
modules, so merges stay clean.

## Baseline verification (2026-09-07)

Environment: Windows 11, Node 24.20.0 (vite-plus managed), pnpm 11.10.0,
vite-plus `vp` 0.3.0.

| Check                                   | Command                                              | Result                                                       |
| --------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| Install                                 | `vp i`                                               | OK (mobile install required a retry after a network timeout) |
| Typecheck                               | `vp run -r --concurrency-limit 2 typecheck`          | PASS (exit 0, 15 packages)                                   |
| Lint                                    | `vp lint`                                            | PASS (exit 0, 612 warnings / 0 errors)                       |
| Packages + desktop + web tests          | `vp run --filter t3 test` etc.                       | see below                                                    |
| Web build                               | `vp run --filter @t3tools/web build`                 | PASS (exit 0)                                                |
| Desktop build                           | `vp run build:desktop` + `verify-preload-bundle.mjs` | PASS (exit 0)                                                |
| Desktop tests (after `ensure:electron`) | `vp run --filter @t3tools/desktop test`              | PASS (73 files / 818 tests)                                  |
| Local run                               | `vp run dev:server --home-dir <temp>`                | Server listening; pairing URL issued                         |
| Provider discovery                      | WS RPC probe against running server                  | Claude ready + authenticated with model catalogue            |

### Test results by package

- `@t3tools/web`: 338 files / 4207 tests — PASS.
- `@t3tools/desktop`: 73 passed + 1 skipped files / 818 passed + 11 skipped —
  PASS (after installing the Electron runtime).
- `@t3tools/scripts`: 19 files / 259 tests — PASS.
- `apps/server` (`t3`): 293 files (287 passed, 3 failed, 3 skipped) / 4202
  tests (4117 passed, 19 failed, 66 skipped).
- `apps/mobile`: 149 files / 1331 tests — 2 failed (CRLF).

### Recorded environment failures (not migration-caused)

These fail on Windows only and are consistent with upstream's own manual
Windows lane note (`.github/workflows/windows-tests.yml`: "nothing in the
suite passes on Windows yet"):

1. `apps/mobile/src/features/threads/checkout-new-task-branch.test.ts`
   (2 tests): expects `feature\n` but reads `feature\r\n`. The test's temp
   git repo inherits the machine-global `core.autocrlf=true`; the repo's
   `.gitattributes` (`eol=lf`) does not apply to temp repos. Linux CI (autocrlf
   unset) passes.
2. `apps/server/src/provider/Layers/ProviderRegistry.test.ts`
   (`checkClaudeProviderStatus`, 12 tests): mock spawn throws
   `Unexpected args: "--version"`; on Windows the provider probe resolves the
   CLI via `.cmd` shims and issues an extra `--version` probe the mock does not
   expect.
3. `apps/server/src/provider/providerMaintenance.test.ts` (6 tests): npm/pnpm/
   Homebrew package-path ownership resolution differs on Windows (npm shims
   under `C:\Users\...\AppData\Roaming\npm` vs. POSIX prefixes), so the mocked
   ownership lookups return `null`.
4. `apps/server/src/project/AgentSessionScanner.test.ts` (1 test): two
   case-variant session identities collapse on a case-insensitive NTFS
   filesystem; Linux/macOS (case-sensitive) pass.

Additionally, `vp run -r test` (parallel) reported one-off failures in
`@t3tools/scripts` and `@t3tools/web` that pass when run individually —
attributed to parallel resource contention on Windows; the final repeated
verification reruns these suites.

### Provider discovery evidence

Against a fresh server in an isolated `--home-dir`:

- **Claude**: `installed: true`, `status: "ready"`,
  `auth: { status: "authenticated", type: "Claude Pro",
  email: "madhavkrishnajps01@gmail.com" }`, version `2.1.263`, with a dynamic
  model catalogue (e.g. `claude-fable-5-1` alias `fable`, `claude-opus-5`
  alias `opus`, `claude-sonnet-5` alias `sonnet`) and slash commands.
- **Codex**: `installed: true`, `status: "error"` with the diagnostic
  `~/.codex/config.toml:8:16: unknown variant 'default', expected 'fast' or
  'flex'` — the same broken operator config already documented in the
  predecessor project. This is a real surfaced diagnostic, not a code failure.
- Cursor, Grok, OpenCode, Antigravity: `enabled: false`, `status: "disabled"`
  per T3 default settings.

No live user database was touched: the probe ran only against the isolated
temp `--home-dir`.

### Migration verification (2026-09-07, after product integration)

New product package `packages/product-domain` (`@review-workspace-next/
product-domain`):

- 55 tests across model resolution, plan lifecycle, plan validation,
  controller, diff fingerprints, trusted checks, worktree leases, human
  acceptance, and one complete fake-provider acceptance scenario — all pass
  (`vp run --filter @review-workspace-next/product-domain test`).
- Typecheck and lint clean.

First vertical slice (`apps/server/integration/verticalSlice.integration.test.ts`)
runs the full product loop against T3's real orchestration engine, SQLite
event store, checkpointing, and Git, with a scripted in-process provider:

- request → structured plan → exact model resolution (`terra` → `codex`
  `gpt-5-codex`) → approval required before dispatch → one-writer worktree
  lease (second writer and reader refused) → real engine turn with the pinned
  `ModelSelection` → completion via runtime receipts → Git-authoritative
  verification with a stable diff fingerprint → trusted check bound to the
  fingerprint (passed, and stale when the diff changes) → review findings →
  human acceptance recorded separately → lease release.
- Result: unit/protocol-simulation (local integration). Passes in isolation
  and inside the full server suite.

Real Codex evidence:

- The codex CLI v0.153.4 is authenticated and functional: a real
  `codex exec --model gpt-5.4-mini "Reply with exactly: ok"` completed with
  reply `ok` (9,306 tokens, session `01a07d21-5787-7cf3-a932-e36387042a80`).
- A real Codex session through T3's orchestration is still blocked by the
  `codex app-server` config parser: `~/.codex/config.toml:8:16: unknown
  variant 'default', expected 'fast' or 'flex'` (reproduced by T3's own
  provider probe). This is an environment condition; fixing it would mean
  editing the operator's config, which is forbidden. Recorded as an
  environment failure, not a code failure.

Repeated verification results (full suites re-run after integration):

- `vp run -r test` (13 tasks): the product-domain package passes; the only
  failures are the known Windows environment items (mobile CRLF x2) plus
  scripts/web/desktop parallel-contention flakes that pass individually.
- `vp run --filter t3 test`: 294 files — 18 failures, all the documented
  Windows environment failures (ProviderRegistry 12, providerMaintenance 6);
  the vertical slice passes inside the full suite.
- `vp run -r --concurrency-limit 2 typecheck`: PASS.
- `vp lint`: PASS (warnings only).
- Web build and desktop build: PASS.
