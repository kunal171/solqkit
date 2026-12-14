import { PublicKey } from "@solana/web3.js";
import { referenceMint } from "./test-mint.mjs";

const thinLiquidity = 10_000;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const preciseUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 6 });

export function formatUsd(value, precise = false) {
  if (value === null || !Number.isFinite(value)) return "Unavailable";
  return (precise ? preciseUsd : usd).format(value);
}

export async function marketRequest(route, signal) {
  const response = await fetch(`/api/market/${route}`, { signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Market data is unavailable.");
  return data;
}

export function tokenReview(mint, signal) {
  return marketRequest(`tokens/${encodeURIComponent(mint)}`, signal);
}

export function text(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

export function stats(entries) {
  const list = document.createElement("dl");
  list.className = "stats";
  for (const [name, value] of entries) {
    const metric = document.createElement("div");
    metric.append(text("dt", name), text("dd", value));
    list.append(metric);
  }
  return list;
}

export function attribution(asOf) {
  const row = document.createElement("p");
  row.className = "attribution";
  const link = text("a", "Powered by CoinGecko API", "coingecko-credit");
  link.href = "https://www.coingecko.com/api";
  row.append(link);
  if (asOf) row.append(` · Updated ${new Date(asOf).toLocaleTimeString()}`);
  return row;
}

export function renderTokenReview(container, data, { showMint = true } = {}) {
  const title = data.name ? `${data.name}${data.symbol ? ` · ${data.symbol}` : ""}` : "Token name unavailable";
  const nodes = [text("h3", title)];
  if (showMint) nodes.push(text("p", data.mint, "address"));
  nodes.push(stats([
    ["Token price", formatUsd(data.priceUsd, true)],
    ["Reported liquidity", formatUsd(data.liquidityUsd)],
    ["24h volume", formatUsd(data.volumeUsd)],
  ]));
  if (data.liquidityUsd !== null && data.liquidityUsd < thinLiquidity) {
    nodes.push(text("p", "Thin liquidity · reported reserves are below $10,000.", "notice"));
  }
  if (data.priceUsd === null || data.liquidityUsd === null) {
    nodes.push(text("p", "CoinGecko has incomplete market data for this mint.", "notice"));
  }
  nodes.push(attribution(data.asOf));
  container.replaceChildren(...nodes);
  container.hidden = false;
}

/** Review mainnet token metadata and market context without connecting a wallet. */
export function startTokenReview() {
  const form = document.querySelector("#token-form");
  const input = document.querySelector("#token-mint");
  const status = document.querySelector("#token-status");
  const result = document.querySelector("#token-result");
  input.value = referenceMint.toBase58();
  let active;

  function clear() {
    active?.abort();
    status.textContent = "";
    result.hidden = true;
  }
  input.addEventListener("input", clear);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    clear();
    const raw = input.value.trim();
    try {
      if (new PublicKey(raw).toBase58() !== raw) throw new Error();
    } catch {
      status.textContent = "Enter a valid Solana mint address.";
      return;
    }
    const controller = new AbortController();
    active = controller;
    status.textContent = "Loading market data…";
    try {
      const data = await tokenReview(raw, controller.signal);
      if (controller.signal.aborted) return;
      if (data.mint !== raw) throw new Error("The returned market data is for a different mint.");
      renderTokenReview(result, data);
      status.textContent = "";
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.message;
    }
  });
  return (mint) => {
    input.value = mint;
    form.requestSubmit();
  };
}
