import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { localDeployment, port } from "./config.mjs";
import { checkDevnet, demoDeployment } from "./devnet.mjs";
import { createMarketApi, serveMarket } from "./market-api.mjs";

export async function serveDemo({
  deployment = localDeployment,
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
      define: { SOLQKIT_DEMO_DEPLOYMENT: JSON.stringify(deployment) },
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
      "Content-Security-Policy": `default-src 'self'; connect-src 'self' ${deployment.rpcUrl} ${deployment.wsUrl}`,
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
  const deployment = demoDeployment(process.env);
  if (deployment.cluster === "devnet") await checkDevnet(deployment);
  if (process.argv.includes("--preflight")) {
    if (deployment.cluster !== "devnet") throw new Error("Set SOLQKIT_DEMO_CLUSTER=devnet for the Devnet preflight");
    console.log(`Devnet program ${deployment.programId} is executable. Build and serve the wallet for ${deployment.origin}.`);
  } else {
    await serveDemo({ deployment });
    console.log(`SolQKit ${deployment.cluster} demo at ${deployment.origin}`);
  }
}
