import { PublicKey } from "@solana/web3.js";

// Synthetic upstream payloads used only by tests.
export const liquidMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const address = (value) => new PublicKey(new Uint8Array(32).fill(value)).toBase58();
export const thinMint = address(9);
export const otherMint = address(10);
export const pool = address(11);
export const thinPool = address(12);

const metadata = [
  { address: liquidMint, name: "USD Coin", symbol: "USDC" },
  { address: thinMint, name: "Example Token", symbol: "TEST" },
];
const prices = { [liquidMint]: "1.0004", [thinMint]: "0.008448" };
const reserves = { [liquidMint]: "1539000", [thinMint]: "924" };
const tokenId = (mint) => `solana_${mint}`;

function trendingPool(address, mint) {
  return {
    attributes: {
      address,
      base_token_price_usd: prices[mint],
      reserve_in_usd: reserves[mint],
      price_change_percentage: { h24: mint === liquidMint ? "0.04" : "-6.2" },
    },
    relationships: { base_token: { data: { id: tokenId(mint) } } },
  };
}

export async function mockMarketFetch(url) {
  const parts = url.pathname.split("/");
  if (parts.at(-1) === "info") {
    const token = metadata.find(({ address }) => address === parts.at(-2));
    return token ? Response.json({ data: { attributes: token } }) : new Response(null, { status: 404 });
  }
  if (parts.at(-2) === "token_price") {
    return Response.json({
      data: { attributes: {
        token_prices: prices,
        total_reserve_in_usd: reserves,
        h24_volume_usd: { [liquidMint]: "1480000", [thinMint]: "354" },
      } },
    });
  }
  if (parts.at(-1) === "trending_pools") {
    return Response.json({
      data: [trendingPool(pool, liquidMint), trendingPool(address(13), liquidMint), trendingPool(thinPool, thinMint)],
      included: metadata.map((attributes) => ({ id: tokenId(attributes.address), attributes })),
    });
  }
  if (parts.at(-2) === "ohlcv") {
    const mint = parts.at(-3) === pool ? liquidMint : thinMint;
    const close = Number(prices[mint]);
    return Response.json({
      meta: { base: { address: mint } },
      data: { attributes: {
        ohlcv_list: [
          [1797192000, close, close, close, close, 700],
          [1797188400, close, close, close, close * 0.99, 400],
          [1797184800, close, close, close, close * 0.997, 600],
        ],
      } },
    });
  }
  throw new Error(`Unexpected mock endpoint ${url.pathname}`);
}
