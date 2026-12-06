import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { parseProductionDependencies } from "./check-licenses.mjs";

NodeTest.test(
  "an empty or malformed production inventory cannot establish release readiness",
  () => {
    for (const raw of ["{}", '{"MIT":[]}', '{"MIT":{}}', "not JSON"]) {
      NodeAssert.throws(() => parseProductionDependencies(raw));
    }
    const inventory = { MIT: [{ name: "fixture", versions: ["1.0.0"] }] };
    NodeAssert.deepEqual(parseProductionDependencies(JSON.stringify(inventory)), inventory);
  },
);
