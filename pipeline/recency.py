"""Catch old news that arrives with a fresh date.

News feeds, Google News above all, sometimes list an old article with a new date (a site
republished or updated it), and a bare headline like "US submarine sinks Iranian ship" gives the
extraction model no way to tell. So every event built only from news feeds is checked:

  1. Search Google News for the event's key words around the event's own date ("recent") and in
     articles at least AGE_DAYS older ("older").
  2. No older coverage on the topic: the event is new and stays.
  3. Recent headlines that repeat an older headline are republished copies, not current
     coverage, and are set aside. (Current coverage alone used to settle it, but an old story
     that is being talked about again, such as a new claim about a strike months ago, has
     plenty of it.)
  4. The model compares the event with the recent and older headlines and says whether it is
     the same specific incident as an older one. New claims or details about an older incident
     count as old: the map shows incidents when they happened. Another incident of the same
     kind (another strike on the same city) does not. The event is dropped only when the model
     names the matching older headline. Every drop is logged with it.

Model calls: one per run at most, and at most every MODEL_GAP unless MODEL_BATCH events are
waiting, from the shared daily budget.

Held back: a headline like "Yemen's Houthis launched ballistic missiles at Israel" describes an
attack that recurs, so the model can't tell a March article relisted today from a new attack, and
rightly keeps "another incident of the same kind". But a real attack of that size is covered widely
within hours. So a notable event resting on one source, whose search finds older coverage of the
topic and no current coverage from any other outlet, is flagged "possibly an old story" (`held`):
still on the map, but faded, not animated, and left out of alerts, until a second, independent
source reports it. It is not hidden: the search can miss current coverage worded differently, or
of places few outlets cover, and a real event must not disappear.

Searches or model calls that fail leave the event on the map and are retried on later runs.
Dropped events are kept in state. When the rule changes (CHECK_VERSION), they are put back and
every event is checked again under the new rule.
"""
from __future__ import annotations

import json
import re
from datetime import timedelta
from urllib.parse import quote_plus

import feedparser

import datecheck
import extract
from common import clean_text, iso, log, parse_time
from sources.rss import _entry_time

CHECK_VERSION = 4    # 4: coverage is recorded so a single-source story with only older coverage is held
KEEP_DROPS_FROM = 2  # drops made under this version or later stand (version 3 only drops more)
AGE_DAYS = 14        # older coverage must be at least this much older than the event
UNDATED_TRIES = 2    # datecheck.TRIES: the article date check gave up
RECENT_DAYS = 2      # "current" coverage: within this many days of the event
MODEL_GAP = timedelta(minutes=30)
MODEL_BATCH = 8
CHECKS_PER_RUN = 15
MAX_TRIES = 3
HOLD_MIN_OLDER = 2     # older headlines on the topic needed to flag an event
HOLD_MIN_SEVERITY = 2  # holding applies to notable events (a minor local item isn't widely covered anyway)
_STOP = set("""a an the of in on at to for and or by with as is are was were be been its it this that
from after over into amid near during against about says said say claims claimed claim reports
reported report according officials official state states stated warns warned new following""".split())

PROMPT = """You check whether news reports on a live conflict map are old stories that resurfaced with a fresh date.

For each case you get a report (its summary, place, and the date it was listed), headlines from around that date ("recent"), and older headlines from weeks or months before ("older"), all found by a search for the same key words.

Answer "old": true when one of the older headlines reports the same specific incident or statement as the report (the same sinking, the same strike, the same warning, the same vote) and nothing in the recent headlines shows it happening again now. This includes reports that only add new claims, details, or accounts about that earlier incident (who was hurt in it, a new casualty count, someone's account of it): the incident itself is old.
Answer "old": false when the report describes a new incident that resembles older ones (another strike on the same city, another coast guard drill, another vote), when the recent headlines show it happening now, when the older headlines are about something else, or when you are unsure. Similar wording is not enough: many events recur with near-identical headlines.

Reply with one JSON object and nothing else:
{"results": [{"i": <case number>, "old": true or false, "match": <number of the matching older headline, or null>}]}"""


def _words(text: str) -> set[str]:
    return {w.rstrip("s") for w in re.findall(r"[a-z][a-z'-]+", (text or "").lower()) if w not in _STOP}


def _query(summary: str) -> str:
    words = [w for w in re.findall(r"[A-Za-z][A-Za-z'-]+", summary or "") if w.lower() not in _STOP]
    return " ".join(words[:9])


def _headline(title: str) -> str:
    return title.rsplit(" - ", 1)[0].strip() if " - " in title else title


def _search(session, q: str) -> list[dict] | None:
    url = f"https://news.google.com/rss/search?q={quote_plus(q)}&hl=en-US&gl=US&ceid=US%3Aen"
    try:
        r = session.get(url, timeout=20)
        r.raise_for_status()
        feed = feedparser.parse(r.content)
    except Exception as exc:  # noqa: BLE001
        log(f"[recency] search failed: {exc}")
        return None
    out = []
    for entry in feed.entries[:60]:
        when, title = _entry_time(entry), clean_text(entry.get("title", ""))
        if when and title:
            out.append({"title": title[:200], "when": when, "link": entry.get("link") or ""})
    return out


def _on_topic(report_words: set[str], title: str) -> bool:
    hw = _words(_headline(title))
    return bool(report_words and hw) and len(report_words & hw) / min(len(report_words), len(hw)) >= 0.5


def _distinct(results: list[dict]) -> list[dict]:
    """Drop syndicated copies: headlines that are near-identical count once."""
    kept: list[dict] = []
    for r in results:
        w = _words(_headline(r["title"]))
        if not any(len(w & _words(_headline(k["title"]))) / max(1, len(w | _words(_headline(k["title"])))) >= 0.8 for k in kept):
            kept.append(r)
    return kept


def _evidence(session, e: dict):
    """(recent on-topic headlines, older headlines), or None if a search failed."""
    t = parse_time(e.get("time"))
    # the article's own headline when the report kept it (datecheck._first_news), else the summary:
    # the model's paraphrase found other stories ("Sri Lankan troops in Russian exercise")
    title = next((r.get("title") for r in sorted(e.get("reports", []), key=lambda r: r.get("time") or "")
                  if r.get("title")), None)
    q = _query(_headline(title) if title else e.get("summary", ""))
    if not t or len(q.split()) < 3:
        return [], []
    own = {r.get("url") for r in e.get("reports", [])}
    outlets = {_outlet(r.get("source")) for r in e.get("reports", [])} - {""}
    rw = _words(e.get("summary", "")) | (_words(_headline(title)) if title else set())
    recent = _search(session, f"{q} after:{(t - timedelta(days=RECENT_DAYS)).strftime('%Y-%m-%d')}")
    if recent is None:
        return None
    recent = _distinct([r for r in recent if abs(r["when"] - t) <= timedelta(days=RECENT_DAYS)
                        and r["link"] not in own and _outlet_of(r["title"]) not in outlets
                        and _on_topic(rw, r["title"])])
    older = _search(session, f"{q} before:{(t - timedelta(days=AGE_DAYS)).strftime('%Y-%m-%d')}")
    if older is None:
        return None
    older = [r for r in older if r["when"] < t - timedelta(days=AGE_DAYS) and _on_topic(rw, r["title"])][:8]
    return [r for r in recent if not any(_same_headline(r, o) for o in older)], older


def _outlet(source: str | None) -> str:
    """"Mid-Day (via Google News)" -> "mid-day"."""
    return (source or "").split(" (via ")[0].strip().lower()


def _outlet_of(title: str) -> str:
    """The outlet a Google News title ends with ("... - Mid-Day")."""
    return title.rsplit(" - ", 1)[1].strip().lower() if " - " in title else ""


def held(e: dict) -> bool:
    """Flagged "possibly an old story" until a second source reports it: a notable news-only event
    from a single source whose check found older coverage of the topic and no current coverage
    from another outlet, or at most one such headline when the article's own date couldn't be
    read. A March report of Houthi missiles at Israel, relisted in September by a site that blocks
    the date check, had one "current" match. More than that is current coverage, dated or not:
    until 2026-10-06 an unreadable date flagged stories with 11 to 17 current headlines (all 12
    B-1B bombers leaving RAF Fairford, explosions in the Korean DMZ), half of the 88 flagged.
    Also flagged: an incident like one the map showed days before with the same death or injury
    count, from an outlet whose article date couldn't be read, with at most one current headline
    (gate._earlier)."""
    cov = e.get("coverage") or {}
    dated = e.get("dated") or {}
    groups = {r.get("group") or r.get("source") for r in e.get("reports", [])}
    # Also recognize newly supported month names in saved URLs after retries ran out.
    missing = not datecheck.has_date(e)
    address = datecheck.url_date(dated.get("url") or "")[0] if missing else None
    if address:
        listed = parse_time(e.get("time"))
        if listed and listed - address > timedelta(days=datecheck.OLD_DAYS) and len(groups) == 1 and not e.get("alert"):
            return True
        missing = False
    undated = int(dated.get("tries", 0)) >= UNDATED_TRIES and missing
    current = int(cov.get("current") or 0)
    # A paginated feed is not an article. Empty searches do not establish freshness.
    # Evaluate stored URLs too, including events already checked by the gate.
    if (not e.get("alert") and len(groups) == 1 and datecheck.archive_page(dated.get("url"))
            and all(r.get("platform") == "rss" for r in e["reports"])):
        return True
    # Even minor Google News items can be years old. Avoid holding routine local
    # coverage with an article date, an independent current headline or no check yet.
    if (missing and dated.get("tries") and not current and int(cov.get("older") or 0) >= HOLD_MIN_OLDER
            and len(groups) == 1 and not e.get("alert")
            and all(r.get("platform") == "rss" and "via Google News" in (r.get("source") or "")
                    for r in e["reports"])):
        return True
    # An incident like one already on the map days before (gate.EARLIER_DAYS), giving the same death
    # or injury count, from one outlet whose page and address gave no date: Khmer Times relisted the
    # 17 October Riyadh airport strike (13 dead) on 25 October, dated by its listing, with one
    # "current" headline about the airport. A similar incident alone isn't enough: strikes on the
    # same places recur, and it would have faded 13 of 171 news-only incidents on 24-25 October.
    relisted = int(cov.get("repeats") or 0) >= 1 and current <= 1 and dated.get("how") not in ("page", "address")
    # One older on-topic headline is thin evidence for a recurring kind of story (Saudi airstrikes
    # in Saada); and a corroborated event (GDELT's nearby coverage counts) isn't flagged at all.
    return ((int(cov.get("older") or 0) >= HOLD_MIN_OLDER and (current == 0 or (undated and current <= 1)) or relisted)
            and int(e.get("severity") or 1) >= HOLD_MIN_SEVERITY and len(groups) < 2 and not e.get("alert")
            and e.get("status") != "corroborated")


def _same_headline(a: dict, b: dict) -> bool:
    wa, wb = _words(_headline(a["title"])), _words(_headline(b["title"]))
    return bool(wa and wb) and len(wa & wb) / len(wa | wb) >= 0.8


def _needs_check(e: dict) -> bool:
    """Events built only from news feeds, attack waves included: a July report of Iranian strikes
    on Bahrain, relisted with a fresh date, became a wave of its own. Waves with any report from
    another source (an air force channel, an OSINT account) are live and not checked. Alert groups
    come from air force channels and are never news-only."""
    return (e.get("checked") != CHECK_VERSION and not e.get("alert")
            and bool(e.get("reports")) and all(r.get("platform") == "rss" for r in e["reports"]))


def _restore(events: list[dict], state: dict) -> list[dict]:
    """Put back events dropped under an earlier version of the rule, to be checked again."""
    kept, back = [], []
    have = {e["id"] for e in events}
    for d in state.get("dropped_as_old", []):
        if d.get("event") and (d.get("version") or 0) < KEEP_DROPS_FROM:
            if d["event"]["id"] not in have:
                back.append({**d["event"], "checked": None, "checks": 0})
                log(f"[recency] put back for a new check: {d['summary']!r}")
            continue
        kept.append(d)
    state["dropped_as_old"] = kept
    return events + back


def check(events: list[dict], new_ids: set[str], session, ask, state: dict, settings: dict, now) -> list[dict]:
    """Return events without the ones shown to be old news. `ask` is extract.ask_json."""
    events = _restore(events, state)
    todo = [e for e in events if _needs_check(e)]
    asked = parse_time(state.get("recency_asked"))
    if asked and now - asked < MODEL_GAP and len(todo) < MODEL_BATCH:
        return events  # a few waiting: check them together in a while
    if todo and extract.room(state, settings, now, "recency") <= 0:
        return events  # its share of today's model calls is used for now (see extract.SHARES, providers.ROUTES)
    todo.sort(key=lambda e: e.get("time") or "", reverse=True)
    todo = sorted(todo, key=lambda e: e["id"] not in new_ids)[:CHECKS_PER_RUN]  # this run's events, then newest
    cases = []
    for e in todo:
        e["checks"] = e.get("checks", 0) + 1
        found = _evidence(session, e)
        if found is None:
            if e["checks"] >= MAX_TRIES:
                e["checked"] = CHECK_VERSION
            continue
        recent, older = found
        e["coverage"] = {"current": len(recent), "older": len(older)}
        if not older:
            e["checked"] = CHECK_VERSION
            log(f"[recency] kept (no older coverage found): {e.get('summary', '')[:90]!r}")
            continue
        cases.append((e, recent, older))
    if not cases:
        return events

    day = lambda r: r["when"].strftime("%Y-%m-%d")  # noqa: E731
    payload = [{"i": n, "report": e["summary"], "place": e.get("place"), "listed": (e.get("time") or "")[:10],
                "recent": [{"title": r["title"], "date": day(r)} for r in recent[:5]],
                "older": [{"n": k, "title": r["title"], "date": day(r)} for k, r in enumerate(older)]}
               for n, (e, recent, older) in enumerate(cases)]
    state["recency_asked"] = iso(now)
    reply = ask(PROMPT, json.dumps({"cases": payload}, ensure_ascii=False), state, settings, now, max_tokens=1500,
                purpose="recency")
    if not isinstance(reply, dict) or not isinstance(reply.get("results"), list):
        log("[recency] no model answer; will retry next run")
        for e, _, _ in cases:
            if e["checks"] >= MAX_TRIES:
                e["checked"] = CHECK_VERSION
        return events

    drop = set()
    for res in reply["results"]:
        if not isinstance(res, dict) or not isinstance(res.get("i"), int) or not 0 <= res["i"] < len(cases):
            continue
        e, recent, older = cases[res["i"]]
        e["checked"] = CHECK_VERSION
        m = res.get("match")
        if res.get("old") is not True:
            log(f"[recency] kept (the model judged it new): {e.get('summary', '')[:90]!r}; "
                f"{len(recent)} current and {len(older)} older headlines, oldest shown "
                f"{older[0]['title'][:80]!r} ({day(older[0])})")
        if res.get("old") is True and isinstance(m, int) and 0 <= m < len(older):
            drop.add(e["id"])
            log(f"[recency] old news, dropped: {e['summary']!r} matches {older[m]['title']!r} ({day(older[m])})")
            state.setdefault("dropped_as_old", []).append({
                "summary": e["summary"], "listed": e.get("time"), "match": older[m]["title"],
                "match_date": day(older[m]), "at": iso(now), "version": CHECK_VERSION, "event": e})
    state["dropped_as_old"] = state.get("dropped_as_old", [])[-100:]
    return [e for e in events if e["id"] not in drop]


def doubtful_ids(events: list[dict]) -> set[str]:
    """Check other attached reports for current coverage missed by headline search.

    A report about a large salvo can be filed under a local incident in the same
    campaign. Match report-level facts only. Do not merge or raise confidence.
    """
    doubtful = {e["id"] for e in events if held(e)}
    if not doubtful:
        return doubtful
    salvos = {}
    for e in events:
        if e.get("alert") or datecheck.archive_page((e.get("dated") or {}).get("url")):
            continue
        for r in e.get("reports", []):
            incident = r.get("incident") or {}
            n = r.get("launched")
            # Small counts recur regularly. Require the figure in both original headlines.
            if (r.get("platform") != "rss" or not isinstance(n, int) or n < 10
                    or str(n) not in re.findall(r"\b\d+\b", r.get("title") or "")):
                continue
            key = (incident.get("country"), incident.get("attacker"), incident.get("type"), n)
            when = parse_time(r.get("time"))
            if all(key) and when and r.get("group") and r.get("source"):
                salvos.setdefault(key, []).append((e["id"], when, r["group"], _outlet(r["source"])))
    suspects = doubtful.copy()
    for matches in salvos.values():
        for ident, when, group, source in matches:
            if ident in doubtful and any(other not in suspects and other_group != group and outlet != source
                                         and abs(t - when) <= timedelta(hours=24)
                                         for other, t, other_group, outlet in matches):
                doubtful.discard(ident)
    return doubtful
