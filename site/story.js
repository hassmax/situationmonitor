// The Briefing uses the published copy and evidence. No network or DOM access.
(function () {
  "use strict";
  const HOUR = 3600000, DAY = 24 * HOUR;
  const rank = new Map([["claimed", 0], ["unconfirmed", 1], ["corroborated", 2]]);
  const text = (value) => typeof value === "string" && value.trim();
  const time = (e) => Date.parse(e.time);

  // An event the Briefing may use.
  const usable = (e, end) => !!(e?.id && e.theater) && !(e._archived || e.possibly_old || e.unchecked || e.alert)
    && rank.has(e.status) && Number.isFinite(time(e)) && time(e) <= end
    && Number.isFinite(e.lat) && Number.isFinite(e.lon) && Math.abs(e.lat) <= 90 && Math.abs(e.lon) <= 180;
  // The analysis, unless it is too old to use.
  function current(data, end) {
    const age = end - Date.parse(data.analysis?.generated_at);
    return age >= 0 && age <= Math.min(6, data.analysis.window_hours || 6) * HOUR ? data.analysis : null;
  }
  const millis = (now) => (now instanceof Date ? now.getTime() : typeof now === "string" ? Date.parse(now) : now);

  // Whether a scene built earlier could still be built from this data, saying the same thing. It asks
  // the code that makes the scenes, so the two can't disagree. Which event leads may change with time.
  function holds(data, scene, now = Date.now()) {
    const says = (s) => JSON.stringify([s.theater, s.kicker, s.title, s.body, s.status, s.trend, [...s.eventIds].sort()]);
    const same = says(scene);
    const { candidates, byId } = candidatesFor(data, millis(now));
    const lead = byId.get(scene.eventIds[0]);  // the camera is on this one, whichever leads now
    return !!lead && lead.lat === scene.lat && lead.lon === scene.lon && candidates.some((c) => says(c.scene) === same);
  }

  // Every scene the data supports, best first.
  function candidatesFor(data, end) {
    if (!Number.isFinite(end) || !Array.isArray(data?.events)) return { candidates: [], available: [], byId: new Map(), today: () => false };
    const regions = new Map((data.theaters || []).map((r) => [r.id, r]));
    const byId = new Map();
    for (const e of data.events) {
      if (usable(e, end)) byId.set(e.id, e);
    }

    const today = (e) => time(e) >= end - DAY;
    const score = (e) => 3 * (Number(e.severity) || 1) + rank.get(e.status) + Number(end - time(e) < 6 * HOUR);
    const order = (a, b) => score(b) - score(a) || time(b) - time(a);
    const candidates = [];
    const available = [...byId.values()].filter((e) => today(e) && text(e.summary));
    function add(events, region, judgment) {
      // Center on a real event from today. Older citations provide context only.
      const lead = events.filter(today).sort(order)[0];
      if (!lead) return;
      const status = events.reduce((s, e) => rank.get(e.status) < rank.get(s) ? e.status : s, lead.status);
      const area = regions.get(lead.theater);
      const name = region?.name || area?.name || lead.theater;
      const label = status === "claimed" ? (events.length === 1 ? "One-sided claim" : "Includes one-sided claims")
        : status === "unconfirmed" ? "Unconfirmed" : "";
      const scene = {
        id: (judgment ? "brief-" : "event-") + lead.id,
        theater: lead.theater,
        kicker: label ? name + " · " + label : name,
        title: judgment?.headline || (text(lead.place) && lead.place.length <= 60 ? lead.place : name),
        body: judgment?.text || lead.summary,
        eventIds: [lead.id, ...events.filter((e) => e !== lead).map((e) => e.id)],
        lat: lead.lat, lon: lead.lon,
        altitude: judgment ? area?.camera?.altitude || 1.2 : lead.approx ? 1 : 0.65,
        status, trend: judgment?.trend || null
      };
      candidates.push({ scene, lead, assessment: !!judgment, priority: score(lead) + (judgment ? 2 : 0) });
    }

    const analysis = current(data, end);
    if (analysis) {
      const generated = Date.parse(analysis.generated_at);
      for (const region of analysis.regions || []) {
        for (const j of region.judgments || []) {
          if (!text(j.headline) || !text(j.text) || !Array.isArray(j.ids) || !j.ids.length) continue;
          const events = [...new Set(j.ids)].map((id) => byId.get(id));
          // Never keep the original wording after dropping part of its evidence.
          if (events.some((e) => !e || e.theater !== region.theater || time(e) < generated - 3 * DAY)) continue;
          add(events, region, j);
        }
      }
    }
    for (const e of available) add([e]);

    candidates.sort((a, b) => b.priority - a.priority || order(a.lead, b.lead));
    return { candidates, available, byId, today };
  }

  function build(data, now = Date.now()) {
    const { candidates, available, byId, today } = candidatesFor(data, millis(now));
    const chosen = new Set(), used = new Set(), covered = new Set();
    // In a sparse feed, prefer five distinct stories to one assessment
    // consuming the entire day's material.
    let groupingBudget = Math.max(0, available.length - 5);
    // Keep regional assessments first in selection, then fill gaps with individual
    // events. Reserve room for other theaters even if one has many assessments.
    for (const pass of ["regions", "assessments", "other regions", "remaining"]) {
      for (const { scene, assessment } of candidates) {
        if (chosen.size >= 8) break;
        if (pass === "regions" && (!assessment || covered.has(scene.theater))) continue;
        if (pass === "assessments" && (!assessment || chosen.size >= 5)) continue;
        if (pass === "other regions" && covered.has(scene.theater)) continue;
        if (scene.eventIds.some((id) => used.has(id))) continue;
        if (assessment) {
          const cost = scene.eventIds.filter((id) => today(byId.get(id)) && text(byId.get(id).summary)).length - 1;
          if (cost > groupingBudget) continue;
          groupingBudget -= Math.max(0, cost);
        }
        chosen.add(scene);
        covered.add(scene.theater);
        scene.eventIds.forEach((id) => used.add(id));
      }
    }
    return candidates.map((c) => c.scene).filter((scene) => chosen.has(scene));
  }

  const api = { build, holds };
  if (typeof window !== "undefined") window.GSMStory = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
