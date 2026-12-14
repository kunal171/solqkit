import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarketApi } from "../examples/local-wallet/market-api.mjs";
import { liquidMint, mockMarketFetch, otherMint, pool, thinMint } from "../examples/local-wallet/market-fixture.mjs";

test("token review keeps Solana addresses exact and coalesces requests until refresh", async () => {
  const calls = [];
  let now = 1797192000000;
  const market = createMarketApi({
    apiKey: "test-key",
    plan: "pro",
    now: () => now,
    fetchImpl(url, options) {
      calls.push(url);
      assert.equal(url.host, "pro-api.coingecko.com");
      assert.equal(options.headers["x-cg-pro-api-key"], "test-key");
      assert.equal(url.searchParams.has("api_key"), false);
      return mockMarketFetch(url);
    },
  });
  const [first, second] = await Promise.all([market.review(liquidMint), market.review(liquidMint)]);
  assert.equal(first, second);
  assert.equal(first.mint, liquidMint);
  assert.equal(first.priceUsd, 1.0004);
  assert.equal(first.liquidityUsd, 1539000);
  assert.equal(calls.length, 2);
  now += 60_001;
  assert.notEqual((await market.review(liquidMint)).asOf, first.asOf);
  assert.equal(calls.length, 4);
  const unknown = await market.review(otherMint);
  assert.equal(unknown.mint, otherMint);
  assert.equal(unknown.name, null);
  assert.equal(unknown.priceUsd, null);
  assert.equal(unknown.liquidityUsd, null);
  assert.throws(() => market.review("something/not-a-mint"), /valid Solana address/);
});

test("hot tokens deduplicate ranked pools and chart quotes stay bound to the base mint", async () => {
  const calls = [];
  const market = createMarketApi({
    apiKey: "test-key",
    fetchImpl(url, options) {
      calls.push(url);
      assert.equal(url.host, "api.coingecko.com");
      assert.equal(options.headers["x-cg-demo-api-key"], "test-key");
      return mockMarketFetch(url);
    },
  });
  assert.deepEqual((await market.hot()).tokens.map(({ mint }) => mint), [liquidMint, thinMint]);
  const { points } = await market.chart(pool, liquidMint, "7d");
  assert.equal(points.at(-1).close, 1.0004);
  assert.ok(points[0].time < points.at(-1).time);
  assert.equal(calls.at(-1).searchParams.get("aggregate"), "4");
  assert.equal(calls.at(-1).searchParams.get("token"), "base");
  await assert.rejects(market.chart(pool, thinMint, "7d"), /another token/);
  assert.throws(() => market.chart(pool, liquidMint, "constructor"), /supported chart range/);
});

test("unconfigured and rate limited feeds fail without serving invented prices", async () => {
  await assert.rejects(createMarketApi().hot(), { status: 503 });
  const market = createMarketApi({
    apiKey: "test-key",
    fetchImpl: async () => new Response(null, { status: 429 }),
  });
  await assert.rejects(market.hot(), { status: 429, message: /rate limit/ });
});
