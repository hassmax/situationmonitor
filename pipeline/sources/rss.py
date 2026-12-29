"""Read news RSS/Atom feeds."""
from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from urllib.parse import urlparse

import feedparser

from common import UTC, clean_text, health_fail, health_ok, http_session, log, make_item


def _entry_time(entry) -> datetime | None:
    st = entry.get("published_parsed") or entry.get("updated_parsed")
    if not st:
        return None
    try:
        return datetime(*st[:6], tzinfo=UTC)
    except (TypeError, ValueError):
        return None


def _outlet_src(src: dict, entry, outlets: dict) -> dict:
    """For a Google News result, the source is the outlet that published it. Listed outlets
    count as their own source; others stay together under the search's own group."""
    info = entry.get("source") or {}
    host = urlparse(info.get("href") or "").netloc.lower().removeprefix("www.")
    title = clean_text(entry.get("title", ""))
    name = (info.get("title") or (title.rsplit(" - ", 1)[1] if " - " in title else "")).strip()
    known = next((outlets[d] for d in (host, host.split(".", 1)[-1]) if d in outlets), None) or outlet_named(name, outlets)
    if known:
        return {**src, **_known(known, int(src.get("weight", 1)))}
    return {**src, "name": f"{name} (via Google News)" if name else src.get("name")}


def _known(known: dict, weight: int) -> dict:
    return {"name": f"{known['name']} (via Google News)", "group": known.get("group") or f"outlet:{known['domain']}",
            "kind": known.get("kind", "news"), "side": known.get("side"),
            "weight": max(3, weight) if known.get("tier") == 1 else weight}


def outlet_named(name: str, outlets: dict) -> dict | None:
    """A listed outlet by the name Google News gives it (its `name`, or one of its `names`), for
    results whose link doesn't give the outlet's domain."""
    key = (name or "").strip().lower()
    if not key:
        return None
    for o in outlets.values():
        if key == str(o.get("name", "")).lower() or key in (str(n).lower() for n in (o.get("names") or [])):
            return o
    return None


def relabel_by_name(reports: list[dict], outlets: dict) -> int:
    """Stored Google News reports from an outlet that wasn't listed then (counted in the shared
    "google-news" group) are credited to it once it is listed."""
    n = 0
    for r in reports:
        src = str(r.get("source", ""))
        if r.get("group") != "google-news" or not src.endswith(" (via Google News)"):
            continue
        known = outlet_named(src[: -len(" (via Google News)")], outlets)
        if known:
            lab = _known(known, int(r.get("weight", 1)))
            r.update(source=lab["name"], group=lab["group"], kind=lab["kind"], side=lab["side"], weight=lab["weight"])
            n += 1
    return n


LABEL_KEYS = ("source", "kind", "side", "group", "weight")


def outlet_labels(items: list[dict]) -> dict[str, dict]:
    """Google News article link -> who published it, from items read this run."""
    return {it["url"]: {k: it.get(k) for k in LABEL_KEYS} for it in items
            if "news.google.com/" in it.get("url", "") and str(it.get("source", "")).endswith("(via Google News)")}


def fetch_outlet_labels(sources: list[dict], session, outlets: dict, days: int) -> dict[str, dict]:
    """Re-read the Google News searches over the last `days` days only to learn who published
    each article (no model calls, nothing new is extracted). Used once, for reports stored
    before outlets were told apart."""
    items = []
    for src in sources:
        if "news.google.com/" not in src["url"]:
            continue
        url = re.sub(r"when%3A\d+[hd]", f"when%3A{days}d", src["url"])
        try:
            r = session.get(url, timeout=25)
            r.raise_for_status()
            feed = feedparser.parse(r.content)
        except Exception as exc:  # noqa: BLE001
            log(f"[rss] outlet lookup for {src.get('name') or url}: {exc}")
            continue
        for entry in feed.entries:
            link = entry.get("link") or ""
            if link:
                items.append({"url": link, **_label(_outlet_src(src, entry, outlets))})
        time.sleep(0.2)
    return outlet_labels(items)


def _label(src: dict) -> dict:
    return {"source": src.get("name"), "kind": src.get("kind", "osint"), "side": src.get("side"),
            "group": src.get("group") or f"rss:{src.get('id') or src['url']}", "weight": int(src.get("weight", 1))}


def relabel(reports: list[dict], labels: dict[str, dict]) -> int:
    """Credit stored Google News reports (and queued items) to the outlet that published them.
    Reports stored before outlets were told apart carry only the search's name."""
    n = 0
    for r in reports:
        lab = labels.get(r.get("url", ""))
        if lab and not str(r.get("source", "")).endswith("(via Google News)") and any(r.get(k) != lab[k] for k in LABEL_KEYS):
            r.update(lab)
            n += 1
    return n


def fetch(sources: list[dict], session, health: dict, lookback_days: int = 0, outlets: dict | None = None) -> list[dict]:
    # Keep Google News requests serial and paced, but let independent publishers
    # load alongside them. A separate session avoids sharing cookies across threads.
    google, direct = [], []
    for index, src in enumerate(sources):
        bucket = google if urlparse(src["url"]).hostname == "news.google.com" else direct
        bucket.append((index, src))

    def read(batch, client):
        results = {}
        for index, src in batch:
            sid = f"rss:{src.get('id') or src['url']}"
            results[index] = _read_feed(src, client, sid, health.get(sid), lookback_days, outlets)
            time.sleep(0.2)
        return results

    if google and direct:
        with http_session() as client, ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(read, google, client)
            results = read(direct, session)
            results.update(pending.result())
    else:
        results = read(google or direct, session)

    # Source order decides which copy of a duplicate article is retained.
    items = []
    for index in range(len(sources)):
        sid, rows, status = results[index]
        health[sid] = status
        items.extend(rows)
    return items


def _read_feed(src, session, sid, previous, lookback_days, outlets):
    items = []
    name = src.get("name") or src.get("id") or src["url"]
    url = src["url"]
    if lookback_days:
        # Google News searches: widen the "when:" window to the backfill period
        url = re.sub(r"when%3A\d+[hd]", f"when%3A{lookback_days}d", url)
    try:
        r = session.get(url, timeout=25)
        r.raise_for_status()
        feed = feedparser.parse(r.content)
        if not feed.entries:
            raise ValueError("feed returned no entries")
        latest = None
        count = 0
        # Newest first: Google News orders search results by relevance, so a cap on the
        # unsorted list can cut off the freshest stories.
        entries = sorted(feed.entries, key=lambda en: _entry_time(en) or datetime.min.replace(tzinfo=UTC), reverse=True)
        for entry in entries[:100]:
            published = _entry_time(entry)
            link = entry.get("link") or ""
            if not published or not link:
                continue
            title = clean_text(entry.get("title", ""))
            summary = clean_text(entry.get("summary", ""))[:600]
            text = title + (f"\n{summary}" if summary and summary != title else "")
            origin = _outlet_src(src, entry, outlets or {}) if "news.google.com/" in url else src
            items.append(make_item(origin, "rss", sid, link, text, published,
                                   uid=entry.get("id") or link))
            count += 1
            latest = published if latest is None or published > latest else latest
        status = health_ok(name, "rss", latest, count, previous)
    except Exception as exc:  # noqa: BLE001
        log(f"[rss] {name}: {exc}")
        status = health_fail(name, "rss", exc, previous)
    return sid, items, status
