# ADR 0002: Context handoffs between agents

Status: accepted, 2026-12-06

## Context

One task may pass through several agents from different providers: for
example an orchestrator model writes the plan, an Opus worker implements, and
the worker hands a slice to a Codex sub-agent. Each hop that retells the
previous agent's understanding loses some of the operator's intent and
re-sends tokens that were already sent. The operator sees one conversation,
but each agent runs in its own provider session.

## Decision

Agents hand over artifacts, never retellings. Every hop carries the same four
layers, each in a fixed form.

1. **Project memory.** `AGENTS.md`, the ADRs and project conventions, read by
   each agent from the project folder (see the shared-memory item in
   `context/NEXT.md`). It is identical on every call, so it sits first in each
   prompt where providers cache it.
2. **The brief.** Written once by the orchestrator and frozen at approval, with
   the existing plan fingerprint covering it. It holds the operator's request
   verbatim, the goal, constraints, non-goals, files in scope, and acceptance
   criteria expressed as checks that run. Every agent on the task receives the
   brief unchanged; a child's slice is added beside it, never in place of it.
3. **The shared board.** An append-only list of short structured entries:
   decision, claim on a path, blocker, question, result. Agents read entries
   newer than their last read. No transcripts are posted to the board.
4. **Evidence.** Git commits, changed-file lists and check results, passed as
   references. An agent opens what it needs with its own tools.

Rules that follow from this:

- A child receives the brief, its slice, board entries relevant to the slice,
  and references. It never receives its parent's conversation.
- A result is a structured report plus a commit reference. The parent and the
  reviewer judge it from Git and checks, never from the child's narration
  (ADR 0001: agent claims never advance work).
- Uncertainty becomes a board question routed up to the parent and, if
  unresolved, to the operator. A sub-agent does not guess at intent.
- Review is done by a different model than the worker, against the brief and
  the real diff, not against the worker's summary.
- Each agent keeps its own provider session and resumes it rather than being
  re-sent history.
- Every handoff has a size budget, extending the existing reviewer handoff
  budget. Anything over budget is passed as a reference, not truncated text.
- Prompt order is stable to unstable: project memory, brief, slice, board
  delta, then the turn's message, so cached prefixes are reused.
- The operator's view shows everything (brief, board, every agent's activity
  and results). Each agent sees only what its job needs.

## Consequences

- Intent survives because the operator's words and the checks travel
  unchanged; quality is judged against them, not against a chain of
  summaries.
- Token use per hop is bounded and measurable, because handoffs are
  structured and budgeted.
- Cross-provider sub-agents need a delegation path in the product (a worker
  starting a child on another provider through the same approval and lease
  rules), which does not exist yet.
- Claims of token savings require measurement: per-hop input, cached and
  output tokens recorded in the existing usage ledger, compared against
  passing full transcripts.
