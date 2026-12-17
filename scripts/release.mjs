// Publishes the SDK packages to npm in dependency order: mp-types first, then mp-runtime and
// mp-client, which depend on it. A package whose version is already on npm is skipped, so the
// script can be run again after a failed or interrupted run.
//
//   npm login        (once per machine)
//   npm run release
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ORDER = ["mp-types", "mp-runtime", "mp-client"];
const run = (cmd) => execSync(cmd, { stdio: "inherit" });

run("npm run build");

for (const dir of ORDER) {
  const { name, version } = JSON.parse(readFileSync(`packages/${dir}/package.json`, "utf8"));
  let published = "";
  try {
    published = execSync(`npm view ${name}@${version} version`, { encoding: "utf8" }).trim();
  } catch {
    // Not on npm yet.
  }
  if (published === version) {
    console.log(`${name}@${version} is already on npm, skipped`);
    continue;
  }
  console.log(`publishing ${name}@${version}`);
  run(`npm publish -w ${name} --access public`);
}
