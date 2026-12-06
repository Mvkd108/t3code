# Third-party notices

**Review Workspace Next** is a fork of **T3 Code**. This file records the
licensing of the fork's own code and the third-party components it reuses,
generates, vendors, or bundles. It is a notice file, not a license; the
controlling license texts are in `LICENSE` (T3 Code, MIT), `LICENSE-APACHE`
(this fork's original Apache-2.0 additions), and the per-component license
files shipped with bundled dependencies.

`NOTICE` is the short attribution summary. This file is the detailed inventory.

## Licensing model

This repository contains work under more than one license. Do not describe the
whole repository as MIT-only or Apache-2.0-only.

| Portion                                                   | License                                                | Copyright                        | Text             |
| --------------------------------------------------------- | ------------------------------------------------------ | -------------------------------- | ---------------- |
| T3 Code foundation and everything inherited from upstream | MIT                                                    | Copyright (c) 2026 T3 Tools Inc. | `LICENSE`        |
| Original Review Workspace work authored for this product  | Apache-2.0                                             | Copyright 2026 Madhav            | `LICENSE-APACHE` |
| Generated protocol schemas                                | Apache-2.0 (upstream input) generated into MIT T3 code | see below                        | upstream         |

The T3 Code MIT notice is preserved verbatim and is not removed or replaced by
the Apache-2.0 license of the original additions. The fork does not relicense
T3 Code work.

## Fork provenance

- Upstream project: `https://github.com/pingdotgg/t3code` (T3 Code).
- Upstream baseline commit:
  `8b2838e0e8a73d3fa6476940445c372e47b99db4`
  (`feat(web): group onboarding project import by repository (#10493)`).
- Integrated upstream through October 9, 2026: `784b5625f9e228cca8dd67e6e24e402325672544`
  (`refactor(provider-core): MCP provider sessions live in a McpProviderSessions service (#17446)`).
- Fork branch: `codex/t3-foundation`.
- Exact upstream commit and sync procedure: `docs/internals/fork-foundation.md`.

The differentiated work added on top of the baseline is:

- New packages: `packages/product-domain`, `packages/product-store`,
  `packages/harness`, `packages/harness-t3`.
- New server product surface: `apps/server/src/product/` and the product
  integration tests under `apps/server/integration/`.
- New web surfaces: `apps/web/src/features/workspace/`,
  `apps/web/src/features/adaptive-workspace-v2/`, and
  `apps/web/src/routes/workspace.tsx`.
- Documentation and the product notice files.

These additions are the original Review Workspace work and are offered under
Apache-2.0 (`LICENSE-APACHE`). Files that modify upstream T3 files remain T3
Code MIT work; the modification notices required by MIT are satisfied by this
file's provenance record plus the upstream `LICENSE` and `NOTICE`.

The canonical machine-verified inventory of this delta is produced by
`node scripts/check-licenses.mjs` and reviewed in
`docs/internals/licensing.md`.

## Components requiring notices

### October 9 distribution review

Upstream now stages `@cursor/sdk@1.0.35` and its platform helper packages.
The SDK's published `LICENSE.md` reserves Anysphere's rights and refers to
[Cursor's Terms of Service](https://cursor.com/terms-of-service). These packages
remain unresolved in the strict release gate; the MIT license of T3 Code does
not itself grant redistribution permission for them. Source integration retains
Cursor support, but no distributable release is approved by this update.

Missing and legacy package license metadata was checked against the published
license files for jsbi, khroma, map-stream, @nornagon/put, pause-stream, CSSTools,
and DOMPurify. The reviewed dispositions and exact package versions are recorded
in `licensing/dependency-license-overrides.json`. DOMPurify selects its Apache-2.0
alternative; pause-stream selects MIT. Protobuf retains both Apache-2.0 and
BSD-3-Clause notices through upstream's generated-notice configuration.

### T3 Code

- Upstream: https://github.com/pingdotgg/t3code
- Integrated commit: `784b5625f9e228cca8dd67e6e24e402325672544`
- License: MIT, Copyright (c) 2026 T3 Tools Inc.
- Notice: reproduced verbatim in `LICENSE`. T3 Code contributes the provider
  integrations, environment authentication, event-sourced orchestration,
  sessions/threads/turns, checkpoints, worktrees, Git integration, and the
  web/desktop/mobile client foundation.

### Agent Client Protocol (ACP)

- Upstream: https://github.com/agentclientprotocol/agent-client-protocol
- Pinned releases: `schema-v2.0.0-alpha.3` and `schema-v1.21.0` (see
  `V2_SCHEMA_RELEASE` and `V1_SCHEMA_RELEASE` in
  `packages/effect-acp/scripts/generate.ts`)
- License: Apache-2.0
- How it ships: `packages/effect-acp/src/_generated/schema.gen.ts`,
  `schema-v1.gen.ts`, and `meta.gen.ts` are generated from the pinned ACP releases'
  `schema.unstable.json` and `meta.unstable.json`. The generated files carry a
  provenance header. Required notices: the Apache-2.0 license text and the
  upstream attribution.

### Codex app-server protocol

- Upstream: https://github.com/openai/codex
- Pinned commit: `687a119f0fcaace47e1f1abcc77cec6c813fd6da` (see `UPSTREAM_REF`
  in `packages/effect-codex-app-server/scripts/generate.ts`)
- License: Apache-2.0
- How it ships: `packages/effect-codex-app-server/src/_generated/` is generated
  from the pinned app-server protocol JSON Schema. Generated files carry a
  provenance header.

### Playwright

- Upstream: https://github.com/microsoft/playwright
- Pinned version: `playwright-core@1.60.0` (`apps/desktop/package.json`)
- License: Apache-2.0, **with an upstream `NOTICE` file**
- How it ships: bundled into the desktop application. Apache-2.0 section 4(d)
  requires the upstream `NOTICE` to be reproduced. The check script asserts that
  the bundled `playwright-core` `NOTICE` is present and non-empty.

### Ghostty terminal (libghostty-vt)

- Upstream: https://github.com/ghostty-org/ghostty
- Pinned commit: `9f62873bf195e4d8a762d768a1405a5f2f7b1697`
  (`native/libghostty-vt/VERSION`)
- License: MIT, Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors
- How it ships: vendored headers under `native/libghostty-vt/`; its license
  text is preserved at `native/libghostty-vt/LICENSE`.

### Resource monitor (Rust)

- Package: `native/resource-monitor`, license MIT, `publish = false`.
- Bundled Rust crates (from `native/resource-monitor/Cargo.lock`): `serde`
  (MIT OR Apache-2.0), `serde_json` (MIT OR Apache-2.0), `sysinfo` (MIT).
- How it ships: compiled binary bundled into the desktop/CLI artifacts.

### Brand and font assets

- `assets/` brand icons and logos are T3 Code project assets inherited from
  upstream; they are not covered by any separate grant to use T3 Code branding.
  See the Branding section below.
- `@expo-google-fonts/dm-sans` (SIL OFL-1.1) and
  `@expo-google-fonts/material-symbols` (Apache-2.0) are bundled font packages
  used by the mobile client.

## Dependency licenses requiring review

`pnpm licenses list` reports these non-permissive or compound licenses in the
production dependency graph. Each must be approved with a recorded disposition
before release; the check script enforces this via
`licensing/dependency-license-overrides.json`.

| Component                                               | Reported license                 | Disposition                                                                 |
| ------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------------------- |
| `@img/sharp-libvips-*`                                  | LGPL-3.0-or-later                | review: LGPL relink/source obligation for a bundled native library          |
| `@img/sharp-win32-x64`                                  | Apache-2.0 AND LGPL-3.0-or-later | review: same LGPL obligation                                                |
| `heic-to`                                               | LGPL-3.0                         | review: LGPL obligation if bundled                                          |
| `lightningcss*`                                         | MPL-2.0                          | review: file-level copyleft notice                                          |
| `jszip`                                                 | MIT OR GPL-3.0-or-later          | approved: elect MIT                                                         |
| `node-forge`                                            | BSD-3-Clause OR GPL-2.0          | approved: elect BSD-3-Clause                                                |
| `json-schema`                                           | AFL-2.1 OR BSD-3-Clause          | approved: elect BSD-3-Clause                                                |
| `pako`                                                  | MIT AND Zlib                     | approved: both permissive                                                   |
| `fb-dotslash`                                           | MIT OR Apache-2.0                | approved: elect MIT                                                         |
| `@cloudflare/workers-types`, `@cloudflare/unenv-preset` | MIT OR Apache-2.0                | approved: elect MIT                                                         |
| `@expo-google-fonts/material-symbols`                   | MIT AND Apache-2.0               | approved: both permissive                                                   |
| `@anthropic-ai/claude-agent-sdk`                        | proprietary terms of use         | excluded from release artifacts; Claude requires a separately installed SDK |
| `@yuku-parser/*`, `@yuku-codegen/*`                     | none found                       | **action required**: no license in the published package; confirm upstream  |

## Unlicensed or unknown

The check script fails on any production dependency whose license is missing or
outside the allowlist unless `licensing/dependency-license-overrides.json`
records an explicit, reviewed disposition. `@t3tools/mobile-review-diff-native`
and `@t3tools/mobile-terminal-native` are workspace packages and inherit the
repository license; they are recorded as such.

## Branding

This project does not use the T3 Code name, logo, or identity as its own. "T3
Code" and "T3 Tools Inc." remain the property of their respective owners.
Internal prototype branding for this fork is "Review Workspace Next". The
`assets/` icons are inherited upstream assets and are not a trademark grant.
