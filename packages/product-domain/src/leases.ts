// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

export type LeaseKind = "writer" | "reader";

export interface WorktreeLease {
  readonly leaseId: string;
  readonly worktreePath: string;
  readonly kind: LeaseKind;
  readonly holderId: string;
  readonly acquiredAt: string;
  readonly heartbeatAt: string;
  readonly heartbeatToken: string;
  readonly releasedAt?: string | undefined;
}

export type LeaseError =
  | { readonly kind: "writer-held"; readonly worktreePath: string; readonly holderId: string }
  | { readonly kind: "unknown-lease"; readonly leaseId: string }
  | { readonly kind: "unknown-worktree"; readonly worktreePath: string }
  | { readonly kind: "bad-heartbeat-token"; readonly leaseId: string }
  | { readonly kind: "changed-identity"; readonly worktreePath: string };

export type AcquireResult =
  | { readonly ok: true; readonly lease: WorktreeLease }
  | { readonly ok: false; readonly error: LeaseError };

export interface LeaseRegistryState {
  readonly leases: ReadonlyArray<WorktreeLease>;
}

/**
 * Pure lease registry. Callers persist `toJSON()` across restarts and reload
 * with `fromJSON()` so exact worktree identity survives a daemon restart.
 */
export class LeaseRegistry {
  private readonly leases = new Map<string, WorktreeLease>();
  private readonly writerByPath = new Map<string, WorktreeLease>();
  private seq = 0;

  constructor(initial: LeaseRegistryState = { leases: [] }) {
    for (const lease of initial.leases) {
      if (lease.releasedAt) continue;
      this.leases.set(lease.leaseId, lease);
      if (lease.kind === "writer") {
        this.writerByPath.set(worktreeIdentity(lease.worktreePath), lease);
      }
    }
  }

  acquireWriter(worktreePath: string, holderId: string, now: string): AcquireResult {
    const key = worktreeIdentity(worktreePath);
    const existing = this.writerByPath.get(key);
    if (existing) {
      return {
        ok: false,
        error: { kind: "writer-held", worktreePath, holderId: existing.holderId },
      };
    }
    const lease: WorktreeLease = {
      leaseId: this.nextId(),
      worktreePath: canonicalPath(worktreePath),
      kind: "writer",
      holderId,
      acquiredAt: now,
      heartbeatAt: now,
      heartbeatToken: generateToken(),
    };
    this.leases.set(lease.leaseId, lease);
    this.writerByPath.set(key, lease);
    return { ok: true, lease };
  }

  acquireReader(worktreePath: string, holderId: string, now: string): AcquireResult {
    const key = worktreeIdentity(worktreePath);
    // Readers may coexist with other readers, never with a writer.
    const writer = this.writerByPath.get(key);
    if (writer) {
      return { ok: false, error: { kind: "writer-held", worktreePath, holderId: writer.holderId } };
    }
    const lease: WorktreeLease = {
      leaseId: this.nextId(),
      worktreePath: canonicalPath(worktreePath),
      kind: "reader",
      holderId,
      acquiredAt: now,
      heartbeatAt: now,
      heartbeatToken: generateToken(),
    };
    this.leases.set(lease.leaseId, lease);
    return { ok: true, lease };
  }

  heartbeat(leaseId: string, heartbeatToken: string, now: string): AcquireResult {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.releasedAt) {
      return { ok: false, error: { kind: "unknown-lease", leaseId } };
    }
    if (lease.heartbeatToken !== heartbeatToken) {
      return { ok: false, error: { kind: "bad-heartbeat-token", leaseId } };
    }
    const updated: WorktreeLease = { ...lease, heartbeatAt: now };
    this.leases.set(leaseId, updated);
    if (updated.kind === "writer") {
      this.writerByPath.set(worktreeIdentity(updated.worktreePath), updated);
    }
    return { ok: true, lease: updated };
  }

  release(leaseId: string, heartbeatToken: string, now: string): AcquireResult {
    const lease = this.leases.get(leaseId);
    if (!lease || lease.releasedAt) {
      return { ok: false, error: { kind: "unknown-lease", leaseId } };
    }
    if (lease.heartbeatToken !== heartbeatToken) {
      return { ok: false, error: { kind: "bad-heartbeat-token", leaseId } };
    }
    const updated: WorktreeLease = { ...lease, releasedAt: now };
    this.leases.set(leaseId, updated);
    if (updated.kind === "writer") {
      this.writerByPath.delete(worktreeIdentity(updated.worktreePath));
    }
    return { ok: true, lease: updated };
  }

  isWriterHeld(worktreePath: string): boolean {
    return this.writerByPath.has(worktreeIdentity(worktreePath));
  }

  isWorktreeKnown(worktreePath: string): boolean {
    for (const lease of this.leases.values()) {
      if (lease.releasedAt) continue;
      if (worktreeIdentity(lease.worktreePath) === worktreeIdentity(worktreePath)) return true;
    }
    return false;
  }

  writerHolderOf(worktreePath: string): string | undefined {
    return this.writerByPath.get(worktreeIdentity(worktreePath))?.holderId;
  }

  /** Reconcile a path spelling against the registry's canonical form. */
  reconcilePath(worktreePath: string): string {
    return canonicalPath(worktreePath);
  }

  toJSON(): LeaseRegistryState {
    return { leases: [...this.leases.values()] };
  }

  private nextId(): string {
    this.seq += 1;
    return `lease-${this.seq}`;
  }
}

export function canonicalPath(path: string): string {
  if (!path) return "";
  const normalized = /^[a-z]:[\\/]|^\\\\/iu.test(path)
    ? NodePath.win32.normalize(path)
    : NodePath.posix.normalize(path.replace(/\\/g, "/"));
  const slashed = normalized.replace(/\\/g, "/");
  return slashed === "/" || /^[a-z]:\/$/iu.test(slashed) ? slashed : slashed.replace(/\/+$/u, "");
}

/** Lexical identity; the host store also resolves filesystem links. */
export function worktreeIdentity(path: string): string {
  const canonical = canonicalPath(path);
  return /^[a-z]:\/|^\/\//iu.test(canonical) ? canonical.toLowerCase() : canonical;
}

export function generateToken(): string {
  return NodeCrypto.randomBytes(12).toString("hex");
}
