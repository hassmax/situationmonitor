// The tanker panel in the brief: tracked and reported tankers apart, limits stated; Tel Aviv's clock.
const fs = require("fs"), assert = require("assert"), path = require("path");
const code = fs.readFileSync(path.join(__dirname, "../site/app.js"), "utf8");
assert(code.includes('["Tel Aviv", "Asia/Jerusalem"]'), "Tel Aviv clock");
const src = code.slice(code.indexOf("  const TANKER_SCOPES"), code.indexOf("  // The brief for the world, or the selected region"));
const make = (S) => new Function("S", "esc", "HOUR", "ago", "devRow", `${src}; return tankerHtml;`)(S,
  (x) => String(x).replace(/</g, "&lt;"), 3600e3, () => "5 hours ago", (e) => `<li>${e.id}</li>`);
const t = { level: "raised", label: "More than usual", checked: new Date().toISOString(), counts: { east: 7, west: 0, gulf: 2 },
  usual: { east: 1, west: 2, gulf: 0 }, highest: { east: 6, west: 15, gulf: 5 }, baseline_windows: 30, hours_covered: 72, enough: true, precedents: [{ date: "2025-06-18", east: 25 }], reports: [{ id: "a" }, { id: "gone" }] };
const html = make({ data: { tankers: t }, region: null })(new Map([["a", { id: "a" }]]));
assert(html.includes("More than usual") && html.includes("<td>7</td><td>1</td><td>6</td>"));
assert(html.includes("<li>a</li>") && !html.includes("gone") && html.includes("counted separately"));
assert(html.includes("25 in the 3 days to 18 June 2025"));
assert(html.includes("not why") && html.includes("trackers off") && !html.includes("may be low"));
assert(make({ data: { tankers: { ...t, hours_covered: 40, enough: false } }, region: "mideast" })(new Map()).includes("may be low"));
assert.strictEqual(make({ data: { tankers: t }, region: "latam" })(new Map()), "");
const stale = make({ data: { tankers: { ...t, checked: new Date(Date.now() - 4 * 864e5).toISOString(), label: "Normal traffic" } }, region: null })(new Map());
assert(stale.includes("out of date") && !stale.includes("Normal traffic"), "an old reading is never shown as normal");
assert.strictEqual(make({ data: {}, region: null })(new Map()), "");
console.log("PASS: tanker panel shows now, usual and most, keeps reports apart and states its limits; Tel Aviv clock.");
