const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { build } = require("../site/story.js");
const browser = { window: {} };
vm.runInNewContext(fs.readFileSync(require.resolve("../site/story.js"), "utf8"), browser);
const now = Date.parse("2026-12-27T04:00:00Z"), hour = 3600000;
const iso = (hours) => new Date(now - hours * hour).toISOString();
const events = Array.from({ length: 12 }, (_, i) => ({
  id: "e" + i, theater: i < 10 ? "a" : "b", place: "Place " + i,
  summary: "Report " + i, time: iso(i), status: i === 1 ? "claimed" : "corroborated",
  severity: i === 0 ? 3 : 1, lat: i, lon: -i
}));
const judgment = { headline: "Regional assessment", text: "Published wording", ids: ["e0", "e1"], trend: "steady" };
const analysis = { generated_at: iso(0), window_hours: 6, regions: [{ theater: "a", judgments: [judgment] }] };
const data = { events, analysis };
const snapshot = JSON.stringify(data);
const scenes = build(data, now);
assert.equal(JSON.stringify(browser.window.GSMStory.build(data, now)), JSON.stringify(scenes));
assert.equal(JSON.stringify(data), snapshot);
assert.equal(scenes.length, 8);
assert.equal(scenes[0].title, judgment.headline);
assert.equal(scenes[0].body, judgment.text);
assert.equal(scenes[0].status, "claimed");
assert.match(scenes[0].kicker, /one-sided/i);
assert.equal(scenes[0].lat, 0);
assert(scenes.some(s => s.theater === "b"));
assert.deepEqual(build({}, now), []);
assert.equal(build({ analysis, events: events.slice(0, 5) }, now).length, 5);
assert.equal(build({ events: events.slice(0, 2) }, now).length, 2);
assert.deepEqual(build({ events: events.map(e => ({ ...e, time: iso(25) })) }, now), []);
for (const extra of [{ unchecked: true }, { alert: true }, { possibly_old: true }, { _archived: true },
  { lat: null }, { time: iso(-1) }, { time: "unknown" }]) {
  assert.deepEqual(build({ events: [{ ...events[0], ...extra }] }, now), []);
}

function check(d, at) {
  const byId = new Map(d.events.map(e => [e.id, e]));
  const result = build(d, at);
  assert(result.length >= 5 && result.length <= 8);
  assert(new Set(result.map(s => s.theater)).size > 1);
  const ids = result.flatMap(s => s.eventIds);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of result) {
    const cited = s.eventIds.map(id => byId.get(id));
    assert(cited.length && cited.every(e => e && e.theater === s.theater));
    assert.equal(s.status, ["claimed", "unconfirmed", "corroborated"].find(k => cited.some(e => e.status === k)));
    if (s.status === "claimed") assert.match(s.kicker, /one-sided/i);
    assert.equal(s.lat, cited[0].lat);
    assert.equal(s.lon, cited[0].lon);
    assert(s.altitude > 0 && s.body && s.title);
  }
  for (const a of [null, { ...d.analysis, generated_at: new Date(at - 25 * hour).toISOString() }]) {
    const fallback = build({ ...d, analysis: a }, at);
    assert(fallback.length >= 5 && fallback.length <= 8);
    assert(fallback.every(s => s.trend === null && s.body === byId.get(s.eventIds[0]).summary));
  }
  const gone = new Set(d.analysis.regions.flatMap(r => r.judgments.map(j => j.ids.at(-1))));
  const partial = build({ ...d, events: d.events.filter(e => !gone.has(e.id)) }, at);
  assert(partial.length >= 5 && partial.every(s => !s.trend && !gone.has(s.eventIds[0])));
  console.log(result.length, "scenes,", result.filter(s => s.trend).length, "assessments");
}
check(data, now);
// Optional saved production snapshot, with its own clock so the test is repeatable.
if (process.argv[2]) {
  const live = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  check(live, Date.parse(live.generated_at));
}
