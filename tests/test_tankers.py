"""The US tanker watch: crossings counted wherever they land, judged against earlier weeks."""
from datetime import datetime, timedelta, timezone

import alerts
import analyst
import flights
import tankers

NOW = datetime(2027, 1, 2, 12, 0, tzinfo=timezone.utc)
KANSAS, GERMANY, QATAR, ATLANTIC = (37.6, -97.3), (49.4, 7.6), (25.1, 51.3), (50.0, -20.0)


def hexid(i):
    return f"ae{i:04x}"


def state(normal=1, days=40):
    """Weeks with `normal` crossings a day, by a different aircraft each time."""
    st = {"seen": {}, "moves": [], "days": {}}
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


def event(i, summary, lat=32.0, lon=34.9, hours=5, **kw):
    return {"id": i, "time": (NOW - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ"), "summary": summary,
            "lat": lat, "lon": lon, "status": "unconfirmed", **kw}


def test_levels_tell_a_massive_movement_from_routine_traffic():
    s = state()
    assert tankers.reading(s, [], NOW)["level"] == "normal"
    cross(s, 5)
    assert tankers.reading(s, [], NOW)["level"] == "raised"
    cross(s, 12, first=20)
    r = tankers.reading(s, [], NOW)
    assert r["level"] == "massive" and r["counts"]["east"] >= 17 and r["usual"]["east"] == 3


def test_a_busy_month_raises_the_bar():
    s = state(normal=4)   # 12 in 72 hours is this month's usual
    assert tankers.reading(s, [], NOW)["level"] == "normal"


def test_as_many_going_home_is_rotation_not_a_massive_movement():
    s = state()
    cross(s, 14)
    cross(s, 14, start=GERMANY, end=KANSAS, first=100)
    assert tankers.reading(s, [], NOW)["level"] != "massive"


def test_no_level_without_enough_history_and_gaps_are_not_quiet_days():
    assert tankers.reading(state(days=6), [], NOW)["level"] is None
    s = state()
    for d in list(s["tankers"]["days"])[-20:-5]:
        del s["tankers"]["days"][d]
    assert tankers.reading(s, [], NOW)["baseline_windows"] < tankers.reading(state(), [], NOW)["baseline_windows"]
    for i in range(3):
        s["tankers"]["days"].pop((NOW - timedelta(days=i)).strftime("%Y-%m-%d"), None)
    r = tankers.reading(s, [], NOW)
    assert r["days_missing"] == 3 and "may be low" in r["text"]


def test_a_crossing_lost_over_the_ocean_counts_once_and_the_atlantic_alone_is_no_arrival():
    s = state(normal=0)
    t = NOW.timestamp() - 40000
    for n, pos in enumerate((KANSAS, ATLANTIC)):
        tankers.note(s["tankers"], hexid(5), *pos, t + n * 9000)
    assert tankers.reading(s, [], NOW)["counts"]["east"] == 0
    for n in range(3):
        tankers.note(s["tankers"], hexid(5), *GERMANY, t + 20000 + n * 900)
    assert tankers.reading(s, [], NOW)["counts"]["east"] == 1
    tankers.note(s["tankers"], hexid(5), *QATAR, t + 38000)
    assert tankers.reading(s, [], NOW)["counts"]["gulf"] == 1


def test_only_us_tankers_are_read_and_over_the_united_states_too():
    s = {"tankers": {"seen": {}, "moves": [], "days": {}}}
    rows = [{"hex": "AE0361", "t": "K35R", "lat": 37.6, "lon": -97.3}, {"hex": "ae5f93", "t": "B762", "lat": 50, "lon": 6},
            {"hex": "738a01", "t": "B762", "lat": 32, "lon": 34.8},   # Israel's own 767 tanker
            {"hex": "ae07e7", "t": "C17", "lat": 50, "lon": 6}, {"hex": "ae0001", "t": "K35R", "lat": None, "lon": None}]
    assert tankers.observe(s, rows, NOW.timestamp()) == 2
    assert s["tankers"]["seen"]["ae0361"][0] == "americas"
    assert flights.classify(rows[1])[1] == "KC-46 tanker" and "KC-46" not in flights.classify(rows[2])[1]


def test_reports_are_counted_apart_and_only_us_aircraft_near_the_region():
    ev = [event("a", "Five US Boeing KC-46A Pegasus aerial refueling tankers departed Al Udeid Air Base in Qatar.", 25.1, 51.3),
          event("b", "OSINT observers report that numerous US refueling jets are departing Ben Gurion Airport in rapid succession."),
          event("florida", "Up to 19 US KC-135 and KC-46 tankers moved to bases in Florida.", 28, -82),
          event("saudi", "An RSAF tanker conducts air-to-air refueling operations for a Yemen mission.", 15, 48),
          event("ship", "US forces boarded an oil tanker in the Strait of Hormuz.", 26, 56),
          event("old", "US KC-135 tankers land in Israel.", hours=100)]
    r = tankers.reading(state(), ev, NOW)
    assert [x["id"] for x in r["reports"]] == ["a", "b"] and r["reports"][0]["count"] == 5
    assert r["level"] == "reported" and r["tracked_level"] == "normal"
    assert tankers.reading(state(), ev[:1], NOW)["level"] == "normal"   # one report alone changes nothing


def test_the_analyst_gets_a_citable_line_only_when_tracked_movement_is_unusual():
    s = state()
    assert tankers.for_analyst(tankers.reading(s, [], NOW), flights.MAP_LINK) == []
    cross(s, 15)
    r = tankers.reading(s, [], NOW)
    line = tankers.for_analyst(r, flights.MAP_LINK)
    th = [{"id": "mideast", "name": "Middle East", "camera": {"lat": 28.5, "lng": 45.0}},
          {"id": "latam", "name": "Latin America", "camera": {"lat": 5, "lng": -70}}]
    shown = analyst.regions([], th, [], {"aircraft": [], "movements": line, "tanker_watch": r}, NOW)
    assert [x["region"] for x in shown] == ["mideast"]
    assert shown[0]["us_tanker_watch"]["level"] == "massive" and shown[0]["flight_movements"][0]["id"] == "tankerwatch"
    assert "strike" not in line[0]["text"].lower()


def test_one_alert_per_massive_movement():
    s = state()
    assert tankers.alerts(s, tankers.reading(s, [], NOW), flights.MAP_LINK) == []
    cross(s, 15)
    r = tankers.reading(s, [], NOW)
    first = tankers.alerts(s, r, flights.MAP_LINK)
    s["tankers"]["checked"] += 900
    again = tankers.alerts(s, tankers.reading(s, [], NOW + timedelta(minutes=15)), flights.MAP_LINK)
    assert len(first) == 1 and first[0]["id"] == again[0]["id"]
    assert "not why" in alerts._surge_text(first[0], "https://example.org")


def test_a_flight_keeps_one_log_entry_as_its_oldest_positions_age_out():
    base = [{"name": "RAF Akrotiri", "country_name": "Cyprus", "lat": 34.59, "lon": 32.988}]
    t0 = NOW.timestamp()
    pts = [[45 - i * 0.5, 20 + i * 0.6, 30000, int(t0 + i * 900)] for i in range(20)] + [[34.6, 32.9, 2000, int(t0 + 20 * 900)]]
    st = {"aircraft": {"43c6fa": {"role": "tanker", "label": "A330", "pts": pts}}, "log": {}}
    for cut in range(0, 15):
        st["aircraft"]["43c6fa"]["pts"] = pts[cut:]
        flights.movements(st, NOW + timedelta(hours=6), base)
    assert len(st["log"]) == 1
