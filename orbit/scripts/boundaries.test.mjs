import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { posix as path } from "node:path";
import test from "node:test";
import ts from "typescript";

const web = "orbit/apps/web";
const backend = "orbit/packages/backend";
const core = "orbit/packages/core";
const tooling = JSON.parse(readFileSync("package.json", "utf8")).devDependencies;

// Each folder can import its own files and the listed folders in its workspace.
// Shared code crosses workspaces only through the core package's public exports.
const folders = [
  [web, "src/lib"],
  [web, "src/ui", "src/lib"],
  [web, "src/features", "src/lib", "src/ui"],
  [web, "src/app", "src/features", "src/lib", "src/ui"],
  [backend, "src/lib"],
  [backend, "src/handlers", "src/lib"],
  [backend, "src/ops", "src/lib"],
  [backend, "scripts", "src"],
  [core, "."],
  ["orbit/infra", "lib"],
  ["orbit/infra", "scripts"],
  ["orbit/infra", "bin", "lib", "scripts"],
];

for (const [workspace, folder, ...allowed] of folders) {
  const root = path.join(workspace, folder);
  const local = [root, ...allowed.map(dir => path.join(workspace, dir))];
  const { dependencies = {}, devDependencies = {} } = JSON.parse(readFileSync(workspace + "/package.json", "utf8"));

  function permits(file, specifier) {
    if (specifier.startsWith(".") || specifier.startsWith("@/")) {
      const target = specifier.startsWith("@/")
        ? path.join(web, "src", specifier.slice(2))
        : path.join(path.dirname(file), specifier);
      return local.some(dir => target === dir || target.startsWith(dir + "/"));
    }
    if (workspace === core) return false;
    if (isBuiltin(specifier)) return workspace !== web;
    const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    if (name === "web" || name === "@digital-content/backend" || name === "@digital-content/infra") return false;
    return Object.hasOwn(dependencies, name) ||
      Object.hasOwn(devDependencies, "@types/" + name) ||
      (folder === "scripts" && Object.hasOwn(tooling, name));
  }

  test(root + " respects import boundaries", () => {
    const violations = [];
    const files = globSync(root + "/**/*.{ts,tsx,js,mjs}");
    assert.ok(files.length, "No source files in " + root);
    for (const file of files) {
      if (file.includes(".test.") || file.includes("node_modules")) continue;
      const source = readFileSync(file, "utf8");
      for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
        if (!permits(file.replaceAll("\\", "/"), fileName)) violations.push(file + " imports " + fileName);
      }
    }
    assert.deepEqual(violations, []);
  });
}
