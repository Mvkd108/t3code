// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { worktreeIdentity } from "@review-workspace-next/product-domain";

/** Writer exclusion uses the physical host path, including junction/symlink aliases. */
export function hostWorktreeIdentity(path: string, platform: NodeJS.Platform): string {
  let resolved = NodePath.resolve(path);
  try {
    resolved = NodeFS.realpathSync.native(resolved);
  } catch (cause) {
    // Missing test/allocated paths still have a lexical identity. Other errors must fail closed.
    if (!(cause instanceof Error && "code" in cause && cause.code === "ENOENT")) throw cause;
  }
  return platform === "win32"
    ? worktreeIdentity(resolved).toLowerCase()
    : worktreeIdentity(resolved);
}
