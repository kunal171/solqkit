import { copyFile, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import origins from "./origins.json" with { type: "json" };

const source = fileURLToPath(new URL(".", import.meta.url));
const browserBuild = { bundle: true, format: "iife", platform: "browser", target: "chrome111" };

/** Build a directory suitable for Chromium's Load unpacked action. */
export async function buildExtension(output) {
  await mkdir(output, { recursive: true });
  await Promise.all([
    build({
      ...browserBuild,
      entryPoints: ["worker", "wallet", "relay", "popup"].map((name) => path.join(source, `${name}.ts`)),
      outdir: output,
    }),
    ...["manifest.json", "popup.html", "style.css"].map((file) => copyFile(path.join(source, file), path.join(output, file))),
  ]);
}

/** Serve the same app on two exact origins to exercise grant isolation. */
export async function serveApps() {
  const [html, css, script] = await Promise.all([
    readFile(path.join(source, "app.html")),
    readFile(path.join(source, "style.css")),
    build({ ...browserBuild, entryPoints: [path.join(source, "app.ts")], write: false }),
  ]);
  const assets = new Map([
    ["/", [html, "text/html; charset=utf-8"]],
    ["/style.css", [css, "text/css; charset=utf-8"]],
    ["/app.js", [script.outputFiles[0].contents, "text/javascript; charset=utf-8"]],
  ]);
  const servers = [];
  const close = () => Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  try {
    for (const origin of origins) {
      const server = createServer((request, response) => {
        const asset = assets.get(request.url);
        if (request.method !== "GET" || !asset) return response.writeHead(404).end();
        const [body, type] = asset;
        return response.writeHead(200, { "Content-Type": type, "Content-Security-Policy": "default-src 'self'" }).end(body);
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(Number(new URL(origin).port), "127.0.0.1", resolve);
      });
      servers.push(server);
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { close, origins };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const extension = path.join(source, "dist");
  await buildExtension(extension);
  const { origins } = await serveApps();
  console.log(`Load unpacked from ${extension}`);
  console.log(`Test pages at ${origins.join(" and ")}`);
}
