# Open-source reuse and launch prompt pack

Research snapshot: 2026-09-24. Target: `C:\Users\madha\projects\review-workspace-next`.
Use this as an implementation queue, not as permission to copy entire repositories.
Pin a source commit and recheck its file-level license before importing any code,
assets, examples, model weights, or documentation.

## The answer to "can we take it and give credit?"

Yes when the license permits the intended use and we satisfy its conditions.
Credit by itself is insufficient. MIT requires its copyright and license notice
in copies or substantial portions. Apache-2.0 also requires the license text,
preservation of relevant notices, prominent modification notices, and any
applicable upstream `NOTICE`. A public GitHub repository without a license is
not a grant to reuse code. Model weights, datasets, logos, screenshots, and
hosted services can have terms separate from source code.

The successor already forks T3 Code under MIT and preserves its full notice in
[`LICENSE`](../LICENSE) and [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
The original Review Workspace plan specified Apache-2.0 for its own packages.
Before launch, inventory which original files were carried into this fork and
state the license of each component accurately. Preserve T3's MIT rights and
notices regardless of the license selected for original additions. Do not stamp
the whole fork Apache-2.0 or remove the T3 notice.

Sources: [MIT text](https://opensource.org/license/mit),
[Apache-2.0 section 4](https://www.apache.org/licenses/LICENSE-2.0),
[GitHub's no-license guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository).

## What to reuse

| Priority | Candidate and verified license                                                                                                                                        | Reuse method                                                                                             | Why and present state                                                                                                                                                                                         |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | [T3 Code](https://github.com/pingdotgg/t3code), MIT                                                                                                                   | Keep the existing fork and notice                                                                        | Already supplies GUI, provider integrations, sessions, usage accounting, ACP support, worktrees, browser preview, and Playwright-backed automation. Build on it; do not import a second harness wholesale.    |
| P0       | [Agent Client Protocol](https://github.com/agentclientprotocol/agent-client-protocol), Apache-2.0                                                                     | Use the existing `packages/effect-acp` implementation; update against pinned schemas only when required  | Standard path for missing providers. Check capability negotiation, session resume, effort, permissions, and usage rather than assuming every ACP agent has them.                                              |
| P0       | [Playwright](https://github.com/microsoft/playwright), Apache-2.0 and `NOTICE`                                                                                        | Use the existing `playwright-core` and preview tools                                                     | Add bounded, replayable browser _verification_ evidence to the review flow. The browser controls already exist; a new browser engine is unnecessary.                                                          |
| P1       | [Pi](https://github.com/earendil-works/pi), MIT                                                                                                                       | Optional provider adapter through its supported RPC/SDK                                                  | Adds a lean, user-configurable agent. Do not vendor its complete loop or TUI. Prove session continuity and subscription/API behavior first.                                                                   |
| P1       | [Hermes Agent](https://github.com/NousResearch/hermes-agent), MIT                                                                                                     | Study memory/skills; optional adapter via its public interface                                           | Adapt the useful local knowledge and skill-discovery patterns. Do not add a second memory daemon or auto-written skills before the baseline is measured.                                                      |
| P1       | [Aider](https://github.com/Aider-AI/aider), Apache-2.0                                                                                                                | Study its repository-map design; use a small compatible library or independently implement a focused map | Only if real runs show repeated context-discovery cost. Search and Git already cover much of the need.                                                                                                        |
| P1       | [Laya runtime](https://github.com/NandhaKishorM/laya) and [weights](https://huggingface.co/convaiinnovations/laya), Apache-2.0                                        | Optional local sidecar and separate opt-in model download                                                | Candidate for choosing a framework/effort after labelled examples exist. Compare against a free deterministic router and measure _whole-task_ cost and quality. Do not ship 421M-weight downloads by default. |
| P2       | [Stagehand](https://github.com/browserbase/stagehand), MIT                                                                                                            | Dependency only if a measured browser task needs semantic fallback                                       | Existing preview and Playwright selectors should be the default. Its local-browser support is useful to benchmark; avoid requiring a paid browser service.                                                    |
| P2       | [OpenHands](https://github.com/OpenHands/OpenHands) and its [SDK](https://github.com/OpenHands/software-agent-sdk), check each repository/component                   | Optional adapter or reference implementation                                                             | Useful for sandbox and agent-server ideas only if a user need is uncovered. Enterprise portions have separate terms.                                                                                          |
| P2       | [Cline](https://github.com/cline/cline), Apache-2.0; [Goose](https://github.com/aaif-goose/goose), Apache-2.0; [OpenCode](https://github.com/anomalyco/opencode), MIT | Prefer their public CLI/SDK/ACP interfaces                                                               | T3 already covers OpenCode. Add Cline/Goose only after a real operator scenario calls for them.                                                                                                               |

**Ideas only:** [Obsidian](https://obsidian.md/) local Markdown/backlink UX;
[Alan](https://tryalan.ai/) workflow UX; CodeRabbit/Graphite/Greptile review UX.
Do not copy their code, UI assets, prose, or branding without a separate grant.
[Roomote](https://github.com/RooCodeInc/Roomote) is presently source-available
under FCL-1.0-ALv2 with user-count terms, so do not copy its current code into
this open-source product merely because it is public. `Jev` is a hosted decision
service, not a source-code import.

## What is already built and what is missing

The successor already contains `packages/product-domain/src/framework.ts`
(versioned roles, model selectors, approvals, checks), `packages/effect-acp`,
`apps/server/src/usage`, `apps/web/src/components/usage`,
`apps/desktop/src/preview`, and `apps/server/src/mcp/toolkits/preview`.
The launch work is integration and proof: a stuck run can hold a worktree lease;
the real Codex pipeline has stalled after dispatch; provider settings and the
framework builder are not yet in `/workspace`; usage is not yet a run-level
manual-parity budget; and browser preview output is not yet a review-linked
verification artifact. Check current code and context before treating these
2026-09-24 observations as current.

## Copy-ready prompts, in execution order

Run one prompt at a time in the successor repository. Each prompt should yield
a coherent, reviewable slice, update the context handoff required by the
project instructions, and stop when its acceptance criteria are met.

### 1. License and source provenance

> Work in `C:\Users\madha\projects\review-workspace-next`. First read its
> `AGENTS.md`, then `C:\Users\madha\projects\review-workspace\context\README.md`
> and every context file it links. This is a documentation/provenance slice.
> Inventory the current fork's direct third-party code, bundled dependencies,
> generated ACP schema, Playwright runtime, product files ported from the
> original Apache-2.0 project, and assets. For each copied component record:
> upstream URL, pinned commit or package version, exact path, SPDX license,
> copyright holder, whether modified, required notices, and how it ships in
> source and installer. Reconcile root MIT/T3 notice with the original project's
> Apache-2.0 decision without claiming to relicense T3 work. Prepare accurate
> `THIRD_PARTY_NOTICES.md`, per-package/file license markings where needed,
> and a repeatable release check that fails on unapproved or unknown licenses.
> Do not import new projects in this slice. Finish with the exact files changed,
> evidence, and any owner-level licensing choice that remains.

### 2. Fix the real run and finish the GUI spine

> Read both repositories' instructions and current handoff. Use the existing
> T3 foundation and product domain; do not replace the agent harness. Reproduce
> the stuck Codex dispatch and held worktree lease using an isolated data
> directory. Trace the accepted message to provider session creation, record
> the first missing event, and fix the smallest confirmed cause. Add an explicit
> operator recovery path for a silent provider that cannot double-send a step
> and cannot silently release a live writer. Then finish the `/workspace`
> provider/model settings and framework-builder surfaces over the existing
> versioned framework API. Show model and effort per role, provider availability,
> approvals, worktree assignment, and why any step is blocked. Verify the GUI
> in a real browser at desktop and ~900px width, including keyboard use and
> recovery states. Preserve Git/trusted checks as acceptance authority. Report
> a real approved run through review, or the precise external blocker.

### 3. Make templates affordable for subscription users

> Read current context and existing `framework`, model selection, usage, and
> provider option code. Extend the current versioned frameworks with per-role
> model, reasoning-effort, session-reuse, max-turn, and escalation policy where
> the provider actually supports them. Offer presets for (a) manual parity:
> one frontier prompter, one chosen implementer, one concise handoff, no
> automatic reviewer or retries; (b) budget balanced; and (c) full review.
> Show the exact selected provider/model/effort and expected number of agent
> calls in the approval preview. Track observed uncached input, cached input,
> cache creation, output, and API-equivalent cost per run where reported;
> subscription usage must be labelled separately from money spent. Unknown
> usage stays unknown. Add a per-run limit on additional API spend/turns and
> require approval before exceeding it. Compare five of the operator's real
> manual workflows with equivalent app runs: total tokens, turns, latency,
> successful task outcome, and subscription limit impact. Do not claim savings
> from token count alone or assume effort changes preserve a provider cache;
> measure that per provider and model. Completion means the manual-parity preset
> does not add a model call or material token spend without an explicit choice.

### 4. Turn browser use into cheap, replayable evidence

> Inspect the existing desktop preview, MCP preview tools, recording artifacts,
> and product verification API. Use the existing Playwright-backed surface.
> Build a browser-check recipe tied to a run and worktree: URL/port, viewport,
> role/text locators, actions, assertions, screenshot/trace policy, and a
> content fingerprint. Prefer deterministic selectors and small structured
> snapshots; send a screenshot or broader page state to a model only on a
> failed locator or explicitly visual assertion. Save a bounded evidence
> record with check result, source revision/diff fingerprint, browser version,
> failure reason, and artifact paths; scrub credentials and page secrets.
> Replay the recipe without another model call when the page has not materially
> changed, and mark evidence stale after code changes. Surface the result in
> Verify as a trusted check only when the recipe and execution environment are
> host-owned and pinned. Measure tokens and latency against an all-screenshot
> baseline on three real UI tasks. Keep browsing a project preview distinct
> from automating vendor chat UIs.

### 5. Test a decision router and compact project memory

> Start from the existing framework selectors and measured run ledger. Add a
> deterministic routing baseline using task type, provider availability,
> operator preferences, budget, and hard policy; explicit user model/effort
> choices always win. Log each proposed route with its reason, actual outcome,
> and whole-task cost, without storing secrets. Build an opt-in Laya sidecar
> experiment from a pinned Apache-2.0 runtime and separately licensed weights;
> no automatic download. Label at least 100 real or carefully reviewed tasks
> before tuning, split train/evaluation by project or time, calibrate an
> abstention threshold, and shadow-route before allowing it to choose. The
> model may propose a template, agent, and effort; the deterministic policy
> engine still validates and approvals still gate protected actions. Compare
> success, total spend, latency, and wrong-route rate to the rules baseline.
> In parallel, prototype a small per-project note/index backed by existing
> local storage and search; only load relevant facts into a new run. Do not
> duplicate Hermes's entire memory/skills system or import Aider's full code
> map. Keep either addition only if measured task quality holds and whole-task
> cost falls.

### 6. Optional provider imports, then release gate

> Once the core path is stable, test whether Pi, Hermes, Cline, Goose, or
> OpenHands fills an actual unsupported operator workflow. For each candidate,
> first verify a supported CLI/RPC/SDK/ACP integration and exact license at a
> pinned version. Implement the smallest adapter behind the existing harness
> contract, with capability flags for effort, permissions, usage, cancel,
> resume, and restart reconciliation. Do not emulate unsupported guarantees or
> access a subscription through an undocumented UI. Prove one real read-only
> turn and one approved worktree edit with Git review before declaring support.
> Record the source and notices if code is copied. Then run the local beta gate:
> clean install, first-run onboarding, framework creation, approval, two
> isolated writers, reviewer/checks, restart recovery, browser evidence, human
> acceptance, accessibility at 900px, no secret in exports/logs, and a release
> artifact with accurate license notices. Report pass/fail with evidence and
> defer optional adapters that cannot meet the gate.

## Build rule

The distinctive product is the joined workflow: exact user-selected agents and
effort, spending visible per run, one approval for isolated work, durable
handoffs, low-cost browser proof, and Git-backed final review. We can reuse
licensed components to build it; importing more agents is not a substitute
for completing that loop.
