import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const distDir = path.resolve("dist");
const tscBin = path.resolve("node_modules/typescript/bin/tsc");

fs.rmSync(distDir, { recursive: true, force: true });
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.esm.json"], { stdio: "inherit" });
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.cjs.json"], { stdio: "inherit" });

fs.writeFileSync(
  path.join(distDir, "esm", "package.json"),
  `${JSON.stringify({ type: "module" }, null, 2)}\n`,
  "utf8",
);
fs.writeFileSync(
  path.join(distDir, "cjs", "package.json"),
  `${JSON.stringify({ type: "commonjs" }, null, 2)}\n`,
  "utf8",
);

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

function rewriteDtsExtensions(filePath) {
  const original = fs.readFileSync(filePath, "utf8");
  const updated = original
    .replace(/(from\s+["']\.\.?\/[^"']+)\.ts(["'])/g, "$1.js$2")
    .replace(/(import\s*\(\s*["']\.\.?\/[^"']+)\.ts(["']\s*\))/g, "$1.js$2")
    .replace(/(import\s+["']\.\.?\/[^"']+)\.ts(["'])/g, "$1.js$2");
  if (updated !== original) {
    fs.writeFileSync(filePath, updated, "utf8");
  }
}

const files = collectFiles(distDir);
for (const file of files) {
  if (file.endsWith(".d.ts")) {
    rewriteDtsExtensions(file);
  }
}

const relativeTsSpecifier =
  /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']\.\.?\/[^"']+\.ts["']/;
for (const file of files) {
  if (file.endsWith(".js") || file.endsWith(".d.ts")) {
    const content = fs.readFileSync(file, "utf8");
    if (relativeTsSpecifier.test(content)) {
      throw new Error(`Found unrewritten relative .ts specifier in ${path.relative(".", file)}`);
    }
  }
}
