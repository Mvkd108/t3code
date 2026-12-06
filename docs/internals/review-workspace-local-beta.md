# Review Workspace local beta — startup, operations, and packaging

This document is the repeatable local-beta path for **Review Workspace Next**,
the T3 Code fork that adds the durable product loop (plans, approvals, runs,
verification, acceptance) to the T3 host. Recorded checks on the reference machine
(Windows 11, loopback-only) cover individual paths; the integrated launch and
distribution gates remain open.

## What the product is

A project-centred coding-agent review workspace on the existing T3 harness.
Git and current host-owned checks decide review readiness; only the operator
accepts a change. Existing approved plan execution remains bounded by the
stored plan, dependencies and worktree leases. This beta does not authorize
new general-purpose agent orchestration.

## Prerequisites and provider diagnostics

- Node.js `^24.13.1`, pnpm `11.10.0`, Git on `PATH`, and a frozen-lockfile install.
- At least one authenticated provider for live turns. Version output proves
  installation, not login, quota or model entitlement.
- The recorded Codex product-run proof used **codex-cli 0.153.4** and an entitled
  model (`gpt-5.5`). The installed 0.125.0 CLI disagrees with the vendored protocol;
  do not use the older installation to certify this beta.
- If the operator's Codex config sets an unsupported service tier, use the
  per-launch `T3CODE_CODEX_LAUNCH_ARGS="--config service_tier=fast"` override.
  Keep global configuration and authentication stores unchanged.
- Claude requires a separately installed SDK; follow [Claude setup](../user/providers-claude.md).
  Missing SDK setup makes Claude unavailable without preventing server startup.
- Enable OpenCode in provider settings and check its actual connection and auth.
  The September 30 read-only inventory found 1.18.31 with no listener at 41902;
  this is historical environment evidence, not a current readiness guarantee.

`GET /api/product/providers` requires authentication and reports the live
catalogue and diagnostics. A `ready` catalogue entry still needs a successful
live turn before release certification. Historical provider tests do not prove
current account entitlement.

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
collide with the host's `effect_sql_migrations`. Migrations preserve durable plans, events, worktree leases and decisions.
Review decisions and file markers are step-scoped; legacy file markers without
a step remain preserved but cannot certify a sibling. Run baselines preserve
committed changes. Physical worktree identity prevents aliases from acquiring
another writer. Conflicting legacy writer aliases fail closed instead of
silently releasing either lease.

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
- A failed or cancelled dependency blocks downstream dispatch. Preserve its
  run history and use a new approved plan for further work; restarting the
  original pipeline does not replace a terminal step or undo cancellation.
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

These historical server measurements do not establish browser startup or
rendering performance. The current integrated workspace still needs a measured
desktop/narrow-width pass and a 500-file rendering check.

## Known limitations

- The October 1 Codex proof used a private 0.153.4 installation and completed
  Direct through Git verification/human acceptance and both Manual-parity steps.
  It does not establish compatibility with the global 0.125.0 CLI or prove the
  real cancellation/restart/lost-acknowledgement matrix.
- User-installed Claude SDK and authenticated OpenCode acceptance remain open.
  Historical account limits and reset times are not current readiness evidence.
- `/workspace` renders the adaptive workspace and the full review surface
  (summary, merge readiness with concrete reasons, changed files with
  working-tree status and filtering, one-file-at-a-time diff with an explicit
  full-diff view, checks, findings, activity, acceptance history). Provider settings
  access, the framework builder, recipe setup and screenshot viewing are wired.
  The current authenticated workspace still needs integrated visual/keyboard
  validation, including failure/recovery and stale/current evidence states.
  The route has a `beforeLoad` guard that redirects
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
