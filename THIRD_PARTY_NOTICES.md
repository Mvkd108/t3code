# Third-party notices

**Review Workspace Next** is a fork of **T3 Code**.

T3 Code is Copyright (c) 2026 T3 Tools Inc. and is licensed under the MIT
License. The full license text is preserved in `LICENSE` at the repository
root and is reproduced here for reference:

```text
MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## What this product reuses

T3 Code contributes, under the MIT license:

- Provider integrations (Codex, Claude, Cursor, Grok, OpenCode, Antigravity).
- Subscription-based authentication and environment auth.
- Sessions, threads, turns, and conversation state.
- Web, desktop, and mobile client surfaces.
- WebSocket RPC event streaming and the event-sourced orchestration engine.
- Durable commands, the decider, projectors, and reactors.
- Permission handling and provider approval normalization.
- Projects, worktrees, checkpoints, and Git integration.
- Remote-ready infrastructure (relay, tunnel, tailnet sharing).

## Where the fork diverges

The differentiated Review Workspace behavior is layered on top of the T3
foundation as modular extensions. See `docs/internals/fork-foundation.md` for
the exact upstream commit, remote configuration, and the upstream-sync
procedure.

## Branding

This project does not use the T3 Code name, logo, or identity as its own.
"T3 Code" and "T3 Tools Inc." remain the property of their respective owners.
Internal prototype branding for this fork is "Review Workspace Next".
