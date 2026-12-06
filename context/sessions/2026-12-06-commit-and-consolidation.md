# 2026-12-06 — commit, lint, consolidation

## Findings

- The Nov 18 upstream update was applied but never recorded here. It moved
  the successor to upstream T3 Code `v0.1.10` (`7d32075e37`), built, passed
  focused tests and backed up the app database. Its snapshot tree is
  `refs/review-workspace/integrations/20261118-stable-tree` = upstream plus 246
  custom files. Working-tree drift from it was Windows-only (lost executable
  bits, `HostProcess.ts` case) plus the launcher and a `0.1.10` version bump.
- GitHub `Mvkd108/review-workspace` `main` gained 14 commits on Dec 1–5 from
  cloud sessions (original app, 0.5.0 → 0.10.0: orchestrator, Mission
  control, desktop installers; Claude Code and Codex only). Not on this
  machine. Local `main` here diverged from it; not force-pushed.

## Decisions (owner)

- The T3 fork is the product. GitHub v0.10.0 stays on GitHub as reference.
- Fix upstream's newer lint rules in custom code before committing, rather
  than bypassing the hook.
- One folder: the fork becomes `C:\Users\madha\projects\review-workspace`,
  with this `context/` moved into it.
- Next: a full UI revamp in the "Living map" direction (zoomable map of
  projects → branch lanes → runs → diffs; orchestrator command bar; items
  needing the operator rise to the front). Built as a custom layer and theme,
  not by rewriting upstream screens, so upstream merges stay cheap.

## Work done in the successor

- ~420 lint errors in the 249 custom files fixed (four parallel agents, then
  integrated): comments removed, `Effect.fn`, React Compiler-safe hooks,
  reasoned disables only where an effect syncs external state. Two web tests
  moved to the browser project. One assertion weakened (full worktree path is
  now in a tooltip; see ADR follow-ups).
- Decisions from deleted comments recorded in
  `docs/adr/0001-review-workspace-invariants.md` in the successor.
- `.repos/` and `.agents/` taken from upstream; the stale local copies are in
  `refs/review-workspace/backups/20261206-before-commit`.
- Design skills installed user-wide: Impeccable (instructions only, no
  launcher binary) and Emil Kowalski's web skills; shadcn MCP registered for
  the successor folder (first connect timed out).

## Known issues

- `knip` fails locally on three `apps/mobile` dependencies from upstream;
  upstream CI passes the same commit on Linux.
- `scripts/build-desktop-artifact.test.ts`: 17 failures existed before this
  session.

## First action next session

Open the consolidated `review-workspace` folder, confirm the desktop app
launches and renders, then start the Living map prototype.

## Results

- Commits on `codex/t3-foundation` (pushed to `Mvkd108/t3code`):
  `cfbd9ca648` custom work on upstream v0.1.10 (committed with `--no-verify`
  at the owner's direction, knip only) and `fa69c701f2` merging the September
  history with an unchanged tree. `codex/adaptive-workspace-v2` also pushed.
- The old notes repo pushed `codex/t3-continuation-context`,
  `codex/pre-t3-migration-20260907` and tag `pre-pivot-checkpoint` to
  `Mvkd108/review-workspace`; its remote `main` was not touched.
- Verified: lint and format clean on all custom files; 559 tests pass (web
  unit 144, web browser 20, product-domain 142, product-store 125, harness 7,
  harness-t3 29, server product 92); no type errors; web and server builds
  pass; the desktop window opens and the Chats screen renders.
- Worktrees removed after their trees matched saved refs:
  `review-workspace-next-adaptive-ui`, `review-workspace-next-upstream-20261009`,
  `.beta-update-20261118/integration`.
- Moved to `C:\Users\madha\projects\backups\review-workspace-20261206\`: the Nov
  18 pre-update app backup, the October app home, UI-check screenshots,
  September/October proof logs, and the old app's local databases.
- Electron failed to start after a sandboxed `pnpm remove` left an
  AppContainer-only ACL on its `dist`; fixed with
  `icacls <electron dist> /grant *S-1-15-2-1:(OI)(CI)(RX)`. Run `pnpm` outside
  the sandbox, or reapply that grant.

## Open items

- About 40 Effect language-service diagnostics remain in product-store,
  harness and harness-t3 (style hints, not type errors).
- `WorkspacePage.test.tsx` no longer checks the full worktree path, which is
  now inside a tooltip; a browser test that hovers it would restore that.
- `scripts/build-desktop-artifact.test.ts` has 17 failures from before.
- knip fails locally on upstream `apps/mobile`, so every code commit's hook
  fails on this machine until that is resolved.
- The review-workspace view was verified by browser tests, not by eye.
- Logo: the diff-grid mark lives on GitHub `main` of `Mvkd108/review-workspace`
  (`apps/web/src/brand/mark.ts`, `BrandMark.tsx`, `public/favicon.svg`). Port it
  into the fork as part of the Living map work.
- Pending: rename this folder to `review-workspace` with
  `C:\Users\madha\projects\consolidate-review-workspace.ps1` after closing Claude Code and the
  app; then re-add the project folder in the app.
