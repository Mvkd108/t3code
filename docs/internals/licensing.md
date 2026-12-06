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
Upstream merges remain MIT; new Review Workspace packages remain Apache-2.0.
The latest integrated upstream commit is `784b5625f9e228cca8dd67e6e24e402325672544`.
The original baseline remains the historical comparison point:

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

## Release enforcement and Claude setup

The release quality job runs the strict license gate. Claude's SDK is a development
dependency for types and tests, excluded from server bundles, desktop archives and
runtime dependency roots. Operators supply their own installed SDK through
`T3CODE_CLAUDE_SDK_PATH`; see [Claude setup](../user/providers-claude.md). Do not
reintroduce a static SDK import or production dependency without revisiting its
redistribution terms. The unresolved disposition remains a guard if it returns to
the production dependency graph.

## Bundled native and generated components

- `native/libghostty-vt` (MIT, pinned by `VERSION`) ships its `LICENSE`.
- `native/resource-monitor` is MIT; its Rust crate licenses are in
  `native/resource-monitor/Cargo.lock`.
- `packages/effect-acp` and `packages/effect-codex-app-server` generate schemas
  from pinned Apache-2.0 upstream releases. Their `_generated` files carry the
  pinned ref in a header; bump the pin and regenerate rather than editing them.
