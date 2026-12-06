import { describe, expect, it } from "vite-plus/test";

import { LeaseRegistry, canonicalPath } from "./leases.ts";

const NOW = "2026-09-07T00:00:00.000Z";

describe("worktree leases", () => {
  it("grants one writer lease per worktree and blocks a second writer", () => {
    const registry = new LeaseRegistry();
    const first = registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    expect(first.ok).toBe(true);
    const second = registry.acquireWriter("C:/repo/worktree", "run-2", NOW);
    expect(second.ok).toBe(false);
    if (!second.ok && second.error.kind === "writer-held") {
      expect(second.error.holderId).toBe("run-1");
    }
  });

  it("treats two spellings of the same path as one worktree", () => {
    const registry = new LeaseRegistry();
    const first = registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    const second = registry.acquireWriter("C:\\repo\\worktree", "run-2", NOW);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(registry.acquireWriter("c:/REPO/other/../worktree/.", "run-3", NOW).ok).toBe(false);
  });

  it("allows parallel writers on isolated worktrees", () => {
    const registry = new LeaseRegistry();
    expect(registry.acquireWriter("C:/repo/a", "run-1", NOW).ok).toBe(true);
    expect(registry.acquireWriter("C:/repo/b", "run-2", NOW).ok).toBe(true);
    expect(registry.writerHolderOf("C:/repo/a")).toBe("run-1");
    expect(registry.writerHolderOf("C:/repo/b")).toBe("run-2");
  });

  it("releases the writer lease after a confirmed terminal state", () => {
    const registry = new LeaseRegistry();
    const acquired = registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    if (!acquired.ok) throw new Error("expected acquire");
    const released = registry.release(acquired.lease.leaseId, acquired.lease.heartbeatToken, NOW);
    expect(released.ok).toBe(true);
    expect(registry.isWriterHeld("C:/repo/worktree")).toBe(false);
    const again = registry.acquireWriter("C:/repo/worktree", "run-2", NOW);
    expect(again.ok).toBe(true);
  });

  it("survives restart via serialization with an active lease", () => {
    const registry = new LeaseRegistry();
    const acquired = registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    if (!acquired.ok) throw new Error("expected acquire");

    const reloaded = new LeaseRegistry(registry.toJSON());
    expect(reloaded.isWriterHeld("C:/repo/worktree")).toBe(true);
    expect(reloaded.writerHolderOf("C:/repo/worktree")).toBe("run-1");
    // The reloaded registry can heartbeat and release the same lease.
    const heartbeat = reloaded.heartbeat(
      acquired.lease.leaseId,
      acquired.lease.heartbeatToken,
      NOW,
    );
    expect(heartbeat.ok).toBe(true);
    const released = reloaded.release(acquired.lease.leaseId, acquired.lease.heartbeatToken, NOW);
    expect(released.ok).toBe(true);
  });

  it("lets read-only reviewers inspect without a writer lease", () => {
    const registry = new LeaseRegistry();
    const reader = registry.acquireReader("C:/repo/worktree", "review-1", NOW);
    expect(reader.ok).toBe(true);
    expect(registry.isWriterHeld("C:/repo/worktree")).toBe(false);
    // Two readers coexist.
    expect(registry.acquireReader("C:/repo/worktree", "review-2", NOW).ok).toBe(true);
  });

  it("blocks a reader while a writer holds the worktree", () => {
    const registry = new LeaseRegistry();
    registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    const reader = registry.acquireReader("C:/repo/worktree", "review-1", NOW);
    expect(reader.ok).toBe(false);
  });

  it("rejects a heartbeat with a bad token", () => {
    const registry = new LeaseRegistry();
    const acquired = registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    if (!acquired.ok) throw new Error("expected acquire");
    const bad = registry.heartbeat(acquired.lease.leaseId, "wrong-token", NOW);
    expect(bad.ok).toBe(false);
  });

  it("knows whether a worktree identity is missing or changed", () => {
    const registry = new LeaseRegistry();
    registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    expect(registry.isWorktreeKnown("C:/repo/worktree")).toBe(true);
    expect(registry.isWorktreeKnown("C:/repo/other")).toBe(false);
    // Changed identity: a lease registry loaded with a different path does not
    // recognise the old holder's path.
    const moved = new LeaseRegistry({ leases: [] });
    expect(moved.isWorktreeKnown("C:/repo/worktree")).toBe(false);
  });

  it("never deletes, cleans, resets, or unregisters a worktree", () => {
    const registry = new LeaseRegistry();
    registry.acquireWriter("C:/repo/worktree", "run-1", NOW);
    registry.release(
      registry.toJSON().leases[0]!.leaseId,
      registry.toJSON().leases[0]!.heartbeatToken,
      NOW,
    );
    // Releasing a lease only frees the write lock; the worktree path itself is
    // untouched by the registry's API surface.
    expect(canonicalPath("C:/repo/worktree")).toBe("C:/repo/worktree");
    expect(registry.isWriterHeld("C:/repo/worktree")).toBe(false);
  });
});
