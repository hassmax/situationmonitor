import threading
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import extract
from sources import rss


class CoverageTests(unittest.TestCase):
    def test_french_regional_terms(self):
        for text in ("RDC : processus de paix", "combattants FDLR", "une guerre aéroterrestre",
                     "cessez-le-feu", "groupes armés", "tirs d’obus", "pourparlers de paix"):
            self.assertTrue(extract.is_candidate({"text": text}), text)
            self.assertTrue(extract.rejected_before_added_words({"text": text}, 7), text)
        self.assertFalse(extract.rejected_before_added_words({"text": "M23 et FDLR"}, 7))
        self.assertFalse(extract.is_candidate({"text": "RDC : le prix du café"}))

    def test_queue_priority_does_not_change_source_weight(self):
        item = dict(id="a", text="Saudi fighter jets over Yemen", weight=1, time="2026-12-26T10:00:00Z")
        other = dict(item, id="b", weight=3, text="Talks in Yemen")
        queue = extract.build_queue([], [other, item], datetime(2026, 12, 26, 11, tzinfo=timezone.utc),
                                    {"max_item_age_hours": 24, "pending_max": 1})
        self.assertEqual(queue, [item])
        self.assertEqual(item["weight"], 1)
        self.assertEqual(extract.strategic_priority({"text": "US air strikes in Iraq"}), 4)
        for text in ("Tell us about strikes in Iraq", "British jets over Syria", "US strikes",
                     "Turkish strikes in Syrian towns"):
            self.assertEqual(extract.strategic_priority({"text": text}), 1)

    def test_parallel_feeds_keep_order_and_isolate_errors(self):
        sources = [{"id": "g", "url": "https://news.google.com/rss?q=when%3A12h"},
                   {"id": "d", "url": "https://example.org/feed"},
                   {"id": "bad", "url": "https://news.google.com/bad"}]
        barrier = threading.Barrier(2, timeout=3)

        def get(url, timeout):
            if url.endswith("bad"):
                raise ValueError("offline")
            barrier.wait()
            return SimpleNamespace(content=url, raise_for_status=lambda: None)

        direct, google = MagicMock(), MagicMock()
        direct.get.side_effect = google.get.side_effect = get
        google.__enter__.return_value = google
        feed = SimpleNamespace(entries=[dict(title="story", link="https://example.org/a",
                                             published_parsed=(2026, 12, 25, 0, 0, 0))])
        health = {"rss:bad": {"last_post": "2026-12-20T00:00:00Z"}}
        with patch.object(rss, "http_session", return_value=google), \
                patch.object(rss.feedparser, "parse", return_value=feed, create=True), \
                patch.object(rss.time, "sleep") as sleep:
            rows = rss.fetch(sources, direct, health, 7)
        self.assertEqual([r["source_id"] for r in rows], ["rss:g", "rss:d"])
        self.assertEqual(rows[0]["id"], rows[1]["id"])
        self.assertEqual(sleep.call_count, 3)
        self.assertIn("when%3A7d", google.get.call_args_list[0].args[0])
        direct.get.assert_called_once_with(sources[1]["url"], timeout=25)
        self.assertFalse(health["rss:bad"]["ok"])
        self.assertEqual(health["rss:bad"]["last_post"], "2026-12-20T00:00:00Z")
        self.assertTrue(health["rss:d"]["ok"])
