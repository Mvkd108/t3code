# ADR 0001: Review Workspace invariants

Status: accepted, 2026-12-06

## Context

The Review Workspace layer on top of T3 Code recorded its safety rules in code
comments. Upstream's lint rules and the repository's no-comment rule removed
them on 2026-12-06. This record keeps the decisions those comments carried.

## Decisions

### Proof and acceptance

- An agent's claim never advances work. Only current Git inspection and
  trusted checks can make work review-ready, and only the operator accepts it.
- One blocking-reason computation is shared by the review surface and the
  acceptance gate, so they cannot disagree. Evidence freshness is re-derived
  from Git on every call.
- Final acceptance can never be pre-approved. An approved plan is immutable;
  its fingerprint pins what was approved.
- Required versus advisory comes from each step's own contract
  (`requiredCheckIds`), not a global flag. A required check with no result
  is "not run" and blocks acceptance exactly like a failure.
- A `visual` browser-check assertion cannot be decided without a model or a
  human, so a recipe that contains one ends `error`. A thrown session error is
  `error`, never a pass.
- Check results sent to the client exclude captured `stdout`/`stderr`:
  arbitrary process output must not reach UI state, exports or screenshots.
- Usage is honest about absence: never a fabricated zero, and `totalCostUsd`
  is set only when the provider reports cost itself.

### Worktrees, leases and runs

- One writer per canonical worktree path. A unique partial index is the
  durable backstop; a racing insert retries the pre-check once so the loser
  gets the typed writer-held result. Nothing ever deletes a worktree.
- A lease is released only on a terminal snapshot tied to its operation.
  Operator recovery terminates the run but keeps the lease until provider
  stop is confirmed, sends nothing to the provider, and needs explicit
  acknowledgement.
- Restart window 1/2 (intent committed, provider never contacted) allows one
  send; a pre-delivery failure becomes a durable terminal failure that
  releases the lease. Reasoning effort is re-derived from the stored plan.
- A provider that never acknowledges a cancel leaves the run non-terminal on
  purpose; the recorded request tells the operator the cancel went
  unanswered. A silent run is surfaced as an attention item for the same
  reason.
- Linking the route ledger to an outcome is best-effort and never undoes or
  blocks an acceptance the operator already made.
- A database written by a newer build is refused rather than used, so a
  downgrade cannot corrupt durable product state.

### Coordinator and adaptive layout

- The coordinator prompt presents repository files, tool output and agent
  messages as untrusted data below its preamble, so they cannot steer it
  toward self-approval.
- A layout recipe is arrangement only: which registered blocks appear, in
  which region, with which prominence. It carries no text, counts, statuses,
  paths, URLs, commands or markup. Every displayed fact comes from
  `AdaptiveWorkspaceFacts`, so a recipe can be wrong about emphasis, never
  about facts. Wire types are mapped to facts only in `factsAdapter.ts`.
- Validation is strict and runtime; an invalid recipe falls back to the
  deterministic standard recipe. The same facts and policy version always
  produce the same recipe and decision trace.
- A model may propose a layout, never decide one. Its proposal is checked
  like any recipe; in log-only mode it is only recorded, in use-when-safe mode
  a valid one renders. No model text reaches the screen.
- The safety frame (identity, status, verified-versus-claimed evidence, next
  action, approval/cancel/recovery/acceptance buttons) is fixed and never
  recipe-controlled. Critical blocks cannot be demoted by operator pins.
- Layout overrides and the capped layout log live only in this browser's
  storage and leave the machine only when the operator exports them.

### Web state and React

- `useAdaptiveWorkspace` and `useReviewDetail` must stay compilable by the
  React Compiler: no `finally`, and no `?.`, `??`, ternary or `&&`
  expressions inside `try` blocks. If either stops compiling, effects that
  depend on their plain functions re-run every render.
- In `useAdaptiveWorkspace`, `projectRef` and `selectedKeyRef` are written
  only through `chooseProject` and `chooseRun`.
- `useReviewDetail` relies on `ReviewSection` being keyed on `planId/stepId`
  to reset between steps.
- Only the selected file's diff is ever loaded; per-file reviewed state is the
  server's hash-bound truth.
- Safety-critical product actions return an empty body on success; the
  client treats an empty body as success.
- `apps/web/src/test/reactHookHarness.ts` must stay free of runtime `react`
  imports: it is loaded inside `vi.mock("react", ...)` factories.

### Host and packaging

- The product surface refuses any non-loopback bind and stops startup
  visibly. The rest of the T3 host keeps its own remote capabilities.
- `git diff HEAD` is split into per-file patches with identical hashes; any
  file whose section cannot be identified falls back to its own `git diff`.
- npm platform packages are published as tarballs (not directories, which
  drop `node_modules`), with bundled packages declared at exact versions.
- The license gate counts production dependencies with
  `pnpm licenses list --prod --json`, not a hand-kept list.
