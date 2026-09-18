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

- **codex**: `error` out of the box on this machine, and `ready` with 5
  available models when launched with
  `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast"`.

  **There is no T3↔codex protocol mismatch.** An earlier revision of this
  document recorded one; it was a misdiagnosis and is withdrawn. Probing the
  installed `codex app-server` with the exact params the product builds returns
  a valid reply that decodes into the metadata the session runtime keeps
  (regression coverage: `CodexSessionRuntime.test.ts`, "codex thread/start
  contract").

  The real cause is this machine's `~/.codex/config.toml:8`, which sets
  `service_tier = "default"` — invalid for codex-cli 0.125.0, which expects
  `fast` or `flex`. The app-server emits a `configWarning` at initialize and
  then refuses **every** thread operation with
  `-32600 failed to load configuration`. The product now reports that verbatim,
  including the file position and that no model was contacted.

  Two ways to fix it, in order of preference: correct the one line in
  `~/.codex/config.toml`, or set the launch-args override above per launch.

- **claudeAgent**: `ready` with models (fable-5-1 default, opus-5, …). Live
  turns work through the product path: a dispatch reaches the provider
  (`session-created`, `message-accepted`, `activity`) before the account's usage
  limit stops the turn. The limit surfaces as a `warning` event carrying the
  provider's own message and the run becomes a durable terminal `failed` — it is
  never stranded in `dispatching`, and a duplicate start is refused with
  `already-dispatched`.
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
- 6 creates the versioned framework tables.
- 7–8 add the coordinator session id and pending request ids.
- 9 creates `review_archived_worktrees` (a read-and-restore flag; archiving
  never touches the worktree on disk).
- 10 creates `review_reviewed_files`, the per-file reviewed markers bound to the
  patch hash the reviewer actually saw.

A database written by an older host is upgraded in place; a database written by
a **newer** build is refused rather than guessed at, naming the migration ids it
does not recognise. That refusal did not exist before it was added and tested;
until then an older build would silently operate on a schema it did not
understand. Regression coverage: `migrations.test.ts` applies every migration in
order on a fresh file, re-opens the same file and asserts every durable record
survives (including the migration-10 reviewed markers), and asserts a newer
unknown schema is refused.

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

## Measured performance

Reference machine, warm, real repositories (committed as benchmarks so they keep
being checked):

| Scenario                                        | Time                |
| ----------------------------------------------- | ------------------- |
| `projectOverview`, 21 worktrees + 20 work units | ~2.9 s (budget 5 s) |
| `verifyRun`, 500-file change set                | ~1.0 s              |
| `reviewDetail`, 500-file change set             | ~1.1 s              |
| One `perFileDiff`                               | ~0.1 s              |

Overview cost is dominated by spawning git per worktree, and the workspace
re-polls it every few seconds, so both hot paths batch and parallelise their git
work. Only the selected file's diff is ever fetched, and the review payload
never carries file contents.

## Known limitations

- Codex live turns are blocked by the upstream T3↔codex `thread/start` schema
  mismatch (recorded above); the fix belongs in the vendored
  `effect-codex-app-server` bindings, not the product.
- The Claude account's session limit can block live turns (resets 21:10
  Asia/Kolkata); the product path itself is proven up to the provider.
- `/workspace` renders the adaptive workspace and the full review surface
  (summary, merge readiness with concrete reasons, changed files with
  working-tree status and filtering, one-file-at-a-time diff with an explicit
  full-diff view, checks, findings, activity, acceptance history). Still not
  integrated: provider settings, the framework builder, and deeper offline and
  recovery states. The route **does** have a `beforeLoad` guard that redirects
  to `/pair` when unauthenticated (an earlier revision said it did not), and its
  data calls are refused unauthenticated regardless.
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
- [ ] Loopback-only verified (no LAN/remote listener). The product surface now
      refuses to start on a non-loopback host and names the configured host, so
      this is enforced rather than only inspected.
- [ ] Every product endpoint carries the authenticated-environment middleware
      (`httpAuth.test.ts` walks the declared API rather than sampling routes).
- [ ] Performance budgets hold: `projectOverview` over ~20 worktrees and work
      units under 5 s, and a 500-file change set verifies without minutes of
      git work (`projectReviewScale.test.ts`, `verificationScale.test.ts`).
- [ ] Exported framework/config JSON contains no credentials or session tokens.
- [ ] `git diff --check` clean; no secrets committed.
