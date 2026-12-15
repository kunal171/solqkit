import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import next from "next";

const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const receiptPath = /^\/(?:enrollments|withdrawals)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash = (value) => createHash("sha256").update(value).digest();
const env = process.env;
const endpoint = `${env.SOLQKIT_BASE_PATH || ""}/api/sponsor`;
const origin = env.SOLQKIT_ORIGIN ?? "http://localhost:4173";
const port = Number(env.SOLQKIT_PILOT_PORT ?? 4173);
const upstream = new URL(env.SOLQKIT_SPONSOR_URL ?? "http://127.0.0.1:4180");
const appToken = env.SOLQKIT_SPONSOR_APP_TOKEN ?? "";
const password = env.SOLQKIT_PILOT_PASSWORD ?? "";
const bodyLimit = 2048;

if (env.SOLQKIT_SPONSORED_DEMO !== "true" || !tokenFormat.test(appToken) ||
  !tokenFormat.test(password) || appToken === password ||
  !Number.isInteger(port) || port < 1 || port > 65535 ||
  upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1" || upstream.href !== upstream.origin + "/") {
  throw new Error("Configure the sponsored starter, distinct pilot credentials, and a loopback sponsor.");
}

// Basic authentication gates the pilot. The sponsor's app token only travels upstream.
const expected = hash(`Basic ${Buffer.from(`pilot:${password}`).toString("base64")}`);
const app = next({ dev: false, hostname: "127.0.0.1", port });
await app.prepare();
const handle = app.getRequestHandler();

function json(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
  }).end(JSON.stringify(body));
}

async function proxySponsor(request, response, path) {
  const receipt = receiptPath.test(path);
  const read = request.method === "GET" && (path === "/deployment" || receipt);
  const write = (request.method === "PUT" && receipt) ||
    (request.method === "POST" && path === "/withdrawal-options");
  if (!(path === "/deployment" || path === "/withdrawal-options" || receipt)) {
    return json(response, 404, { error: "Sponsor route not found." });
  }
  if (!read && !write) return json(response, 405, { error: "Method not allowed." });
  let body;
  if (write) {
    if (request.headers.origin !== origin) return json(response, 403, { error: "Invalid sponsor request origin." });
    if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
      return json(response, 415, { error: "Send an application/json body." });
    }
    const parts = [];
    let size = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > bodyLimit) {
        request.resume();
        return json(response, 413, { error: "Sponsor request is too large." });
      }
      parts.push(chunk);
    }
    body = Buffer.concat(parts);
  }

  const headers = { Authorization: `Bearer ${appToken}` };
  if (write) headers["Content-Type"] = "application/json";
  const result = await fetch(upstream.origin + "/v1" + path, {
    method: request.method, headers, body, signal: AbortSignal.timeout(15000),
  });
  return json(response, result.status, await result.json());
}

const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
  response.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (!timingSafeEqual(hash(request.headers.authorization ?? ""), expected)) {
    response.setHeader("WWW-Authenticate", 'Basic realm="SolQKit pilot", charset="UTF-8"');
    return json(response, 401, { error: "Pilot credentials required." });
  }
  try {
    const path = new URL(request.url, origin).pathname;
    if (path === endpoint || path.startsWith(endpoint + "/")) {
      return await proxySponsor(request, response, path.slice(endpoint.length));
    }
    // Prevent CDN caches from sharing the authenticated pilot page.
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("Vary", "Authorization");
    await handle(request, response);
  } catch {
    if (response.headersSent) return response.destroy();
    return json(response, 503, { error: "The sponsor could not confirm this request." });
  }
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, "127.0.0.1", resolve);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => void app.close()));
}
console.log(`SolQKit sponsored starter listening on 127.0.0.1:${port}`);
