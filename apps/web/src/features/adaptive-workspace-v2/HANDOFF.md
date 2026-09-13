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

## Operator controls and shadow boundary (slice 2)

- `operatorControls.ts` — pure, serializable preference/override logic:
  adaptive vs standard mode, block pins, preferred-view pin, reset. Critical
  blocks can never be hidden or demoted by an override. Also: the
  `SubmissionGuard` (async operator actions cannot be double-submitted), the
  serializable `DecisionRecord`, and the typed `AdaptiveWorkspaceEvent`
  measurement contract (surface-shown, required-action-selected, mode-changed,
  arrangement-overridden, recipe-fallback, review-completed) with a no-op sink.
- `evaluateCandidate.ts` — model shadow-mode boundary: an untrusted candidate
  recipe is evaluated against the same strict schema and invariants; invalid or
  unsafe candidates fall back deterministically. The comparison keeps
  deterministic recipe, candidate, validation outcome, and operator override
  side by side. The renderer never calls a model and only adopts a candidate
  when explicitly asked.
- `fixtures.ts` — deterministic facts fixtures for every required product
  state (empty, awaiting approval, running, question, permission,
  pre-delivery failure, confirmed rejection, ambiguous delivery, recovery
  decision, cancelled, completed-unverified, small/large change, failed
  required/advisory check, stale evidence, conflict, blocking finding,
  correction pending, verified, accepted, rejected) plus a 500-file builder.
- `factsAdapter.ts` — the explicit, fail-closed adapter boundary (documented
  mapping; throws until the integration agent maps the final wire types).

## Tests (slice 2)

- `operatorControls.test.ts` — 13 tests: mode switch, pins respected/refused,
  critical demotion refused, override reset, submission-guard double-submit
  prevention, serializable decision record, and the six typed event shapes.

## Trusted renderer and fixed safety frame (slice 3)

- `AdaptiveWorkspaceSurface.tsx` — exported `AdaptiveWorkspaceSurface` plus the
  `AdaptiveWorkspaceGallery` fixture/testing surface. The fixed frame always
  renders project/worktree/run identity, authoritative status, a clear
  verified-evidence vs agent-claim separation, the required next action, the
  safety-critical typed-callback actions (approve/reject plan, cancel, recovery
  decision, accept/reject, verify), and a screen-reader `role="status"`
  `aria-live="polite"` region. Approval/cancellation/recovery/acceptance
  controls are never recipe-controlled. `dangerouslySetInnerHTML` is never
  used; facts strings are rendered as escaped text.
- `components.tsx` — the sixteen registered adaptive-region components, all
  drawing exclusively from facts: next action, recovery decision, plan and
  routing, pipeline, pending questions, pending permissions, evidence
  freshness, conflicts, required checks, advisory checks, review findings,
  focused diff (one file at a time), large-change map (bounded area rollup),
  agent activity (always advisory), correction status, acceptance history.

## Tests (slice 3)

- `surface.test.tsx` — 21 tests: identity/status/next-action/live-region in
  the fixed frame, safety actions independent of the recipe, agent claims never
  produce verified or accepted UI, stale evidence never appears current,
  blocking findings prevent an acceptance-ready presentation, required vs
  advisory checks stay distinct, one focused file at a time with bounded DOM for
  a 500-file change, double-submit disabled controls, adaptive/standard mode
  difference, override reset, and hostile fact strings are escaped (no HTML or
  executable injection).

## Known limitations

- Facts fixtures live only in `fixtures.ts`; the real mapping from the final
  product wire types is the documented, fail-closed `factsAdapter.ts` boundary
  (integration agent owns that step).
- No route, no `WorkspacePage` wiring, no persistence of measurement events —
  by design for this task.
- The surface is not visually verified inside the running product; that
  verification belongs to the integration lane after the launch agent completes.

## Design specification (slice 4)

- `docs/design/adaptive-workspace-v2.md` — product purpose, trust boundary,
  facts contract, recipe schema, mandatory invariants, component registry,
  deterministic policies, operator controls, model shadow-mode boundary,
  integration mapping, measurement plan, rollout plan, and the explicitly
  deferred route/API/persistence integration.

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
