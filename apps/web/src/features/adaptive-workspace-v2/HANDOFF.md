# Adaptive Workspace V2 — branch-local handoff

This file is the coordination handoff for the `codex/adaptive-workspace-v2`
branch (worktree `C:\Users\madha\projects\review-workspace-next-adaptive-ui`).
It is maintained after every coherent slice and is **branch-local**: shared
`context/` updates belong to the running launch agent.

The deliverable is a tested, committed, **integration-ready** adaptive
workspace module. The integration agent connects it to the application after
its current work completes; this feature is not wired into the router and does
not touch `WorkspacePage.tsx` or any server/product file.

## Ownership and safety boundary

- Do not edit outside `apps/web/src/features/adaptive-workspace-v2/**` and
  `docs/design/adaptive-workspace-v2.md`.
- Do not touch `C:\Users\madha\projects\review-workspace` (the original
  review-workspace mirror), the shared `context/` files, `productApi.ts`, the
  server, the harness, the product store, root package config, lockfiles,
  `.repos/`, `sources/`, or any registered worktree.
- Never push, merge, rebase, or delete this worktree.

## Facts and recipe contracts (layer 1)

- `facts.ts` — provider-neutral `AdaptiveWorkspaceFacts` (identity, plan
  approval + risks, pipeline, run, delivery certainty + recovery, questions,
  permissions, change with patch hashes + reviewed state, evidence
  current/stale, required/advisory checks, conflicts, findings, agent claims,
  acceptance + correction history, deterministic action availability). No
  import of `productApi.ts` wire types; derived helpers (`requiredNextAction`,
  `acceptanceAllowed`, `evidenceIsCurrent`, `hasBlockingFindings`) are the only
  places a surface verdict is computed.
- `recipeSchema.ts` — strict, runtime-validated, versioned recipe (version 1):
  registered block ids, bounded regions (`critical`/`primary`/`secondary`/
  `context`), bounded prominence (`featured`/`normal`/`compact`), templated
  reason-code enums, recipe/generator version, source fingerprint. Validator
  rejects unknown properties, unknown block ids, invalid shapes, duplicates,
  over-limit block counts, hidden fact-required blocks, and critical blocks
  placed in secondary/context. Invalid candidates fall back to
  `standardRecipe`.
- `policies.ts` — versioned policy object (`adaptive-policy-1`): change-size
  thresholds, featured-block limit, max block count, stale-evidence region.
- `generateRecipe.ts` — deterministic policy engine producing a recipe + an
  explainable decision trace. Same facts + policy → same recipe, guaranteed by
  a canonical facts fingerprint and a generator self-check that falls back to
  the standard recipe if the validator rejects its own output.

## Tests (slice 1)

- `recipeEngine.test.ts` — 26 tests: every fixture state produces a valid
  recipe, required blocks never disappear, critical blocks never demoted,
  determinism, strict validator rejections (unknown fields/kinds, arbitrary
  text, counts/statuses/actions, region/prominence bounds, duplicates, max
  count, unknown reason codes), shadow fallback, and standard mode.

## Known limitations

- Facts fixtures live only in `fixtures.ts`; the real mapping from the final
  product wire types is the documented, fail-closed `factsAdapter.ts` boundary
  (integration agent owns that step).
- No route, no `WorkspacePage` wiring, no persistence of measurement events —
  by design for this task.

## Exact integration steps (for the integration agent)

1. Implement `factsAdapter.ts` `toFacts` mapping the final product HTTP wire
   types into `AdaptiveWorkspaceFacts` (see the module doc comment for the
   field-by-field map).
2. Mount `AdaptiveWorkspaceSurface` with a facts provider, typed callbacks
   (approve/reject plan, cancel, answer question, grant permission, recovery
   decision, verify, accept/reject, request correction), and the overrides
   state (default `EMPTY_OVERRIDES`).
3. Wire `onEvent` to the analytics pipeline (event persistence is deferred;
   `AdaptiveWorkspaceEvent` is the typed contract).
4. Use `AdaptiveWorkspaceGallery` (`AdaptiveWorkspaceSurface.tsx`) for fixtures
   and isolated testing; do not route it in production.
