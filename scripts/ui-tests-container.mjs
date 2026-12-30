import { execFileSync, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Run the interface tests in the image CI uses. The baselines depend on its
// browser, fonts and OS, so they do not match on other machines.
// Arguments go to Playwright, for example --update-snapshots or -g popup.
const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"))
  .packages["node_modules/@playwright/test"];
const installed = await readFile(new URL("../node_modules/@playwright/test/package.json", import.meta.url), "utf8")
  .then((text) => JSON.parse(text).version, () => "none");
if (installed !== version) {
  throw new Error(`Playwright ${version} is required, but node_modules has ${installed}. Run npm ci.`);
}

// Rootless Docker already maps the container's root to the current user.
const rootless = execFileSync("docker", ["info", "--format", "{{.SecurityOptions}}"], { encoding: "utf8" }).includes("rootless");
const user = rootless || !process.getuid ? [] : ["--user", `${process.getuid()}:${process.getgid()}`, "--env", "HOME=/tmp"];
const child = spawn("docker", [
  "run", "--rm", "--init", "--ipc=host", ...user,
  "--volume", `${root}:/work`, "--workdir", "/work",
  `mcr.microsoft.com/playwright:v${version}-noble`,
  "npm", "run", "test:ui", "--", ...process.argv.slice(2)
], { stdio: "inherit" });
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
