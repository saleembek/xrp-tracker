// XRP Tracker: live price + news with "price move since published".
// Data: CoinGecko (price + history, no key), CryptoCompare (news, free key entered in the app).

const PRICE_URL =
  "https://api.coingecko.com/api/v3/simple/price?ids=ripple&vs_currencies=usd&include_24hr_change=true";
const HISTORY_URL = (days) =>
  `https://api.coingecko.com/api/v3/coins/ripple/market_chart?vs_currency=usd&days=${days}`;
const NEWS_URL =
  "https://min-api.cryptocompare.com/data/v2/news/?categories=XRP&lang=EN";
const KEY_STORAGE = "xrpTracker.cryptocompareKey"; // saved only in this browser

const REFRESH_MS = 60_000;
const NEW_BADGE_HOURS = 2;

let currentPrice = null;
let history7d = []; // [[timestampMs, price], ...] used to price each news story
let chartDays = 1;

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

function fmtUsd(n) {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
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

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

// Price closest to a given time, from history. Null if outside the range.
function priceAt(tsMs) {
  if (!history7d.length || tsMs < history7d[0][0]) return null;
  let best = history7d[0];
  for (const p of history7d) {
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

// ---------- price ----------
async function loadPrice() {
  try {
    const data = await getJson(PRICE_URL);
    currentPrice = data.ripple.usd;
    const pct = data.ripple.usd_24h_change;
    const t = trend(pct);
    $("price-now").textContent = fmtUsd(currentPrice);
    $("price-change").className = "change " + t.cls;
    $("price-change").textContent = `${t.arrow} ${fmtPct(pct)} (24h)`;
    $("updated").textContent = new Date().toLocaleTimeString();
  } catch (e) {
    $("price-change").innerHTML = `<span class="error">Price unavailable (${escapeHtml(e.message)})</span>`;
  }
}

// ---------- chart (plain SVG, no libraries) ----------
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
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <path d="${line} L${x(t1)},${H} L${x(t0)},${H} Z" fill="${color}" opacity="0.12"/>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

async function loadChart() {
  if (chartDays === 7 && history7d.length) { drawChart(history7d); return; }
  try {
    const data = await getJson(HISTORY_URL(chartDays));
    drawChart(data.prices);
  } catch (e) {
    $("chart").innerHTML = `<span class="error">Chart unavailable (${escapeHtml(e.message)})</span>`;
  }
}

async function loadHistory7d() {
  try {
    const data = await getJson(HISTORY_URL(7));
    history7d = data.prices;
  } catch {
    history7d = [];
  }
}

// ---------- news ----------
function renderNews(items) {
  const list = $("news-list");
  if (!items.length) { list.textContent = "No XRP news right now."; return; }

  list.innerHTML = items
    .sort((a, b) => b.published_on - a.published_on) // newest first
    .map((n) => {
      const pubMs = n.published_on * 1000;
      const then = priceAt(pubMs);
      let impact = `<div class="impact flat">—<small>no data</small></div>`;
      if (then && currentPrice) {
        const pct = ((currentPrice - then) / then) * 100;
        const t = trend(pct);
        impact = `<div class="impact ${t.cls}">${t.arrow} ${fmtPct(pct)}<small>since published</small></div>`;
      }
      const isNew = Date.now() - pubMs < NEW_BADGE_HOURS * 3600_000;
      const source = (n.source_info && n.source_info.name) || n.source || "";
      const img = n.imageurl ? `<img src="${escapeHtml(n.imageurl)}" alt="" loading="lazy">` : "";
      return `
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
    loadNews();
  });
}

async function loadNews() {
  const key = localStorage.getItem(KEY_STORAGE);
  if (!key) {
    if (!$("key-input")) showKeyForm("News needs a free CryptoCompare API key.");
    return;
  }
  try {
    const res = await fetch(`${NEWS_URL}&api_key=${encodeURIComponent(key)}`);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403 || (data.Err && data.Err.message)) {
      localStorage.removeItem(KEY_STORAGE);
      showKeyForm("That API key was rejected. Please check it and try again.");
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    renderNews(Array.isArray(data.Data) ? data.Data : []);
  } catch (e) {
    $("news-list").innerHTML = `<span class="error">News unavailable (${escapeHtml(e.message)})</span>`;
  }
}

// ---------- start ----------
async function refreshAll() {
  await Promise.all([loadPrice(), loadHistory7d()]);
  loadChart();
  loadNews();
}

refreshAll();
setInterval(refreshAll, REFRESH_MS);
