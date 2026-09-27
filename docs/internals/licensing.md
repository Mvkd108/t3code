# Licensing and provenance

This fork combines T3 Code (MIT) with the original Review Workspace work
(Apache-2.0). Mixed licensing is easy to get wrong, so the inventory is
machine-verified and released through a gate rather than maintained by hand.

`THIRD_PARTY_NOTICES.md` is the human-readable notice file. This page records
the process a maintainer follows to change licensing state and where the
evidence lives.

## Controlling files

- `LICENSE` — T3 Code MIT, Copyright (c) 2026 T3 Tools Inc., preserved
  verbatim. Never relicense or remove it.
- `LICENSE-APACHE` — Apache-2.0 text for the original additions, Copyright 2026
  Madhav.
- `NOTICE` — short attribution that points at both.
- `THIRD_PARTY_NOTICES.md` — component inventory and per-component notices.
- `licensing/dependency-license-overrides.json` — reviewed dispositions for
  dependency licenses that are non-permissive, compound, or missing from the
  published package.

## What counts as fork-original

The fork baseline is upstream commit `8b2838e0e8a73d3fa6476940445c372e47b99db4`.
Everything committed after it on `codex/t3-foundation` is fork-original work and
is offered under Apache-2.0. Reproduce the exact delta with:

```sh
git diff --name-status 8b2838e0e8a73d3fa6476940445c372e47b99db4 HEAD
```

Files that modify upstream T3 files remain MIT work; keep the T3 `LICENSE` and
`NOTICE` in every distribution that contains them.

## The release check

```sh
node scripts/check-licenses.mjs        # strict, the release gate
pnpm licenses:check                    # same thing via the package script
node scripts/check-licenses.mjs --json # machine-readable report
node scripts/check-licenses.mjs --allow-unresolved  # local dev only
```

The check:

1. Enumerates the production dependency graph with
   `pnpm licenses list --prod --json` so a new dependency cannot be added
   without appearing in the report.
2. Classifies each package's license against
   `licensing/dependency-license-overrides.json`. Unknown licenses and
   packages marked `unresolved` fail. `review` licenses pass but must have a
   recorded obligation note that points at `THIRD_PARTY_NOTICES.md`.
3. Asserts the required notices and provenance markers are present: the T3
   MIT text, the Apache-2.0 text, `NOTICE`, the ACP and Codex generated-schema
   headers, the vendored Ghostty `LICENSE`, the Playwright upstream `NOTICE`,
   and the Apache-2.0 declaration on each fork-authored package.

Only a dependency you have inspected belongs in the override file. Record
`license`, `action` (`allow`, `review`, or `unresolved`), a `source` for where
the license was read, and a `note` when action is `review` or `unresolved`.

## Recommended CI wiring

The gate intentionally fails while any `unresolved` disposition exists. Add it
to the release path once the open items below are closed, or run it as an
advisory step first:

```yaml
- name: Check dependency licenses
  run: pnpm licenses:check
```

## Open owner decisions

- `@anthropic-ai/claude-agent-sdk` is a production dependency of `apps/server`
  under proprietary terms (`Anthropic PBC. All rights reserved.`). Confirm the
  distribution model — external dependency versus bundled — and whether those
  terms are acceptable before release. The gate is red on this item until it is
  dispositioned.

## Bundled native and generated components

- `native/libghostty-vt` (MIT, pinned by `VERSION`) ships its `LICENSE`.
- `native/resource-monitor` is MIT; its Rust crate licenses are in
  `native/resource-monitor/Cargo.lock`.
- `packages/effect-acp` and `packages/effect-codex-app-server` generate schemas
  from pinned Apache-2.0 upstream releases. Their `_generated` files carry the
  pinned ref in a header; bump the pin and regenerate rather than editing them.
