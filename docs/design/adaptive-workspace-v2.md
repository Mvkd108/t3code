# Adaptive Workspace V2 — design specification

Status: **integration-ready module, not integrated**. This document describes a
self-contained, tested, committed adaptive-workspace module. Wiring it into the
application router, `WorkspacePage`, the product API, and persistence is an
explicitly deferred integration step owned by the integration agent.

## Product purpose

Adaptive Workspace V2 is the evidence-driven operator surface for supervising
coding agents. Where the first implementation was only a deterministic panel
sorter fed by a shallow schema and hardcoded presentation facts, V2 changes
emphasis and information density according to the operator's present job:
planning and approval, active execution, questions and permissions, dispatch
failure and recovery, small-change review, large-change review, failed or stale
checks, conflicts and blocking findings, correction and re-verification, and
final human acceptance.

Two properties are non-negotiable:

1. **Evidence drives the surface.** Every count, status, path, label, and
   verdict is derived from `AdaptiveWorkspaceFacts` at render time. A recipe —
   even a future model-authored one — can only rearrange registered blocks; it
   can never assert a fact.
2. **The safety frame is fixed and deterministic.** Navigation, identity,
   approval, cancellation, recovery decisions, and final acceptance cannot be
   hidden or reshaped by a generated recipe.

The product is a review workspace, not an agent orchestrator. Git and trusted
gates remain authoritative for change and merge-readiness claims; this module
never makes or implies such claims itself.

## Trust boundary

| Layer                                         | Who decides                 | What it may do                                                                                             |
| --------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Facts (`facts.ts`)                            | Product / integration agent | Normalized product facts; the only source of displayed values                                              |
| Recipe schema + validator (`recipeSchema.ts`) | Deterministic code          | Accepts or rejects any recipe structure, including untrusted candidates                                    |
| Policy engine (`generateRecipe.ts`)           | Deterministic code          | Chooses which registered blocks appear, where, and how prominent; records an explainable trace             |
| Operator overrides (`operatorControls.ts`)    | Operator only               | Pins noncritical blocks or a preferred view; switches adaptive/standard; can never demote a critical state |
| Renderer (`AdaptiveWorkspaceSurface.tsx`)     | Trusted code                | Draws the fixed safety frame and registered components from facts + recipe arrangement                     |
| Model shadow mode (`evaluateCandidate.ts`)    | Never during rendering      | Evaluates an untrusted candidate against the same schema; falls back deterministically                     |

Boundaries that hold regardless of anything above: no `dangerouslySetInnerHTML`,
no model call during plan rendering, no recipe-controlled approval/cancellation/
recovery/acceptance controls, no internal ids as primary labels.

## Facts contract

`AdaptiveWorkspaceFacts` (`facts.ts`, schema version 1) is provider-neutral and
does **not** import the mutable wire types from `productApi.ts`. It contains:

- **Identity** — project, worktree, branch/base, task, framework, provider,
  model, run labels.
- **Plan** — approval state, risk level, material risks.
- **Pipeline** — pipeline state and per-step state/dependencies.
- **Run** — run state, message, error detail.
- **Delivery** — certainty (`known-failed` / `confirmed-rejected` /
  `ambiguous` / `confirmed`) and recovery state.
- **Questions and permissions** — pending operator input.
- **Change** — files with patch hashes and reviewed state, sensitive paths,
  generated files.
- **Evidence** — captured/current/stale, fingerprint, capture time.
- **Checks** — required and advisory, each with an explicit state.
- **Conflicts** — unresolved merge conflicts.
- **Findings** — review findings with severity.
- **Agent activity and claims** — clearly advisory, never a verdict.
- **Acceptance and corrections** — decision history and correction runs.
- **Actions** — deterministic availability of approve/cancel/recovery/accept.

Derived verdicts (`acceptanceAllowed`, `evidenceIsCurrent`,
`hasBlockingFindings`, `hasFailedRequiredChecks`, `requiredNextAction`,
`needsRecovery`) live with the facts contract so the surface has exactly one
place that turns facts into a verdict. `factsFingerprint` is a canonical
serialization; identical facts always fingerprint identically.

The adapter boundary is `factsAdapter.ts`: a documented, fail-closed stub that
throws until the integration agent maps the final product wire types.

## Recipe schema

A recipe (`recipeSchema.ts`, version 1) is a pure arrangement:

- Registered block ids only (see Component registry).
- Bounded regions: `critical`, `primary`, `secondary`, `context`.
- Bounded prominence: `featured`, `normal`, `compact`.
- Approved reason-code enums (templated, e.g. `required-check-failed`,
  `operator-question-pending`, `large-change-set`).
- Recipe version, generator version, and the source-state fingerprint.

A recipe **must not** contain markup, CSS, arbitrary text, counts, statuses,
paths, URLs, commands, action payloads, dynamic component names or imports,
agent/model labels, or internal reasoning. `validateRecipeStructure` rejects
unknown properties on the recipe and on every block, so smuggling content is
impossible structurally.

## Mandatory invariants

Enforced by the validator (`validateRecipeForFacts`) and by the generator's own
self-check, shared by the operator-override path:

- No duplicate blocks; a strict maximum block count (16).
- Fact-required blocks cannot disappear (questions, permissions, ambiguous
  delivery/recovery, stale or missing evidence, conflicts, findings, required
  checks).
- Critical states — pending questions, pending permissions, ambiguous delivery
  and recovery decisions, failed required checks, stale evidence, conflicts,
  and blocking findings — cannot be placed in `secondary`/`context`.
- Approval, cancellation, recovery, and acceptance controls cannot be
  recipe-controlled; they live in the fixed safety frame.
- Displayed facts are always derived from `AdaptiveWorkspaceFacts`, never
  copied from a recipe.
- Invalid candidates fall back to the deterministic standard recipe.

## Component registry

Sixteen registered blocks (`components.tsx`), each drawing exclusively from
facts:

1. Next action
2. Recovery decision
3. Plan and routing
4. Pipeline / dependency status
5. Pending questions
6. Pending permissions
7. Verification freshness
8. Conflicts
9. Required checks
10. Advisory checks
11. Review findings
12. Focused diff (one file at a time)
13. Large-change map (bounded area rollup)
14. Agent activity (always advisory)
15. Correction status
16. Acceptance history

Each block declares its label, default region, allowed regions, and whether it
is safety-bound to the critical/primary set.

## Deterministic policies

Thresholds live in a versioned policy object (`policies.ts`,
`adaptive-policy-1`) rather than unexplained module constants:

- Change size: ≤25 files → focused per-file reading; ≥100 files → large-change
  map; between → focused diff at lower emphasis. **File quantity alone never
  decides the layout.**
- Layout: featured-prominence cap, maximum block count.
- Evidence: stale evidence forced to the critical region.

The generator (`generateRecipe.ts`) applies rules in priority order, records an
explainable decision trace (human rule label + templated reason code, never
chain-of-thought), forces fact-required blocks, raises any critical block that
landed below the primary region, bounds featured prominence, and self-checks its
output against the validator, falling back to the standard recipe if it ever
rejects its own arrangement. The same facts plus the same policy version always
produce the same recipe and decision record.

## Operator controls

`operatorControls.ts` is pure and serializable:

- Adaptive vs Standard mode.
- Pin a noncritical block to a region, or pin a preferred view
  (`focused-diff` / `large-change-map`) into the primary region.
- Reset overrides.
- Critical blocks can never be hidden or demoted by an override.
- A serializable decision record carries the recipe, versions, source
  fingerprint, reason codes, the explainable trace, fallback reason, and the
  operator override.
- A `SubmissionGuard` ensures async approval, permission, recovery, and
  acceptance callbacks cannot be double-submitted.

## Model shadow-mode boundary

`evaluateCandidate.ts` implements the future-model boundary without calling a
model. An untrusted candidate recipe is evaluated against the same strict schema
and invariants as everything else. Invalid or unsafe candidates fall back
deterministically to the standard recipe. The `ShadowComparison` keeps the
deterministic recipe, the candidate, the validation outcome, and the operator
override side by side, so model proposals can be tested later without a model
call during plan rendering or any model control over facts and actions. The
renderer always starts from the deterministic recipe and only adopts a candidate
when explicitly asked.

## Integration mapping (expected from the final successor APIs)

The final successor endpoints and wire types (owned by the integration agent)
map into facts as follows (also documented in `factsAdapter.ts`):

| Product wire                                     | Facts                                                                                                     |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `ProjectInfoWire`                                | `identity` (label from workspace root; `projectId` kept for callbacks)                                    |
| `PipelineStatusWire` + plan approval             | `plan.approvalState`, `pipeline.state`, `pipeline.steps`                                                  |
| `RunSummaryWire` + dispatch outcome              | `run.state`, `delivery.certainty`, `delivery.recoveryState`                                               |
| `VerificationEvidenceWire`                       | `change`, `evidence` (current ⇔ fingerprint matches current Git state), `conflicts`, `checks`, `findings` |
| Pending `question` / `permission-request` events | `questions`, `permissions`                                                                                |
| `AcceptanceGateWire`                             | `actions.accept` (and `acceptanceAllowed` derivation)                                                     |
| Provider/model discovery labels                  | `identity.providerLabel`, `identity.modelLabel`, `frameworkLabel`, `taskLabel`                            |

## Measurement plan

Typed events (`AdaptiveWorkspaceEvent`) without an analytics dependency:
surface shown, required action selected, adaptive/standard mode changed,
arrangement overridden, recipe fallback, review completed. The surface reports
through an injected sink; persistence is explicitly deferred to the integration
agent, which may attach the sink to its analytics pipeline.

## Rollout plan

1. Land the module on `codex/adaptive-workspace-v2` (this branch).
2. Integration agent maps the final product wire types in `factsAdapter.ts`.
3. Mount `AdaptiveWorkspaceSurface` behind the existing `/workspace` surface with
   typed callbacks and the overrides state; keep `AdaptiveWorkspaceGallery`
   available for fixtures and isolated testing.
4. Attach the measurement sink and decide persistence.
5. Add the integrated pass in a real client (web), then review routing,
   accessibility, and performance against the 900px minimum and dense desktop
   targets before any launch claim.

## Explicitly deferred

- Router/route integration and any `WorkspacePage.tsx` change.
- Product API mapping (`factsAdapter.ts` is a fail-closed stub by design).
- Measurement-event persistence.
- Model-candidate production wiring (shadow mode only in this task).
- Visual verification inside the running product and any launch-readiness
  claim — those belong to the integration lane after the currently running
  launch agent completes.
