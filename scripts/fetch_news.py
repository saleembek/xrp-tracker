"""Collect XRP news from public RSS feeds into news.json (no API keys).

Run by .github/workflows/news.yml every 30 minutes. Keeps the last 14 days.
"""
import email.utils
import json
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from hashlib import sha1
from pathlib import Path

DAYS = 14
OUT = Path(__file__).resolve().parent.parent / "news.json"
XRP_WORDS = re.compile(r"\b(xrp|ripple|xrpl|garlinghouse)\b", re.I)

# (url, source name or None to read it from the feed, needs XRP keyword filter)
FEEDS = [
    ("https://news.google.com/rss/search?q=XRP+OR+Ripple+crypto+when:14d&hl=en-US&gl=US&ceid=US:en", None, False),
    ("https://www.coindesk.com/arc/outboundfeeds/rss/", "CoinDesk", True),
    ("https://cointelegraph.com/rss/tag/ripple", "Cointelegraph", False),
    ("https://cointelegraph.com/rss/tag/xrp", "Cointelegraph", False),
    ("https://decrypt.co/feed", "Decrypt", True),
    ("https://u.today/rss", "U.Today", True),
]


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (news reader)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def parse(url, source, filter_xrp):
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
        if filter_xrp and not XRP_WORDS.search(title):
            continue
        items.append({"title": title, "url": link, "source": src, "published_on": ts})
    return items


def norm(title):
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()[:80]


def main():
    cutoff = time.time() - DAYS * 86400
    found = {}
    for url, source, filt in FEEDS:
        try:
            got = parse(url, source, filt)
            print(f"{len(got):4d} from {url}")
        except Exception as e:  # one bad feed must not stop the rest
            print(f"   ! {url}: {e}")
            continue
        for n in got:
            key = norm(n["title"])
            if n["published_on"] >= cutoff and key not in found:
                n["id"] = sha1(key.encode()).hexdigest()[:12]
                found[key] = n

    # Keep stories from the previous run too, so a feed outage doesn't empty the tab
    if OUT.exists():
        try:
            for n in json.loads(OUT.read_text()).get("items", []):
                key = norm(n["title"])
                if n["published_on"] >= cutoff and key not in found:
                    found[key] = n
        except (ValueError, KeyError):
            pass

    items = sorted(found.values(), key=lambda n: n["published_on"], reverse=True)
    OUT.write_text(json.dumps({"updated": int(time.time()), "items": items}, indent=1))
    print(f"saved {len(items)} stories")


if __name__ == "__main__":
    main()
