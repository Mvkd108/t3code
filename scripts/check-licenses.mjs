#!/usr/bin/env node
// Release license gate for Review Workspace Next.
//
// It fails (exit 1) when a production dependency has a license that is neither
// in the allowlist nor given an explicit reviewed disposition, and when a
// required notice or provenance marker is missing. See
// docs/internals/licensing.md and licensing/dependency-license-overrides.json.
//
// This is the "repeatable release check that fails on unapproved or unknown
// licenses" required by the provenance slice. It enumerates the production
// dependency graph with `pnpm licenses list --prod --json` rather than trusting
// a hand-maintained list, so a new dependency cannot slip in unnoticed.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(scriptDir, "..");

const args = new Set(process.argv.slice(2));
const asJson = args.has("--json");
const allowUnresolved = args.has("--allow-unresolved");

const overridesPath = NodePath.join(repoRoot, "licensing", "dependency-license-overrides.json");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readOverrides() {
  if (!NodeFS.existsSync(overridesPath)) {
    fail(`Missing override file: ${overridesPath}`);
  }
  return JSON.parse(NodeFS.readFileSync(overridesPath, "utf8"));
}

function listProductionDependencies() {
  let raw;
  try {
    raw = NodeChildProcess.execSync("pnpm licenses list --prod --json", {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    fail(
      "Could not run `pnpm licenses list --prod --json`. Install dependencies " +
        "first (vp i) and ensure pnpm is on PATH.\n" +
        String(error?.message ?? error),
    );
  }

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1) {
    fail("`pnpm licenses list --prod --json` did not return JSON.");
  }
  return JSON.parse(raw.slice(start, end + 1));
}

function classify(licenseLabel, overrides) {
  const trimmed = String(licenseLabel ?? "").trim();
  const accepted = overrides.acceptedLicenseExpressions;
  const acceptedMatch = Object.keys(accepted).find(
    (key) => key.toLowerCase() === trimmed.toLowerCase(),
  );
  if (acceptedMatch) {
    return accepted[acceptedMatch];
  }
  return null;
}

function noticeChecks() {
  const checks = [
    {
      path: "LICENSE",
      contains: ["MIT License", "T3 Tools Inc."],
      description: "T3 Code MIT license preserved verbatim",
    },
    {
      path: "LICENSE-APACHE",
      contains: ["Apache License", "Version 2.0", "Copyright 2026 Madhav"],
      description: "Apache-2.0 text for the fork's original additions",
    },
    {
      path: "NOTICE",
      contains: ["T3 Code", "Apache License"],
      description: "short attribution notice",
    },
    {
      path: "THIRD_PARTY_NOTICES.md",
      contains: ["agent-client-protocol", "playwright", "openai/codex", "libghostty"],
      description: "third-party inventory",
    },
    {
      path: "native/libghostty-vt/LICENSE",
      contains: ["MIT License", "Ghostty"],
      description: "vendored Ghostty license",
    },
    {
      path: "packages/effect-acp/src/_generated/schema.gen.ts",
      contains: ["Current ACP schema release: v0.11.3"],
      description: "ACP generated schema provenance",
    },
    {
      path: "packages/effect-codex-app-server/src/_generated/meta.gen.ts",
      contains: ["Upstream protocol ref: 678157acaa819d5510adfe359abb5d0392cfe461"],
      description: "Codex app-server generated schema provenance",
    },
  ];

  const forkPackages = [
    "packages/product-domain/package.json",
    "packages/product-store/package.json",
    "packages/harness/package.json",
    "packages/harness-t3/package.json",
  ];
  for (const pkg of forkPackages) {
    checks.push({
      path: pkg,
      contains: ['"license": "Apache-2.0"'],
      description: `${pkg} declares its license`,
    });
  }

  return checks;
}

function findPlaywrightNotice() {
  const pnpmDir = NodePath.join(repoRoot, "node_modules", ".pnpm");
  if (!NodeFS.existsSync(pnpmDir)) return null;
  const match = NodeFS.readdirSync(pnpmDir).find((entry) => entry.startsWith("playwright-core@"));
  if (!match) return null;
  return NodePath.join(pnpmDir, match, "node_modules", "playwright-core", "NOTICE");
}

function runNoticeChecks() {
  const results = [];
  for (const check of noticeChecks()) {
    const absolute = NodePath.join(repoRoot, check.path);
    if (!NodeFS.existsSync(absolute)) {
      results.push({ ok: false, description: check.description, detail: `missing ${check.path}` });
      continue;
    }
    const text = NodeFS.readFileSync(absolute, "utf8");
    const missing = check.contains.filter((needle) => !text.includes(needle));
    results.push({
      ok: missing.length === 0,
      description: check.description,
      detail: missing.length ? `missing markers: ${missing.join(", ")}` : check.path,
    });
  }

  const playwrightNotice = findPlaywrightNotice();
  if (!playwrightNotice || !NodeFS.existsSync(playwrightNotice)) {
    results.push({
      ok: false,
      description: "Playwright upstream NOTICE present",
      detail: "playwright-core NOTICE not found; run vp i",
    });
  } else {
    const text = NodeFS.readFileSync(playwrightNotice, "utf8").trim();
    results.push({
      ok: text.length > 0,
      description: "Playwright upstream NOTICE present and non-empty",
      detail: playwrightNotice.replace(repoRoot + "\\", "").replace(repoRoot + "/", ""),
    });
  }

  return results;
}

function main() {
  const overrides = readOverrides();
  const byLicense = listProductionDependencies();
  const packageOverrides = overrides.packageOverrides ?? {};

  const allowed = [];
  const review = [];
  const unresolved = [];

  for (const [licenseLabel, packages] of Object.entries(byLicense)) {
    const labelDisposition = classify(licenseLabel, overrides);
    for (const pkg of packages) {
      const override = packageOverrides[pkg.name];
      const disposition = override ?? labelDisposition;
      const record = {
        name: pkg.name,
        versions: pkg.versions,
        license: override?.license ?? pkg.license ?? licenseLabel,
        source: override?.source ?? pkg.homepage ?? "",
        note: override?.note ?? disposition?.note ?? "",
      };
      if (!disposition || disposition.action === "unresolved") {
        unresolved.push(record);
      } else if (disposition.action === "review") {
        review.push(record);
      } else {
        allowed.push(record);
      }
    }
  }

  const notices = runNoticeChecks();
  const failedNotices = notices.filter((notice) => !notice.ok);

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          allowed: allowed.length,
          review,
          unresolved,
          notices,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      `Production dependencies checked: ${allowed.length + review.length + unresolved.length}`,
    );
    console.log(
      `  allowed: ${allowed.length}   review: ${review.length}   unresolved: ${unresolved.length}`,
    );

    if (review.length > 0) {
      console.log("\nReviewed licenses with obligations:");
      for (const item of review) {
        console.log(`  - ${item.name}@${item.versions.join(",")} [${item.license}]`);
        if (item.note) console.log(`      ${item.note}`);
      }
    }

    if (unresolved.length > 0) {
      console.log("\nUnapproved or unknown licenses:");
      for (const item of unresolved) {
        console.log(`  - ${item.name}@${item.versions.join(",")} [${item.license}]`);
        if (item.source) console.log(`      source: ${item.source}`);
        if (item.note) console.log(`      ${item.note}`);
      }
    }

    if (failedNotices.length > 0) {
      console.log("\nMissing or incomplete notices:");
      for (const notice of failedNotices) {
        console.log(`  - ${notice.description}: ${notice.detail}`);
      }
    }
  }

  if (unresolved.length > 0 || failedNotices.length > 0) {
    if (allowUnresolved) {
      console.warn(
        "\nlicense gate: unresolved findings are present; passing because --allow-unresolved was set.",
      );
      return;
    }
    fail(
      `\nlicense gate FAILED: ${unresolved.length} unresolved dependency license(s), ` +
        `${failedNotices.length} notice problem(s).`,
    );
  }

  console.log("\nlicense gate passed.");
}

main();
