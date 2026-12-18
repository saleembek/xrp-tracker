// Crypto Tracker (XRP, Bitcoin, Dogecoin, Litecoin, Shiba Inu, Cardano)
// - Live price: Coinbase WebSocket (every trade, no key)
// - Charts + compare: Coinbase candles (no key)
// - % changes + stats: Coinbase too, so every number comes from one source
// - News: news.json in this repo, refreshed every 30 min by a GitHub Action (no key)

const CANDLES_URL = "https://api.exchange.coinbase.com/products";
const LIVE_WS = "wss://ws-feed.exchange.coinbase.com";
const NEWS_FILE = "news.json";

const REFRESH_MS = 60_000;
const NEWS_DAYS = 14;
const NEW_BADGE_HOURS = 2;

// Candle size (seconds) per range. Coinbase returns at most 300 candles per request.
const GRANULARITY = { 1: 300, 7: 3600, 14: 3600, 30: 21600, 365: 86400 };
const CACHE_MS = { 1: 60_000, 7: 300_000, 14: 300_000, 30: 600_000, 365: 3_600_000 };

const COINS = [
  { id: "XRP", name: "XRP", color: "#58a6ff" },
  { id: "BTC", name: "Bitcoin", color: "#f7931a" },
  { id: "DOGE", name: "Dogecoin", color: "#e3c73b" },
  { id: "LTC", name: "Litecoin", color: "#b0b8c4" },
  { id: "SHIB", name: "Shiba Inu", color: "#e05ad6" },
  { id: "ADA", name: "Cardano", color: "#3dd6c6" },
];

// [label, which candle range to look in, how far back in seconds]
const CHANGE_PERIODS = [
  ["1H", 1, 3_600],
  ["24H", 1, 86_400],
  ["7D", 14, 7 * 86_400],
  ["14D", 14, 14 * 86_400],
  ["30D", 30, 30 * 86_400],
  ["1Y", 365, 365 * 86_400],
];

const coinInfo = (id) => COINS.find((c) => c.id === id);
let coin = coinInfo(load("coin", "XRP")) ? load("coin", "XRP") : "XRP"; // coin on Price + News tabs
const livePrices = {}; // "XRP" -> { price, open24h } from the live feed, for every coin

let currentPrice = null;
let market = null;      // { stats, series: { days: points } } from Coinbase
let liveOpen24h = null;
let priceDays = 1;
let compareDays = 7;
let newsItems = [];
let newsUpdated = 0;

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

function fmtUsd(n, digits = 4) {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
// Price with sensible digits for any coin: $44,474.12 · $41.20 · $0.7651 · $0.000003180
function fmtPrice(n) {
  if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return "$" + n.toLocaleString("en-US", { minimumSignificantDigits: 4, maximumSignificantDigits: 4 });
}
function fmtCoin(n) {
  // Works for BTC ($44,000) down to SHIB ($0.00000317)
  if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (n >= 1) return "$" + n.toFixed(2);
  if (n >= 0.01) return "$" + n.toFixed(4);
  return "$" + n.toPrecision(3);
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
function fmtTime(ms, days) {
  const d = new Date(ms);
  return days <= 1
    ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString("en-US", { month: "short", day: "numeric", ...(days <= 14 ? { hour: "numeric" } : {}) });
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
function store(key, value) {
  try { localStorage.setItem("xrpTracker." + key, JSON.stringify(value)); } catch {}
}
function load(key, fallback) {
  try { return JSON.parse(localStorage.getItem("xrpTracker." + key)) ?? fallback; } catch { return fallback; }
}

// ---------- Coinbase candles (cached) ----------
const candleCache = new Map(); // "XRP:7" -> { at, points }

// Returns [[timeMs, closePrice], ...] oldest first.
async function getCandles(coin, days) {
  const key = `${coin}:${days}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS[days]) return hit.points;

  const gran = GRANULARITY[days];
  const end = Math.floor(Date.now() / 1000);
  const start = end - days * 86_400;
  const chunk = gran * 300;
  const rows = [];
  for (let from = start; from < end; from += chunk) {
    const to = Math.min(from + chunk, end);
    const url = `${CANDLES_URL}/${coin}-USD/candles?granularity=${gran}` +
      `&start=${new Date(from * 1000).toISOString()}&end=${new Date(to * 1000).toISOString()}`;
    rows.push(...(await getJson(url)));
  }
  // Coinbase row: [time, low, high, open, close, volume]
  const seen = new Set();
  const points = rows
    .filter((r) => !seen.has(r[0]) && seen.add(r[0]))
    .map((r) => [r[0] * 1000, r[4]])
    .sort((a, b) => a[0] - b[0]);
  candleCache.set(key, { at: Date.now(), points });
  return points;
}

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
      b.setAttribute("aria-selected", b === btn);
    });
    document.querySelectorAll(".panel").forEach((p) =>
      p.classList.toggle("active", p.id === btn.dataset.tab)
    );
    // the coin row applies to Price and News only
    $("main-picker").hidden = btn.dataset.tab === "compare";
    if (btn.dataset.tab === "compare") loadCompare();
  })
);

function wireRange(containerId, onPick) {
  const btns = document.querySelectorAll(`#${containerId} .range-btn`);
  btns.forEach((btn) =>
    btn.addEventListener("click", () => {
      btns.forEach((b) => b.classList.toggle("active", b === btn));
      onPick(Number(btn.dataset.days));
    })
  );
}
wireRange("price-range", (d) => { priceDays = d; loadPriceChart(); });
wireRange("compare-range", (d) => { compareDays = d; loadCompare(); });

// ---------- price display ----------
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

// Close price nearest a time, or null if the series doesn't reach back that far.
function closeAt(points, tsMs, days) {
  if (!points || !points.length) return null;
  if (tsMs < points[0][0] - GRANULARITY[days] * 1000) return null;
  let best = points[0];
  for (const p of points) if (Math.abs(p[0] - tsMs) < Math.abs(best[0] - tsMs)) best = p;
  return best[1];
}

function renderChanges() {
  if (!market || !currentPrice) return;
  $("changes").innerHTML = CHANGE_PERIODS.map(([label, days, back]) => {
    // 24H uses Coinbase's own 24h open, same as the Coinbase app
    const then = label === "24H"
      ? liveOpen24h || market.stats.open
      : closeAt(market.series[days], Date.now() - back * 1000, days);
    if (!then) return "";
    const pct = ((currentPrice - then) / then) * 100;
    const t = trend(pct);
    return `<div class="chip ${t.cls}"><span>${label}</span>${t.arrow} ${fmtPct(pct)}</div>`;
  }).join("");
}

function renderStats() {
  if (!market) return;
  const year = (market.series[365] || []).map((p) => p[1]);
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
    const raw = await getJson(`${CANDLES_URL}/${id}-USD/stats`);
    const stats = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Number(v)]));
    const series = {};
    for (const days of [1, 14, 30, 365]) {
      try { series[days] = await getCandles(id, days); } catch { series[days] = market?.series[days]; }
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

// ---------- live price (Coinbase WebSocket) ----------
let liveConnected = false;
let retryMs = 2000;
let lastChangesRender = 0;

function setLive(on) {
  liveConnected = on;
  $("live").className = "live " + (on ? "on" : "off");
  $("live").textContent = on ? "● LIVE" : "● reconnecting…";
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
    livePrices[id] = { price: Number(msg.price), open24h: Number(msg.open_24h) || null };
    if (id !== coin) return;
    currentPrice = livePrices[id].price;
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

// ---------- price chart (plain SVG) ----------
function drawPriceChart(points) {
  const el = $("chart");
  if (!points.length) { el.textContent = "No chart data"; return; }
  const W = 600, H = 180, pad = 4;
  const prices = points.map((p) => p[1]);
  const min = Math.min(...prices), max = Math.max(...prices);
  const t0 = points[0][0], t1 = points[points.length - 1][0];
  const x = (t) => pad + ((t - t0) / (t1 - t0 || 1)) * (W - pad * 2);
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (H - pad * 2);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const pct = ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100;
  const t = trend(pct);
  const color = pct >= 0 ? "var(--up)" : "var(--down)";
  el.innerHTML = `
    <div class="chart-head">
      <span>Low ${fmtPrice(min)} · High ${fmtPrice(max)}</span>
      <span class="${t.cls}">${t.arrow} ${fmtPct(pct)}</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <path d="${line} L${x(t1)},${H} L${x(t0)},${H} Z" fill="${color}" opacity="0.12"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

async function loadPriceChart() {
  const days = priceDays, id = coin;
  $("chart").classList.add("loading");
  try {
    const points = await getCandles(id, days);
    if (days === priceDays && id === coin) drawPriceChart(points);
  } catch (e) {
    if (days === priceDays) $("chart").innerHTML = `<span class="error">Chart unavailable (${escapeHtml(e.message)}). Retrying next minute.</span>`;
  } finally {
    if (days === priceDays) $("chart").classList.remove("loading");
  }
}

// ---------- news ----------
let history14d = [];
async function loadHistory() {
  const id = coin;
  try {
    const pts = await getCandles(id, 14);
    if (id === coin) history14d = pts;
  } catch { /* keep old */ }
}
// Selected coin's price closest to a time, or null if outside the 14-day history.
function priceAt(tsMs) {
  if (!history14d.length || tsMs < history14d[0][0] - 3_600_000) return null;
  let best = history14d[0];
  for (const p of history14d) if (Math.abs(p[0] - tsMs) < Math.abs(best[0] - tsMs)) best = p;
  return best[1];
}

function renderNews() {
  const cutoff = Date.now() - NEWS_DAYS * 86_400_000;
  const items = newsItems
    .filter((n) => n.published_on * 1000 >= cutoff && (n.coins || ["XRP"]).includes(coin))
    .sort((a, b) => b.published_on - a.published_on);

  $("news-count").textContent = items.length
    ? `${items.length} ${coinInfo(coin).name} ${items.length === 1 ? "story" : "stories"} from the last ${NEWS_DAYS} days · news updated ${timeAgo(newsUpdated * 1000)}`
    : "";
  if (!items.length) {
    $("news-list").textContent = newsUpdated
      ? `No ${coinInfo(coin).name} news yet. The news job adds stories every 30 minutes.`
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
let compareSeries = []; // [{coin, points:[[t, pct]], last, price}]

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
  const days = compareDays;
  const coins = COINS.filter((c) => selected.has(c.id));
  if (!coins.length) {
    compareSeries = [];
    $("compare-chart").innerHTML = `<span class="meta">Tap one or more coins above to compare them.</span>`;
    $("compare-legend").innerHTML = "";
    return;
  }
  $("compare-chart").classList.add("loading");
  const results = await Promise.all(
    coins.map(async (c) => {
      try {
        const pts = await getCandles(c.id, days);
        if (!pts.length) return null;
        const base = pts[0][1];
        return {
          coin: c,
          points: pts.map(([t, p]) => [t, ((p - base) / base) * 100, p]),
        };
      } catch {
        return { coin: c, error: true };
      }
    })
  );
  if (token !== compareToken) return; // a newer request replaced this one
  $("compare-chart").classList.remove("loading");
  compareSeries = results.filter((r) => r && !r.error);
  drawCompare();
  renderLegend(null, results.filter((r) => r && r.error).map((r) => r.coin.name));
}

function compareGeom() {
  const all = compareSeries.flatMap((s) => s.points);
  if (!all.length) return null;
  const W = 600, H = 240, padL = 4, padR = 44, padY = 10;
  let min = Math.min(0, ...all.map((p) => p[1])), max = Math.max(0, ...all.map((p) => p[1]));
  if (max - min < 1) { max += 0.5; min -= 0.5; }
  const t0 = Math.min(...all.map((p) => p[0])), t1 = Math.max(...all.map((p) => p[0]));
  return {
    W, H, padR, min, max, t0, t1,
    x: (t) => padL + ((t - t0) / (t1 - t0 || 1)) * (W - padL - padR),
    y: (v) => padY + (1 - (v - min) / (max - min)) * (H - padY * 2),
  };
}

// Point of a series nearest to a time
function nearest(points, t) {
  let best = points[0];
  for (const p of points) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  return best;
}

let compareGeomCache = null;

function drawCompare() {
  const el = $("compare-chart");
  const g = (compareGeomCache = compareGeom());
  if (!g) { el.innerHTML = `<span class="meta">No data yet. Retrying…</span>`; return; }
  const { W, H, padR, min, max, t0, t1, x, y } = g;

  // grid lines at nice % steps
  const step = [1, 2, 5, 10, 20, 50, 100].find((s) => (max - min) / s <= 6) || 200;
  let grid = "";
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) {
    grid += `<line x1="0" x2="${W - padR}" y1="${y(v)}" y2="${y(v)}" class="${v === 0 ? "zero" : "grid"}"/>
      <text x="${W - padR + 4}" y="${y(v) + 4}" class="axis">${v > 0 ? "+" : ""}${v}%</text>`;
  }
  const lines = compareSeries.map((s) => {
    const d = s.points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
    const w = s.coin.id === coin ? 3 : 2; // your main coin drawn a bit thicker
    return `<path d="${d}" fill="none" stroke="${s.coin.color}" stroke-width="${w}" vector-effect="non-scaling-stroke"/>`;
  }).join("");

  el.innerHTML = `
    <div class="chart-head"><span id="cmp-when">% change over range</span>
      <span>${fmtTime(t0, compareDays)} → ${fmtTime(t1, compareDays)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${lines}<g id="cmp-hover"></g></svg>`;

  // tap/drag to inspect: only the hover layer is redrawn, so dragging stays smooth
  const svg = el.querySelector("svg");
  const onMove = (ev) => {
    const r = svg.getBoundingClientRect();
    const svgX = Math.min(Math.max((ev.clientX - r.left) / r.width, 0), 1) * W;
    const t = t0 + ((svgX - 4) / (W - 4 - padR)) * (t1 - t0);
    setCompareHover(Math.min(Math.max(t, t0), t1));
  };
  svg.addEventListener("pointerdown", onMove);
  svg.addEventListener("pointermove", (ev) => { if (ev.buttons || ev.pointerType === "mouse") onMove(ev); });
  svg.addEventListener("mouseleave", () => setCompareHover(null));
}

function setCompareHover(t) {
  const g = compareGeomCache;
  if (!g) return;
  const layer = $("cmp-hover");
  if (t == null) {
    layer.innerHTML = "";
    $("cmp-when").textContent = "% change over range";
  } else {
    layer.innerHTML = `<line x1="${g.x(t)}" x2="${g.x(t)}" y1="0" y2="${g.H}" class="cursor" vector-effect="non-scaling-stroke"/>` +
      compareSeries.map((s) => {
        const p = nearest(s.points, t);
        return `<circle cx="${g.x(p[0])}" cy="${g.y(p[1])}" r="4" fill="${s.coin.color}"/>`;
      }).join("");
    $("cmp-when").textContent = fmtTime(t, compareDays);
  }
  renderLegend(t);
}

function renderLegend(hoverT, failed = []) {
  const rows = compareSeries
    .map((s) => {
      const p = hoverT != null ? nearest(s.points, hoverT) : s.points[s.points.length - 1];
      return { s, pct: p[1], price: p[2] };
    })
    .sort((a, b) => b.pct - a.pct); // best performer first
  $("compare-legend").innerHTML =
    rows.map(({ s, pct, price }) => {
      const t = trend(pct);
      return `<div class="legend-row">
        <span class="dot" style="background:${s.coin.color}"></span>
        <span class="legend-name">${s.coin.name}</span>
        <span class="legend-price">${fmtCoin(price)}</span>
        <span class="legend-pct ${t.cls}">${t.arrow} ${fmtPct(pct)}</span>
      </div>`;
    }).join("") +
    (failed.length ? `<p class="error">Couldn't load: ${failed.map(escapeHtml).join(", ")}. Try again shortly.</p>` : "");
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
  renderMainPicker();
  renderNews();
  loadMarket();
  loadPriceChart();
  loadHistory().then(renderNews);
  if ($("compare").classList.contains("active")) drawCompare(); // re-thicken main line
}

// ---------- start ----------
async function refreshAll() {
  loadMarket();
  await loadHistory();
  loadPriceChart();
  await loadNews();
  if ($("compare").classList.contains("active")) loadCompare();
}

renderMainPicker();
renderPicker();
connectLive();
refreshAll();
setInterval(refreshAll, REFRESH_MS);
