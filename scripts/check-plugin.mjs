import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

// Use the installed host compiler only for validation, never as a runtime dependency.
const cli = process.env.PASEO_CLI_DIRECTORY || resolve(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@getpaseo/cli");
const require = createRequire(pathToFileURL(resolve(cli, "package.json")));
const serverEntry = require.resolve("@getpaseo/server");
const compiler = await import(pathToFileURL(resolve(serverEntry, "..", "plugins/compiler.js")).href);
const directory = fileURLToPath(new URL("../", import.meta.url));
const built = await compiler.compileDirectoryPlugin(directory, "0.18.1");
if (!built.serverBundle || !built.clientBundle) throw new Error("Both plugin entries must compile.");
console.log(`Validated ${built.manifest.id}: client ${built.clientBundle.length} chars, server ${built.serverBundle.length} chars`);
