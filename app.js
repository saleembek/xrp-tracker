// XRP Tracker
// - Live price: Coinbase WebSocket (every trade, no key)
// - Changes, chart, history: CoinGecko (no key)
// - News: CryptoCompare (free key, entered in the app, stored in this browser only)

const MARKET_URL =
  "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=ripple" +
  "&price_change_percentage=1h,24h,7d,14d,30d,1y";
const HISTORY_URL = (days) =>
  `https://api.coingecko.com/api/v3/coins/ripple/market_chart?vs_currency=usd&days=${days}`;
const NEWS_URL = "https://min-api.cryptocompare.com/data/v2/news/?categories=XRP&lang=EN";
const LIVE_WS = "wss://ws-feed.exchange.coinbase.com";
const KEY_STORAGE = "xrpTracker.cryptocompareKey"; // saved only in this browser

const REFRESH_MS = 60_000;          // changes, chart, newest news
const HISTORY_REFRESH_MS = 600_000; // 14-day history used to price the news
const NEWS_DAYS = 14;
const NEWS_MAX_PAGES = 10;          // safety limit when paging back through news
const NEW_BADGE_HOURS = 2;

const CHANGE_PERIODS = [
  ["1H", "price_change_percentage_1h_in_currency"],
  ["24H", "price_change_percentage_24h_in_currency"],
  ["7D", "price_change_percentage_7d_in_currency"],
  ["14D", "price_change_percentage_14d_in_currency"],
  ["30D", "price_change_percentage_30d_in_currency"],
  ["1Y", "price_change_percentage_1y_in_currency"],
];

let currentPrice = null;
let market = null;       // latest CoinGecko market data
let liveOpen24h = null;  // from Coinbase, for a live 24H change
let history14d = [];     // [[timestampMs, price], ...]
let historyLoadedAt = 0;
let chartDays = 1;
const chartCache = {};   // days -> { at, prices }
let newsById = new Map();
let newsFullLoaded = false;

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

function fmtUsd(n, digits = 4) {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function fmtBig(n) {
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  return "$" + n.toLocaleString("en-US");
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
function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
// Price closest to a given time. Null if outside the history range.
function priceAt(tsMs) {
  if (!history14d.length || tsMs < history14d[0][0]) return null;
  let best = history14d[0];
  for (const p of history14d) {
    if (Math.abs(p[0] - tsMs) < Math.abs(best[0] - tsMs)) best = p;
  }
  return best[1];
}
async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
  })
);
document.querySelectorAll(".range-btn").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".range-btn").forEach((b) => b.classList.toggle("active", b === btn));
    chartDays = Number(btn.dataset.days);
    loadChart();
  })
);

// ---------- price display ----------
let lastShown = null;
function showPrice(price) {
  const el = $("price-now");
  el.textContent = fmtUsd(price);
  if (lastShown !== null && price !== lastShown) {
    el.classList.remove("flash-up", "flash-down");
    void el.offsetWidth; // restart animation
    el.classList.add(price > lastShown ? "flash-up" : "flash-down");
  }
  lastShown = price;
}

function renderChanges() {
  if (!market) return;
  $("changes").innerHTML = CHANGE_PERIODS.map(([label, field]) => {
    let pct = market[field];
    if (label === "24H" && liveOpen24h && currentPrice) {
      pct = ((currentPrice - liveOpen24h) / liveOpen24h) * 100; // live
    }
    if (pct == null) return "";
    const t = trend(pct);
    return `<div class="chip ${t.cls}"><span>${label}</span>${t.arrow} ${fmtPct(pct)}</div>`;
  }).join("");
}

function renderStats() {
  if (!market) return;
  const rows = [
    ["24h high", fmtUsd(market.high_24h)],
    ["24h low", fmtUsd(market.low_24h)],
    ["24h volume", fmtBig(market.total_volume)],
    ["Market cap", fmtBig(market.market_cap)],
  ];
  $("stats").innerHTML = rows
    .map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`)
    .join("");
}

async function loadMarket() {
  try {
    const data = await getJson(MARKET_URL);
    market = data[0];
    if (!liveConnected) {
      currentPrice = market.current_price;
      showPrice(currentPrice);
    }
    renderChanges();
    renderStats();
    $("updated").textContent = new Date().toLocaleTimeString();
  } catch (e) {
    $("changes").innerHTML = `<span class="error">Price data unavailable (${escapeHtml(e.message)})</span>`;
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
  try {
    ws = new WebSocket(LIVE_WS);
  } catch {
    setLive(false);
    return;
  }
  ws.onopen = () => {
    retryMs = 2000;
    ws.send(JSON.stringify({ type: "subscribe", product_ids: ["XRP-USD"], channels: ["ticker"] }));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type !== "ticker" || !msg.price) return;
    if (!liveConnected) setLive(true);
    currentPrice = Number(msg.price);
    liveOpen24h = Number(msg.open_24h) || null;
    showPrice(currentPrice);
    // Re-render the chips at most once a second
    if (Date.now() - lastChangesRender > 1000) {
      lastChangesRender = Date.now();
      renderChanges();
    }
  };
  ws.onclose = () => {
    setLive(false);
    setTimeout(connectLive, retryMs);
    retryMs = Math.min(retryMs * 2, 60_000);
  };
  ws.onerror = () => ws.close();
}

// ---------- chart (plain SVG) ----------
function drawChart(points) {
  const el = $("chart");
  if (!points.length) { el.textContent = "No chart data"; return; }
  const W = 600, H = 180, pad = 4;
  const prices = points.map((p) => p[1]);
  const min = Math.min(...prices), max = Math.max(...prices);
  const t0 = points[0][0], t1 = points[points.length - 1][0];
  const x = (t) => pad + ((t - t0) / (t1 - t0 || 1)) * (W - pad * 2);
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (H - pad * 2);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
  const up = prices[prices.length - 1] >= prices[0];
  const color = up ? "var(--up)" : "var(--down)";
  const pct = ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100;
  const t = trend(pct);
  el.innerHTML = `
    <div class="chart-head">
      <span>Low ${fmtUsd(min)} · High ${fmtUsd(max)}</span>
      <span class="${t.cls}">${t.arrow} ${fmtPct(pct)}</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <path d="${line} L${x(t1)},${H} L${x(t0)},${H} Z" fill="${color}" opacity="0.12"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

async function loadChart() {
  const days = chartDays;
  if (days === 14 && history14d.length) { drawChart(history14d); return; }
  // Reuse a recent copy so switching ranges doesn't hit CoinGecko's free rate limit
  const cached = chartCache[days];
  const ttl = days === 1 ? REFRESH_MS : HISTORY_REFRESH_MS;
  if (cached && Date.now() - cached.at < ttl) { drawChart(cached.prices); return; }
  $("chart").classList.add("loading");
  try {
    const data = await getJson(HISTORY_URL(days));
    chartCache[days] = { at: Date.now(), prices: data.prices };
    if (days === chartDays) drawChart(data.prices); // ignore if user picked another range meanwhile
  } catch (e) {
    if (days !== chartDays) return;
    if (cached) { drawChart(cached.prices); return; } // older copy beats nothing
    const msg = /429|Failed to fetch/.test(e.message)
      ? "Price service is busy (free limit). Try again in a minute."
      : `Chart unavailable (${e.message})`;
    $("chart").innerHTML = `<span class="error">${escapeHtml(msg)}</span>`;
  } finally {
    if (days === chartDays) $("chart").classList.remove("loading");
  }
}

async function loadHistory() {
  if (Date.now() - historyLoadedAt < HISTORY_REFRESH_MS && history14d.length) return;
  try {
    const data = await getJson(HISTORY_URL(NEWS_DAYS));
    history14d = data.prices;
    historyLoadedAt = Date.now();
  } catch {
    /* keep the old history */
  }
}

// ---------- news ----------
function renderNews() {
  const cutoff = Date.now() - NEWS_DAYS * 86_400_000;
  const items = [...newsById.values()]
    .filter((n) => n.published_on * 1000 >= cutoff)
    .sort((a, b) => b.published_on - a.published_on);

  $("news-count").textContent = items.length
    ? `${items.length} stories from the last ${NEWS_DAYS} days${newsFullLoaded ? "" : " (loading older…)"}`
    : "";
  if (!items.length) { $("news-list").textContent = "No XRP news right now."; return; }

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
      const source = (n.source_info && n.source_info.name) || n.source || "";
      const img = n.imageurl ? `<img src="${escapeHtml(n.imageurl)}" alt="" loading="lazy">` : "";
      return `${header}
        <a class="news-btn" href="${escapeHtml(n.url)}" target="_blank" rel="noopener noreferrer">
          ${img}
          <div class="news-body">
            <div class="news-title">${isNew ? '<span class="badge-new">NEW</span>' : ""}${escapeHtml(n.title)}</div>
            <div class="news-meta">${escapeHtml(source)} · ${timeAgo(pubMs)}</div>
          </div>
          ${impact}
        </a>`;
    })
    .join("");
}

function showKeyForm(message) {
  $("news-count").textContent = "";
  $("news-list").innerHTML = `
    <div class="key-form">
      <p>${escapeHtml(message)}</p>
      <p class="meta">Get a free key at <a href="https://www.cryptocompare.com/cryptopian/api-keys" target="_blank" rel="noopener">cryptocompare.com</a>.
      It is saved only in this browser, never uploaded.</p>
      <input id="key-input" type="password" placeholder="Paste API key" autocomplete="off">
      <button id="key-save">Save</button>
    </div>`;
  $("key-save").addEventListener("click", () => {
    const key = $("key-input").value.trim();
    if (!key) return;
    localStorage.setItem(KEY_STORAGE, key);
    $("news-list").textContent = "Loading news…";
    newsFullLoaded = false;
    loadNews();
  });
}

class KeyError extends Error {}

// One page of news (newest first). beforeTs = only stories older than this (unix seconds).
async function fetchNewsPage(key, beforeTs) {
  let url = `${NEWS_URL}&api_key=${encodeURIComponent(key)}`;
  if (beforeTs) url += `&lTs=${beforeTs}`;
  const res = await fetch(url);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403 || (data.Err && data.Err.message)) throw new KeyError();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Array.isArray(data.Data) ? data.Data : [];
}

function addNews(items) {
  for (const n of items) newsById.set(n.id, n);
}

let newsBusy = false;
async function loadNews() {
  const key = localStorage.getItem(KEY_STORAGE);
  if (!key) {
    if (!$("key-input")) showKeyForm("News needs a free CryptoCompare API key.");
    return;
  }
  if (newsBusy) return;
  newsBusy = true;
  try {
    // Newest stories every refresh
    addNews(await fetchNewsPage(key));
    renderNews();

    // Once: page back until we cover NEWS_DAYS
    if (!newsFullLoaded) {
      const cutoff = Math.floor(Date.now() / 1000) - NEWS_DAYS * 86_400;
      for (let page = 0; page < NEWS_MAX_PAGES; page++) {
        const oldest = Math.min(...[...newsById.values()].map((n) => n.published_on));
        if (oldest <= cutoff) break;
        const older = await fetchNewsPage(key, oldest - 1);
        if (!older.length) break;
        addNews(older);
        renderNews();
      }
      newsFullLoaded = true;
      renderNews();
    }
  } catch (e) {
    if (e instanceof KeyError) {
      localStorage.removeItem(KEY_STORAGE);
      showKeyForm("That API key was rejected. Please check it and try again.");
    } else if (!newsById.size) {
      $("news-list").innerHTML = `<span class="error">News unavailable (${escapeHtml(e.message)})</span>`;
    }
  } finally {
    newsBusy = false;
  }
}

// ---------- start ----------
async function refreshAll() {
  await Promise.all([loadMarket(), loadHistory()]);
  loadChart();
  loadNews();
}

connectLive();
refreshAll();
setInterval(refreshAll, REFRESH_MS);
