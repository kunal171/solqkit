import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { SponsorError } from "./errors.mjs";

const receiptRoute = /^\/v1\/(enrollments|withdrawals)\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
const bodyLimit = 2048;

function respond(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

async function requestJson(request) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new SponsorError(415, "Send an application/json body.");
  }
  const parts = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      throw new SponsorError(413, "Sponsor request is too large.");
    }
    parts.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
  } catch {
    throw new SponsorError(400, "Invalid JSON body.");
  }
}

export function sponsorHttpServer(service, apps, withdrawals) {
  return createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (request, response) => {
    try {
      const authorization = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? "");
      const app = authorization && apps.get(createHash("sha256").update(authorization[1]).digest("hex"));
      if (!app) throw new SponsorError(401, "A valid app credential is required.");
      if (request.method === "GET" && request.url === "/v1/deployment") {
        return respond(response, 200, await service.deployment());
      }
      if (request.method === "POST" && request.url === "/v1/withdrawal-options" && withdrawals) {
        return respond(response, 200, await withdrawals.options(await requestJson(request)));
      }
      const route = receiptRoute.exec(request.url ?? "");
      if (!route) throw new SponsorError(404, "Sponsor route not found.");
      const [, kind, id] = route;
      const operation = kind === "enrollments" ? service : withdrawals;
      if (!operation) throw new SponsorError(404, "Sponsor route not found.");
      if (request.method === "GET") return respond(response, 200, await operation.lookup(app, id));
      if (request.method === "PUT") {
        const result = await operation.submit(app, id, await requestJson(request));
        return respond(response, result.state === "pending" ? 202 : 200, result);
      }
      response.setHeader("Allow", "GET, PUT");
      throw new SponsorError(405, "Method not allowed.");
    } catch (error) {
      if (error instanceof SponsorError) return respond(response, error.status, { error: error.message });
      return respond(response, 503, { error: "Sponsorship is temporarily unavailable." });
    }
  });
}
