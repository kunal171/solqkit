import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { buildExtension } from "./demo.mjs";

const run = promisify(execFile);
const [destination] = process.argv.slice(2);
if (!destination?.endsWith(".zip")) {
  throw new Error("Usage: npm run package:extension -- /path/to/solqkit-chrome-demo.zip");
}

const workspace = await mkdtemp(join(tmpdir(), "solqkit-extension-package-"));
const folder = "solqkit-chrome-demo";
const archive = join(workspace, folder + ".zip");

try {
  // Package only the files Chrome loads from an unpacked extension.
  await buildExtension(join(workspace, folder));
  const files = ["manifest.json", "popup.html", "popup.js", "relay.js", "style.css", "wallet.js", "worker.js"];
  await run("zip", ["-X", "-q", archive, ...files.map((file) => join(folder, file))], { cwd: workspace });
  await copyFile(archive, resolve(destination), constants.COPYFILE_EXCL);
} finally {
  await rm(workspace, { recursive: true, force: true });
}
