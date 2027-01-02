"""US aerial tanker watch: how many tankers are moving toward Europe and the Middle East, against a
normal few weeks. No model calls.

The owner asked (2027-01-01) for tanker movements that tell a massive movement from routine traffic.
The surge rule in flights.py could not: it counts aircraft at one watched base within 12 hours, and
has no idea of a usual day.

Two separate measures, never added together:
- tracked: US tankers (KC-135, KC-46) in the same adsb.lol reply the flight agent reads. Each
  aircraft's last region is remembered, so one seen over the Americas and later over Europe is a
  crossing, whichever base it used and wherever receivers lost it. Distinct aircraft over the last
  WINDOW_H hours are compared with every earlier 72-hour window of the last BASELINE_DAYS days.
- reported: this map's own events in Europe or the Middle East that report US tankers. Tankers often
  fly with transponders off, so a normal tracked count never shows that nothing is moving.

The history before this module existed comes from adsb.lol's public daily archive
(config/tanker_baseline.json, made by scripts/tanker_baseline.py; ODbL 1.0).
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timedelta
from pathlib import Path

from common import UTC, iso, parse_time

SEED = Path(__file__).parent / "config" / "tanker_baseline.json"
TYPES = {"K35R": "KC-135", "K35E": "KC-135", "K35T": "KC-135", "B762": "KC-46", "KC46": "KC-46"}
US_HEX = ("adf7c8", "afffff")     # the US military's block of transponder addresses
MAX_POSITION_AGE = 120
WINDOW_H = 72
BASELINE_DAYS = 60
MIN_BASELINE = 14                 # fewer earlier windows than this: no level, only the counts
REJOIN_H = 120                    # seen in two regions this far apart in time: still one move
# What is measured -> the moves that count
MEASURES = {
    "east": "crossed from the Americas to Europe or the Middle East",
    "west": "crossed back to the Americas",
    "gulf": "entered the Middle East",
}
# A level needs a real number of aircraft as well as an unusual one: 3 against a usual 1 is noise.
RAISED_MIN, MASSIVE_MIN, MASSIVE_TIMES = 5, 12, 2.0
# Crossings can only be called normal if the trackers were being read: at least COVER_MIN of a window's
# 72 hours must have a feed reading (GitHub drops some runs), and the last one must be recent.
COVER_MIN, FRESH_H, FEED_MIN = 58, 3, 10
REPORT_H = 72
# The same 72-hour count, from the same archive, at its highest before the US struck Iran (22 June 2025
# and 28 February 2026). Shown for scale; two cases are no forecast.
PRECEDENTS = [{"date": "2025-06-18", "east": 25}, {"date": "2026-02-19", "east": 31}]

REPORT_RE = re.compile(r"\b(?:KC-?135\w*|KC-?46\w*|stratotankers?|(?:aerial|air|in-flight|mid-?air)[ -](?:to-air )?refuel\w*|refuel(?:l?ing|l?er)s? "
                       r"(?:aircraft|planes?|jets?|tankers?)|tanker (?:aircraft|planes?|jets?)|air force tankers?)\b", re.I)
US_RE = re.compile(r"\b(?:U\.?S\.?|USAF|America[n']?s?|United States|KC-?135\w*|KC-?46\w*|stratotankers?)(?=\W|$)")
COUNT_WORDS = {w: n for n, w in enumerate("two three four five six seven eight nine ten eleven twelve".split(), 2)}
COUNT_RE = re.compile(r"\b(\d{1,3}|" + "|".join(COUNT_WORDS) + r")\b(?!-)(?=(?:\s+[\w.-]+){0,6}?\s+(?:tankers?|refuel\w*|stratotankers?|KC-?\d+\w*))", re.I)


def zone(lat: float, lon: float) -> str | None:
    """Region of a position; None over the eastern Atlantic, where nothing is settled yet."""
    if -170 < lon < -30:
        return "americas"
    if -30 <= lon < -12:
        return None
    if 30 <= lon <= 65 and 8 <= lat <= 38.5:
        return "mideast"
    if lat >= 34 and -12 <= lon < 45:
        return "europe"
    return "other"


def is_us_tanker(a: dict) -> bool:
    h = (a.get("hex") or "").lower()
    return US_HEX[0] <= h <= US_HEX[1] and (a.get("t") or "").upper() in TYPES


def kinds(a: str, b: str) -> list[str]:
    out = []
    if a == "americas" and b in ("europe", "mideast"):
        out.append("east")
    if b == "americas" and a in ("europe", "mideast"):
        out.append("west")
    if b == "mideast" and a != "mideast":
        out.append("gulf")
    return out


def _store(state: dict) -> dict:
    st = state.get("tankers")
    if not st:
        st = {"seen": {}, "moves": [], "days": {}, "cover": {}}
        if SEED.exists():
            st.update({k: v for k, v in json.loads(SEED.read_text(encoding="utf-8")).items() if k in st})
        state["tankers"] = st
        # the flight agent's own stored tracks (TRACK_HOURS) join on at the end
        for h, rec in ((state.get("flights") or {}).get("aircraft") or {}).items():
            for p in rec.get("pts") or []:
                cover(st, p[3])
            if is_us_tanker({"hex": h, "t": rec.get("type")}):
                for lat, lon, _alt, ts in sorted(rec.get("pts") or [], key=lambda p: p[3]):
                    note(st, h, lat, lon, ts, rec.get("callsign") or "")
    return st


def cover(st: dict, ts: float) -> None:
    """Mark the hour as read from the feed, whether or not a tanker was in it (one bit per hour)."""
    t = datetime.fromtimestamp(ts, UTC)
    day, marks = t.strftime("%Y-%m-%d"), st.setdefault("cover", {})
    marks[day] = marks.get(day, 0) | 1 << t.hour


def _covered(st: dict, end: float) -> int:
    """How many of the WINDOW_H hours ending at `end` have a feed reading."""
    marks, last, n = st.get("cover") or {}, int((end - 1) // 3600), 0
    for h in range(last - WINDOW_H + 1, last + 1):
        t = datetime.fromtimestamp(h * 3600, UTC)
        n += marks.get(t.strftime("%Y-%m-%d"), 0) >> t.hour & 1
    return n


def note(st: dict, hexid: str, lat: float, lon: float, ts: float, callsign: str = "") -> None:
    """One sighting: the day's list of aircraft seen, and a move if the region changed."""
    day = datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%d")
    z = zone(lat, lon)
    seen = st["days"].setdefault(day, {})
    bucket = seen.setdefault(z or "atlantic", [])
    if hexid not in bucket:
        bucket.append(hexid)
    if not z:
        return
    last = st["seen"].get(hexid)
    if last and ts < last[1]:
        return
    if last and last[0] != z and ts - last[1] <= REJOIN_H * 3600:
        for k in kinds(last[0], z):
            st["moves"].append([k, hexid, int(ts), callsign])
    st["seen"][hexid] = [z, int(ts)]


def observe(state: dict, aircraft: list[dict], stamp: float) -> int:
    """Read one adsb.lol reply (the flight agent's own; no extra request)."""
    st, n = _store(state), 0
    for a in aircraft:
        if not is_us_tanker(a) or a.get("lat") is None or a.get("lon") is None or (a.get("seen_pos") or 0) > MAX_POSITION_AGE:
            continue
        note(st, a["hex"].lower(), a["lat"], a["lon"], stamp - float(a.get("seen_pos") or 0), (a.get("flight") or "").strip())
        n += 1
    if len(aircraft) < FEED_MIN:
        return n  # an empty or broken reply is no reading of a quiet sky
    cover(st, stamp)
    st["checked"] = int(stamp)
    old = stamp - (BASELINE_DAYS + 8) * 86400
    first = datetime.fromtimestamp(old, UTC).strftime("%Y-%m-%d")
    st["moves"] = [m for m in st["moves"] if m[2] >= old]
    st["days"] = {d: v for d, v in st["days"].items() if d >= first}
    st["cover"] = {d: v for d, v in st["cover"].items() if d >= first}
    st["seen"] = {h: v for h, v in st["seen"].items() if v[1] >= stamp - 30 * 86400}
    return n


def _count(moves: list, kind: str, end: float) -> set[str]:
    return {m[1] for m in moves if m[0] == kind and end - WINDOW_H * 3600 < m[2] <= end}


def _baseline(st: dict, kind: str, now: float) -> list[int]:
    """The same count for the 72 hours ending at each earlier midnight, none overlapping the current window.
    Only windows with enough hours read count: a gap would read as a quiet spell."""
    today = datetime.fromtimestamp(now, UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    out = []
    for back in range(3, BASELINE_DAYS + 1):
        end = today - timedelta(days=back)
        if _covered(st, end.timestamp()) >= COVER_MIN:
            out.append(len(_count(st["moves"], kind, end.timestamp())))
    return out


def _level(n: int, opposite: int, base: list[int]) -> str | None:
    """normal, raised or massive. Aircraft going the other way count against it: twelve out and
    twelve home is rotation."""
    if len(base) < MIN_BASELINE:
        return None
    ranked = sorted(base)
    high = ranked[min(len(ranked) - 1, int(len(ranked) * 0.9))]
    net = n - opposite
    if n >= MASSIVE_MIN and net >= n / 2 and n >= MASSIVE_TIMES * max(1, high):
        return "massive"
    if n >= RAISED_MIN and net > 0 and n > high:
        return "raised"
    return "normal"


def _reported(events: list[dict], now: datetime) -> list[dict]:
    """Events in Europe or the Middle East, in the window, whose own words report US tankers."""
    out = []
    for e in events:
        t = parse_time(e.get("time"))
        text = f"{e.get('headline') or ''} {e.get('summary') or ''}".strip()
        if (not t or not 0 <= (now - t).total_seconds() <= REPORT_H * 3600 or e.get("lat") is None or e.get("possibly_old")
                or not REPORT_RE.search(text) or not US_RE.search(text) or zone(e["lat"], e["lon"]) not in ("europe", "mideast")):
            continue
        counts = [int(w) if w.isdigit() else COUNT_WORDS[w.lower()] for w in COUNT_RE.findall(text)]
        out.append({"id": e["id"], "time": e["time"], "status": e.get("status"), "text": e.get("headline") or e.get("summary") or "",
                    "count": max([c for c in counts if c <= 200], default=None)})
    return sorted(out, key=lambda r: r["time"], reverse=True)


LEVEL_WORDS = {"massive": "Massive movement", "raised": "More than usual", "normal": "Normal traffic",
               "reported": "Movement reported, tracked traffic normal", None: "Not enough tracking data"}
REPORTED_BLIND = "Movement reported, too little tracking data"


def sentence(r: dict) -> str:
    """What the trackers showed, against usual. Nothing about why."""
    n, usual, top = r["counts"]["east"], r["usual"]["east"], r["highest"]["east"]
    text = (f"{n} US tanker{'' if n == 1 else 's'} (KC-135 or KC-46) {'was' if n == 1 else 'were'} tracked crossing from the Americas to Europe or the "
            f"Middle East in the last {WINDOW_H} hours, and {r['counts']['west']} crossing back")
    if r["baseline_windows"] >= MIN_BASELINE:
        text += f". The usual 72-hour count is {usual}; the most in the {r['baseline_windows']} earlier periods compared was {top}"
    if r["counts"]["gulf"]:
        text += f". {r['counts']['gulf']} entered the Middle East"
    if r["stale"]:
        text += f". Tracking stopped at {r['checked']}, so the current movement is unknown"
    elif r["hours_covered"] < COVER_MIN:
        text += f". Only {r['hours_covered']} of the last {WINDOW_H} hours have tracking data, so these counts may be low and can't be called normal"
    return text + "."


def for_analyst(r: dict | None, link: str) -> list[dict]:
    """An unusual tracked movement as one flight movement the analyst may cite, for the Middle East
    and Europe. Reports are events of their own, cited as such."""
    if not r or r["tracked_level"] not in ("raised", "massive"):
        return []
    return [{"id": "tankerwatch", "role": "tanker", "surge": True, "time": r["checked"], "places": [(30.0, 44.0), (49.4, 7.6)],
             "text": f"US tanker watch, level {r['tracked_level']}: {sentence(r)}", "label": "US tankers · 72 hours",
             "url": link.format(hexes=",".join(r["hexes"]))}]


def alerts(state: dict, r: dict | None, link: str) -> list[dict]:
    """One Telegram alert per massive movement: a new one only after 3 days below that level."""
    st = state.get("tankers") or {}
    if not r:
        return []
    now = parse_time(r["checked"]).timestamp()
    ep = st.get("massive")
    if r["tracked_level"] != "massive":
        if ep and now - ep["last"] > WINDOW_H * 3600:
            st.pop("massive")
        return []
    if not ep or now - ep["last"] > WINDOW_H * 3600:
        ep = st["massive"] = {"since": int(now)}
    ep["last"] = int(now)
    return [{"id": f"tankers{ep['since']}", "message": "\n".join(["Tanker alert: massive movement of US aerial tankers", sentence(r),
             "From aircraft transponders (adsb.lol): where they went, not why.", link.format(hexes=",".join(r["hexes"]))])}]


def reading(state: dict, events: list[dict], now: datetime) -> dict | None:
    st = state.get("tankers")
    if not st or not st.get("checked"):
        return None
    ts = now.timestamp()
    n = {k: len(_count(st["moves"], k, ts)) for k in MEASURES}
    base = {k: _baseline(st, k, ts) for k in MEASURES}
    levels = {"east": _level(n["east"], n["west"], base["east"]), "gulf": _level(n["gulf"], 0, base["gulf"])}
    hours, stale = _covered(st, ts), ts - st["checked"] > FRESH_H * 3600
    if stale:
        levels = {k: None for k in levels}
    elif hours < COVER_MIN:  # a low count proves nothing; an unusual one still stands, as a minimum
        levels = {k: v if v in ("raised", "massive") else None for k, v in levels.items()}
    order = [None, "normal", "raised", "massive"]
    tracked = max(levels.values(), key=order.index)
    reports = _reported(events, now)
    level = tracked
    # Several separate reports while the trackers look normal: say so, as reports
    if tracked in (None, "normal") and len(reports) >= 2:
        level = "reported"
    usual = {k: (sorted(b)[len(b) // 2] if b else None) for k, b in base.items()}
    out = {"level": level, "label": REPORTED_BLIND if level == "reported" and tracked is None else LEVEL_WORDS[level], "tracked_level": tracked, "window_hours": WINDOW_H, "checked": iso(datetime.fromtimestamp(st["checked"], UTC)),
            "counts": n, "usual": usual, "highest": {k: max(b, default=None) for k, b in base.items()},
            "hours_covered": hours, "enough": hours >= COVER_MIN, "stale": stale,
            "baseline_windows": len(base["east"]), "precedents": PRECEDENTS, "reports": reports[:6], "report_count": len(reports),
            "hexes": sorted({m[1] for m in st["moves"] if m[0] in ("east", "gulf") and ts - WINDOW_H * 3600 < m[2] <= ts})}
    out["text"] = sentence(out)
    return out
