// US tankers get a line on the map only once confirmed (tracked, or reported as tankers by two sources); Tel Aviv's clock.
const fs = require("fs"), assert = require("assert"), path = require("path");
const code = fs.readFileSync(path.join(__dirname, "../site/app.js"), "utf8");
assert(code.includes('["Tel Aviv", "Asia/Jerusalem"], ["Moscow", "Europe/Moscow"]'), "Tel Aviv clock, left of Moscow");
const src = code.slice(code.indexOf("  const TANKER_RE ="), code.indexOf("  function joinRoutes("));
const build = (events) => new Function("S", "HOUR", "inScope", "matches", "quickMatch", "tkind", "isMoney", "own", "bestStatus", "km", "countryName",
  `${src}\n${code.slice(code.indexOf("  function joinRoutes("), code.indexOf("  // ------------------------------------------------------------------ carriers", code.indexOf("  function joinRoutes(")))}; return buildSupply();`)(
  { data: { events }, off: new Set(), windowH: 72, statusOn: new Set(["corroborated", "unconfirmed", "claimed"]) }, 3600e3, () => true, () => true, () => true,
  (e) => e.transfer.kind || "delivery", () => false, (t) => t.supplier && t.supplier === t.recipient, (ev) => ev[0].status, () => 1e4, (c) => c).flows;
const ev = (type, status, what, extra = {}) => ({ id: what, type, status, _t: Date.now() - 3600e3, transfer: { kind: "delivery", supplier: "US", recipient: "US", mode: "air", what,
  from: { place: "Al Udeid Air Base", lat: 25.1, lon: 51.3 }, to: { place: "Tel Aviv", lat: 32, lon: 34.8 }, ...extra } });
assert.strictEqual(build([ev("deployment", "corroborated", "5 Boeing KC-46A Pegasus tankers", { confirmed: true })]).length, 1, "a corroborated move filed as a deployment");
assert.strictEqual(build([ev("deployment", "corroborated", "KC-46A tankers", { confirmed: true, to: { place: "Middle East (CENTCOM area)", lat: 27, lon: 51, region: true } })]).length, 0, "no named end");
assert.strictEqual(build([ev("arms_transfer", "corroborated", "aerial refuelers", { confirmed: true, recipient: "IL", from: null })]).length, 0, "no named start");
assert.strictEqual(build([ev("deployment", "unconfirmed", "KC-135 tankers")]).length, 0);
assert.strictEqual(build([ev("arms_transfer", "corroborated", "KC-46 tankers")]).length, 0, "corroborated, but not as tankers");
for (const mode of ["air", "unspecified", undefined])
  for (const what of ["aircraft", "", null])
    assert.strictEqual(build([{ ...ev("arms_transfer", "unconfirmed", what, { mode }), summary: "Five KC-46 tankers departed." }]).length, 0, `${what}, ${mode}: the summary names tankers`);
assert.strictEqual(build([{ ...ev("arms_transfer", "unconfirmed", "aircraft", { mode: "unspecified" }), summary: "Five F-16 jets departed." }]).length, 1, "other aircraft keep their line");
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "crude oil tankers", { mode: "unspecified" })]).length, 1, "oil tankers, mode not given");
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "KC-135 tankers")]).length, 0, "one source alone draws no tanker line");
assert.strictEqual(build([ev("arms_transfer", "claimed", "aerial refuelers", { recipient: "IL" })]).length, 0);
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "US tankers (KC-135, KC-46)", { tracked: true })]).length, 1, "tracked by transponder");
for (const what of ["KC 46", "tankers", "6 US tankers", "KC46A aircraft", "refuelling aircraft", "Pegasus aircraft"])
  assert.strictEqual(build([ev("arms_transfer", "unconfirmed", what)]).length, 0, `${what}: single source`);
assert.strictEqual(build([{ ...ev("arms_transfer", "unconfirmed", "military aircraft"), summary: "US KC-135 tankers left Qatar." }]).length, 0, "cargo names no aircraft");
assert.strictEqual(build([{ ...ev("arms_transfer", "unconfirmed", "F-35C fighters"), summary: "F-35Cs left with a KC-46A tanker." }]).length, 1, "fighters keep their line");
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "crude oil tankers", { mode: "sea" })]).length, 1, "ships are not aircraft");
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "C-17 transports")]).length, 1, "other movements as before");
assert.strictEqual(build([ev("deployment", "corroborated", "two battalions")]).length, 0, "other deployments as before");
assert.strictEqual(build([ev("arms_transfer", "unconfirmed", "crude from an oil tanker", { supplier: "IR" })]).length, 1);
console.log("PASS: tanker lines only when tracked or confirmed; other routes unchanged; Tel Aviv clock.");
