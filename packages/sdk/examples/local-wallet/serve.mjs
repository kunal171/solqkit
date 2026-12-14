import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { origin, port, rpcPort, rpcUrl } from "./config.mjs";
import { createMarketApi, serveMarket } from "./market-api.mjs";

export async function serveDemo({
  market = createMarketApi({ apiKey: process.env.COINGECKO_API_KEY, plan: process.env.COINGECKO_API_PLAN }),
} = {}) {
  const [page, css, bundle] = await Promise.all([
    readFile(new URL("index.html", import.meta.url)),
    readFile(new URL("demo.css", import.meta.url)),
    build({
      entryPoints: [fileURLToPath(new URL("demo.mjs", import.meta.url))],
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: "es2022",
    }),
  ]);
  const assets = new Map([
    ["/", [page, "text/html; charset=utf-8"]],
    ["/demo.css", [css, "text/css; charset=utf-8"]],
    ["/demo.js", [bundle.outputFiles[0].contents, "text/javascript; charset=utf-8"]],
  ]);
  const server = createServer(async (req, res) => {
    if (await serveMarket(req, res, market)) return;
    const asset = assets.get(req.url);
    if (!asset || req.method !== "GET") {
      res.writeHead(404).end();
      return;
    }
    const [body, contentType] = asset;
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Security-Policy": `default-src 'self'; connect-src 'self' ${rpcUrl} ws://127.0.0.1:${rpcPort + 1}`,
      "X-Content-Type-Options": "nosniff",
    }).end(body);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await serveDemo();
  console.log(`SolQKit demo at ${origin}`);
}
