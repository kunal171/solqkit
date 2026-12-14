import { drawPriceChart } from "./price-chart.mjs";
import { attribution, formatUsd, marketRequest, stats, text } from "./token-review.mjs";

const refreshEveryMs = 60_000;
const percentage = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", maximumFractionDigits: 2 });
const change = (value) => Number.isFinite(value) ? `${percentage.format(value)}%` : "Unavailable";

function shortMint(mint) {
  return `${mint.slice(0, 6)}…${mint.slice(-4)}`;
}

export function startHotTokens(openReview) {
  const list = document.querySelector("#market-list");
  const detail = document.querySelector("#market-detail");
  const status = document.querySelector("#market-status");
  const refreshButton = document.querySelector("#market-refresh");
  const ranges = [...document.querySelectorAll("#chart-ranges button")];
  const canvas = document.querySelector("#market-chart");
  const chartStatus = document.querySelector("#chart-status");
  const credit = document.querySelector("#market-attribution");
  let tokens = [];
  let selected;
  let updatedAt;
  let range = "24h";
  let points = [];
  let chartRequest;
  let loading = false;
  let visible = false;

  function setPoints(data) {
    points = data;
    canvas.hidden = !points.length;
    if (points.length) {
      const first = formatUsd(points[0].close, true);
      const last = formatUsd(points.at(-1).close, true);
      canvas.setAttribute("aria-label", `${range} USD price history, from ${first} to ${last}`);
    }
    drawPriceChart(canvas, points);
  }
  new ResizeObserver(() => drawPriceChart(canvas, points)).observe(canvas);

  function renderList() {
    const focused = document.activeElement?.dataset?.mint;
    list.replaceChildren(...tokens.map((token) => {
      const button = text("button", "", "token-row");
      button.type = "button";
      button.dataset.mint = token.mint;
      button.setAttribute("aria-pressed", String(selected?.mint === token.mint));
      const description = text("span", "", "token-caption");
      description.append(
        text("strong", token.symbol ?? token.name ?? shortMint(token.mint)),
        text("small", token.name && token.symbol ? token.name : shortMint(token.mint)),
      );
      const values = text("span", "", "token-values");
      values.append(text("strong", formatUsd(token.priceUsd, true)), text(
        "small", change(token.change24h), token.change24h < 0 ? "down" : "up",
      ));
      button.append(description, values);
      button.addEventListener("click", () => { void choose(token); });
      return button;
    }));
    [...list.children].find((button) => button.dataset.mint === focused)?.focus({ preventScroll: true });
  }

  function renderDetails() {
    detail.hidden = !selected;
    if (!selected) return;
    document.querySelector("#market-name").textContent = selected.name ?? selected.symbol ?? "Unnamed token";
    document.querySelector("#market-mint").textContent = selected.mint;
    document.querySelector("#market-stats").replaceChildren(stats([
      ["Latest pool price", formatUsd(selected.priceUsd, true)],
      ["Pool liquidity", formatUsd(selected.liquidityUsd)],
      ["Pool 24h change", change(selected.change24h)],
    ]));
    credit.replaceChildren(attribution(updatedAt));
    for (const button of ranges) button.setAttribute("aria-pressed", String(button.dataset.range === range));
  }

  async function readChart(reset) {
    chartRequest?.abort();
    if (reset) setPoints([]);
    if (!selected) return;
    const controller = new AbortController();
    chartRequest = controller;
    const expected = selected;
    const query = new URLSearchParams({ mint: expected.mint, range });
    chartStatus.textContent = points.length ? "" : "Loading price history…";
    try {
      const result = await marketRequest(`pools/${expected.pool}/chart?${query}`, controller.signal);
      if (controller.signal.aborted) return;
      if (result.mint !== expected.mint || result.pool !== expected.pool) {
        throw new Error("CoinGecko returned price history for a different pool.");
      }
      setPoints(result.points);
      chartStatus.textContent = result.points.length ? "" : "No price history for this range.";
    } catch (error) {
      if (!controller.signal.aborted) {
        chartStatus.textContent = points.length ? `Showing the last chart. ${error.message}` : error.message;
      }
    }
  }

  async function choose(token) {
    const reset = selected?.pool !== token?.pool || selected?.mint !== token?.mint;
    selected = token;
    renderList();
    renderDetails();
    await readChart(reset);
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    if (!tokens.length) status.textContent = "Loading trending tokens…";
    try {
      const result = await marketRequest("hot");
      tokens = result.tokens;
      updatedAt = result.asOf;
      status.textContent = tokens.length ? "Prices refresh every minute while this tab is visible." : "No trending pools returned.";
      await choose(tokens.find(({ mint }) => mint === selected?.mint) ?? tokens[0]);
    } catch (error) {
      status.textContent = tokens.length ? `Showing the last prices. ${error.message}` : error.message;
    } finally {
      loading = false;
      refreshButton.disabled = false;
    }
  }

  for (const button of ranges) {
    button.addEventListener("click", () => {
      if (range === button.dataset.range) return;
      range = button.dataset.range;
      renderDetails();
      void readChart(true);
    });
  }
  document.querySelector("#market-review").addEventListener("click", () => {
    if (selected) openReview(selected.mint);
  });
  refreshButton.addEventListener("click", () => { void refresh(); });
  setInterval(() => {
    if (visible && !document.hidden) void refresh();
  }, refreshEveryMs);
  return (panel) => {
    visible = panel === "hot-panel";
    if (visible) void refresh();
  };
}
