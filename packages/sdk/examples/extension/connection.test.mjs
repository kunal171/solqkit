import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { buildExtension, serveApps } from "./demo.mjs";

const demoAccount = "EuEthuzKZmbAmbtu13N1MnWgyJ7CfdyA5YQe6c1AggA9";

async function textIs(page, selector, expected) {
  await page.waitForFunction(({ selector, expected }) =>
    document.querySelector(selector)?.textContent === expected, { selector, expected }, { timeout: 8000 });
}

test("Wallet Standard asks each site for consent and propagates revocation", { timeout: 60_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "solqkit-extension-"));
  let demo;
  let context;
  t.after(async () => {
    try {
      await context?.close();
      await demo?.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const extension = join(directory, "extension");
  await buildExtension(extension);
  demo = await serveApps();
  const [one, two] = demo.origins;
  context = await chromium.launchPersistentContext(join(directory, "profile"), {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker", { timeout: 8000 });
  const popupUrl = new URL("popup.html", worker.url()).href;
  const first = await context.newPage();
  const second = await context.newPage();
  const popup = await context.newPage();
  await Promise.all([first.goto(one), second.goto(two), popup.goto(popupUrl)]);

  for (const page of [first, second]) {
    await textIs(page, "#status", "SolQKit is available");
    await textIs(page, "#account", "");
  }

  await first.getByRole("button", { name: "Connect SolQKit" }).click();
  await textIs(first, "#status", "Open SolQKit to approve this site.");
  await popup.getByRole("button", { name: `Reject ${one}` }).click();
  await textIs(first, "#status", "Connection declined");
  await textIs(first, "#account", "");

  await first.getByRole("button", { name: "Connect SolQKit" }).click();
  await popup.getByRole("button", { name: `Connect ${one}` }).click();
  await textIs(first, "#account", demoAccount);
  await textIs(second, "#account", "");

  // A grant survives a reload and is shared only with another tab on the
  // exact same origin. A different port is a different origin.
  const sameSite = await context.newPage();
  await sameSite.goto(one);
  await textIs(sameSite, "#account", demoAccount);
  await first.reload();
  await textIs(first, "#account", demoAccount);

  await second.getByRole("button", { name: "Connect SolQKit" }).click();
  await textIs(second, "#status", "Open SolQKit to approve this site.");
  await textIs(second, "#account", "");
  await popup.getByRole("button", { name: `Connect ${two}` }).click();
  await textIs(second, "#account", demoAccount);

  await first.getByRole("button", { name: "Disconnect" }).click();
  await textIs(first, "#account", "");
  await textIs(sameSite, "#account", "");
  await textIs(second, "#account", demoAccount);

  await popup.getByRole("button", { name: `Revoke ${two}` }).click();
  await textIs(second, "#account", "");
  await textIs(popup, "#connected", "No connected sites");
  assert.equal(await popup.getByRole("button", { name: /^Revoke/ }).count(), 0);

  await first.getByRole("button", { name: "Connect SolQKit" }).click();
  await popup.getByRole("button", { name: `Connect ${one}` }).waitFor();
  await first.goto(two);
  await popup.getByRole("button", { name: `Connect ${one}` }).click();
  await textIs(popup, "#status", "The requesting page is no longer open");
  await textIs(popup, "#connected", "No connected sites");
  await textIs(first, "#account", "");
});
