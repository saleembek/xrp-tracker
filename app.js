// Crypto Tracker (XRP, Bitcoin, Dogecoin, Litecoin, Shiba Inu, Cardano)
// - Live price: Coinbase WebSocket (every trade, no key)
// - Charts, % changes, stats, compare: Coinbase REST (no key), one source for every number
// - News: news.json in this repo, refreshed every 30 min by a GitHub Action (no key)

const API = "https://api.exchange.coinbase.com/products";
const LIVE_WS = "wss://ws-feed.exchange.coinbase.com";
const NEWS_FILE = "news.json";

const REFRESH_MS = 60_000;      // stats, % changes, long charts, news
const FAST_REFRESH_MS = 15_000; // short charts (1m to 4H) re-synced from Coinbase
const NEWS_DAYS = 14;
const NEW_BADGE_HOURS = 2;

// Chart ranges. gran = Coinbase candle size in seconds (max 300 candles a request);
// gran 0 = built from individual trades (the 1-minute view).
const RANGES = [
  { key: "1m", label: "1m", span: 60, gran: 0, cache: 5_000 },
  { key: "15m", label: "15m", span: 900, gran: 60, cache: 15_000 },
  { key: "30m", label: "30m", span: 1_800, gran: 60, cache: 15_000 },
  { key: "1h", label: "1H", span: 3_600, gran: 60, cache: 20_000 },
  { key: "4h", label: "4H", span: 14_400, gran: 60, cache: 30_000 },
  { key: "24h", label: "24H", span: 86_400, gran: 300, cache: 60_000 },
  { key: "7d", label: "7D", span: 604_800, gran: 3_600, cache: 300_000 },
  { key: "14d", label: "14D", span: 1_209_600, gran: 3_600, cache: 300_000 },
  { key: "30d", label: "30D", span: 2_592_000, gran: 21_600, cache: 600_000 },
  { key: "1y", label: "1Y", span: 31_536_000, gran: 86_400, cache: 3_600_000 },
];
const range = (key) => RANGES.find((r) => r.key === key);
const isShort = (key) => range(key).span <= 14_400; // these follow live trades

const COINS = [
  { id: "XRP", name: "XRP", color: "#58a6ff" },
  { id: "BTC", name: "Bitcoin", color: "#f7931a" },
  { id: "DOGE", name: "Dogecoin", color: "#e3c73b" },
  { id: "LTC", name: "Litecoin", color: "#b0b8c4" },
  { id: "SHIB", name: "Shiba Inu", color: "#e05ad6" },
  { id: "ADA", name: "Cardano", color: "#3dd6c6" },
];
const coinInfo = (id) => COINS.find((c) => c.id === id);

// [label, which range's data to look in, how far back in seconds]
const CHANGE_PERIODS = [
  ["1H", "24h", 3_600],
  ["24H", "24h", 86_400],
  ["7D", "14d", 7 * 86_400],
  ["14D", "14d", 14 * 86_400],
  ["30D", "30d", 30 * 86_400],
  ["1Y", "1y", 365 * 86_400],
];

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

function store(key, value) {
  try { localStorage.setItem("xrpTracker." + key, JSON.stringify(value)); } catch {}
}
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem("xrpTracker." + key)) ?? fallback; } catch { return fallback; }
}
// Price with sensible digits for any coin: $44,474.12 · $41.20 · $0.7651 · $0.000003180
function fmtPrice(n) {
  if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return "$" + n.toLocaleString("en-US", { minimumSignificantDigits: 4, maximumSignificantDigits: 4 });
}
// Shorter version for chart axis labels
function fmtAxisPrice(n, step) {
  if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: step < 1 ? 2 : 0 });
  const decimals = Math.max(0, Math.min(10, -Math.floor(Math.log10(step)) + 1));
  return "$" + n.toFixed(n >= 1 ? Math.min(decimals, 4) : decimals);
}
function fmtBig(n) {
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}
function trend(pct) {
  if (pct > 0.05) return { cls: "up", arrow: "▲" };
  if (pct < -0.05) return { cls: "down", arrow: "▼" };
  return { cls: "flat", arrow: "■" };
}
function fmtPct(pct) {
  return (pct > 0 ? "+" : "") + pct.toFixed(2) + "%";
}
function timeAgo(ms) {
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
function dayLabel(ms) {
  const d = new Date(ms), today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
// Axis label: short, depends on how long the range is
function fmtTick(ms, span) {
  const d = new Date(ms);
  if (span <= 3_600) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(span <= 300 ? { second: "2-digit" } : {}) });
  if (span <= 86_400) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (span <= 2_592_000) return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return d.toLocaleDateString("en-US", { month: "short", year: "2-digit" });
}
// Tooltip: full date and time
function fmtFull(ms, span) {
  const d = new Date(ms);
  const date = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  if (span >= 31_536_000) return date; // daily candles: time means nothing
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(span <= 3_600 ? { second: "2-digit" } : {}) });
  return `${date} · ${time}`;
}
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
// Nice round step for axis lines, works from Bitcoin ($45,000) to Shiba ($0.000003)
function niceStep(rough) {
  const p = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= rough) || 10 * p;
}
// Point of a series nearest to a time
function nearest(points, t) {
  let best = points[0];
  for (const p of points) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  return best;
}

// ---------- Coinbase price history (cached) ----------
const cache = new Map(); // "XRP:7d" -> { at, points }

// Returns [[timeMs, price], ...] oldest first, covering the range.
async function getSeries(coinId, key) {
  const r = range(key);
  const id = `${coinId}:${key}`;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < r.cache) return hit.points;

  const endMs = Date.now();
  const startMs = endMs - r.span * 1000;
  let points;
  if (r.gran === 0) {
    // 1-minute view: individual trades
    const trades = await getJson(`${API}/${coinId}-USD/trades?limit=1000`);
    const all = trades.map((t) => [Date.parse(t.time), Number(t.price)]).sort((a, b) => a[0] - b[0]);
    points = all.filter((p) => p[0] >= startMs);
    // Start the line at the last price before the window (quiet coins may have no trades in it)
    const before = all.filter((p) => p[0] < startMs).pop() || points[0];
    if (before) points.unshift([startMs, before[1]]);
  } else {
    const rows = [];
    const chunk = r.gran * 300 * 1000;
    for (let from = startMs; from < endMs; from += chunk) {
      const to = Math.min(from + chunk, endMs);
      const url = `${API}/${coinId}-USD/candles?granularity=${r.gran}` +
        `&start=${new Date(from).toISOString()}&end=${new Date(to).toISOString()}`;
      rows.push(...(await getJson(url)));
    }
    // Coinbase row: [time, low, high, open, close, volume]
    const seen = new Set();
    points = rows
      .filter((row) => !seen.has(row[0]) && seen.add(row[0]))
      .map((row) => [row[0] * 1000, row[4]])
      .sort((a, b) => a[0] - b[0]);
  }
  cache.set(id, { at: Date.now(), points });
  return points;
}

// ---------- chart component (used by every chart) ----------
// series: [{ name, color, width, points: [[timeMs, y, price]] }]
// kind "price": y is the price, one coin, shaded.  kind "pct": y is % change, many coins.
class Chart {
  constructor(el, kind, onHover) {
    this.el = el;
    this.kind = kind;
    this.onHover = onHover || (() => {});
    this.series = [];
    this.span = 86_400;
    this.hoverT = null;
    this.card = el.closest(".chart-card");
    el.innerHTML = `
      <div class="chart-head">
        <span class="h-left"></span>
        <span class="h-right"></span>
        <button class="expand" type="button" aria-label="Open chart full screen" title="Full screen">⤢</button>
      </div>
      <div class="plot"><svg></svg><div class="tip" hidden></div><div class="plot-msg"></div></div>`;
    this.plot = el.querySelector(".plot");
    this.svg = el.querySelector("svg");
    this.tip = el.querySelector(".tip");
    this.msg = el.querySelector(".plot-msg");

    el.querySelector(".expand").addEventListener("click", () => toggleBig(this.card));
    new ResizeObserver(() => this.draw()).observe(this.plot);

    const pick = (ev) => {
      if (!this.geom) return;
      const g = this.geom;
      const x = ev.clientX - this.plot.getBoundingClientRect().left;
      this.hoverT = Math.min(Math.max(g.tAt(x), g.t0), g.t1);
      this.draw();
    };
    this.plot.addEventListener("pointerdown", pick);
    this.plot.addEventListener("pointermove", (ev) => { if (ev.buttons || ev.pointerType === "mouse") pick(ev); });
    this.plot.addEventListener("pointerleave", (ev) => {
      if (ev.pointerType === "mouse") { this.hoverT = null; this.draw(); }
    });
  }

  set(series, span, message = "") {
    this.series = series.filter((s) => s.points.length);
    if (span !== this.span) this.hoverT = null;
    this.span = span;
    this.message = message;
    this.draw();
  }

  draw() {
    const w = this.plot.clientWidth, h = this.plot.clientHeight;
    const all = this.series.flatMap((s) => s.points);
    this.msg.textContent = all.length ? "" : this.message || "Loading…";
    if (!w || !h || !all.length) { this.svg.innerHTML = ""; this.tip.hidden = true; this.geom = null; this.head("", ""); return; }

    const ys = all.map((p) => p[1]);
    let min = Math.min(...ys), max = Math.max(...ys);
    if (this.kind === "pct") { min = Math.min(min, 0); max = Math.max(max, 0); }
    if (max - min < (this.kind === "pct" ? 0.5 : Math.abs(max) * 1e-4 || 1e-9)) {
      const pad = this.kind === "pct" ? 0.25 : Math.abs(max) * 5e-5 || 1e-9;
      min -= pad; max += pad;
    }
    const step = niceStep((max - min) / 4);
    const label = (v) => this.kind === "pct" ? `${v > 0 ? "+" : ""}${+v.toFixed(2)}%` : fmtAxisPrice(v, step);
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(v);
    const padR = Math.max(...ticks.map((v) => label(v).length)) * 6.6 + 10;
    const padL = 2, padT = 10, padB = 20;
    const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0]));
    const x = (t) => padL + ((t - t0) / (t1 - t0 || 1)) * (w - padL - padR);
    const y = (v) => padT + (1 - (v - min) / (max - min)) * (h - padT - padB);
    this.geom = { t0, t1, tAt: (px) => t0 + ((px - padL) / (w - padL - padR)) * (t1 - t0) };

    let out = "";
    for (const v of ticks) {
      const zero = this.kind === "pct" && Math.abs(v) < step / 1e6;
      out += `<line x1="${padL}" x2="${w - padR}" y1="${y(v)}" y2="${y(v)}" class="${zero ? "zero" : "grid"}"/>` +
        `<text x="${w - padR + 6}" y="${y(v) + 4}" class="axis">${label(v)}</text>`;
    }
    [t0, (t0 + t1) / 2, t1].forEach((t, i) => {
      const anchor = ["start", "middle", "end"][i];
      out += `<text x="${i === 2 ? w - padR : x(t)}" y="${h - 5}" text-anchor="${anchor}" class="axis">${fmtTick(t, this.span)}</text>`;
    });

    for (const s of this.series) {
      // price chart: green if up over the range, red if down (follows live trades)
      if (this.kind === "price") s.color = s.points.at(-1)[2] >= s.points[0][2] ? "#2ea043" : "#f85149";
      const d = s.points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
      if (this.kind === "price") {
        out += `<path d="${d}L${x(s.points.at(-1)[0])},${h - padB}L${x(s.points[0][0])},${h - padB}Z" fill="${s.color}" opacity="0.12"/>`;
      }
      out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round"/>`;
      if (s.points.length === 1) out += `<circle cx="${x(s.points[0][0])}" cy="${y(s.points[0][1])}" r="3" fill="${s.color}"/>`;
    }

    // tapped / hovered point: dot on each line + box with price and time
    if (this.hoverT != null) {
      const hits = this.series.map((s) => ({ s, p: nearest(s.points, this.hoverT) }));
      const hx = x(hits[0].p[0]);
      out += `<line x1="${hx}" x2="${hx}" y1="${padT}" y2="${h - padB}" class="cursor"/>`;
      for (const { s, p } of hits) {
        out += `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="5" fill="${s.color}" stroke="var(--bg)" stroke-width="2"/>`;
      }
      this.showTip(hits, hx, w);
    } else {
      this.tip.hidden = true;
    }
    this.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    this.svg.innerHTML = out;
    this.headline();
    this.onHover(this.hoverT);
  }

  showTip(hits, hx, w) {
    const when = fmtFull(hits[0].p[0], this.span);
    let body;
    if (this.kind === "price") {
      const p = hits[0].p, first = hits[0].s.points[0][2];
      const pct = ((p[2] - first) / first) * 100, t = trend(pct);
      body = `<b class="tip-price">${fmtPrice(p[2])}</b><span class="${t.cls}">${t.arrow} ${fmtPct(pct)} in range</span>`;
    } else {
      body = hits
        .slice().sort((a, b) => b.p[1] - a.p[1])
        .map(({ s, p }) => {
          const t = trend(p[1]);
          return `<div class="tip-row"><span class="dot" style="background:${s.color}"></span>${escapeHtml(s.name)}
            <span>${fmtPrice(p[2])}</span><span class="${t.cls}">${fmtPct(p[1])}</span></div>`;
        }).join("");
    }
    this.tip.innerHTML = `<div class="tip-when">${when}</div>${body}`;
    this.tip.hidden = false;
    // keep the box beside the dot, flipping sides near the right edge
    const tw = this.tip.offsetWidth;
    const left = hx + 12 + tw > w ? Math.max(4, hx - 12 - tw) : hx + 12;
    this.tip.style.left = `${left}px`;
  }

  headline() {
    if (!this.series.length) return;
    if (this.kind === "price") {
      const prices = this.series[0].points.map((p) => p[2]);
      const pct = ((prices.at(-1) - prices[0]) / prices[0]) * 100, t = trend(pct);
      this.head(`Low ${fmtPrice(Math.min(...prices))} · High ${fmtPrice(Math.max(...prices))}`,
        `<span class="${t.cls}">${t.arrow} ${fmtPct(pct)}</span>`);
    } else {
      this.head("% change over range", `${fmtTick(this.geom.t0, this.span)} → ${fmtTick(this.geom.t1, this.span)}`);
    }
  }

  head(left, right) {
    this.el.querySelector(".h-left").innerHTML = left;
    this.el.querySelector(".h-right").innerHTML = right;
  }
}

// Full-screen chart: the whole card (range buttons + chart + legend) fills the screen
function toggleBig(card) {
  const big = card.classList.toggle("big");
  document.body.classList.toggle("no-scroll", big);
  const btn = card.querySelector(".expand");
  btn.textContent = big ? "✕" : "⤢";
  btn.setAttribute("aria-label", big ? "Close full screen" : "Open chart full screen");
}
document.addEventListener("keydown", (ev) => {
  const open = document.querySelector(".chart-card.big");
  if (ev.key === "Escape" && open) toggleBig(open);
});

// ---------- state ----------
let coin = coinInfo(load("coin", "XRP")) ? load("coin", "XRP") : "XRP"; // Price + News tabs
let priceRange = range(load("priceRange", "24h")) ? load("priceRange", "24h") : "24h";
let compareRange = range(load("compareRange", "7d")) ? load("compareRange", "7d") : "7d";
const livePrices = {};   // "XRP" -> { price, open24h } from the live feed, every coin
let currentPrice = null;
let liveOpen24h = null;
let market = null;       // { stats, series: { rangeKey: points } }
let history14d = [];     // selected coin, for news "since published"
let newsItems = [];
let newsUpdated = 0;

const priceChart = new Chart($("chart"), "price");
const compareChart = new Chart($("compare-chart"), "pct", (t) => renderLegend(t));

// ---------- tabs and range buttons ----------
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
      b.setAttribute("aria-selected", b === btn);
    });
    document.querySelectorAll(".panel").forEach((p) =>
      p.classList.toggle("active", p.id === btn.dataset.tab)
    );
    $("main-picker").hidden = btn.dataset.tab === "compare"; // coin row is for Price + News
    if (btn.dataset.tab === "compare") loadCompare();
  })
);

function renderRanges(containerId, current, onPick) {
  const box = $(containerId);
  box.innerHTML = RANGES.map((r) =>
    `<button class="range-btn ${r.key === current ? "active" : ""}" data-range="${r.key}">${r.label}</button>`
  ).join("");
  box.querySelectorAll(".range-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      box.querySelectorAll(".range-btn").forEach((b) => b.classList.toggle("active", b === btn));
      onPick(btn.dataset.range);
    })
  );
}
renderRanges("price-range", priceRange, (k) => { priceRange = k; store("priceRange", k); loadPriceChart(); });
renderRanges("compare-range", compareRange, (k) => { compareRange = k; store("compareRange", k); loadCompare(); });

// ---------- price, % changes, stats ----------
let lastShown = null;
function showPrice(price) {
  const el = $("price-now");
  el.textContent = fmtPrice(price);
  if (lastShown !== null && price !== lastShown) {
    el.classList.remove("flash-up", "flash-down");
    void el.offsetWidth;
    el.classList.add(price > lastShown ? "flash-up" : "flash-down");
  }
  lastShown = price;
}

// Price nearest a time, or null if the data doesn't reach back that far.
function closeAt(points, tsMs, key) {
  if (!points || !points.length) return null;
  if (tsMs < points[0][0] - range(key).gran * 1000) return null;
  return nearest(points, tsMs)[1];
}

function renderChanges() {
  if (!market || !currentPrice) return;
  $("changes").innerHTML = CHANGE_PERIODS.map(([label, key, back]) => {
    // 24H uses Coinbase's own 24h open, same as the Coinbase app
    const then = label === "24H"
      ? liveOpen24h || market.stats.open
      : closeAt(market.series[key], Date.now() - back * 1000, key);
    if (!then) return "";
    const pct = ((currentPrice - then) / then) * 100;
    const t = trend(pct);
    return `<div class="chip ${t.cls}"><span>${label}</span>${t.arrow} ${fmtPct(pct)}</div>`;
  }).join("");
}

function renderStats() {
  if (!market) return;
  const year = (market.series["1y"] || []).map((p) => p[1]);
  const rows = [
    ["24h high", fmtPrice(market.stats.high)],
    ["24h low", fmtPrice(market.stats.low)],
    ["24h volume (Coinbase)", fmtBig(market.stats.volume * (currentPrice || market.stats.last))],
    ["1-year high", year.length ? fmtPrice(Math.max(...year)) : "--"],
  ];
  $("stats").innerHTML = rows
    .map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`)
    .join("");
}

async function loadMarket() {
  const id = coin;
  try {
    const raw = await getJson(`${API}/${id}-USD/stats`);
    const stats = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)]));
    const series = {};
    for (const key of ["24h", "14d", "30d", "1y"]) {
      try { series[key] = await getSeries(id, key); } catch { series[key] = market?.series[key]; }
    }
    if (id !== coin) return; // user switched coin while this was loading
    market = { stats, series };
    if (!livePrices[id]) {
      currentPrice = stats.last;
      showPrice(currentPrice);
    }
    renderChanges();
    renderStats();
    $("updated").textContent = new Date().toLocaleTimeString();
  } catch {
    if (!market) $("changes").innerHTML = `<span class="meta">% changes loading… retrying next minute</span>`;
  }
}

// ---------- price chart ----------
async function loadPriceChart() {
  const key = priceRange, id = coin;
  priceChart.el.classList.add("loading");
  try {
    const pts = await getSeries(id, key);
    if (key !== priceRange || id !== coin) return;
    const points = pts.map(([t, p]) => [t, p, p]);
    const up = points.length && points.at(-1)[2] >= points[0][2];
    priceChart.set([{ name: coinInfo(id).name, color: up ? "#2ea043" : "#f85149", points }], range(key).span,
      key === "1m" ? "No trades yet in this minute" : "No data");
  } catch (e) {
    if (key === priceRange && id === coin) priceChart.set([], range(key).span, `Chart unavailable (${e.message}). Retrying…`);
  } finally {
    if (key === priceRange && id === coin) priceChart.el.classList.remove("loading");
  }
}

// ---------- live price (Coinbase WebSocket, all six coins) ----------
let liveConnected = false;
let retryMs = 2000;
let lastChangesRender = 0;
let lastLiveDraw = 0;

function setLive(on) {
  liveConnected = on;
  $("live").className = "live " + (on ? "on" : "off");
  $("live").textContent = on ? "● LIVE" : "● reconnecting…";
}

// Add a live trade to a short chart, keeping only the range's time window.
function pushLive(points, t, y, price, spanMs) {
  if (!points.length || t <= points.at(-1)[0]) return;
  points.push([t, y, price]);
  const start = t - spanMs;
  let cut = 0;
  while (cut < points.length - 1 && points[cut + 1][0] < start) cut++;
  if (cut) {
    const carry = points[cut];
    points.splice(0, cut + 1, [start, carry[1], carry[2]]);
  }
}

function onLiveTrade(id, price) {
  const now = Date.now();
  const throttle = now - lastLiveDraw > 1000;
  if (id === coin && isShort(priceRange) && priceChart.series.length) {
    pushLive(priceChart.series[0].points, now, price, price, range(priceRange).span * 1000);
    if (throttle) priceChart.draw();
  }
  if (isShort(compareRange) && $("compare").classList.contains("active")) {
    const s = compareChart.series.find((x) => x.id === id);
    if (s) {
      pushLive(s.points, now, ((price - s.base) / s.base) * 100, price, range(compareRange).span * 1000);
      if (throttle) compareChart.draw();
    }
  }
  if (throttle) lastLiveDraw = now;
}

function connectLive() {
  let ws;
  try { ws = new WebSocket(LIVE_WS); } catch { setLive(false); return; }
  ws.onopen = () => {
    retryMs = 2000;
    const products = COINS.map((c) => `${c.id}-USD`);
    ws.send(JSON.stringify({ type: "subscribe", product_ids: products, channels: ["ticker"] }));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type !== "ticker" || !msg.price) return;
    if (!liveConnected) setLive(true);
    const id = msg.product_id.replace("-USD", "");
    const price = Number(msg.price);
    livePrices[id] = { price, open24h: Number(msg.open_24h) || null };
    onLiveTrade(id, price);
    if (id !== coin) return;
    currentPrice = price;
    liveOpen24h = livePrices[id].open24h;
    showPrice(currentPrice);
    if (Date.now() - lastChangesRender > 1000) {
      lastChangesRender = Date.now();
      renderChanges();
    }
  };
  ws.onclose = () => {
    setLive(false);
    for (const k in livePrices) delete livePrices[k]; // stale once disconnected
    setTimeout(connectLive, retryMs);
    retryMs = Math.min(retryMs * 2, 60_000);
  };
  ws.onerror = () => ws.close();
}

// ---------- news ----------
async function loadHistory() {
  const id = coin;
  try {
    const pts = await getSeries(id, "14d");
    if (id === coin) history14d = pts;
  } catch { /* keep old */ }
}
// Selected coin's price closest to a time, or null if outside the 14-day history.
function priceAt(tsMs) {
  if (!history14d.length || tsMs < history14d[0][0] - 3_600_000) return null;
  return nearest(history14d, tsMs)[1];
}

function renderNews() {
  const cutoff = Date.now() - NEWS_DAYS * 86_400_000;
  const name = coinInfo(coin).name;
  const items = newsItems
    .filter((n) => n.published_on * 1000 >= cutoff && (n.coins || ["XRP"]).includes(coin))
    .sort((a, b) => b.published_on - a.published_on);

  $("news-count").textContent = items.length
    ? `${items.length} ${name} ${items.length === 1 ? "story" : "stories"} from the last ${NEWS_DAYS} days · news updated ${timeAgo(newsUpdated * 1000)}`
    : "";
  if (!items.length) {
    $("news-list").textContent = newsUpdated
      ? `No ${name} news yet. The news job adds stories every 30 minutes.`
      : "News is being collected for the first time. Check back in a few minutes.";
    return;
  }

  let lastDay = "";
  $("news-list").innerHTML = items
    .map((n) => {
      const pubMs = n.published_on * 1000;
      const day = dayLabel(pubMs);
      const header = day !== lastDay ? `<h3 class="day">${day}</h3>` : "";
      lastDay = day;

      const then = priceAt(pubMs);
      let impact = `<div class="impact flat">—<small>no data</small></div>`;
      if (then && currentPrice) {
        const pct = ((currentPrice - then) / then) * 100;
        const t = trend(pct);
        impact = `<div class="impact ${t.cls}">${t.arrow} ${fmtPct(pct)}<small>since published</small></div>`;
      }
      const isNew = Date.now() - pubMs < NEW_BADGE_HOURS * 3_600_000;
      return `${header}
        <a class="news-btn" href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">
          <div class="news-body">
            <div class="news-title">${isNew ? '<span class="badge-new">NEW</span>' : ""}${escapeHtml(n.title)}</div>
            <div class="news-meta">${escapeHtml(n.source || "")} · ${timeAgo(pubMs)}</div>
          </div>
          ${impact}
          <span class="chev" aria-hidden="true">›</span>
        </a>`;
    })
    .join("");
}

async function loadNews() {
  try {
    // cache-buster so phones don't keep an old copy
    const data = await getJson(`${NEWS_FILE}?t=${Math.floor(Date.now() / 60_000)}`);
    newsItems = Array.isArray(data.items) ? data.items : [];
    newsUpdated = data.updated || 0;
    renderNews();
  } catch (e) {
    if (!newsItems.length) $("news-list").innerHTML = `<span class="error">News unavailable (${escapeHtml(e.message)})</span>`;
  }
}

// ---------- compare ----------
let selected = new Set(load("compare", ["XRP", "BTC"]).filter(coinInfo));
let compareFailed = [];

function renderPicker() {
  $("coin-picker").innerHTML = COINS.map((c) => {
    const on = selected.has(c.id);
    return `<button class="coin-btn ${on ? "on" : ""}" data-coin="${c.id}"
      style="--c:${c.color}" aria-pressed="${on}">
      <span class="dot"></span>${c.name}${on ? " ✕" : " +"}</button>`;
  }).join("");
  document.querySelectorAll("#coin-picker .coin-btn").forEach((b) =>
    b.addEventListener("click", () => {
      const id = b.dataset.coin;
      selected.has(id) ? selected.delete(id) : selected.add(id);
      store("compare", [...selected]);
      renderPicker();
      loadCompare();
    })
  );
}

let compareToken = 0;
async function loadCompare() {
  const token = ++compareToken;
  const key = compareRange;
  const coins = COINS.filter((c) => selected.has(c.id));
  if (!coins.length) {
    compareFailed = [];
    compareChart.set([], range(key).span, "Tap one or more coins above to compare them.");
    return;
  }
  compareChart.el.classList.add("loading");
  const results = await Promise.all(
    coins.map(async (c) => {
      try {
        const pts = await getSeries(c.id, key);
        if (!pts.length) return null;
        const base = pts[0][1];
        return {
          id: c.id, name: c.name, color: c.color, base,
          width: c.id === coin ? 3 : 2, // your main coin drawn a bit thicker
          points: pts.map(([t, p]) => [t, ((p - base) / base) * 100, p]),
        };
      } catch {
        return { id: c.id, name: c.name, error: true };
      }
    })
  );
  if (token !== compareToken) return; // a newer request replaced this one
  compareChart.el.classList.remove("loading");
  compareFailed = results.filter((r) => r && r.error).map((r) => r.name);
  compareChart.set(results.filter((r) => r && !r.error), range(key).span, "No data yet. Retrying…");
}

function renderLegend(hoverT) {
  const rows = compareChart.series
    .map((s) => {
      const p = hoverT != null ? nearest(s.points, hoverT) : s.points.at(-1);
      return { s, pct: p[1], price: p[2] };
    })
    .sort((a, b) => b.pct - a.pct); // best performer first
  $("compare-legend").innerHTML =
    rows.map(({ s, pct, price }) => {
      const t = trend(pct);
      return `<div class="legend-row">
        <span class="dot" style="background:${s.color}"></span>
        <span class="legend-name">${escapeHtml(s.name)}</span>
        <span class="legend-price">${fmtPrice(price)}</span>
        <span class="legend-pct ${t.cls}">${t.arrow} ${fmtPct(pct)}</span>
      </div>`;
    }).join("") +
    (compareFailed.length ? `<p class="error">Couldn't load: ${compareFailed.map(escapeHtml).join(", ")}. Try again shortly.</p>` : "");
}

// ---------- main coin picker (Price + News tabs) ----------
function renderMainPicker() {
  $("main-picker").innerHTML = COINS.map((c) =>
    `<button class="coin-btn ${c.id === coin ? "on" : ""}" data-coin="${c.id}" style="--c:${c.color}"
      aria-pressed="${c.id === coin}" title="${c.name}"><span class="dot"></span>${c.id}</button>`
  ).join("");
  document.querySelectorAll("#main-picker .coin-btn").forEach((b) =>
    b.addEventListener("click", () => selectCoin(b.dataset.coin))
  );
  const name = coinInfo(coin).name;
  $("coin-label").textContent = `${coin} / USD`;
  $("news-coin").textContent = name;
  document.title = `${name} · Crypto Tracker`;
}

function selectCoin(id) {
  if (id === coin) return;
  coin = id;
  store("coin", id);
  market = null;
  history14d = [];
  lastShown = null;
  currentPrice = livePrices[id]?.price ?? null;
  liveOpen24h = livePrices[id]?.open24h ?? null;
  $("price-now").textContent = currentPrice ? fmtPrice(currentPrice) : "--";
  $("changes").innerHTML = `<span class="meta">Loading ${escapeHtml(coinInfo(id).name)}…</span>`;
  $("stats").innerHTML = "";
  priceChart.set([], range(priceRange).span, "Loading…");
  renderMainPicker();
  renderNews();
  loadMarket();
  loadPriceChart();
  loadHistory().then(renderNews);
  compareChart.series.forEach((s) => (s.width = s.id === coin ? 3 : 2));
  compareChart.draw();
}

// ---------- start ----------
async function refreshAll() {
  loadMarket();
  await loadHistory();
  loadPriceChart();
  await loadNews();
  if ($("compare").classList.contains("active")) loadCompare();
}

// Short charts also re-sync from Coinbase every 15s, in case live trades are missed
function refreshShort() {
  if (isShort(priceRange) && $("price").classList.contains("active")) loadPriceChart();
  if (isShort(compareRange) && $("compare").classList.contains("active")) loadCompare();
}

renderMainPicker();
renderPicker();
connectLive();
refreshAll();
setInterval(refreshAll, REFRESH_MS);
setInterval(refreshShort, FAST_REFRESH_MS);
