import { formatUsd } from "./token-review.mjs";

const timeLabel = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric" });

/** Draw the pool's actual close prices and space points by candle time. */
export function drawPriceChart(canvas, points) {
  if (!points.length || canvas.hidden) return;
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const ctx = canvas.getContext("2d");
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  ctx.scale(scale, scale);

  const first = points[0];
  const last = points.at(-1);
  const low = Math.min(...points.map(({ close }) => close));
  const high = Math.max(...points.map(({ close }) => close));
  const padding = Math.max((high - low) * 0.15, high * 0.00001);
  const yMin = Math.max(0, low - padding);
  const yMax = high + padding;
  const left = 5;
  const top = 12;
  const right = width - 84;
  const bottom = height - 32;
  const elapsed = Math.max(1, last.time - first.time);
  const x = ({ time }) => left + (right - left) * ((time - first.time) / elapsed);
  const y = ({ close }) => bottom - (bottom - top) * ((close - yMin) / (yMax - yMin));

  ctx.font = "11px system-ui";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#324449";
  ctx.fillStyle = "#aabcc2";
  for (let index = 0; index <= 4; index += 1) {
    const price = yMin + (yMax - yMin) * index / 4;
    const at = y({ close: price });
    ctx.beginPath();
    ctx.moveTo(left, at);
    ctx.lineTo(right, at);
    ctx.stroke();
    ctx.fillText(formatUsd(price, true), right + 6, at);
  }
  ctx.fillText(timeLabel.format(new Date(first.time * 1000)), left, bottom + 18);
  if (points.length > 1) {
    ctx.textAlign = "right";
    ctx.fillText(timeLabel.format(new Date(last.time * 1000)), right, bottom + 18);
  }

  const trace = () => {
    ctx.moveTo(x(first), y(first));
    for (const point of points.slice(1)) ctx.lineTo(x(point), y(point));
  };
  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, "#8ce4c947");
  fill.addColorStop(1, "#8ce4c900");
  ctx.beginPath();
  trace();
  ctx.lineTo(x(last), bottom);
  ctx.lineTo(x(first), bottom);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();

  ctx.beginPath();
  trace();
  ctx.strokeStyle = "#8ce4c9";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x(last), y(last), 3, 0, Math.PI * 2);
  ctx.fillStyle = "#8ce4c9";
  ctx.fill();
}
