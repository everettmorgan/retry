import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const esm = await import("../dist/esm/index.js");
const cjs = require("../dist/cjs/index.js");

function assertApiSurface(mod, label) {
  assert.equal(typeof mod.retry, "function", `${label}: retry export missing`);
  assert.equal(typeof mod.TimeoutError, "function", `${label}: TimeoutError export missing`);
  assert.equal(
    typeof mod.UnretriableError,
    "function",
    `${label}: UnretriableError export missing`,
  );
  assert.equal(typeof mod.backoff, "object", `${label}: backoff namespace missing`);
  for (const name of ["exponential", "linear", "constant", "retryAfter"]) {
    assert.equal(typeof mod.backoff[name], "function", `${label}: backoff.${name} missing`);
  }
}

assertApiSurface(esm, "ESM");
assertApiSurface(cjs, "CJS");

async function runSample(mod) {
  let attempts = 0;
  return mod.retry(
    () => {
      attempts += 1;
      if (attempts < 2) {
        throw new Error("transient");
      }
      return "ok";
    },
    { retries: 2, backoff: mod.backoff.constant(0) },
  );
}

const [esmResult, cjsResult] = await Promise.all([runSample(esm), runSample(cjs)]);
assert.equal(esmResult, "ok");
assert.equal(cjsResult, "ok");

function collectFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

const relativeTsSpecifier =
  /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']\.\.?\/[^"']+\.ts["']/;

for (const dtsPath of ["dist/esm/index.d.ts", "dist/cjs/index.d.ts"]) {
  const content = fs.readFileSync(dtsPath, "utf8");
  assert.ok(content.includes(".js"), `${dtsPath} should reference .js specifiers`);
}

for (const file of collectFiles(path.resolve("dist"))) {
  if (file.endsWith(".js") || file.endsWith(".d.ts")) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      relativeTsSpecifier.test(content),
      false,
      `${path.relative(".", file)} still contains a relative .ts specifier`,
    );
  }
}
