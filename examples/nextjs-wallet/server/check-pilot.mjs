import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [pilotUrl, passwordFile] = process.argv.slice(2);
if (!pilotUrl || !passwordFile) {
  throw new Error("Usage: node server/check-pilot.mjs <https://host/pilot/> <password-file>");
}
const pilot = new URL(pilotUrl);
assert.equal(pilot.protocol, "https:");
assert.equal(pilot.pathname.endsWith("/"), true, "Use a pilot URL ending in /.");
assert.equal(pilot.href, pilot.origin + pilot.pathname, "Use a URL without credentials, query, or fragment.");
const password = (await readFile(passwordFile, "utf8")).trim();
assert.ok(/^[A-Za-z0-9_-]{43}$/.test(password), "Invalid pilot password file.");

const authorization = "Basic " + Buffer.from("pilot:" + password).toString("base64");
const api = new URL("api/sponsor/deployment", pilot);

function request(url, options) {
  return fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15000), ...options });
}

function expectPrivate(response, status) {
  assert.equal(response.status, status, new URL(response.url).pathname);
  assert.match(response.headers.get("cache-control") ?? "", /\bno-store\b/i);
}

// Stop on public exposure before trying authenticated requests.
for (const url of [pilot, api]) {
  const response = await request(url);
  expectPrivate(response, 401);
  assert.match(response.headers.get("www-authenticate") ?? "", /^Basic /i);
  await response.body?.cancel();
}

const headers = { authorization };
const page = await request(pilot, { headers });
expectPrivate(page, 200);
const markup = await page.text();
const scriptPath = markup.match(/<script\b[^>]*\bsrc="([^"]+\.js)"/)?.[1];
assert.ok(scriptPath, "The pilot page must load a JavaScript bundle.");
const script = new URL(scriptPath, pilot);
assert.equal(script.origin, pilot.origin);
assert.ok(script.pathname.startsWith(pilot.pathname + "_next/"));
const bundle = await request(script, { headers });
expectPrivate(bundle, 200);
assert.match(bundle.headers.get("content-type") ?? "", /javascript/i);
await bundle.body?.cancel();
const publicBundle = await request(script);
expectPrivate(publicBundle, 401);
await publicBundle.body?.cancel();

const deployment = await request(api, { headers });
expectPrivate(deployment, 200);
const { cluster, origin, rpId } = await deployment.json();
assert.equal(cluster, "devnet");
assert.equal(origin, pilot.origin, "The WebAuthn origin must match the HTTPS origin.");
assert.equal(rpId, pilot.hostname);

const rejected = await request(new URL("api/sponsor/withdrawal-options", pilot), {
  method: "POST",
  headers: { ...headers, origin: "https://example.invalid", "content-type": "application/json" },
  body: "{}",
});
expectPrivate(rejected, 403);
await rejected.body?.cancel();
console.log("Devnet pilot passed access, cache, asset, origin, and sponsor checks.");
