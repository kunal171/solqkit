import { PublicKey } from "@solana/web3.js";

const network = "solana";
const marketPath = `onchain/networks/${network}`;
const ranges = {
  "24h": { timeframe: "hour", limit: 24 },
  "7d": { timeframe: "hour", aggregate: 4, limit: 42 },
  "30d": { timeframe: "day", limit: 30 },
};
const cacheLimit = 128;

class MarketError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function mintAddress(value) {
  try {
    if (typeof value === "string" && new PublicKey(value).toBase58() === value) return value;
  } catch {
    // Normalize invalid base58 and invalid address lengths into one error.
  }
  throw new MarketError(400, "Enter a valid Solana address.");
}

function finite(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function label(value) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : null;
}

/** Cache by the exact Solana address and share a pending request between callers. */
function marketCache(now) {
  const entries = new Map();
  return function cached(key, ttl, load) {
    const current = entries.get(key);
    if (current && current.expiresAt > now()) return current.result;
    entries.delete(key);
    if (entries.size >= cacheLimit) {
      const completed = [...entries].find(([, entry]) => entry.expiresAt !== Infinity);
      if (!completed) throw new MarketError(503, "The market data service is busy. Try again shortly.");
      entries.delete(completed[0]);
    }
    const entry = { expiresAt: Infinity, result: null };
    entry.result = Promise.resolve().then(load).then(
      (value) => {
        entry.expiresAt = now() + ttl;
        return value;
      },
      (error) => {
        entries.delete(key);
        throw error;
      },
    );
    entries.set(key, entry);
    return entry.result;
  };
}

/** Keep CoinGecko credentials and upstream URL selection on the demo server. */
export function createMarketApi({
  apiKey,
  plan = "demo",
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  const key = apiKey?.trim();
  const pro = plan === "pro";
  const base = pro ? "https://pro-api.coingecko.com/api/v3/" : "https://api.coingecko.com/api/v3/";
  const header = pro ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
  const cache = marketCache(now);
  const asOf = () => new Date(now()).toISOString();

  async function get(path, query = {}, allowMissing = false) {
    if (!key) throw new MarketError(503, "Set COINGECKO_API_KEY on the server to load market data.");
    const url = new URL(path, base);
    url.search = new URLSearchParams(query).toString();
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", [header]: key },
      signal: AbortSignal.timeout(6000),
      redirect: "error",
    });
    if (response.status === 404 && allowMissing) return null;
    if (response.status === 429) throw new MarketError(429, "CoinGecko rate limit reached. Try again shortly.");
    if (response.status === 401 || response.status === 403) {
      throw new MarketError(503, "Check the CoinGecko key and API plan in the server configuration.");
    }
    if (!response.ok) throw new MarketError(502, "CoinGecko market data is temporarily unavailable.");
    return response.json();
  }

  function review(address) {
    const mint = mintAddress(address);
    return cache(`token:${mint}`, 60_000, async () => {
      const [info, market] = await Promise.all([
        get(`${marketPath}/tokens/${mint}/info`, {}, true),
        get(`onchain/simple/networks/${network}/token_price/${mint}`, {
          include_24hr_vol: "true",
          include_total_reserve_in_usd: "true",
        }, true),
      ]);
      const detail = info?.data?.attributes;
      if (detail?.address && detail.address !== mint) {
        throw new MarketError(502, "CoinGecko returned another token for this mint.");
      }
      const data = market?.data?.attributes;
      return {
        mint,
        name: label(detail?.name),
        symbol: label(detail?.symbol),
        priceUsd: finite(data?.token_prices?.[mint]),
        liquidityUsd: finite(data?.total_reserve_in_usd?.[mint]),
        volumeUsd: finite(data?.h24_volume_usd?.[mint]),
        asOf: asOf(),
      };
    });
  }

  function hot() {
    return cache("hot", 60_000, async () => {
      const { data, included } = await get(`${marketPath}/trending_pools`, {
        include: "base_token",
        duration: "24h",
      });
      if (!Array.isArray(data)) throw new MarketError(502, "CoinGecko did not return a trending list.");
      const metadata = new Map((included ?? []).map(({ id, attributes }) => [id, attributes]));
      const tokens = new Map();
      for (const pool of data) {
        const detail = metadata.get(pool.relationships?.base_token?.data?.id);
        const address = detail?.address;
        const attributes = pool.attributes;
        if (!address || !attributes?.address || tokens.has(address)) continue;
        let mint, poolAddress;
        try {
          mint = mintAddress(address);
          poolAddress = mintAddress(attributes.address);
        } catch {
          continue;
        }
        tokens.set(mint, {
          mint,
          pool: poolAddress,
          name: label(detail.name),
          symbol: label(detail.symbol),
          priceUsd: finite(attributes.base_token_price_usd),
          liquidityUsd: finite(attributes.reserve_in_usd),
          change24h: finite(attributes.price_change_percentage?.h24),
        });
        if (tokens.size === 10) break;
      }
      return { tokens: [...tokens.values()], asOf: asOf() };
    });
  }

  function chart(address, token, range) {
    const pool = mintAddress(address);
    const mint = mintAddress(token);
    if (!Object.hasOwn(ranges, range)) throw new MarketError(400, "Choose a supported chart range.");
    const { timeframe, limit, aggregate = 1 } = ranges[range];
    return cache(`chart:${pool}:${mint}:${range}`, 60_000, async () => {
      const payload = await get(`${marketPath}/pools/${pool}/ohlcv/${timeframe}`, {
        limit: String(limit),
        aggregate: String(aggregate),
        token: "base",
        currency: "usd",
        include_empty_intervals: "true",
      }, true);
      if (!payload) return { mint, pool, points: [], asOf: asOf() };
      if (payload.meta?.base?.address !== mint) {
        throw new MarketError(502, "CoinGecko returned chart data for another token.");
      }
      const candles = payload.data?.attributes?.ohlcv_list;
      if (!Array.isArray(candles)) throw new MarketError(502, "CoinGecko did not return chart data.");
      // CoinGecko typically returns newest first. Use actual candle times to
      // place points, including pools with missing trading intervals.
      const points = candles.flatMap((candle) => {
        const time = finite(candle?.[0]);
        const close = finite(candle?.[4]);
        return Number.isInteger(time) && time > 0 && close !== null && close > 0 ? [{ time, close }] : [];
      }).sort((first, second) => first.time - second.time);
      return { mint, pool, points, asOf: asOf() };
    });
  }

  return { review, hot, chart };
}

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

export async function serveMarket(request, response, market) {
  if (!request.url?.startsWith("/api/market/")) return false;
  if (request.method !== "GET") {
    json(response, 405, { error: "Use GET for market data." });
    return true;
  }
  try {
    const url = new URL(request.url, "http://localhost");
    const [, , , resource, address, action, extra] = url.pathname.split("/");
    if (resource === "hot" && address === undefined) json(response, 200, await market.hot());
    else if (resource === "tokens" && address && action === undefined) json(response, 200, await market.review(address));
    else if (resource === "pools" && address && action === "chart" && extra === undefined) {
      json(response, 200, await market.chart(address, url.searchParams.get("mint"), url.searchParams.get("range") ?? "24h"));
    } else json(response, 404, { error: "Market route not found." });
  } catch (error) {
    const publicError = error instanceof MarketError ? error
      : new MarketError(502, "CoinGecko market data is temporarily unavailable.");
    json(response, publicError.status, { error: publicError.message });
  }
  return true;
}
