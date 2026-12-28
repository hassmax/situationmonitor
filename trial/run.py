"""One trial of two prompt changes on real reports (the owner approved it, 2026-12-28):
  - `earlier`: new articles about old events are dropped;
  - severity 4: the rare events that start or change a conflict, with plans and statements at 2 at most.

Run by .github/workflows/trial.yml on this branch only. It reads the saved events, never writes them,
sends at most MAX_CALLS batches to the model, and writes trial/results.md. Delete before merging.
"""
import json
import pathlib
import re
import sys
from datetime import timedelta

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import config as config_mod  # noqa: E402
import extract  # noqa: E402
import yaml  # noqa: E402
from common import http_session, now, parse_time, short_hash  # noqa: E402
from sources import rss  # noqa: E402

MAX_CALLS = 6
TOP = 70      # most serious events of the past week
FRESH = 120   # newest headlines


def item(tag, source, url, text, time):
    return {"id": short_hash("trial", tag + url), "tag": tag, "source_id": "trial", "source": source, "platform": "rss",
            "kind": "news", "side": None, "group": "trial", "weight": 3, "prefilter": False, "url": url,
            "text": text[:700], "time": time}


def from_event(tag, e, texts):
    """The article as the feed gives it while the feed still lists it, else its saved headline,
    else the event's own summary."""
    reports = sorted(e["reports"], key=lambda r: r.get("time") or "")
    live = next((r for r in reports if r["url"] in texts), None)
    titled = next((r for r in reports if r.get("title")), None)
    r = live or titled or reports[0]
    text = texts[r["url"]] if live else r["title"] if titled else e["summary"]
    return {**item(tag, r["source"], r["url"], text, r["time"]), "origin": "feed" if live else "headline" if titled else "summary"}


def control(e):
    """The event itself, in the words on the map."""
    r = min(e["reports"], key=lambda r: r.get("time") or "")
    return {**item("control", r["source"], r["url"], e["summary"], r["time"]), "origin": "summary"}


def cases(events, t0, texts):
    notes = {c["id"]: c.get("note", "") for c in yaml.safe_load((ROOT / "pipeline/config/corrections.yaml").read_text())["corrections"]}
    by_id = {e["id"]: e for e in events if e.get("reports")}
    old = [from_event("old", by_id[i], texts) for i, n in notes.items() if "about an older event" in n and i in by_id]
    week = [e for e in by_id.values() if t0 - parse_time(e["time"]) < timedelta(days=7) and e["severity"] >= 3
            and e["id"] not in notes and not e.get("possibly_old")]
    week.sort(key=lambda e: (-len({r["source"] for r in e["reports"]}), e["id"]))
    # the US attack on Cuba is the case that prompted this: always in, however many others there are
    cuba = [e for e in week if e.get("country") == "CU" or "CU" in (e.get("parties") or [])]
    top = list({e["id"]: e for e in cuba[:12] + week}.values())[:TOP]
    return old + [control(e) for e in cuba[:4]] + [from_event("top", e, texts) for e in top]


def main(events_path):
    t0 = now()
    cfg = config_mod.load()
    events = json.loads(pathlib.Path(events_path).read_text())["events"]
    items = rss.fetch(cfg.sources["rss"], http_session(), {}, 4, cfg.outlets)
    queue = cases(events, t0, {i["url"]: i["text"] for i in items})
    feeds = [i for i in items if extract.is_candidate(i) and t0 - parse_time(i["time"]) < timedelta(hours=24)]
    feeds.sort(key=lambda i: i["time"], reverse=True)
    queue += [{**i, "tag": "fresh", "origin": "feed"} for i in feeds[:FRESH]]
    seen, spy = {}, extract._clean_record

    def watch(obj, it):
        rec = spy(obj, it)  # what the site would keep, with its severity made valid
        seen.setdefault(it["id"], []).append((obj, rec))
        return rec

    extract._clean_record = watch
    settings = {**cfg.settings, "overflow_batches_per_run": 0}
    queue = [i for b in extract.make_batches(queue, settings)[:MAX_CALLS] for i in b]
    state = {}
    _, left, calls, _ = extract.run(queue, state, settings, t0)
    read = [i for i in queue if i["id"] in seen]

    def cell(s):
        return re.sub(r"\s+", " ", str(s)).replace("|", "/")[:170]

    def answer(i):
        return "; ".join(f"severity {r['severity']} {r['type']} ({cell(r['summary'])})" if r else
                         f"{why(o)} ({cell(o.get('summary'))})" if o.get("relevant") else "irrelevant" for o, r in seen[i["id"]])

    def why(o):
        return "irrelevant" if not o.get("relevant") else "earlier" if str(o.get("earlier")).lower() == "true" else "invalid"

    def fate(i):  # kept: at least one event would reach the map
        whys = [why(o) for o, r in seen[i["id"]] if not r]
        return "kept" if any(r for _, r in seen[i["id"]]) else next(w for w in ("earlier", "invalid", "irrelevant") if w in whys)

    of = {t: [i for i in read if i["tag"] == t] for t in ("old", "control", "top", "fresh")}
    fates = {t: {f: sum(fate(i) == f for i in of[t]) for f in ("kept", "earlier", "irrelevant", "invalid")} for t in of}
    sev = {t: {n: sum(1 for i in of[t] for _, r in seen[i["id"]] if r and r["severity"] == n)
               for n in (1, 2, 3, 4)} for t in of}

    def line(name, t):
        origin = {o: sum(i["origin"] == o for i in of[t]) for o in ("feed", "headline", "summary")}
        return f"- {name}: {len(of[t])}, from {origin}. Articles: {fates[t]}. Severity of the events kept: {sev[t]}."
    out = [f"# Trial results, {t0:%Y-%m-%d %H:%M} UTC", "",
           f"Model: {(state.get('llm_model') or {}).get('model')}. Calls: {calls}. Read {len(read)} of {len(queue)} items; {len(left)} unread.", "",
           line("Articles about old events, by the audit", "old"), line("The US attack on Cuba as the map words it", "control"),
           line("The week's most serious events, all severity 3 before", "top"), line("Fresh headlines", "fresh"), ""]
    soft = [(i, r) for i in read for _, r in seen[i["id"]] if r and r["severity"] >= 3
            and r["type"] in ("deployment", "diplomacy", "legal", "arms_transfer", "production", "weapons_test")]
    out += [f"## Rated 3 or 4 though not an attack ({len(soft)}): check for plans and statements", ""]
    out += [f"- {r['severity']} {r['type']}: {cell(r['summary'])} ({i['tag']})" for i, r in soft] + [""]
    for tag, title in (("old", "Should be dropped"), ("control", "The US attack on Cuba as the map words it: the first attack should be 4, follow-ups 2 at most"), ("top", "Were severity 3"), ("fresh", "Fresh headlines")):
        out += [f"## {title}", "", "| Report | Answer |", "|---|---|"]
        out += [f"| [{cell(i['text'].splitlines()[0])}]({i['url']}) ({cell(i['source'])}, {i['time'][:16]}, {i['origin']}) | {answer(i)} |" for i in of[tag]]
        out.append("")
    (ROOT / "trial/results.md").write_text("\n".join(out))
    print("\n".join(out[:9]))
    if not read:
        sys.exit("The model read nothing; see the lines above.")


if __name__ == "__main__":
    main(sys.argv[1])
