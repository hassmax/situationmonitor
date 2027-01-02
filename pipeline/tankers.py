"""US aerial tanker watch: confirmed movements toward Europe and the Middle East, as lines on the map.
No model calls.

The owner asked (2027-01-01) for tanker movements that tell a massive movement from routine traffic,
and then (2027-01-02) "I don't want it as a stand out report, I just want supply lines going from
places once movements are confirmed". The surge rule in flights.py could not: it counts aircraft at
one watched base within 12 hours, and has no idea of a usual day.

US tankers (KC-135, KC-46) are read from the adsb.lol reply the flight agent already has. Each
aircraft's last region is remembered, so one seen over the Americas and later over Europe is a
crossing, whichever base it used and wherever receivers lost it. Distinct aircraft over the last
WINDOW_H hours are compared with every earlier 72-hour window of the last BASELINE_DAYS days. Only a
count above usual (raised or massive) becomes lines, written like the flight agent's surges. With too
few hours read there is no level and no line: return flights could be missing as easily as arrivals.

The history before this module existed comes from adsb.lol's public daily archive
(config/tanker_baseline.json, made by scripts/tanker_baseline.py; ODbL 1.0).
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta
from pathlib import Path

from common import UTC, haversine_km, iso, log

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

LOW_FT, BASE_KM = 12000, 40       # seen this low this near a base: leaving or arriving there
DARK_MINUTES = 60                 # not seen for this long, never seen landing: the line ends where tracking stopped
GROUP_MIN = 2                     # aircraft that share an end; one alone draws no line
COUNTRY = {
    "GB": "the United Kingdom", "IE": "Ireland", "FR": "France", "ES": "Spain", "PT": "Portugal", "DE": "Germany", "IT": "Italy", "NL": "the Netherlands",
    "BE": "Belgium", "LU": "Luxembourg", "CH": "Switzerland", "AT": "Austria", "CZ": "Czechia", "SK": "Slovakia", "HU": "Hungary", "PL": "Poland",
    "DK": "Denmark", "NO": "Norway", "SE": "Sweden", "FI": "Finland", "EE": "Estonia", "LV": "Latvia", "LT": "Lithuania", "RO": "Romania",
    "BG": "Bulgaria", "GR": "Greece", "RS": "Serbia", "HR": "Croatia", "SI": "Slovenia", "BA": "Bosnia and Herzegovina", "ME": "Montenegro",
    "MK": "North Macedonia", "AL": "Albania", "TR": "Türkiye", "CY": "Cyprus", "IL": "Israel", "JO": "Jordan", "LB": "Lebanon", "SY": "Syria",
    "IQ": "Iraq", "SA": "Saudi Arabia", "KW": "Kuwait", "QA": "Qatar", "AE": "the United Arab Emirates", "OM": "Oman", "EG": "Egypt", "BH": "Bahrain",
}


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
        st = {"seen": {}, "moves": [], "days": {}, "cover": {}, "low": {}, "pos": {}}
        if SEED.exists():
            st.update({k: v for k, v in json.loads(SEED.read_text(encoding="utf-8")).items() if k in st})
        state["tankers"] = st
        # the flight agent's own stored tracks (TRACK_HOURS) join on at the end
        for h, rec in ((state.get("flights") or {}).get("aircraft") or {}).items():
            for p in rec.get("pts") or []:
                cover(st, p[3])
            if is_us_tanker({"hex": h, "t": rec.get("type")}):
                for lat, lon, alt, ts in sorted(rec.get("pts") or [], key=lambda p: p[3]):
                    note(st, h, lat, lon, ts, rec.get("callsign") or "", alt)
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


def note(st: dict, hexid: str, lat: float, lon: float, ts: float, callsign: str = "", alt: float | None = None) -> None:
    """One sighting: the day's list of aircraft seen, and a move if the region changed."""
    day = datetime.fromtimestamp(ts, UTC).strftime("%Y-%m-%d")
    z = zone(lat, lon)
    seen = st["days"].setdefault(day, {})
    bucket = seen.setdefault(z or "atlantic", [])
    if hexid not in bucket:
        bucket.append(hexid)
    st["pos"][hexid] = [round(lat, 3), round(lon, 3), int(ts)]
    if alt is not None and alt < LOW_FT:
        st["low"].setdefault(hexid, []).append([round(lat, 3), round(lon, 3), int(ts)])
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
        note(st, a["hex"].lower(), a["lat"], a["lon"], stamp - float(a.get("seen_pos") or 0), (a.get("flight") or "").strip(),
             0 if a.get("alt_baro") == "ground" else a.get("alt_baro") if isinstance(a.get("alt_baro"), (int, float)) else None)
        n += 1
    if len(aircraft) < FEED_MIN:
        return n  # an empty or broken reply is no reading of a quiet sky
    cover(st, stamp)
    st["checked"] = int(stamp)
    old = stamp - (BASELINE_DAYS + 8) * 86400
    first = datetime.fromtimestamp(old, UTC).strftime("%Y-%m-%d")
    st["moves"] = [m for m in st["moves"] if m[2] >= old]
    st["days"] = {d: v for d, v in st["days"].items() if d >= first}
    trim(st, stamp)
    st["cover"] = {d: v for d, v in st["cover"].items() if d >= first}
    st["seen"] = {h: v for h, v in st["seen"].items() if v[1] >= stamp - 30 * 86400}
    return n


def trim(st: dict, ts: float) -> None:
    """Low sightings and last positions are kept only as long as a move can be joined."""
    keep = ts - (REJOIN_H + WINDOW_H) * 3600
    st["pos"] = {h: p for h, p in st["pos"].items() if p[2] >= keep}
    st["low"] = {h: q for h, q in ((h, [p for p in v if p[2] >= keep]) for h, v in st["low"].items()) if q}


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


def reading(state: dict, now: datetime) -> dict | None:
    """Counts for the last 72 hours and how unusual they are. No level unless the trackers were read
    for enough of the window, recently."""
    st = state.get("tankers")
    if not st or not st.get("checked"):
        return None
    ts = now.timestamp()
    n = {k: len(_count(st["moves"], k, ts)) for k in MEASURES}
    base = {k: _baseline(st, k, ts) for k in MEASURES}
    hours = _covered(st, ts)
    enough = hours >= COVER_MIN and ts - st["checked"] < FRESH_H * 3600
    levels = {"east": _level(n["east"], n["west"], base["east"]) if enough else None,
              "gulf": _level(n["gulf"], 0, base["gulf"]) if enough else None}
    return {"levels": levels, "counts": n, "hours_covered": hours, "baseline_windows": len(base["east"]),
            "usual": {k: (sorted(b)[len(b) // 2] if b else None) for k, b in base.items()},
            "highest": {k: max(b, default=None) for k, b in base.items()}}


def _at(points: list, bases: list[dict]) -> dict | None:
    """The base nearest the first of these low sightings that is near one."""
    for lat, lon, _ts in points:
        near = [(haversine_km(lat, lon, b["lat"], b["lon"]), b["name"], b) for b in bases]
        km, _, b = min(near, default=(BASE_KM + 1, "", None))
        if km <= BASE_KM:
            return b
    return None


def _ends(st: dict, kind: str, now: float, bases: list[dict], home: list[dict]) -> dict[tuple, list[dict]]:
    """The window's crossings by where they ended: a base where the aircraft was seen arriving, or the
    country where tracking stopped. Aircraft still in the air, or lost over the sea, wait."""
    from audit import _country_of
    moved: dict[str, int] = {}
    for k, h, ts, *_ in st["moves"]:
        if k == kind and now - WINDOW_H * 3600 < ts <= now:
            moved[h] = max(ts, moved.get(h, 0))
    groups: dict[tuple, list[dict]] = {}
    for h, ts in moved.items():
        low = st["low"].get(h) or []
        start = _at([p for p in reversed(low) if p[2] < ts], home + bases)
        end = _at([p for p in low if p[2] >= ts], bases)
        row = {"hex": h, "time": ts, "from": start}
        if end:
            row.update(lat=end["lat"], lon=end["lon"], country=end["country"], last=ts)
            groups.setdefault(("landed", end["name"]), []).append(row)
            continue
        pos = st["pos"].get(h)
        if not pos or now - pos[2] < DARK_MINUTES * 60 or zone(pos[0], pos[1]) not in ("europe", "mideast"):
            continue
        cc = _country_of(pos[0], pos[1])
        if cc in COUNTRY:
            row.update(lat=pos[0], lon=pos[1], country=cc, last=pos[2])
            groups.setdefault(("dark", cc), []).append(row)
    return groups


def route_records(state: dict, now: datetime, bases: list[dict], home: list[dict], theaters: list[dict], item_maker) -> list[dict]:
    """Unusual tanker movements as air movements on the map, in the shape of flights.surge_records: a
    line per shared end, from the base most of its aircraft were seen leaving, else from the United
    States as a whole. Each is sent again only when more aircraft join it."""
    import flights
    r = reading(state, now)
    if not r:
        return []
    log(f"[tankers] 72 h: {r['counts']}, usual {r['usual']}, most {r['highest']}; {r['hours_covered']} hours read; level {r['levels']}")
    st, ts, out = state["tankers"], now.timestamp(), []
    drawn = st.setdefault("drawn", {})
    for k in [k for k, v in drawn.items() if ts - v["last"] > WINDOW_H * 3600]:
        del drawn[k]
    for kind in ("east", "gulf"):
        if r["levels"][kind] not in ("raised", "massive"):
            continue
        for (how, name), rows in _ends(st, kind, ts, bases, home).items():
            key = f"{kind}|{how}|{name}"
            before = drawn.get(key) or {"hexes": []}
            if how == "dark":  # an aircraft already drawn to another end isn't counted again where it was lost
                elsewhere = {h for k, v in drawn.items() if k != key and k.startswith(f"{kind}|") for h in v["hexes"]}
                rows = [x for x in rows if x["hex"] not in elsewhere]
            # only aircraft at this end now; the ones sent before only tell whether there is news
            hexes = sorted({x["hex"] for x in rows})
            if len(hexes) < GROUP_MIN or len(hexes) <= before.get("count", 0):
                continue
            names = [x["from"]["name"] for x in rows if x["from"]]
            top = max(sorted(set(names)), key=names.count) if names else None
            origin = next(x["from"] for x in rows if x["from"] and x["from"]["name"] == top) if top and names.count(top) >= 2 and names.count(top) * 2 > len(rows) else None
            if "from" in before and (not before["from"] or names.count(before["from"]["name"]) >= 2):
                origin = before["from"]  # a line keeps its start: a new one would be a second line for the same aircraft
            if kind == "gulf" and not origin:
                continue  # from somewhere in Europe or America: no named start, no line
            last = max(rows, key=lambda x: x["last"])
            first = iso(datetime.fromtimestamp(before.get("first") or min(x["time"] for x in rows), UTC))
            place = name if how == "landed" else f"Last seen over {COUNTRY[name]}"
            left = sorted({x["hex"] for x in rows if origin and x["from"] and x["from"]["name"] == origin["name"]})
            start = "from the United States" if kind == "east" else "into the Middle East"
            if origin:  # only as many as were seen leaving it
                start = (f"from {origin['name']}" if len(left) == len(hexes) else f"{start}, {len(left)} of them seen leaving {origin['name']},")
            end = f"and were seen arriving at {name}" if how == "landed" else f"and were last seen over {COUNTRY[name]}; no landing seen"
            text = f"{len(hexes)} US tankers (KC-135 or KC-46) crossed {start} {end}."
            theater = flights._theater(last["lat"], last["lon"], last["country"], theaters)
            if not theater:
                continue
            item = item_maker({"name": flights.SOURCE_NAME, "kind": "osint", "group": flights.SOURCE_ID, "weight": 2, "prefilter": False},
                              "adsb", flights.SOURCE_ID, flights.MAP_LINK.format(hexes=",".join(hexes)), text,
                              datetime.fromtimestamp(last["last"], UTC), uid=f"tankers|{key}|{first}|{len(hexes)}")
            out.append({
                "type": "arms_transfer", "happened": first, "summary": text, "place": place, "admin1": None,
                "country": last["country"], "lat": last["lat"], "lon": last["lon"], "origins": [], "attacker": None,
                "parties": [], "launched": None, "intercepted": None, "alert": False, "legal_basis": None,
                "transfer": {"kind": "delivery", "via": [], "value_usd": None, "supplier": "US", "recipient": "US",
                             "mode": "air", "what": "US tankers (KC-135, KC-46)", "flights": len(hexes), "money": False, "tracked": True,
                             "from": {"place": origin["name"], "lat": origin["lat"], "lon": origin["lon"]} if origin else None,
                             "to": {"place": place, "lat": last["lat"], "lon": last["lon"],
                                    **({"region": True, "last_seen": True} if how == "dark" else {})}},
                "theater": theater, "severity": 2, "claim": "report", "killed": None, "injured": None, "item": item})
            drawn[key] = {"hexes": sorted(set(before["hexes"]) | set(hexes)), "count": len(hexes), "last": int(last["last"]), "from": origin, "first": before.get("first") or min(x["time"] for x in rows)}
    return out
