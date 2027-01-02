"""US tanker lines: crossings counted wherever they land, drawn only when unusual and confirmed."""
import copy
from datetime import datetime, timedelta, timezone

import config
import flights
import geo
import merge
import tankers
from common import make_item

NOW = datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc)
KANSAS, GERMANY, QATAR, ATLANTIC = (37.6, -97.3), (49.4, 7.6), (25.1, 51.3), (50.0, -20.0)


def hexid(i):
    return f"ae{i:04x}"


def state(normal=1, days=40):
    """Weeks with `normal` crossings a day, by a different aircraft each time."""
    st = {"seen": {}, "moves": [], "days": {}, "cover": {}, "low": {}, "pos": {}}
    for h in range(days * 24 + 1):
        tankers.cover(st, NOW.timestamp() - h * 3600)
    for d in range(days, 0, -1):
        t = (NOW - timedelta(days=d)).timestamp()
        tankers.note(st, hexid(0), *KANSAS, t)
        for i in range(normal):
            h = hexid(1000 + d * 10 + i)
            tankers.note(st, h, *KANSAS, t)
            tankers.note(st, h, *GERMANY, t + 8 * 3600)
    st["checked"] = NOW.timestamp()
    return {"tankers": st}


def cross(s, n, start=KANSAS, end=GERMANY, hours_ago=10, first=1):
    for i in range(first, first + n):
        t = (NOW - timedelta(hours=hours_ago)).timestamp()
        tankers.note(s["tankers"], hexid(i), *start, t)
        tankers.note(s["tankers"], hexid(i), *end, t + 8 * 3600)


def test_levels_tell_a_massive_movement_from_routine_traffic():
    s = state()
    assert tankers.reading(s, NOW)["levels"]["east"] == "normal"
    cross(s, 5)
    assert tankers.reading(s, NOW)["levels"]["east"] == "raised"
    cross(s, 12, first=20)
    r = tankers.reading(s, NOW)
    assert r["levels"]["east"] == "massive" and r["counts"]["east"] >= 17 and r["usual"]["east"] == 3


def test_a_busy_month_raises_the_bar():
    s = state(normal=4)   # 12 in 72 hours is this month's usual
    assert tankers.reading(s, NOW)["levels"]["east"] == "normal"


def test_as_many_going_home_is_rotation_not_a_massive_movement():
    s = state()
    cross(s, 14)
    cross(s, 14, start=GERMANY, end=KANSAS, first=100)
    assert tankers.reading(s, NOW)["levels"]["east"] != "massive"


def test_no_level_without_enough_history_and_gaps_are_not_quiet_days():
    assert tankers.reading(state(days=6), NOW)["levels"]["east"] is None
    s = state()
    for d in sorted(s["tankers"]["cover"])[-20:-5]:
        del s["tankers"]["cover"][d]
    assert tankers.reading(s, NOW)["baseline_windows"] < tankers.reading(state(), NOW)["baseline_windows"]


def _unread(s, hours):
    for x in hours:
        t = NOW - timedelta(hours=x)
        s["tankers"]["cover"][t.strftime("%Y-%m-%d")] &= ~(1 << t.hour)


def test_no_level_and_no_line_without_a_fresh_feed_and_most_of_the_window():
    s = state()
    cross(s, 15)
    _unread(s, range(59, 73))
    assert tankers.reading(s, NOW)["hours_covered"] == 58 and tankers.reading(s, NOW)["levels"]["east"] == "massive"
    _unread(s, [58])   # return flights may be missing as easily as arrivals: no level, not even a minimum
    assert tankers.reading(s, NOW)["levels"]["east"] is None and routes(s) == []
    s = state()
    cross(s, 15)
    s["tankers"]["checked"] = NOW.timestamp() - 3 * 3600
    assert tankers.reading(s, NOW)["levels"]["east"] is None


def test_days_with_one_sighting_are_no_baseline_and_an_empty_reply_is_no_reading():
    s = state()
    s["tankers"]["cover"] = {d: 1 for d in s["tankers"]["cover"]}
    assert tankers.reading(s, NOW)["baseline_windows"] == 0
    s = {"tankers": {"seen": {}, "moves": [], "days": {}, "cover": {}, "low": {}, "pos": {}}}
    tankers.observe(s, [], NOW.timestamp())
    assert not s["tankers"]["cover"] and tankers.reading(s, NOW) is None


def test_a_crossing_lost_over_the_ocean_counts_once_and_the_atlantic_alone_is_no_arrival():
    s = state(normal=0)
    t = NOW.timestamp() - 40000
    for n, pos in enumerate((KANSAS, ATLANTIC)):
        tankers.note(s["tankers"], hexid(5), *pos, t + n * 9000)
    assert tankers.reading(s, NOW)["counts"]["east"] == 0
    for n in range(3):
        tankers.note(s["tankers"], hexid(5), *GERMANY, t + 20000 + n * 900)
    assert tankers.reading(s, NOW)["counts"]["east"] == 1
    tankers.note(s["tankers"], hexid(5), *QATAR, t + 38000)
    assert tankers.reading(s, NOW)["counts"]["gulf"] == 1


def test_only_us_tankers_are_read_and_over_the_united_states_too():
    s = {"tankers": {"seen": {}, "moves": [], "days": {}, "cover": {}, "low": {}, "pos": {}}}
    rows = [{"hex": "AE0361", "t": "K35R", "lat": 37.6, "lon": -97.3}, {"hex": "ae5f93", "t": "B762", "lat": 50, "lon": 6},
            {"hex": "738a01", "t": "B762", "lat": 32, "lon": 34.8},   # Israel's own 767 tanker
            {"hex": "ae07e7", "t": "C17", "lat": 50, "lon": 6}, {"hex": "ae0001", "t": "K35R", "lat": None, "lon": None}]
    assert tankers.observe(s, rows, NOW.timestamp()) == 2
    assert s["tankers"]["seen"]["ae0361"][0] == "americas"
    assert flights.classify(rows[1])[1] == "KC-46 tanker" and "KC-46" not in flights.classify(rows[2])[1]


CFG = config.load()


def routes(s, now=NOW):
    return tankers.route_records(s, now, CFG.flight_bases, CFG.tanker_bases, CFG.theaters, make_item)


def fly(s, i, *legs):
    for hours_ago, lat, lon, alt in legs:
        tankers.note(s["tankers"], hexid(i), lat, lon, (NOW - timedelta(hours=hours_ago)).timestamp(), "", alt)


MCCONNELL, RAMSTEIN = (37.62, -97.27), (49.44, 7.6)


def test_a_usual_number_of_crossings_draws_nothing():
    s = state()
    fly(s, 1, (20, *MCCONNELL, 3000), (10, *RAMSTEIN, 2000))
    assert tankers.reading(s, NOW)["counts"]["east"] == 4 and routes(s) == []


def test_an_unusual_movement_draws_a_line_per_shared_end_and_grows_without_repeating():
    s = state(normal=0)
    for i in range(1, 6):
        fly(s, i, (20, *MCCONNELL, 3000), (10, *RAMSTEIN, 2000))
    for i in range(6, 9):   # start not seen; lost over Bulgaria
        fly(s, i, (20, 40.0, -80.0, 33000), (8, 42.6, 24.0, 33000))
    fly(s, 9, (20, 40.0, -80.0, 33000), (0.5, 47.0, 2.0, 33000))    # still in the air
    fly(s, 10, (20, 40.0, -80.0, 33000), (8, 46.5, 2.5, 33000))     # alone over France
    recs = {r["place"]: r for r in routes(s)}
    assert set(recs) == {"Ramstein Air Base", "Last seen over Bulgaria"}
    t = recs["Ramstein Air Base"]["transfer"]
    assert (t["from"]["place"], t["flights"], t["tracked"], t["supplier"], t["recipient"]) == ("McConnell Air Force Base", 5, True, "US", "US")
    dark = recs["Last seen over Bulgaria"]["transfer"]
    assert dark["from"] is None and dark["to"]["last_seen"] and dark["to"]["region"] and (dark["to"]["lat"], dark["to"]["lon"]) == (42.6, 24.0)
    assert "no landing seen" in recs["Last seen over Bulgaria"]["summary"]
    assert routes(s) == []                       # nothing new: not sent again
    fly(s, 11, (20, *MCCONNELL, 3000), (5, *RAMSTEIN, 2000))
    (more,) = routes(s)
    assert more["transfer"]["flights"] == 6

    class NoLookup:
        def locate(self, *a, **k):
            return None
    events = []
    for r in (recs["Ramstein Air Base"], more):
        cand = geo.place_record(r, NoLookup(), CFG.theaters)
        cand["item"] = r["item"]
        events = merge.merge(events, [cand])
    assert len(events) == 1 and events[0]["transfer"]["flights"] == 6 and events[0]["transfer"]["tracked"]
    merge.apply_status(events, [])
    assert events[0]["summary"].startswith("6 US tankers")
    for i in range(20, 30):   # most of the group now has no known start: still the same line
        fly(s, i, (20, 40.0, -80.0, 33000), (4, *RAMSTEIN, 2000))
    (grown,) = routes(s)
    assert grown["transfer"]["from"]["place"] == "McConnell Air Force Base" and grown["transfer"]["flights"] == 16
    assert "crossed from the United States, 6 of them seen leaving McConnell Air Force Base, and" in grown["summary"]


def _merged(*recs):
    class NoLookup:
        def locate(self, *a, **k):
            return None
    events = []
    for r in recs:
        cand = geo.place_record(copy.deepcopy(r), NoLookup(), CFG.theaters)
        cand["item"] = r["item"]
        events = merge.merge(events, [cand])
    return events


def test_tracked_aircraft_confirm_only_their_own_kind():
    s = state(normal=0)
    for i in range(1, 6):
        fly(s, i, (20, *MCCONNELL, 3000), (10, *RAMSTEIN, 2000))
    (tracked,) = routes(s)

    def other(what, tracked_, n):
        item = {**tracked["item"], "url": f"https://example.org/{what}{tracked_}"}
        return {**tracked, "summary": f"{n} {what}.", "item": item, "transfer": {**tracked["transfer"], "what": what, "flights": n, "tracked": tracked_}}
    report, c17 = other("5 KC-46 tankers", False, 5), other("C-17 transports", True, 2)
    for pair in ((report, c17), (c17, report)):
        events = _merged(*pair)
        assert len(events) == 2 and not next(e for e in events if "KC-46" in e["transfer"]["what"])["transfer"]["tracked"]
    assert len(_merged(report, other("military aircraft", True, 2))) == 2     # unknown kind: no evidence
    (same,) = _merged(report, tracked)
    assert same["transfer"]["tracked"]                                        # tankers seen do confirm tankers
    events = _merged(report)
    merge._absorb(events[0], {**events[0], **{"transfer": c17["transfer"], "origins": []}})   # folded some other way
    assert not events[0]["transfer"]["tracked"]


def test_a_reported_tanker_move_needs_two_sources_that_each_report_tankers():
    s = state(normal=0)
    for i in range(1, 6):
        fly(s, i, (20, *MCCONNELL, 3000), (10, *RAMSTEIN, 2000))
    (base,) = routes(s)

    def rep(what, summary, source, mode="air"):
        item = {**base["item"], "url": f"https://example.org/{source}", "source": source, "source_id": source, "group": source, "side": None}
        t = {k: v for k, v in base["transfer"].items() if k not in ("tracked", "confirmed")}
        return {**base, "summary": summary, "item": item, "transfer": {**t, "what": what, "mode": mode}}

    def status(events):
        merge.apply_status(events, [])
        return [(e["status"], bool(e["transfer"].get("confirmed"))) for e in events]
    kc, c17 = rep("5 KC-46", "Five KC-46 tankers left.", "a"), rep("C-17", "Two C-17s left.", "b")
    vague = rep("aircraft", "US aircraft left.", "c")
    for pair in ((kc, c17), (c17, kc), (kc, vague), (vague, kc)):
        assert status(_merged(*pair)) == [("unconfirmed", False)] * 2
    named = rep("aircraft", "US KC-46 tankers left.", "d", "unspecified")     # cargo names none, the summary does
    assert status(_merged(kc, named)) == [("corroborated", True)]
    assert status(_merged(kc, {**named, "item": {**named["item"], "source_id": "a", "source": "a", "group": "a"}})) == [("unconfirmed", False)]
    # folded by place or by the duplicate check: corroborated as a movement, not as tankers
    events = _merged(kc)
    events[0]["reports"] += _merged(c17)[0]["reports"]
    assert status(events) == [("corroborated", False)]


def test_only_aircraft_at_the_end_now_are_counted():
    s = state(normal=0)
    for i in range(1, 8):
        fly(s, i, (20, 40.0, -80.0, 33000), (12, 42.6, 24.0, 33000) if i < 3 else (12, 46.5, 2.5, 33000))
    assert {r["place"]: r["transfer"]["flights"] for r in routes(s)} == {"Last seen over Bulgaria": 2, "Last seen over France": 5}
    fly(s, 1, (6, 44.5, 26.0, 33000))    # both moved on, and one new aircraft was lost there
    fly(s, 2, (6, 44.5, 26.0, 33000))
    fly(s, 8, (20, 40.0, -80.0, 33000), (5, 42.6, 24.0, 33000))
    assert routes(s) == []               # one aircraft there now, not three; the two aren't drawn twice


def test_one_aircraft_seen_leaving_a_base_does_not_name_the_start_for_the_group():
    s = state(normal=0)
    fly(s, 1, (20, *MCCONNELL, 3000), (10, *RAMSTEIN, 2000))
    fly(s, 2, (20, 40.0, -80.0, 33000), (10, *RAMSTEIN, 2000))
    for i in range(3, 6):
        fly(s, i, (20, 40.0, -80.0, 33000), (8, 42.6, 24.0, 33000))
    assert {r["place"]: r["transfer"]["from"] for r in routes(s)} == {"Ramstein Air Base": None, "Last seen over Bulgaria": None}


def test_a_flight_keeps_one_log_entry_as_its_oldest_positions_age_out():
    base = [{"name": "RAF Akrotiri", "country_name": "Cyprus", "lat": 34.59, "lon": 32.988}]
    t0 = NOW.timestamp()
    pts = [[45 - i * 0.5, 20 + i * 0.6, 30000, int(t0 + i * 900)] for i in range(20)] + [[34.6, 32.9, 2000, int(t0 + 20 * 900)]]
    st = {"aircraft": {"43c6fa": {"role": "tanker", "label": "A330", "pts": pts}}, "log": {}}
    for cut in range(0, 15):
        st["aircraft"]["43c6fa"]["pts"] = pts[cut:]
        flights.movements(st, NOW + timedelta(hours=6), base)
    assert len(st["log"]) == 1


def test_two_flights_joined_by_an_unseen_landing_stay_two_as_they_age():
    a = {"name": "RAF Akrotiri", "country_name": "Cyprus", "lat": 34.59, "lon": 32.988}
    b = {"name": "Al Udeid Air Base", "country_name": "Qatar", "lat": 25.117, "lon": 51.315}
    t0 = int(NOW.timestamp())
    first = [[34.6, 33.0, 2000, t0], [33.5, 36.0, 30000, t0 + 1800], [31.0, 41.0, 35000, t0 + 3600]]        # lost over the desert
    second = [[25.12, 51.3, 1500, t0 + 4 * 3600], [26.5, 50.0, 25000, t0 + 4 * 3600 + 1800], [29.0, 46.0, 33000, t0 + 4 * 3600 + 3600]]
    pts, st = first + second, {"aircraft": {"ae0361": {"role": "tanker", "label": "KC-135 tanker"}}, "log": {}}
    for cut in (0, 0, 1, 2, 3, 4):
        st["aircraft"]["ae0361"]["pts"] = pts[cut:]
        flights.movements(st, NOW + timedelta(hours=6), [a, b])
        ends = {((e.get("from") or {}).get("base"), (e.get("to") or {}).get("base")) for e in st["log"].values()}
        assert len(st["log"]) == 2 and ends == {("RAF Akrotiri", "Al Udeid Air Base"), ("Al Udeid Air Base", None)}
    starts = {e["from"]["base"]: e["from"]["time"] for e in st["log"].values()}
    assert len(st["log"]) == 2 and starts["RAF Akrotiri"] == "2027-01-02T12:00:00Z" and starts["Al Udeid Air Base"] == "2027-01-02T16:00:00Z"
