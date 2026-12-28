"""Article date check: the publication date an article's own page gives."""
import base64
from datetime import datetime, timedelta, timezone

import datecheck

NOW = datetime(2026, 9, 30, 4, 0, tzinfo=timezone.utc)


class Resp:
    def __init__(self, html, status=200):
        self.status_code, self.encoding = status, "utf-8"
        self.raw = type("Raw", (), {"read": lambda _s, n, decode_content=True: html.encode()})()
        self.text = html
        self.content = html.encode()

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(self.status_code)


class Session:
    def __init__(self, pages):
        self.pages, self.calls = pages, []

    def get(self, url, **k):
        self.calls.append(url)
        return Resp(self.pages.get(url, ""), 200 if url in self.pages else 404)


def google_link(url):
    record = b'\x08\x13"' + bytes([len(url)]) + url.encode() + b"\xd2\x01\x00"
    return "https://news.google.com/rss/articles/" + base64.urlsafe_b64encode(record).decode().rstrip("=") + "?oc=5"


def event(url, hours_ago=6, severity=3):
    t = (NOW - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {"id": "e", "summary": "Yemen's Houthis launched ballistic missiles at Israel.", "severity": severity,
            "time": t, "reports": [{"platform": "rss", "url": url, "time": t}]}


def test_publication_date_is_read_from_meta_tags_and_structured_data():
    assert datecheck.published_in('<meta property="article:published_time" content="2026-03-14T08:00:00+05:30">') \
        == datetime(2026, 3, 14, 2, 30, tzinfo=timezone.utc)
    assert datecheck.published_in('<meta content="2026-03-14" name="pubdate">').date().isoformat() == "2026-03-14"
    assert datecheck.published_in('<script>{"@type":"NewsArticle","datePublished":"2026-03-14T10:00:00Z"}</script>') \
        == datetime(2026, 3, 14, 10, tzinfo=timezone.utc)
    assert datecheck.published_in("<p>no date here</p>") is None


def test_old_google_news_ids_carry_the_address():
    link = google_link("https://www.mid-day.com/news/houthis-missiles.html")
    assert datecheck._publisher_url(Session({}), link) == "https://www.mid-day.com/news/houthis-missiles.html"


def test_an_old_article_listed_with_a_fresh_date_is_dropped():
    article = "https://www.mid-day.com/news/houthis-missiles.html"
    s = Session({article: '<meta property="article:published_time" content="2026-03-14T08:00:00Z">'})
    state = {}
    out = datecheck.check([event(google_link(article))], s, state, NOW)
    assert out == [] and state["dropped_as_old"][0]["match_date"] == "2026-03-14"


def test_a_few_days_old_article_moves_the_event_back_to_its_date():
    article = "https://example.com/a.html"
    s = Session({article: '<meta property="article:published_time" content="2026-09-27T10:00:00Z">'})
    out = datecheck.check([event(article)], s, {}, NOW)
    assert out[0]["time"] == "2026-09-27T10:00:00Z"


def test_unreadable_pages_change_nothing_and_are_tried_twice_at_most():
    e = event("https://blocked.example.com/a.html")
    s = Session({})
    out = datecheck.check([e], s, {}, NOW)
    assert out == [e] and e["time"] == event("x")["time"]
    datecheck.check(out, s, {}, NOW)
    datecheck.check(out, s, {}, NOW)
    assert len(s.calls) == 2


def test_every_recent_news_only_event_is_opened_whatever_its_severity_or_reports():
    s = Session({})
    minor = event("https://example.com/a.html", severity=1)
    two = dict(event("https://example.com/b.html"), id="two",
               reports=[event("https://example.com/b.html")["reports"][0], event("https://example.com/b2.html")["reports"][0]])
    old = dict(event("https://example.com/c.html", hours_ago=24 * 5), id="old")
    live = dict(event("https://example.com/d.html"), id="live")
    live["reports"] = live["reports"] + [{"platform": "telegram", "url": "t", "time": live["time"]}]
    datecheck.check([minor, two, old, live], s, {}, NOW)
    assert sorted(s.calls) == ["https://example.com/a.html", "https://example.com/b.html"]   # not old or live ones


def test_an_address_dates_an_article_whose_page_refuses():
    assert datecheck.url_date("https://www.reuters.com/world/middle-east/houthis-fire-2025-03-14/")[0].date().isoformat() == "2025-03-14"
    assert datecheck.url_date("https://www.rte.ie/news/middle-east/2026/1006/1594137-un-gaza/")[0].date().isoformat() == "2026-10-06"
    assert datecheck.url_date("https://example.com/2025/03/houthis.html") == (datetime(2025, 3, 31, 23, 59, 59, tzinfo=timezone.utc), False)
    assert datecheck.url_date("https://example.com/news/123456789") == (None, False)
    blocked = event("https://www.nytimes.com/2025/03/14/world/middleeast/houthis-missiles-israel.html")
    state = {}
    assert datecheck.check([blocked], Session({}), state, NOW) == []                   # a March 2025 story: dropped
    assert "dated in its address 2025-03-14" in state["dropped_as_old"][0]["match"]


def test_with_no_date_anywhere_the_headline_s_first_listing_on_google_news_decides():
    feed = ("<rss><channel>"
            "<item><title>Yemen's Houthis launch ballistic missiles at Israel - Mid-Day</title>"
            "<pubDate>Tue, 30 Sep 2026 01:00:00 GMT</pubDate></item>"
            "<item><title>Yemen's Houthis launch ballistic missiles at Israel - Mid-Day</title>"
            "<pubDate>Fri, 14 Mar 2026 09:00:00 GMT</pubDate></item>"
            "<item><title>Houthis say they hit Eilat - Other</title><pubDate>Fri, 14 Feb 2026 09:00:00 GMT</pubDate></item>"
            "</channel></rss>")

    class Search(Session):
        def get(self, url, **k):
            self.calls.append(url)
            if "news.google.com/rss/search" in url:
                return Resp(feed)
            return Resp("", 404)
    e = event("https://example.com/story")
    e["reports"][0]["title"] = "Yemen's Houthis launch ballistic missiles at Israel - Mid-Day"
    state = {}
    assert datecheck.check([e], Search({}), state, NOW) == []
    assert state["dropped_as_old"][0]["match"] == "article first listed 2026-03-14"


def test_a_photo_is_dated_by_when_it_was_taken():
    html = ('<meta property="article:published_time" content="2026-09-29T20:00:00Z">'
            '<div><b>Date Taken:</b> 06.12.2026</div>')
    assert datecheck.published_in(html) == datetime(2026, 6, 12, tzinfo=timezone.utc)


def test_military_sites_are_checked_whatever_the_severity():
    photo = event("https://www.cpf.navy.mil/Newsroom/Photos/igphoto/123/", severity=1)
    photo["reports"][0]["source"] = "cpf.navy.mil (via Google News)"
    s = Session({"https://www.cpf.navy.mil/Newsroom/Photos/igphoto/123/": "<b>Date Taken:</b> 06.12.2026"})
    state = {}
    assert datecheck.check([photo], s, state, NOW) == [] and state["dropped_as_old"][0]["match_date"] == "2026-06-12"


def test_the_most_serious_and_longest_waiting_are_opened_first(monkeypatch):
    monkeypatch.setattr(datecheck, "PER_RUN", 2)
    s = Session({})
    evs = [dict(event(f"https://example.com/{i}", hours_ago=h, severity=sev), id=str(i))
           for i, (h, sev) in enumerate([(1, 2), (20, 2), (5, 3), (2, 2)])]
    datecheck.check(evs, s, {}, NOW)
    assert s.calls == ["https://example.com/2", "https://example.com/1"]  # severity 3, then the oldest


def test_no_new_article_is_opened_after_the_time_budget(monkeypatch):
    clock = iter([0, 0, 50, 50, 50])
    monkeypatch.setattr(datecheck.time, "monotonic", lambda: next(clock))
    s = Session({})
    evs = [dict(event(f"https://example.com/{i}", hours_ago=i + 1), id=str(i)) for i in range(3)]
    datecheck.check(evs, s, {}, NOW)
    assert len(s.calls) == 1


def test_possibly_old_needs_more_than_an_unreadable_date_when_others_cover_it_now():
    import recency
    e = {"severity": 2, "status": "unconfirmed", "reports": [{"group": "x"}], "coverage": {"current": 11, "older": 2},
         "dated": {"tries": 2, "published": None}}
    assert not recency.held(e)                                     # 11 current headlines: current news
    assert recency.held({**e, "coverage": {"current": 1, "older": 2}})   # one, and the date unreadable
    assert recency.held({**e, "coverage": {"current": 0, "older": 2}, "dated": {}})


def test_paginated_feed_is_not_a_fresh_article(monkeypatch):
    import recency
    url = "https://g1.globo.com/tudo-sobre/hamas/index/feed/pagina-102.ghtml"
    e = event(google_link(url))
    e["reports"][0].update(group="outlet:globo.com", title="Terrorista que chefiava o Hamas")
    e.update(coverage={"current": 0, "older": 0}, status="corroborated", checked=4, gate="ok")
    session = Session({url: '<meta name="pubdate" content="2024-07-31">'})
    monkeypatch.setattr(datecheck, "first_listed", lambda *_: NOW)
    assert datecheck.check([e], session, {}, NOW) == [e]
    assert e["dated"]["published"] is None and recency.held(e)
    e["dated"].update(how=None, published=None, tries=2)
    assert recency.held(e)
    e["reports"].append(dict(e["reports"][0], group="independent"))
    assert not recency.held(e)


def test_archive_url_boundaries():
    assert datecheck.archive_page("https://example.org/tag/news/page/23/")
    assert datecheck.archive_page("https://example.org/topics/news?page=2")
    for path in ("story?page=2", "page/1/", "news/page-23-wins", "en/page-153357.html", "2026/12/28/story.html"):
        assert not datecheck.archive_page("https://example.org/" + path)


def test_listing_cannot_date_itself_or_stop_a_retry(monkeypatch):
    e = event("https://example.org/news")
    e["reports"][0]["title"] = "Mayor of Ukraine city abducted by Russian troops"
    listed = NOW - timedelta(hours=6)
    monkeypatch.setattr(datecheck, "first_listed", lambda *_: listed)
    datecheck.check([e], Session({}), {}, NOW)
    assert not e["dated"]["published"] and datecheck._eligible(e, NOW)
    e["dated"].update(how="listed", published=e["time"])
    assert datecheck._eligible(e, NOW)
    e["dated"]["published"] = (listed - timedelta(days=2)).isoformat()
    assert not datecheck._eligible(e, NOW)


def test_video_date_beyond_first_400kb():
    url = "https://example.org/video"
    html = " " * 518539 + '{"datePublished": "2023-10-07T17:47:17+0100"}'
    state = {}
    assert datecheck.check([event(url)], Session({url: html}), state, NOW) == []
    assert state["dropped_as_old"][0]["match_date"] == "2023-10-07"


def test_named_month_is_an_upper_bound():
    for month in ("Aug", "AUGUST"):
        url = f"https://example.org/news4/2026/{month}/205984/article.aspx"
        assert datecheck.url_date(url) == (datetime(2026, 8, 31, 23, 59, 59, tzinfo=timezone.utc), False)
        assert datecheck.check([event(url)], Session({}), {}, NOW) == []
    assert datecheck.url_date("/news/25-12-2025-18-athens")[0].day == 25
    assert datecheck.url_date("/news/04-05-2025") == (None, False)
    assert datecheck.url_date("/2026/news/123") == (None, False)


def test_minor_google_news_relistings_even_when_redirect_fails():
    import recency
    for ident, older, how in [("bdf7d8a2388f", 4, "listed"), ("c5c7d51c4d91", 6, "listed"),
                              ("3ac0a2b55874", 8, "listed"), ("9a8473385925", 8, None)]:
        e = event("https://news.google.com/rss/articles/x", severity=1)
        e["reports"][0].update(source="Publisher (via Google News)", group="publisher")
        e.update(id=ident, coverage={"current": 0, "older": older},
                 dated={"how": how, "tries": 2, "published": e["time"] if how else None})
        assert recency.held(e)
        assert not recency.held(dict(e, coverage={"current": 1, "older": older}))
        assert not recency.held(dict(e, dated={**e["dated"], "how": "page", "published": e["time"]}))
        assert not recency.held(dict(e, dated={**e["dated"], "url": "https://example.org/2026/Sep/item"}))
        assert recency.held(dict(e, dated={**e["dated"], "url": "https://example.org/2026/Aug/item"}))
