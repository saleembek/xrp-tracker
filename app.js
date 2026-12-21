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
  { key: "3m", label: "3M", span: 7_776_000, gran: 21_600, cache: 600_000 },
  { key: "1y", label: "1Y", span: 31_536_000, gran: 86_400, cache: 3_600_000 },
  { key: "3y", label: "3Y", span: 94_608_000, gran: 86_400, cache: 3_600_000 },
  { key: "5y", label: "5Y", span: 157_680_000, gran: 86_400, cache: 3_600_000 },
  { key: "all", label: "All", span: Infinity, gran: 86_400, cache: 21_600_000 }, // since the coin's first day on Coinbase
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
function fmtDate(ms) {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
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

// ---------- Coinbase requests: at most 5 at once and 8 a second (their public limit is 10/s) ----------
const cbQueue = [], cbStarted = [];
let cbActive = 0;
function cbJson(url) {
  return new Promise((resolve, reject) => { cbQueue.push({ url, resolve, reject }); cbPump(); });
}
function cbPump() {
  while (cbActive < 5 && cbQueue.length) {
    const now = Date.now();
    while (cbStarted.length && now - cbStarted[0] > 1000) cbStarted.shift();
    if (cbStarted.length >= 8) { setTimeout(cbPump, 1005 - (now - cbStarted[0])); return; }
    const job = cbQueue.shift();
    cbActive++;
    cbStarted.push(now);
    const direct = Date.now() < backupUntil
      ? Promise.reject(new Error("backup"))  // Coinbase was just down: go straight to the backup for a while
      : getJson(job.url).catch(async (e) => { // one retry if Coinbase says slow down
        if (!/429/.test(e.message)) throw e;
        await new Promise((r) => setTimeout(r, 1200));
        return getJson(job.url);
      });
    direct
      .then((d) => { if (usingBackup && Date.now() >= backupUntil) setBackup(false); return d; })
      .catch((e) => {
        // Coinbase down (maintenance, 5xx, no connection): same data from Binance's public market data
        if (/HTTP 4\d\d/.test(e.message) && !/HTTP 429/.test(e.message)) throw e; // a bad request: backup won't help
        return binanceAsCoinbase(job.url).then((d) => {
          if (!usingBackup || Date.now() >= backupUntil) backupUntil = Date.now() + 120_000; // try Coinbase again in 2 min
          setBackup(true);
          return d;
        }, () => { throw e; });
      })
      .then(job.resolve, job.reject)
      .finally(() => { cbActive--; cbPump(); });
  }
}

// ---------- backup source: Binance public market data, answered in Coinbase's format ----------
const BINANCE = "https://data-api.binance.vision/api/v3";
const BN_INTERVAL = { 60: "1m", 300: "5m", 3600: "1h", 21600: "6h", 86400: "1d" };
let usingBackup = false, backupUntil = 0;
async function binanceAsCoinbase(url) {
  const u = new URL(url);
  const [, , product, what] = u.pathname.split("/");
  const sym = product.replace("-USD", "USDT"); // USDT is a dollar stablecoin: within ~1% of USD
  if (what === "candles") {
    const g = +u.searchParams.get("granularity");
    const k = await getJson(`${BINANCE}/klines?symbol=${sym}&interval=${BN_INTERVAL[g]}` +
      `&startTime=${Date.parse(u.searchParams.get("start"))}&endTime=${Date.parse(u.searchParams.get("end"))}&limit=1000`);
    return k.map((x) => [x[0] / 1000, +x[3], +x[2], +x[1], +x[4], +x[5]]).reverse(); // [time, low, high, open, close, volume]
  }
  if (what === "stats") {
    const t = await getJson(`${BINANCE}/ticker/24hr?symbol=${sym}`);
    return { open: t.openPrice, high: t.highPrice, low: t.lowPrice, last: t.lastPrice, volume: t.volume };
  }
  if (what === "trades") {
    const t = await getJson(`${BINANCE}/trades?symbol=${sym}&limit=1000`);
    return t.map((x) => ({ time: new Date(x.time).toISOString(), price: x.price, size: x.qty })).reverse();
  }
  throw new Error("no backup for " + what);
}
function setBackup(on) {
  if (on === usingBackup) return;
  usingBackup = on;
  const el = document.getElementById("source-note");
  if (el) el.hidden = !on;
  const src = document.getElementById("source");
  if (src) src.textContent = on ? "Binance (backup while Coinbase is down)" : "Coinbase";
}

// ---------- Coinbase price history (cached) ----------
const cache = new Map(); // "XRP:7d" -> { at, points }

// Returns [[timeMs, price], ...] oldest first, covering the range.
// Where Coinbase has no daily prices (before a coin was listed there, or while trading was paused),
// borrow them from another big exchange. Both are public, keyless and allow browser requests.
const FILL = {
  BTC: { src: "Bitstamp", pair: "btcusd", from: Date.UTC(2011, 7, 18) },
  XRP: { src: "Bitstamp", pair: "xrpusd", from: Date.UTC(2016, 11, 16) },
  DOGE: { src: "Binance", pair: "DOGEUSDT", from: Date.UTC(2019, 6, 5) },
  ADA: { src: "Binance", pair: "ADAUSDT", from: Date.UTC(2018, 3, 17) },
  SHIB: { src: "Binance", pair: "SHIBUSDT", from: Date.UTC(2021, 4, 10) },
};
const DAY = 86_400_000;
async function fillDaily(f, a, b) {
  const out = [];
  const getJson2 = (u) => getJson(u).catch(() => new Promise((ok) => setTimeout(ok, 800)).then(() => getJson(u)));
  for (let from = Math.max(a, f.from); from < b; from += 1000 * DAY) {
    const to = Math.min(from + 1000 * DAY, b);
    if (f.src === "Bitstamp") {
      const d = await getJson2(`https://www.bitstamp.net/api/v2/ohlc/${f.pair}/?step=86400&limit=1000` +
        `&start=${Math.floor(from / 1000)}&end=${Math.floor(to / 1000)}`);
      for (const c of d?.data?.ohlc || []) if (+c.volume > 0) out.push([c.timestamp * 1000, +c.close, +c.volume * +c.close]);
    } else {
      const d = await getJson2(`https://data-api.binance.vision/api/v3/klines?symbol=${f.pair}&interval=1d` +
        `&startTime=${from}&endTime=${to}&limit=1000`);
      for (const k of d || []) if (+k[5] > 0) out.push([k[0], +k[4], +k[7]]);
    }
  }
  return out.filter((q) => q[0] >= a && q[0] < b);
}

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
    const trades = await cbJson(`${API}/${coinId}-USD/trades?limit=1000`);
    const all = trades.map((t) => [Date.parse(t.time), Number(t.price), Number(t.size) * Number(t.price)]).sort((a, b) => a[0] - b[0]);
    points = all.filter((p) => p[0] >= startMs);
    // Start the line at the last price before the window (quiet coins may have no trades in it)
    const before = all.filter((p) => p[0] < startMs).pop() || points[0];
    if (before) points.unshift([startMs, before[1], 0]);
  } else {
    const rows = [];
    const chunk = r.gran * 300 * 1000; // 300 candles per request
    const fetchChunk = (a, b) =>
      cbJson(`${API}/${coinId}-USD/candles?granularity=${r.gran}` +
        `&start=${new Date(a).toISOString()}&end=${new Date(b).toISOString()}`)
        .then((d) => (Array.isArray(d) ? d : []));
    if (key === "all") {
      // walk back 4 chunks (~3.3 years) at a time until a chunk is empty: that's before the listing
      let end = endMs;
      for (let batch = 0; batch < 6; batch++) {
        const parts = await Promise.all([0, 1, 2, 3].map((k) => fetchChunk(end - (k + 1) * chunk, end - k * chunk)));
        parts.forEach((d) => rows.push(...d));
        if (parts.some((d) => !d.length)) break;
        end -= 4 * chunk;
      }
    } else {
      const parts = [];
      for (let from = startMs; from < endMs; from += chunk) parts.push(fetchChunk(from, Math.min(from + chunk, endMs)));
      (await Promise.all(parts)).forEach((d) => rows.push(...d));
    }
    // Coinbase row: [time, low, high, open, close, volume]
    const seen = new Set();
    const sorted = rows
      .filter((row) => !seen.has(row[0]) && seen.add(row[0]))
      .sort((a, b) => a[0] - b[0]);
    // Candles with zero trades repeat an old price (e.g. Coinbase paused XRP Jan 2021 - Jul 2023): drop them
    points = sorted.filter((row) => row[5] > 0).map((row) => [row[0] * 1000, row[4], row[5] * row[4]]);
    // Long stretches with no trading (7+ days, on 6h/daily data) are shown as pauses
    const pauses = [];
    if (r.gran >= 21_600 && points.length && sorted.length) {
      const week = 7 * 86_400_000;
      if (points[0][0] - sorted[0][0] * 1000 >= week) pauses.push([sorted[0][0] * 1000, points[0][0]]);
      for (let i = 1; i < points.length; i++) {
        if (points[i][0] - points[i - 1][0] >= week) pauses.push([points[i - 1][0] + r.gran * 1000, points[i][0]]);
      }
    }
    points.pauses = pauses;
    points.fills = [];
    const f = FILL[coinId];
    if (f && r.gran === 86_400) {
      // holes to fill: before the first Coinbase price, and each pause
      const holes = [];
      const from = key === "all" ? f.from : startMs;
      for (const pz of pauses) holes.push([Math.max(pz[0], from), pz[1], "paused"]);
      const first = points.length ? points[0][0] : endMs;
      const head = Math.min(first, ...holes.map((hl) => hl[0])); // a pause at the start already covers it
      if (head - from > 2 * DAY) holes.push([from, head, "listed"]);
      const got = await Promise.allSettled(holes.map(([a, b]) => fillDaily(f, a, b)));
      got.forEach((g, i) => {
        if (g.status !== "fulfilled" || !g.value.length) return; // keep that stretch as a gap
        const [a, b, why] = holes[i];
        points.push(...g.value);
        points.fills.push({ a: g.value[0][0], b: g.value.at(-1)[0] + DAY, src: f.src, why });
        points.pauses = points.pauses.filter((pz) => !(pz[0] < b && pz[1] > a)); // pause now has prices
      });
      points.sort((x, y) => x[0] - y[0]);
      points.fills.sort((x, y) => x.a - y.a);
    }
  }
  cache.set(id, { at: Date.now(), points });
  return points;
}

// ---------- chart reading: Fibonacci + classic signals ----------
const FIB_RATIOS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const tools = Object.assign({ fib: true, sig: true, vol: true, sr: true, bb: false, macd: false }, load("tools", {})); // switches, shared by all charts
const charts = [];
const TOOL_LIST = [
  ["fib", "φ Fibonacci"], ["sig", "▲▼ Signals"], ["vol", "▮ Volume"],
  ["sr", "≡ S/R zones"], ["bb", "◌ Bands"], ["macd", "∿ MACD"],
];

function sma(ys, n) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < ys.length; i++) {
    sum += ys[i];
    if (i >= n) sum -= ys[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}
// Relative Strength Index (Wilder), 0..100
function rsi(ys, n = 14) {
  if (ys.length <= n + 1) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = ys[i] - ys[i - 1];
    d > 0 ? (gain += d) : (loss -= d);
  }
  gain /= n; loss /= n;
  for (let i = n + 1; i < ys.length; i++) {
    const d = ys[i] - ys[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}
// RSI value at every point (null until there is enough data)
function rsiSeries(ys, n = 14) {
  const out = Array(ys.length).fill(null);
  if (ys.length <= n + 1) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = ys[i] - ys[i - 1];
    d > 0 ? (gain += d) : (loss -= d);
  }
  gain /= n; loss /= n;
  const val = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[n] = val();
  for (let i = n + 1; i < ys.length; i++) {
    const d = ys[i] - ys[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = val();
  }
  return out;
}
function ema(ys, n) {
  const k = 2 / (n + 1), out = [];
  let e = null;
  ys.forEach((v, i) => { e = e == null ? v : v * k + e * (1 - k); out.push(i >= n - 1 ? e : null); });
  return out;
}
// MACD (12, 26, 9): momentum line, its signal line, and the gap between them (histogram)
function macdOf(ys) {
  if (ys.length < 40) return null;
  const f = ema(ys, 12), sl = ema(ys, 26);
  const line = ys.map((_, i) => (sl[i] == null ? null : f[i] - sl[i]));
  const start = line.findIndex((v) => v != null);
  const sig = Array(start).fill(null).concat(ema(line.slice(start), 9));
  const hist = line.map((v, i) => (v == null || sig[i] == null ? null : v - sig[i]));
  return { line, sig, hist };
}
// Bollinger Bands (20, 2): average ± 2 standard deviations
function bands(ys, n = 20, k = 2) {
  const mid = [], up = [], lo = [];
  for (let i = 0; i < ys.length; i++) {
    if (i < n - 1) { mid.push(null); up.push(null); lo.push(null); continue; }
    const w = ys.slice(i - n + 1, i + 1), m = w.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    mid.push(m); up.push(m + k * sd); lo.push(m - k * sd);
  }
  return { mid, up, lo };
}

// ZigZag: swing highs/lows where price reversed by at least `th`
function zigzag(ys, th) {
  const piv = [];
  let dir = 0, ext = 0, minI = 0, maxI = 0;
  for (let i = 1; i < ys.length; i++) {
    if (dir === 0) {
      if (ys[i] > ys[maxI]) maxI = i;
      if (ys[i] < ys[minI]) minI = i;
      if (ys[maxI] - ys[minI] >= th) {
        if (minI < maxI) { piv.push({ i: minI, type: "L" }); dir = 1; ext = maxI; }
        else { piv.push({ i: maxI, type: "H" }); dir = -1; ext = minI; }
      }
    } else if (dir === 1) {
      if (ys[i] >= ys[ext]) ext = i;
      else if (ys[ext] - ys[i] >= th) { piv.push({ i: ext, type: "H" }); dir = -1; ext = i; }
    } else {
      if (ys[i] <= ys[ext]) ext = i;
      else if (ys[i] - ys[ext] >= th) { piv.push({ i: ext, type: "L" }); dir = 1; ext = i; }
    }
  }
  // the move still in progress: its extreme so far counts for the trend, not for patterns
  if (dir !== 0 && ext !== piv.at(-1)?.i) piv.push({ i: ext, type: dir === 1 ? "H" : "L", live: true });
  return piv;
}

// points: [[t, y, price]]. Returns everything the chart draws and the hints explain.
function analyze(points) {
  const ys = points.map((p) => p[1]), n = ys.length;
  let hiI = 0, loI = 0;
  ys.forEach((v, i) => { if (v > ys[hiI]) hiI = i; if (v < ys[loI]) loI = i; });
  const hi = ys[hiI], lo = ys[loI], rng = hi - lo || 1e-12;

  // Fibonacci retracement of the move on screen: up-move measured down from the high, down-move up from the low
  const up = loI < hiI;
  const fib = FIB_RATIOS.map((r) => ({ r, y: up ? hi - r * rng : lo + r * rng }));

  const allPiv = zigzag(ys, rng * 0.18); // a swing must reverse 18% of the range on screen
  const piv = allPiv.filter((p) => !p.live); // confirmed swing points only
  const patterns = [];
  const tol = rng * 0.06, depth = rng * 0.2;
  for (let j = 0; j + 2 < piv.length; j++) {
    const [a, m, b] = [piv[j], piv[j + 1], piv[j + 2]];
    if (a.type === "H" && Math.abs(ys[a.i] - ys[b.i]) <= tol && Math.min(ys[a.i], ys[b.i]) - ys[m.i] >= depth) {
      patterns.push({ type: "top", a: a.i, b: b.i, mid: m.i });
    }
    if (a.type === "L" && Math.abs(ys[a.i] - ys[b.i]) <= tol && ys[m.i] - Math.max(ys[a.i], ys[b.i]) >= depth) {
      patterns.push({ type: "bottom", a: a.i, b: b.i, mid: m.i });
    }
  }

  const highs = allPiv.filter((p) => p.type === "H").slice(-2);
  const lows = allPiv.filter((p) => p.type === "L").slice(-2);
  let trend = "sideways";
  if (highs.length === 2 && lows.length === 2) {
    const hh = ys[highs[1].i] > ys[highs[0].i], hl = ys[lows[1].i] > ys[lows[0].i];
    if (hh && hl) trend = "up";
    else if (!hh && !hl) trend = "down";
  } else {
    // too few swings: a steady climb or slide still counts as a trend
    const net = ys[n - 1] - ys[0];
    if (net >= rng * 0.6) trend = "up";
    else if (net <= -rng * 0.6) trend = "down";
  }

  let fast = null, slow = null;
  const crosses = [];
  if (n >= 40) {
    fast = sma(ys, 9); slow = sma(ys, 21);
    for (let i = 21; i < n; i++) {
      const before = fast[i - 1] - slow[i - 1], now = fast[i] - slow[i];
      if (before <= 0 && now > 0) crosses.push({ i, type: "bull" });
      if (before >= 0 && now < 0) crosses.push({ i, type: "bear" });
    }
  }

  const rsiS = rsiSeries(ys);
  const macd = macdOf(ys);

  // Bollinger: how wide the bands are now compared with the rest of this chart
  const bb = n >= 30 ? bands(ys) : null;
  let bbInfo = null;
  if (bb) {
    const widths = bb.up.map((u, i) => (u == null ? null : u - bb.lo[i])).filter((v) => v != null).sort((p, q) => p - q);
    const wNow = bb.up[n - 1] - bb.lo[n - 1];
    const rank = widths.findIndex((v) => v >= wNow) / widths.length; // 0 = narrowest on this chart
    const yN = ys[n - 1];
    const pos = yN > bb.up[n - 1] ? "above" : yN < bb.lo[n - 1] ? "below" : yN >= bb.mid[n - 1] ? "upper" : "lower";
    bbInfo = { squeeze: rank <= 0.12, wide: rank >= 0.88, pos };
  }

  // finer swings, for divergences and support/resistance zones
  const fine = zigzag(ys, rng * 0.08).filter((p) => !p.live);
  const divs = [];
  for (const type of ["H", "L"]) {
    const two = fine.filter((p) => p.type === type).slice(-2);
    if (two.length < 2 || two[1].i < n * 0.6) continue; // only recent ones matter
    const [p1, p2] = two;
    for (const [ind, ser] of [["RSI", rsiS], ["MACD", macd?.line]]) {
      if (!ser || ser[p1.i] == null || ser[p2.i] == null) continue;
      const g = ind === "RSI" ? 3 : Math.abs(ser[p1.i]) * 0.1;
      if (type === "H" && ys[p2.i] > ys[p1.i] && ser[p2.i] < ser[p1.i] - g) divs.push({ type: "bear", ind, a: p1.i, b: p2.i });
      if (type === "L" && ys[p2.i] < ys[p1.i] && ser[p2.i] > ser[p1.i] + g) divs.push({ type: "bull", ind, a: p1.i, b: p2.i });
    }
  }

  // support/resistance: price areas where several swings turned around
  const tolZ = rng * 0.03;
  const groups = [];
  for (const q of fine.map((p) => ({ v: ys[p.i], i: p.i })).sort((p, q2) => p.v - q2.v)) {
    const g = groups.at(-1);
    if (g && q.v - g.at(-1).v <= tolZ) g.push(q); else groups.push([q]);
  }
  const zones = groups.filter((g) => g.length >= 2).map((g) => {
    const vs = g.map((q) => q.v);
    return { lo: Math.min(...vs) - tolZ / 3, hi: Math.max(...vs) + tolZ / 3, mid: vs.reduce((t, v) => t + v, 0) / vs.length,
      touches: g.length, last: Math.max(...g.map((q) => q.i)) };
  }).sort((p, q) => q.touches - p.touches || q.last - p.last)
    .filter((z, i, arr) => !arr.slice(0, i).some((k) => Math.abs(k.mid - z.mid) < tolZ * 2)) // no near-duplicates
    .slice(0, 4)
    .map((z) => ({ ...z, kind: z.mid < ys[n - 1] ? "support" : "resistance" }));

  // volume: money traded on up moves (buyers pushing) vs down moves (sellers pushing)
  const vols = points.map((p) => p[3] || 0);
  let vol = null;
  if (n >= 10 && vols.filter((v) => v > 0).length >= n * 0.5) {
    let upV = 0, dnV = 0;
    for (let i = 1; i < n; i++) ys[i] >= ys[i - 1] ? (upV += vols[i]) : (dnV += vols[i]);
    const avg = vols.reduce((t, v) => t + v, 0) / n;
    const k = Math.max(2, Math.round(n * 0.1));
    const recentAvg = vols.slice(-k - 1, -1).reduce((t, v) => t + v, 0) / k; // skip the unfinished last bar
    vol = { upV, dnV, ratio: dnV ? upV / dnV : 9, avg, recentX: avg ? recentAvg / avg : 1 };
  }

  return { ys, hi, lo, hiI, loI, rng, up, fib, piv, patterns: patterns.slice(-2), trend, fast, slow,
    crosses: crosses.slice(-2), rsi: rsi(ys), rsiS, macd, bb, bbInfo, divs, zones, vol };
}

// How far ahead a reading on this time frame is meant for
function horizon(span) {
  const h = span / 3600;
  if (h <= 0.6) return "the next few minutes";
  if (h <= 5) return "the next hour or so";
  if (h <= 30) return "the next several hours";
  if (h <= 24 * 15) return "the next few days";
  if (h <= 24 * 45) return "the next week or two";
  if (h <= 24 * 120) return "the next few weeks";
  return "the coming months";
}

// Adds up every signal into one call: what the chart is leaning toward next, and why
function buildOutlook(a, points, toPrice, span, coinName) {
  const last = a.ys.length - 1, y = a.ys[last], n = a.ys.length;
  const why = [];
  let score = 0;
  const add = (pts, text) => { score += pts; why.push((pts > 0 ? "▲ " : pts < 0 ? "▼ " : "• ") + text); };

  if (a.trend === "up") add(2, "Higher highs and higher lows: the trend is up.");
  else if (a.trend === "down") add(-2, "Lower highs and lower lows: the trend is down.");
  else add(0, "No clear trend yet: price is moving in a range.");

  const p = a.patterns.at(-1);
  if (p) {
    const neck = a.ys[p.mid], top = p.type === "top";
    const edge = top ? Math.max(a.ys[p.a], a.ys[p.b]) : Math.min(a.ys[p.a], a.ys[p.b]);
    if (top && y > edge + a.rng * 0.06) add(1, `Old double top (M) failed: price rose back above ${fmtPrice(toPrice(edge))}.`);
    else if (!top && y < edge - a.rng * 0.06) add(-1, `Old double bottom (W) failed: price fell below ${fmtPrice(toPrice(edge))}.`);
    else if (top && y < neck) add(-2, `Double top (M) confirmed: price broke below ${fmtPrice(toPrice(neck))}.`);
    else if (top) add(-1, `Double top (M) forming: a break below ${fmtPrice(toPrice(neck))} would confirm it.`);
    else if (y > neck) add(2, `Double bottom (W) confirmed: price broke above ${fmtPrice(toPrice(neck))}.`);
    else add(1, `Double bottom (W) forming: a break above ${fmtPrice(toPrice(neck))} would confirm it.`);
  }

  if (a.fast && a.slow && a.fast[last] != null && a.slow[last] != null) {
    const above = a.fast[last] > a.slow[last];
    const c = a.crosses.at(-1), fresh = c && last - c.i <= n * 0.2;
    if (fresh) add(c.type === "bull" ? 1.5 : -1.5, `Fresh ${c.type === "bull" ? "bullish" : "bearish"} moving-average cross: momentum just turned ${c.type === "bull" ? "up" : "down"}.`);
    else add(above ? 1 : -1, `Fast average is ${above ? "above" : "below"} the slow one: short-term momentum is ${above ? "up" : "down"}.`);
  }

  if (a.rsi != null) {
    const r = Math.round(a.rsi);
    if (r >= 70) add(-1, `RSI ${r} is overbought: a pause or pullback is common from here.`);
    else if (r <= 30) add(1, `RSI ${r} is oversold: a bounce is common from here.`);
  }

  for (const d of a.divs) {
    const bull = d.type === "bull";
    add(bull ? 1.5 : -1.5, `${d.ind} ${bull ? "bullish" : "bearish"} divergence: price made a ${bull ? "lower low" : "higher high"} but ${d.ind} didn't, so the ${bull ? "selling" : "buying"} is losing strength.`);
  }
  if (a.macd && a.macd.line[last] != null && a.macd.sig[last] != null) {
    const L = a.macd.line[last], S = a.macd.sig[last], H = a.macd.hist[last], Hp = a.macd.hist[last - 1];
    const grow = H != null && Hp != null ? (Math.abs(H) > Math.abs(Hp) ? ", and the gap is growing" : ", but the gap is shrinking") : "";
    add(L > S ? 1 : -1, `MACD is ${L > S ? "above" : "below"} its signal line${grow}: momentum is ${L > S ? "up" : "down"}.`);
  }
  if (a.vol) {
    if (a.vol.ratio >= 1.3) add(1, `More money traded on up moves than down moves (${a.vol.ratio.toFixed(1)}×): buyers are more active.`);
    else if (a.vol.ratio <= 0.77) add(-1, `More money traded on down moves than up moves (${(1 / a.vol.ratio).toFixed(1)}×): sellers are more active.`);
  }
  if (a.bbInfo) {
    if (a.bbInfo.pos === "above") add(-0.5, "Price is above the upper Bollinger Band: stretched, it often cools off.");
    else if (a.bbInfo.pos === "below") add(0.5, "Price is below the lower Bollinger Band: stretched, it often snaps back.");
    if (a.bbInfo.squeeze) why.push("• Bollinger squeeze: the bands are very narrow. A big move usually follows soon, in either direction.");
  }

  // nearest levels above and below: Fibonacci lines, swing highs/lows and S/R zones
  const lv = [...a.fib.map((l) => l.y), ...a.piv.map((q) => a.ys[q.i]), ...a.zones.map((z) => z.mid), a.hi, a.lo];
  // the level to hold is the closest one; a target has to be a real move away (8% of the chart's range)
  const near = a.rng * 0.015, far = a.rng * 0.08;
  const dn = (d) => lv.filter((v) => v < y - d).sort((m, k) => k - m)[0];
  const upL = (d) => lv.filter((v) => v > y + d).sort((m, k) => m - k)[0];
  let below = dn(near), above = upL(near);
  if (score >= 2.5) above = upL(far);
  else if (score <= -2.5) below = dn(far);
  const F = (v) => fmtPrice(toPrice(v));

  const when = horizon(span);
  let icon, cls, title, text;
  if (score >= 2.5) {
    icon = "▲"; cls = "up"; title = `Leaning bullish for ${when}`;
    text = above != null
      ? `Signals point up. If ${coinName} holds above ${below != null ? F(below) : "its recent low"}, the next level traders expect is ${F(above)}.`
      : `Signals point up and ${coinName} is at the top of this chart: a new high is in play${below != null ? `, with support at ${F(below)}` : ""}.`;
  } else if (score <= -2.5) {
    icon = "▼"; cls = "down"; title = `Leaning bearish for ${when}`;
    text = below != null
      ? `Signals point down. If ${coinName} stays below ${above != null ? F(above) : "its recent high"}, the next level traders expect is ${F(below)}.`
      : `Signals point down and ${coinName} is at the bottom of this chart: a new low is in play${above != null ? `, with resistance at ${F(above)}` : ""}.`;
  } else {
    icon = "↔"; cls = "flat"; title = `Mixed signals for ${when}`;
    text = `No strong lean either way.${above != null ? ` A move above ${F(above)} would turn it bullish` : ""}${above != null && below != null ? ";" : ""}${below != null ? ` a drop below ${F(below)} would turn it bearish` : ""}.`;
  }
  return { icon, cls, title, text, why, outlook: true, t: points[last][0], score };
}

// Plain-English hints for what was found. toPrice turns a chart value into a price.
function buildHints(a, points, toPrice, span, coinName) {
  const P = (i) => fmtPrice(points[i][2]);
  const T = (i) => fmtTick(points[i][0], span);
  const last = a.ys.length - 1, lastY = a.ys[last];
  const hints = [];
  if (tools.sig) hints.push(buildOutlook(a, points, toPrice, span, coinName));

  if (tools.fib) {
    const near = a.fib.filter((l) => l.r > 0 && l.r < 1)
      .map((l) => ({ ...l, d: Math.abs(l.y - lastY) }))
      .sort((x, y) => x.d - y.d)[0];
    if (near && near.d <= a.rng * 0.04) {
      hints.push({ icon: "φ", cls: "fib", t: points[last][0],
        title: `At the ${+(near.r * 100).toFixed(1)}% Fibonacci level (${fmtPrice(toPrice(near.y))})`,
        text: "Traders watch the 38.2%, 50% and 61.8% levels for a bounce or a break. A clean break often runs to the next level." });
    } else {
      hints.push({ icon: "φ", cls: "fib", title: "Fibonacci levels drawn",
        text: `From the ${a.up ? "low to the high" : "high to the low"} on screen. The shaded 50–61.8% band is the "golden zone" many traders watch.` });
    }
  }

  if (tools.sig) {
    for (const p of a.patterns) {
      const top = p.type === "top";
      hints.push({ icon: top ? "M" : "W", cls: top ? "down" : "up", t: points[p.b][0],
        title: top ? `Double top near ${P(p.b)}` : `Double bottom near ${P(p.b)}`,
        text: top
          ? `Price hit about the same high twice (${T(p.a)} and ${T(p.b)}) and fell back both times. That level is resistance. Traders see a turn down if price breaks below ${P(p.mid)}.`
          : `Price hit about the same low twice (${T(p.a)} and ${T(p.b)}) and bounced both times. That level is support. Traders see a turn up if price breaks above ${P(p.mid)}.` });
      const lvl = (a.ys[p.a] + a.ys[p.b]) / 2;
      if (Math.abs(lastY - lvl) <= a.rng * 0.05) {
        hints.push({ icon: "!", cls: top ? "down" : "up", t: points[last][0],
          title: top ? "Testing resistance now" : "Testing support now",
          text: `Price is back at the ${top ? "double-top high" : "double-bottom low"}. A third touch that holds makes the level stronger; a break through it is a strong move.` });
      }
    }
    for (const c of a.crosses) {
      const bull = c.type === "bull";
      hints.push({ icon: "✕", cls: bull ? "up" : "down", t: points[c.i][0],
        title: `${bull ? "Bullish" : "Bearish"} moving-average cross at ${T(c.i)}`,
        text: `The fast average (9) crossed ${bull ? "above" : "below"} the slow average (21): short-term momentum turned ${bull ? "up" : "down"}.` });
    }
    for (const d of a.divs) {
      const bull = d.type === "bull";
      hints.push({ icon: "⇅", cls: bull ? "up" : "down", t: points[d.b][0],
        title: `${bull ? "Bullish" : "Bearish"} ${d.ind} divergence (${T(d.a)} → ${T(d.b)})`,
        text: bull
          ? `Price made a lower low but ${d.ind} made a higher low. Sellers are running out of strength: a classic early sign of a turn up.`
          : `Price made a higher high but ${d.ind} made a lower high. Buyers are running out of strength: a classic early sign of a turn down.` });
    }
    if (a.rsi != null) {
      const r = Math.round(a.rsi);
      hints.push(r >= 70
        ? { icon: "RSI", cls: "down", title: `RSI ${r}: overbought`, text: "Price rose fast. Overbought moves often pause or pull back, but strong trends can stay overbought." }
        : r <= 30
          ? { icon: "RSI", cls: "up", title: `RSI ${r}: oversold`, text: "Price fell fast. Oversold moves often bounce, but weak trends can stay oversold." }
          : { icon: "RSI", cls: "flat", title: `RSI ${r}: neutral`, text: "Momentum is neither stretched up (70+) nor down (30−)." });
    }
  }
  if (tools.sr) {
    const y0 = lastY;
    const sup = a.zones.filter((z) => z.mid < y0).sort((p, q) => q.mid - p.mid)[0];
    const res = a.zones.filter((z) => z.mid >= y0).sort((p, q) => p.mid - q.mid)[0];
    if (sup) hints.push({ icon: "S", cls: "up", t: points[sup.last][0], title: `Support zone ${fmtPrice(toPrice(sup.lo))} – ${fmtPrice(toPrice(sup.hi))}`,
      text: `Price turned up or down here ${sup.touches} times. Buyers tend to step in at this area; a close below it is a warning sign.` });
    if (res) hints.push({ icon: "R", cls: "down", t: points[res.last][0], title: `Resistance zone ${fmtPrice(toPrice(res.lo))} – ${fmtPrice(toPrice(res.hi))}`,
      text: `Price turned here ${res.touches} times. Sellers tend to show up at this area; a strong close above it often starts a new leg up.` });
    if (!sup && !res) hints.push({ icon: "≡", cls: "flat", title: "No S/R zones yet", text: "No price area has turned the market at least twice on this view. Try a longer time frame." });
  }
  if (tools.vol && a.vol) {
    const x = a.vol.recentX, r = a.vol.ratio;
    hints.push({ icon: "▮", cls: r >= 1.3 ? "up" : r <= 0.77 ? "down" : "flat",
      title: `Volume ${x >= 1.5 ? "is high" : x <= 0.6 ? "is low" : "is normal"} (${x.toFixed(1)}× average)`,
      text: `${r >= 1.3 ? `Up moves had ${r.toFixed(1)}× the money of down moves: buyers are in charge.` : r <= 0.77 ? `Down moves had ${(1 / r).toFixed(1)}× the money of up moves: sellers are in charge.` : "Money on up and down moves is about even."} ${x >= 1.5 ? "High volume means the current move has real conviction." : x <= 0.6 ? "Low volume moves often fade or reverse." : ""}`.trim() });
  }
  if (tools.bb && a.bbInfo) {
    const b = a.bbInfo;
    const where = { above: "above the upper band (stretched up)", below: "below the lower band (stretched down)", upper: "in the upper half of the bands", lower: "in the lower half of the bands" }[b.pos];
    hints.push({ icon: "◌", cls: b.pos === "above" ? "down" : b.pos === "below" ? "up" : "flat",
      title: b.squeeze ? "Bollinger squeeze: big move coming?" : `Price is ${where}`,
      text: b.squeeze
        ? `The bands are the narrowest on this chart. Quiet periods like this usually end with a sharp move. Watch which band breaks first. Price is ${where}.`
        : `Price spends about 95% of the time inside the bands. ${b.wide ? "The bands are very wide: a big move is already happening." : "Band width is normal."}` });
  }
  if (tools.macd && a.macd) {
    const i = a.ys.length - 1, L = a.macd.line[i], S = a.macd.sig[i], H = a.macd.hist[i], Hp = a.macd.hist[i - 1];
    if (L != null && S != null) {
      const upM = L > S, grow = H != null && Hp != null && Math.abs(H) > Math.abs(Hp);
      hints.push({ icon: "∿", cls: upM ? "up" : "down", title: `MACD ${upM ? "above" : "below"} signal, ${grow ? "strengthening" : "fading"}`,
        text: `${upM ? "Upward" : "Downward"} momentum ${grow ? "is building: the bars are getting bigger." : "is slowing: the bars are shrinking, which often comes before a cross the other way."} ${L > 0 ? "MACD is above zero (bigger picture leaning up)." : "MACD is below zero (bigger picture leaning down)."}` });
    }
  }
  return hints;
}

// ---------- "Reading this chart": plain-English walk-through of the chart and the tools that are on ----------
const GRAN_TEXT = { 0: "a single trade", 60: "1 minute", 300: "5 minutes", 3600: "1 hour", 21600: "6 hours", 86400: "1 day" };
function buildExplain(c, a, fs, toPrice) {
  const inView = fs.points.filter((p) => p[0] >= c.geom.t0 && p[0] <= c.geom.t1);
  const pts = inView.length >= 2 ? inView : fs.points;
  const when = (t) => fmtFull(t, c.daily ? Infinity : c.viewSpan);
  const F = (v) => fmtPrice(toPrice(v));
  const lines = [];
  let text;
  const frame = c.view ? `Zoomed in on ${when(c.geom.t0)} – ${when(c.geom.t1)}.` : `${c.rangeLabel || "This"} chart.`;
  const each = c.gran == null ? "" : c.gran === 0 ? " Each point is a single trade." : ` Each point is ${GRAN_TEXT[c.gran]} of trading (${pts.length} points).`;

  if (c.kind === "price") {
    const f = pts[0], l = pts.at(-1);
    const hiP = pts.reduce((m, p) => (p[2] > m[2] ? p : m)), loP = pts.reduce((m, p) => (p[2] < m[2] ? p : m));
    const pct = ((l[2] - f[2]) / f[2]) * 100;
    text = `${frame}${each} ${fs.name} went from ${fmtPrice(f[2])} to ${fmtPrice(l[2])} (${fmtPct(pct)}). ` +
      `High ${fmtPrice(hiP[2])} (${when(hiP[0])}), low ${fmtPrice(loP[2])} (${when(loP[0])}).`;
    if (c.gran) {
      let big = null;
      for (let i = 1; i < pts.length; i++) {
        const ch = ((pts[i][2] - pts[i - 1][2]) / pts[i - 1][2]) * 100;
        if (!big || Math.abs(ch) > Math.abs(big.ch)) big = { ch, t: pts[i][0] };
      }
      if (big) text += ` Biggest single move: ${fmtPct(big.ch)} (${when(big.t)}).`;
    }
  } else {
    const rows = c.vis.map((s) => {
      const q = s.points.filter((p) => p[0] >= c.geom.t0 && p[0] <= c.geom.t1);
      const r = q.length >= 2 ? q : s.points;
      return { name: s.name, pct: r.at(-1)[1] - r[0][1] };
    }).sort((p, q) => q.pct - p.pct);
    text = `${frame}${each} Each line is how much a coin went up or down from the left edge, so coins with different prices can share one chart. ` +
      (rows.length > 1
        ? `Best: ${rows[0].name} ${fmtPct(rows[0].pct)}. Worst: ${rows.at(-1).name} ${fmtPct(rows.at(-1).pct)}. Gap between them: ${Math.abs(rows[0].pct - rows.at(-1).pct).toFixed(1)} points.`
        : `${rows[0].name}: ${fmtPct(rows[0].pct)}.`) +
      ` The tools below are drawn on ${fs.name} (your main coin when it's in the chart).`;
  }

  const y = a.ys.at(-1);
  if (tools.fib) {
    const r = a.up ? (a.hi - y) / a.rng : (y - a.lo) / a.rng;
    const above = a.fib.filter((l) => l.y > y).sort((p, q) => p.y - q.y)[0], below = a.fib.filter((l) => l.y <= y).sort((p, q) => q.y - p.y)[0];
    lines.push(`φ Fibonacci: dotted lines split the ${a.up ? "rise" : "drop"} from ${F(a.up ? a.lo : a.hi)} to ${F(a.up ? a.hi : a.lo)}. ` +
      `Price has ${a.up ? "given back" : "won back"} ${Math.round(r * 100)}% of it${above && below ? `, sitting between the ${+(below.r * 100).toFixed(1)}% (${F(below.y)}) and ${+(above.r * 100).toFixed(1)}% (${F(above.y)}) lines` : ""}. The gold band (50–61.8%) is where pullbacks often stop.`);
  }
  if (tools.sig) {
    const fa = a.fast && a.fast.at(-1) != null ? (a.fast.at(-1) > a.slow.at(-1) ? "the fast average is above the slow one (short-term up)" : "the fast average is below the slow one (short-term down)") : "too few points for averages";
    lines.push(`▲▼ Signals: red ▼ / green ▲ mark ${a.piv.length} swing highs and lows; blue and purple lines are the 9- and 21-point averages: ${fa}. ` +
      `${a.patterns.length ? `M/W marks a double top/bottom (${a.patterns.length}).` : "No double top or bottom right now."}${a.divs.length ? ` Dashed lines mark ${a.divs.length} RSI/MACD divergence${a.divs.length > 1 ? "s" : ""}.` : ""}`);
  }
  if (tools.vol && c.kind === "price") {
    lines.push(a.vol
      ? `▮ Volume: bars along the bottom are dollars traded per point (green = price closed up, red = down). Latest volume is ${a.vol.recentX.toFixed(1)}× normal; ${a.vol.ratio >= 1.3 ? "buyers" : a.vol.ratio <= 0.77 ? "sellers" : "neither side"} ${a.vol.ratio >= 1.3 || a.vol.ratio <= 0.77 ? "are doing more of the trading" : "is clearly in charge"}.`
      : "▮ Volume: not available for this view.");
  }
  if (tools.sr) {
    const sup = a.zones.filter((z) => z.mid < y).sort((p, q) => q.mid - p.mid)[0], res = a.zones.filter((z) => z.mid >= y).sort((p, q) => p.mid - q.mid)[0];
    lines.push(`≡ S/R zones: shaded bands where price turned at least twice (green = support below price, red = resistance above). ` +
      (a.zones.length ? `${sup ? `Nearest support ${F(sup.mid)} (${sup.touches}×). ` : "No support zone below. "}${res ? `Nearest resistance ${F(res.mid)} (${res.touches}×).` : "No resistance zone above."}` : "None on this view yet."));
  }
  if (tools.bb) {
    const b = a.bbInfo;
    lines.push(b
      ? `◌ Bands: price stays inside these about 95% of the time. Now ${({ above: "above the top band (stretched up)", below: "below the bottom band (stretched down)", upper: "in the upper half", lower: "in the lower half" })[b.pos]}; the bands are ${b.squeeze ? "squeezed tight, so a big move is likely soon" : b.wide ? "very wide, so a big move is already under way" : "a normal width"}.`
      : "◌ Bands: need at least 30 points. Pick a longer time frame.");
  }
  if (tools.macd) {
    const i = a.ys.length - 1, m = a.macd;
    lines.push(m && m.line[i] != null && m.sig[i] != null
      ? `∿ MACD${c.kind === "price" ? " (panel under the chart)" : ""}: blue = momentum, orange = its signal line, bars = the gap. Now ${m.line[i] > m.sig[i] ? "above" : "below"} the signal with ${Math.abs(m.hist[i]) > Math.abs(m.hist[i - 1] ?? 0) ? "growing" : "shrinking"} bars: momentum ${m.line[i] > m.sig[i] ? "up" : "down"}, ${Math.abs(m.hist[i]) > Math.abs(m.hist[i - 1] ?? 0) ? "getting stronger" : "fading"}.`
      : "∿ MACD: needs at least 40 points. Pick a longer time frame.");
  }
  const off = TOOL_LIST.filter(([k]) => !tools[k] && !(k === "vol" && c.kind === "pct")).map(([, l]) => l.replace(/^\S+ /, ""));
  if (off.length) lines.push(`Off: ${off.join(", ")}. Tap them above the chart to add them.`);
  return { icon: "?", cls: "info", title: "Reading this chart", text, why: lines, explain: true };
}

// ---------- chart component (used by every chart) ----------
// series: [{ name, color, width, points: [[timeMs, y, price]] }]
// kind "price": y is the price, one coin, shaded.  kind "pct": y is % change, many coins.
class Chart {
  constructor(el, kind, { onHover, focus } = {}) {
    this.el = el;
    this.kind = kind;
    this.onHover = onHover || (() => {});
    this.focus = focus || ((series) => series[0]); // which line gets Fibonacci + signals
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
      <button class="chart-note" type="button" hidden></button>
      <div class="plot"><svg></svg><div class="tip" hidden></div><div class="plot-msg"></div></div>`;
    this.uid = "clip" + Math.random().toString(36).slice(2);
    this.view = null; // { t0, t1 } while zoomed in
    this.noteEl = el.querySelector(".chart-note");
    this.noteEl.addEventListener("click", () => { if (this.view) this.resetZoom(); });
    this.plot = el.querySelector(".plot");
    this.svg = el.querySelector("svg");
    this.tip = el.querySelector(".tip");
    this.msg = el.querySelector(".plot-msg");

    el.querySelector(".expand").addEventListener("click", () => toggleBig(this.card));

    // Fibonacci / Signals switches above the chart, hint list below it
    this.toolsEl = document.createElement("div");
    this.toolsEl.className = "tools";
    this.card.insertBefore(this.toolsEl, el);
    this.hintsEl = document.createElement("div");
    this.hintsEl.className = "hints";
    this.card.appendChild(this.hintsEl);
    this.toolsEl.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-tool]");
      if (!b) return;
      tools[b.dataset.tool] = !tools[b.dataset.tool];
      store("tools", tools);
      charts.forEach((c) => c.draw());
    });
    this.hintsEl.addEventListener("click", (ev) => {
      const h = ev.target.closest("[data-t]");
      if (!h) return;
      this.hoverT = Number(h.dataset.t);
      if (this.view && (this.hoverT < this.view.t0 || this.hoverT > this.view.t1)) this.view = null;
      this.draw();
      this.plot.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    charts.push(this);
    new ResizeObserver(() => this.draw()).observe(this.plot);

    // ---- one finger: dot with price · two fingers: pinch to zoom, slide to move · double-tap: reset ----
    const rel = (ev) => ev.clientX - this.plot.getBoundingClientRect().left;
    const pick = (ev) => {
      const g = this.geom;
      if (!g) return;
      this.hoverT = Math.min(Math.max(g.tAt(rel(ev)), g.t0), g.t1);
      this.requestDraw();
    };
    this.pointers = new Map();
    this.pinch = null;
    this.lastTap = 0;
    this.plot.addEventListener("pointerdown", (ev) => {
      this.pointers.set(ev.pointerId, rel(ev));
      if (this.pointers.size === 2 && this.geom) {
        const [a, b] = [...this.pointers.values()];
        const g = this.geom, c = (a + b) / 2;
        this.pinch = { d: Math.abs(a - b) || 1, width: g.t1 - g.t0, tc: g.tAt(c) };
        this.hoverT = null;
        this.requestDraw();
        return;
      }
      if (this.pointers.size > 1) return;
      const now = Date.now(), x = rel(ev);
      if (now - this.lastTap < 300 && Math.abs(x - this.lastTapX) < 30) { // double-tap
        this.lastTap = 0;
        this.hoverT = null;
        this.resetZoom();
        return;
      }
      this.lastTap = now;
      this.lastTapX = x;
      pick(ev);
    });
    this.plot.addEventListener("pointermove", (ev) => {
      if (!this.pointers.has(ev.pointerId)) { // mouse hovering without a click
        if (ev.pointerType === "mouse") pick(ev);
        return;
      }
      this.pointers.set(ev.pointerId, rel(ev));
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const d = Math.abs(a - b) || 1;
        // keep the moment that was between the fingers under them: zooms and slides together
        this.zoomTo(this.pinch.tc, (this.pinch.width * this.pinch.d) / d, (a + b) / 2);
      } else if (!this.pinch) {
        pick(ev);
      }
    });
    const lift = (ev) => {
      this.pointers.delete(ev.pointerId);
      if (!this.pointers.size) this.pinch = null; // until both fingers are up, no dot jumps
    };
    ["pointerup", "pointercancel"].forEach((t) => this.plot.addEventListener(t, lift));
    this.plot.addEventListener("pointerleave", (ev) => {
      lift(ev);
      if (ev.pointerType === "mouse") { this.hoverT = null; this.requestDraw(); }
    });
    // Safari's own pinch would zoom the whole page instead
    this.plot.addEventListener("gesturestart", (ev) => ev.preventDefault());
    // computers: trackpad pinch (ctrl + wheel) anywhere, plain wheel in full screen
    this.plot.addEventListener("wheel", (ev) => {
      if (!ev.ctrlKey && !this.card.classList.contains("big")) return; // let the page scroll
      ev.preventDefault();
      const g = this.geom;
      if (!g) return;
      const x = rel(ev);
      this.zoomTo(g.tAt(x), (g.t1 - g.t0) * Math.exp(ev.deltaY * 0.01), x);
    }, { passive: false });
  }

  // Zoom so the moment tc sits at pixel cx and the window is `width` ms wide
  zoomTo(tc, width, cx) {
    const g = this.geom, f = this.full;
    if (!g || !f) return;
    const total = f.t1 - f.t0;
    width = Math.min(Math.max(width, f.minWidth), total);
    let t0 = tc - ((cx - g.padL) / g.plotW) * width;
    t0 = Math.min(Math.max(t0, f.t0), f.t1 - width);
    this.view = width >= total * 0.999 ? null : { t0, t1: t0 + width };
    this.requestDraw();
  }

  resetZoom() {
    this.view = null;
    this.requestDraw();
  }

  requestDraw() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = null; this.draw(); });
  }

  set(series, span, { message = "", note = "", key = "", pauses = [], gapMs = 0, fills = [], gran = null, rangeLabel = "" } = {}) {
    this.gran = gran; this.rangeLabel = rangeLabel;
    this.fills = fills; // [{ a, b, src }]: stretches priced from another exchange
    this.series = series.filter((s) => s.points.length);
    this.pauses = pauses;  // [[fromMs, toMs]] with no trading: shaded, line broken
    this.gapMs = gapMs;    // break a line where points are further apart than this
    if (key !== this.key) { this.hoverT = null; this.view = null; } // new range or coin: start unzoomed
    this.key = key;
    this.span = span;
    this.message = message;
    this.note = note;
    this.draw();
  }

  draw() {
    this.el.classList.toggle("with-panel", !!tools.macd); // taller chart when the MACD panel is on
    const w = this.plot.clientWidth, h = this.plot.clientHeight;
    const full = this.series.flatMap((s) => s.points);
    this.msg.textContent = full.length ? "" : this.message || "Loading…";
    if (!w || !h || !full.length) {
      this.svg.innerHTML = ""; this.tip.hidden = true; this.geom = null; this.head("", "");
      this.renderNote();
      this.renderHints([], null);
      return;
    }

    // whole data range, and the part on screen (all of it unless zoomed)
    const T0 = Math.min(...full.map((p) => p[0]), ...this.pauses.map((pz) => pz[0]));
    const T1 = Math.max(...full.map((p) => p[0]));
    const most = Math.max(...this.series.map((s) => s.points.length));
    this.full = { t0: T0, t1: T1, minWidth: ((T1 - T0) * 6) / Math.max(most, 6) }; // at least ~6 points
    if (this.view && (this.view.t1 > T1 || this.view.t0 < T0)) {
      const width = Math.min(this.view.t1 - this.view.t0, T1 - T0); // live data moved: stay in bounds
      const t0 = Math.min(Math.max(this.view.t0, T0), T1 - width);
      this.view = { t0, t1: t0 + width };
    }
    const v0 = this.view ? this.view.t0 : T0, v1 = this.view ? this.view.t1 : T1;
    const inView = (pts) => {
      if (!this.view) return pts;
      let a = pts.findIndex((p) => p[0] >= v0);
      if (a < 0) return pts.slice(-1);
      let b = pts.length - 1;
      while (b > a && pts[b][0] > v1) b--;
      return pts.slice(Math.max(0, a - 1), b + 2); // one extra point each side so lines reach the edges
    };
    const vis = this.series.map((s) => ({ ...s, points: inView(s.points) }));
    this.vis = vis;
    const all = vis.flatMap((s) => s.points.filter((p) => p[0] >= v0 && p[0] <= v1));
    if (!all.length) all.push(...vis.flatMap((s) => s.points));
    const viewSpan = this.view ? (v1 - v0) / 1000 : this.span;
    // daily candles: show dates only, never a time of day
    const s0 = this.series[0].points;
    this.daily = s0.length > 1 && (s0.at(-1)[0] - s0[0][0]) / (s0.length - 1) >= 80_000_000;
    this.viewSpan = viewSpan;

    // analysis of the focus line (used by the tools and the explanation)
    const fs = this.focus(vis);
    const a = fs && fs.points.length >= 5 ? analyze(fs.points) : null;

    const ys = all.map((p) => p[1]);
    if (a && tools.bb && a.bb) ys.push(...a.bb.up.filter((v) => v != null), ...a.bb.lo.filter((v) => v != null));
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
    const panelH = a && tools.macd && a.macd ? Math.round(Math.min(80, h * 0.22)) : 0; // MACD panel at the bottom
    const bot = h - padB - panelH;                     // bottom of the price area
    const showVol = this.kind === "price" && tools.vol && a && a.vol;
    const volH = showVol ? (bot - padT) * 0.2 : 0;     // volume bars along the bottom of the price area
    const t0 = v0, t1 = v1, plotW = w - padL - padR;
    const x = (t) => padL + ((t - t0) / (t1 - t0 || 1)) * plotW;
    const y = (v) => padT + (1 - (v - min) / (max - min)) * (bot - volH * 0.6 - padT);
    this.geom = { t0, t1, padL, plotW, tAt: (px) => t0 + ((px - padL) / plotW) * (t1 - t0) };

    let out = "";
    for (const v of ticks) {
      const zero = this.kind === "pct" && Math.abs(v) < step / 1e6;
      out += `<line x1="${padL}" x2="${w - padR}" y1="${y(v)}" y2="${y(v)}" class="${zero ? "zero" : "grid"}"/>` +
        `<text x="${w - padR + 6}" y="${y(v) + 4}" class="axis">${label(v)}</text>`;
    }
    [t0, (t0 + t1) / 2, t1].forEach((t, i) => {
      const anchor = ["start", "middle", "end"][i];
      out += `<text x="${i === 2 ? w - padR : x(t)}" y="${h - 5}" text-anchor="${anchor}" class="axis">${fmtTick(t, viewSpan)}</text>`;
    });

    // everything below is clipped to the plot area (zoomed lines run past the edges)
    out += `<clipPath id="${this.uid}"><rect x="${padL}" y="0" width="${plotW}" height="${h - padB}"/></clipPath><g clip-path="url(#${this.uid})">`;
    for (const f of this.fills || []) {
      const xa = Math.max(padL, x(f.a)), xb = Math.min(w - padR, x(f.b));
      if (xb - xa < 2) continue;
      out += `<rect x="${xa}" y="${padT}" width="${xb - xa}" height="${bot - padT}" class="fill-band"/>`;
      if (xb - xa > 60) out += `<text x="${xa + 4}" y="${padT + 10}" class="pause-label">${f.src} prices</text>`;
    }
    for (const [a, b] of this.pauses) {
      if (b < t0 || a > t1) continue;
      const xa = Math.max(padL, x(a)), xb = Math.min(w - padR, x(b));
      out += `<rect x="${xa}" y="${padT}" width="${Math.max(0, xb - xa)}" height="${bot - padT}" class="pause"/>`;
      if (xb - xa > 90) out += `<text x="${(xa + xb) / 2}" y="${h / 2}" text-anchor="middle" class="pause-label">No trading on Coinbase</text>`;
    }
    if (showVol) {
      const pts = fs.points, shown = pts.filter((p) => p[0] >= t0 && p[0] <= t1);
      const vmax = Math.max(...shown.map((p) => p[3] || 0)) || 1;
      const bw = Math.max(1, (plotW / Math.max(1, shown.length)) * 0.7);
      pts.forEach((p, i) => {
        if (!p[3]) return;
        const bh = Math.max(1, (p[3] / vmax) * volH);
        out += `<rect x="${(x(p[0]) - bw / 2).toFixed(1)}" y="${(bot - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" class="vol ${i && p[2] < pts[i - 1][2] ? "dn" : "up"}"/>`;
      });
    }
    if (a && tools.sr) {
      for (const z of a.zones) {
        const ya = y(z.hi), yb = y(z.lo);
        out += `<rect x="${padL}" width="${plotW}" y="${ya}" height="${Math.max(2, yb - ya)}" class="zone ${z.kind}"/>` +
          `<text x="${w - padR - 4}" y="${ya - 2}" text-anchor="end" class="zone-label ${z.kind}">${z.kind === "support" ? "S" : "R"} · ${z.touches}×</text>`;
      }
    }
    if (a && tools.bb && a.bb) {
      const P = (arr) => arr.map((v, i) => (v == null ? "" : `${arr[i - 1] == null ? "M" : "L"}${x(fs.points[i][0]).toFixed(1)},${y(v).toFixed(1)}`)).join("");
      const first = a.bb.up.findIndex((v) => v != null);
      const upPts = a.bb.up.map((v, i) => (v == null ? null : `${x(fs.points[i][0]).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean);
      const loPts = a.bb.lo.map((v, i) => (v == null ? null : `${x(fs.points[i][0]).toFixed(1)},${y(v).toFixed(1)}`)).filter(Boolean).reverse();
      if (first >= 0) out += `<path d="M${upPts.join("L")}L${loPts.join("L")}Z" class="bb-fill"/>`;
      out += `<path d="${P(a.bb.up)}" class="bb"/><path d="${P(a.bb.lo)}" class="bb"/><path d="${P(a.bb.mid)}" class="bb-mid"/>`;
    }
    // split a line where the data has a big hole, so no fake straight line is drawn across it
    const segments = (pts) => {
      const segs = [[]];
      pts.forEach((p, i) => {
        if (i && this.gapMs && p[0] - pts[i - 1][0] > this.gapMs) segs.push([]);
        segs.at(-1).push(p);
      });
      return segs;
    };
    for (const s of vis) {
      // price chart: green if up over the range, red if down (follows live trades)
      if (this.kind === "price") s.color = s.points.at(-1)[2] >= s.points[0][2] ? "#2ea043" : "#f85149";
      const segs = segments(s.points);
      const d = segs.map((seg) => seg.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("")).join("");
      if (this.kind === "price") {
        for (const seg of segs) {
          const sd = seg.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
          out += `<path d="${sd}L${x(seg.at(-1)[0])},${bot}L${x(seg[0][0])},${bot}Z" fill="${s.color}" opacity="0.12"/>`;
        }
      }
      out += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" stroke-linejoin="round"/>`;
      if (s.points.length === 1) out += `<circle cx="${x(s.points[0][0])}" cy="${y(s.points[0][1])}" r="3" fill="${s.color}"/>`;
    }

    // Fibonacci + signals on the focus line
    let hints = [];
    if (a) {
      const toPrice = (v) => (this.kind === "price" ? v : fs.base * (1 + v / 100));
      const X = (i) => x(fs.points[i][0]), Y = (i) => y(a.ys[i]);
      if (tools.fib) {
        const z = a.fib.filter((l) => l.r === 0.5 || l.r === 0.618).map((l) => y(l.y));
        out += `<rect x="${padL}" width="${w - padL - padR}" y="${Math.min(...z)}" height="${Math.abs(z[0] - z[1])}" class="fib-zone"/>`;
        for (const l of a.fib) {
          out += `<line x1="${padL}" x2="${w - padR}" y1="${y(l.y)}" y2="${y(l.y)}" class="fib"/>` +
            `<text x="${padL + 4}" y="${y(l.y) - 3}" class="fib-label">${+(l.r * 100).toFixed(1)}% ${fmtPrice(toPrice(l.y))}</text>`;
        }
      }
      if (tools.sig) {
        if (a.fast) {
          for (const [ma, cls] of [[a.fast, "ma-fast"], [a.slow, "ma-slow"]]) {
            const pts = fs.points;
            const d = ma.map((v, i) => {
              if (v == null) return "";
              // restart the average line after a gap in the data (e.g. a trading pause)
              const gap = this.gapMs && i && pts[i][0] - pts[i - 1][0] > this.gapMs;
              return `${ma[i - 1] == null || gap ? "M" : "L"}${X(i).toFixed(1)},${y(v).toFixed(1)}`;
            }).join("");
            out += `<path d="${d}" class="${cls}"/>`;
          }
          for (const c of a.crosses) {
            out += `<circle cx="${X(c.i)}" cy="${y(a.fast[c.i])}" r="6" class="cross ${c.type}"/>`;
          }
        }
        for (const p of a.piv) {
          const px = X(p.i), py = Y(p.i);
          out += p.type === "H"
            ? `<path d="M${px - 5},${py - 13}L${px + 5},${py - 13}L${px},${py - 6}Z" class="piv-h"/>`
            : `<path d="M${px - 5},${py + 13}L${px + 5},${py + 13}L${px},${py + 6}Z" class="piv-l"/>`;
        }
        for (const p of a.patterns) {
          const top = p.type === "top", lvl = (a.ys[p.a] + a.ys[p.b]) / 2;
          out += `<line x1="${X(p.a)}" x2="${w - padR}" y1="${y(lvl)}" y2="${y(lvl)}" class="${top ? "res" : "sup"}"/>` +
            `<text x="${(X(p.a) + X(p.b)) / 2}" y="${top ? Math.max(12, y(lvl) - 18) : Math.min(bot - 4, y(lvl) + 28)}" text-anchor="middle" class="pat ${top ? "down" : "up"}">${top ? "M double top" : "W double bottom"}</text>`;
        }
        for (const d of a.divs) {
          out += `<line x1="${X(d.a)}" y1="${Y(d.a)}" x2="${X(d.b)}" y2="${Y(d.b)}" class="div ${d.type}"/>` +
            `<text x="${X(d.b)}" y="${d.type === "bear" ? Y(d.b) - 20 : Y(d.b) + 30}" text-anchor="end" class="pat ${d.type === "bull" ? "up" : "down"}">${d.ind} div</text>`;
        }
      }
      if (panelH) {
        // MACD panel: histogram bars + MACD line + signal line
        const m = a.macd, top = bot + 20, pb = h - padB - 2;
        const vals = [...m.line, ...m.sig].filter((v) => v != null);
        const mx = Math.max(...vals.map(Math.abs), ...m.hist.filter((v) => v != null).map(Math.abs)) || 1;
        const my = (v) => (top + pb) / 2 - (v / mx) * ((pb - top) / 2);
        out += `<line x1="${padL}" x2="${w - padR}" y1="${bot + 3}" y2="${bot + 3}" class="panel-sep"/>` +
          `<line x1="${padL}" x2="${w - padR}" y1="${my(0)}" y2="${my(0)}" class="grid"/>`;
        const bw = Math.max(1, (plotW / Math.max(1, fs.points.length)) * 0.6);
        m.hist.forEach((v, i) => {
          if (v == null) return;
          const yy = my(v), y0 = my(0);
          out += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${Math.min(yy, y0).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, Math.abs(yy - y0)).toFixed(1)}" class="vol ${v >= 0 ? "up" : "dn"}"/>`;
        });
        const P = (arr) => arr.map((v, i) => (v == null ? "" : `${arr[i - 1] == null ? "M" : "L"}${X(i).toFixed(1)},${my(v).toFixed(1)}`)).join("");
        out += `<path d="${P(m.line)}" class="macd-line"/><path d="${P(m.sig)}" class="macd-sig"/>`;
      }
      if (tools.fib || tools.sig || tools.sr || tools.vol || tools.bb || tools.macd) hints = buildHints(a, fs.points, toPrice, viewSpan, fs.name);
      hints.unshift(buildExplain(this, a, fs, toPrice));
    }
    out += `</g>`;
    if (panelH) out += `<text x="${padL + 4}" y="${bot + 16}" class="fib-label">MACD 12·26·9</text>`;
    this.renderHints(hints, fs);
    this.renderNote();

    // tapped / hovered point: dot on each line + box with price and time
    if (this.hoverT != null) {
      const hits = vis.map((s) => ({ s, p: nearest(s.points, this.hoverT) }));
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
    const when = fmtFull(hits[0].p[0], this.daily ? Infinity : this.viewSpan);
    let body;
    if (this.kind === "price") {
      const p = hits[0].p, first = hits[0].s.points[0][2];
      const pct = ((p[2] - first) / first) * 100, t = trend(pct);
      body = `<b class="tip-price">${fmtPrice(p[2])}</b><span class="${t.cls}">${t.arrow} ${fmtPct(pct)} ${this.view ? "in view" : "in range"}</span>`;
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
    if (!this.vis || !this.vis.length) return;
    if (this.kind === "price") {
      const prices = this.vis[0].points.filter((p) => p[0] >= this.geom.t0 && p[0] <= this.geom.t1).map((p) => p[2]);
      if (!prices.length) return;
      const pct = ((prices.at(-1) - prices[0]) / prices[0]) * 100, t = trend(pct);
      this.head(`Low ${fmtPrice(Math.min(...prices))} · High ${fmtPrice(Math.max(...prices))}`,
        `<span class="${t.cls}">${t.arrow} ${fmtPct(pct)}</span>`);
    } else {
      this.head("% change over range", `${fmtTick(this.geom.t0, this.viewSpan)} → ${fmtTick(this.geom.t1, this.viewSpan)}`);
    }
  }

  renderHints(hints, fs) {
    this.toolsEl.innerHTML =
      TOOL_LIST.filter(([k]) => !(k === "vol" && this.kind === "pct"))
        .map(([k, label]) => `<button data-tool="${k}" class="tool ${tools[k] ? "on" : ""}" aria-pressed="${tools[k]}">${label}</button>`).join("") +
      (fs && this.kind === "pct" ? `<span class="tools-for">on ${escapeHtml(fs.name)}</span>` : "");
    if (!hints.length) { this.hintsEl.innerHTML = ""; return; }
    this.hintsEl.innerHTML = hints.map((h) =>
      `<div class="hint ${h.t ? "tap" : ""} ${h.outlook ? "outlook " + h.cls : ""} ${h.explain ? "explain" : ""}" ${h.t ? `data-t="${h.t}" role="button" tabindex="0"` : ""}>
        <span class="hint-icon ${h.cls}">${h.icon}</span>
        <div><b>${escapeHtml(h.title)}</b><p>${escapeHtml(h.text)}</p>${h.why ? `<ul>${h.why.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : ""}</div>
      </div>`).join("") +
      `<p class="hint-note">Classic chart-reading signals, the same ones taught for stocks. They show what traders watch, not what will happen. Not financial advice.</p>`;
  }

  renderNote() {
    const parts = [];
    if (this.view) parts.push("🔍 Zoomed in · double-tap or tap here to reset");
    else if (this.note) parts.push(this.note);
    this.noteEl.hidden = !parts.length;
    this.noteEl.textContent = parts.join(" ");
    this.noteEl.classList.toggle("zoomed", !!this.view);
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
const compareChart = new Chart($("compare-chart"), "pct", {
  onHover: (t) => renderLegend(t),
  focus: (series) => series.find((s) => s.id === coin) || series[0], // signals follow your main coin
});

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
    const raw = await cbJson(`${API}/${id}-USD/stats`);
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
    loadMarketRead();
  } catch {
    if (!market) $("changes").innerHTML = `<span class="meta">% changes loading… retrying next minute</span>`;
  }
}

// ---------- market read: time frames agreeing, link to Bitcoin, Fear & Greed ----------
const MTF = [["1H", "1h"], ["4H", "4h"], ["24H", "24h"], ["7D", "7d"], ["30D", "30d"], ["1Y", "1y"]];
const FNG_URL = "https://api.alternative.me/fng/?limit=8";
let fngCache = null;
async function loadFng() {
  if (fngCache && Date.now() - fngCache.at < 3_600_000) return fngCache.data;
  const d = await getJson(FNG_URL);
  fngCache = { at: Date.now(), data: d.data || [] };
  return fngCache.data;
}
// how closely two coins move together: correlation of their period-to-period % moves (-1..1)
function correlation(a, b) {
  const bm = new Map(b.map((p) => [p[0], p[1]]));
  const pairs = a.filter((p) => bm.has(p[0])).map((p) => [p[1], bm.get(p[0])]);
  const ra = [], rb = [];
  for (let i = 1; i < pairs.length; i++) {
    ra.push(pairs[i][0] / pairs[i - 1][0] - 1);
    rb.push(pairs[i][1] / pairs[i - 1][1] - 1);
  }
  if (ra.length < 10) return null;
  const m = (v) => v.reduce((t, x) => t + x, 0) / v.length, ma = m(ra), mb = m(rb);
  let num = 0, da = 0, db = 0;
  ra.forEach((x, i) => { num += (x - ma) * (rb[i] - mb); da += (x - ma) ** 2; db += (rb[i] - mb) ** 2; });
  return da && db ? num / Math.sqrt(da * db) : null;
}
async function loadMarketRead() {
  const id = coin, name = coinInfo(id).name;
  const frames = await Promise.all(MTF.map(async ([label, key]) => {
    try {
      const pts = (await getSeries(id, key)).map(([t, p, v]) => [t, p, p, v || 0]);
      if (pts.length < 10) return { label, key };
      const o = buildOutlook(analyze(pts), pts, (v) => v, range(key).span, name);
      return { label, key, cls: o.cls, score: o.score };
    } catch { return { label, key }; }
  }));
  let corr = null, btc24 = null;
  if (id !== "BTC") {
    try {
      const [mine, btc] = await Promise.all([getSeries(id, "30d"), getSeries("BTC", "30d")]);
      corr = correlation(mine, btc);
      const b = livePrices.BTC;
      if (b?.price && b?.open24h) btc24 = ((b.price - b.open24h) / b.open24h) * 100;
      else { const d = await getSeries("BTC", "24h"); if (d.length) btc24 = ((d.at(-1)[1] - d[0][1]) / d[0][1]) * 100; }
    } catch {}
  }
  let fng = null;
  try { fng = await loadFng(); } catch {}
  if (id !== coin) return;
  renderMarketRead(name, frames, corr, btc24, fng);
}
function renderMarketRead(name, frames, corr, btc24, fng) {
  const dir = (list) => {
    const sc = list.filter((f) => f.score != null).map((f) => f.score);
    if (!sc.length) return 0;
    const up = sc.filter((v) => v >= 2.5).length, dn = sc.filter((v) => v <= -2.5).length;
    return up > dn ? 1 : dn > up ? -1 : 0;
  };
  const short = dir(frames.slice(0, 3)), long = dir(frames.slice(3));
  const sum =
    short === 1 && long === 1 ? "Short and long time frames both lean up. When they agree like this, the signal is at its strongest."
    : short === -1 && long === -1 ? "Short and long time frames both lean down. When they agree like this, the signal is at its strongest."
    : short === 1 && long === -1 ? "Short-term bounce inside a longer downtrend. Rallies like this often stall at resistance."
    : short === -1 && long === 1 ? "Short-term dip inside a longer uptrend. Dips like this have often been bought."
    : short === 1 ? "Short time frames lean up; the longer ones have no clear direction."
    : short === -1 ? "Short time frames lean down; the longer ones have no clear direction."
    : long === 1 ? "Longer time frames lean up; short-term is undecided."
    : long === -1 ? "Longer time frames lean down; short-term is undecided."
    : "Time frames disagree or are flat: no clear edge right now.";
  const chips = frames.map((f) => {
    const arrow = f.cls === "up" ? "▲" : f.cls === "down" ? "▼" : f.cls === "flat" ? "↔" : "…";
    return `<button class="mtf-chip ${f.cls || ""}" data-range="${f.key}"><span>${f.label}</span>${arrow}</button>`;
  }).join("");

  let corrHtml = "";
  if (corr != null) {
    const strength = corr >= 0.7 ? "strongly" : corr >= 0.4 ? "somewhat" : "barely";
    const bt = btc24 != null ? trend(btc24) : null;
    corrHtml = `<div class="read-row"><b>Link to Bitcoin</b><p>Over the last 30 days ${escapeHtml(name)} moved <b>${strength}</b> with Bitcoin
      (correlation ${corr.toFixed(2)}, where 1 = moves in lockstep, 0 = no link).
      ${bt ? `Bitcoin is <span class="${bt.cls}">${bt.arrow} ${fmtPct(btc24)}</span> in 24h.` : ""}
      ${corr >= 0.7 ? `When Bitcoin moves big, ${escapeHtml(name)} usually follows.` : corr < 0.4 ? `${escapeHtml(name)} is moving on its own news more than with Bitcoin.` : ""}</p></div>`;
  }
  let fngHtml = "";
  if (fng && fng.length) {
    const v = +fng[0].value, cls = v <= 25 ? "down" : v >= 75 ? "up" : "flat";
    const ago = (k) => (fng[k] ? `${fng[k].value}` : "--");
    fngHtml = `<div class="read-row"><b>Fear &amp; Greed (whole crypto market)</b>
      <div class="fng"><div class="fng-bar"><span style="left:${v}%"></span></div><b class="${cls}">${v} · ${escapeHtml(fng[0].value_classification)}</b></div>
      <p>Yesterday ${ago(1)} · a week ago ${ago(7)}. A 0–100 mood score built from volatility, momentum, social media and Bitcoin's share.
      ${v <= 25 ? "Extreme fear has often been near buying chances: people sell in panic." : v >= 75 ? "Extreme greed has often been near tops: people buy in excitement." : "Neither extreme right now."}</p></div>`;
  }
  $("market-read").innerHTML = `
    <div class="read-row"><b>All time frames for ${escapeHtml(name)}</b>
      <div class="mtf">${chips}</div><p>${sum} Tap one to open that chart.</p></div>
    ${corrHtml}${fngHtml}`;
  $("market-read").querySelectorAll(".mtf-chip").forEach((b) =>
    b.addEventListener("click", () => {
      document.querySelector(`#price-range .range-btn[data-range="${b.dataset.range}"]`)?.click();
      $("price-card").scrollIntoView({ behavior: "smooth", block: "start" });
    }));
}

// ---------- price chart ----------
async function loadPriceChart() {
  const key = priceRange, id = coin;
  priceChart.el.classList.add("loading");
  try {
    const pts = await getSeries(id, key);
    if (key !== priceRange || id !== coin) return;
    const points = pts.map(([t, p, v]) => [t, p, p, v || 0]);
    const r = range(key), name = coinInfo(id).name;
    const pauses = pts.pauses || [];
    let span = r.span;
    const notes = [];
    if (points.length) {
      const first = pauses.length ? Math.min(points[0][0], pauses[0][0]) : points[0][0];
      if (key === "all") {
        span = (Date.now() - first) / 1000;
        notes.push(`All of ${name}'s history, since ${fmtDate(first)}`);
      } else if (r.gran >= 86_400 && first > Date.now() - r.span * 1000 * 0.95) {
        notes.push(`${name} price data starts ${fmtDate(first)}`); // coin is younger than the range
      }
      for (const f of pts.fills || []) {
        notes.push(`${fmtDate(f.a)} – ${fmtDate(f.b - 86_400_000)}: ${f.src} prices (${
          f.why === "paused" ? `Coinbase had paused ${name}` : `before Coinbase listed ${name}`})`);
      }
      for (const [a, b] of pauses) {
        // a pause that began before this range: only its end date is meaningful here
        const startsBefore = key !== "all" && a <= Date.now() - r.span * 1000 + 2 * 86_400_000;
        notes.push(startsBefore
          ? `${name} trading on Coinbase was paused until ${fmtDate(b)}`
          : `Coinbase paused ${name} trading ${fmtDate(a)} – ${fmtDate(b)}`);
      }
    }
    priceChart.set([{ name, color: "#2ea043", points }], span, {
      message: key === "1m" ? "No trades yet in this minute" : "No data",
      note: notes.join(" · "), key: `${id}:${key}`,
      pauses, gapMs: r.gran >= 21_600 ? 7 * 86_400_000 : 0, fills: pts.fills || [], gran: r.gran, rangeLabel: r.label,
    });
  } catch (e) {
    if (key === priceRange && id === coin) {
      priceChart.set([], range(key).span, { message: `Chart unavailable (${e.message}). Retrying…`, key: `${id}:${key}` });
    }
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

// Headline mood from words (rough, not AI): + for words like "surge", "approval"; − for "lawsuit", "hack"
const POS_RE = /\b(surge[sd]?|surging|soar\w*|rall(y|ies|ied)|jump(s|ed)?|gains?|gained|bull(ish|s)?|approv\w+|wins?|won|victory|partner\w*|adopt\w*|launch\w*|record|all-time high|ath|breakout|break(s)? out|upgrade[sd]?|inflows?|accumulat\w*|recover\w*|boost\w*|spike[sd]?|climb\w*|rebound\w*|optimis\w*|green)\b/gi;
const NEG_RE = /\b(crash\w*|plung\w+|drops?|dropped|falls?|falling|fell|slump\w*|bear(ish|s)?|lawsuit|sue[sd]?|charges?|hack\w*|exploit\w*|scam\w*|fraud|bans?|banned|reject\w*|delist\w*|outflows?|sell-?off|dump\w*|liquidat\w+|warn\w*|fears?|loss(es)?|declin\w+|tumbl\w+|sinks?|sank|slid(e|es|ing)?|risks?|red)\b/gi;
function mood(title) {
  const sc = (title.match(POS_RE) || []).length - (title.match(NEG_RE) || []).length;
  return sc > 0 ? "pos" : sc < 0 ? "neg" : "neu";
}
function renderMood(items) {
  const el = $("news-mood");
  if (!items.length) { el.innerHTML = ""; return; }
  const name = coinInfo(coin).name;
  const c = { pos: 0, neg: 0, neu: 0 }, after = { pos: [], neg: [] };
  for (const n of items) {
    const m = mood(n.title);
    c[m]++;
    const t = n.published_on * 1000;
    if (m !== "neu" && t + 86_400_000 < Date.now()) {
      const p0 = priceAt(t), p1 = priceAt(t + 86_400_000);
      if (p0 && p1) after[m].push(((p1 - p0) / p0) * 100);
    }
  }
  const avg = (v) => (v.length ? v.reduce((t, x) => t + x, 0) / v.length : null);
  const ap = avg(after.pos), an = avg(after.neg);
  const total = items.length, pp = Math.round((c.pos / total) * 100), np = Math.round((c.neg / total) * 100);
  const tone = c.pos > c.neg * 1.5 ? "mostly positive" : c.neg > c.pos * 1.5 ? "mostly negative" : "mixed";
  const fx = (v) => { const t = trend(v); return `<span class="${t.cls}">${t.arrow} ${fmtPct(v)}</span>`; };
  let lead = "";
  if (ap != null && an != null) {
    lead = ap > an + 0.5 ? `So far, good headlines have been followed by better moves than bad ones: news mood is <b>leading</b> ${escapeHtml(name)}'s price.`
      : `Good and bad headlines were followed by similar moves: the news isn't clearly driving ${escapeHtml(name)}'s price right now.`;
  }
  el.innerHTML = `<b>News mood (${NEWS_DAYS} days): ${tone}</b>
    <div class="mood-bar"><span class="pos" style="width:${pp}%"></span><span class="neu" style="width:${100 - pp - np}%"></span><span class="neg" style="width:${np}%"></span></div>
    <p>${c.pos} positive · ${c.neu} neutral · ${c.neg} negative.
    ${ap != null ? `In the 24h after a positive story ${escapeHtml(name)} moved ${fx(ap)} on average` : ""}${ap != null && an != null ? "; " : ""}${an != null ? `after a negative one ${fx(an)}` : ""}${ap != null || an != null ? "." : ""}
    ${lead}</p>
    <p class="meta">Mood is read from headline words like "surge" or "lawsuit": a rough guide, not a judgement of the story.</p>`;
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
  renderMood(items);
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
            <div class="news-meta">${escapeHtml(n.source || "")} · ${timeAgo(pubMs)}${{ pos: ' · <span class="mood pos">positive</span>', neg: ' · <span class="mood neg">negative</span>', neu: "" }[mood(n.title)]}</div>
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
    compareChart.set([], range(key).span, { message: "Tap one or more coins above to compare them.", key });
    return;
  }
  compareChart.el.classList.add("loading");
  const results = await Promise.all(
    coins.map(async (c) => {
      try {
        const pts = await getSeries(c.id, key);
        return pts.length ? { c, pts } : null;
      } catch {
        return { c, error: true };
      }
    })
  );
  if (token !== compareToken) return; // a newer request replaced this one
  compareChart.el.classList.remove("loading");
  compareFailed = results.filter((r) => r && r.error).map((r) => r.c.name);
  const ok = results.filter((r) => r && !r.error);

  // Coins listed later have less history: start every line on the first day they all have data,
  // so the % comparison is fair
  const r = range(key);
  let note = "", span = r.span;
  const series = [];
  if (ok.length) {
    const firsts = ok.map((o) => o.pts[0][0]);
    // first moment every coin has a real (traded) price; repeat because a coin may resume after a pause
    let start = Math.max(...firsts), who = firsts.indexOf(start);
    for (let k = 0; k < 3; k++) {
      const next = ok.map((o) => (o.pts.find((p) => p[0] >= start - r.gran * 500) || o.pts.at(-1))[0]);
      const m = Math.max(...next);
      if (m <= start + r.gran * 500) break;
      start = m;
      who = next.indexOf(m);
    }
    const trimmed = start > Math.min(...firsts) + Math.max(r.gran * 2000, 5000);
    for (const { c, pts } of ok) {
      const kept = trimmed ? pts.filter((p) => p[0] >= start - r.gran * 500) : pts;
      if (!kept.length) continue;
      const base = kept[0][1];
      series.push({
        id: c.id, name: c.name, color: c.color, base,
        width: c.id === coin ? 3 : 2, // your main coin drawn a bit thicker
        points: kept.map(([t, p]) => [t, ((p - base) / base) * 100, p]),
      });
    }
    if (key === "all") span = (Date.now() - start) / 1000;
    if (trimmed) {
      const late = ok[who];
      const resumed = (late.pts.pauses || []).some(([a, b]) => Math.abs(b - start) < 3 * 86_400_000) && late.pts[0][0] < start - 86_400_000;
      note = `Starts ${fmtDate(start)}, when ${late.c.name} ${resumed ? "trading resumed on Coinbase" : "price data begins"}, so all lines start together`;
    } else if (key === "all") {
      note = `All history, since ${fmtDate(start)}`;
    }
    const srcs = [...new Set(ok.flatMap((o) => (o.pts.fills || []).filter((f) => f.b > start).map((f) => `${o.c.name} from ${f.src}`)))];
    if (srcs.length) note += `${note ? " · " : ""}Before Coinbase: ${srcs.join(", ")}`;
  }
  compareChart.set(series, span, { message: "No data yet. Retrying…", note, key, gapMs: r.gran >= 21_600 ? 7 * 86_400_000 : 0, gran: r.gran, rangeLabel: r.label });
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
  $("market-read").innerHTML = "";
  priceChart.set([], range(priceRange).span, { message: "Loading…", key: `${id}:${priceRange}` });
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
