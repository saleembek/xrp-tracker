"""Collect crypto news from public RSS feeds into news.json (no API keys).

Each story is tagged with the coins it mentions (XRP, BTC, DOGE, LTC, SHIB, ADA)
so the app can show news for whichever coin is picked.
Run by .github/workflows/news.yml every 30 minutes. Keeps the last 14 days.
"""
import email.utils
import json
import re
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from hashlib import sha1
from pathlib import Path

DAYS = 14
OUT = Path(__file__).resolve().parent.parent / "news.json"

# coin -> (words that mark a headline as about this coin, Google News search)
COINS = {
    "XRP": (r"xrp|ripple|xrpl|garlinghouse", "XRP OR Ripple crypto"),
    "BTC": (r"bitcoin|btc", "Bitcoin"),
    "DOGE": (r"dogecoin|doge", "Dogecoin"),
    "LTC": (r"litecoin|ltc", "Litecoin"),
    "SHIB": (r"shiba inu|shib|shiba", "\"Shiba Inu\" crypto"),
    "ADA": (r"cardano|ada", "Cardano ADA"),
}
WORDS = {c: re.compile(rf"\b({w})\b", re.I) for c, (w, _) in COINS.items()}


def google_url(query):
    q = urllib.parse.quote_plus(f"{query} when:{DAYS}d")
    return f"https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en"


# (url, source name or None to read it from the feed, coin the feed is about or None)
FEEDS = [(google_url(q), None, c) for c, (_, q) in COINS.items()] + [
    ("https://www.coindesk.com/arc/outboundfeeds/rss/", "CoinDesk", None),
    ("https://cointelegraph.com/rss", "Cointelegraph", None),
    ("https://cointelegraph.com/rss/tag/xrp", "Cointelegraph", "XRP"),
    ("https://decrypt.co/feed", "Decrypt", None),
    ("https://u.today/rss", "U.Today", None),
]


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (news reader)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def coins_in(title):
    return [c for c, rx in WORDS.items() if rx.search(title)]


def parse(url, source, feed_coin):
    root = ET.fromstring(fetch(url))
    items = []
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip()
        date = it.findtext("pubDate")
        if not (title and link and date):
            continue
        try:
            ts = int(email.utils.parsedate_to_datetime(date).timestamp())
        except (TypeError, ValueError):
            continue
        src = source
        if src is None:  # Google News: "Headline - Source"
            src_el = it.find("source")
            src = src_el.text.strip() if src_el is not None and src_el.text else "Google News"
            if title.endswith(" - " + src):
                title = title[: -len(" - " + src)]
        coins = coins_in(title)
        # A coin-specific feed counts for its coin even if the headline doesn't name it
        if feed_coin and feed_coin not in coins:
            coins.append(feed_coin)
        if not coins:  # general feed story about other coins
            continue
        items.append({"title": title, "url": link, "source": src, "published_on": ts, "coins": coins})
    return items


def norm(title):
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()[:80]


def add(found, n):
    key = norm(n["title"])
    if key in found:  # same story from two feeds: merge coin tags
        found[key]["coins"] = sorted(set(found[key]["coins"]) | set(n["coins"]))
    else:
        n["id"] = n.get("id") or sha1(key.encode()).hexdigest()[:12]
        found[key] = n


def main():
    cutoff = time.time() - DAYS * 86400
    found = {}
    for url, source, coin in FEEDS:
        try:
            got = parse(url, source, coin)
            print(f"{len(got):4d} from {url[:90]}")
        except Exception as e:  # one bad feed must not stop the rest
            print(f"   ! {url[:90]}: {e}")
            continue
        for n in got:
            if n["published_on"] >= cutoff:
                add(found, n)

    # Keep stories from the previous run too, so a feed outage doesn't empty the tab
    if OUT.exists():
        try:
            for n in json.loads(OUT.read_text()).get("items", []):
                if n["published_on"] >= cutoff:
                    n.setdefault("coins", ["XRP"])  # files from before coin tags were XRP-only
                    add(found, n)
        except (ValueError, KeyError):
            pass

    items = sorted(found.values(), key=lambda n: n["published_on"], reverse=True)
    OUT.write_text(json.dumps({"updated": int(time.time()), "items": items}, separators=(",", ":")))
    counts = {c: sum(c in n["coins"] for n in items) for c in COINS}
    print(f"saved {len(items)} stories", counts)


if __name__ == "__main__":
    main()
