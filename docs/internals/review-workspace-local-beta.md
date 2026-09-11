# Review Workspace local beta — startup, operations, and packaging

This document is the repeatable local-beta path for **Review Workspace Next**,
the T3 Code fork that adds the durable product loop (plans, approvals, runs,
verification, acceptance) to the T3 host. Everything here was exercised on the
reference machine (Windows 11, loopback-only).

## What the product is

A project-centred coding-agent workspace. Drive is a model-driven coordinator
that turns a natural-language objective into an approval-gated typed plan; a
durable scheduler runs the approved pipeline (fan-out, dependency ordering,
restart-safe dispatch); Verify records Git evidence and trusted checks and
gates human acceptance. The provider-neutral harness boundary isolates the
product from T3; T3 is one implementation of that harness.

## Prerequisites

- Node.js `^24.13.1` and pnpm `11.10.0` (matching the monorepo `engines`).
- Git on `PATH` (verification and evidence are real `git` calls).
- `pnpm install --frozen-lockfile` at the repository root.
- At least one authenticated provider CLI for live turns:
  - **Codex** (`codex-cli 0.125.0`). Note: this machine's
    `~/.codex/config.toml` contains an invalid `service_tier = "default"` and
    `codex app-server` refuses it; the workaround is per-launch launch args
    (see below). Do not edit the operator-wide config.
  - **Claude Code** (`2.1.263`), authenticated (`claude --version` works).
  - **OpenCode** (`1.18.29`); the T3 provider must be enabled in T3 settings.

## Provider authentication diagnostics

`GET /api/product/providers` (authenticated) returns the live catalogue with a
per-provider `status` (`ready` / `error` / `disabled` / `unknown`), `auth`,
and the discovered model list. This is the first diagnostic to run.

Known statuses on the reference machine:

- **codex**: `ready` with 5 available models when launched with
  `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast"`. Live turns are
  currently blocked by an upstream T3↔codex protocol mismatch: T3's vendored
  `effect-codex-app-server` bindings expect `["thread"]["sessionId"]` in the
  `thread/start` response and codex-cli 0.125.0 does not provide it (server
  trace: `CodexAppServerRequestError: Invalid payload for method 'thread/start'`).
  The product surfaces this as `harness-failed`; it is not a product defect.
- **claudeAgent**: `ready` with models (sonnet-5 default, opus-5, fable-5-1,
  haiku-4-5, …). Live turns work through the product path but the operator's
  account enforces a session limit (resets daily at 21:10 Asia/Kolkata); the
  coordinator replies with the provider's own limit message.
- **opencode / cursor / grok / antigravity**: disabled in T3 settings on this
  machine.

## Data-directory behaviour

The T3 server's `--base-dir` is the data directory (equivalent to
`T3CODE_HOME`). Runtime state lives under `<base-dir>/userdata`; the product
store is the host's SQLite database (`state.sqlite`) with additive `review_*`
tables and its own private `review_migrations` table. A fresh `--base-dir` is a
clean environment; reusing one resumes prior conversations, plans, runs,
evidence, and acceptances.

## Database migration coverage

The product store runs its own ordered migrations on startup
(`runProductStoreMigrations`), recorded in `review_migrations` so they never
collide with the host's `effect_sql_migrations`. Migrations are additive:

- 1–3 create the review store, run, and coordinator tables.
- 4 adds `review_plans.objective` (backfilled from `plan_json`).
- 5 adds the plan pipeline state columns (`pipeline_state`,
  `pipeline_started_at`, `pipeline_terminal_at`).

A database written by an older host is upgraded in place; a database newer than
the host is refused rather than guessed at. Regression coverage: store tests
run migrations on a fresh SQLite file and across a fresh store instance over
the same file.

## Startup

```powershell
# From the repository root (Windows):
$env:T3CODE_CODEX_LAUNCH_ARGS = "--config service_tier=fast"   # only for Codex
node apps/server/src/bin.ts serve --base-dir <data-dir> --no-browser --port 4317
```

The `serve` command runs headless and prints a pairing URL + one-time token.
The server binds loopback only; LAN/remote access stays refused.

To exercise the authenticated product surface from a script, exchange the
startup token for a bearer session:

```powershell
# subject_token = the printed one-time token
$body = "grant_type=urn:ietf:params:oauth:grant-type:token-exchange" +
        "&subject_token=<TOKEN>" +
        "&subject_token_type=urn:t3:params:oauth:token-type:environment-bootstrap" +
        "&requested_token_type=urn:ietf:params:oauth:token-type:access_token" +
        "&scope=orchestration%3Aread%20orchestration%3Aoperate"
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4317/oauth/token `
  -ContentType application/x-www-form-urlencoded -Body $body
```

Use the returned `access_token` as `Authorization: Bearer <token>` on
`/api/product/*`. Register a project with
`node apps/server/src/bin.ts project add <path> --base-dir <data-dir>`.

## Shutdown

Stop the server process you started (the PID captured at spawn, or
`schtasks /end /tn <task>` when launched via the Task Scheduler). Stopping
during a run is safe: dispatch intent is durable and restart reconciliation
never duplicates a step.

## Restart

Restart with the same `--base-dir`. Sessions survive (bearer tokens minted
before the restart remain valid), in-flight runs are reconciled by the
`RunEventConsumer`, and the `PipelineScheduler` daemon resumes the approved
pipeline. `GET /api/product/runs/reconcile` and
`GET /api/product/plans/:planId/pipeline` show the recovered state.

## Recovery instructions

- A run in `needs-recovery-decision` means delivery could not be proven; the
  product never guesses that resending is safe. Inspect the provider session
  and decide (or cancel) explicitly.
- A failed or cancelled dependency blocks downstream dispatch; fix the
  dependency and re-start the pipeline (`POST /api/product/plans/:planId/start`).
- After a correction run changes the worktree, previous Git/check evidence is
  stale; re-run verify before acceptance.
- `_tag: None` from `GET /api/product/plans/:planId/pipeline` means the plan
  does not exist; `product_not_found` / `product_conflict` are the typed
  product errors for missing/conflicting resources.

## Known limitations

- Codex live turns are blocked by the upstream T3↔codex `thread/start` schema
  mismatch (recorded above); the fix belongs in the vendored
  `effect-codex-app-server` bindings, not the product.
- The Claude account's session limit can block live turns (resets 21:10
  Asia/Kolkata); the product path itself is proven up to the provider.
- `/workspace` is a functional prototype: provider settings, framework builder,
  deeper offline/recovery states, per-question UI rendering, and the original
  review workspace's project rail / worktree / diff / checks surfaces are not
  yet fully integrated. The route has no `beforeLoad` auth redirect (its data
  calls are all refused unauthenticated).
- Question answering supports per-question ids end to end; the UI currently
  answers one question at a time.
- `stalled` cannot distinguish an interrupted agent from a long tool call
  (three-minute threshold).

## License and attribution

**Review Workspace Next** is a fork of **T3 Code** (Copyright 2026 T3 Tools
Inc., MIT). The MIT license text is preserved in `LICENSE`; the fork
attribution is in `THIRD_PARTY_NOTICES.md`. The product packages
(`@review-workspace-next/*`) are additive and never remove or relicense the
upstream harness. No upstream license notice was removed.

## Release checklist

- [ ] `pnpm --filter @review-workspace-next/{harness,harness-t3,product-domain,product-store} typecheck` and `test` pass.
- [ ] `pnpm --filter t3 typecheck` passes and the focused server integration
      suite passes (`--no-file-parallelism`).
- [ ] `pnpm --filter @t3tools/web test` passes.
- [ ] A live provider turn completes the full product path (coordinator plan →
      fingerprint approval → scheduler dispatch → background events → Git
      evidence → stored trusted check → human acceptance) and the exact
      provider/model is recorded.
- [ ] Restart during a run neither loses nor repeats a step.
- [ ] Loopback-only verified (no LAN/remote listener).
- [ ] Exported framework/config JSON contains no credentials or session tokens.
- [ ] `git diff --check` clean; no secrets committed.
