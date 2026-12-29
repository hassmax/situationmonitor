from datetime import datetime, timedelta, timezone

import common


def test_items_are_never_dated_in_the_future():
    future = common.now() + timedelta(hours=3)
    it = common.make_item({"name": "Taipei Times"}, "rss", "rss:x", "https://x/1", "t", future)
    assert common.parse_time(it["time"]) <= common.now()
    past = datetime(2026, 9, 27, 10, 0, tzinfo=timezone.utc)
    assert common.make_item({}, "rss", "s", "u", "t", past)["time"] == "2026-09-27T10:00:00Z"
    naive = datetime(2026, 9, 27, 10, 0)                  # a feed with no time zone
    assert common.make_item({}, "rss", "s", "u", "t", naive)["time"] == "2026-09-27T10:00:00Z"


def test_new_articles_about_old_events_are_left_out():
    import extract
    item = {**common.make_item({"name": "Roya News"}, "rss", "rss:r", "https://x/2", "The army admitted it killed a hostage", common.now()),
            "time": "2026-12-29T12:00:00Z"}
    told = {"relevant": True, "type": "airstrike", "summary": "The army admitted it killed a hostage in 2023.", "theater": "mideast"}

    def kept(older, **changes):
        return extract._clean_record({**told, "older": older}, {**item, **changes}) is not None
    for past in ("2023", "2023-10", "2023-10-09", "2026-11", "2026-12-13"):
        assert not kept(past)
    # only a readable date more than 14 days back removes a report; "2026" may still mean this week
    for unsure in (None, "", False, True, "true", "old", "unknown", "2026", "2026-12", "2026-12-15", "2026-12-28",
                   "2026-02-31", "2026-13", "2027-01", "0000", "2023-00"):
        assert kept(unsure), unsure
    assert extract._clean_record(told, item)            # replies without the new key still work
    assert kept("2023", text="Russia intercepts 852 drones overnight")    # the item itself says it just happened
    assert not kept("total", text="Over 2,000 killed in three years")
    assert kept("total", text="Gunmen kill 12 in village")
    assert '"older": ' in extract.SYSTEM_PROMPT


def test_the_fourth_severity_level_is_kept_and_a_barrage_never_lowers_it():
    import extract
    item = common.make_item({"name": "x"}, "rss", "x", "https://x.test/1", "text", common.now())
    obj = {"relevant": True, "type": "airstrike", "summary": "One state attacked another.", "theater": "latam"}
    got = [extract._clean_record({**obj, "severity": s}, item)["severity"] for s in (0, 1, 3, 4, 9)]
    assert got == [1, 1, 3, 4, 4]
