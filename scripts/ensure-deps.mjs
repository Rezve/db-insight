// Runs before `npm run build` (see "prebuild" in package.json).
//
// The in-app updater pulls new code and rebuilds. Releases of the updater
// before MongoDB support ran only `git pull` and `npm run build`, with no
// install step, so a release that adds a dependency would fail to build on
// every install that updates itself. Because the old updater runs the *new*
// package.json's scripts, this hook lets those installs heal themselves: if a
// declared dependency is absent from node_modules, install before building.
//
// When everything is already present (a fresh `npm ci`, the Docker build) it
// does nothing.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const missing = Object.keys(pkg.dependencies ?? {}).filter(
  (name) => !existsSync(join(root, "node_modules", ...name.split("/"), "package.json"))
);

if (missing.length > 0) {
  console.log(`Installing missing dependencies: ${missing.join(", ")}`);
  execSync("npm install --no-audit --no-fund", { cwd: root, stdio: "inherit" });
}
