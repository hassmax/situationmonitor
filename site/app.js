(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const params = new URLSearchParams(location.search);
  const DEMO = params.has("demo");
  // ?perf: frame rate, the slowest frame, and how long the last click, key or search took to show
  // on the globe, measured on the device itself (see startPerf)
  const PERF = params.has("perf") ? { from: 0, took: null } : null;
  // Freeze the asset root before event selection changes the address. Shared pages use ../../.
  const APP_ROOT = new URL(".", document.baseURI);
  const baseElement = document.querySelector("base");
  if (baseElement) baseElement.href = APP_ROOT.href;
  const eventIdFrom = (value) => {
    try { return decodeURIComponent(value || "").trim().replace(/,+$/, ""); } catch { return ""; }
  };
  // Links to a supply route (#route=<key>) or a region's tension needle (#tension=<region id>)
  const INITIAL_LINK = (() => {
    const page = location.pathname.match(/\/needles\/([a-z][a-z0-9_]{1,30})\/$/);  // a needle's share page (pipeline/share.py)
    if (page) return { kind: "tension", id: page[1] };
    const m = /^(route|tension)=(.+)$/.exec(location.hash.slice(1));
    if (!m) return null;
    try { return { kind: m[1], id: decodeURIComponent(m[2]) }; } catch { return null; }
  })();
  const INITIAL_EVENT_ID = INITIAL_LINK ? "" : eventIdFrom(location.hash.slice(1)) || (location.pathname.match(/\/events\/([a-f0-9]{12})\/$/) || [])[1] || "";
  const eventLink = (id) => /^[a-f0-9]{12}$/.test(id) && !DEMO
    ? new URL(`events/${id}/`, APP_ROOT).href : `${APP_ROOT.href}${DEMO ? "?demo" : ""}#${encodeURIComponent(id)}`;
  const routeLink = (key) => `${APP_ROOT.href}${DEMO ? "?demo" : ""}#route=${encodeURIComponent(key)}`;
  // a needle's own page carries a preview picture of the dial for chat apps; the demo stays on the main page
  const needleLink = (id) => /^[a-z][a-z0-9_]{1,30}$/.test(id) && !DEMO
    ? new URL(`needles/${id}/`, APP_ROOT).href : `${APP_ROOT.href}${DEMO ? "?demo" : ""}#tension=${encodeURIComponent(id)}`;
  let sharedSnapshot = null;
  try { sharedSnapshot = JSON.parse(document.getElementById("sharedEvent")?.textContent || "null"); } catch { /* live data still opens */ }
  // This page's own version: the commit stamped into its script address by the update workflow
  // (app.js?v=<commit>); empty when run locally. See checkBuild.
  const OWN_BUILD = (() => {
    const m = document.currentScript && /[?&]v=([^&]+)/.exec(document.currentScript.getAttribute("src") || "");
    return m && m[1] !== "__BUILD__" ? m[1] : "";
  })();
  if (params.has("v")) history.replaceState(null, "", location.pathname + location.hash);  // the address a self-reload used
  const REFRESH_MS = 5 * 60 * 1000;
  const HOUR = 3600e3, DAY = 86400e3;
  const LIVE_MS = 6 * HOUR;          // events this recent animate
  const MAX_ANIMATED = 20;           // but only this many at once, newest first, so busy nights stay smooth
  // Phones get lighter limits: fewer markers and animations, and a lower render resolution.
  const PHONE = window.matchMedia("(max-width: 859px), (pointer: coarse)").matches;
  const MAX_MARKERS = PHONE ? 160 : 320;
  const MAX_ANIMATED_NOW = PHONE ? 8 : MAX_ANIMATED;
  // Asked many times a frame (marker layout while the globe turns): reading the window's width after
  // markers moved forced the browser to lay the whole page out again each time (half a second a
  // second of dragging on a slow phone, 2026-10-05), so it is read once and on resize.
  let mobileNow = window.innerWidth < 1024;
  window.addEventListener("resize", () => { mobileNow = window.innerWidth < 1024; });
  const isMobile = () => mobileNow;
  // Phones and tablets have no pointer to hover with: a first tap on a marker shows the card that
  // pointing shows on desktop, a second tap (or a tap on the card) opens it.
  const hoverMq = window.matchMedia("(hover: hover) and (pointer: fine)");
  const canHover = () => hoverMq.matches;

  // ------------------------------------------------------------------ vocabulary
  // Confidence is shown by the marker's style (solid, outline, dashed); color and icon show what happened.
  const STATUS = {
    corroborated: { label: "Corroborated", rank: 3, conf: "solid", alpha: 0.95,
      note: (n, news) => `Reported by ${n} independent sources${news >= 3 ? ", including nearby news coverage" : ""}.` },
    unconfirmed: { label: "Single source", rank: 2, conf: "outline", alpha: 0.7, note: () => "Only one source so far. Treat it as unverified." },
    claimed: { label: "One side's claim", rank: 1, conf: "dashed", alpha: 0.6, note: () => "Based on statements or reports from one side of the conflict." },
  };
  const TYPES = {
    airstrike: "Airstrike", missile_drone: "Drone or missile attack", artillery: "Shelling", ground: "Ground fighting",
    territory: "Territorial change", air_defense: "Air defense", naval: "Naval incident", explosion: "Explosion",
    deployment: "Deployment or exercise", diplomacy: "Diplomacy", ceasefire: "Diplomacy", hybrid: "Sabotage or hybrid attack",
    incursion: "Airspace or border incursion", arms_transfer: "Arms transfer", legal: "Legal step",
    production: "Arms production", weapons_test: "Weapons test",
  };
  // type -> [category, icon, animation]
  const CAT = {
    missile_drone: ["strike", "missile", "impact"], airstrike: ["strike", "air", "drop"], air_defense: ["strike", "missile", ""],
    explosion: ["strike", "blast", "flash"], artillery: ["ground", "artillery", "shell"], ground: ["ground", "ground", "clash"],
    territory: ["ground", "territory", "pulse"], naval: ["naval", "naval", "ripple"], deployment: ["deploy", "deploy", ""],
    hybrid: ["hybrid", "hybrid", "pulse"], incursion: ["hybrid", "incursion", "pulse"], diplomacy: ["diplo", "diplo", ""],
    ceasefire: ["diplo", "diplo", ""], legal: ["diplo", "legal", ""], arms_transfer: ["supply", "crate", ""],
    production: ["supply", "factory", ""], weapons_test: ["deploy", "test", ""],
  };
  // Muted, briefing-room colours (the owner, 2026-10-11: "something a president would have on"):
  // still one colour per kind of event, never bright.
  const CAT_RGB = { strike: [207, 106, 93], ground: [196, 164, 106], naval: [127, 166, 198], deploy: [150, 168, 190],
    hybrid: [155, 147, 191], diplo: [196, 205, 216], supply: [111, 176, 174], aid: [131, 176, 143], fleet: [227, 233, 240] };
  // Precise, symbol-style glyphs on a 16-unit grid (the owner, 2026-10-11: "more serious/professional ...
  // like a futuristic military command and less like a game"). Infantry is the NATO crossed box.
  const ICONS = {
    missile: '<path d="M13.6 2.4 12.4 7 7 12.4 3.6 9 9 3.6zM9 3.6l3.4 3.4M5.3 10.7 2 14M3.6 9 1.8 9.9l.8 2.1M7 12.4l-.9 1.8 2.1.8"/>',
    air: '<path d="M8 1.5 9.1 6l5.4 3.9v1.5L9.2 9.9l-.3 3 1.8 1.2v.9L8 14.3 5.3 15v-.9l1.8-1.2-.3-3-5.3 1.5V9.9L6.9 6z"/>',
    shield: '<path d="M8 1.5 13.5 4v4.2c0 3-2.4 5-5.5 6.3-3.1-1.3-5.5-3.3-5.5-6.3V4zM5.5 8l1.8 1.8L10.8 6.3"/>',
    blast: '<path d="M8 1.5 9.2 5l3.4-1.6L11 6.8l3.5 1.2-3.5 1.2 1.6 3.4L9.2 11 8 14.5 6.8 11l-3.4 1.6L5 9.2 1.5 8 5 6.8 3.4 3.4 6.8 5z"/><circle cx="8" cy="8" r="1.2"/>',
    artillery: '<path d="M1.5 13.5C3.5 4 12 3.5 13.6 11.6M11.7 10.4l1.9 1.6 1.4-2.1"/><circle cx="3" cy="13" r="1.4"/>',
    ground: '<path d="M1.5 3.5h13v9h-13zM1.5 3.5l13 9M14.5 3.5l-13 9"/>',
    territory: '<path d="M4 15V1.5M4 2.5h8.5L10.6 5.5l1.9 3H4M2 15h4"/>',
    naval: '<path d="M1.5 9.5h13L12.6 13H3.4zM4 9.5V7.5h7.5v2M6.5 7.5V5h3v2.5M8 5V2M1 15h14"/>',
    deploy: '<path d="m2.5 7.5 5.5-4 5.5 4M2.5 12l5.5-4 5.5 4M2.5 14.5h11"/>',
    hybrid: '<path d="M8 1.5 13.6 4.7v6.6L8 14.5l-5.6-3.2V4.7zM5.8 6.2h4.4v3.6H5.8zM8 1.5v4.7M8 9.8v4.7M2.4 4.7l3.4 1.5M13.6 11.3l-3.4-1.5"/>',
    incursion: '<path d="M12.5 1.5v2.5M12.5 6.5v3M12.5 12v2.5M1.5 8h9M7.5 5l3 3-3 3"/>',
    diplo: '<path d="M1.5 6 8 2l6.5 4zM3 6.5v6M6.3 6.5v6M9.7 6.5v6M13 6.5v6M1.5 14.5h13M2.2 12.5h11.6"/>',
    legal: '<path d="M8 1.5v12.5M4.5 14.5h7M2 3.8h12M3.5 3.8 1.5 9h4zM12.5 3.8 10.5 9h4zM1.5 9c.5 1.4 3.5 1.4 4 0M10.5 9c.5 1.4 3.5 1.4 4 0"/>',
    coin: '<circle cx="8" cy="8" r="6.5"/><path d="M10.2 5.6H7c-1.4 0-1.4 2.4 0 2.4h2c1.4 0 1.4 2.4 0 2.4H5.8M8 3.6v1.9M8 10.5v1.9"/>',
    crate: '<path d="M2 5.2 8 2l6 3.2v5.6L8 14l-6-3.2zM2 5.2l6 3.2 6-3.2M8 8.4V14M5 3.6l6 3.2v2.4"/>',
    factory: '<path d="M1.5 14.5V8l4-2.5V8l4-2.5V8h5v6.5zM11 8V1.5h2.5V8M4.5 11h1.5M8 11h1.5M11.5 11H13"/>',
    carrier: '<path d="M1 9.5 2.6 6.5h11l1.4 2-1.6 3.5H2.6zM4.5 8.5h5.5M10.5 6.5V3.5h2v3M3 14.5h10"/>',
    // a missile standing on its stand: a test launch, not an attack
    test: '<path d="M8 1.5 9.5 4.5V11h-3V4.5zM6.5 8.5 4.5 11v1h2M9.5 8.5l2 2.5v1h-2M2.5 14.5h11"/>',
    alert: '<path d="M8 1.8 14.8 14H1.2zM8 6v4.2M8 11.8v.4"/>',
  };
  const svgIcon = (name) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true">${ICONS[name] || ICONS.blast}</svg>`;
  // "On the map": each entry is also a filter. The key is the marker's icon (see legendKey).
  const LEGEND = [
    ["missile", "strike", "Drone or missile"], ["air", "strike", "Airstrike"],
    ["blast", "strike", "Explosion"], ["artillery", "ground", "Shelling"],
    ["ground", "ground", "Ground fighting"], ["territory", "ground", "Territory change"], ["naval", "naval", "Naval"],
    ["hybrid", "hybrid", "Hybrid attack"], ["incursion", "hybrid", "Incursion"], ["deploy", "deploy", "Deploy or test"],
    ["diplo", "diplo", "Diplomacy, legal"], ["crate", "supply", "Arms or forces moved"], ["factory", "supply", "Arms production"], ["coin", "aid", "Financial aid"],
    ["carrier", "fleet", "US carrier at sea"],
  ];
  const MODE = { air: "by air", sea: "by sea", land: "overland", unspecified: "" };
  const PLATFORM = { bluesky: "Bluesky", telegram: "Telegram", rss: "News feed", gdelt: "GDELT", map: "Map data", maproom: "ISW map", adsb: "Flight tracking" };
  const KIND = { official: "Official", partisan: "Partisan", osint: "OSINT", news: "News", analysis: "Analysis" };
  const WINDOWS = [["6h", 6], ["24h", 24], ["3d", 72], ["7d", 168]];
  const ACCENT = [232, 238, 245];  // selection rings: white (styles.css --select)
  // Major cities, named on the globe only while a region is focused (the owner, 2026-10-11: "Make
  // sure major cities are added to the map. They should only appear if region is focused").
  // [name, lat, lon, capital]. Reference points only: they say nothing about who holds a place.
  const CITIES = {
    ukraine: [["Kyiv", 50.45, 30.52, 1], ["Moscow", 55.76, 37.62, 1], ["Minsk", 53.9, 27.56, 1], ["Chisinau", 47.01, 28.86, 1],
      ["Kharkiv", 49.99, 36.23], ["Odesa", 46.48, 30.72], ["Dnipro", 48.46, 35.05], ["Zaporizhzhia", 47.84, 35.14], ["Lviv", 49.84, 24.03],
      ["Donetsk", 48.0, 37.8], ["Luhansk", 48.57, 39.31], ["Kherson", 46.64, 32.62], ["Mykolaiv", 46.97, 32.0], ["Sumy", 50.91, 34.8],
      ["Sevastopol", 44.62, 33.52], ["Simferopol", 44.95, 34.1], ["Belgorod", 50.6, 36.59], ["Kursk", 51.73, 36.19], ["Rostov-on-Don", 47.24, 39.71],
      ["Bryansk", 53.24, 34.36], ["Voronezh", 51.67, 39.18], ["Pokrovsk", 48.28, 37.18]],
    nato_east: [["Warsaw", 52.23, 21.01, 1], ["Vilnius", 54.69, 25.28, 1], ["Riga", 56.95, 24.11, 1], ["Tallinn", 59.44, 24.75, 1], ["Helsinki", 60.17, 24.94, 1],
      ["Stockholm", 59.33, 18.07, 1], ["Oslo", 59.91, 10.75, 1], ["Copenhagen", 55.68, 12.57, 1], ["Berlin", 52.52, 13.4, 1], ["Bucharest", 44.43, 26.1, 1],
      ["Prague", 50.08, 14.44, 1], ["London", 51.51, -0.13, 1], ["Paris", 48.86, 2.35, 1], ["Brussels", 50.85, 4.35, 1], ["Kaliningrad", 54.71, 20.51],
      ["St Petersburg", 59.93, 30.36], ["Gdansk", 54.35, 18.65], ["Rzeszow", 50.04, 22.0], ["Constanta", 44.18, 28.63], ["Murmansk", 68.97, 33.08]],
    mideast: [["Riyadh", 24.71, 46.68, 1], ["Tehran", 35.69, 51.39, 1], ["Baghdad", 33.31, 44.36, 1], ["Damascus", 33.51, 36.29, 1], ["Beirut", 33.89, 35.5, 1],
      ["Jerusalem", 31.77, 35.21], ["Amman", 31.95, 35.93, 1], ["Sanaa", 15.37, 44.21, 1], ["Aden", 12.79, 45.03], ["Hodeidah", 14.8, 42.95],
      ["Doha", 25.29, 51.53, 1], ["Abu Dhabi", 24.45, 54.37, 1], ["Dubai", 25.2, 55.27], ["Muscat", 23.59, 58.41, 1], ["Kuwait City", 29.38, 47.98, 1],
      ["Manama", 26.23, 50.59, 1], ["Jeddah", 21.54, 39.17], ["Tel Aviv", 32.09, 34.78], ["Gaza", 31.5, 34.47], ["Erbil", 36.19, 44.01],
      ["Basra", 30.51, 47.78], ["Isfahan", 32.65, 51.67], ["Bandar Abbas", 27.18, 56.27], ["Cairo", 30.04, 31.24, 1], ["Ankara", 39.93, 32.85, 1]],
    horn: [["Khartoum", 15.5, 32.56, 1], ["Port Sudan", 19.62, 37.22], ["El Fasher", 13.63, 25.35], ["Omdurman", 15.64, 32.48], ["Nyala", 12.05, 24.88],
      ["Juba", 4.85, 31.58, 1], ["Addis Ababa", 9.03, 38.75, 1], ["Mekelle", 13.5, 39.47], ["Asmara", 15.32, 38.93, 1], ["Djibouti", 11.59, 43.15, 1],
      ["Mogadishu", 2.05, 45.32, 1], ["Hargeisa", 9.56, 44.06], ["Kismayo", -0.36, 42.54], ["Baidoa", 3.11, 43.65], ["El Obeid", 13.18, 30.22]],
    drc_sahel: [["Kinshasa", -4.32, 15.31, 1], ["Goma", -1.68, 29.22], ["Bukavu", -2.51, 28.86], ["Kigali", -1.95, 30.06, 1], ["Kampala", 0.35, 32.58, 1],
      ["Bujumbura", -3.38, 29.36], ["Bamako", 12.64, -8.0, 1], ["Ouagadougou", 12.37, -1.52, 1], ["Niamey", 13.51, 2.11, 1], ["Abuja", 9.08, 7.4, 1],
      ["N'Djamena", 12.13, 15.06, 1], ["Nouakchott", 18.08, -15.98, 1], ["Gao", 16.27, -0.04], ["Timbuktu", 16.77, -3.0], ["Maiduguri", 11.85, 13.16],
      ["Kidal", 18.44, 1.41], ["Beni", 0.49, 29.47], ["Bunia", 1.56, 30.25]],
    indopac: [["Beijing", 39.9, 116.4, 1], ["Taipei", 25.03, 121.57, 1], ["Tokyo", 35.68, 139.69, 1], ["Seoul", 37.57, 126.98, 1], ["Pyongyang", 39.04, 125.76, 1],
      ["Manila", 14.6, 120.98, 1], ["Hanoi", 21.03, 105.85, 1], ["Naypyidaw", 19.76, 96.08, 1], ["Yangon", 16.87, 96.2], ["Bangkok", 13.76, 100.5, 1],
      ["New Delhi", 28.61, 77.21, 1], ["Islamabad", 33.68, 73.05, 1], ["Shanghai", 31.23, 121.47], ["Hong Kong", 22.32, 114.17], ["Okinawa", 26.33, 127.8],
      ["Guam", 13.44, 144.79], ["Kaohsiung", 22.63, 120.3], ["Karachi", 24.86, 67.01], ["Mandalay", 21.97, 96.08], ["Phnom Penh", 11.56, 104.92, 1]],
    latam: [["Caracas", 10.48, -66.9, 1], ["Havana", 23.11, -82.37, 1], ["Bogota", 4.71, -74.07, 1], ["Quito", -0.18, -78.47, 1], ["Mexico City", 19.43, -99.13, 1],
      ["Port-au-Prince", 18.59, -72.31, 1], ["Santo Domingo", 18.49, -69.93, 1], ["Panama City", 8.98, -79.52, 1], ["Managua", 12.11, -86.24, 1],
      ["Tegucigalpa", 14.07, -87.19, 1], ["Guatemala City", 14.63, -90.51, 1], ["San Salvador", 13.69, -89.22, 1], ["Kingston", 17.97, -76.79, 1],
      ["San Juan", 18.47, -66.11], ["Port of Spain", 10.65, -61.51, 1], ["Georgetown", 6.8, -58.16, 1], ["Guayaquil", -2.19, -79.89], ["Medellin", 6.24, -75.58],
      ["Maracaibo", 10.65, -71.64], ["Culiacan", 24.81, -107.39]],
  };
  const FALLBACK_THEATERS = [
    { id: "ukraine", name: "Russia–Ukraine", camera: { lat: 48.5, lng: 34, altitude: 0.85 }, highlight: ["804"] },
    { id: "nato_east", name: "NATO flank and hybrid", camera: { lat: 56, lng: 22, altitude: 1.1 }, highlight: ["233", "428", "440", "246", "616"] },
    { id: "mideast", name: "Middle East", camera: { lat: 28.5, lng: 45, altitude: 1.25 }, highlight: [] },
    { id: "horn", name: "Sudan and Horn of Africa", camera: { lat: 11, lng: 36, altitude: 1.2 }, highlight: [] },
    { id: "drc_sahel", name: "Eastern DRC and Sahel", camera: { lat: 8, lng: 10, altitude: 1.6 }, highlight: [] },
    { id: "indopac", name: "Indo-Pacific", camera: { lat: 22, lng: 118, altitude: 1.5 }, highlight: [] },
    { id: "latam", name: "Latin America", camera: { lat: 14, lng: -76, altitude: 1.4 }, highlight: [] },
    { id: "global", name: "Worldwide", camera: { lat: 30, lng: 10, altitude: 2.6 }, highlight: [], listed: false },
  ];

  const ISO_NUM = new Map("AD020,AE784,AF004,AG028,AI660,AL008,AM051,AO024,AQ010,AR032,AS016,AT040,AU036,AW533,AX248,AZ031,BA070,BB052,BD050,BE056,BF854,BG100,BH048,BI108,BJ204,BL652,BM060,BN096,BO068,BQ535,BR076,BS044,BT064,BV074,BW072,BY112,BZ084,CA124,CC166,CD180,CF140,CG178,CH756,CI384,CK184,CL152,CM120,CN156,CO170,CR188,CU192,CV132,CW531,CX162,CY196,CZ203,DE276,DJ262,DK208,DM212,DO214,DZ012,EC218,EE233,EG818,EH732,ER232,ES724,ET231,FI246,FJ242,FK238,FM583,FO234,FR250,GA266,GB826,GD308,GE268,GF254,GG831,GH288,GI292,GL304,GM270,GN324,GP312,GQ226,GR300,GS239,GT320,GU316,GW624,GY328,HK344,HM334,HN340,HR191,HT332,HU348,ID360,IE372,IL376,IM833,IN356,IO086,IQ368,IR364,IS352,IT380,JE832,JM388,JO400,JP392,KE404,KG417,KH116,KI296,KM174,KN659,KP408,KR410,KW414,KY136,KZ398,LA418,LB422,LC662,LI438,LK144,LR430,LS426,LT440,LU442,LV428,LY434,MA504,MC492,MD498,ME499,MF663,MG450,MH584,MK807,ML466,MM104,MN496,MO446,MP580,MQ474,MR478,MS500,MT470,MU480,MV462,MW454,MX484,MY458,MZ508,NA516,NC540,NE562,NF574,NG566,NI558,NL528,NO578,NP524,NR520,NU570,NZ554,OM512,PA591,PE604,PF258,PG598,PH608,PK586,PL616,PM666,PN612,PR630,PS275,PT620,PW585,PY600,QA634,RE638,RO642,RS688,RU643,RW646,SA682,SB090,SC690,SD729,SE752,SG702,SH654,SI705,SJ744,SK703,SL694,SM674,SN686,SO706,SR740,SS728,ST678,SV222,SX534,SY760,SZ748,TC796,TD148,TF260,TG768,TH764,TJ762,TK772,TL626,TM795,TN788,TO776,TR792,TT780,TV798,TW158,TZ834,UA804,UG800,UM581,US840,UY858,UZ860,VA336,VC670,VE862,VG092,VI850,VN704,VU548,WF876,WS882,YE887,YT175,ZA710,ZM894,ZW716".split(",").map((s) => [s.slice(0, 2), s.slice(2)]));
  let regionNames = null;
  try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch (_) { /* old browser */ }
  // Region words for search: events store countries, but people search for "Europe" or "Middle East".
  const EUROPE = new Set("AL AD AT BY BE BA BG HR CY CZ DK EE FI FR DE GR HU IS IE IT XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO SM RS SK SI ES SE CH UA GB VA".split(" "));
  const THEATER_WORDS = { mideast: "middle east", horn: "africa", drc_sahel: "africa", indopac: "asia", latam: "latin america" };
  const regionWords = (e) => [EUROPE.has(e.country) || (e.theater === "nato_east" && !e.country) ? "europe european" : "", THEATER_WORDS[e.theater] || ""].join(" ");
  const countryName = (code) => { if (!code) return ""; try { return (regionNames && regionNames.of(code)) || code; } catch (_) { return code; } };

  // Known launch areas, used only when a report doesn't name one (those lines are drawn faint).
  const ANCHORS = {
    RU: [["Kursk", 51.73, 36.19], ["Oryol", 52.97, 36.06], ["Bryansk", 53.24, 34.36], ["Belgorod", 50.6, 36.6],
      ["Millerovo", 48.92, 40.4], ["Primorsko-Akhtarsk", 46.05, 38.17], ["Hvardiiske, Crimea", 45.12, 33.97]],
    UA: [["Sumy", 50.91, 34.8], ["Chernihiv", 51.5, 31.29], ["Kharkiv", 49.99, 36.23], ["Zaporizhzhia", 47.84, 35.14], ["Mykolaiv", 46.97, 32.0]],
    IR: [["Kermanshah", 34.31, 47.07], ["Tabriz", 38.08, 46.29], ["Isfahan", 32.65, 51.67], ["Bandar Abbas", 27.8, 56.25]],
    YE: [["Sanaa", 15.37, 44.19], ["Hodeidah", 14.8, 42.95], ["Saada", 16.94, 43.76]],
    LB: [["Nabatieh", 33.38, 35.48], ["Tyre", 33.27, 35.2]],
    IL: [["southern Israel", 31.25, 34.79], ["northern Israel", 32.8, 35.1]],
    // North Korea's usual launch areas: Sunan (Pyongyang), the Wonsan coast, Sohae, Sinpo
    KP: [["Pyongyang", 39.2, 125.67], ["Wonsan", 39.17, 127.48], ["Sohae", 39.66, 124.71], ["Sinpo", 40.03, 128.18]],
  };
  Object.keys(ANCHORS).forEach((k) => { ANCHORS[k] = ANCHORS[k].map(([place, lat, lon]) => ({ place, lat, lon })); });

  // Watched airbases are extra approximate origins for airstrikes near the attacker's territory.
  // Coordinates match pipeline/config/flights.yaml; they are not evidence of a specific sortie.
  const AIRBASES = {
    GB: [["RAF Fairford", 51.682, -1.790], ["RAF Lakenheath", 52.409, 0.561], ["RAF Mildenhall", 52.362, 0.486], ["RAF Brize Norton", 51.750, -1.584]],
    DE: [["Ramstein Air Base", 49.437, 7.600], ["Spangdahlem Air Base", 49.973, 6.692]],
    IT: [["Aviano Air Base", 46.032, 12.597], ["Sigonella", 37.402, 14.922]],
    ES: [["Morón Air Base", 37.175, -5.616], ["Rota", 36.645, -6.349]],
    GR: [["Souda Bay", 35.533, 24.150]],
    PL: [["Rzeszów-Jasionka", 50.110, 22.019]],
    RO: [["Mihail Kogălniceanu", 44.362, 28.488]],
    NO: [["Ørland", 63.699, 9.604]],
    TR: [["Incirlik Air Base", 37.002, 35.426]],
    CY: [["RAF Akrotiri", 34.590, 32.988]],
    IL: [["Nevatim Air Base", 31.208, 35.012]],
    JO: [["Muwaffaq Salti Air Base", 31.827, 36.782]],
    SA: [["Prince Sultan Air Base", 24.063, 47.580]],
    QA: [["Al Udeid Air Base", 25.117, 51.315]],
    AE: [["Al Dhafra Air Base", 24.248, 54.548]],
    KW: [["Ali Al Salem Air Base", 29.347, 47.521]],
    DJ: [["Camp Lemonnier", 11.547, 43.159]],
    US: [["Eielson Air Force Base", 64.666, -147.101], ["Joint Base Pearl Harbor-Hickam", 21.319, -157.922]],
    JP: [["Kadena Air Base", 26.356, 127.768], ["Misawa Air Base", 40.703, 141.368], ["Yokota Air Base", 35.749, 139.348]],
    KR: [["Osan Air Base", 37.090, 127.030]],
    AU: [["RAAF Base Tindal", -14.521, 132.378], ["RAAF Base Amberley", -27.640, 152.712]],
  };
  Object.keys(AIRBASES).forEach((k) => { AIRBASES[k] = AIRBASES[k].map(([place, lat, lon]) => ({ place, lat, lon })); });
  const launchAreas = (e) => e.type === "airstrike"
    ? [...(ANCHORS[e.attacker] || []), ...(AIRBASES[e.attacker] || [])]
    : (ANCHORS[e.attacker] || []);
  const REP_POINT = {
    RU: { lat: 55.75, lon: 37.62 }, US: { lat: 38.9, lon: -77.0 }, CN: { lat: 34.3, lon: 113.6 }, CA: { lat: 45.4, lon: -75.7 },
    AU: { lat: -33.9, lon: 151.2 }, BR: { lat: -15.8, lon: -47.9 }, IN: { lat: 28.6, lon: 77.2 }, KZ: { lat: 51.2, lon: 71.4 },
  };

  // ------------------------------------------------------------------ helpers
  const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
  const toRad = (d) => (d * Math.PI) / 180;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  function km(a, b, c, d) {
    const x = Math.sin(toRad(c - a) / 2) ** 2 + Math.cos(toRad(a)) * Math.cos(toRad(c)) * Math.sin(toRad(d - b) / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  const hugAlt = (distKm) => 1.25 * (1 - Math.cos(distKm / 6371 / 2)) + 0.004;
  function nearest(list, p) {
    let best = null, bd = Infinity;
    for (const o of list || []) { const d = km(o.lat, o.lon, p.lat, p.lon); if (d < bd) { best = o; bd = d; } }
    return best;
  }
  // the n nearest of a list to a point
  const nearestN = (list, p, n) => (list || []).map((o) => [km(o.lat, o.lon, p.lat, p.lon), o]).sort((a, b) => a[0] - b[0]).slice(0, n).map((x) => x[1]);
  function slerp(a, b, t) {
    const [la1, lo1, la2, lo2] = [a.lat, a.lon, b.lat, b.lon].map(toRad);
    const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
    if (d < 1e-6) return { lat: b.lat, lon: b.lon };
    const A = Math.sin((1 - t) * d) / Math.sin(d), B = Math.sin(t * d) / Math.sin(d);
    const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    const z = A * Math.sin(la1) + B * Math.sin(la2);
    return { lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, lon: (Math.atan2(y, x) * 180) / Math.PI };
  }
  function ago(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 60) return "just now";
    const m = s / 60;
    if (m < 60) return `${Math.round(m)} min ago`;
    const h = m / 60;
    if (h < 24) return `${Math.round(h)} h ago`;
    return `${Math.round(h / 24)} d ago`;
  }
  const agoShort = (ms) => ago(ms).replace(" ago", "").replace(" min", "m").replace(" h", "h").replace(" d", "d");
  const fmtTime = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const fmtEvidenceTime = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
  const fmtOccurrenceDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const fmtDay = (ms) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const fmtMoney = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(1)} billion` : v >= 1e6 ? `$${Math.round(v / 1e6)} million` : `$${Math.round(v).toLocaleString()}`);
  // Alerts (drones or missiles reported in flight, grouped per country per day) get a siren and never animate.
  // Money (grants, loans, funds, compensation) is financial aid, shown in green apart from weapons.
  // The model marks it (transfer.money); events stored before that are recognized by their wording.
  const MONEY_RE = /\b(loans?|grants?|fund(s|ing)?|financ\w*|compensat\w*|reimburs\w*|budget|allocat\w*|credit)\b/i;
  const isMoney = (e) => { const t = e.transfer || {}; return typeof t.money === "boolean" ? t.money : MONEY_RE.test(`${t.what || ""} ${e.summary || ""}`); };
  const catOf = (e) => (e.alert ? ["strike", "alert", ""] : e.type === "arms_transfer" && isMoney(e) ? ["aid", "coin", ""] : CAT[e.type] || ["strike", "blast", ""]);
  // Which "On the map" entry an event belongs to (legal steps share the diplomacy entry).
  // Drone and missile attacks, interceptions, and warnings of drones in flight are one filter.
  const legendKey = (e) => { const icon = catOf(e)[1]; return icon === "legal" ? "diplo" : icon === "alert" ? "missile" : icon === "test" ? "deploy" : icon; };
  const alertsText = (e) => { const n = e.alerts || (e.reports || []).length || 1; return `${n} ${n === 1 ? "alert" : "alerts"}`; };
  const isDiplomacy = (e) => e.type === "diplomacy" || e.type === "ceasefire" || e.type === "legal";
  const tkind = (e) => (e.transfer && e.transfer.kind) || "delivery";
  const typeLabel = (e) => {
    if (e.alert) return "Drone and missile alerts";
    if (e.wave) return "Drone and missile attack wave";
    if (e.type === "arms_transfer") {
      if (e.transfer && e.transfer.supplier && e.transfer.supplier === e.transfer.recipient) return "Forces moved";
      return { pledge: "Pledged aid", interdiction: "Intercepted shipment" }[tkind(e)] || "Arms delivery";
    }
    return TYPES[e.type] || "Event";
  };
  const wholeCountry = (o, cc) => {
    const p = String((o && o.place) || "").trim().toLowerCase().replace(/^the\s+/, "");
    return !!cc && (!p || p === cc.toLowerCase() || p === countryName(cc).toLowerCase());
  };
  const originsOf = (e) => (e.origins && e.origins.length ? e.origins : e.origin ? [e.origin] : []);
  const bestStatus = (list) => list.reduce((b, e) => (STATUS[e.status].rank > STATUS[b].rank ? e.status : b), "claimed");
  const metaLine = (e) => (e.wave ? `${countryName(e.attacker)} → ${countryName(e.country)}`
    : e.alert ? countryName(e.country) || e.place || ""
    : e.type === "arms_transfer" && e.transfer ? `${transferFrom(e.transfer)} → ${transferTo(e.transfer)}` : e.place || "");
  const flowBadge = (f) => (f.money ? iconBadge("coin", "aid", STATUS[f.status].conf) : iconBadge("crate", "supply", STATUS[f.status].conf));
  // A country moving its own forces (supplier = recipient) is labeled by places, not "United States →
  // United States": the region or base it left and the one it went to.
  const own = (t) => t.supplier && t.supplier === t.recipient;
  const transferFrom = (t) => (t.from && (t.from.region || own(t)) && t.from.place ? t.from.place : countryName(t.supplier));
  const transferTo = (t) => (t.to && (t.to.region || own(t)) && t.to.place ? t.to.place : countryName(t.recipient));
  const flowFrom = (f) => f.fromLabel || (f.own && f.from && f.from.place) || countryName(f.supplier);
  const flowTo = (f) => f.toLabel || (f.own && f.to && f.to.place) || countryName(f.recipient);
  // A marker-style icon for lists and the legend, matching the globe.
  const iconBadge = (icon, cat, conf = "solid", extra = "") => `<span class="ico cat-${cat} conf-${conf} ${extra}" aria-hidden="true">${svgIcon(icon)}</span>`;
  const eventIcon = (e) => { const [cat, icon] = catOf(e); return iconBadge(icon, cat, STATUS[e.status].conf); };
  let lastSeen = 0;
  try { lastSeen = Number(localStorage.getItem("gsm_lastSeen")) || 0; } catch (_) { /* storage blocked */ }
  // Reloading, or coming back within half an hour, is the same visit: "new" still counts from the
  // end of the visit before it (a reload used to empty it).
  try {
    if (lastSeen && Date.now() - lastSeen < HOUR / 2) lastSeen = Number(localStorage.getItem("gsm_newSince")) || 0;
    else localStorage.setItem("gsm_newSince", String(lastSeen));
  } catch (_) { /* storage blocked */ }
  // Events you have opened stop pulsing and lose the "new" mark (remembered in this browser for a week).
  let viewed = {};
  try { viewed = JSON.parse(localStorage.getItem("gsm_viewed") || "{}") || {}; } catch (_) { viewed = {}; }
  function markViewed(id) {
    viewed[id] = Date.now();
    const cutoff = Date.now() - 7 * DAY;
    for (const k of Object.keys(viewed)) if (!(viewed[k] > cutoff)) delete viewed[k];
    try { localStorage.setItem("gsm_viewed", JSON.stringify(viewed)); } catch (_) { /* storage blocked */ }
  }
  const isNew = (e) => !e._archived && !viewed[e.id] && !e.possibly_old && (e._t > Date.now() - HOUR || (lastSeen && e._t > lastSeen && e._t > Date.now() - DAY));
  const isLive = (e) => !e._archived && !viewed[e.id] && (Date.now() - e._t < LIVE_MS || isNew(e));

  // ------------------------------------------------------------------ state
  const S = {
    data: null,
    theaters: FALLBACK_THEATERS,
    windowH: 24,
    region: "world",  // worldwide, one theater id, or null (all regions hidden)
    country: null,  // a focused country (ISO code), over the region: only events involving it
    statusOn: new Set(Object.keys(STATUS)),
    layers: { paths: true, supply: true, carriers: true },
    off: new Set(),  // "On the map" entries switched off
    query: "",
    asOf: 0,         // replay: the moment shown (ms); 0 is live (see "replay")
    quick: "",       // the one-tap filter over the list: "new", "serious", "confirmed", or "" for all
    feedSort: "important",  // most serious first; or "latest" (the button over the list)
    feedLimit: 250,
    scenes: [],      // the Briefing's scenes (site/story.js)
    film: null,      // ids of the events in the scene being shown, while the Briefing plays
    briefOpen: new Set(), brief: null, briefNum: null,
    selectedId: null,
    boxId: null,        // the event in the opening's sliding box (startTour)
    arrived: null,      // ids of events that just arrived (they slide into the feed once)
    selectedHull: null,
    selectedFlow: null,
    hot: new Set(),
    active: new Set(),
    activeKey: "",
    html: [],
    fleet: [],
    fleetMeta: {},
    supply: { flows: [], pledges: [] },
    firstLoad: true,
    lastFocus: null,
    sheet: 1,
  };

  const reportFiles = new Map();  // reports files by bucket, for the loaded copy of the data (reportsFor)
  const shownReports = new Map();  // the reports last shown per opened event, kept through a data update

  // ------------------------------------------------------------------ globe
  const globeEl = $("#globe");
  const world = new Globe(globeEl, { animateIn: !reduceMotion });
  world
    .backgroundColor("rgba(0,0,0,0)")
    .showGraticules(false)
    .showAtmosphere(true)
    .atmosphereColor("#aebccd")   // a thin pale rim, not a glow
    .atmosphereAltitude(0.085)
    .pointOfView({ lat: 18, lng: 10, altitude: 3.1 });
  const mat = world.globeMaterial();
  mat.color.set("#06080b");
  if (mat.emissive) mat.emissive.set("#05070a");
  mat.shininess = 5;
  const controls = world.controls();
  controls.autoRotate = false;
  controls.minDistance = 106; // globe radius is 100: close to city scale (the painted land is coarse this close)
  controls.maxDistance = 650;
  // Bound WebGL pixel cost on high-density displays. Moving scenes use one device pixel
  // per CSS pixel; static scenes restore detail. HTML text and symbols stay native resolution.
  const fullRatio = () => Math.min(PHONE ? 1.25 : 1.5, window.devicePixelRatio || 1);
  const setRatio = (r) => { const rd = world.renderer(); if (Math.abs(rd.getPixelRatio() - r) > 0.01) rd.setPixelRatio(r); };
  const updateRenderRatio = () => setRatio((moving || controls.autoRotate) ? Math.min(1, fullRatio()) : fullRatio());
  setRatio(fullRatio());
  // Hover testing: 20 times a second, even with the pointer still, the library tests the pointer
  // against every object on the globe (and toGlobeCoords does on every pointer move), hidden ones
  // included. The globe itself, a sphere of 8,000 triangles, was tested triangle by triangle: it
  // gets an exact sphere test instead. Lines (country borders, control outlines, rings, the hidden
  // grid), the atmosphere and the library's hidden map-tile sphere (32,000 triangles) never answer:
  // nothing on the page listens for them. Runs after renders until the borders exist.
  const noHit = () => {};
  let linesQuiet = false, hoverLight = false;
  function lightenHover() {
    if (hoverLight) return;
    const R = world.getGlobeRadius();
    let globeDone = false;
    world.scene().traverse((o) => {
      if (o.isLine && !linesQuiet) { Object.getPrototypeOf(o).raycast = noHit; linesQuiet = o.type === "Line"; }
      if (!o.isMesh) return;
      const inGlobe = o.parent && o.parent.__globeObjType === "globe";
      if (o._light) { globeDone = globeDone || inGlobe; return; }
      let shown = true;
      for (let x = o; x; x = x.parent) if (!x.visible) shown = false;
      if (inGlobe && shown) {
        o._light = true;
        globeDone = true;
        o.raycast = function (raycaster, hits) {
          const { origin: p, direction: d } = raycaster.ray;  // direction has length 1
          const b = p.x * d.x + p.y * d.y + p.z * d.z, c = p.x * p.x + p.y * p.y + p.z * p.z - R * R, disc = b * b - c;
          if (disc < 0) return;
          const t = -b - Math.sqrt(disc);
          if (t < raycaster.near || t > raycaster.far) return;
          hits.push({ distance: t, point: p.clone().addScaledVector(d, t), object: this });
        };
      } else if ((o.material && o.material.side === 1) || !shown) {  // the atmosphere (drawn on its inner side); hidden tiles
        o._light = true;
        o.raycast = noHit;
      }
    });
    hoverLight = linesQuiet && globeDone;
  }
  // On touch screens nothing hovers, but the library still tests the last touch point against every
  // marker and line about 20 times a second, long after the finger lifted. There, dots and lines are
  // tested only while a finger is down and just after (when a tap is answered).
  let tapOpen = 0, touchQuiet = false;
  function quietTouchHover() {
    if (canHover() || touchQuiet) return;
    let Mesh = null;
    world.scene().traverse((o) => { if (!Mesh && o.isMesh && o.type === "Mesh") Mesh = Object.getPrototypeOf(o); });
    if (!Mesh || !Mesh.raycast) return;   // the scene isn't built yet: tried again after the next render
    touchQuiet = true;
    const raycast = Mesh.raycast;
    Mesh.raycast = function (raycaster, hits) {
      if (canHover() || performance.now() < tapOpen) return raycast.call(this, raycaster, hits);
    };
  }
  globeEl.addEventListener("pointerdown", () => { tapOpen = Infinity; }, true);
  globeEl.addEventListener("pointerup", () => { tapOpen = performance.now() + 700; }, true);
  globeEl.addEventListener("pointercancel", () => { tapOpen = performance.now() + 700; }, true);
  setTimeout(quietTouchHover, 0);
  setTimeout(lightenHover, 0);

  // While the globe is being dragged or pinched, markers stop sliding into place and heavier
  // updates wait until the gesture ends (the camera keeps easing briefly after release).
  let moving = false, settleTimer = null;
  controls.addEventListener("start", () => {
    if (typeof hideTip === "function") { hideTip(); closeFly(); }
    clearTimeout(settleTimer);
    moving = true;
    document.body.classList.add("moving");
    updateRenderRatio();
  });
  controls.addEventListener("end", () => {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      moving = false;
      document.body.classList.remove("moving");
      updateRenderRatio();
      applyZoomScale();
      queueDeclutter();
    }, 350);
  });

  // Idle rotation is driven by manual start/end events, never by camera change events.
  function setupIdleRotation(orbit, button) {
    let timer = null, interacting = false, enabled = !reduceMotion;
    orbit.autoRotateSpeed = 0.18;
    function stop() {
      clearTimeout(timer);
      const wasRotating = orbit.autoRotate;
      orbit.autoRotate = false;
      if (wasRotating) updateRenderRatio();
      button.dataset.rotating = "false";
    }
    function arm() {
      stop();
      if (!enabled || interacting || document.hidden) return;
      timer = setTimeout(() => {
        orbit.autoRotate = true;
        updateRenderRatio();
        button.dataset.rotating = "true";
      }, 30000);
    }
    function label() {
      button.setAttribute("aria-pressed", String(enabled));
      button.setAttribute("aria-label", enabled ? "Pause automatic rotation" : "Enable automatic rotation");
      button.title = enabled ? "Automatic rotation after 30 seconds idle" : "Automatic rotation paused";
    }
    orbit.addEventListener("start", () => { interacting = true; stop(); });
    orbit.addEventListener("end", () => { interacting = false; arm(); });
    document.addEventListener("visibilitychange", arm);
    document.addEventListener("pointerdown", arm);
    document.addEventListener("keydown", arm);
    button.addEventListener("click", () => { enabled = !enabled; label(); arm(); });
    label();
    arm();
  }

  // ------------------------------------------------------------------ land, borders, country centers
  const centers = new Map();
  function sanitize(f) {
    const g = f.geometry;
    if (!g) return null;
    const distinct = (ring) => new Set(ring.map((p) => p[0].toFixed(4) + "," + p[1].toFixed(4))).size;
    const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates).filter((p) => p[0] && distinct(p[0]) >= 3);
    if (!polys.length) return null;
    return { ...f, geometry: { type: "MultiPolygon", coordinates: polys } };
  }
  function centerOf(f) {
    let best = null, bestN = 0;
    for (const poly of f.geometry.coordinates) if (poly[0].length > bestN) { best = poly[0]; bestN = poly[0].length; }
    let x = 0, y = 0, z = 0;
    for (const [lon, lat] of best) { x += Math.cos(toRad(lat)) * Math.cos(toRad(lon)); y += Math.cos(toRad(lat)) * Math.sin(toRad(lon)); z += Math.sin(toRad(lat)); }
    return { lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, lon: (Math.atan2(y, x) * 180) / Math.PI };
  }
  const countryCenter = (iso2) => REP_POINT[iso2] || centers.get(ISO_NUM.get(iso2)) || null;
  function carrierNear(c, iso) {  // within 1,500 km of a country: its brief and its focus show these
    const p = countryCenter(iso);
    return !!p && isFinite(c._lat) && km(p.lat, p.lon, c._lat, c._lon) < 1500;
  }
  const LAND_BASE = "#20252c";
  const landColor = (f) => (S.briefNum && Number(f.id) === S.briefNum ? "#5a6370" : S.active.has(f.id) ? "#39414c" : S.hot.has(f.id) ? "#2a3039" : LAND_BASE);
  const OCEAN = "#07090c";
  // Night (the plate look, 2026-11-17): the half of the Earth where it is night now is shaded, from
  // the sun's position worked out in the page (NOAA's short formulas: good to a fraction of a
  // degree), moved once a minute. Done inside the globe's own shader (a few lines added to it, as
  // the lit countries are below): nothing extra is drawn. A separate see-through sphere was tried
  // first and broke up into bands on small screens. It shows the hour, nothing more.
  const night = { sun: new Float32Array([0, 0, 1]) };
  function sunPoint(d) {
    const start = Date.UTC(d.getUTCFullYear(), 0, 1), hours = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
    const g = (2 * Math.PI / 365.24) * (Math.floor((d - start) / 864e5) + (hours - 12) / 24);
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
      - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const eot = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));  // minutes
    let lng = -15 * (hours - 12 + eot / 60);
    lng = ((lng + 540) % 360) - 180;
    return { lat: decl * 180 / Math.PI, lng };
  }
  function moveSun() {
    const p = sunPoint(new Date(S.asOf || Date.now())), c = world.getCoords(p.lat, p.lng, 0), n = Math.hypot(c.x, c.y, c.z) || 1;
    night.sun[0] = c.x / n; night.sun[1] = c.y / n; night.sun[2] = c.z / n;
  }
  // full dark from 12° past the line (the end of nautical twilight), easing in from a little before sunset
  function nightShader(shader) {
    shader.uniforms.gsmSun = { value: night.sun };
    shader.vertexShader = "varying vec3 gsmDir;\n" + shader.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n  gsmDir = normalize((modelMatrix * vec4(position, 1.0)).xyz);");
    shader.fragmentShader = "uniform vec3 gsmSun;\nvarying vec3 gsmDir;\n" + shader.fragmentShader
      // a thin lit edge where the sun is
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
  {
    float gsmS = dot(normalize(gsmDir), gsmSun);
    float gsmRim = pow(1.0 - clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0), 3.2);
    totalEmissiveRadiance += gsmRim * smoothstep(-0.25, 0.35, gsmS) * vec3(0.16, 0.27, 0.42);
  }`)
      .replace("#include <color_fragment>",
      "#include <color_fragment>\n  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012, 0.016, 0.022), (1.0 - smoothstep(-0.21, 0.05, dot(normalize(gsmDir), gsmSun))) * 0.68);");
  }
  try {
    moveSun();
    setInterval(moveSun, 60000);
    mat.onBeforeCompile = nightShader;
    mat.customProgramCacheKey = () => "gsm-night";
    mat.needsUpdate = true;
  } catch (err) { console.error(err); }
  // Territorial control (see controlNote): the source's shapes, painted onto the globe with the land.
  const CONTROL_FILL = { occupied: "rgba(214,174,110,0.55)", advance: "rgba(245,165,36,0.9)" };
  const CONTROL_LINE = "rgba(236,212,160,0.75)";
  // The site's own front-line areas (pipeline/frontline/) carry their holder's colour.
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(String(h || "#999999").slice(i, i + 2), 16));
  const AREA_ALPHA = { occupied: 0.3, claimed: 0.14 };
  const pathColorOf = (p) => (p.control ? (p.color ? rgba(hexRgb(p.color), p.faint ? 0.45 : 0.85) : CONTROL_LINE) : borderColor(p.fid));
  const BORDER_RGBA = { active: [232, 232, 228, 0.7], hot: [190, 196, 204, 0.4], base: [165, 172, 182, 0.2] };
  const borderRgba = (id) => (S.active.has(id) ? BORDER_RGBA.active : S.hot.has(id) ? BORDER_RGBA.hot : BORDER_RGBA.base);
  const borderColor = (id) => { const c = borderRgba(id); return `rgba(${c[0]},${c[1]},${c[2]},${c[3]})`; };

  // Country borders: one object holding every border segment, drawn in a single go, instead of one
  // line per ring (290 lines: 290 draws every frame, and all 290 redone on every filter change).
  // Colors are per point, as the library's own lines have them; when the active countries change,
  // only the color list is rewritten. Made from the library's own building blocks (it doesn't
  // export them); if one can't be found, the borders stay one line per ring, as before.
  let borderLines = null;
  function makeBorderLines(land) {
    let grid = null, globeMesh = null, shaderMat = null;
    world.scene().traverse((o) => {
      if (!grid && o.type === "LineSegments" && o.material) grid = o;
      if (!globeMesh && o.isMesh && o.visible && o.parent && o.parent.__globeObjType === "globe" && o.geometry && o.geometry.getAttribute && o.geometry.getAttribute("position")) globeMesh = o;
      if (!shaderMat && o.isMesh && o.material && o.material.type === "ShaderMaterial") shaderMat = o.material;
    });
    if (!grid || !globeMesh || !shaderMat) return null;
    const Geometry = Object.getPrototypeOf(globeMesh.geometry.constructor), Attr = globeMesh.geometry.getAttribute("position").constructor;
    if (typeof Geometry !== "function" || !Geometry.prototype || typeof Geometry.prototype.setAttribute !== "function") return null;
    const pos = [], ranges = [];
    const add = (p) => { const c = world.getCoords(p.lat, p.lon, 0.0045); pos.push(c.x, c.y, c.z); };
    for (const f of land) {
      const from = pos.length / 3;
      for (const poly of f.geometry.coordinates) for (const ring of poly) for (let i = 0; i + 1 < ring.length; i++) {
        const a = { lat: ring[i][1], lon: ring[i][0] }, b = { lat: ring[i + 1][1], lon: ring[i + 1][0] };
        const n = Math.max(1, Math.ceil(km(a.lat, a.lon, b.lat, b.lon) / 110));  // about a degree a piece, so long sides follow the curve
        let prev = a;
        for (let k = 1; k <= n; k++) { const q = k === n ? b : slerp(a, b, k / n); add(prev); add(q); prev = q; }
      }
      ranges.push([f.id, from, pos.length / 3]);
    }
    const geom = new Geometry();
    geom.setAttribute("position", new Attr(new Float32Array(pos), 3));
    geom.setAttribute("color", new Attr(new Float32Array((pos.length / 3) * 4), 4));
    const colors = geom.getAttribute("color").array;  // the attribute keeps its own copy
    // the same shader as the library's lines (colors as given, no dashes)
    const material = new shaderMat.constructor({
      transparent: true,
      vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nattribute vec4 color;\nvarying vec4 vColor;\nvoid main() {\n  vColor = color;\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n  #include <logdepthbuf_vertex>\n}",
      fragmentShader: "#include <logdepthbuf_pars_fragment>\nvarying vec4 vColor;\nvoid main() {\n  gl_FragColor = vColor;\n  #include <logdepthbuf_fragment>\n}",
    });
    const obj = new grid.constructor(geom, material);
    obj.raycast = noHit;
    world.scene().add(obj);
    return { obj, ranges, colors, attr: geom.getAttribute("color") };
  }
  function colorBorders() {
    if (!borderLines) return;
    const { ranges, colors, attr } = borderLines;
    for (const [fid, from, to] of ranges) {
      const c = borderRgba(fid);
      for (let v = from; v < to; v++) { colors[v * 4] = c[0] / 255; colors[v * 4 + 1] = c[1] / 255; colors[v * 4 + 2] = c[2] / 255; colors[v * 4 + 3] = c[3]; }
    }
    attr.needsUpdate = true;
  }

  const landReq = window.__land || fetch("assets/countries-110m.json");  // started early in index.html
  window.__land = null;
  landReq
    .then((r) => r.json())
    .then((topo) => {
      const land = topojson.feature(topo, topo.objects.countries).features
        .filter((f) => f.properties.name !== "Antarctica").map(sanitize).filter(Boolean);
      land.forEach((f) => { if (f.id) centers.set(f.id, centerOf(f)); });
      landShapes = land;
      // the line settings first: paintLand hands the lines over (borders, if not merged, and the
      // control outlines), and they were lost when the event data had come in first
      world
        .pathPoints("pts").pathPointLat((p) => p[1]).pathPointLng((p) => p[0]).pathPointAlt(0.0045)
        .pathTransitionDuration(0).pathColor(pathColorOf)
        // traced (approximate) areas get a dashed edge; dash sizes are fractions of the ring's length
        .pathDashLength((p) => (p.approx ? 0.006 : 1)).pathDashGap((p) => (p.approx ? 0.004 : 0))
        // front lines (the dashed edges of held ground) flow slowly along their length
        .pathDashAnimateTime((p) => (p.control && p.approx && !reduceMotion ? 90000 : 0));
      paintLand();
      if (S.data) render();
      // the borders, once the library has built its scene (a frame or two after it starts); if it
      // never does, one line per ring as before
      let tries = 0;
      const setupBorders = () => {
        try { borderLines = makeBorderLines(land); } catch (err) { console.error(err); borderLines = null; tries = 1e9; }
        if (borderLines) { colorBorders(); return; }
        if (++tries < 120) { requestAnimationFrame(setupBorders); return; }
        for (const f of land) for (const poly of f.geometry.coordinates) for (const ring of poly) borderPaths.push({ fid: f.id, pts: ring });
        world.pathsData([...borderPaths, ...controlOutlines]);
      };
      setupBorders();
    })
    .catch((err) => console.error(err));

  // Land is painted onto the globe's own surface (an ocean-and-countries picture), not drawn as a
  // separate layer floating just above it: phone graphics chips can't tell two surfaces that close
  // apart, and the ocean showed through the land in dark streaks while moving.
  let landShapes = [], landUrl = null, borderPaths = [], controlOutlines = [], hatch = null;
  // always shown, not a filter: published control maps, then the site's own front-line areas
  const CONTROL_THEATER = { ukraine: "ukraine", yemen: "mideast", israel: "mideast",
    sudan: "horn", ethiopia: "horn", somalia: "horn", drc: "drc_sahel", sahel: "drc_sahel", myanmar: "indopac" };
  function controlInRegion(layer) {
    const countryId = ISO_NUM.get(layer.country) || layer.country;
    if (S.country) return !!countryId && countryId === ISO_NUM.get(S.country);
    if (S.region === null) return false;
    const listed = S.theaters.filter((t) => t.listed !== false);
    const theaterId = CONTROL_THEATER[layer.conflict];
    return listed.some((t) => (S.region === "world" || S.region === t.id) &&
      (theaterId ? t.id === theaterId : countryId && (t.highlight || []).includes(countryId)));
  }
  // none in a replay: the areas are today's
  const controlLayers = () => S.asOf ? [] : [...((S.data && S.data.control) || []), ...((S.data && S.data.frontline && S.data.frontline.areas) || [])].filter(controlInRegion);
  // Infiltration (forces present, not in control) is hatched rather than filled.
  function hatchPattern(g) {
    if (hatch) return hatch;
    const c = document.createElement("canvas");
    c.width = c.height = 4;
    const h = c.getContext("2d");
    h.fillStyle = "rgba(214,174,110,0.25)";
    h.fillRect(0, 0, 4, 4);
    h.fillStyle = "rgba(236,212,160,0.9)";
    for (let i = 0; i < 4; i++) h.fillRect(i, 3 - i, 1, 1);
    return (hatch = g.createPattern(c, "repeat"));
  }
  const OUTLINE_MIN_KM2 = 500;
  function ringKm2(ring) {   // planar area of a (lon, lat) ring, good enough to tell patches from fronts
    let a = 0;
    const k = 111.32 * Math.cos((ring[0][1] * Math.PI) / 180);
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] * k) * (ring[i][1] * 110.57) - (ring[i][0] * k) * (ring[j][1] * 110.57);
    return Math.abs(a) / 2;
  }
  function paintControl(g, X, Y, outlinesToo = true) {
    // one path per style and colour, filled "nonzero", so overlapping layers of one kind don't double up
    const byStyle = new Map();
    for (const L of controlLayers()) {
      const k = `${L.style}|${L.style === "infiltration" ? "" : L.color || ""}`;
      (byStyle.get(k) || byStyle.set(k, []).get(k)).push(L);
    }
    const order = { claimed: 0, occupied: 1, infiltration: 2, advance: 3 };
    for (const k of [...byStyle.keys()].sort((a, b) => order[a.split("|")[0]] - order[b.split("|")[0]])) {
      const layers = byStyle.get(k);
      const [style, color] = k.split("|");
      g.fillStyle = style === "infiltration" ? hatchPattern(g) : color ? rgba(hexRgb(color), AREA_ALPHA[style] || 0.5) : CONTROL_FILL[style];
      g.beginPath();
      for (const L of layers) for (const poly of L.polygons) for (const ring of poly) {
        ring.forEach(([lon, lat], i) => (i ? g.lineTo(X(lon), Y(lat)) : g.moveTo(X(lon), Y(lat))));
        g.closePath();
      }
      g.fill("nonzero");
    }
    if (!outlinesToo) return;
    // crisp outlines of held ground, drawn as lines like the borders. Each ring is a line the globe
    // redraws every frame (its dashes flow). The site's own areas are one broad shape per side
    // (2026-10-05: about 40 rings in all, down from 319 patches around single towns); a ring under
    // OUTLINE_MIN_KM2 (a lone confirmed capture) keeps its fill without an outline.
    const outlines = controlOutlines = [];
    for (const L of controlLayers()) {
      if (L.style !== "occupied" && !(L.assessment && L.style === "claimed")) continue;
      for (const poly of L.polygons) for (const ring of poly) {
        if (L.assessment && ringKm2(ring) < OUTLINE_MIN_KM2) continue;
        outlines.push({ control: true, approx: !!(L.approx || L.assessment), color: L.color, faint: L.style === "claimed", pts: ring });
      }
    }
    world.pathsData([...borderPaths, ...outlines]);
  }
  const landCanvas = document.createElement("canvas");
  landCanvas.width = PHONE ? 2048 : 4096;
  landCanvas.height = landCanvas.width / 2;
  // A country's outline, unwrapped once so it stays continuous across the 180° line, added to the
  // current path three times: in place and one turn left and right.
  function countryPath(g, f, X, Y) {
    if (!f._rings) {
      f._rings = [];
      for (const poly of f.geometry.coordinates) for (const ring of poly) {
        let prev = ring[0][0];
        f._rings.push(ring.map(([lon, lat]) => {
          while (lon - prev > 180) lon -= 360;
          while (lon - prev < -180) lon += 360;
          prev = lon;
          return [lon, lat];
        }));
      }
    }
    for (const pts of f._rings) for (const shift of [-360, 0, 360]) {
      pts.forEach(([lon, lat], i) => (i ? g.lineTo(X(lon + shift), Y(lat)) : g.moveTo(X(lon + shift), Y(lat))));
      g.closePath();
    }
  }
  // The whole picture is painted when the control areas or the theaters' countries change (a data
  // update at most). A filter or time-window change only changes which countries are lit as
  // active: then just those countries are repainted (with the control areas over them), not the
  // whole 4096 x 2048 picture, which made every filter click lag.
  let paintedBase = "";
  const paintedColor = new Map();
  // Lit countries without repainting the land picture (the owner, 2026-10-17, asked for the page to
  // be "hyper responsive"): every time window, search, region or brief that changed which countries
  // are lit repainted them and sent the whole 4096 x 2048 picture to the graphics chip again (32 MB;
  // 300 ms of every click in a software-drawn test). Now the picture holds plain land, a fixed map of
  // which country is at each point (assets/country-ids-*.png, scripts/make_country_ids.py) goes up
  // once, and lighting countries rewrites a table of 1,024 colours (4 KB) that the globe's shader
  // adds to the land: the colours are landColor's, as before. Until the map has loaded, or if it
  // can't be used, the picture is painted lit, as before.
  const landIds = { ready: false, failed: false, key: "", states: null, ctx: null };
  // Terrain (the owner, 2026-10-17: "Add terrain"): the shading of hills and mountains from Natural
  // Earth's shaded relief (scripts/make_relief.py; grey 128 is flat), blended into the land when the
  // picture is painted, so it costs nothing per click. It is light and shade, not height: the globe
  // stays a smooth sphere. Credited under Sources (mapCredits).
  const RELIEF = 0.55;  // how strongly it shows
  const reliefImg = new Image();
  reliefImg.onload = () => { paintedBase = ""; paintLand(); };
  reliefImg.src = `assets/relief-${PHONE ? 2048 : 4096}.jpg`;
  function paintRelief(g, W, H) {
    if (!reliefImg.complete || !reliefImg.naturalWidth) return;
    g.save();
    g.globalCompositeOperation = "soft-light";
    g.globalAlpha = RELIEF;
    g.drawImage(reliefImg, 0, 0, W, H);
    g.restore();
  }
  const idImg = new Image();
  idImg.onload = () => paintLand();
  idImg.onerror = () => { landIds.failed = true; };
  idImg.src = `assets/country-ids-${PHONE ? 2048 : 4096}.png`;
  function setupLandIds() {
    if (landIds.ready || landIds.failed || !mat.map || !idImg.complete || !idImg.naturalWidth) return false;
    try {
      const Tex = mat.map.constructor;  // the library's texture class (it doesn't export it)
      const ids = new Tex(idImg);
      const table = document.createElement("canvas");
      table.width = 1024; table.height = 1;
      landIds.ctx = table.getContext("2d");
      const states = landIds.states = new Tex(table);
      for (const t of [ids, states]) { t.magFilter = t.minFilter = 1003; t.generateMipmaps = false; t.flipY = mat.map.flipY; t.needsUpdate = true; }
      ids.colorSpace = "";                    // ids, not colours
      states.colorSpace = mat.map.colorSpace;  // decoded like the land picture, so the sums match
      // each pixel's country, read at the four nearest points of the map and blended, so lit edges
      // are as smooth as the painted ones; a colour's alpha says whether that country is lit
      const LIT = `
#ifdef USE_MAP
  {
    vec2 gsmSize = vec2(textureSize(gsmIds, 0));
    vec2 gsmP = vMapUv * gsmSize - 0.5;
    vec2 gsmF = fract(gsmP), gsmB = (floor(gsmP) + 0.5) / gsmSize, gsmD = 1.0 / gsmSize;
    vec3 gsmBase = texture2D(gsmStates, vec2(0.5 / 1024.0, 0.5)).rgb;
    vec3 gsmL[4];
    for (int k = 0; k < 4; k++) {
      vec4 gsmI = texture2D(gsmIds, gsmB + vec2(float(k % 2), float(k / 2)) * gsmD);
      float gsmN = floor(gsmI.r * 255.0 + 0.5) + floor(gsmI.g * 255.0 + 0.5) * 256.0;
      vec4 gsmS = gsmN > 0.5 ? texture2D(gsmStates, vec2((gsmN + 0.5) / 1024.0, 0.5)) : vec4(0.0);
      gsmL[k] = (gsmS.rgb - gsmBase) * gsmS.a;
    }
    diffuseColor.rgb += mix(mix(gsmL[0], gsmL[1], gsmF.x), mix(gsmL[2], gsmL[3], gsmF.x), gsmF.y);
  }
#endif`;
      mat.onBeforeCompile = (shader) => {
        nightShader(shader);
        shader.uniforms.gsmIds = { value: ids };
        shader.uniforms.gsmStates = { value: states };
        shader.fragmentShader = "uniform sampler2D gsmIds;\nuniform sampler2D gsmStates;\n"
          + shader.fragmentShader.replace("#include <map_fragment>", "#include <map_fragment>" + LIT);
      };
      mat.customProgramCacheKey = () => "gsm-lit-land";
      mat.needsUpdate = true;
      landIds.ready = true;
      return true;
    } catch (err) {
      console.error(err);
      landIds.failed = true;
      return false;
    }
  }
  function paintStates() {
    const key = `${S.briefNum}|${[...S.active].sort()}|${[...S.hot].sort()}`;
    if (key === landIds.key) return;
    landIds.key = key;
    const row = landIds.ctx.createImageData(1024, 1), d = row.data;
    const put = (i, hex) => { const [r, g, b] = hexRgb(hex); d.set([r, g, b, 255], i * 4); };
    put(0, LAND_BASE);  // the plain land the picture holds
    for (const f of landShapes) {
      const n = Number(f.id), c = landColor(f);
      if (n > 0 && n < 1024 && c !== LAND_BASE) put(n, c);
    }
    landIds.ctx.putImageData(row, 0, 0);
    landIds.states.needsUpdate = true;
  }
  function paintLand() {
    if (!landShapes.length) return;
    if (!landIds.ready && setupLandIds()) paintedBase = "";  // repaint once as plain land; the table lights it
    if (landIds.ready) paintStates();
    const fill = (f) => (landIds.ready ? LAND_BASE : landColor(f));
    // with the table, which countries are lit never repaints the picture: only control areas do
    const base = (landIds.ready ? "lit" : [...S.hot].sort().join(",")) + "|" + controlLayers().map((l) => l.id + l.as_of + (l.settlements || "")).join(",");
    const W = landCanvas.width, H = landCanvas.height, g = landCanvas.getContext("2d");
    const X = (lon) => ((lon + 180) / 360) * W, Y = (lat) => ((90 - lat) / 180) * H;
    if (base === paintedBase) {
      const changed = landShapes.filter((f) => paintedColor.get(f) !== fill(f));
      if (!changed.length) return;
      g.save();
      g.beginPath();
      changed.forEach((f) => countryPath(g, f, X, Y));
      g.clip("evenodd");
      for (const f of changed) {
        g.fillStyle = fill(f);
        g.beginPath();
        countryPath(g, f, X, Y);
        g.fill("evenodd");
        paintedColor.set(f, fill(f));
      }
      paintRelief(g, W, H);  // within the repainted countries only (the clip)
      paintControl(g, X, Y, false);
      g.restore();
    } else {
      paintedBase = base;
      g.fillStyle = OCEAN;
      g.fillRect(0, 0, W, H);
      // a graticule painted into the same picture (no extra layer): a fine 10° grid, every 30° stronger,
      // the equator and prime meridian strongest, with 2° ticks along them like a plotting chart
      const grid = (step, alpha, width) => {
        g.strokeStyle = `rgba(160, 180, 205, ${alpha})`;
        g.lineWidth = W / width;
        g.beginPath();
        for (let lon = -180; lon <= 180; lon += step) { g.moveTo(X(lon), 0); g.lineTo(X(lon), H); }
        for (let lat = -90 + step; lat < 90; lat += step) { g.moveTo(0, Y(lat)); g.lineTo(W, Y(lat)); }
        g.stroke();
      };
      grid(10, 0.06, 4096);
      grid(30, 0.11, 3072);
      g.strokeStyle = "rgba(160, 180, 205, 0.18)";
      g.lineWidth = W / 2048;
      g.beginPath();
      g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.moveTo(X(0), 0); g.lineTo(X(0), H);
      const tick = H / 360;
      for (let lon = -180; lon <= 180; lon += 2) { g.moveTo(X(lon), Y(0) - tick); g.lineTo(X(lon), Y(0) + tick); }
      for (let lat = -88; lat <= 88; lat += 2) { g.moveTo(X(0) - tick, Y(lat)); g.lineTo(X(0) + tick, Y(lat)); }
      g.stroke();
      for (const f of landShapes) {
        g.fillStyle = fill(f);
        g.beginPath();
        countryPath(g, f, X, Y);
        g.fill("evenodd");
        paintedColor.set(f, fill(f));
      }
      paintRelief(g, W, H);
      paintControl(g, X, Y);
    }
    if (mat.map) { mat.map.image = landCanvas; mat.map.needsUpdate = true; return; }  // later repaints: no reload
    landCanvas.toBlob((blob) => {
      if (!blob) return;
      if (landUrl) URL.revokeObjectURL(landUrl);
      landUrl = URL.createObjectURL(blob);
      world.globeImageUrl(landUrl);  // the library drops the globe's own tint once the picture loads
      // once the library has made the picture's texture, the country table can take over
      let tries = 0;
      const whenLoaded = () => { if (mat.map) paintLand(); else if (++tries < 300) requestAnimationFrame(whenLoaded); };
      // Two pictures can be on their way at once (plain land, then the one with territory shaded), and
      // the older could arrive last and stay: the shading went missing on some loads. The canvas
      // always holds the newest, so whichever picture arrives is replaced by it.
      let checks = 0;
      const newest = setInterval(() => {
        if (mat.map && mat.map.image !== landCanvas) { mat.map.image = landCanvas; mat.map.needsUpdate = true; }
        if (++checks > 40) clearInterval(newest);
      }, 250);
      requestAnimationFrame(whenLoaded);
    });
  }

  // ------------------------------------------------------------------ 3D layers: wave target dots, impact rings, lines
  let zoomK = 1.6;
  // Line widths are in globe units, so zoomed in close they would turn into wide bands: below
  // about altitude 1 they narrow with the zoom, like the dots.
  const arcStroke = (a) => (a.stroke == null ? null : a.stroke * Math.min(1, zoomK / 0.9));
  const flDay = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" }) : "");
  world
    .pointLat("lat").pointLng("lon")
    .pointAltitude(0.005)
    .pointRadius((d) => (d.alert ? 0.09 : 0.13) * zoomK)
    .pointColor((d) => rgba(CAT_RGB.strike, (d.alert ? 0.5 : STATUS[d.ref.status].alpha) * dimOf(d.ref.id === S.selectedId, true)))
    .pointResolution(8)
    .pointLabel((d) => `<div class="tip"><div class="tip-meta"><b>${esc(d.place || "Location")}</b><span>${d.alert ? "named in an alert" : "part of an attack wave"}</span></div><div class="tip-sum">${esc(d.ref.summary)}</div></div>`)
    .onPointHover((d) => { globeEl.style.cursor = d ? "pointer" : ""; })
    .onPointClick((d) => select(d.ref.id, true));
  world
    .ringLat("lat").ringLng("lon")
    .ringColor((r) => (t) => rgba(r.rgb, Math.max(0, 1 - t) * r.alpha))
    .ringMaxRadius((r) => r.max * zoomK)
    .ringPropagationSpeed((r) => (r.once ? r.speed * zoomK : r.speed))  // a one-off ring lasts the same time at any zoom
    .ringRepeatPeriod((r) => r.period)
    .ringAltitude(0.006);
  const ARC = {
    strike: { dash: 0.5, gap: 0.18 }, strikeApprox: { dash: 0.34, gap: 0.28 },
    barrage: { dash: 0.035, gap: 0.05 },  // a massive barrage: a stream of small dashes from each usual launch area
    flow: { dash: 0.14, gap: 0.35 }, flowDashed: { dash: 0.09, gap: 0.4 },
    routeShot: { dash: 0.14, gap: 4 },  // one short pulse when a reported route is opened
    track: { dash: 0.06, gap: 0.04 }, plan: { dash: 0.2, gap: 0.14 }, hit: { dash: 1, gap: 0 },
    shot: { dash: 0.14, gap: 4 },  // one bright dash that runs a launch line once (playLaunches)
  };
  // Routes and carrier lines are thin, so hovering meant being exactly on them: each gets an
  // invisible, wider twin that answers hover and taps for it.
  const hitArcs = (arcs) => arcs.filter((a) => (a.flow || a.carrier) && a.kind !== "routeShot")
    .map((a) => keyed({ ...a, kind: "hit", color: "rgba(0,0,0,0)", stroke: Math.max(2.8, a.stroke * 6), ms: 0, seed: 0 }, a._k && `hit|${a._k}`));
  world
    .arcStartLat("sLat").arcStartLng("sLng").arcEndLat("eLat").arcEndLng("eLng")
    .arcColor((a) => a.color).arcStroke(arcStroke)
    .arcDashLength((a) => ARC[a.kind].dash).arcDashGap((a) => ARC[a.kind].gap)
    .arcDashInitialGap((a) => ((a.kind === "shot" || a.kind === "routeShot") ? 1 : a.seed))
    .arcDashAnimateTime((a) => (reduceMotion ? 0 : a.ms || 0))
    .arcAltitude((a) => (a.alt === undefined ? null : a.alt))
    .arcAltitudeAutoScale(0.36)
    .arcLabel((a) => (a.carrier ? tipCarrier(a.carrier) : a.flow ? tipFlow(a.flow) : a.ref ? tipEvent(a.ref) : ""))
    .onArcHover((a) => { globeEl.style.cursor = a ? "pointer" : ""; })
    .onArcClick((a) => { if (a.carrier) selectCarrier(a.carrier.hull, true); else if (a.flow) selectFlow(a.flow.key); else if (a.ref) select(a.ref.id, true); })
    // a click on bare globe (no marker, line or dot) ends the focus on an opened event, carrier or route
    // and a click on a country focuses it and opens its intelligence brief; the same country again
    // closes the brief for its list of events; the sea closes the brief, then leaves the country
    .onGlobeClick((c) => {
      if (performance.now() - lineTapAt <= 600) return;
      if (focused()) { closeDetail(); return; }
      const iso = c && countryAt(c.lat, c.lng);
      if (!iso) { if (S.brief) closeDetail(); else leaveCountry(); return; }
      if (S.brief && S.brief.iso === iso) { closeDetail(); return; }
      openBrief({ iso });
    });

  // Dot and ring sizes follow the zoom, but are only rebuilt once a gesture ends.
  function applyZoomScale() {
    const k = clamp(world.pointOfView().altitude, 0.12, 2.6) / 1.1;
    if (Math.abs(k - zoomK) / zoomK > 0.12) {
      zoomK = k;
      world.pointRadius((d) => (d.alert ? 0.09 : 0.13) * zoomK);
      world.ringMaxRadius((r) => r.max * zoomK);
      world.arcStroke(arcStroke);
    }
  }
  // Instrument readouts over the globe: the camera's centre and height, and the point under the pointer.
  const dms = (v, pos, neg, w) => `${String(Math.abs(v).toFixed(2)).padStart(w, "0")}°${v >= 0 ? pos : neg}`;
  const latLonText = (lat, lon) => `${dms(lat, "N", "S", 5)} ${dms(((lon + 540) % 360) - 180, "E", "W", 6)}`;
  const camRead = document.getElementById("camRead"), cursorRead = document.getElementById("cursorRead");
  let camQueued = false;
  function showCamera() {
    camQueued = false;
    if (!camRead) return;
    const p = world.pointOfView();
    camRead.textContent = `CAM ${latLonText(p.lat, p.lng)}  ALT ${Math.round(p.altitude * 6371).toLocaleString("en-US")} KM`;
  }
  world.onZoom(() => {
    if (!moving) applyZoomScale();
    scaleShips();
    queueDeclutter();
    if (!camQueued) { camQueued = true; requestAnimationFrame(showCamera); }
  });
  requestAnimationFrame(showCamera);

  // Lines, dots and rings keep their identity from one render to the next (same key, same object),
  // so ones already drawn don't rise from the ground again and rings don't restart; new ones still
  // rise in.
  const stableSets = { arcs: {}, dots: {}, rings: {} };
  Object.values(stableSets).forEach((st) => { st.prev = new Map(); st.next = new Map(); });
  function stable(kind, key, obj) {
    const st = stableSets[kind];
    if (st.next.has(key)) return obj;  // the same key twice in one render: a new object
    const old = st.prev.get(key);
    if (old) {
      if ("seed" in old) obj.seed = old.seed;
      if ("period" in old) obj.period = old.period;
      Object.assign(old, obj);
    }
    st.next.set(key, old || obj);
    return old || obj;
  }
  const keyed = (obj, key) => (key ? stable("arcs", key, obj) : obj);
  const newFrame = () => Object.values(stableSets).forEach((st) => { st.prev = st.next; st.next = new Map(); });
  // Short-lived extras drawn on top of what render() builds: arrival and impact rings, the ring
  // under a hovered feed item, and the dashes that run a wave's launch lines once.
  let baseRings = [], baseArcs = [];
  const extraRings = new Set(), extraArcs = new Set();
  const pushRings = () => world.ringsData(extraRings.size ? [...baseRings, ...extraRings] : baseRings);
  const pushArcs = () => world.arcsData(extraArcs.size ? [...baseArcs, ...extraArcs] : baseArcs);
  // One ring that spreads once from a spot (a new event landing, a launch line reaching its target).
  function flashRing(lat, lon, rgb, max = 4.5, ms = 1800) {
    if (reduceMotion) return;
    const r = { lat, lon, rgb, alpha: 0.95, max, speed: max / (ms / 1000), period: 0, once: true };
    extraRings.add(r);
    pushRings();
    setTimeout(() => { extraRings.delete(r); pushRings(); }, ms + 200);
  }

  // ------------------------------------------------------------------ HTML markers
  // Each marker is an outer anchor (positioned by the globe) holding an inner button that can be
  // nudged sideways when markers overlap, with a thin line back to the true location.
  world
    .htmlLat("lat").htmlLng("lon")
    .htmlAltitude((d) => d.hAlt || 0.012)
    .htmlElement((d) => d.el)
    .htmlElementVisibilityModifier((el, visible) => {
      // called for every marker whenever the camera moves: touch the page only when it changes
      if (el._vis === visible) return;
      el._vis = visible;
      el.style.opacity = visible ? "1" : "0";
      el.style.pointerEvents = visible ? "auto" : "none";
      el.dataset.visible = visible ? "1" : "0";
    });
  const elCache = new Map();
  function markerEl(key) {
    let el = elCache.get(key);
    if (!el) {
      el = document.createElement("div");
      el.className = "mk";
      el.innerHTML = '<button type="button" class="mk-in"></button>';
      el.firstChild.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      elCache.set(key, el);
    }
    return el;
  }

  // The bigger an incident's reported numbers (killed, injured, drones or missiles launched), the
  // bigger its marker, on top of the size its severity gives: +4px at 10, +8px at 100, +12px at 1,000.
  const SIZE_PX = { sm: 20, md: 24, lg: 31 };
  const magnitude = (e) => (e.killed || 0) + 0.5 * (e.injured || 0) + 0.25 * (e.launched || 0);
  const markerPx = (e, size) => Math.min(PHONE ? 40 : 46, SIZE_PX[size] + 4 * Math.log10(1 + magnitude(e)));

  // Marker classes set by the layout (declutter), kept when a render rewrites the others.
  const layoutClasses = (el) => ["spread", "cluster-lead", "clustered", "label-off"].filter((c) => el.classList.contains(c)).map((c) => ` ${c}`).join("");
  // The same data object for a marker from one render to the next: the globe library binds its
  // marker to that object, so a new object each render made it take every marker off the page and
  // put it back (restarting their animations) on every filter change.
  const markerData = new Map();
  const markerDatum = (key, fields) => {
    const d = markerData.get(key) || {};
    markerData.set(key, Object.assign(d, fields));
    return d;
  };
  const setHtml = (el, html) => { if (el._html !== html) { el._html = html; el.firstChild.innerHTML = html; } };

  function eventMarker(e, labelIt, animate) {
    const [cat, icon, fx] = catOf(e);
    const el = markerEl(`ev:${e.id}`);
    const live = animate && !reduceMotion && !e.possibly_old;
    const size = e.alert ? "md" : e.severity >= 3 ? "lg" : e.severity === 2 ? "md" : "sm";
    const px = markerPx(e, size);
    el.style.setProperty("--s", `${px.toFixed(1)}px`);
    el.className = `mk cat-${cat} conf-${STATUS[e.status].conf} size-${size}${live && fx ? ` fx-${fx}` : ""}${e.id === (S.selectedId || S.boxId) ? " is-selected" : ""}${e.id === hotId ? " is-hot" : ""}${layoutClasses(el)}`;
    el.style.setProperty("--fade", String(S.film ? 1 : fade(e)));
    const label = labelIt ? (e.alert ? alertsText(e) : e.wave ? (e.launched ? `${e.launched} launched` : `${e.targets.length} places hit`) : e.place || "") : "";
    const btn = el.firstChild;
    // the count bubble's number (set by declutter) is kept unless the marker itself changed
    setHtml(el, `${svgIcon(icon)}${label ? `<span class="mk-label">${esc(label)}</span>` : ""}<span class="mk-count" aria-hidden="true"></span>`);
    btn.setAttribute("aria-label", `${typeLabel(e)}, ${metaLine(e)}. ${STATUS[e.status].label}.`);
    const open = () => {
      if (el.classList.contains("cluster-lead")) zoomTo(e.lat, e.lon, 0.35); // a count bubble zooms in to show its events
      else select(e.id, true);
    };
    // pointing at a marker slides a card open beside it (a count bubble's lists every event it holds)
    // and lights its row in the feed
    const peek = () => {
      const members = el.classList.contains("cluster-lead") && el._members;
      if (members) showFly(el, tipCluster(members, e), true);
      else showFly(el, tipEvent(e, true), placesOf(e).length > 1, open);
      if (!members) prefetchReports(e.id);
    };
    btn.onclick = (ev) => {
      ev.stopPropagation();
      if (!canHover() && !(flyFor === el && !fly.hidden)) { peek(); return; }  // first tap on a phone: the card
      closeFly();
      open();
    };
    btn.onmouseenter = () => { if (!canHover()) return; peek(); hotRow(e.id); };
    btn.onmouseleave = () => { if (!canHover()) return; hideFly(); hotRow(null); };
    // s and lw (the icon's size, the label's rough width) keep labels and city names apart (declutter)
    return markerDatum(`ev:${e.id}`, { key: `ev:${e.id}`, ev: e, el, lat: e.lat, lon: e.lon, hAlt: 0.014, isEvent: true, s: px, lw: label ? label.length * 6 + 14 : 0,
      prio: e.severity * 10 + (isNew(e) ? 5 : 0) + Math.log10(1 + magnitude(e)) + (e._t / 1e13) });
  }

  function carrierMarker(c) {
    const el = markerEl(`cvn:${c.hull}`);
    const tone = c.at_home ? "port" : c.status === "departed" || c.status === "underway" ? "underway" : "deployed";
    el.className = `mk mk-cvn cvn-${tone}${c.hull === S.selectedHull ? " is-selected" : ""}${layoutClasses(el)}`;
    const btn = el.firstChild;
    // with the 3D ships (setupShips) the marker is the name under the ship; without, an icon and the name
    if (ships.ready !== el.classList.contains("ship3d")) el.classList.toggle("ship3d", ships.ready);
    setHtml(el, `${ships.ready ? "" : svgIcon("carrier")}<span class="mk-label">${esc(c.short || c.hull)}</span>`);
    btn.setAttribute("aria-label", `${c.name}, ${carrierStatus(c)}${c.place ? ", " + c.place : ""}`);
    const open = () => selectCarrier(c.hull, true);
    btn.onclick = (ev) => {
      ev.stopPropagation();
      if (!canHover() && !(flyFor === el && !fly.hidden)) { showFly(el, tipCarrier(c, true), false, open); return; }
      closeFly();
      open();
    };
    btn.onmouseenter = () => { if (canHover()) showFly(el, tipCarrier(c)); };
    btn.onmouseleave = () => { if (canHover()) hideFly(); };
    c.el = el; c.key = `cvn:${c.hull}`; c.hAlt = 0.012; c.prio = 1;
    c.cw = (ships.ready ? 14 : 35) + (c.short || c.hull).length * 6.3;  // the chip's rough width, its name inside (declutter)
    if (ships.ready) {
      c.ext = shipExtent(c);
      const gap = `${Math.round(c.ext.hy + 3 + c.ext.stack * 19)}px`;
      if (el.style.getPropertyValue("--ship-gap") !== gap) el.style.setProperty("--ship-gap", gap);
    }
    return c;
  }

  // ------------------------------------------------------------------ carriers in 3D
  // The owner, 2026-10-17: "make US aircraft carriers 3d". Each carrier at sea is a small model (hull,
  // flight deck with its angled landing area, island on the starboard side) standing on the globe at
  // its last reported position, lit by the scene, its name underneath. It keeps one size on screen
  // whatever the zoom, like the other symbols, so it is a symbol, not to scale. Its bow points to the
  // destination the reporting names, else along its last reported move, else north: never a
  // measured heading. Built from the globe library's own classes (it doesn't export them); if they
  // can't be found, carriers stay icons. Clicking the ship opens the carrier, as its name does.
  const ships = { ready: false, failed: false, geom: null, mat: null, Mesh: null, byHull: new Map() };
  // the ship's length on screen: tiny, about one dash of a launch or carrier line at the opening view (the owner,
  // 2026-10-18: "keep the aircraft carriers tiny like roughly length of missile flight path (one bar)")
  const SHIP_PX = PHONE ? 12 : 14;
  function shipModel(Geometry, Attr) {
    // in the model's own frame: x to starboard, y to the bow, z up; length 1
    const pos = [], nrm = [], col = [];
    const rgb = (h) => hexRgb(h).map((v) => (v / 255) ** 2.2);  // vertex colours are in linear light
    const tri = (a, b, c, n, color) => { for (const p of [a, b, c]) { pos.push(...p); nrm.push(...n); col.push(...color); } };
    const prism = (poly, z0, z1, top, side) => {  // a convex outline, counter-clockwise seen from above
      for (let i = 1; i + 1 < poly.length; i++) tri([...poly[0], z1], [...poly[i], z1], [...poly[i + 1], z1], [0, 0, 1], top);
      poly.forEach(([ax, ay], i) => {
        const [bx, by] = poly[(i + 1) % poly.length], len = Math.hypot(bx - ax, by - ay) || 1, n = [(by - ay) / len, -(bx - ax) / len, 0];
        tri([ax, ay, z0], [bx, by, z0], [bx, by, z1], n, side);
        tri([ax, ay, z0], [bx, by, z1], [ax, ay, z1], n, side);
      });
    };
    prism([[-0.075, -0.5], [0.075, -0.5], [0.09, -0.3], [0.09, 0.25], [0.05, 0.45], [0, 0.5], [-0.05, 0.45], [-0.09, 0.25], [-0.09, -0.3]],
      0, 0.07, rgb("#4b5562"), rgb("#3c4652"));                                                     // hull
    prism([[-0.09, -0.48], [0.1, -0.48], [0.11, 0.3], [0.07, 0.47], [-0.04, 0.47], [-0.13, 0.05], [-0.13, -0.22]],
      0.07, 0.085, rgb("#b7c1cc"), rgb("#6d7884"));                                                 // flight deck
    const [x0, y0, x1, y1, w] = [-0.02, -0.46, -0.1, 0.1, 0.007], len = Math.hypot(x1 - x0, y1 - y0);
    const [ox, oy] = [((y1 - y0) / len) * w, (-(x1 - x0) / len) * w];
    prism([[x0 - ox, y0 - oy], [x0 + ox, y0 + oy], [x1 + ox, y1 + oy], [x1 - ox, y1 - oy]], 0.085, 0.087, rgb("#dfe5ec"), rgb("#dfe5ec"));  // landing line
    prism([[0.065, -0.1], [0.1, -0.1], [0.1, 0.06], [0.065, 0.06]], 0.085, 0.15, rgb("#f2f5f8"), rgb("#c4cdd6"));   // island
    prism([[0.075, -0.03], [0.09, -0.03], [0.09, -0.01], [0.075, -0.01]], 0.15, 0.2, rgb("#f2f5f8"), rgb("#c4cdd6")); // mast
    const geom = new Geometry();
    geom.setAttribute("position", new Attr(new Float32Array(pos), 3));
    geom.setAttribute("normal", new Attr(new Float32Array(nrm), 3));
    geom.setAttribute("color", new Attr(new Float32Array(col), 3));
    return geom;
  }
  function setupShips() {
    if (ships.ready || ships.failed) return ships.ready;
    let globeMesh = null;
    world.scene().traverse((o) => {
      if (!globeMesh && o.isMesh && o.parent && o.parent.__globeObjType === "globe" && o.geometry && o.geometry.getAttribute && o.geometry.getAttribute("position")) globeMesh = o;
    });
    if (!globeMesh) return false;  // the library hasn't built its scene yet: next render
    try {
      const Geometry = Object.getPrototypeOf(globeMesh.geometry.constructor), Attr = globeMesh.geometry.getAttribute("position").constructor;
      ships.geom = shipModel(Geometry, Attr);
      // solid, not see-through: drawn before the lines, whose invisible hover twins would otherwise hide it
      ships.mat = new mat.constructor({ vertexColors: true, shininess: 40 });
      ships.Mesh = globeMesh.constructor;
      world
        .objectLat((c) => c.lat).objectLng((c) => c.lon).objectAltitude(0.004).objectFacesSurface(true)  // above the track lines
        .objectRotation((c) => ({ z: -shipBearing(c) }))
        .objectThreeObject((c) => {
          const m = new ships.Mesh(ships.geom, ships.mat);
          m.userData.c = c;
          placeShip(m, shipLength());  // sized as it is made; scaleShips keeps it so as the camera moves
          ships.byHull.set(c.hull, m);
          return m;
        })
        .onObjectClick((c) => selectCarrier(c.hull, true))
        .onObjectHover((c) => { globeEl.style.cursor = c ? "pointer" : ""; });
      ships.ready = true;
    } catch (err) {
      console.error(err);
      ships.failed = true;
    }
    return ships.ready;
  }
  // degrees clockwise from north: to the reported destination, else along the last reported move;
  // carriers reported at one spot stand side by side, bows north (formation)
  function shipBearing(c) {
    if (c._side != null) return 0;
    const to = c.heading_to && isFinite(c.heading_to.lat) ? c.heading_to : null;
    const [a, b] = to ? [{ lat: c._lat ?? c.lat, lon: c._lon ?? c.lon }, to] : c.prev ? [c.prev, { lat: c._lat ?? c.lat, lon: c._lon ?? c.lon }] : [];
    if (!a || km(a.lat, a.lon, b.lat, b.lon) < 50) return 0;
    const f1 = toRad(a.lat), f2 = toRad(b.lat), dl = toRad(b.lon - a.lon);
    return (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) * 180) / Math.PI;
  }
  // Several carriers reported at the same spot (USNI often places two in one sea: "Eastern Pacific",
  // "Arabian Sea") would be drawn through one another: they stand side by side, bows north, a ship's
  // width apart, with their names stacked underneath. A symbol's spacing, not their positions.
  const SHIP_SEP = 0.34;  // in ship lengths
  function formation(list) {
    const at = new Map();
    for (const c of list) {
      const k = `${(c._lat ?? c.lat).toFixed(2)},${(c._lon ?? c.lon).toFixed(2)}`;
      (at.get(k) || at.set(k, []).get(k)).push(c);
    }
    for (const group of at.values()) group.forEach((c, i) => {
      c._side = group.length > 1 ? i - (group.length - 1) / 2 : null;
      c._stack = group.length > 1 ? i : 0;
    });
  }
  function placeShip(m, L) {
    m.scale.setScalar(L);
    m.position.set((m.userData.c && m.userData.c._side ? m.userData.c._side : 0) * SHIP_SEP * L, 0, 0);
  }
  // the ship's half-size and offset on screen (north up), for the layout: its name goes below it
  function shipExtent(c) {
    const b = toRad(shipBearing(c)), L = SHIP_PX / 2, W = SHIP_PX * 0.13;
    return { hx: Math.abs(Math.sin(b)) * L + Math.abs(Math.cos(b)) * W, hy: Math.abs(Math.cos(b)) * L + Math.abs(Math.sin(b)) * W,
      dx: (c._side || 0) * SHIP_SEP * SHIP_PX, stack: c._stack || 0 };
  }
  // one size on screen: the model's length in globe units for the camera's height
  function shipLength() {
    const H = globeEl.clientHeight || window.innerHeight;
    return (SHIP_PX * 2 * world.pointOfView().altitude * world.getGlobeRadius() * Math.tan(toRad(world.camera().fov / 2))) / H;
  }
  function scaleShips() {
    if (!ships.ready) return;
    const L = shipLength();
    for (const m of ships.byHull.values()) if (Math.abs(m.scale.x - L) > L * 0.01) placeShip(m, L);
  }
  function pushShips(list) {
    if (!setupShips()) return;
    formation(list);
    const L = shipLength();
    for (const c of list) { const m = ships.byHull.get(c.hull); if (m) { m.userData.c = c; placeShip(m, L); } }
    world.objectsData(list);
    // dimmed like the carrier names when a region is in focus and nothing is selected (darker, still solid)
    ships.mat.color.setScalar(document.body.classList.contains("region-focused") && !focused() ? 0.4 : 1);
    requestAnimationFrame(scaleShips);  // once the library has made the new ships
  }

  // Simple tooltip for HTML markers (3D layers use globe.gl's own).
  const tipBox = document.createElement("div");
  tipBox.className = "html-tip";
  tipBox.hidden = true;
  document.body.appendChild(tipBox);
  const setTip = (html) => { if (tipBox._html !== html || tipBox.hidden) { tipBox.innerHTML = html; tipBox._html = html; } tipBox.hidden = false; };
  function hideTip() { tipBox.hidden = true; }

  // Pointing at a marker (desktop) slides a card open from its side, toward the open map (away
  // from the list). Moving to a neighbouring marker glides the open card over instead of opening a
  // new one. A count bubble's card lists every event it holds, and an alert group's or attack
  // wave's the places it names; those cards can be pointed at (a place rings on the globe) and
  // clicked, so they stay open while the pointer crosses into them.
  const fly = document.createElement("div");
  fly.className = "mk-fly";
  fly.hidden = true;
  document.body.appendChild(fly);
  let flyFor = null, flyTimer = 0, flyRing = null;
  // `act` opens what the card shows: on phones a tap on the card does that
  function showFly(el, html, live = false, act = null) {
    clearTimeout(flyTimer);
    hideTip();
    const over = !fly.hidden && flyFor && flyFor !== el;
    flyFor = el;
    fly._act = act;
    if (fly._html !== html) { fly.innerHTML = `<span class="fly-tail" aria-hidden="true"></span>${html}`; fly._html = html; fly.scrollTop = 0; }
    const touch = !canHover();
    fly.classList.toggle("is-live", live || touch);
    fly.classList.toggle("on-touch", touch);
    if (!over) fly.classList.remove("glide", "open");
    fly.hidden = false;
    const r = el.firstChild.getBoundingClientRect();
    const w = fly.offsetWidth, h = fly.offsetHeight;
    if (touch) {
      // a phone: above the marker if there is room under the header, else below it, and never
      // under the list sheet; no side tail
      const top = ($(".brand") || document.body).getBoundingClientRect().bottom + 8;
      const sheet = isMobile() ? $("#feed").getBoundingClientRect().top - 8 : window.innerHeight - 8;
      let y = r.top - h - 12;
      if (y < top) y = r.bottom + 12;
      y = clamp(y, top, Math.max(top, sheet - h));
      fly.classList.remove("to-left");
      fly.style.left = `${clamp(r.left + r.width / 2 - w / 2, 12, Math.max(12, window.innerWidth - w - 12))}px`;
      fly.style.top = `${y}px`;
      if (over) fly.classList.add("glide");
      else { void fly.offsetWidth; fly.classList.add("open"); }
      return;
    }
    const list = $("#feed").getBoundingClientRect();
    const edge = list.width && list.left > r.right ? list.left : window.innerWidth;
    const right = r.right + 12 + w <= edge - 8 || r.left - 12 - w < 8;
    const cy = r.top + r.height / 2;
    const y = clamp(cy - 26, 8, Math.max(8, window.innerHeight - h - 8));
    fly.classList.toggle("to-left", !right);
    fly.style.left = `${right ? r.right + 12 : r.left - 12 - w}px`;
    fly.style.top = `${y}px`;
    fly.style.setProperty("--tail", `${clamp(cy - y, 14, h - 14)}px`);
    if (over) fly.classList.add("glide");
    else { void fly.offsetWidth; fly.classList.add("open"); }
  }
  function placeRing(t) {
    if (flyRing) { extraRings.delete(flyRing); flyRing = null; }
    if (t && !reduceMotion) { flyRing = { lat: t.lat, lon: t.lon, rgb: ACCENT, alpha: 0.85, max: 2.4, speed: 2.6, period: 1000 }; extraRings.add(flyRing); }
    pushRings();
  }
  function closeFly() {
    clearTimeout(flyTimer);
    if (fly.hidden) return;
    fly.hidden = true;
    fly.classList.remove("glide", "open");
    flyFor = null;
    if (flyRing) placeRing(null);
    if (fly.classList.contains("is-live")) hotEvent(null);
  }
  // a short wait, so the pointer can reach a list card, or the next marker can take the card over
  function hideFly() { clearTimeout(flyTimer); flyTimer = setTimeout(closeFly, fly.classList.contains("is-live") ? 350 : 90); }
  // a phone: touching anything but the card or a marker puts the card away
  window.addEventListener("pointerdown", (ev) => {
    if (!fly.hidden && !canHover() && !fly.contains(ev.target) && !(ev.target.closest && ev.target.closest(".mk"))) closeFly();
  }, { capture: true, passive: true });
  fly.addEventListener("mouseenter", () => { if (fly.classList.contains("is-live")) clearTimeout(flyTimer); });
  fly.addEventListener("mouseleave", () => { placeRing(null); hideFly(); hotRow(null); });
  fly.addEventListener("mouseover", (ev) => {
    const row = ev.target.closest("[data-id], [data-place]");
    if (!row || row._lit) return;
    fly.querySelectorAll(".is-lit").forEach((x) => { x.classList.remove("is-lit"); x._lit = false; });
    row.classList.add("is-lit");
    row._lit = true;
    // the list beside the map follows: the event pointed at, or for a place of an alert group or
    // attack wave, the group (or, with its details open, that place in its locations)
    if (row.dataset.id) { hotEvent(row.dataset.id); hotRow(row.dataset.id); }
    else { const [lat, lon] = row.dataset.place.split(",").map(Number); placeRing({ lat, lon }); hotRow(row.dataset.open, row.dataset.place); }
  });
  fly.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-id], [data-zoom], [data-open]");
    if (!b) {
      // a phone: the card itself opens what it shows
      if (fly._act && fly.classList.contains("on-touch")) { const act = fly._act; closeFly(); act(); }
      return;
    }
    const id = b.dataset.id || b.dataset.open;
    if (b.dataset.zoom) { const [lat, lon] = b.dataset.zoom.split(",").map(Number); zoomTo(lat, lon, 0.35); }
    closeFly();
    if (id) select(id, true);
  });

  // Map and feed answer each other (desktop): pointing at an event in the feed lights its marker
  // and rings its spot on the globe; pointing at a marker lights its row, scrolled into view if the
  // pointer stays a moment.
  let hotId = null, hotMarker = null, hotRing = null, hotRowEl = null, hotScroll = 0;
  function hotEvent(id) {
    hotId = id || null;
    prefetchReports(hotId);
    if (hotMarker) { hotMarker.classList.remove("is-hot"); hotMarker = null; }
    if (hotRing) { extraRings.delete(hotRing); hotRing = null; }
    const e = id && S.data && S.data.events.find((x) => x.id === id);
    if (e) {
      hotMarker = elCache.get(`ev:${id}`) || null;
      // folded into a count bubble: light the bubble
      if (hotMarker && hotMarker.classList.contains("clustered")) {
        hotMarker = [...elCache.values()].find((el) => el.classList.contains("cluster-lead") && (el._members || []).includes(e)) || null;
      }
      if (hotMarker) hotMarker.classList.add("is-hot");
      if (!reduceMotion) { hotRing = { lat: e.lat, lon: e.lon, rgb: ACCENT, alpha: 0.85, max: 3, speed: 3.2, period: 1100 }; extraRings.add(hotRing); }
    }
    pushRings();
  }
  function hotRow(id, place = null) {
    clearTimeout(hotScroll);
    if (hotRowEl) { hotRowEl.classList.remove("is-hot"); hotRowEl = null; }
    if (!id || isMobile()) return;
    if (!$("#detail").hidden) {
      // details open: the matching row in them (a place in this event's locations, or a listed event)
      hotRowEl = (place && S.selectedId === id && $("#detail").querySelector(`.target[data-goto="${CSS.escape(place)}"]`))
        || $("#detail").querySelector(`.target[data-event="${CSS.escape(id)}"]`);
    } else {
      hotRowEl = document.querySelector(`#feedList .item[data-id="${CSS.escape(id)}"]`);
    }
    if (!hotRowEl) return;
    hotRowEl.classList.add("is-hot");
    const row = hotRowEl;
    hotScroll = setTimeout(() => row.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" }), 350);
  }

  // ------------------------------------------------------------------ declutter
  // Markers that land within ~20 px of each other fan out in a ring around the spot.
  // Rotation emits the same camera events as dragging. Bound layout work for both,
  // including programmatic flights; CSS marker positions still follow every rendered frame.
  let declutterQueued = false, lastDeclutter = 0;
  const declutterInterval = () => controls.autoRotate ? (PHONE ? 250 : 200) : moving ? (PHONE ? 180 : 60) : 100;
  function queueDeclutter() {
    if (declutterQueued) return;
    declutterQueued = true;
    const wait = Math.max(0, lastDeclutter + declutterInterval() - performance.now());
    const run = () => requestAnimationFrame(() => { declutterQueued = false; lastDeclutter = performance.now(); declutter(); });
    if (wait) setTimeout(run, wait); else run();
  }
  function setOffset(d, dx, dy) {
    const spread = Math.abs(dx) + Math.abs(dy) > 0.5;
    if (d._dx === Math.round(dx) && d._dy === Math.round(dy)) return;
    d._dx = Math.round(dx); d._dy = Math.round(dy);
    const el = d.el;
    el.style.setProperty("--dx", `${d._dx}px`);
    el.style.setProperty("--dy", `${d._dy}px`);
    el.style.setProperty("--len", `${Math.hypot(dx, dy).toFixed(1)}px`);
    el.style.setProperty("--ang", `${Math.atan2(dy, dx)}rad`);
    el.classList.toggle("spread", spread);
  }
  function setCluster(d, count) {
    const el = d.el;
    const lead = count > 0;
    if (el.classList.contains("cluster-lead") !== lead) el.classList.toggle("cluster-lead", lead);
    if (lead) {
      const c = el.querySelector(".mk-count");
      if (c && c.textContent !== String(count)) c.textContent = String(count);
      const title = `${count} events here. Click to zoom in.`;
      if (el.firstChild.title !== title) el.firstChild.title = title;
    } else if (el.firstChild.title) el.firstChild.title = "";
  }
  // Which city names to show: a focused region names its own major cities; Worldwide and a focused
  // country name the cities, from every region's list, in the countries where the shown events happened
  // (the owner, 2026-10-15), so a busy country is named without choosing its region.
  let cityCountry = null;  // city name -> [city, its country], looked up once the land shapes are in
  function citiesFor(mapEvents) {
    const region = selectedRegion();
    if (region && !S.country) return CITIES[region.id] || [];
    if ((S.region !== "world" && !S.country) || !landShapes.length) return [];
    if (!cityCountry) {
      cityCountry = new Map();
      for (const list of Object.values(CITIES)) for (const c of list) if (!cityCountry.has(c[0])) cityCountry.set(c[0], [c, countryAt(c[1], c[2])]);
    }
    const busy = new Set(mapEvents.map((e) => e.country).filter(Boolean));
    return [...cityCountry.values()].filter(([, iso]) => iso && busy.has(iso)).map(([c]) => c);
  }
  // A city name on the globe: a small dot (square for a capital) and its name, never clickable.
  function cityMarker([name, lat, lon, capital]) {
    const key = `city:${name}`;
    let d = markerData.get(key);
    if (!d) {
      const el = document.createElement("div");
      el.className = `mk-city${capital ? " is-capital" : ""}`;
      el.setAttribute("aria-hidden", "true");
      el.innerHTML = `<i></i><span>${esc(name)}</span>`;
      d = markerDatum(key, { key, el, lat, lon, hAlt: 0.004, city: true, capital: !!capital, w: name.length * (capital ? 6.6 : 6) + 8 });
    }
    return d;
  }

  function setHidden(d, hidden) { if (d.el.classList.contains("clustered") !== hidden) d.el.classList.toggle("clustered", hidden); }

  // Whole-globe view: 3+ events on one spot become the most important one's icon with a count.
  // Closer in (or for 2 events): they fan out around the spot instead.
  let clusterMode = false;
  const CLUSTER_ON = 0.55, CLUSTER_OFF = 0.45;
  function declutter() {
    if (!S.html.length) return;
    const pov = world.pointOfView();
    const horizon = (Math.acos(1 / (1 + pov.altitude)) * 180) / Math.PI - 1;
    const R = isMobile() ? 30 : 27; // about one marker width
    // Count bubbles appear above 0.55 and go away below 0.45, so a pinch near the line doesn't flicker.
    clusterMode = clusterMode ? pov.altitude > CLUSTER_OFF : pov.altitude > CLUSTER_ON;
    // Behind the globe: as the globe library decided when it hid the marker (el._vis), else by the
    // estimate. The estimate alone stops a degree short of the edge, where markers still show: a
    // pile of Washington events there covered "U.S.S. Truman" at Norfolk, never fanned out.
    const behind = (d) => (d.el._vis === undefined ? km(pov.lat, pov.lng, d.lat, d.lon) / 111.2 > horizon : !d.el._vis);
    const vis = [];
    for (const d of S.html) {
      if (!d.el || d.city) continue;
      if (behind(d)) { setOffset(d, 0, 0); if (d.isEvent) { setCluster(d, 0); setHidden(d, false); } continue; }
      const s = world.getScreenCoords(d.lat, d.lon, d.hAlt || 0.012);
      if (!s) continue;
      vis.push({ d, x: s.x, y: s.y });
    }
    vis.sort((a, b) => b.d.prio - a.d.prio);
    const group = (items, radius = R) => {
      const groups = [];
      for (const v of items) {
        const g = groups.find((gg) => Math.abs(gg.x - v.x) < radius && Math.abs(gg.y - v.y) < radius);
        if (g) g.m.push(v); else groups.push({ x: v.x, y: v.y, m: [v] });
      }
      return groups;
    };
    // Pass 1 (zoomed out only): 3+ events on one spot collapse into a count bubble.
    const hidden = new Set(), counts = new Map();
    if (clusterMode) {
      // the selected event always stays visible
      for (const g of group(vis.filter((v) => v.d.isEvent && v.d.key !== `ev:${S.selectedId}` && v.d.key !== `ev:${S.boxId}`), R * 1.6)) {
        if (g.m.length < 3) continue;
        g.m.forEach((v, i) => { if (i === 0) { counts.set(v.d, g.m.length); v.d.el._members = g.m.map((x) => x.d.ev); } else hidden.add(v); });
      }
    }
    vis.forEach((v) => { if (v.d.isEvent) { setCluster(v.d, counts.get(v.d) || 0); setHidden(v.d, hidden.has(v)); } });
    // Pass 2: everything still showing (events, count bubbles, carriers) fans out where it overlaps;
    // a 3D ship stays where it is (only its name gives way, below)
    for (const g of group(vis.filter((v) => !hidden.has(v) && !(v.d.cw && v.d.ext)))) {
      const n = g.m.length;
      g.m.forEach((v, i) => {
        if (n === 1) { setOffset(v.d, 0, 0); return; }
        let r, a;
        if (n <= 8) { r = 18 + 3.2 * n; a = -Math.PI / 2 + (i * 2 * Math.PI) / n; }
        else { r = 16 + 10 * Math.sqrt(i + 1); a = i * 2.39996; }
        setOffset(v.d, g.x - v.x + Math.cos(a) * r, g.y - v.y + Math.sin(a) * r);
      });
    }
    hidden.forEach((v) => setOffset(v.d, 0, 0));
    // Name labels and city names stay clear of every symbol still showing, where the fan-out put it,
    // and of one another (a review the owner passed on, 2026-10-16: "Globe labels and carrier names
    // overlap"; "U.S.S. Washington" sat on Riyadh, markers on Khartoum and Mogadishu). An event's
    // label beside its icon gives way to symbols and to more important labels; a carrier's name (in
    // its chip, either side of the icon) gives way to those too, leaving the icon, unless the carrier
    // is selected. A city name, capitals first, goes right of its dot, else left of it, else is left off.
    const shown = vis.filter((v) => !hidden.has(v)).map((v) => ({ d: v.d, x: v.x + (v.d._dx || 0), y: v.y + (v.d._dy || 0) }));
    const taken = shown.map(({ d, x, y }) => {
      if (d.ext) return [x + d.ext.dx - d.ext.hx, y - d.ext.hy, x + d.ext.dx + d.ext.hx, y + d.ext.hy];  // a 3D ship
      const r = d.cw ? 13 : (d.s || 26) / 2;
      return [x - r, y - r, x + r, y + r];
    });
    const over = (b) => taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1]);
    for (const { d, x, y } of shown) {  // most important first; carriers come last
      if (!d.lw && !d.cw) continue;
      let boxes, keep = false;
      if (d.ext) {  // a 3D ship's name, below it
        const top = y + d.ext.hy + 3 + d.ext.stack * 19;
        boxes = [[x - d.cw / 2, top, x + d.cw / 2, top + 18]];
        keep = d.hull === S.selectedHull;
      } else if (d.cw) {
        boxes = [[x - d.cw / 2, y - 11, x - 13, y + 11], [x + 13, y - 11, x + d.cw / 2, y + 11]];
        keep = d.hull === S.selectedHull;
      } else {
        const r = (d.s || 26) / 2;
        boxes = [[x + r + 5, y - 9, x + r + 6 + d.lw, y + 9]];
      }
      const off = !keep && (!!(!d.cw && (d._dx || d._dy)) || counts.has(d) || boxes.some(over));
      if (!off) taken.push(...boxes);
      if (d.el._loff !== off) { d.el._loff = off; d.el.classList.toggle("label-off", off); }
    }
    const cityList = S.html.filter((d) => d.city).sort((a, b) => b.capital - a.capital);
    for (const d of cityList) {
      let side = 0;  // 1: right of the dot, -1: left of it, 0: left off
      if (!behind(d)) {
        const s = world.getScreenCoords(d.lat, d.lon, d.hAlt);
        if (s) {
          const right = [s.x - 3, s.y - 8, s.x + 6 + d.w, s.y + 8], left = [s.x - 6 - d.w, s.y - 8, s.x + 3, s.y + 8];
          const box = !over(right) ? right : !over(left) ? left : null;
          if (box) { taken.push(box); side = box === right ? 1 : -1; }
        }
      }
      if (d.el._off !== !side) { d.el._off = !side; d.el.classList.toggle("is-off", !side); }
      if (!!d.el._left !== (side === -1)) { d.el._left = side === -1; d.el.classList.toggle("is-left", side === -1); }
    }
  }

  // ------------------------------------------------------------------ tooltips
  // The places an alert group names, or an attack wave hit, latest first.
  const placesOf = (e) => ((e.alert || e.wave) && e.targets ? e.targets.filter((t) => t.lat != null && t.lon != null) : []);
  // a place's latest alert or report (older data has only its first, `time`); lists go newest first
  const latestOf = (t) => t.last || t.time || "";
  const byLatest = (list) => [...list].sort((a, b) => latestOf(b).localeCompare(latestOf(a)));
  function tipEvent(e, quick = false) {
    const extra = e.alert ? `<span>${alertsText(e)}</span>`
      : e.wave && e.targets && e.targets.length > 1 ? `<span>${e.targets.length} locations</span>` : "";
    const n = e.sources_count || (e.reports || []).length;
    const places = quick ? placesOf(e) : [];
    // the quick look breaks an alert group or wave out into the places it names
    const list = places.length > 1 ? `<div class="fly-sub">${e.alert ? "Places named" : "Places hit"}</div>
      <ul class="fly-rows">${byLatest(places).map((t, i) => `<li style="--i:${Math.min(i, 10)}"><button type="button" data-open="${esc(e.id)}" data-place="${t.lat},${t.lon}"><span><b>${esc(t.place)}</b>${t.reports > 1 ? ` ${t.reports} ${e.alert ? "alerts" : "reports"}` : ""}</span><time>${latestOf(t) ? esc(agoShort(Date.parse(latestOf(t)))) : ""}</time></button></li>`).join("")}</ul>` : "";
    return `<div class="tip"><div class="tip-meta">${eventIcon(e)}<b>${esc(typeLabel(e))}</b><span>${esc(metaLine(e))}</span></div>
      <div class="tip-sum">${esc(e.summary)}</div>
      <div class="tip-foot"><span class="conf-text conf-${STATUS[e.status].conf}">${esc(STATUS[e.status].label)}</span>${e.possibly_old ? "<span>Possibly an old story</span>" : ""}${extra}${quick && n ? `<span>${n} ${n === 1 ? "source" : "sources"}</span>` : ""}<span>${esc(ago(e._t))}</span>${hasFollowup(e) ? `<span>Updated ${esc(ago(e._tu))}</span>` : ""}</div>
      ${list}${quick ? `<div class="tip-hint">${canHover() ? "Click for details" : "Tap for details"}</div>` : ""}</div>`;
  }
  // A count bubble: every event it holds, most important first, each one a button that opens it.
  function tipCluster(evs, lead) {
    const recentFirst = evs.filter(Boolean).sort((a, b) => b._t - a._t);
    return `<div class="tip tip-list"><div class="tip-meta"><b>${evs.length} events here</b><button type="button" class="fly-zoom" data-zoom="${lead.lat},${lead.lon}">Zoom in</button></div>
      <ul class="fly-rows">${recentFirst.map((e, i) => `<li style="--i:${Math.min(i, 10)}"><button type="button" data-id="${esc(e.id)}">${eventIcon(e)}<span><b>${esc(typeLabel(e))}</b> ${esc(e.place || metaLine(e))}</span><time>${esc(agoShort(e._t))}</time></button></li>`).join("")}</ul></div>`;
  }
  function tipCarrier(c, quick = false) {
    return `<div class="tip"><div class="tip-meta">${iconBadge("carrier", "fleet")}<b>${esc(c.name)}</b><span>${esc(c.hull)}</span></div>
      <div class="tip-sum">${esc(carrierStatus(c))}${c.place ? `, ${esc(c.place)}` : ""}</div>
      <div class="tip-foot"><span>${c._asOf ? `As of ${esc(fmtDay(c._asOf))}` : "No position reports yet"}</span>${c.heading_to ? `<span>heading to ${esc(c.heading_to.place || "a stated destination")}</span>` : ""}</div>${quick ? '<div class="tip-hint">Tap for details</div>' : ""}</div>`;
  }
  function tipFlow(f) {
    return `<div class="tip"><div class="tip-meta">${flowBadge(f)}<b>${esc(flowFrom(f))} → ${esc(flowTo(f))}</b></div>
      <div class="tip-sum">${f.deliveries} ${f.deliveries === 1 ? "delivery" : "deliveries"} reported in 30 days${f.cargo.length ? `: ${esc(f.cargo.slice(0, 2).join(", "))}` : ""}</div>
      <div class="tip-foot"><span>${f.active ? "Active" : "Quiet"}</span><span>last ${esc(ago(f.last))}</span></div></div>`;
  }

  // Territorial control: pointing at held ground (tapping it on phones) names it ("Russian-occupied"),
  // with the source and its date. The shapes are painted into the globe's picture, so the point
  // under the pointer is tested against them here. Advances and infiltration outrank the areas
  // they lie in; among occupied layers, the first configured (held since 2014) wins.
  const CONTROL_RANK = { advance: 0, infiltration: 1, occupied: 2, claimed: 3 };
  const ctlBoxes = new WeakMap();
  function polyBox(poly) {
    let b = ctlBoxes.get(poly);
    if (!b) {
      b = [180, 90, -180, -90];
      for (const [x, y] of poly[0]) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
      ctlBoxes.set(poly, b);
    }
    return b;
  }
  function inPoly(poly, x, y) {
    let inside = false;  // even-odd over all rings, so holes count as outside
    for (const ring of poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function controlAt(lat, lng) {
    let best = null;
    controlLayers().forEach((L, i) => {
      const rank = (CONTROL_RANK[L.style] ?? 3) * 100 + i;
      if (best && best.rank <= rank) return;
      for (const poly of L.polygons) {
        const b = polyBox(poly);
        if (lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3] && inPoly(poly, lng, lat)) { best = { L, rank }; break; }
      }
    });
    return best && best.L;
  }
  // For the site's own areas: the nearest settlement the assessment rests on, and its evidence.
  function nearestPlace(L, lat, lng) {
    const places = (S.data && S.data.frontline && S.data.frontline.places) || [];
    const kx = 111.32 * Math.cos(lat * Math.PI / 180);
    let best = null, bestD = (L.area_km || 10) * 1.5;
    for (const p of places) {
      if (p.conflict !== L.conflict) continue;
      const d = Math.hypot((p.lon - lng) * kx, (p.lat - lat) * 110.57);
      if (d < bestD) { best = p; bestD = d; }
    }
    return best;
  }
  // The site's own front-line areas: just who controls the ground ("Russian-controlled").
  function tipArea(L) {
    return `<div class="tip"><div class="tip-meta"><b>${esc(L.label)}</b></div></div>`;
  }
  function tipControl(L, lat, lng) {
    if (L.assessment) return tipArea(L);
    const day = L.as_of ? new Date(L.as_of).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
    return `<div class="tip"><div class="tip-meta"><span class="control-swatch${L.style === "infiltration" ? " hatched" : L.style === "advance" ? " advance" : ""}" aria-hidden="true"></span><b>${esc(L.label)}</b></div>
      <div class="tip-foot"><span>${L.approx ? `Approximate: traced from the ${esc(L.source || "source")} map` : esc(L.source || "Source map")}${day ? `${L.approx ? " of" : ", as of"} ${esc(day)}` : ""}</span></div></div>`;
  }
  function showTipAt(x, y, html) {
    setTip(html);
    const w = tipBox.offsetWidth;
    tipBox.style.left = `${clamp(x - w / 2, 8, window.innerWidth - w - 8)}px`;
    tipBox.style.top = `${Math.max(8, y - tipBox.offsetHeight - 14)}px`;
  }
  const globeCanvas = world.renderer().domElement;
  let ctlTip = false, ctlQueued = null, ctlTimer = null, ctlDown = null;
  function controlUnder(x, y) {
    if (!controlLayers().length) return null;
    const r = globeCanvas.getBoundingClientRect();
    const at = world.toGlobeCoords(x - r.left, y - r.top);
    const L = at && controlAt(at.lat, at.lng);
    return L ? { L, lat: at.lat, lng: at.lng } : null;
  }
  function hideControlTip() { if (ctlTip) { ctlTip = false; hideTip(); } }
  let cursorQueued = null;
  globeCanvas.addEventListener("pointermove", (ev) => {
    if (ev.pointerType !== "mouse" || !cursorRead) return;
    if (!cursorQueued) requestAnimationFrame(() => {
      const r = globeCanvas.getBoundingClientRect(), at = world.toGlobeCoords(cursorQueued.x - r.left, cursorQueued.y - r.top);
      cursorRead.textContent = at ? `PTR ${latLonText(at.lat, at.lng)}` : "PTR OFF-GLOBE";
      cursorQueued = null;
    });
    cursorQueued = { x: ev.clientX, y: ev.clientY };
  });
  globeCanvas.addEventListener("pointerleave", () => { if (cursorRead) cursorRead.textContent = "PTR ——"; });
  globeCanvas.addEventListener("pointermove", (ev) => {
    if (ev.pointerType !== "mouse") return;
    const first = !ctlQueued;
    ctlQueued = ev;
    if (first) requestAnimationFrame(() => {
      const e = ctlQueued;
      ctlQueued = null;
      const hit = !moving && !e.buttons ? controlUnder(e.clientX, e.clientY) : null;
      if (hit) { showTipAt(e.clientX, e.clientY, tipControl(hit.L, hit.lat, hit.lng)); ctlTip = true; } else hideControlTip();
    });
  });
  globeCanvas.addEventListener("pointerleave", hideControlTip);
  // a tap (not a drag) on held ground shows its name for a few seconds
  globeCanvas.addEventListener("pointerdown", (ev) => { ctlDown = { x: ev.clientX, y: ev.clientY, t: performance.now() }; });
  globeCanvas.addEventListener("pointerup", (ev) => {
    const d = ctlDown;
    ctlDown = null;
    if (!d || Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 8 || performance.now() - d.t > 500) return;
    // a finger: a tap close to a supply route or carrier line opens it (the lines are thin to hit)
    const line = ev.pointerType !== "mouse" ? lineNear(ev.clientX, ev.clientY) : null;
    if (line) {
      lineTapAt = performance.now();
      hideControlTip();
      if (line.carrier) selectCarrier(line.carrier.hull, true); else selectFlow(line.flow.key);
      return;
    }
    // a click away from everything (empty space, or bare globe: onGlobeClick) ends the focus on an opened event
    if ((focused() || S.brief) && !world.toGlobeCoords(ev.clientX - globeCanvas.getBoundingClientRect().left, ev.clientY - globeCanvas.getBoundingClientRect().top)) closeDetail();
    if (ev.pointerType === "mouse") return;
    const hit = controlUnder(ev.clientX, ev.clientY);
    clearTimeout(ctlTimer);
    if (!hit) return hideControlTip();
    showTipAt(ev.clientX, ev.clientY, tipControl(hit.L, hit.lat, hit.lng));
    ctlTip = true;
    ctlTimer = setTimeout(hideControlTip, 3500);
  });

  // Supply routes and carrier lines are thin and float a little above the ground, so a finger
  // rarely lands on them: a tap within TAP_PX of one, on screen, counts as a tap on it. The curve
  // is the globe library's own: a cubic from each end on the ground through points a quarter and
  // three quarters along, raised to 1.5 times the line's height.
  const TAP_PX = 24;
  let lineTapAt = 0;
  function arcOnScreen(a, cam, R) {
    const lift = (a.alt == null ? 0 : a.alt) * 1.5;
    const s = { lat: a.sLat, lon: a.sLng }, e = { lat: a.eLat, lon: a.eLng };
    const m1 = slerp(s, e, 0.25), m2 = slerp(s, e, 0.75);
    const P = [world.getCoords(s.lat, s.lon, 0), world.getCoords(m1.lat, m1.lon, lift), world.getCoords(m2.lat, m2.lon, lift), world.getCoords(e.lat, e.lon, 0)];
    const out = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, u = 1 - t;
      const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      const x = k[0] * P[0].x + k[1] * P[1].x + k[2] * P[2].x + k[3] * P[3].x;
      const y = k[0] * P[0].y + k[1] * P[1].y + k[2] * P[2].y + k[3] * P[3].y;
      const z = k[0] * P[0].z + k[1] * P[1].z + k[2] * P[2].z + k[3] * P[3].z;
      if (x * cam.x + y * cam.y + z * cam.z < R * R) { out.push(null); continue; }  // behind the globe
      const g = world.toGeoCoords({ x, y, z });
      out.push(g ? world.getScreenCoords(g.lat, g.lng, g.altitude) : null);
    }
    return out;
  }
  function segDist(px, py, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
    const t = len ? clamp(((px - a.x) * dx + (py - a.y) * dy) / len, 0, 1) : 0;
    return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
  }
  function lineNear(x, y) {
    const r = globeCanvas.getBoundingClientRect();
    const px = x - r.left, py = y - r.top;
    const cam = world.camera().position, R = world.getGlobeRadius();
    let best = null, bestD = TAP_PX;
    for (const a of baseArcs) {
      if (!(a.flow || a.carrier) || a.kind === "hit" || a.kind === "routeShot") continue;
      const pts = arcOnScreen(a, cam, R);
      for (let i = 1; i < pts.length; i++) {
        if (!pts[i - 1] || !pts[i]) continue;
        const dd = segDist(px, py, pts[i - 1], pts[i]);
        if (dd < bestD) { bestD = dd; best = a; }
      }
    }
    return best;
  }

  function layout() {
    world.width(window.innerWidth).height(window.innerHeight);
    if (isMobile()) {
      const sheet = $("#feed").getBoundingClientRect();
      const strip = document.getElementById("tension");
      const top = (strip && !strip.hidden ? strip : $(".brand")).getBoundingClientRect().bottom;  // the needles sit under the header
      world.globeOffset([0, (top - (window.innerHeight - sheet.top)) / 2]);
    } else {
      const has = (c) => document.body.classList.contains(c);
      const left = has("show-layers") ? 320 : boxShown() ? (window.innerWidth < 1280 ? 352 : 400) : 0, right = has("show-list") ? listWidth() : 0;
      world.globeOffset([has("panels-hidden") ? 0 : (left - right) / 2, 0]);
    }
    queueDeclutter();
  }
  window.addEventListener("resize", () => {
    mobileNow = window.innerWidth < 1024;
    renderPulse();
    if (!isMobile()) $("#feed").style.height = "";
    else setSheet(S.sheet, true);
    layout();
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", () => {
      if (isMobile()) setSheet(S.sheet, true);
      layout();
    });
  }

  // ------------------------------------------------------------------ data
  // Live updates: every minute (and whenever the page comes back into view) a light request asks
  // whether events.json has changed, by its ETag or Last-Modified header; the file itself is
  // downloaded only when it has. Without those headers, the full file is fetched every REFRESH_MS.
  let dataStamp = null, lastFull = 0;
  const stampOf = (res) => res.headers.get("etag") || res.headers.get("last-modified");
  // A page left open while the site's code is updated would go on running the old code against
  // newer data (on 2026-10-04 that left every event without its reports). The data says which
  // version is live (`build`); when it differs from this page's own, the page reloads: at once if
  // it is in the background or untouched for two minutes, else when the note is clicked or it
  // next goes idle. Once per version: a cached copy of the page may still be served for a while.
  let lastInput = Date.now(), pendingBuild = "";
  ["pointerdown", "keydown", "wheel"].forEach((t) => window.addEventListener(t, () => { lastInput = Date.now(); }, { capture: true, passive: true }));
  function reloadFor(build) {
    try { sessionStorage.setItem("gsm_reload", build); } catch (_) { /* storage blocked */ }
    location.replace(`${location.pathname}?v=${encodeURIComponent(build)}${location.hash}`);  // a new address, past any cached copy
  }
  function checkBuild(data) {
    const live = data && data.build;
    if (DEMO || !OWN_BUILD || !live || live === OWN_BUILD) return;
    let tried = "";
    try { tried = sessionStorage.getItem("gsm_reload") || ""; } catch (_) { /* storage blocked */ }
    if (tried === live) return;
    pendingBuild = live;
    if (document.hidden || Date.now() - lastInput > 120e3) { reloadFor(live); return; }
    let note = document.getElementById("updateNote");
    if (!note) {
      note = document.createElement("div");
      note.id = "updateNote";
      note.className = "live-note update-note is-on";
      note.setAttribute("role", "status");
      note.innerHTML = 'The site was updated. <button class="linkish" type="button">Reload</button>';
      note.querySelector("button").addEventListener("click", () => reloadFor(pendingBuild));
      document.body.appendChild(note);
    }
  }
  const reloadIfIdle = () => { if (pendingBuild && (document.hidden || Date.now() - lastInput > 120e3)) reloadFor(pendingBuild); };

  async function checkForUpdate() {
    reloadIfIdle();
    if (DEMO || document.hidden) return;
    try {
      const res = await fetch(`data/events.json?t=${Date.now()}`, { method: "HEAD", cache: "no-store" });
      const stamp = res.ok ? stampOf(res) : null;
      if (stamp ? stamp !== dataStamp : Date.now() - lastFull >= REFRESH_MS) load();
    } catch (_) { /* offline for a moment: try again next time */ }
  }

  async function load() {
    const url = DEMO ? "data/demo-events.json" : `data/events.json?t=${Date.now()}`;
    let data;
    try {
      // the first load uses the download index.html already started (and may have previewed)
      const early = window.__events;
      window.__events = null;
      const got = early ? await early : { res: await fetch(url, { cache: "no-store" }) };
      const res = got.res;
      if (!res.ok) throw new Error(res.status === 404 ? "missing" : `HTTP ${res.status}`);
      dataStamp = stampOf(res);
      lastFull = Date.now();
      data = got.data || await res.json();
    } catch (err) {
      showLoadError(err);
      return;
    }
    // A share page also carries the published snapshot, so old links still have their sources.
    const wanted = S.selectedId || (S.firstLoad && INITIAL_EVENT_ID);
    if (!DEMO && wanted && !(data.events || []).some((e) => e.id === wanted)) {
      try {
        if (sharedSnapshot?.id !== wanted && /^[a-f0-9]{12}$/.test(wanted)) {
          const res = await fetch(new URL(`events/${wanted}/event.json`, APP_ROOT));
          sharedSnapshot = res.ok ? await res.json() : null;
        }
        if (sharedSnapshot?.id === wanted) data.events = [...(data.events || []), { ...sharedSnapshot, _archived: true }];
      } catch { /* a missing snapshot must not prevent the live dashboard from loading */ }
    }
    try { ingest(data); } catch (err) { fatal(err); }
  }

  // A short note when a live update brings new events (read out by screen readers, too).
  let announceTimer = 0;
  function announce(text) {
    let el = document.getElementById("liveNote");
    if (!el) {
      el = document.createElement("div");
      el.id = "liveNote";
      el.className = "live-note";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("is-on");
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => el.classList.remove("is-on"), 6000);
  }

  // ------------------------------------------------------------------ breaking alerts
  // A serious event (severity 2+) that arrives while the page is open (the owner's mockups,
  // 2026-10-11): a banner drops in at the top ("ALERT  Drone or missile attack · Riyadh"), corner
  // brackets close on its spot, a thin line draws out from it, and a card unfolds at the line's end,
  // once. Acknowledge, Full report, Escape, or ALERT_MS untouched puts it away; the next one waits its
  // turn (at most ALERT_MAX from one update). `?alert` in the address previews it on the newest
  // serious event. The headline is the event's kind and place only, never words a report didn't give.
  const ALERT_MS = 12000, ALERT_MAX = 3;
  const alertQ = [];
  let alertNow = null, alertN = 0;
  const alertTimers = [];
  const alertLater = (fn, ms) => alertTimers.push(setTimeout(fn, reduceMotion ? 0 : ms));
  const utcHm = (ms) => new Date(ms).toISOString().slice(11, 16);
  // An event of the same kind within ALERT_NEAR_KM of one alerted in the last ALERT_QUIET is not
  // alerted again: until the same-story check folds them, one incident can arrive as several events
  // (on 2026-10-12 one drone strike near Koya came as four), and each set off its own banner.
  const ALERT_QUIET = 6 * HOUR, ALERT_NEAR_KM = 60;
  const alerted = [];
  const alertedLike = (e) => alerted.some((a) => Date.now() - a.at < ALERT_QUIET && a.cat === catOf(e)[0]
    && km(a.lat, a.lon, e.lat, e.lon) <= ALERT_NEAR_KM);
  function queueAlerts(evs) {
    if (S.film) return;  // not over the Briefing; they are in the list after it
    const seen = new Set([...alertQ.map((e) => e.id), alertNow && alertNow.e.id]);
    const picked = [];
    evs.filter((e) => !seen.has(e.id)).sort((a, b) => b.severity - a.severity || b._t - a._t).forEach((e) => {
      if (picked.length >= ALERT_MAX || alertedLike(e) || picked.some((p) => catOf(p)[0] === catOf(e)[0] && km(p.lat, p.lon, e.lat, e.lon) <= ALERT_NEAR_KM)) return;
      picked.push(e);
    });
    picked.forEach((e) => { alertQ.push(e); alerted.push({ at: Date.now(), cat: catOf(e)[0], lat: e.lat, lon: e.lon }); });
    if (!alertNow) nextAlert();
  }
  function alertEls() {
    let banner = $("#alertBanner");
    if (!banner) {
      banner = document.createElement("div");
      banner.id = "alertBanner"; banner.className = "alert-banner"; banner.setAttribute("role", "alert");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "alertLine"; svg.setAttribute("class", "alert-line"); svg.setAttribute("aria-hidden", "true");
      svg.innerHTML = '<path class="al-brackets"/><path class="al-line"/><circle class="al-end" r="2.5"/>';
      const card = document.createElement("section");
      card.id = "alertCard"; card.className = "alert-card"; card.setAttribute("aria-label", "New alert");
      document.body.append(svg, banner, card);
      for (const el of [banner, card]) {
        el.addEventListener("click", (ev) => {
          const b = ev.target.closest("button");
          if (!b || !alertNow) return;
          const e = alertNow.e;
          if (b.dataset.open != null) { endAlert(); select(e.id, true); } else endAlert();
        });
        el.addEventListener("pointerenter", () => { if (alertNow) alertNow.held = true; });
        el.addEventListener("pointerleave", () => { if (alertNow) { alertNow.held = false; alertNow.until = Date.now() + 4000; } });
      }
    }
    return { banner, svg: $("#alertLine"), card: $("#alertCard") };
  }
  // where the event is on screen, or null when it is behind the globe or off the page
  function alertPoint(e) {
    const pov = world.pointOfView();
    const horizon = (Math.acos(1 / (1 + pov.altitude)) * 180) / Math.PI - 1;
    if (km(pov.lat, pov.lng, e.lat, e.lon) / 111.2 > horizon) return null;
    const s = world.getScreenCoords(e.lat, e.lon, 0.014), r = globeEl.getBoundingClientRect();
    const x = s.x + r.left, y = s.y + r.top;
    return x < 0 || y < 0 || x > innerWidth || y > innerHeight ? null : { x, y };
  }
  // the open stretch of map between the side panels
  function mapArea() {
    const box = (sel) => { const el = $(sel); if (!el || el.hidden || el.offsetParent === null) return null; const r = el.getBoundingClientRect(); return r.width ? r : null; };
    const f = !isMobile() && box("#filters"), feed = !isMobile() && box("#feed");
    return { left: f ? f.right + 14 : 12, right: feed ? feed.left - 14 : innerWidth - 12 };
  }
  function nextAlert() {
    const e = alertQ.shift();
    if (!e || !S.data) { alertNow = null; return; }
    if (!S.data.events.some((x) => x.id === e.id)) { nextAlert(); return; }
    const { banner, svg, card } = alertEls();
    alertNow = { e, n: ++alertN, held: false, until: 0, card: null };
    const more = alertQ.length ? `<span class="ab-more">${alertQ.length} more</span>` : "";
    banner.innerHTML = `<span class="ab-tag">Alert</span><span class="ab-head">${esc(typeLabel(e))}${e.place ? ` · ${esc(e.place)}` : ""}</span>${more}<time>${utcHm(e._t)} UTC</time><button type="button" data-ack>Acknowledge</button>`;
    const places = placesOf(e);
    const n = e.sources_count || (e.reports || []).length;
    const rows = [
      places.length > 1 ? ["Places", byLatest(places).slice(0, 3).map((t) => esc(t.place)).join(", ") + (places.length > 3 ? ` and ${places.length - 3} more` : "")]
        : ["Place", `${esc(e.place || "Location")} <span class="ac-ll">${esc(latLonText(e.lat, e.lon))}</span>`],
      e.attacker ? ["Attributed to", `${esc(countryName(e.attacker))}, as reported`] : null,
      ["Confidence", `<span class="conf-text conf-${STATUS[e.status].conf}">${esc(STATUS[e.status].label)}</span>${n ? ` · ${n} ${n === 1 ? "source" : "sources"}` : ""}`],
      e.possibly_old ? ["Note", "Possibly an old story"] : null,
    ].filter(Boolean);
    card.innerHTML = `<div class="ac-top"><span class="ac-tag">Alert ${String(alertN).padStart(4, "0")}</span><span>${esc(typeLabel(e))}</span><time>${utcHm(e._t)} UTC</time></div>
      <p class="ac-sum">${esc(e.summary)}</p>
      <dl class="ac-facts">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
      <div class="ac-actions"><button type="button" class="ac-ack" data-ack>Acknowledge</button><button type="button" data-open>Full report</button></div>`;
    svg.classList.remove("is-lock", "is-drawn"); card.classList.remove("is-open"); card.hidden = false;
    banner.classList.remove("is-on"); void banner.offsetWidth; banner.classList.add("is-on");
    // the globe turns to it when it is out of view and nothing else is open
    let wait = 0;
    if (!alertPoint(e) && !focused()) {
      const pov = world.pointOfView(), altitude = Math.min(Math.max(pov.altitude, 0.9), 1.8);
      wait = reduceMotion ? 0 : flyMs(e.lat, e.lon, altitude);
      world.pointOfView({ lat: e.lat, lng: e.lon, altitude }, wait);
    }
    alertLater(() => { placeAlertCard(); svg.classList.add("is-lock"); trackAlert(e); }, wait + 300);
    alertLater(() => svg.classList.add("is-drawn"), wait + 560);
    alertLater(() => card.classList.add("is-open"), wait + 900);
    alertNow.until = Date.now() + wait + 900 + ALERT_MS;
    const tick = () => {
      if (!alertNow || alertNow.e !== e) return;
      if (!alertNow.held && Date.now() > alertNow.until) { endAlert(); return; }
      alertTimers.push(setTimeout(tick, 500));
    };
    alertLater(tick, 1000);
  }
  // the card's place, chosen once: beside the event, toward open map, clear of the panels
  function placeAlertCard() {
    if (!alertNow) return;
    const { card, banner } = alertEls(), b = { bottom: banner.offsetTop + banner.offsetHeight };  // where it lands, not mid-slide
    const p = alertPoint(alertNow.e) || { x: innerWidth / 2, y: innerHeight / 2 };
    const W = card.offsetWidth, H = card.offsetHeight, area = mapArea();
    let x, y, side;
    if (isMobile()) { x = 12; y = b.bottom + 10; side = 0; }
    else {
      side = p.x + 70 + W <= area.right ? 1 : -1;
      x = side > 0 ? p.x + 70 : Math.max(area.left, p.x - 70 - W);
      y = Math.min(Math.max(p.y + 36, b.bottom + 16), innerHeight - H - 110);
    }
    card.style.left = `${Math.round(x)}px`; card.style.top = `${Math.round(y)}px`;
    alertNow.card = { x, y, W, H, side };
  }
  // the brackets and the line follow the event as the globe turns
  function trackAlert(e) {
    if (!alertNow || alertNow.e !== e || !alertNow.card) return;
    const { svg } = alertEls(), p = alertPoint(alertNow.e), c = alertNow.card;
    const [brackets, line, end] = svg.children;
    if (!p) { svg.style.opacity = "0"; }
    else {
      svg.style.opacity = "";
      const k = 15, a = 7;
      brackets.setAttribute("d", [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
        `M${p.x + sx * k} ${p.y + sy * (k - a)}V${p.y + sy * k}H${p.x + sx * (k - a)}`).join(""));
      let tx, ty;
      if (c.side === 0) { tx = Math.min(Math.max(p.x, c.x + 24), c.x + c.W - 24); ty = c.y + c.H; }
      else { tx = c.side > 0 ? c.x : c.x + c.W; ty = c.y + 28; }
      const dx = tx - p.x, dy = ty - p.y, sx = Math.sign(dx) || 1, sy = Math.sign(dy) || 1;
      const sx0 = p.x + sx * Math.min(k + 4, Math.abs(dx)), sy0 = p.y + sy * Math.min(k + 4, Math.abs(dy));
      const d = c.side !== 0 && Math.abs(dy) < Math.abs(dx) - 20
        ? `M${sx0} ${sy0}L${p.x + sx * Math.abs(dy)} ${ty}H${tx}`
        : `M${p.x} ${sy0}L${tx} ${ty}`;
      line.setAttribute("d", d);
      end.setAttribute("cx", tx); end.setAttribute("cy", ty);
      if (line._d !== d) { line._d = d; line.style.setProperty("--len", Math.ceil(line.getTotalLength() + 2)); }
    }
    requestAnimationFrame(() => trackAlert(e));
  }
  function endAlert() {
    if (!alertNow) return;
    alertTimers.splice(0).forEach(clearTimeout);
    const { banner, svg, card } = alertEls();
    banner.classList.remove("is-on"); svg.classList.remove("is-lock", "is-drawn"); card.classList.remove("is-open");
    alertNow = null;
    setTimeout(() => { if (!alertNow) card.hidden = true; nextAlert(); }, reduceMotion ? 0 : 450);
  }
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && alertNow) { ev.stopImmediatePropagation(); endAlert(); }
  }, true);
  window.addEventListener("resize", () => { if (alertNow && alertNow.card) placeAlertCard(); });

  // If anything breaks while starting or drawing, say so on the page instead of hanging on "Loading".
  function fatal(err) {
    console.error(err);
    const msg = (err && (err.stack || err.message)) || String(err);
    const ft = document.getElementById("freshText");
    if (ft) ft.textContent = "The dashboard hit an error";
    const b = document.getElementById("beacon");
    if (b) b.className = "beacon dead";
    const list = document.getElementById("feedList");
    if (list) {
      list.hidden = false;
      list.innerHTML = `<li class="empty"><strong>The dashboard didn't start properly.</strong>Try a hard refresh: Cmd + Shift + R on a Mac, Ctrl + Shift + R on Windows. Right after an update, a browser can mix old and new files. If this message stays, send this error text:<pre class="err">${esc(String(msg).slice(0, 600))}</pre></li>`;
    }
  }

  function shiftDemo(data) {
    const shift = Date.now() - Date.parse(data.generated_at);
    const move = (s) => (s ? new Date(Date.parse(s) + shift).toISOString() : s);
    data.generated_at = move(data.generated_at);
    if (data.analysis) data.analysis.generated_at = move(data.analysis.generated_at);
    if (data.tension) data.tension.computed_at = move(data.tension.computed_at);
    (data.events || []).forEach((e) => {
      e.time = move(e.time); e.updated = move(e.updated);
      (e.reports || []).forEach((r) => { r.time = move(r.time); });
      (e.targets || []).forEach((t) => { t.time = move(t.time); });
    });
    (data.heat || []).forEach((c) => { c.first = move(c.first); c.last = move(c.last); });
    (data.fleet || []).forEach((c) => {
      ["as_of", "moved_at", "departed_at"].forEach((k) => { c[k] = move(c[k]); });
      if (c.prev) c.prev.as_of = move(c.prev.as_of);
      (c.track || []).forEach((t) => { t.time = move(t.time); });
    });
    if (data.fleet_meta) data.fleet_meta.tracker_time = move(data.fleet_meta.tracker_time);
  }

  function ingest(data) {
    if (DEMO && data.generated_at) shiftDemo(data);
    data.events = (data.events || []).filter((e) => STATUS[e.status] && isFinite(e.lat) && isFinite(e.lon));
    for (const e of data.events) {
      e._t = Date.parse(e.time || e.updated);   // original occurrence: sorting, animation, and "new"
      e._tu = Date.parse(e.updated || e.time);  // latest report, shown separately from the event date
      e.targets = Array.isArray(e.targets) ? e.targets.filter((t) => isFinite(t.lat) && isFinite(t.lon)) : [];
      const t = e.transfer || {};
      e._search = [e.summary, e.place, e.targets.map((x) => x.place).join(" "), typeLabel(e), countryName(e.attacker),
        countryName(e.country), countryName(t.supplier), countryName(t.recipient), t.what,
        regionWords(e), ...(e.src || (e.reports || []).map((r) => r.source))].join(" ").toLowerCase();
    }
    // a new copy of the data: reports files are fetched afresh, and markers of events that are gone are let go
    reportFiles.clear();
    const ids = new Set(data.events.map((e) => `ev:${e.id}`));
    for (const k of [...elCache.keys()]) if (k.startsWith("ev:") && !ids.has(k)) { elCache.delete(k); markerData.delete(k); }
    data.heat = (data.heat || []).map((c) => ({ ...c, _t: Date.parse(c.last) }));
    const byHull = new Map(S.fleet.map((c) => [c.hull, c]));
    S.fleet = (data.fleet || []).filter((c) => isFinite(c.lat) && isFinite(c.lon)).map((c) => {
      const d = byHull.get(c.hull) || {};
      Object.assign(d, c);
      d._lat = c.lat; d._lon = c.lon;
      d._asOf = c.as_of && !c.as_of.startsWith("1970") ? Date.parse(c.as_of) : 0;
      d._moved = c.moved_at ? Date.parse(c.moved_at) : 0;
      d._fresh = (c.status === "departed" || c.status === "underway") && d._asOf && Date.now() - d._asOf < 72 * HOUR;
      return d;
    }).sort((a, b) => (a.at_home === b.at_home ? a.hull.localeCompare(b.hull) : a.at_home ? 1 : -1));
    S.fleetMeta = data.fleet_meta || {};
    const theaters = Array.isArray(data.theaters) && data.theaters.length ? data.theaters : FALLBACK_THEATERS;
    S.theaters = theaters;
    if (S.region !== "world" && S.region !== null && !selectedRegion()) S.region = "world";
    syncRegionControls();
    checkBuild(data);
    // id -> whether it was still unchecked (pipeline/gate.py) in the copy before
    const before = S.data ? new Map(S.data.events.map((e) => [e.id, !!e.unchecked])) : null;
    S.data = data;
    if (before) {
      const fresh = data.events.filter((e) => !before.has(e.id) && onMap(e) && passes(e) && isNew(e));
      // banners only for events checked for duplicates and old news: new and checked, or checked since
      const cleared = data.events.filter((e) => !e.unchecked && (!before.has(e.id) || before.get(e.id))
        && onMap(e) && passes(e) && isNew(e) && e.severity >= 2);
      if (cleared.length) queueAlerts(cleared);
      if (fresh.length) {
        announce(`${fresh.length} new ${fresh.length === 1 ? "event" : "events"} added`);
        // they slide into the feed; only on this render, so later redraws don't replay it
        S.arrived = new Set(fresh.map((e) => e.id));
        setTimeout(() => { S.arrived = null; }, 1500);
        // a serious new event marks its arrival with one ring spreading from its spot on the globe
        fresh.filter((e) => passes(e) && e.severity >= 2).slice(0, 8).forEach((e, i) => setTimeout(() => { if (passes(e)) landRing(e); }, i * 250));
      }
    }

    renderTheaters();
    renderSources();
    buildScenes();
    render();
    updateFreshness();
    sailRecentMoves();

    if (S.firstLoad) {
      S.firstLoad = false;
      // Opens on the last 24 hours; if that's empty, widen to 3 days so the first view isn't blank.
      if (!data.events.some((e) => onMap(e) && e._t >= Date.now() - 24 * HOUR)) { setWindow(72); render(); }
      const hash = INITIAL_EVENT_ID;
      if (INITIAL_LINK && openSharedLink(INITIAL_LINK)) { /* a shared route or needle */ }
      else if (hash && data.events.some((e) => e.id === hash)) select(hash, true);
      else if (/^CVN-\d{2}$/.test(hash) && S.fleet.some((c) => c.hull === hash)) selectCarrier(hash, true);
      else {
        if (!startTour()) focusHotspot();
      }
      if (params.has("alert")) {  // preview: the newest serious event in the window
        const pick = data.events.filter((e) => onMap(e) && passes(e) && !e.unchecked && e.severity >= 2).sort((a, b) => b._t - a._t)[0];
        if (pick) setTimeout(() => queueAlerts([pick]), 1500);
      }
    } else if (S.selectedId) {
      const e = data.events.find((x) => x.id === S.selectedId);
      if (e) renderEventDetail(e, true);
    } else if (S.selectedHull) {
      const c = S.fleet.find((x) => x.hull === S.selectedHull);
      if (c) renderCarrierDetail(c, true);
    } else if (S.brief) {
      openBrief(S.brief, true);
    }
  }

  function showLoadError(err) {
    if (S.data) { updateFreshness(); return; }
    $("#freshText").textContent = "No data yet";
    $("#beacon").className = "beacon dead";
    $("#feedList").innerHTML = err.message === "missing"
      ? `<li class="empty"><strong>No data yet.</strong>The first update runs within about 15 minutes of setup. If this persists, open your repository's Actions tab and check the "Update conflict data" workflow. Add <code>?demo</code> to this page's address to preview the layout with sample data.</li>`
      : `<li class="empty"><strong>Couldn't load events.</strong>${esc(err.message)}. The page will try again in 5 minutes.</li>`;
  }

  // ------------------------------------------------------------------ opening view
  // The busiest, most serious area in the current window: events score by severity and confidence,
  // and each event's score counts everything within 400 km. The camera flies there on load.
  const SEV_W = { 1: 1, 2: 2.5, 3: 6, 4: 10 };
  const CONF_W = { corroborated: 1, unconfirmed: 0.6, claimed: 0.4 };
  function hotspot() {
    const evs = visibleEvents().filter((e) => onMap(e) && !isDiplomacy(e));
    if (!evs.length) return null;
    const w = (e) => SEV_W[e.severity] * CONF_W[e.status] + (e.wave ? Math.min(4, e.targets.length * 0.4) : 0);
    let best = null;
    // Alerts add weight to an area but don't headline it when anything actually happened there.
    const leads = evs.some((e) => !e.alert) ? evs.filter((e) => !e.alert) : evs;
    for (const e of leads) {
      const near = evs.filter((o) => km(e.lat, e.lon, o.lat, o.lon) <= 400);
      const score = near.reduce((n, o) => n + w(o), 0);
      if (!best || score > best.score) best = { e, near, score };
    }
    let x = 0, y = 0, z = 0, tw = 0;
    best.near.forEach((o) => { const k = w(o); x += k * Math.cos(toRad(o.lat)) * Math.cos(toRad(o.lon)); y += k * Math.cos(toRad(o.lat)) * Math.sin(toRad(o.lon)); z += k * Math.sin(toRad(o.lat)); tw += k; });
    const lat = (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI, lon = (Math.atan2(y, x) * 180) / Math.PI;
    const spread = Math.max(...best.near.map((o) => km(lat, lon, o.lat, o.lon)));
    const theater = (S.theaters.find((t) => t.id === best.e.theater) || {}).name || "";
    const inTheater = evs.filter((o) => o.theater === best.e.theater).length;
    return { lat, lon, altitude: clamp(0.75 + spread / 1800, 0.85, 1.35), n: inTheater, theater, top: best.e };
  }
  function focusHotspot() {
    const h = hotspot();
    if (!h) { world.pointOfView({ lat: 30, lng: 38, altitude: isMobile() ? 4.2 : 2.2 }, reduceMotion ? 0 : 2600); return; }
    world.pointOfView({ lat: h.lat, lng: h.lon, altitude: isMobile() ? 4.2 : 2.2 }, reduceMotion ? 0 : 1800);
    const span = { 6: "6 hours", 24: "24 hours", 72: "3 days", 168: "7 days" }[S.windowH];
    const toast = $("#focusToast");
    toast.innerHTML = `<span class="focus-k">Most active now</span> <strong>${esc(h.theater)}</strong> <span>${h.n} ${h.n === 1 ? "event" : "events"} in the last ${span}, led by ${esc(typeLabel(h.top).toLowerCase())}${h.top.place ? ` near ${esc(h.top.place)}` : ""}</span>`;
    toast.hidden = false;
    toast.classList.remove("is-out");
    setTimeout(() => toast.classList.add("is-out"), 7000);
    setTimeout(() => { toast.hidden = true; }, 7800);
  }

  // ------------------------------------------------------------------ filtering
  // Search matches each word on its own, anywhere in the event ("hybrid attacks europe" finds a
  // sabotage or hybrid attack in Germany). A trailing "s" is dropped, so plurals match too.
  let wordsFor = null, wordsList = [];
  const words = () => {
    if (wordsFor !== S.query) { wordsFor = S.query; wordsList = S.query.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w)); }
    return wordsList;
  };
  const matches = (e) => words().every((w) => e._search.includes(w));
  const selectedRegion = () => S.theaters.find((t) => t.id === S.region && t.listed !== false);
  const theaterShown = (id) => S.region === "world" || (S.region !== null && S.region === id);
  // A focused country keeps every event involving it, wherever it happened: placed there, its attacks
  // elsewhere, talks or deals it is a party to, and arms it sends or receives.
  const involves = (e, iso) => e.country === iso || e.attacker === iso || (e.parties || []).includes(iso)
    || !!(e.transfer && (e.transfer.supplier === iso || e.transfer.recipient === iso));
  const inScope = (e) => (S.country ? involves(e, S.country) : theaterShown(e.theater));
  // Every time window follows when the event happened, even when new coverage arrives later.
  const hasFollowup = (e) => !e.alert && !e.possibly_old && onMap(e) && e._tu >= e._t + DAY;
  // The one-tap filters over the list. They narrow the map and the counts too, like every filter.
  const quickMatch = (e, k) => (k === "new" ? isNew(e) : k === "serious" ? e.severity >= 3 : k === "confirmed" ? e.status === "corroborated" : true);
  function passes(e, ignoreTheater = false) {
    if (e._archived) return false; // shared history never enters live counts or the latest list
    if (e._t < (S.asOf || Date.now()) - S.windowH * HOUR || (S.asOf && e._t > S.asOf)) return false;
    if (S.quick && !quickMatch(e, S.quick)) return false;
    if (!ignoreTheater && !inScope(e)) return false;
    if (!S.statusOn.has(e.status)) return false;
    if (S.off.has(legendKey(e))) return false;
    if (!matches(e)) return false;
    return true;
  }
  const visibleEvents = () => (S.data ? S.data.events.filter((e) => passes(e)).sort((a, b) => b._t - a._t) : []);
  // Deliveries and pledges are drawn as supply routes, not as markers. One with no route (the
  // report named no supplier or recipient: "Ukraine received a new batch of NASAMS missiles") has
  // nothing to draw a route with, so it gets a marker at its own place instead of vanishing.
  const onMap = (e) => e.type !== "arms_transfer" || !e.transfer || tkind(e) === "interdiction";
  function fade(e) {
    const doubt = e.possibly_old ? 0.55 : 1; // may be an old story: shown, but quieter
    if (S.windowH <= 6) return doubt;
    const age = (S.asOf || Date.now()) - e._t;
    return doubt * clamp(1 - ((age - 6 * HOUR) / (S.windowH * HOUR - 6 * HOUR)) * 0.6, 0.4, 1);
  }

  // One ring from an event's spot, in its own color: a new event arriving.
  const landRing = (e, max = 4.5) => flashRing(e.lat, e.lon, CAT_RGB[catOf(e)[0]] || CAT_RGB.strike, max, 1800);

  // Opening a drone or missile attack runs its launch lines once: a bright dash travels each line
  // from the launch area to the place hit, one after another, and a small ring marks the arrival.
  // Same lines as on the map (attackPaths), so faint assumed launch areas stay as faint as before.
  let launchTimers = [];
  const launchShots = new Set();
  function stopLaunches() {
    launchTimers.forEach(clearTimeout);
    launchTimers = [];
    if (!launchShots.size) return;
    launchShots.forEach((a) => extraArcs.delete(a));
    launchShots.clear();
    pushArcs();
  }
  function playLaunches(e, flight) {
    stopLaunches();
    if (reduceMotion || !S.layers.paths) return;
    const all = attackPaths([e]);
    const barrage = all.some((a) => a.barrage);
    const paths = all.slice(0, PHONE ? 4 : barrage ? 32 : 16);
    if (!paths.length) return;
    const lead = Math.max(150, flight - 100);  // let the camera arrive first
    const gap = barrage ? 70 : 160;            // a barrage's lines fire close together
    paths.forEach((a, i) => {
      const ms = clamp(700 + (a.dist || 500) * 0.8, 900, 2400);
      launchTimers.push(setTimeout(() => {
        const shot = { sLat: a.sLat, sLng: a.sLng, eLat: a.eLat, eLng: a.eLng, kind: "shot", ms, seed: 1,
          color: rgba([255, 226, 204], a.kind === "strike" ? 1 : 0.75), stroke: a.kind === "strike" ? 1.3 : 0.9 };
        launchShots.add(shot);
        extraArcs.add(shot);
        pushArcs();
        launchTimers.push(setTimeout(() => {
          launchShots.delete(shot);
          extraArcs.delete(shot);
          pushArcs();
          flashRing(a.eLat, a.eLng, CAT_RGB.strike, 1.8, 900);
        }, ms * 1.04));
      }, lead + i * gap));
    });
  }

  // Focus: with an event, carrier or route open, everything else on the globe dims (markers in
  // styles.css, under body.focus; lines, dots and rings here), so what you opened stands out.
  const focused = () => !!(S.selectedId || S.selectedHull || S.selectedFlow);
  const FOCUS_DIM = 0.28;
  const dimOf = (isSelected, inRegion = false) => ((!isSelected && (focused() || (selectedRegion() && !inRegion))) ? FOCUS_DIM : 1);

  // ------------------------------------------------------------------ supply routes (the time window)
  // Routes follow the time filter like everything else: a route shows, and is active, when a
  // delivery on it falls in the selected window (6 hours to 7 days).
  const WINDOW_TEXT = { 6: "last 6 hours", 24: "last 24 hours", 72: "last 3 days", 168: "last 7 days" };
  const windowText = () => WINDOW_TEXT[S.windowH] || `last ${S.windowH} hours`;
  function buildSupply() {
    const out = { flows: [], pledges: [] };
    if (!S.data || (S.off.has("crate") && S.off.has("coin"))) return out;
    const until = S.asOf || Date.now(), since = until - S.windowH * HOUR;
    const flows = new Map(), pledges = new Map();
    for (const e of S.data.events) {
      const t = e.transfer;
      if (e._archived || e.type !== "arms_transfer" || !t || e._t < since || (S.asOf && e._t > until) || !inScope(e) || !S.statusOn.has(e.status)) continue;
      if (!matches(e) || (S.quick && !quickMatch(e, S.quick))) continue;
      const kind = tkind(e);
      if (kind === "interdiction") continue;
      const money = isMoney(e);
      if (S.off.has(money ? "coin" : "crate")) continue;
      // forces sent to a region (a US command's area) form their own route, labeled with the region
      // (and forces leaving one, like tankers flying home from CENTCOM bases)
      const region = t.to && t.to.region ? t.to.place : null, fromRegion = t.from && t.from.region ? t.from.place : null;
      // a country moving its own forces: one route per pair of named places (US aircraft into Ramstein
      // and US forces leaving Iraq are different moves)
      const ends = own(t) ? `|${(t.from && t.from.place) || ""}>${(t.to && t.to.place) || ""}` : "";
      const key = `${fromRegion ? `${fromRegion}>` : ""}${t.supplier}>${region || t.recipient}${money ? "|aid" : ""}${ends}`;
      const bucket = kind === "pledge" ? pledges : flows;
      if (!bucket.has(key)) bucket.set(key, { key, supplier: t.supplier, recipient: t.recipient, toLabel: region, fromLabel: fromRegion, own: own(t), money, events: [] });
      bucket.get(key).events.push(e);
    }
    const summarize = (f) => {
      const ev = f.events.sort((a, b) => b._t - a._t);
      const top = (get) => {
        const m = new Map();
        ev.forEach((x) => { const v = get(x); if (v) { const k = v.place || `${v.lat},${v.lon}`; m.set(k, { v, n: (m.get(k) || { n: 0 }).n + 1 }); } });
        return ([...m.values()].sort((a, b) => b.n - a.n)[0] || {}).v || null;
      };
      f.from = top((e) => e.transfer.from);
      f.to = top((e) => e.transfer.to);
      f.via = (ev.find((e) => (e.transfer.via || []).length) || { transfer: { via: [] } }).transfer.via || [];
      f.deliveries = ev.reduce((n, e) => n + Math.max(1, e.transfer.flights || 1), 0);
      f.value = ev.reduce((n, e) => n + (e.transfer.value_usd || 0), 0);
      f.modes = [...new Set(ev.map((e) => e.transfer.mode).filter((m) => m && m !== "unspecified"))];
      const cargo = new Map();
      ev.forEach((e) => { if (e.transfer.what) cargo.set(e.transfer.what, (cargo.get(e.transfer.what) || 0) + 1); });
      f.cargo = [...cargo.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
      f.status = bestStatus(ev);
      f.last = ev[0]._t;
      f.active = until - f.last < S.windowH * HOUR;
      const bins = new Array(15).fill(0), binMs = (S.windowH * HOUR) / 15;
      ev.forEach((e) => { const i = 14 - Math.floor((until - e._t) / binMs); if (i >= 0 && i < 15) bins[i] += Math.max(1, e.transfer.flights || 1); });
      f.bins = bins;
      return f;
    };
    out.flows = joinRoutes([...flows.values()].map(summarize), summarize).sort((a, b) => (b.active - a.active) || b.deliveries - a.deliveries);
    out.pledges = joinRoutes([...pledges.values()].map(summarize), summarize).sort((a, b) => b.last - a.last);
    return out;
  }

  // One line per move. The same move gets reported with different spellings or detail: B-1s leaving
  // "RAF Fairford" and "Fairford", landing in "South Dakota", "the United States", or nowhere named
  // (2026-10-05: four lines out of Fairford). Routes of the same kind between the same sides join when
  // they start within ROUTE_JOIN_KM of each other and end within it, or one end is just the country
  // (or unnamed) while the other names a place; or when neither names a start and they end together.
  const ROUTE_JOIN_KM = 150;
  function joinRoutes(list, summarize) {
    const near = (a, b) => a && b && km(a.lat, a.lon, b.lat, b.lon) < ROUTE_JOIN_KM;
    const broad = (v, cc) => !v || (!v.region && (!v.place || v.place === countryName(cc)));
    const sameEnd = (a, b, cc) => near(a, b) || broad(a, cc) || broad(b, cc);
    const out = [];
    for (const f of list) {
      const g = out.find((o) => o.supplier === f.supplier && o.recipient === f.recipient && o.money === f.money
        && o.toLabel === f.toLabel && o.fromLabel === f.fromLabel
        // at least one end must actually match: two moves that name nothing aren't the same move
        && ((near(o.from, f.from) && sameEnd(o.to, f.to, f.recipient))
          || (broad(o.from, o.supplier) && broad(f.from, f.supplier) && near(o.to, f.to))));
      if (!g) { out.push(f); continue; }
      g.events.push(...f.events);
      const specific = (v, cc) => (broad(v, cc) ? null : v);
      const keepTo = specific(g.to, g.recipient) || specific(f.to, f.recipient);
      const keepFrom = specific(g.from, g.supplier) || specific(f.from, f.supplier);
      if (f.events.length > g.events.length - f.events.length) g.key = f.key;   // the bigger one names it
      summarize(g);
      g.to = specific(g.to, g.recipient) || keepTo || g.to;     // a named place beats "the United States"
      g.from = specific(g.from, g.supplier) || keepFrom || g.from;
    }
    return out;
  }

  // ------------------------------------------------------------------ carriers
  function carrierStatus(c) {
    if (c.at_home || c.status === "home") return c.maintenance || /overhaul|shipyard/i.test(c.place || "") ? "In the shipyard" : "Home waters";
    switch (c.status) {
      case "departed": return "Just departed";
      case "underway": return c.deployed ? "Deployed, underway" : "Underway";
      case "operating": return c.deployed ? "Deployed" : "Operating";
      case "arrived": return "Arrived";
      case "in port": return c.maintenance ? "In maintenance" : "In port";
      default: return "Reported";
    }
  }
  // On the globe: carriers at sea, carriers that moved this week (so a return home is visible), and the one you selected.
  // None in a replay: the data holds today's positions, not last Tuesday's.
  const carrierOnMap = (c) => !S.asOf && (S.country ? carrierNear(c, S.country) : S.region !== null) && S.layers.carriers && (!c.at_home || (c._moved && Date.now() - c._moved < 7 * DAY) || c.hull === S.selectedHull);
  const sailed = new Set();
  let sailing = false;
  function sailRecentMoves() {
    if (reduceMotion) return;
    const movers = S.fleet.filter((c) => carrierOnMap(c) && c.prev && c._moved && Date.now() - c._moved < 7 * DAY && !sailed.has(c.hull + c.as_of));
    if (!movers.length) return;
    movers.forEach((c) => { sailed.add(c.hull + c.as_of); c._from = { lat: c.prev.lat, lon: c.prev.lon }; c._to = { lat: c._lat, lon: c._lon }; });
    const t0 = performance.now(), dur = 4200;
    const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
    sailing = true;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      movers.forEach((c) => { const p = slerp(c._from, c._to, ease(t)); c.lat = p.lat; c.lon = p.lon; });
      world.htmlElementsData(S.html);
      if (ships.ready) world.objectsData(world.objectsData());
      queueDeclutter();
      if (t < 1) requestAnimationFrame(step);
      else { sailing = false; movers.forEach((c) => { c.lat = c._lat; c.lon = c._lon; }); render(); }
    };
    requestAnimationFrame(step);
  }

  // ------------------------------------------------------------------ build layers
  // Each 25 reported launches adds another faint dashed path, within the device budget.
  // Repeated paths convey volume from known origins; they are not observed flight tracks.
  const LAUNCHED = new Set(["missile_drone", "air_defense", "airstrike"]);   // kinds drawn with launch lines
  const MAX_BARRAGE_LINES = PHONE ? 8 : 40;   // per attack
  const MAX_LAUNCH_PATHS = PHONE ? 24 : 180;  // hard limit across all attacks
  // A reported launch count adds one visual path per 25 items, capped to keep busy maps readable.
  const launchPathCount = (e) => Number.isFinite(Number(e.launched)) && Number(e.launched) > 0
    ? clamp(Math.ceil(Number(e.launched) / 25), 1, MAX_BARRAGE_LINES) : 1;
  function attackPaths(events) {
    const arcs = [];
    if (!S.layers.paths) return arcs;
    const push = (e, o, d, approx, barrage, line = 0) => {
      if (arcs.length >= MAX_LAUNCH_PATHS) return;
      const dist = km(o.lat, o.lon, d.lat, d.lon);
      if (dist < 25 || (approx && dist > 1800)) return;
      const dim = dimOf(e.id === S.selectedId, true);
      const a = Math.min(1, STATUS[e.status].alpha * fade(e) * (approx ? 0.65 : 1.15)) * dim;
      const pathKey = `atk|${e.id}|${o.lat},${o.lon}>${d.lat},${d.lon}`;
      arcs.push(keyed({ ref: e, sLat: o.lat, sLng: o.lon, eLat: d.lat, eLng: d.lon, kind: barrage ? "barrage" : approx ? "strikeApprox" : "strike",
        color: [rgba(CAT_RGB.strike, 0.12 * dim), rgba(CAT_RGB.strike, a)], stroke: barrage ? 0.3 : approx ? 0.26 : 0.42,
        ms: barrage ? 2600 + Math.random() * 1600 : approx ? 3600 : 2200, seed: (Math.random() + line * 0.618) % 1, dist, barrage: !!barrage },
        barrage ? `${pathKey}|${line}` : pathKey));
    };
    // Repeated dashed paths show reported volume; they remain approximate routes, not observed tracks.
    const assumed = (e, d, count = launchPathCount(e), first = 0, barrage = count > 1) => {
      const anchors = launchAreas(e);
      const from = nearestN(anchors, d, Math.min(count, anchors.length));
      if (!from.length) return;
      for (let i = 0; i < count && arcs.length < MAX_LAUNCH_PATHS; i++) push(e, from[i % from.length], d, true, barrage, first + i);
    };
    // An opened event keeps its paths even when the phone's small budget is full.
    const selected = PHONE && events.find((e) => e.id === S.selectedId);
    const ordered = selected ? [selected, ...events.filter((e) => e !== selected)] : events;
    for (const e of ordered) {
      if (arcs.length >= MAX_LAUNCH_PATHS) break;
      // Drone/missile waves and airstrikes can use configured nearby launch areas when none are named.
      if (!LAUNCHED.has(e.type) && !originsOf(e).length) continue;
      // A launch "from Yemen" names no site: skip the country center and use known Houthi areas instead.
      const origins = originsOf(e).filter((o) => !wholeCountry(o, e.attacker));
      const start = arcs.length;
      if (e.wave) {
        const targets = (e.targets.length ? e.targets.slice(0, 16) : [e]);
        const total = Math.min(MAX_BARRAGE_LINES, MAX_LAUNCH_PATHS - arcs.length, targets.length + Math.max(0, launchPathCount(e) - 1));
        const barrage = launchPathCount(e) > 1;
        for (let i = 0; i < total; i++) {
          // Sample actual reported targets across the wave when the phone cap is smaller.
          const d = targets[Math.floor(i * targets.length / Math.min(total, targets.length)) % targets.length];
          const o = nearest(origins, d);
          if (o) push(e, o, d, false, barrage, i);
          else assumed(e, d, 1, i, barrage);
        }
      } else if (origins.length) {
        const named = nearestN(origins, e, Math.min(3, origins.length));
        const total = Math.min(MAX_BARRAGE_LINES, MAX_LAUNCH_PATHS - arcs.length, named.length + Math.max(0, launchPathCount(e) - 1));
        const barrage = launchPathCount(e) > 1;
        for (let i = 0; i < total; i++) push(e, named[i % named.length], e, false, barrage, i);
      } else if (e.type === "missile_drone" || e.type === "airstrike") assumed(e, e);
      if (arcs.length - start > MAX_BARRAGE_LINES) arcs.length = start + MAX_BARRAGE_LINES;
    }
    return arcs;
  }

  // Long routes are drawn as a chain of short segments that follow the surface, so they
  // never bulge off the edge of the globe.
  function surfaceArcs(a, b, base, lift) {
    const dist = km(a.lat, a.lon, b.lat, b.lon);
    const n = Math.max(1, Math.ceil(dist / 1300));
    const out = [];
    let prev = a;
    for (let i = 1; i <= n; i++) {
      const p = i === n ? b : slerp(a, b, i / n);
      const k = base._k && `${base._k}|${i}`;
      out.push(keyed({ ...base, _k: k, sLat: prev.lat, sLng: prev.lon, eLat: p.lat, eLng: p.lon, alt: hugAlt(km(prev.lat, prev.lon, p.lat, p.lon)) + lift }, k));
      prev = p;
    }
    return out;
  }

  const flowRgb = (f) => f.money ? CAT_RGB.aid : [76, 159, 255];
  function supplyArcs(flows) {
    const arcs = [];
    for (const f of flows) {
      const named = f.from && f.to && !f.to.region && !f.from.region; // a route to or from a whole region is drawn faint
      const start = f.from || countryCenter(f.supplier), end = f.to || countryCenter(f.recipient);
      if (!start || !end) continue;
      const pts = [start, ...(named ? f.via : []), end];
      const stroke = clamp(0.22 + 0.2 * Math.log2(1 + f.deliveries), 0.22, 1.1);
      const alpha = (named ? 0.75 : 0.4) * (S.selectedFlow === f.key ? 1.3 : 1) * dimOf(S.selectedFlow === f.key, true);
      const sea = f.modes.length === 1 && f.modes[0] === "sea";
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        if (km(a.lat, a.lon, b.lat, b.lon) < 25) continue;
        const lift = sea ? 0.002 : 0.012;
        arcs.push(...surfaceArcs(a, b, { _k: `sup|${f.key}|${i}`, flow: f, kind: f.status === "corroborated" ? "flow" : "flowDashed", color: rgba(flowRgb(f), Math.min(1, alpha)), stroke, ms: PHONE ? 1600 : 2200, seed: 0 }, lift));
      }
    }
    return arcs;
  }

  // Routes use short moving dashes; opening one adds a single brighter pass along its segments.
  // No separate solid route or particle layer, and no pulse for aid that is only pledged.
  let routeTimers = [], routeBurst = null;
  const routeShots = new Set();
  function stopRouteBurst() {
    routeTimers.forEach(clearTimeout);
    routeTimers = [];
    routeBurst = null;
    if (!routeShots.size) return;
    routeShots.forEach((a) => extraArcs.delete(a));
    routeShots.clear();
    pushArcs();
  }
  function playRouteBurst(f, flight = 0) {
    stopRouteBurst();
    if (reduceMotion || !f.active || S.off.has(f.money ? "coin" : "crate")
        || !S.supply.flows.some((x) => x.key === f.key)) return;
    const arcs = supplyArcs([f]);
    const distances = arcs.map((a) => km(a.sLat, a.sLng, a.eLat, a.eLng));
    const distance = distances.reduce((sum, d) => sum + d, 0);
    if (!arcs.length || !(distance > 0)) return;
    routeBurst = f;
    const duration = PHONE ? 1600 : 2200;
    const lead = Math.max(150, flight - 100);
    const rgb = flowRgb(f);
    const named = f.from && f.to && !f.from.region && !f.to.region;
    const alpha = STATUS[f.status].alpha * (named ? 1 : 0.6);
    let offset = 0;
    arcs.forEach((a, i) => {
      const ms = duration * distances[i] / distance;
      routeTimers.push(setTimeout(() => {
        if (S.selectedFlow !== f.key || S.off.has(f.money ? "coin" : "crate")) return;
        const shot = { ...a, kind: "routeShot", ms, seed: 1,
          color: [rgba(rgb, 0.2 * alpha), rgba(rgb, alpha)], stroke: Math.max(0.45, a.stroke * 0.9) };
        routeShots.add(shot);
        extraArcs.add(shot);
        pushArcs();
        routeTimers.push(setTimeout(() => {
          routeShots.delete(shot);
          extraArcs.delete(shot);
          pushArcs();
        }, ms * 1.04));
      }, lead + offset));
      offset += ms;
    });
    routeTimers.push(setTimeout(stopRouteBurst, lead + duration * 1.04 + 50));
  }

  // ------------------------------------------------------------------ sea lanes for carrier lines
  // A carrier line between two points is drawn along the usual sea lanes (open ocean, straits,
  // canals a carrier can use), not straight over land: San Diego to the Arabian Sea crosses the
  // Pacific and goes through Malacca, not over Russia. Carriers can't use the Panama Canal. The
  // route shows the likely way, not a reported track.
  const SEA = {
    SD: [32.3, -118.5], CAL: [37, -124.5], PNW: [48.3, -125.5], NEP: [42, -140], HAW: [20.5, -158.5],
    GUAM: [13.3, 144.3], YOK: [34.5, 140.2], JPS: [31, 135], PHS: [18, 132], ECS: [29, 125.5], KOR: [33.5, 128.5],
    LUZ: [20.8, 121.5], SCSN: [18, 115.5], SCS: [12, 113], SING: [1.8, 105.2], SSTR: [1.2, 103.8],
    MALS: [2.5, 101], MALN: [6.2, 97.2], SRI: [5.2, 81], DIEGO: [-7, 72.5], ARB: [15, 63], OMN: [21, 61],
    GOM: [25.3, 57.6], HOR: [26.55, 56.65], PGE: [26.2, 54], PG: [27.2, 51.2], ADEN: [12.8, 48.5],
    BAB: [12.6, 43.3], RSS: [16, 41.5], RSN: [26, 35.2], SUEZ: [29.8, 32.6], PSAID: [31.8, 32.3],
    EMED: [33.8, 28], CRETE: [34.6, 23], IONIAN: [36, 17], SICILY: [36.8, 11.2], WMED: [38.2, 5],
    GIB: [35.95, -5.8], ATLE: [38, -15], FIN: [44, -10.5], CHAN: [49.8, -3], DOV: [51.1, 1.6], NSEA: [57, 3],
    AZO: [38.5, -28], NOR: [36.7, -74.5], WAF1: [10, -20], WAF2: [-12, 2], CAPE: [-36.5, 19], SMAD: [-28, 47],
  };
  const SEA_LANES = ("SD-CAL CAL-PNW PNW-NEP NEP-HAW SD-HAW SD-YOK PNW-YOK HAW-GUAM HAW-YOK HAW-PHS GUAM-PHS GUAM-YOK " +
    "PHS-JPS JPS-YOK JPS-ECS ECS-KOR ECS-LUZ PHS-LUZ LUZ-SCSN SCSN-SCS SCS-SING SING-SSTR SSTR-MALS MALS-MALN " +
    "MALN-SRI SRI-ARB SRI-DIEGO DIEGO-ARB ARB-OMN OMN-GOM GOM-HOR HOR-PGE PGE-PG ARB-ADEN ADEN-BAB BAB-RSS " +
    "RSS-RSN RSN-SUEZ SUEZ-PSAID PSAID-EMED EMED-CRETE CRETE-IONIAN IONIAN-SICILY SICILY-WMED WMED-GIB GIB-ATLE " +
    "GIB-AZO ATLE-AZO AZO-NOR ATLE-FIN FIN-CHAN CHAN-DOV DOV-NSEA ATLE-WAF1 WAF1-WAF2 WAF2-CAPE CAPE-SMAD SMAD-DIEGO")
    .split(" ").map((p) => p.split("-"));
  const seaCache = new Map();
  // A coarse land map (half a degree), painted once from the same country shapes as the globe, to
  // tell whether a straight line stays at sea.
  let landMask = null;
  function isLand(lat, lon) {
    if (!landMask) {
      if (!landShapes.length) return false;
      const c = document.createElement("canvas");
      c.width = 720; c.height = 360;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.fillStyle = "#000"; g.fillRect(0, 0, 720, 360); g.fillStyle = "#fff";
      for (const f of landShapes) {
        g.beginPath();
        for (const poly of f.geometry.coordinates) for (const ring of poly) {
          ring.forEach(([lo, la], i) => (i ? g.lineTo((lo + 180) * 2, (90 - la) * 2) : g.moveTo((lo + 180) * 2, (90 - la) * 2)));
          g.closePath();
        }
        g.fill("evenodd");
      }
      landMask = g.getImageData(0, 0, 720, 360).data;
      seaCache.clear();
    }
    const x = Math.min(719, Math.max(0, Math.floor(((((lon + 180) % 360) + 360) % 360) * 2))), y = Math.min(359, Math.max(0, Math.floor((90 - lat) * 2)));
    return landMask[(y * 720 + x) * 4] > 127;
  }
  // Does the straight (great-circle) line from a to b stay at sea? The first and last 80 km are
  // not checked: ports and coasts sit next to land on a map this coarse.
  function atSea(a, b) {
    const d = km(a.lat, a.lon, b.lat, b.lon), n = Math.ceil(d / 50);
    for (let i = 1; i < n; i++) {
      if (d * (i / n) < 80 || d * (1 - i / n) < 80) continue;
      const p = slerp(a, b, i / n);
      if (isLand(p.lat, p.lon)) return false;
    }
    return true;
  }
  // Points from a to b along the sea lanes (a and b included). A line that stays at sea is drawn
  // straight; otherwise each end joins the network at the waypoints it can reach at sea.
  function seaPath(a, b) {
    const direct = [a, b];
    const d0 = km(a.lat, a.lon, b.lat, b.lon);
    if (d0 < 300) return direct;
    // until the country shapes load there is no land map: draw straight, remember nothing
    if (!landShapes.length) return direct;
    const key = [a.lat, a.lon, b.lat, b.lon].map((x) => x.toFixed(2)).join(",");
    if (seaCache.has(key)) return seaCache.get(key);
    if (atSea(a, b)) { seaCache.set(key, direct); return direct; }
    const pt = (n) => ({ lat: SEA[n][0], lon: SEA[n][1] });
    const adj = new Map(Object.keys(SEA).map((n) => [n, []]));
    for (const [x, y] of SEA_LANES) {
      const d = km(SEA[x][0], SEA[x][1], SEA[y][0], SEA[y][1]);
      adj.get(x).push([y, d]); adj.get(y).push([x, d]);
    }
    // each end joins the network at every waypoint it can reach at sea (or its three nearest)
    const near = (p) => {
      const all = Object.keys(SEA).map((n) => [n, km(p.lat, p.lon, SEA[n][0], SEA[n][1])]).sort((u, v) => u[1] - v[1]);
      const open = all.filter(([n]) => atSea(p, { lat: SEA[n][0], lon: SEA[n][1] }));
      return open.length ? open : all.slice(0, 3);
    };
    adj.set("A", near(a)); near(b).forEach(([n, d]) => adj.get(n).push(["B", d]));
    const dist = new Map([["A", 0]]), prev = new Map(), done = new Set();
    while (true) {
      let u = null;
      for (const [n, d] of dist) if (!done.has(n) && (u === null || d < dist.get(u))) u = n;
      if (u === null || u === "B") break;
      done.add(u);
      for (const [v, w] of adj.get(u) || []) {
        const nd = dist.get(u) + w;
        if (!dist.has(v) || nd < dist.get(v)) { dist.set(v, nd); prev.set(v, u); }
      }
    }
    let path = direct;
    if (prev.has("B")) {
      const nodes = [];
      for (let n = prev.get("B"); n !== "A"; n = prev.get(n)) nodes.unshift(n);
      path = [a, ...nodes.map(pt), b];
    }
    seaCache.set(key, path);
    return path;
  }
  const alongSea = (a, b, base, lift) => {
    const pts = seaPath(a, b), out = [];
    for (let i = 0; i < pts.length - 1; i++) out.push(...surfaceArcs(pts[i], pts[i + 1], base._k ? { ...base, _k: `${base._k}|${i}` } : base, lift));
    return out;
  };

  function fleetArcs() {
    const arcs = [];
    for (const c of S.fleet) {
      if (!carrierOnMap(c)) continue;
      const dim = dimOf(c.hull === S.selectedHull);
      // where it came from: faint and still
      if (c.prev && c._moved && Date.now() - c._moved < 14 * DAY && km(c.prev.lat, c.prev.lon, c._lat, c._lon) > 100) {
        arcs.push(...alongSea({ lat: c.prev.lat, lon: c.prev.lon }, { lat: c._lat, lon: c._lon },
          { _k: `cvn|${c.hull}|track`, carrier: c, kind: "track", color: rgba(CAT_RGB.fleet, 0.28 * dim), stroke: 0.2, ms: 0, seed: 0 }, 0.002));
      }
      // where it is headed: dashes flow from the last reported position toward the stated destination
      if (c.heading_to && km(c._lat, c._lon, c.heading_to.lat, c.heading_to.lon) > 100) {
        arcs.push(...alongSea({ lat: c._lat, lon: c._lon }, c.heading_to,
          { _k: `cvn|${c.hull}|plan`, carrier: c, kind: "plan", color: rgba(CAT_RGB.fleet, 0.7 * dim), stroke: 0.3, ms: 6000, seed: 0 }, 0.002));
      }
    }
    return arcs;
  }

  // With more events than markers (a busy week), keep the most serious and best-confirmed ones and
  // the last few hours', not just the newest: a corroborated pipeline sabotage from two days ago
  // dropped off the map behind a day of minor reports. Diplomacy discs rank a step lower than
  // incidents. The feed says how many aren't drawn (mapLeftOut).
  const CONF_RANK = { corroborated: 2, unconfirmed: 1, claimed: 0 };
  // How much an event matters: the map keeps the highest when it has too many to draw, and the list
  // puts them first when "Important first" is pressed.
  const importance = (e, now) => 2 * e.severity + CONF_RANK[e.status] + (now - e._t < 6 * HOUR ? 2 : 0) - (isDiplomacy(e) ? 1 : 0);
  const byImportance = (evs) => { const now = S.asOf || Date.now(); return [...evs].sort((a, b) => importance(b, now) - importance(a, now) || b._t - a._t); };
  let mapLeftOut = 0, mapCandidates = 0;
  function markerPick(evs) {
    mapCandidates = evs.length;
    mapLeftOut = Math.max(0, evs.length - MAX_MARKERS);
    if (!mapLeftOut) return evs;
    const keep = new Set(byImportance(evs).slice(0, MAX_MARKERS).map((e) => e.id));
    if (S.selectedId) keep.add(S.selectedId);
    if (S.boxId) keep.add(S.boxId);
    return evs.filter((e) => keep.has(e.id));
  }

  // ------------------------------------------------------------------ render
  // A render has two halves: the lists (feed, counts, tally, side lists), and the globe (markers,
  // lines, dots, rings, land). render() does both at once. The controls (time window, "On the
  // map", theaters, confidence, search) use renderSoon(): the pressed button paints first, the
  // lists on the next frame and the globe on the one after, so a click answers at once even when
  // the globe takes a moment on a phone. A newer click or a full render supersedes a pending one.
  function frameData() {
    const events = visibleEvents();
    const onGlobe = events.filter(onMap);
    const mapEvents = S.film ? S.data.events.filter((e) => S.film.has(e.id)) : markerPick(onGlobe);
    S.supply = buildSupply();
    return { events, mapEvents };
  }
  function renderLists({ events }) {
    renderCounts();
    renderTally(events);
    renderPulse();
    renderTension();
    renderSideLists();
    if ($("#detail").hidden) renderFeed(events);
  }
  let renderGen = 0;
  const afterPaint = (fn) => requestAnimationFrame(() => setTimeout(fn, 0));
  function renderSoon() {
    if (!S.data) return;
    const gen = ++renderGen;
    afterPaint(() => {
      if (gen !== renderGen) return;
      renderLists(frameData());
      afterPaint(() => { if (gen === renderGen) renderGlobe(frameData()); });
    });
  }
  // The list alone: a search updates it as you type, and the globe (hundreds of markers and lines,
  // all rebuilt) once you stop typing.
  function renderListsSoon() {
    if (!S.data) return;
    const gen = renderGen;
    afterPaint(() => { if (gen === renderGen) renderLists(frameData()); });
  }
  function render() {
    if (!S.data) return;
    renderGen++;  // anything pending is covered by this
    const d = frameData();
    renderGlobe(d);
    renderLists(d);
  }
  function renderGlobe({ events, mapEvents }) {
    if (S.selectedId && !events.some((e) => e.id === S.selectedId)) stopLaunches();
    if (routeBurst && !S.supply.flows.some((f) => f.key === routeBurst.key)) stopRouteBurst();
    newFrame();
    document.body.classList.toggle("focus", focused());
    document.body.classList.toggle("region-focused", !!(selectedRegion() || S.country));

    // HTML markers: events (labels on the most important, and on alert groups), carriers
    const labelled = new Set(mapEvents.filter((e) => e.severity >= 3 || e.wave).sort((a, b) => b.severity - a.severity || b._t - a._t).slice(0, 5).map((e) => e.id));
    mapEvents.forEach((e) => { if (e.alert) labelled.add(e.id); });
    const animated = new Set(mapEvents.filter((e) => isLive(e) && catOf(e)[2]).slice(0, MAX_ANIMATED_NOW).map((e) => e.id));
    // city names, under the markers (first in the list)
    const html = citiesFor(mapEvents).map(cityMarker);
    mapEvents.forEach((e) => html.push(eventMarker(e, labelled.has(e.id), animated.has(e.id))));
    const fleetShown = S.fleet.filter(carrierOnMap);
    pushShips(fleetShown);  // before the markers, which show only names once the ships exist
    fleetShown.forEach((c) => html.push(carrierMarker(c)));
    S.html = html;
    if (!sailing) world.htmlElementsData(html);

    // wave target dots (the main target carries the icon); a selected alert group shows its places faintly
    const dots = [];
    for (const e of mapEvents) {
      const alert = !!e.alert && e.id === S.selectedId;
      if (!e.wave && !alert) continue;
      e.targets.slice(0, 40).forEach((t, i) => {
        if (Math.abs(t.lat - e.lat) < 1e-4 && Math.abs(t.lon - e.lon) < 1e-4) return;
        dots.push(stable("dots", `${e.id}|${i}|${alert}`, { lat: t.lat, lon: t.lon, place: t.place, ref: e, alert }));
      });
    }
    world.pointsData(dots);

    // rings: impacts at recent wave targets, the selected item
    const rings = [];
    if (!reduceMotion) {
      for (const e of mapEvents) {
        if (!e.wave || !isLive(e)) continue;
        e.targets.slice(0, 12).forEach((t, i) => {
          if (rings.length >= 30) return;
          rings.push(stable("rings", `wave|${e.id}|${i}`, { lat: t.lat, lon: t.lon, rgb: CAT_RGB.strike, alpha: 0.55 * dimOf(e.id === S.selectedId, true), max: 1.6, speed: 1.2, period: 1500 + Math.random() * 1500 }));
        });
      }
    }
    const sel = S.selectedId && events.find((e) => e.id === S.selectedId);
    if (sel) rings.push(stable("rings", `sel|${sel.id}`, { lat: sel.lat, lon: sel.lon, rgb: ACCENT, alpha: 0.9, max: 4, speed: reduceMotion ? 0 : 2.2, period: 1200 }));
    const selC = S.selectedHull && S.fleet.find((c) => c.hull === S.selectedHull);
    if (selC) rings.push(stable("rings", `selc|${selC.hull}`, { lat: selC._lat, lon: selC._lon, rgb: ACCENT, alpha: 0.9, max: 4, speed: reduceMotion ? 0 : 2.2, period: 1200 }));
    baseRings = rings;
    pushRings();

    const routeArcs = [...supplyArcs(S.supply.flows), ...(S.layers.carriers ? fleetArcs() : [])];
    baseArcs = [...attackPaths(mapEvents), ...routeArcs, ...hitArcs(routeArcs)];
    pushArcs();
    updateActive(mapEvents);
    syncBox(events);
    queueDeclutter();
    if (PERF && PERF.from) {  // a click or key that redrew the globe: how long until it showed
      const from = PERF.from;
      PERF.from = 0;
      if (performance.now() - from < 5000) requestAnimationFrame(() => { PERF.took = performance.now() - from; });
    }
    if (!hoverLight) requestAnimationFrame(() => setTimeout(lightenHover, 0));  // once the new objects exist
    if (!touchQuiet) requestAnimationFrame(() => setTimeout(quietTouchHover, 0));
  }

  // Who drew the control shapes, and when: credited under the legend, with a link to the source's map.
  function renderControlNote() {
    const el = $("#controlNote");
    const layers = controlLayers().filter((L) => !L.assessment);  // the site's own areas need no note
    el.hidden = !layers.length;
    if (el.hidden) return;
    const bySource = new Map();
    const traced = layers.filter((L) => L.approx && !L.assessment);
    for (const L of layers.filter((x) => !x.approx && !x.assessment)) {
      const s = bySource.get(L.source) || bySource.set(L.source, { link: L.link, asOf: "", labels: [] }).get(L.source);
      if (L.as_of && L.as_of > s.asOf) s.asOf = L.as_of;
      s.labels.push(L.label);
    }
    const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
    let names = null;
    try { names = new Intl.DisplayNames(["en"], { type: "region" }); } catch (_) { /* older browsers: codes */ }
    const country = (c) => (c ? (names ? names.of(c) : c) : "");
    const exact = layers.filter((L) => !L.approx && !L.assessment);
    const where = [...new Set(exact.map((L) => L.country).filter(Boolean))].map(country).join(", ");
    const hatched = exact.some((L) => L.style === "infiltration");
    const parts = [];
    if (exact.length) parts.push(`Territorial control${where ? ` in ${esc(where)}` : ""}: ` + [...bySource].map(([source, s]) =>
      `the <a href="${esc(s.link || "#")}" target="_blank" rel="noopener">${esc(source)}</a> assessment${s.asOf ? `, last edited ${esc(day(s.asOf))}` : ""}`).join("; ")
      + `. The shapes are theirs, simplified${hatched ? "; hatched areas have forces present but not in control" : ""}.`);
    for (const L of traced) parts.push(`${esc(L.label)}${L.country ? ` ${esc(country(L.country))}` : ""} (dashed edge) is approximate: traced by this site from the `
      + `<a href="${esc(L.link || "#")}" target="_blank" rel="noopener">${esc(L.source || "source")} map</a>${L.as_of ? ` of ${esc(day(L.as_of))}` : ""}, which is published only as a picture.`);
    el.innerHTML = parts.join(" ");
  }

  function updateActive(events) {
    const active = new Set();
    for (const e of events) {
      if (isDiplomacy(e) || e.type === "arms_transfer") continue;
      [e.country, e.attacker].forEach((c) => { const n = ISO_NUM.get(c); if (n) active.add(n); });
    }
    const key = [...active].sort().join(",") + "|" + [...S.hot].sort().join(",");
    if (key !== S.activeKey) {
      S.activeKey = key;
      S.active = active;
      if (borderLines) colorBorders();
      else world.pathColor(pathColorOf);
    }
    paintLand();  // repaints only when active or highlighted countries changed (or the control layer)
    renderControlNote();
  }

  // ?perf: a small readout in the corner, for checking speed on a real phone or laptop (this site's
  // test machines draw the globe in software, so their timings mean little).
  function startPerf() {
    if (!PERF) return;
    const box = document.createElement("div");
    box.className = "perf-box";
    box.setAttribute("aria-hidden", "true");
    document.body.appendChild(box);
    let frames = 0, slowest = 0, last = performance.now(), longTasks = 0;
    try { new PerformanceObserver((list) => { longTasks += list.getEntries().length; }).observe({ type: "longtask" }); } catch (_) { /* not supported here */ }
    // typing a search isn't counted: the globe waits for a pause in the typing on purpose
    ["pointerdown", "keydown"].forEach((t) => window.addEventListener(t, (ev) => { if (ev.target.id !== "search") PERF.from = performance.now(); }, { capture: true, passive: true }));
    const frame = (now) => { frames++; slowest = Math.max(slowest, now - last); last = now; requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    setInterval(() => {
      box.textContent = `${frames} fps · slowest frame ${Math.round(slowest)} ms · last update ${PERF.took == null ? "none yet" : `${Math.round(PERF.took)} ms`} · long tasks ${longTasks}`;
      frames = 0; slowest = 0;
    }, 1000);
  }
  startPerf();

  // The running UTC clock in the header, and world clocks beside it on wide screens (UTC first).
  const CLOCKS = [["UTC", "UTC"], ["Washington", "America/New_York"], ["London", "Europe/London"],
    ["Moscow", "Europe/Moscow"], ["Tel Aviv", "Asia/Jerusalem"], ["Tehran", "Asia/Tehran"], ["Beijing", "Asia/Shanghai"]];
  const clockFmt = new Map();
  const zoneTime = (d, zone) => {
    if (zone === "UTC") return d.toISOString().slice(11, 16);
    if (!clockFmt.has(zone)) {
      try { clockFmt.set(zone, new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zone })); }
      catch (err) { clockFmt.set(zone, null); }
    }
    const f = clockFmt.get(zone);
    return f ? f.format(d) : "--:--";
  };
  function tickClock() {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    const el = document.getElementById("utcClock");
    if (el) el.textContent = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
    const clocks = document.getElementById("clocks");
    if (!clocks || !clocks.getClientRects().length) return;  // hidden on narrow screens
    const text = CLOCKS.map(([city, zone]) => `${city} ${zoneTime(d, zone)}`).join("|") + d.getUTCSeconds();
    if (clocks._text === text) return;
    clocks._text = text;
    clocks.innerHTML = CLOCKS.map(([city, zone], i) => `<div class="clock${i ? "" : " is-utc"}"><span>${city}</span><time>${zoneTime(d, zone)}${i ? "" : `<small>:${p(d.getUTCSeconds())}</small>`}</time></div>`).join("");
  }
  tickClock();
  setInterval(tickClock, 1000);

  // The pulse (the plate look, 2026-11-17): events an hour over the last 7 days, drawn along the
  // bottom of the map; the hours inside the chosen time window are lit. It counts what the list
  // would hold with the window at 7 days (same region, filters and search), by when each event
  // happened (`time`). A click on it picks the shortest window that reaches the hour clicked.
  const PULSE_H = 168;
  let pulseKey = "";
  function renderPulse() {
    const el = document.getElementById("pulse");
    if (!el || !S.data || !el.getClientRects().length) return;  // hidden on phones
    const now = Date.now(), end = Math.ceil(now / HOUR) * HOUR, bins = new Array(PULSE_H).fill(0);
    const was = S.windowH, asOf = S.asOf;
    S.windowH = PULSE_H; S.asOf = 0;  // the bars always show the whole week; only the lit part moves
    let total = 0;
    for (const e of S.data.events) {
      if (!onMap(e) || !passes(e)) continue;
      const i = PULSE_H - 1 - Math.floor((end - 1 - e._t) / HOUR);
      if (i >= 0 && i < PULSE_H) { bins[i]++; total++; }
    }
    S.windowH = was; S.asOf = asOf;
    const till = asOf ? clamp(PULSE_H - Math.round((end - asOf) / HOUR), 0, PULSE_H) : PULSE_H;
    const open = (c) => !isMobile() && document.body.classList.contains(c);
    const wide = window.innerWidth - (isMobile() ? 60 : 64) - (open("show-list") ? listWidth() : 0) - (open("show-layers") ? 320 : 0), key = wide + "|" + bins.join(",") + "|" + was + "|" + end + "|" + till;
    if (key === pulseKey) return;
    pulseKey = key;
    const step = Math.max(2, Math.floor(wide / PULSE_H)), max = Math.max(1, ...bins), W = PULSE_H * step, H = isMobile() ? 26 : 44, lit = Math.max(0, till - was);
    let bars = "", ticks = "";
    bins.forEach((n, i) => {
      if (!n) return;
      const h = Math.max(2, Math.round(Math.sqrt(n / max) * H));
      bars += `<rect x="${i * step}" y="${H - h}" width="${Math.max(1, step - 2)}" height="${h}"${i >= lit && i < till ? ' class="on"' : ""}/>`;
    });
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    for (let i = 0; i < PULSE_H; i++) {
      const t = end - (PULSE_H - i) * HOUR;  // the start of this hour
      if (new Date(t).getUTCHours() === 0) ticks += `<path d="M${i * step - 0.5} ${H + 2}v5"/><text x="${i * step + 6}" y="${H + 14}">${days[new Date(t).getUTCDay()]}</text>`;
    }
    const span = { 6: "6 hours", 24: "24 hours", 72: "3 days", 168: "7 days" }[was];
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H + 16}" width="${W}" height="${H + 16}" role="img" aria-label="Events an hour over the last 7 days: ${total} in all. ${asOf ? `The ${span} up to the replayed moment` : `The last ${span}`} are lit.">
      <rect class="pulse-win" x="${lit * step - 1}" y="0" width="${(till - lit) * step + 1}" height="${H}"/>${asOf ? `<path class="pulse-now" d="M${till * step - 0.5} -6V${H + 5}"/>` : ""}<path class="pulse-base" d="M0 ${H + 0.5}H${W}"/>${bars}<g class="pulse-days">${ticks}</g></svg>`;
  }

  // Tension needles (pipeline/tension.py; the owner, 2026-11-17: "NYT-like needles for tension in
  // each region. It goes up or goes down based on threats, activities and escalation"). One dial
  // per region over the globe: where its last 24 hours fall among its own last 30 days, nudged by
  // the analyst's escalating or de-escalating judgments. Worked out in the pipeline, no model
  // call. The needle glides to a new reading when the data updates, then holds still; the faint
  // tick is the reading a day before. Pointing at a dial (or tapping it on a phone) lists what
  // moved it; a click focuses the map on that region, as the Theaters list does.
  const TN_SHORT = { ukraine: "Ukraine", nato_east: "NATO flank", mideast: "Middle East", horn: "Sudan and Horn",
    drc_sahel: "DRC and Sahel", indopac: "Indo-Pacific", latam: "Latin America" };
  const TN_BANDS = [0, 0.25, 0.6, 0.85, 0.97, 1];  // pipeline/tension.py LEVELS
  const TN_STEP = 0.1;  // a day's change this big shows an arrow
  const needleAngle = (x) => -90 + clamp(Number(x) || 0, 0, 1) * 180;
  function tnArc(a, b, r) {
    const pt = (x) => { const t = Math.PI * (1 - x); return `${(60 + r * Math.cos(t)).toFixed(2)} ${(56 - r * Math.sin(t)).toFixed(2)}`; };
    return `M${pt(a)}A${r} ${r} 0 0 1 ${pt(b)}`;
  }
  const tnRows = () => {
    const t = S.data && S.data.tension;
    return t && Array.isArray(t.regions) ? t.regions.filter((r) => r && r.theater) : [];
  };
  const tnMove = (r) => {
    const d = r.level && r.prev != null ? r.reading - r.prev : 0;
    return d >= TN_STEP ? "up" : d <= -TN_STEP ? "down" : "";
  };
  function dialHtml(r) {
    const bands = TN_BANDS.slice(0, -1).map((a, i) => `<path class="tn-band b${i}" d="${tnArc(a + (i ? 0.006 : 0), TN_BANDS[i + 1] - (i < 4 ? 0.006 : 0), 46)}"/>`).join("");
    const hand = r.level ? `<path class="tn-prev" d="M60 7v6"/><g class="tn-needle"><path d="M60 56L60 15"/></g><circle class="tn-hub" cx="60" cy="56" r="2.6"/>` : "";
    return `<button type="button" class="tn" data-tension="${esc(r.theater)}"><svg viewBox="0 0 120 60" aria-hidden="true">${bands}${hand}</svg>
      <span class="tn-name">${esc(TN_SHORT[r.theater] || r.name || r.theater)}</span><span class="tn-level"></span></button>`;
  }
  function setDial(el, r, glide) {
    const lv = r.level ? r.level.toLowerCase() : "none", move = tnMove(r), sel = S.region === r.theater;
    el.className = `tn lv-${lv}${sel ? " is-sel" : ""}`;
    el.setAttribute("aria-pressed", String(sel));
    el.querySelector(".tn-level").innerHTML = r.level ? `${esc(r.level)}${move ? `<i aria-hidden="true">${move === "up" ? "▲" : "▼"}</i>` : ""}` : "No reading yet";
    el.setAttribute("aria-label", r.level
      ? `${r.name || r.theater}: tension ${r.level}${move === "up" ? ", up on the day before" : move === "down" ? ", down on the day before" : ""}. Judged against this region's own last 30 days.`
      : `${r.name || r.theater}: no tension reading yet, not enough history.`);
    const needle = el.querySelector(".tn-needle"), prev = el.querySelector(".tn-prev");
    if (needle) {
      const to = `rotate(${needleAngle(r.reading)}deg)`;
      if (glide) requestAnimationFrame(() => requestAnimationFrame(() => { needle.style.transform = to; }));
      else needle.style.transform = to;
    }
    if (prev) { prev.style.transform = `rotate(${needleAngle(r.prev)}deg)`; prev.style.opacity = r.prev == null ? "0" : ""; }
  }
  let tnKey = "";
  function renderTension() {
    const box = document.getElementById("tension");
    if (!box) return;
    const rows = tnRows();
    box.hidden = !rows.length;
    if (!rows.length) { tnKey = ""; hideTensionCard(true); return; }
    const key = rows.map((r) => r.theater + (r.level ? "" : "?")).join("|");
    const fresh = key !== tnKey;
    if (fresh) {
      tnKey = key;
      box.innerHTML = rows.map(dialHtml).join("") + `<p class="tn-note">Each region against its own last ${esc(String(S.data.tension.baseline_days || 30))} days</p>`;
      if (isMobile()) layout();
    }
    rows.forEach((r) => {
      const el = box.querySelector(`[data-tension="${CSS.escape(r.theater)}"]`);
      if (el) setDial(el, r, fresh && !reduceMotion);  // a new strip starts upright and swings to its reading
    });
    if (tnCardFor) { const r = rows.find((x) => x.theater === tnCardFor); if (r) fillTensionCard(r); else hideTensionCard(true); }
  }
  // How the day compares with the region's month (the same words as pipeline/share.py compare_words)
  const tnCompare = (pct, days) => pct >= 100 ? `Busier than any of the region's last ${days} days`
    : pct <= 0 ? `Quieter than any of the region's last ${days} days`
    : pct >= 45 && pct <= 55 ? `About a usual day for the region over its last ${days} days`
    : pct > 55 ? `Busier than ${pct}% of the region's last ${days} days` : `Quieter than ${100 - pct}% of the region's last ${days} days`;
  function tensionCardHtml(r) {
    const byId = new Map(S.data.events.map((e) => [e.id, e]));
    const days = r.days || 30;
    if (!r.level) return `<p class="intel-kicker">Tension</p><h3>${esc(r.name || r.theater)}</h3><p class="tc-line">No reading yet: a needle needs at least 10 days of this region's history to compare with (${days} so far).</p>`;
    const pct = Math.round((r.raw != null ? r.raw : r.reading) * 100);
    const lead = tnCompare(pct, days);
    const move = tnMove(r);
    const sign = (x) => (x > 0 ? `+${x.toFixed(1)}` : `−${Math.abs(x).toFixed(1)}`);
    const rows = (r.reasons || []).map((x) => {
      const e = byId.get(x.id);
      if (!e) return "";
      return `<li><button type="button" data-id="${esc(e.id)}">${eventIcon(e)}<span><b>${esc(typeLabel(e))}</b> ${esc(e.place || "")}<small>${esc(STATUS[e.status].label)} · severity ${esc(String(e.severity))}${x.why === "calming step" || x.why === "pullback" ? ` · ${esc(x.why)}` : ""}</small></span><em class="${x.points < 0 ? "is-down" : ""}">${sign(x.points)}</em></button></li>`;
    }).join("");
    const judged = (r.analyst || []).map((j) => `<li class="tc-an"><span aria-hidden="true">${j.trend === "escalating" ? "▲" : "▼"}</span><span>The analyst judges it ${esc(j.trend)}: ${esc(j.headline)}</span><em class="${j.trend === "escalating" ? "" : "is-down"}">${j.trend === "escalating" ? "up" : "down"}</em></li>`).join("");
    return `<p class="intel-kicker">Tension · last ${esc(String(S.data.tension.window_hours || 24))} hours</p>
      <h3>${esc(r.name || r.theater)} <span class="tc-level lv-${esc(r.level.toLowerCase())}">${esc(r.level)}</span></h3>
      <p class="tc-line">${esc(lead)}${move ? `; ${move === "up" ? "up" : "down"} on the day before` : ""}. ${r.events} ${r.events === 1 ? "event" : "events"} in the last day, scoring ${esc(String(r.score))} against a usual ${esc(String(r.usual))}.</p>
      <p class="tc-share"><button class="linkish" type="button" data-tn-copy="${esc(r.theater)}">Copy link to this needle</button>
        <a class="linkish" href="${esc(needleLink(r.theater))}" data-tn-link hidden>Open share link</a></p>
      ${canHover() ? "" : `<button type="button" class="tc-focus" data-tn-focus="${esc(r.theater)}">${S.region === r.theater ? "Show worldwide" : "Focus the map on this region"}</button>`}
      ${rows || judged ? `<p class="tc-h">What moved it</p><ul class="tc-rows">${rows}${judged}</ul>` : ""}
      <p class="tc-how">Attacks and fighting count most, buildups, incursions and threats less; ceasefires, talks and pullbacks count against. Weighted by severity and confidence. Compared only with this region's own past, not with other regions.</p>`;
  }
  let tnCardFor = null, tnHide = 0;
  function fillTensionCard(r) {
    const card = $("#tensionCard");
    card.innerHTML = tensionCardHtml(r);
    const dial = document.querySelector(`#tension [data-tension="${CSS.escape(r.theater)}"]`);
    if (!dial) return;
    const b = dial.getBoundingClientRect(), w = Math.min(330, window.innerWidth - 20);
    card.style.width = `${w}px`;
    card.style.left = `${clamp(b.left + b.width / 2 - w / 2, 10, window.innerWidth - w - 10)}px`;
    card.style.top = `${Math.round((isMobile() ? document.getElementById("tension").getBoundingClientRect().bottom : b.bottom) + 6)}px`;
  }
  function showTensionCard(id) {
    clearTimeout(tnHide);
    const r = tnRows().find((x) => x.theater === id);
    if (!r) return;
    tnCardFor = id;
    fillTensionCard(r);
    $("#tensionCard").hidden = false;
    document.querySelectorAll("#tension .tn").forEach((x) => x.classList.toggle("is-open", x.dataset.tension === id));
  }
  function hideTensionCard(now) {
    clearTimeout(tnHide);
    const go = () => {
      tnCardFor = null;
      $("#tensionCard").hidden = true;
      document.querySelectorAll("#tension .tn.is-open").forEach((x) => x.classList.remove("is-open"));
    };
    if (now) go(); else tnHide = setTimeout(go, 300);
  }
  function wireTension() {
    const box = $("#tension"), card = $("#tensionCard");
    box.addEventListener("pointerover", (ev) => {
      if (ev.pointerType !== "mouse") return;
      const d = ev.target.closest(".tn");
      if (d && d.dataset.tension !== tnCardFor) showTensionCard(d.dataset.tension); else if (d) clearTimeout(tnHide);
    });
    box.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hideTensionCard(); });
    card.addEventListener("pointerenter", () => clearTimeout(tnHide));
    card.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hideTensionCard(); });
    // keyboard focus shows it too (a tap also focuses the dial: that is the click's business, below)
    box.addEventListener("focusin", (ev) => { const d = ev.target.closest(".tn"); if (d && d.matches(":focus-visible")) showTensionCard(d.dataset.tension); });
    let openAtDown = null;
    box.addEventListener("pointerdown", () => { openAtDown = tnCardFor; });
    box.addEventListener("focusout", (ev) => { if (!card.contains(ev.relatedTarget) && !box.contains(ev.relatedTarget)) hideTensionCard(); });
    box.addEventListener("click", (ev) => {
      const d = ev.target.closest(".tn");
      if (!d) return;
      const id = d.dataset.tension;
      // a phone's first tap shows what moved it; the card's own button focuses the map
      if (!canHover() && openAtDown !== id) { openAtDown = id; showTensionCard(id); return; }
      hideTensionCard(true);
      selectRegion(S.region === id ? "world" : id);
    });
    card.addEventListener("click", (ev) => {
      const c = ev.target.closest("[data-tn-copy]");
      if (c) { copyLink(needleLink(c.dataset.tnCopy), c, card.querySelector("[data-tn-link]"), "Needle link copied"); return; }
      const f = ev.target.closest("[data-tn-focus]");
      if (f) { hideTensionCard(true); selectRegion(S.region === f.dataset.tnFocus ? "world" : f.dataset.tnFocus); return; }
      const b = ev.target.closest("[data-id]");
      if (b) { hideTensionCard(true); S.lastFocus = b.dataset.id; select(b.dataset.id, true); }
    });
    document.addEventListener("pointerdown", (ev) => { if (tnCardFor && !box.contains(ev.target) && !card.contains(ev.target)) hideTensionCard(true); });
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && tnCardFor) hideTensionCard(true); }, true);
    box.addEventListener("scroll", () => { if (tnCardFor) hideTensionCard(true); }, { passive: true });
  }

  let tallyWas = null;
  function renderTally(events) {
    const span = { 6: "6 hours", 24: "24 hours", 72: "3 days", 168: "7 days" }[S.windowH];
    const fighting = events.filter(onMap);
    const now = [fighting.length, fighting.filter((e) => e.status === "corroborated").length];
    $("#tally").innerHTML = `<span class="stat"><strong>${now[0]}</strong><span>Mapped events <small>${span}</small></span></span><span class="stat"><strong>${now[1]}</strong><span>Corroborated <small>Independent evidence</small></span></span>`;
    // counts tick up or down to their new values
    if (tallyWas && !reduceMotion && (tallyWas[0] !== now[0] || tallyWas[1] !== now[1])) {
      const els = [...$("#tally").querySelectorAll("strong")], from = tallyWas.slice(), t0 = performance.now();
      els.forEach((el) => el.classList.add("ticked"));
      const run = (t) => {
        const k = Math.min(1, (t - t0) / 650), e = 1 - Math.pow(1 - k, 3);
        els.forEach((el, i) => { el.textContent = String(Math.round(from[i] + (now[i] - from[i]) * e)); });
        if (k < 1) requestAnimationFrame(run); else setTimeout(() => els.forEach((el) => el.classList.remove("ticked")), 300);
      };
      requestAnimationFrame(run);
    }
    tallyWas = now;
  }

  // ------------------------------------------------------------------ feed and side lists
  function itemHtml(e, names) {
    const extra = [];
    if (hasFollowup(e)) extra.push(`Updated ${ago(e._tu)}`);
    if (e.alert) extra.push(alertsText(e));
    if ((e.wave || e.alert) && e.targets.length) extra.push(`${e.targets.length} ${e.targets.length === 1 ? "location" : "locations"}`);
    if (e.wave && e.launched) extra.push(`${e.launched} launched`);
    if (e.legal_basis) extra.push("Legal basis stated");
    return `<li><button class="item sev-${e.severity}${isNew(e) ? " is-new" : ""}${S.arrived && S.arrived.has(e.id) ? " arrive" : ""}" type="button" data-id="${esc(e.id)}" ${e.id === (S.selectedId || S.boxId) ? 'aria-current="true"' : ""}>
      ${eventIcon(e)}
      <span>
        <span class="item-meta"><span class="item-type">${esc(typeLabel(e))}</span><span class="item-place">${esc(metaLine(e))}</span><time datetime="${esc(e.time)}">${esc(S.asOf ? new Date(e._t).toISOString().slice(11, 16) : agoShort(e._t))}</time></span>
        <span class="item-summary">${esc(e.summary)}</span>
        <span class="item-foot"><span class="conf-text conf-${STATUS[e.status].conf}">${esc(STATUS[e.status].label)}</span><span>${esc(names[e.theater] || e.theater)}</span>
          ${extra.map((x) => `<span>${esc(x)}</span>`).join("")}<span>${e.sources_count} ${e.sources_count === 1 ? "source" : "sources"}</span></span>
      </span></button></li>`;
  }

  // Regional analysis (pipeline/analyst.py): what is changing in each region, machine-written from
  // the map's own events, independent of the filters. Confidence comes from the cited events.
  const TREND = { escalating: ["▲", "Escalating"], "de-escalating": ["▼", "De-escalating"], shifting: ["◆", "Shifting"], steady: ["●", "Steady"] };
  const CONF_WORDS = { higher: "Higher confidence", moderate: "Moderate confidence", low: "Low confidence" };
  // Keep the overview geographically varied. All judgments remain in the regional disclosure.
  function briefHighlights(regions, byId) {
    const confidence = { higher: 2, moderate: 1, low: 0 };
    const latest = (j) => Math.max(0, ...(j.ids || []).map((id) => byId.get(id)?._t || 0));
    const compare = (a, b) => Number(b.trend !== "steady") - Number(a.trend !== "steady")
      || (confidence[b.confidence] || 0) - (confidence[a.confidence] || 0) || latest(b) - latest(a);
    return regions.flatMap((region) => {
      const judgment = [...(region.judgments || [])].sort(compare)[0];
      return judgment ? [{ region, judgment }] : [];
    }).sort((a, b) => compare(a.judgment, b.judgment)).slice(0, 3);
  }
  // ------------------------------------------------------------------ intelligence brief
  // The owner, 2026-10-13: "the situation brief is not very helpful ... make it more helpful but
  // also not overwhelming ... Allow each country to be clickable so you can see the most recent
  // developments within it. Call it intelligence brief and it replaces the list". The brief slides
  // in where the list is (in the detail panel); a click away (bare sea, empty space, Escape, Back)
  // brings the list back. Built in the page from the map's own events, front-line places, carriers
  // and the regional analyst's judgments: no model call, no new data.
  const BRIEF_ROWS = 6;
  const ISO_ALPHA = new Map([...ISO_NUM].map(([a, n]) => [n, a]));
  const CRIMEA_BOX = [32.4, 44.3, 36.7, 46.3];  // drawn inside Russia by the globe's shapes; Ukraine's
  let shapeIndex = null;
  function countryAt(lat, lng) {
    if (!landShapes.length) return null;
    // shapes crossing the 180th meridian (Russia, Fiji) jump from +180 to -180; they are tested
    // with western longitudes moved past 180
    const unwrap = (poly) => poly.map((ring) => ring.map(([x, y]) => [x < 0 ? x + 360 : x, y]));
    if (!shapeIndex) shapeIndex = landShapes.filter((f) => ISO_ALPHA.has(String(f.id))).map((f) => ({
      iso: ISO_ALPHA.get(String(f.id)),
      polys: f.geometry.coordinates.map((poly) => { const b = polyBox(poly); return b[2] - b[0] > 300 ? { poly: unwrap(poly), wrap: true } : { poly }; }),
    }));
    for (const { iso, polys } of shapeIndex) {
      for (const { poly, wrap } of polys) {
        const x = wrap && lng < 0 ? lng + 360 : lng;
        const b = polyBox(poly);
        if (x < b[0] || x > b[2] || lat < b[1] || lat > b[3] || !inPoly(poly, x, lat)) continue;
        const crimea = iso === "RU" && lng >= CRIMEA_BOX[0] && lng <= CRIMEA_BOX[2] && lat >= CRIMEA_BOX[1] && lat <= CRIMEA_BOX[3];
        return crimea ? "UA" : iso;
      }
    }
    return null;
  }
  const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const weight = (e) => 3 * e.severity + STATUS[e.status].rank + (isNew(e) ? 1 : 0) + Math.log10(1 + magnitude(e));
  // the analyst's machinery, shared by the region and country briefs
  function analysisParts(byId) {
    const cites = (ids) => {
      const found = (ids || []).filter((i) => byId.has(i));
      return found.length ? `<span class="cites">${found.map((i) => {
        const e = byId.get(i);
        const label = (e.place || typeLabel(e)).split(",")[0].slice(0, 22);
        return `<button class="cite" type="button" data-event="${esc(i)}" title="Open: ${esc(e.summary)}">${esc(label)}</button>`;
      }).join("")}</span>` : "";
    };
    const basis = (t) => [t.corroborated && `${t.corroborated} corroborated`, t.single_source && `${t.single_source} single-source`,
      t.claimed && `${t.claimed} one-sided ${t.claimed === 1 ? "claim" : "claims"}`,
      t.tracked && `${t.tracked} tracked ${t.tracked === 1 ? "flight" : "flights"}`].filter(Boolean).join(", ");
    // flights the judgment cites: what each aircraft's transponder showed, linked to it on adsb.lol
    const flown = (list) => (list || []).length ? `<span class="cites">${list.map((f) =>
      `<a class="cite cite-flight" href="${esc(safeUrl(f.url))}" target="_blank" rel="noopener noreferrer" title="${esc(f.what)}">${esc(f.label)}</a>`).join("")}</span>` : "";
    const judgmentHtml = (j, compact = false) => {
      const [mark, word] = TREND[j.trend] || TREND.steady;
      return `<div class="an-item trend-${esc(j.trend)}">
        <p class="an-head"><span class="an-trend"><span aria-hidden="true">${mark}</span> ${esc(word)}</span><b>${esc(j.headline)}</b></p>
        ${!compact && j.text ? `<p class="an-text">${esc(j.text)}</p>` : ""}
        <p class="an-foot"><span class="an-conf conf-${esc(j.confidence)}">${esc(CONF_WORDS[j.confidence] || "Low confidence")}</span>${basis(j.tally || {}) ? `<span>Based on ${esc(basis(j.tally || {}))}</span>` : ""}${cites(j.ids)}${flown(j.flights)}</p>
      </div>`;
    };
    return { judgmentHtml };
  }
  // Activity in a set of events: the last 24 hours against the daily average of the days before.
  function tempo(list) {
    const now = Date.now();
    const day = list.filter((e) => e._t >= now - DAY);
    const before = list.filter((e) => e._t < now - DAY && e._t >= now - 7 * DAY);
    const avg = before.length / 6;
    const dir = day.length >= Math.max(3, 1.5 * avg) ? "up" : avg >= 2 && day.length <= 0.5 * avg ? "down" : "same";
    return { day, avg, dir };
  }
  const TEMPO_MARK = { up: ["▲", "Busier than usual"], down: ["▼", "Quieter than usual"], same: ["●", "About the usual pace"] };
  const topKinds = (list, n = 2) => {
    const c = {};
    list.forEach((e) => { const k = typeLabel(e); c[k] = (c[k] || 0) + 1; });
    return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, n);
  };
  const devRow = (e) => `<li><button class="bf-row" type="button" data-event="${esc(e.id)}">${eventIcon(e)}
    <span><span class="bf-meta"><b>${esc(typeLabel(e))}</b> ${esc(e.place || "")}<time>${esc(agoShort(e._t))}</time></span>
    <span class="bf-sum">${esc(e.summary)}</span>
    <span class="bf-conf conf-text conf-${STATUS[e.status].conf}">${esc(STATUS[e.status].label)}${e.possibly_old ? " · possibly an old story" : ""}</span></span></button></li>`;
  const briefShell = (kicker, title, sub, body) => `<section class="intel" aria-labelledby="intelTitle">
      <p class="intel-kicker">${esc(kicker)}</p><h3 id="intelTitle">${esc(title)}</h3>
      <p class="intel-sub">${sub}</p>${body}
      <p class="brief-note">Compiled from this map's own events. Open the reports behind an item before relying on it.</p></section>`;

  // US tanker watch (pipeline/tankers.py): crossings toward Europe and the Middle East against past weeks.
  // Tracked and reported tankers are separate measures, shown separately.
  const TANKER_SCOPES = ["world", "mideast", "nato_east"];
  const tankersUnusual = () => !!S.data.tankers && TANKER_SCOPES.includes(S.region || "world") && ["raised", "massive", "reported"].includes(S.data.tankers.level);
  function tankerHtml(byId) {
    const t = S.data && S.data.tankers;
    if (!t || !TANKER_SCOPES.includes(S.region || "world")) return "";
    const n = t.counts || {}, usual = t.usual || {}, top = t.highest || {};
    const row = (k, name) => `<tr><th scope="row">${name}</th><td>${esc(String(n[k] ?? 0))}</td><td>${esc(String(usual[k] ?? "–"))}</td><td>${esc(String(top[k] ?? "–"))}</td></tr>`;
    const reports = (t.reports || []).filter((r) => byId.has(r.id)).slice(0, 3);
    const old = Date.now() - Date.parse(t.checked) > 3 * HOUR;
    return `<h4>US aerial tankers <span class="note">last 3 days</span></h4>
      <p class="tk-level tk-${esc(old ? "none" : t.level || "none")}">${esc(old ? "Tracking out of date" : t.label)}</p>
      <table class="tk-table"><thead><tr><th scope="col">Tracked aircraft</th><th scope="col">Now</th><th scope="col">Usual</th><th scope="col">Most</th></tr></thead>
        <tbody>${row("east", "Americas to Europe or Middle East")}${row("west", "Back to the Americas")}${row("gulf", "Into the Middle East")}</tbody></table>
      ${(t.precedents || []).length ? `<p class="brief-note">For scale, crossings to Europe or the Middle East peaked at ${t.precedents.map((p) => `${esc(String(p.east))} in the 3 days to ${esc(new Date(p.date + "T00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }))}`).join(" and ")}, before the US strikes on Iran.</p>` : ""}
      ${!old && t.enough === false ? `<p class="brief-note">Only ${esc(String(t.hours_covered))} of the last 72 hours have tracking data, so these counts may be low.</p>` : ""}
      ${old ? `<p class="brief-note">Tracking last updated ${esc(ago(Date.parse(t.checked)))}.</p>` : ""}
      ${reports.length ? `<p class="brief-note">Also reported, counted separately:</p><ol class="brief-highlights">${reports.map((r) => devRow(byId.get(r.id))).join("")}</ol>` : ""}
      <p class="brief-note">Tankers can fly with trackers off, so real numbers may be higher. This shows where they went, not why. Usual and most: the past ${esc(String(t.baseline_windows || 0))} three-day periods. <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noopener noreferrer">Flight data: adsb.lol contributors</a>.</p>`;
  }

  // The brief for the world, or the selected region: the analyst's lead judgments, then where it is busiest.
  function worldBriefHtml() {
    const a = (S.data && S.data.analysis) || {};
    const byId = new Map(S.data.events.map((e) => [e.id, e]));
    const { judgmentHtml } = analysisParts(byId);
    const scope = selectedRegion()?.name || "Worldwide";
    const regions = (a.regions || []).filter((r) => theaterShown(r.theater) && (r.judgments || []).length);
    const highlights = briefHighlights(regions, byId);
    const live = S.data.events.filter((e) => !e._archived && e.country && theaterShown(e.theater));
    const byCountry = new Map();
    live.forEach((e) => { if (!byCountry.has(e.country)) byCountry.set(e.country, []); byCountry.get(e.country).push(e); });
    const hot = [...byCountry].map(([iso, list]) => ({ iso, ...tempo(list) })).filter((h) => h.day.length)
      .sort((x, y) => y.day.length - x.day.length).slice(0, 8);
    const lead = highlights.length ? `<ol class="brief-highlights">${highlights.map(({ region, judgment }) => `<li>
      <span class="an-name">${esc(region.name)}</span>${judgmentHtml(judgment, true)}</li>`).join("")}</ol>`
      : `<p class="an-empty">No clear change in the last ${esc(a.window_hours || 6)} hours.</p>`;
    const hotHtml = hot.length ? `<ol class="bf-hot">${hot.map((h) => {
      const [mark, word] = TEMPO_MARK[h.dir];
      return `<li><button type="button" data-country="${esc(h.iso)}"><span class="bf-name">${esc(countryName(h.iso))}</span>
        <span class="bf-tempo t-${h.dir}" title="${esc(word)}"><span aria-hidden="true">${mark}</span> ${h.day.length}</span>
        <span class="bf-kind">${esc(topKinds(h.day, 1).map(([k]) => k).join(""))}</span></button></li>`;
    }).join("")}</ol>` : '<p class="an-empty">Nothing reported in the last 24 hours.</p>';
    const body = regions.map((r) => `<div class="an-region"><span class="an-name">${esc(r.name)}</span>${r.judgments.map((j) => judgmentHtml(j)).join("")}</div>`).join("");
    const written = Date.parse(a.generated_at);
    return briefShell("Intelligence brief", scope,
      `${Number.isFinite(written) ? `Assessment written ${esc(ago(written))}` : "No assessment yet"} · counts for the last 24 hours`,
      `<h4>Bottom line</h4>${lead}
      ${Number.isFinite(written) && Date.now() - written > 3 * HOUR ? '<p class="brief-stale" role="status">This assessment is over 3 hours old.</p>' : ""}
      ${tankerHtml(byId)}
      <h4>Where it is busiest <span class="note">events, last 24 h · ▲ busier than the week before</span></h4>${hotHtml}
      <p class="brief-note">Click a country here or on the globe for its own brief.</p>
      ${regions.length ? `<details class="brief-disclosure"><summary>Full regional assessment (${regions.reduce((n, r) => n + r.judgments.length, 0)})</summary>${body}</details>` : ""}
      <details class="brief-disclosure"><summary>How this is made</summary>
        <p class="brief-note">The assessment is machine-written from this map's events${a.by ? ` by ${esc(a.by)}` : ""}, at most hourly, over the last ${esc(a.window_hours || 6)} hours against the ${esc(a.context_days || 3)} days before. Its confidence comes from the cited events and tracked flights, never from the model. Counts and lists are this map's events by where they happened.</p></details>
      ${a.flight_credit ? `<p class="brief-note"><a href="${esc(safeUrl(a.flight_credit.url || "https://opendatacommons.org/licenses/odbl/1-0/"))}" target="_blank" rel="noopener noreferrer">${esc(a.flight_credit.text || "Flight data: adsb.lol contributors")}</a>.</p>` : ""}`);
  }

  // The brief for one country: pace, the main developments, the front line, who else is involved.
  function countryBriefHtml(iso) {
    const name = countryName(iso);
    const now = Date.now();
    const all = S.data.events.filter((e) => !e._archived);
    const here = all.filter((e) => e.country === iso);
    const t = tempo(here);
    const recent = here.filter((e) => e._t >= now - S.windowH * HOUR);
    const pool = recent.length ? recent : here;
    const top = [...pool].sort((a, b) => weight(b) - weight(a) || b._t - a._t).slice(0, BRIEF_ROWS);
    const span = { 6: "6 hours", 24: "24 hours", 72: "3 days", 168: "7 days" }[S.windowH];
    // bottom line, in words from the counts
    const [mark, word] = TEMPO_MARK[t.dir];
    const kinds = topKinds(t.day, 2).map(([k, n]) => `${k.toLowerCase()} (${n})`).join(" and ");
    const corro = t.day.filter((e) => e.status === "corroborated").length;
    const line = t.day.length
      ? `<p class="bf-line"><span class="bf-tempo t-${t.dir}"><span aria-hidden="true">${mark}</span> ${esc(word)}.</span> ${esc(plural(t.day.length, "event"))} in the last 24 hours, against about ${esc(String(Math.round(t.avg)))} a day over the week before. Most reported: ${esc(kinds)}. ${esc(String(corro))} corroborated.</p>`
      : `<p class="bf-line">Nothing reported here in the last 24 hours${here.length ? `; ${esc(plural(here.length, "event"))} in the past week` : ""}.</p>`;
    // the analyst's judgments that cite events in this country
    const byId = new Map(S.data.events.map((e) => [e.id, e]));
    const { judgmentHtml } = analysisParts(byId);
    const judged = ((S.data.analysis && S.data.analysis.regions) || []).flatMap((r) => r.judgments || [])
      .filter((j) => (j.ids || []).some((i) => byId.get(i)?.country === iso)).slice(0, 2);
    // front line: confirmed changes, fighting inside, captures only claimed
    const places = ((S.data.frontline && S.data.frontline.places) || []).filter((p) => p.country === iso);
    const fresh = (p) => Date.parse(p.last || p.since || 0) >= now - 7 * DAY;
    const taken = places.filter((p) => p.changed && p.previous && p.holder !== p.previous && p.status === "assessed").slice(0, 5);
    const fighting = places.filter((p) => p.status === "contested" && fresh(p)).slice(0, 6);
    const claimed = places.filter((p) => p.status === "claimed" && fresh(p) && p.previous && p.holder !== p.previous).slice(0, 5);
    const day = (iso8601) => (iso8601 ? new Date(iso8601).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" }) : "");
    const front = taken.length || fighting.length || claimed.length ? `<h4>Front line <span class="note">this site's assessment</span></h4><ul class="bf-list">
      ${taken.map((p) => `<li><b>${esc(p.name)}</b>: taken by ${esc(p.holder_name || "")} from ${esc(p.previous_name || "")}${p.since ? `, ${esc(day(p.since))}` : ""} <span class="note">confirmed</span></li>`).join("")}
      ${claimed.map((p) => `<li><b>${esc(p.name)}</b>: ${esc(p.holder_name || "a side")} says it took it <span class="note">claim only</span></li>`).join("")}
      ${fighting.length ? `<li><b>Fighting inside</b>: ${esc(fighting.map((p) => p.name).join(", "))}</li>` : ""}</ul>` : "";
    // who else: attackers here, and this country's attacks elsewhere
    const week = all.filter((e) => e._t >= now - 7 * DAY);
    const tally = (list, key) => { const c = {}; list.forEach((e) => { const k = key(e); if (k && k !== iso) c[k] = (c[k] || 0) + 1; }); return Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, 4); };
    const by = tally(week.filter((e) => e.country === iso && e.attacker), (e) => e.attacker);
    const abroad = tally(week.filter((e) => e.attacker === iso && e.country !== iso), (e) => e.country);
    const chips = (list) => list.map(([c, n]) => `<button class="cite" type="button" data-country="${esc(c)}">${esc(countryName(c))} ${n}</button>`).join("");
    const involved = by.length || abroad.length ? `<h4>Involved <span class="note">last 7 days</span></h4>
      ${by.length ? `<p class="bf-inv"><span>Attacks here, as reported, by</span>${chips(by)}</p>` : ""}
      ${abroad.length ? `<p class="bf-inv"><span>${esc(name)}'s reported attacks elsewhere</span>${chips(abroad)}</p>` : ""}` : "";
    // carriers within reach
    const ships = S.fleet.filter((c) => !c.at_home && carrierNear(c, iso));
    const fleetHtml = ships.length ? `<h4>US carriers within 1,500 km</h4><ul class="bf-list">${ships.map((c) =>
      `<li><button class="linkish" type="button" data-hull="${esc(c.hull)}">${esc(c.name)}</button>, ${esc(c.place || "")}${c._asOf ? ` <span class="note">as of ${esc(fmtDay(c._asOf))}</span>` : ""}</li>`).join("")}</ul>` : "";
    return briefShell("Intelligence brief", name, `Events placed in ${esc(name)} · developments over the last ${esc(recent.length ? span : "7 days")}`,
      `<h4>Bottom line</h4>${line}
      ${judged.length ? `<h4>Assessment</h4>${judged.map((j) => judgmentHtml(j)).join("")}` : ""}
      <h4>Main developments <span class="note">most serious and best confirmed first</span></h4>
      ${top.length ? `<ul class="bf-rows">${top.map(devRow).join("")}</ul>` : '<p class="an-empty">No events placed here this week.</p>'}
      ${front}${involved}${fleetHtml}`);
  }

  // A short line at the top of the list that opens the brief.
  function briefTeaser() {
    // A brief covers all events, never just a search's results (a review the owner passed on,
    // 2026-10-16: the "Worldwide" brief stayed above search results as if it were about them).
    const searching = !!String(S.query || "").trim();
    if (S.country) return `<li class="brief-teaser"><button type="button" data-brief="${esc(S.country)}"><span class="intel-kicker">Intelligence brief</span>
      <span class="bt-line">${esc(countryName(S.country))} · ${searching ? "all its events, not only this search" : "pace, main developments, who is involved"}</span>
      <span class="bt-go" aria-hidden="true">›</span></button></li>`;
    if (S.region === null || !S.data) return "";
    const a = S.data.analysis || {};
    const regions = (a.regions || []).filter((r) => theaterShown(r.theater));
    const moving = regions.flatMap((r) => r.judgments || []).filter((j) => j.trend && j.trend !== "steady").length;
    const scope = selectedRegion()?.name || "Worldwide";
    return `<li class="brief-teaser"><button type="button" data-brief><span class="intel-kicker">Intelligence brief</span>
      <span class="bt-line">${esc(scope)}${searching ? " · all events, not only this search" : `${moving ? ` · ${esc(plural(moving, "development"))} changing` : ""}${tankersUnusual() ? " · US tankers" : ""} · where it is busiest`}</span>
      <span class="bt-go" aria-hidden="true">›</span></button></li>`;
  }

  function openBrief(target, refresh = false) {
    if (!S.data) return;
    if (S.asOf) leaveReplayFor("Briefs cover today");  // never beside a past map
    if (!refresh) { closeFly(); hotEvent(null); stopLaunches(); stopRouteBurst(); }
    S.selectedId = null; S.selectedHull = null; S.selectedFlow = null;
    S.brief = target;
    if (target.iso && !refresh) focusCountry(target.iso);
    const num = target.iso ? Number(ISO_NUM.get(target.iso)) : null;
    if (S.briefNum !== num) { S.briefNum = num; paintLand(); }
    showDetail(target.iso ? countryBriefHtml(target.iso) : worldBriefHtml(), refresh);
    $("#detail").classList.add("is-brief");
    $("#detail").querySelectorAll("[data-country]").forEach((b) => b.addEventListener("click", () => openBrief({ iso: b.dataset.country })));
    $("#detail").querySelectorAll("[data-hull]").forEach((b) => b.addEventListener("click", () => selectCarrier(b.dataset.hull, true)));
    if (!refresh) render();
  }

  // One tap over the list: all, new, most serious, corroborated. Each says how many it would show.
  const QUICK = [["", "All"], ["new", "New"], ["serious", "Most serious"], ["confirmed", "Corroborated"]];
  function renderQuick() {
    const box = $("#quick");
    if (!box || !S.data) return;
    const was = S.quick;
    S.quick = "";
    const all = S.data.events.filter((e) => passes(e));
    S.quick = was;
    box.innerHTML = QUICK.filter(([k]) => k !== "new" || !S.asOf).map(([k, label]) => `<button type="button" data-quick="${k}" aria-pressed="${k === was}"${k === "new" ? ` title="${lastSeen ? "Since your last visit, and the last hour" : "In the last hour"}"` : ""}>${label} <b>${all.filter((e) => quickMatch(e, k)).length}</b></button>`).join("");
  }
  // Places a search names: a region, country, carrier or city to go straight to, listed over the events.
  let countryNames = null;
  function jumpTargets(query) {
    const q = String(query || "").trim().toLowerCase();
    if (q.length < 2) return [];
    if (!countryNames) countryNames = [...ISO_NUM.keys()].map((iso) => [iso, countryName(iso)]);
    const out = [], at = (name) => { const n = name.toLowerCase(); return n.startsWith(q) ? 0 : n.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(q)) ? 1 : -1; };
    const add = (kind, id, name) => { const rank = at(name); if (rank >= 0) out.push({ kind, id, name, rank }); };
    S.theaters.filter((t) => t.listed !== false).forEach((t) => add("Region", t.id, t.name));
    countryNames.forEach(([iso, name]) => add("Country", iso, name));
    S.fleet.forEach((c) => add("Carrier", c.hull, c.short || c.name));
    const seen = new Set();
    for (const list of Object.values(CITIES)) for (const c of list) if (!seen.has(c[0])) { seen.add(c[0]); add("City", c[0], c[0]); }
    return out.sort((a, b) => a.rank - b.rank).slice(0, 4);
  }
  const jumpHtml = () => jumpTargets(S.query).map((j) => `<li class="jump"><button type="button" data-jump="${esc(j.kind)}" data-jump-id="${esc(j.id)}"><span class="jump-k">${esc(j.kind)}</span><span>${esc(j.name)}</span><span aria-hidden="true">↗</span></button></li>`).join("");
  function jumpTo(kind, id) {
    clearTimeout(searchTimer);
    clearTimeout(searchGlobeTimer);
    $("#search").value = ""; S.query = "";
    if (isMobile()) { $("#search").blur(); setSheet(1); }
    if (kind === "Region") selectRegion(id);
    else if (kind === "Country") openBrief({ iso: id });
    else if (kind === "Carrier") selectCarrier(id, true);
    else {
      const c = Object.values(CITIES).flat().find((x) => x[0] === id);
      if (c) zoomTo(c[1], c[2], 0.5);
      renderSoon();
    }
  }
  // Headings in the latest list, so a long day reads in stretches.
  function whenLabel(t, now) {
    const h = (now - t) / HOUR;
    if (h < 1) return S.asOf ? "The hour before" : "Last hour";
    if (h < 3) return S.asOf ? "1 to 3 hours before" : "1 to 3 hours ago";
    if (h < 6) return S.asOf ? "3 to 6 hours before" : "3 to 6 hours ago";
    if (h < 12) return S.asOf ? "6 to 12 hours before" : "6 to 12 hours ago";
    if (h < 24) return S.asOf ? "12 to 24 hours before" : "12 to 24 hours ago";
    return new Date(t).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  }
  // The list's own order, for the headings and for stepping from one open event to the next.
  // Most serious first, strictly: severity, then what was done before what was said, then how well
  // confirmed, then how many sources report it, then newest (the owner, 2026-12-28, when four dead in
  // Kyiv came before the US attack on Cuba, both severity 3, only for being an hour newer). A possibly
  // old story goes to the end.
  const bySeverity = (evs) => [...evs].sort((a, b) => !!a.possibly_old - !!b.possibly_old || b.severity - a.severity
    || isDiplomacy(a) - isDiplomacy(b) || CONF_RANK[b.status] - CONF_RANK[a.status] || (b.sources_count || 0) - (a.sources_count || 0) || b._t - a._t);
  const feedOrder = (events) => (S.feedSort === "important" ? bySeverity(events) : events);

  const FEED_PAGE = 250;  // the list is built in pages; a busy week has 1,000+ events
  function renderFeed(events) {
    const list = $("#feedList");
    const names = Object.fromEntries(S.theaters.map((t) => [t.id, t.name]));
    const top = jumpHtml() + (S.asOf ? "" : briefTeaser());  // the brief is about now, not a replayed moment
    renderQuick();
    $("#feedCount").textContent = `${events.length}`;
    if ($("#listN")) $("#listN").textContent = `${events.length}`;
    $("#feedTitle").textContent = S.asOf ? "Replay" : S.feedSort === "important" ? "Most serious" : "Latest";
    if (!events.length) {
      if (S.quick || S.asOf) {
        list.innerHTML = top + `<li class="empty"><strong>${S.quick === "new" ? "Nothing new here since your last visit." : "Nothing here."}</strong>${S.asOf ? "No events match at this moment of the replay." : "Choose All to see every event in the time window."}</li>`;
        return;
      }
      if (S.country) {
        list.innerHTML = top + `<li class="empty"><strong>Nothing involving ${esc(countryName(S.country))} in the ${esc(windowText())}.</strong>Widen the time window, or show more event types or confidence levels.</li>`;
        return;
      }
      if (S.region === null) {
        list.innerHTML = '<li class="empty"><strong>All regions are hidden.</strong>Choose a theater or Worldwide to show events.</li>';
        return;
      }
      list.innerHTML = top + (S.data.events.length
        ? `<li class="empty"><strong>Nothing matches these filters.</strong>Widen the time window, choose Worldwide, or show more event types or confidence levels.</li>`
        : `<li class="empty"><strong>No events in the last 7 days yet.</strong>The pipeline is running. New events appear here as sources report them.</li>`);
      return;
    }
    // Newest first, or with "Important first" (a review the owner passed on, 2026-10-16: routine
    // diplomacy and procurement led the list beside attacks) the most serious and best confirmed
    // first, newest first among equals. Either way only the events in the time window.
    const ordered = feedOrder(events);
    const shown = ordered.slice(0, S.feedLimit);
    // The counts add up (a review the owner passed on, 2026-10-16: "160 plotted and 140 omitted,
    // while the feed count is 311"): moves of arms or forces are drawn as routes, not markers.
    const routes = Math.max(0, events.length - mapCandidates);
    // One line, opened for the reasons, so it doesn't push the first event off a phone's screen.
    const capNote = mapLeftOut ? `<li class="map-note"><details><summary>The map draws ${MAX_MARKERS} of these ${events.length} events</summary>
      Of these ${events.length} events, ${mapCandidates} are marked by place and the map draws the ${MAX_MARKERS} most serious and best-confirmed of them (${mapLeftOut} left off)${routes ? `; the other ${routes} are arms or forces moved, drawn as routes` : ""}. Search, or hide some kinds under “On the map”, to see the rest on the map.</details></li>` : "";
    const more = events.length - shown.length;
    const now = S.asOf || Date.now();
    let when = "";
    const rows = shown.map((e) => {
      const label = S.feedSort === "important" ? (e.possibly_old ? "Possibly old stories" : { 4: "Exceptional", 3: "Most serious", 2: "Serious" }[e.severity] || "Other events") : whenLabel(e._t, now), head = label !== when ? `<li class="feed-when"><h3>${esc(label)}</h3></li>` : "";
      when = label;
      return head + itemHtml(e, names);
    }).join("");
    list.innerHTML = top + capNote + rows
      + (more > 0 ? `<li class="more"><button class="linkish" type="button" data-more>Show ${Math.min(FEED_PAGE, more)} more (${more} not shown)</button></li>` : "");
  }

  function sparkSvg(counts, w = 3, gap = 1.1, h = 12, cls = "") {
    const max = Math.max(1, ...counts);
    const bars = counts.map((c, i) => {
      const bh = c ? Math.max(1.5, (c / max) * h) : 0.8;
      return `<rect x="${(i * (w + gap)).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${w}" height="${bh.toFixed(1)}" rx="0.7"${i === counts.length - 1 ? ' class="today"' : ""}/>`;
    }).join("");
    const W = counts.length * (w + gap) - gap;
    return `<svg class="${cls}" viewBox="0 0 ${W.toFixed(1)} ${h}" width="${W.toFixed(1)}" height="${h}" aria-hidden="true">${bars}</svg>`;
  }

  function renderSideLists() {
    // Carrier positions are global context, dimmed in regional focus.
    const fleet = S.region === null || S.asOf ? [] : S.fleet;
    const at = fleet.filter((c) => !c.at_home).length;
    $("#fleetNote").textContent = fleet.length ? `${at} of ${fleet.length} at sea` : "";
    $("#fleetList").innerHTML = fleet.length ? fleet.map((c) => `
      <li><button class="side-row${c.hull === S.selectedHull ? " is-selected" : ""}${c.at_home ? " is-home" : ""}" type="button" data-hull="${esc(c.hull)}">
        ${iconBadge("carrier", "fleet", c.at_home ? "outline" : "solid", "ico-sm")}
        <span class="side-name">${esc(c.short || c.name)}</span>
        <span class="side-meta">${esc(c.heading_to ? `→ ${c.heading_to.place || "en route"}` : c.at_home ? (c.place || "").split(/[,(]/)[0].trim() : c.place || "")}</span>
      </button></li>`).join("")
      : S.asOf ? '<li class="muted small">Not shown in a replay. Only today\u2019s positions are known.</li>'
      : S.region === null ? '<li class="muted small">Regions are hidden. Choose a theater or Worldwide to show positions.</li>'
        : '<li class="muted small">No positions yet. They come from USNI News\u2019 daily Fleet and Marine Tracker.</li>';
    // supply routes
    const rows = [];
    S.supply.flows.forEach((f) => rows.push(`
      <li><button class="side-row${S.selectedFlow === f.key ? " is-selected" : ""}" type="button" data-flow="${esc(f.key)}">
        <span class="flow-dot${f.money ? " is-money" : ""}${f.active ? " is-active" : ""}${f.status === "corroborated" ? "" : " is-dashed"}" aria-hidden="true"></span>
        <span class="side-name">${esc(flowFrom(f))} → ${esc(flowTo(f))}</span>
        <span class="side-meta">${f.deliveries}${f.active ? ' <b class="live">active</b>' : ""}</span>
      </button></li>`));
    S.supply.pledges.forEach((f) => rows.push(`
      <li><button class="side-row" type="button" data-flow="${esc(f.key)}" data-pledge="1">
        <span class="flow-dot flow-dot--pledge${f.money ? " is-money" : ""}" aria-hidden="true"></span>
        <span class="side-name">${esc(flowFrom(f))} → ${esc(flowTo(f))}</span>
        <span class="side-meta">pledged</span>
      </button></li>`));
    $("#supplyList").innerHTML = rows.join("") || `<li class="muted small">No transfers reported in the ${windowText()}.</li>`;
    const note = $("#supplyNote");
    if (note) note.textContent = windowText();
  }

  function syncRegionControls() {
    const region = selectedRegion();
    const num = S.country && ISO_NUM.get(S.country);
    S.hot = new Set(num ? [num] : (S.region === "world" ? S.theaters : region ? [region] : []).flatMap((t) => t.highlight || []));
    document.querySelectorAll("[data-region]").forEach((b) => {
      const active = b.dataset.region === (S.region === null ? "none" : S.region);
      b.setAttribute("aria-pressed", String(active));
    });
    $("#regionFocus").hidden = !region && !S.country;
    $("#regionKicker").textContent = S.country ? "Country focus" : "Region focus";
    $("#regionName").textContent = S.country ? countryName(S.country) : region ? region.name : "";
    // the bar's button leaves the country for its region, or the region for Worldwide
    const back = S.country && region ? region.name : "Worldwide";
    $("#regionBack").innerHTML = `${esc(back)} <span aria-hidden="true">↗</span>`;
    $("#regionBack").setAttribute("aria-label", `Return to ${back}`);
  }

  function renderTheaters() {
    // Unlisted worldwide commitments appear only in Worldwide, not in a regional focus.
    $("#theaterList").innerHTML = S.theaters.filter((t) => t.listed !== false).map((t) => `
      <li><button class="region-btn" type="button" data-region="${esc(t.id)}" aria-pressed="${S.region === t.id}" aria-label="Focus on ${esc(t.name)}">
        <span class="region-mark" aria-hidden="true"></span><span class="region-label">${esc(t.name)}</span>
        <span class="spark" data-spark="${esc(t.id)}" aria-hidden="true"></span><span class="count" data-count="${esc(t.id)}" aria-hidden="true"></span>
      </button></li>`).join("");
    syncRegionControls();
  }

  function selectRegion(id) {
    const region = id === "none" ? null : id;
    const theater = S.theaters.find((t) => t.id === region && t.listed !== false);
    if (region !== null && region !== "world" && !theater) return;
    S.region = region;
    S.country = null;
    S.lastFocus = null;
    closeFly();
    hotEvent(null);
    syncRegionControls();
    closeDetail();  // stops event/route playback, clears the share hash, and returns to the list
    $("#feedList").scrollTop = 0;
    $("#focusToast").hidden = true;
    const camera = theater ? theater.camera : region === "world" ? { lat: 22, lng: 28, altitude: isMobile() ? 2.6 : 1.9 } : null;
    if (camera) flyTo(camera);
    endTour();
    if (isMobile()) toggleFilters(false);
  }

  // Country focus: like a region, for one country and everything involving it. It sits over the
  // region (leaving it returns there), and is kept through live refreshes.
  function countryAltitude(iso) {
    const f = landShapes.find((x) => Number(x.id) === Number(ISO_NUM.get(iso)));
    if (!f) return 0.9;
    const ring = f.geometry.coordinates.map((poly) => poly[0]).sort((a, b) => ringKm2(b) - ringKm2(a))[0];
    const lats = ring.map((p) => p[1]), lons = ring.map((p) => p[0]);
    const midLat = (Math.max(...lats) + Math.min(...lats)) / 2;
    const span = Math.max(Math.max(...lats) - Math.min(...lats), Math.min(180, Math.max(...lons) - Math.min(...lons)) * Math.cos(toRad(midLat)));
    return clamp(span / 15, 0.4, 1.8);
  }
  function flyTo(camera) {
    endTour();
    const altitude = isMobile() ? camera.altitude + 0.5 : camera.altitude;
    world.pointOfView({ ...camera, altitude }, reduceMotion ? 0 : flyMs(camera.lat, camera.lng, altitude));
  }
  function focusCountry(iso) {
    if (S.country === iso) return;
    S.country = iso;
    S.lastFocus = null;
    syncRegionControls();
    $("#feedList").scrollTop = 0;
    const p = countryCenter(iso);
    if (p) flyTo({ lat: p.lat, lng: p.lon, altitude: countryAltitude(iso) });
  }
  function leaveCountry() {
    if (!S.country) return;
    S.country = null;
    syncRegionControls();
    const region = selectedRegion();
    if (region) flyTo(region.camera);
    if (S.brief && S.brief.iso) closeDetail(); else render();
  }

  function renderCounts() {
    if (!S.data) return;
    const counts = {};
    for (const e of S.data.events) if (onMap(e) && passes(e, true)) counts[e.theater] = (counts[e.theater] || 0) + 1;
    document.querySelectorAll("[data-count]").forEach((el) => { el.textContent = counts[el.dataset.count] || 0; });
    const now = Date.now(), tempo = {};
    for (const e of S.data.events) {
      if (e._archived || !onMap(e)) continue;
      const idx = 6 - Math.floor((now - e._t) / DAY);
      if (idx < 0 || idx > 6) continue;
      (tempo[e.theater] = tempo[e.theater] || [0, 0, 0, 0, 0, 0, 0])[idx] += 1;
    }
    document.querySelectorAll("[data-spark]").forEach((el) => {
      const c = tempo[el.dataset.spark] || [0, 0, 0, 0, 0, 0, 0];
      el.innerHTML = sparkSvg(c, 2.8, 1.2);
      el.parentElement.title = `Events per day, last 7 days: ${c.join(", ")}`;
    });
    const byStatus = {};
    for (const e of S.data.events) {
      if (e._archived || !onMap(e) || e._t < (S.asOf || now) - S.windowH * HOUR || (S.asOf && e._t > S.asOf) || !inScope(e) || (S.quick && !quickMatch(e, S.quick))) continue;
      byStatus[e.status] = (byStatus[e.status] || 0) + 1;
    }
    document.querySelectorAll("[data-status-count]").forEach((el) => { el.textContent = byStatus[el.dataset.statusCount] || 0; });
  }

  function renderSources() {
    const src = (S.data && S.data.sources) || [];
    const ok = src.filter((s) => s.ok).length;
    $("#sourcesToggle").textContent = src.length ? `Sources: ${ok} of ${src.length} reporting` : "Sources";
    $("#sourcesList").innerHTML = src.map((s) => {
      const last = s.last_post ? `last post ${ago(Date.parse(s.last_post))}` : "no posts yet";
      const quiet = s.ok && s.last_post && Date.now() - Date.parse(s.last_post) > 3 * DAY;
      const meta = s.ok ? `${PLATFORM[s.platform] || s.platform}, ${last}` : `${PLATFORM[s.platform] || s.platform}: ${s.error}`;
      return `<li><span class="dot ${s.ok ? (quiet ? "quiet" : "") : "bad"}" aria-hidden="true"></span><span><span class="name">${esc(s.name)}</span><span class="meta">${esc(meta)}</span></span></li>`;
    }).join("") + wikiCredits() + mapCredits();
  }

  // The base map's own sources.
  function mapCredits() {
    const item = (name, meta) => `<li><span class="dot quiet" aria-hidden="true"></span><span><span class="name">${name}</span><span class="meta">${meta}</span></span></li>`;
    return item('<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">Natural Earth</a>',
      'Country shapes, and the terrain shading (its shaded relief, public domain, as packaged with matplotlib basemap under the MIT licence)');
  }

  // Wikipedia's conflict maps, read once to fill gaps in the front-line shading where the agents have
  // no evidence (pipeline/frontline/wikipedia.py): credited here, as their licence (CC BY-SA) asks.
  function wikiCredits() {
    const credits = (S.data && S.data.frontline && S.data.frontline.credits) || [];
    const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
    return credits.map((c) => `<li><span class="dot quiet" aria-hidden="true"></span><span><span class="name">`
      + `<a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">Wikipedia: ${esc(c.title)}</a></span>`
      + `<span class="meta">Read once to fill gaps in ${esc(c.name)}'s shaded territory where this site has no evidence of its own`
      + `${c.edited ? `; map last edited ${esc(day(c.edited))}` : ""}; <a href="${esc(safeUrl(c.license_url))}" target="_blank" rel="noopener noreferrer">${esc(c.license)}</a></span></span></li>`).join("");
  }

  function updateFreshness() {
    if (!S.data) return;
    $("#liveTag").hidden = true;
    if (DEMO) { $("#beacon").className = "beacon stale"; $("#freshText").textContent = "Demo data. None of these events are real."; return; }
    const t = Date.parse(S.data.generated_at), age = Date.now() - t;
    $("#liveTag").hidden = age >= 45 * 60e3;   // "Live" only while the data is fresh
    $("#beacon").className = "beacon " + (age < 45 * 60e3 ? "ok" : age < 3 * HOUR ? "stale" : "dead");
    $("#freshText").textContent = age < 3 * HOUR ? `Updated ${ago(t)}` : `Updated ${ago(t)}. The update job may be paused.`;
  }

  // ------------------------------------------------------------------ details
  function showDetail(html, refresh) {
    endTour();
    const keep = refresh ? $("#detail").scrollTop : 0;
    $("#detail").innerHTML = `<button class="back" type="button" id="backBtn"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M10 3 5 8l5 5"/></svg>Back to the list</button>${html}`;
    if (!document.body.classList.contains("show-list")) { S.listByDetail = true; setDrawer("list", true); }
    $("#feedList").hidden = true;
    $("#feedHead").hidden = true;
    $("#detail").hidden = false;
    $("#detail").scrollTop = keep;
    $("#backBtn").addEventListener("click", () => closeDetail());
    if (S.selectedId) addSteps();
    $("#detail").querySelectorAll("[data-goto]").forEach((b) => b.addEventListener("click", () => {
      const [lat, lon] = b.dataset.goto.split(",").map(Number);
      zoomTo(lat, lon, Math.min(world.pointOfView().altitude, 1.2));
    }));
    $("#detail").querySelectorAll("[data-event]").forEach((b) => b.addEventListener("click", () => select(b.dataset.event, true)));
    if (!isMobile() && !refresh) $("#backBtn").focus({ preventScroll: true });
    if (isMobile() && !refresh) peekDetail();
  }
  // From one open event to the next in the list's order, without going back to the list.
  const stepIndex = () => { const l = feedOrder(visibleEvents()); return [l, l.findIndex((e) => e.id === S.selectedId)]; };
  function addSteps() {
    const [list, i] = stepIndex();
    if (i < 0) return;  // opened from a link, outside the current filters
    const nav = document.createElement("span");
    nav.className = "steps";
    nav.innerHTML = `<span>${i + 1} of ${list.length}</span><button type="button" data-step="-1" aria-label="Previous event"${i ? "" : " disabled"}>‹</button><button type="button" data-step="1" aria-label="Next event"${i < list.length - 1 ? "" : " disabled"}>›</button>`;
    nav.addEventListener("click", (ev) => { const b = ev.target.closest("[data-step]"); if (b) stepEvent(Number(b.dataset.step)); });
    $("#backBtn").after(nav);
  }
  function stepEvent(by) {
    const [list, i] = stepIndex(), next = list[S.selectedId ? i + by : 0];
    if (!next || (S.selectedId && i < 0)) return;
    S.lastFocus = next.id;
    select(next.id, true);
  }

  // On a phone, opening an event raises the list only as far as its headline and place; drag it
  // up for the rest. A sheet the reader already raised further stays where it is.
  function peekDetail() {
    const feed = $("#feed"), last = $("#detail .detail-where") || $("#detail h3");
    if (!last) { if (S.sheet < 1) setSheet(1); return; }
    const was = feed.getBoundingClientRect().height;
    feed.classList.remove("sheet-collapsed"); // collapsed hides the detail, which then can't be measured
    const need = Math.round(last.getBoundingClientRect().bottom - feed.getBoundingClientRect().top + 14);
    const h = clamp(need, 150, Math.round(window.innerHeight * 0.6));
    if (S.sheet > 0 && was >= h - 4) return;
    S.sheet = 1;
    feed.style.height = h + "px";
    $("#sheetHandle").setAttribute("aria-expanded", "true");
    $("#sheetLabel").textContent = "Collapse the list";
    setTimeout(layout, 320);
  }
  function hideDetail() { $("#detail").hidden = true; $("#detail").classList.remove("is-brief"); $("#feedList").hidden = false; $("#feedHead").hidden = false; }
  function closeDetail() {
    stopLaunches();
    stopRouteBurst();
    S.selectedId = null; S.selectedHull = null; S.selectedFlow = null;
    S.brief = null;
    if (S.briefNum) { S.briefNum = null; paintLand(); }
    history.replaceState(null, "", APP_ROOT.pathname + location.search);
    document.title = "Global Situation Monitor";
    hideDetail();
    if (S.listByDetail) setDrawer("list", false);
    render();
    if (S.lastFocus) { const again = document.querySelector(`[data-id="${CSS.escape(S.lastFocus)}"]`); if (again) again.focus(); }
  }
  // Camera moves take as long as the trip: a short hop is quick, a flight across the world slower
  // (1.1 s for every move at first; halved on 2026-12-28, when the owner asked for "incredibly responsive").
  function flyMs(lat, lng, altitude) {
    const pov = world.pointOfView();
    const zoom = Math.abs(Math.log2(Math.max(0.05, altitude) / Math.max(0.05, pov.altitude)));
    return Math.round(clamp(260 + 0.055 * km(pov.lat, pov.lng, lat, lng) + 150 * zoom, 260, 1000));
  }
  const zoomTo = (lat, lng, altitude) => { endTour(); world.pointOfView({ lat, lng, altitude }, reduceMotion ? 0 : flyMs(lat, lng, altitude)); };

  // The reports behind each event are published apart from the events (pipeline/publish.py), in
  // REPORT_BUCKETS small files chosen by a hash of the event id, and fetched when an event is opened
  // (or pointed at, so they are usually there by the click). Demo data carries them inline.
  const REPORT_BUCKETS = 64;  // pipeline/publish.py: REPORT_BUCKETS
  const bucketOf = (id) => { let h = 0; for (const c of String(id)) h = (Math.imul(h, 31) + c.codePointAt(0)) >>> 0; return h % REPORT_BUCKETS; };
  function reportsFor(e) {
    if (e.reports) return Promise.resolve(e.reports);
    const b = bucketOf(e.id);
    if (!reportFiles.has(b)) {
      const v = encodeURIComponent((S.data && S.data.generated_at) || "");
      reportFiles.set(b, fetch(`data/reports/${String(b).padStart(2, "0")}.json?v=${v}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((j) => j.reports || {})
        .catch((err) => { reportFiles.delete(b); throw err; }));
    }
    return reportFiles.get(b).then((m) => m[e.id] || null);
  }
  let prefetchTimer = 0;
  const prefetchReports = (id) => {  // once the pointer rests on an event, not for every row it crosses
    clearTimeout(prefetchTimer);
    if (!id || DEMO) return;
    prefetchTimer = setTimeout(() => {
      const e = S.data && S.data.events.find((x) => x.id === id);
      if (e) reportsFor(e).catch(() => {});
    }, 150);
  };
  // Fills the reports section of an open event once they are in.
  function fillReports(e) {
    const slot = $("#reportsSlot");
    if (!slot) return;
    reportsFor(e).then((reps) => {
      if (reps) { if (shownReports.size > 40) shownReports.clear(); shownReports.set(e.id, reps); }
      if (S.selectedId !== e.id || !document.body.contains(slot)) return;
      slot.innerHTML = reps ? reportsHtml(reps, e)
        : '<p class="muted">The reports for this event were just updated. Close it and open it again in a moment.</p>';
    }).catch(() => {
      if (S.selectedId !== e.id || !document.body.contains(slot)) return;
      slot.innerHTML = '<p class="muted">Couldn\u2019t load the reports. <button class="linkish" type="button" id="reportsRetry">Try again</button></p>';
      $("#reportsRetry").addEventListener("click", () => { slot.innerHTML = '<p class="muted">Loading reports\u2026</p>'; fillReports(e); });
    });
  }

  // Report counts and publication order describe the evidence, not independent corroboration.
  const reportTime = (r) => { const t = Date.parse(r.time); return Number.isFinite(t) ? t : 0; };
  function evidenceSummary(reports) {
    const names = new Map();
    for (const r of reports) if (r.source) names.set(r.source, Boolean(r.side) || names.get(r.source) || false);
    return { reports: reports.length, sources: names.size, aligned: [...names.values()].filter(Boolean).length };
  }
  function reportsHtml(reports, e) {
    const info = evidenceSummary(reports);
    const ordered = [...reports].sort((a, b) => reportTime(b) - reportTime(a));
    const dated = ordered.filter(reportTime).reverse();
    const timestamp = (r, exact = false) => reportTime(r)
      ? `<time datetime="${esc(r.time)}" title="${esc(new Date(reportTime(r)).toUTCString())}">${esc(exact ? fmtEvidenceTime(reportTime(r)) : ago(reportTime(r)))}</time>`
      : '<span>Report time unknown</span>';
    const cards = (list) => `<ul class="reports">${list.map((r) => `
      <li class="report ${r.side || r.claim_source === "idf" ? "sided" : ""}"><div class="report-head"><span class="report-src">${esc(r.source || "Unnamed source")}</span><span>${esc(PLATFORM[r.platform] || r.platform)}</span>
        <span>${esc(KIND[r.kind] || r.kind)}${r.side ? `, aligned with ${esc(r.side)}` : ""}${r.claim_source === "idf" ? ", IDF statement" : ""}</span>${timestamp(r)}</div>
        <p>${esc(r.summary)}</p><a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener noreferrer">Open the original report</a></li>`).join("")}</ul>`;
    return `<section class="event-evidence" aria-label="Event evidence">
      <h2 class="reports-title">Evidence</h2>
      <dl class="evidence-stats"><div><dt>Published reports</dt><dd>${info.reports}</dd></div><div><dt>Named sources</dt><dd>${info.sources}</dd></div></dl>
      <p class="evidence-note">${info.aligned ? `${info.aligned} ${info.aligned === 1 ? "source is" : "sources are"} marked as aligned with a side. ` : ""}${reports.some((r) => r.claim_source === "idf") ? "Reports labelled IDF statement count together as Israel's side, even through different publishers. " : ""}Different source names may share a newsroom or repeat the same report. The confidence label above accounts for source independence.</p>
      ${dated.length ? `<details class="report-timeline"><summary>Reporting timeline (${dated.length})</summary>
        <p class="evidence-note">Publication times, earliest first. Later coverage does not change ${e?.alert ? "the first warning's" : "the event's"} date.</p>
        <ol class="report-timeline-list">${dated.map((r) => `<li>${timestamp(r, true)}<a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener noreferrer">${esc(r.source || "Unnamed source")}</a></li>`).join("")}</ol>
      </details>` : ""}
      <h2 class="reports-title">Latest reports</h2>${ordered.length ? cards(ordered.slice(0, 5)) : '<p class="muted">No published reports available yet.</p>'}
      ${ordered.length > 5 ? `<details class="earlier-reports"><summary>Show ${ordered.length - 5} earlier reports</summary>${cards(ordered.slice(5))}</details>` : ""}
    </section>`;
  }

  function select(id, fly) {
    const e = S.data && S.data.events.find((x) => x.id === id);
    if (!e) return;
    endTour();
    stopRouteBurst();
    hotEvent(null);
    const fresh = id !== S.selectedId;
    S.selectedId = id; S.selectedHull = null; S.selectedFlow = null;
    markViewed(id);
    history.replaceState(null, "", eventLink(id));
    let flight = 0;
    if (fly) {
      const alt = Math.min(world.pointOfView().altitude, (e.wave || e.alert) && e.targets.length > 3 ? 1.45 : 1.15);
      flight = reduceMotion ? 0 : flyMs(e.lat, e.lon, alt);
      world.pointOfView({ lat: e.lat, lng: e.lon, altitude: alt }, flight);
    }
    if (fresh && passes(e)) playLaunches(e, flight);
    else if (fresh) stopLaunches();
    renderEventDetail(e);
    renderSoon();  // the details show at once; the globe follows a frame later
  }

  function renderEventDetail(e, refresh = false) {
    document.title = `${e.summary} | Global Situation Monitor`;
    const theaterName = (S.theaters.find((t) => t.id === e.theater) || {}).name || e.theater;
    const facts = [];
    if (e.launched != null) facts.push(`<span>Launched <b>${e.launched}</b> (reported)</span>`);
    if (e.intercepted != null) facts.push(`<span>Intercepted <b>${e.intercepted}</b> (reported)</span>`);
    if (e.killed != null) facts.push(`<span>Killed <b>${e.killed}</b> (reported)</span>`);
    if (e.injured != null) facts.push(`<span>Injured <b>${e.injured}</b> (reported)</span>`);
    const t = e.transfer;
    if (t) {
      facts.push(`<span>From <b>${esc(transferFrom(t))}</b> to <b>${esc(transferTo(t))}</b>${MODE[t.mode] ? " " + esc(MODE[t.mode]) : ""}</span>`);
      if (t.from || t.to) facts.push(`<span>Route <b>${esc((t.from && t.from.place) || "not named")}</b> → <b>${esc((t.to && t.to.place) || "not named")}</b></span>`);
      if (t.what) facts.push(`<span>Cargo <b>${esc(t.what)}</b></span>`);
      if (t.value_usd) facts.push(`<span>Value <b>${esc(fmtMoney(t.value_usd))}</b> (reported)</span>`);
    }
    const origins = originsOf(e);
    if (!e.wave && origins.length) facts.push(`<span>Launched from <b>${esc(origins.map((o) => o.place || "an unnamed site").join(", "))}</b></span>`);
    if (!e.wave && !origins.length && (e.type === "missile_drone" || e.type === "airstrike")) {
      const assumed = nearest(launchAreas(e), e);
      const distance = assumed && km(assumed.lat, assumed.lon, e.lat, e.lon);
      if (assumed && distance >= 25 && distance <= 1800) facts.push(`<span>Approximate path from <b>${esc(assumed.place)}</b></span>`);
    }
    const news = S.data.heat.filter((c) => km(e.lat, e.lon, c.lat, c.lon) <= (e.approx ? 60 : 30)).flatMap((c) => c.urls || []).slice(0, 4);
    const where = e.wave || e.alert ? `${esc(metaLine(e))}, ${esc(theaterName)}`
      : `${esc(e.place || "Unnamed location")}, ${esc(theaterName)} ${e.approx ? '<span class="approx">(approximate location)</span>' : ""}`;
    const waveBlock = e.wave ? `
      <h2 class="reports-title">Locations (${e.targets.length})</h2>
      ${e.targets.length ? `<ul class="targets">${byLatest(e.targets).map((x) => `<li><button class="target" type="button" data-goto="${x.lat},${x.lon}"><span>${esc(x.place || "Unnamed place")}</span>
        <span class="target-meta">${x.reports} ${x.reports === 1 ? "report" : "reports"}${x.killed ? `, ${x.killed} killed` : ""}</span></button></li>`).join("")}</ul>` : `<p class="muted">No specific locations reported yet.</p>`}
      <h2 class="reports-title">Launch areas</h2>
      <p class="muted">${origins.length ? esc(origins.map((o) => o.place || "unnamed site").join(", ")) : "No launch area was named. Faint paths start from the attacker's configured launch areas and end at reported targets; they are approximate, not tracked flights. Each 25 reported drones or missiles adds another path, up to 40 total."}</p>` : "";
    const alertBlock = e.alert ? `
      <p class="muted">Warnings that drones or missiles were in flight, grouped into one marker per country per day. They show where a threat was reported heading, not what was hit. Strikes and interceptions appear as their own events.</p>
      <h2 class="reports-title">Places named (${e.targets.length})</h2>
      ${e.targets.length ? `<ul class="targets">${byLatest(e.targets).map((x) => `<li><button class="target" type="button" data-goto="${x.lat},${x.lon}"><span>${esc(x.place || "Unnamed place")}</span>
        <span class="target-meta">${x.reports} ${x.reports === 1 ? "alert" : "alerts"}${latestOf(x) ? `, latest ${esc(agoShort(Date.parse(latestOf(x))))}` : ""}</span></button></li>`).join("")}</ul>` : `<p class="muted">No specific places named.</p>`}` : "";
    showDetail(`
      <div class="detail-type">${eventIcon(e)}${esc(typeLabel(e))}</div>
      ${(e.corrected || []).length ? `<div class="corrected"><span class="corrected-tag">Corrected</span><ul>${e.corrected.map((c) => `<li>${esc(c.change)}: ${esc(c.note)}</li>`).join("")}</ul></div>` : ""}
      <h3>${esc(e.summary)}</h3>
      <p class="detail-where">${where}</p>
      <p><button class="linkish" type="button" id="copyEventLink">Copy event link</button>
        <a class="linkish" href="${esc(eventLink(e.id))}" id="eventShareLink" hidden>Open share link</a></p>
      ${e._archived ? '<p class="muted">Archived event. This published snapshot is separate from the current live feed.</p>' : ""}
      <dl class="event-times"><div><dt>${e.occurrence_day ? "Event date" : e.alert ? "First warning" : "Event time"}</dt><dd><time datetime="${esc(e.occurrence_day || e.time || e.updated)}" title="${esc(e.occurrence_day ? "Occurrence date; precise time is unconfirmed" : new Date(e._t).toUTCString())}">${esc(e.occurrence_day ? fmtOccurrenceDay(e.occurrence_day) : fmtEvidenceTime(e._t))}</time></dd></div>
        <div><dt>Latest report</dt><dd><time datetime="${esc(e.updated || e.time)}" title="${esc(new Date(e._tu).toUTCString())}">${esc(fmtEvidenceTime(e._tu))}</time></dd></div></dl>
      ${hasFollowup(e) ? '<p class="muted">Later reports about this same event are grouped here. The time filter uses when the event happened, not when the latest report arrived.</p>' : ""}
      ${e.possibly_old ? `<div class="verdict verdict--doubt"><span class="conf-swatch conf-dashed" aria-hidden="true"></span><div><strong>Possibly an old story</strong><p>Only one outlet has this, and a news search found earlier coverage of the same topic but nothing current from other outlets. It may be an old article republished with a new date. It stays on the map, quieter, and is confirmed if another source reports it.</p></div></div>` : ""}
      ${e.unchecked ? `<div class="verdict verdict--doubt"><span class="conf-swatch conf-dashed" aria-hidden="true"></span><div><strong>Not yet checked against earlier reports</strong><p>Every new event is compared with what is already on the map and searched for older coverage before it can raise an alert. This one could not be checked yet, so it may repeat an event already shown or be an old story. It is checked in the next update that can.</p></div></div>` : ""}
      <div class="verdict"><span class="conf-swatch conf-${STATUS[e.status].conf}" aria-hidden="true"></span><div><strong>${esc(STATUS[e.status].label)}</strong><p>${esc(STATUS[e.status].note(e.sources_count, e.news_nearby))}</p></div></div>
      ${facts.length ? `<div class="facts">${facts.join("")}</div>` : ""}
      ${e.legal_basis ? `<div class="legal-basis"><span>Stated legal basis</span><strong>${esc(e.legal_basis)}</strong><p>As reported by the sources below. The dashboard records claimed justifications; it does not assess them.</p></div>` : ""}
      ${waveBlock}${alertBlock}
      <div id="reportsSlot">${e.reports || shownReports.has(e.id) ? reportsHtml(e.reports || shownReports.get(e.id), e)
        : '<h2 class="reports-title">Reports</h2><p class="muted">Loading reports\u2026</p>'}</div>
      ${news.length ? `<h2 class="reports-title">News coverage nearby (${e.news_nearby || news.length} outlets)</h2>
        <ul class="news-links">${news.map((u) => `<li><a href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer">${esc(u.replace(/^https?:\/\/(www\.)?/, "").slice(0, 80))}</a></li>`).join("")}</ul>` : ""}
      <p class="event-id">Event id <code>${esc(e.id)}</code></p>
    `, refresh);
    $("#copyEventLink").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(eventLink(e.id));
        announce("Event link copied");
      } catch {
        $("#eventShareLink").hidden = false;
        announce("Open the share link and copy its address");
      }
    });
    if (!e.reports) fillReports(e);
  }

  function selectFlow(key, pledge = false) {
    document.title = "Global Situation Monitor";
    const s = S.supply;
    const f = (pledge ? s.pledges : s.flows).find((x) => x.key === key) || s.flows.find((x) => x.key === key) || s.pledges.find((x) => x.key === key);
    if (!f) return;
    history.replaceState(null, "", APP_ROOT.pathname + location.search + "#route=" + encodeURIComponent(f.key));  // the address is the share link
    const isPledge = s.pledges.includes(f);
    const fresh = S.selectedFlow !== key;
    stopLaunches();
    if (fresh || isPledge) stopRouteBurst();
    S.selectedFlow = key; S.selectedId = null; S.selectedHull = null;
    const a = f.from || countryCenter(f.supplier), b = f.to || countryCenter(f.recipient);
    let flight = 0;
    if (a && b) {
      const mid = slerp(a, b, 0.5), altitude = clamp(0.6 + km(a.lat, a.lon, b.lat, b.lon) / 5000, 1.1, 2.6);
      flight = reduceMotion ? 0 : flyMs(mid.lat, mid.lon, altitude);
      world.pointOfView({ lat: mid.lat, lng: mid.lon, altitude }, flight);
    }
    const route = f.from && f.to ? `${esc(f.from.place || "origin")}${f.via.length ? ` → ${f.via.map((v) => esc(v.place || "hub")).join(" → ")}` : ""} → ${esc(f.to.place || "destination")}`
      : "Not named in reports. The line runs between the two countries and is drawn faint.";
    showDetail(`
      <div class="detail-type">${flowBadge(f)}${f.money ? (isPledge ? "Financial aid pledged" : `Financial aid, ${windowText()}`) : isPledge ? "Pledged aid" : `Supply route, ${windowText()}`}</div>
      <h3>${esc(flowFrom(f))} → ${esc(flowTo(f))}</h3>
      <p class="detail-where">${isPledge ? `${f.events.length} ${f.events.length === 1 ? "announcement" : "announcements"}` : `${f.deliveries} ${f.deliveries === 1 ? "delivery" : "deliveries"} reported`}, last ${esc(ago(f.last))}</p>
      <p><button class="linkish" type="button" id="copyRouteLink">Copy route link</button>
        <a class="linkish" href="${esc(routeLink(f.key))}" id="routeShareLink" hidden>Open share link</a></p>
      <div class="verdict"><span class="conf-swatch conf-${STATUS[f.status].conf}" aria-hidden="true"></span><div><strong>${esc(STATUS[f.status].label)}</strong><p>Best confidence among the reports below. On the map, broader moving dashes are corroborated; finer dashes show uncorroborated reports. Blue is supply, green is financial aid.</p></div></div>
      <div class="facts">
        ${f.modes.length ? `<span>Mode <b>${esc(f.modes.map((m) => MODE[m]).join(", "))}</b></span>` : ""}
        ${f.value ? `<span>Value <b>${esc(fmtMoney(f.value))}</b> (reported)</span>` : ""}
        ${f.cargo.length ? `<span>Cargo <b>${esc(f.cargo.slice(0, 5).join(", "))}</b></span>` : ""}
      </div>
      ${isPledge ? "" : `<h2 class="reports-title">Route</h2><p class="muted">${route}</p>
        <h2 class="reports-title">Deliveries over the ${windowText()}</h2><div class="flow-chart">${sparkSvg(f.bins, 9, 3, 34, "flow-bars")}</div>`}
      <h2 class="reports-title">${isPledge ? "Announcements" : "Reported deliveries"} (${f.events.length})</h2>
      <ul class="targets">${f.events.map((e) => `<li><button class="target" type="button" data-event="${esc(e.id)}"><span>${esc(e.summary)}</span><span class="target-meta">${esc(agoShort(e._t))}</span></button></li>`).join("")}</ul>
    `);
    $("#copyRouteLink").addEventListener("click", (ev) => copyLink(routeLink(f.key), ev.currentTarget, $("#routeShareLink"), "Route link copied"));
    if (fresh && !isPledge) playRouteBurst(f, flight);
    renderSoon();
  }

  // Copies a share link; where the browser won't allow it, shows the link to open and copy by hand.
  async function copyLink(url, button, fallback, done) {
    try {
      await navigator.clipboard.writeText(url);
      announce(done);
      if (button) {
        const was = button.textContent;
        button.textContent = "Link copied";
        setTimeout(() => { if (button.isConnected) button.textContent = was; }, 1800);
      }
    } catch {
      if (fallback) fallback.hidden = false;
      announce("Open the share link and copy its address");
    }
  }

  // A shared link to a supply route or a region's needle, opened on arrival. A route outside the
  // default 24 hours is looked for over 7 days (the window widens to show it); one gone from the
  // data, or a region with no needle, says so instead of opening something else.
  function openSharedLink(link) {
    if (link.kind === "route") {
      const find = () => [...S.supply.flows, ...S.supply.pledges].find((f) => f.key === link.id);
      S.supply = buildSupply();
      if (!find() && S.windowH < 168) { setWindow(168); S.supply = buildSupply(); }
      const f = find();
      if (!f) { announce("That supply route is no longer on the map: it was last reported more than 7 days ago"); return false; }
      selectFlow(f.key, !S.supply.flows.includes(f));
      return true;
    }
    if (link.kind === "tension") {
      const r = tnRows().find((x) => x.theater === link.id);
      if (!r) { announce("That region has no tension needle right now"); return false; }
      selectRegion(r.theater);
      render();
      setTimeout(() => showTensionCard(r.theater), reduceMotion ? 50 : 700);  // once the strip has drawn and the camera set off
      return true;
    }
    return false;
  }

  function selectCarrier(hull, fly) {
    const c = S.fleet.find((x) => x.hull === hull);
    if (!c) return;
    if (S.asOf) leaveReplayFor("Carrier positions are today's");
    stopLaunches();
    stopRouteBurst();
    S.selectedHull = hull; S.selectedId = null; S.selectedFlow = null;
    history.replaceState(null, "", APP_ROOT.pathname + location.search + "#" + encodeURIComponent(hull));
    document.title = "Global Situation Monitor";
    if (fly) zoomTo(c._lat, c._lon, clamp(world.pointOfView().altitude, 1.3, 1.8));
    renderCarrierDetail(c);
    renderSoon();
    if (isMobile()) toggleFilters(false);
  }

  function renderCarrierDetail(c, refresh = false) {
    const nearby = S.data.events.filter((e) => onMap(e) && e._t > Date.now() - 3 * DAY && km(e.lat, e.lon, c._lat, c._lon) <= 600)
      .sort((a, b) => b._t - a._t).slice(0, 6);
    const track = (c.track || []).slice().reverse();
    showDetail(`
      <div class="detail-type">${iconBadge("carrier", "fleet", c.at_home ? "outline" : "solid")}Aircraft carrier</div>
      <h3>${esc(c.name)} <span class="hull">${esc(c.hull)}</span></h3>
      <p class="detail-where">${esc(carrierStatus(c))}${c.place ? `, ${esc(c.place)}` : ""}<br>${c._asOf ? `Last reported ${esc(fmtDay(c._asOf))} (${esc(ago(c._asOf))})` : "No position reports yet"}</p>
      ${c.at_home ? `<div class="verdict verdict--ice"><span class="mark mark--ice" aria-hidden="true"></span><div><strong>Shown at home port</strong><p>Not listed as deployed in USNI News' latest Fleet Tracker, so it is in home waters: in port, in maintenance, or training locally.</p></div></div>` : ""}
      ${c.heading_to ? `<div class="verdict verdict--ice"><span class="mark mark--ice" aria-hidden="true"></span><div><strong>Heading to ${esc(c.heading_to.place || "a stated destination")}</strong><p>Destination as stated in reporting. The map does not estimate positions between reports.</p></div></div>` : ""}
      ${c.prev ? `<p class="muted">Previously ${esc(c.prev.place || "elsewhere")}${c.prev.as_of && !c.prev.as_of.startsWith("1970") ? `, ${esc(fmtDay(Date.parse(c.prev.as_of)))}` : ""}.</p>` : ""}
      ${track.length > 1 ? `<h2 class="reports-title">Recent positions</h2><ul class="targets">${track.map((t) => `<li><button class="target" type="button" data-goto="${t.lat},${t.lon}"><span>${esc(t.place || "At sea")}</span><span class="target-meta">${t.time && !t.time.startsWith("1970") ? esc(fmtDay(Date.parse(t.time))) : ""}</span></button></li>`).join("")}</ul>` : ""}
      <h2 class="reports-title">Events within 600 km, last 3 days (${nearby.length})</h2>
      ${nearby.length ? `<ul class="targets">${nearby.map((e) => `<li><button class="target" type="button" data-event="${esc(e.id)}"><span>${esc(e.summary)}</span><span class="target-meta">${esc(agoShort(e._t))}</span></button></li>`).join("")}</ul>` : '<p class="muted">None reported.</p>'}
      <h2 class="reports-title">Source</h2>
      <p class="muted">${esc(c.source || "Reporting")}${c.url ? ` <a href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}</p>
    `, refresh);
  }

  // ------------------------------------------------------------------ mobile sheet
  const viewportHeight = () => Math.round(window.visualViewport?.height || window.innerHeight);
  const sheetHeights = () => {
    const height = viewportHeight();
    const short = height < 500;
    return [short ? 86 : 94, Math.round(height * (short ? 0.48 : 0.42)), Math.round(height * (short ? 0.9 : 0.8))];
  };
  function setSheet(n, instant) {
    if (!isMobile()) return;
    S.sheet = n;
    const feed = $("#feed");
    if (instant) feed.style.transition = "none";
    feed.style.height = sheetHeights()[n] + "px";
    feed.classList.toggle("sheet-collapsed", n === 0);
    $("#sheetHandle").setAttribute("aria-expanded", String(n > 0));
    $("#sheetLabel").textContent = n > 0 ? "Collapse the list" : "Expand the list";
    if (instant) { void feed.offsetHeight; feed.style.transition = ""; }
    setTimeout(layout, instant ? 0 : 320);
  }
  function wireSheet() {
    const feed = $("#feed");
    feed.addEventListener("transitionend", (ev) => { if (ev.propertyName === "height" && isMobile()) layout(); });
    let drag = null;
    const start = (ev) => {
      if (!isMobile() || ev.target.closest("#sortToggle")) return;
      drag = { y: ev.clientY, h: feed.getBoundingClientRect().height, moved: false, id: ev.pointerId };
      ev.currentTarget.setPointerCapture(ev.pointerId);
      feed.style.transition = "none";
    };
    const move = (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const dy = ev.clientY - drag.y;
      if (Math.abs(dy) > 6) drag.moved = true;
      if (drag.moved) feed.style.height = clamp(drag.h - dy, sheetHeights()[0], viewportHeight() * 0.92) + "px";
    };
    const end = (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      feed.style.transition = "";
      const dy = ev.clientY - drag.y;
      if (!drag.moved) setSheet(S.sheet === 0 ? 1 : 0);
      else {
        const h = feed.getBoundingClientRect().height, hs = sheetHeights();
        let n = hs.reduce((best, v, i) => (Math.abs(v - h) < Math.abs(hs[best] - h) ? i : best), 0);
        if (Math.abs(dy) > 50 && n === S.sheet) n = clamp(S.sheet + (dy > 0 ? -1 : 1), 0, 2);
        setSheet(n);
      }
      drag = null;
    };
    [$("#sheetHandle"), $("#feedTop")].forEach((el) => {
      el.addEventListener("pointerdown", start);
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    });
    $("#sheetHandle").addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); setSheet(S.sheet === 0 ? 1 : 0); }
    });
  }

  // ------------------------------------------------------------------ the opening: the five most serious events, one box each
  // The owner, 2026-12-28, of the version with lights on the ground: "I want the icons to appear,
  // events to be listed. Globe takes you to the most serious events first. Opens up with a sliding
  // box. Make the user interface incredibly responsive and dynamic. Limit lights and other
  // non-essential things." And after trying it: "Only top 5 events should be shown with
  // sliding boxes. It should be automatic. Also when 5 events are over, goes to full screen with
  // layers and events tabs." So the box belongs to the opening tour alone; every other event opens
  // its full report. Moving between the five redraws nothing but two markers, a row and the box.
  const TOUR_N = 5, TOUR_MS = 4000;
  let boxRing = null, boxHtml = "", boxData = "", tour = null, tourTimer = 0, pressed = false, boxLineAt = "";
  const listWidth = () => (window.innerWidth < 1280 ? 340 : 400);
  const boxEvent = () => S.boxId && S.data && S.data.events.find((e) => e.id === S.boxId);
  const boxShown = () => !!(S.boxId && !S.film && !S.asOf && $("#detail").hidden && !document.body.classList.contains("panels-hidden"));
  // Several entries can be one incident reported apart. The opening shows five different
  // stories, so it passes over those, and over possibly old ones; the list still has every one.
  // The same attacker hitting the same country the same way within a day counts as one story, too.
  // Told from the attacker's own capital, the country struck is among the other parties.
  const target = (e) => (e.country && e.country !== e.attacker ? e.country : null);
  const struck = (e) => (target(e) ? [target(e)] : (e.parties || []).filter((c) => c !== e.attacker));
  const sameStory = (a, b) => a.type === b.type && !(a.attacker && b.attacker && a.attacker !== b.attacker)
    && !(target(a) && target(b) && target(a) !== target(b)) && ((km(a.lat, a.lon, b.lat, b.lon) < 300 && Math.abs(a._t - b._t) < 3 * DAY)
    || (!!a.attacker && a.attacker === b.attacker && Math.abs(a._t - b._t) < DAY && struck(a).some((c) => struck(b).includes(c))));
  const canOpen = (e) => onMap(e) && !e.possibly_old;
  const openable = () => new Map(visibleEvents().filter(canOpen).map((e) => [e.id, e]));
  const topStories = (events) => bySeverity(events).filter(canOpen)
    .reduce((top, e) => (top.length < TOUR_N && !top.some((t) => sameStory(t, e)) ? [...top, e] : top), []);
  function boxBody(e) {
    const theater = (S.theaters.find((t) => t.id === e.theater) || {}).name || "", n = (v, w) => (v ? `<span><b>${v}</b> ${w} (reported)</span>` : "");
    const names = [...new Set(e.src || [])].slice(0, 3);
    return `<p class="box-k">${eventIcon(e)}<span>${esc(typeLabel(e))}</span><time datetime="${esc(e.time)}">${esc(ago(e._t))}</time></p>
      <h2${e.summary.length > 110 ? ' class="long"' : ""}>${esc(e.summary)}</h2>
      <p class="box-w">${esc(metaLine(e) || "Unnamed location")}${theater ? `, ${esc(theater)}` : ""}${e.approx ? " (approximate location)" : ""}</p>
      <p class="box-c"><span class="conf-text conf-${STATUS[e.status].conf}">${esc(STATUS[e.status].label)}</span>${e.possibly_old ? "<span>Possibly an old story</span>" : ""}${e.unchecked ? "<span>Not yet checked against earlier reports</span>" : ""}${n(e.killed, "killed")}${n(e.injured, "injured")}</p>
      <ul class="box-src">${names.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  }
  function boxSources(e) {  // the names become links once the reports file is here
    const version = boxData = S.data.generated_at;
    reportsFor(e).then((reports) => {
      if (S.boxId !== e.id || !reports || version !== S.data.generated_at) return;  // an answer about older data
      const seen = new Set(), list = reports.filter((r) => r.source && !seen.has(r.source) && seen.add(r.source)).slice(0, 3);
      const ul = $("#boxText .box-src");
      if (ul && list.length) ul.innerHTML = list.map((r) => `<li><a href="${esc(safeUrl(r.url))}" target="_blank" rel="noopener noreferrer">${esc(r.source)}</a></li>`).join("");
    }).catch(() => { /* the names stay */ });
  }
  function drawBox(e, way) {
    const html = boxBody(e), live = openable(), ids = tour.ids.filter((id) => live.has(id)), at = ids.indexOf(e.id), text = $("#boxText");
    $("#boxAt").textContent = `${at + 1} of ${ids.length}`;
    $("#boxPrev").disabled = at < 1;
    $("#boxNext").setAttribute("aria-label", at === ids.length - 1 ? "Finish and show the whole globe" : "Next event");
    if (html === boxHtml && way === undefined) { if (boxData !== S.data.generated_at) boxSources(e); return; }
    boxHtml = html;
    text.innerHTML = html;
    boxSources(e);
    if (way === undefined) return;
    text.style.setProperty("--from", `${way < 0 ? -36 : 36}px`);
    text.classList.remove("slide"); void text.offsetWidth; text.classList.add("slide");
  }
  function markBox(id) {  // the marker, its ring and its row
    const was = S.boxId, e = id && S.data.events.find((x) => x.id === id);
    S.boxId = id;
    for (const [k, on] of [[was, false], [id, true]]) {
      if (!k) continue;
      const el = elCache.get(`ev:${k}`), row = document.querySelector(`#feedList .item[data-id="${CSS.escape(k)}"]`);
      if (el) el.classList.toggle("is-selected", on);
      if (row) { if (on) { row.setAttribute("aria-current", "true"); if (!isMobile()) row.scrollIntoView({ block: "nearest" }); } else row.removeAttribute("aria-current"); }
    }
    ringBox(e);
  }
  function ringBox(e) {
    if (boxRing) extraRings.delete(boxRing);
    boxRing = e ? { lat: e.lat, lon: e.lon, rgb: ACCENT, alpha: 0.85, max: 3.2, speed: reduceMotion ? 0 : 2.4, period: 1300 } : null;
    if (boxRing) extraRings.add(boxRing);
    pushRings();
  }
  function openBox(e, way) {
    closeFly(); hotEvent(null);
    const first = $("#box").hidden;
    markBox(e.id);
    drawBox(e, way);
    $("#box").hidden = false;
    if (isMobile()) setSheet(0);
    if (first) layout();
    const alt = isMobile() ? 1.9 : 1.15;
    world.pointOfView({ lat: e.lat - (isMobile() ? alt * 7 : 0), lng: e.lon, altitude: alt }, reduceMotion ? 0 : flyMs(e.lat, e.lon, alt));
    if (!S.html.some((d) => d.key === `ev:${e.id}`)) renderSoon();  // it was over the marker cap
    queueDeclutter();
    boxLineSoon();
  }

  // The tour runs by itself. Touching the globe or the list only gives the reader a fresh four
  // seconds; Pause, or moving into the box with the keyboard, holds it. Opening anything else, or
  // going anywhere else, ends it where it is (endTour). After the last box: the whole
  // globe, with Events and Layers open beside it ("event and layers should open automatically once
  // the first 5 events are done"); a window too narrow for both, or a phone, opens Events only.
  function startTour() {
    const top = topStories(visibleEvents());
    if (!top.length) return false;
    tour = { ids: top.map((e) => e.id), paused: reduceMotion };
    openBox(top[0], 1);
    runTour();
    return true;
  }
  function runTour() {
    clearTimeout(tourTimer);
    if (!tour) return;
    const bar = $("#box .box-time");
    $("#boxTour").textContent = tour.paused ? "Play" : "Pause";
    bar.style.animation = "none";
    if (tour.paused) return;
    void bar.offsetWidth;
    bar.style.animation = `film-fill ${TOUR_MS}ms linear both`;
    tourTimer = setTimeout(() => {
      // someone is dragging, typing a search or reading a card: wait
      if (document.hidden || pressed || !fly.hidden || document.activeElement.matches("input[type=search], input[type=text]")) runTour();
      else stepTour(1);
    }, TOUR_MS);
  }
  function stepTour(by) {  // to the next of the five still on the map; past the last, the whole globe
    const shown = openable();
    let i = tour.ids.indexOf(S.boxId) + by;
    while (tour.ids[i] && !shown.has(tour.ids[i])) i += by;
    if (i < 0) return;
    if (!tour.ids[i]) { finishTour(); return; }
    openBox(shown.get(tour.ids[i]), by);
    runTour();
  }
  function endTour() {
    if (!tour) return;
    tour = null;
    clearTimeout(tourTimer);
    markBox(null);
    $("#box").hidden = true;
    layout();
    queueDeclutter();
  }
  function finishTour() {
    if (!tour) return;
    const inBox = $("#box").contains(document.activeElement);
    endTour();
    setDrawer("list", true);
    $("#feedList").scrollTop = 0;
    if (!isMobile()) { if (window.innerWidth >= 1250) setDrawer("layers", true); }
    if (inBox) $(isMobile() ? "#sheetHandle" : "#listBtn").focus({ preventScroll: true });
    world.pointOfView({ lat: 24, lng: 34, altitude: isMobile() ? 3.6 : 1.95 }, reduceMotion ? 0 : 1300);
  }
  // After every redraw: the box follows new data; if its event is gone, the next one is shown.
  function syncBox(events) {
    if (!tour) return;
    if (S.asOf || S.film) { endTour(); return; }
    const id = S.boxId, e = events.find((x) => x.id === id && canOpen(x));
    if (!e) { setTimeout(() => { if (tour && S.boxId === id && !openable().has(id)) stepTour(1); }, 0); return; }
    if (boxRing && (boxRing.lat !== e.lat || boxRing.lon !== e.lon)) ringBox(e);
    drawBox(e); boxLineSoon();
  }
  for (const k of ["pointerdown", "pointerup", "pointercancel", "wheel", "keydown"]) document.addEventListener(k, () => {
    if (k.startsWith("pointer")) pressed = k === "pointerdown";
    if (tour) runTour();
  }, { capture: true, passive: true });

  // A line from the box to the event's own marker, kept true as the globe turns.
  let lineFrame = 0;
  function boxLineSoon() { if (!lineFrame) lineFrame = requestAnimationFrame(drawBoxLine); }
  function drawBoxLine() {
    lineFrame = 0;
    const svg = $("#boxLine"), e = boxShown() && !isMobile() ? boxEvent() : null;
    let d = "";
    if (e) {
      const pov = world.pointOfView(), edge = (Math.acos(1 / (1 + pov.altitude)) * 180) / Math.PI;
      const s = km(pov.lat, pov.lng, e.lat, e.lon) / 111.2 < edge - 1 && world.getScreenCoords(e.lat, e.lon, 0.014);
      const b = s && $("#box").getBoundingClientRect(), m = s && S.html.find((x) => x.key === `ev:${e.id}`);
      if (s) {
        const x = s.x + ((m && m._dx) || 0), y = s.y + ((m && m._dy) || 0), r = ((m && m.s) || 26) / 2 + 5;
        if (x - r > b.right + 12) { const y0 = Math.round(b.top + 44), x1 = Math.max(b.right + 12, x - Math.abs(y - y0) * 0.5 - r); d = `M${Math.round(b.right)} ${y0}H${Math.round(x1)}L${Math.round(x - r * 0.8)} ${Math.round(y + (y0 < y ? -r : r) * 0.6)}`; }
      }
    }
    if (d !== boxLineAt) { boxLineAt = d; svg.firstElementChild.setAttribute("d", d); }
    if (e) boxLineSoon();
  }
  function wireBox() {
    $("#boxClose").addEventListener("click", finishTour);
    $("#boxTour").addEventListener("click", () => { if (tour) { tour.paused = !tour.paused; runTour(); } });
    $("#box").addEventListener("focusin", (ev) => { if (tour && ev.target.matches(":focus-visible")) { tour.paused = true; runTour(); } });
    $("#boxPrev").addEventListener("click", () => { if (tour) stepTour(-1); });
    $("#boxNext").addEventListener("click", () => { if (tour) stepTour(1); });
    $("#boxFull").addEventListener("click", () => { if (S.boxId) select(S.boxId, true); });
    let from = null;  // on a touch screen, swipe the box
    $("#box").addEventListener("touchstart", (ev) => { from = [ev.touches[0].clientX, ev.touches[0].clientY]; }, { passive: true });
    $("#box").addEventListener("touchend", (ev) => {
      const t = ev.changedTouches[0], dx = from ? t.clientX - from[0] : 0;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 2 * Math.abs(t.clientY - from[1]) && tour) stepTour(dx < 0 ? 1 : -1);
      from = null;
    }, { passive: true });
  }

  // Drawers: the events on the right, the regions and layers on the left. Phones keep the sheet.
  function setDrawer(which, open) {
    if (which === "list") { if (!open) S.listByDetail = false; if (isMobile()) { if (open && S.sheet < 1) setSheet(1); } }
    if (isMobile() && which === "layers") { toggleFilters(open); return; }
    document.body.classList.toggle(`show-${which}`, open);
    if (open && !isMobile() && window.innerWidth < 1250) document.body.classList.remove(which === "list" ? "show-layers" : "show-list");
    for (const [id, c] of [["#listBtn", "show-list"], ["#layersBtn", "show-layers"]]) $(id).setAttribute("aria-expanded", String(document.body.classList.contains(c)));
    if (which === "list" && !open && !$("#detail").hidden) closeDetail();
    layout();
    renderPulse();
  }

  // The keyboard's view of the list: on phones it is the sheet, open or not, however it was opened.
  const listOpen = () => (isMobile() ? S.sheet > 0 : document.body.classList.contains("show-list"));
  const closeList = () => { setDrawer("list", false); setSheet(0); };

  // A scene that is one event is told in the event's own sentence, with its place beside the region.
  const oneEvent = (s) => (s.id.startsWith("event-") ? { ...s, told: s, kicker: s.title && !s.kicker.includes(s.title) ? `${s.kicker} · ${s.title}` : s.kicker, title: s.body, body: "", long: s.body.length > 90 } : { ...s, told: s });
  function buildScenes() {
    try { S.scenes = window.GSMStory ? window.GSMStory.build(S.data, Date.now()).map(oneEvent) : []; } catch (err) { console.error(err); S.scenes = []; }
    if (S.film) reconcileFilm();
  }
  const sceneStatus = (s) => (STATUS[s.status] ? `<span class="conf-text conf-${STATUS[s.status].conf}">${esc(STATUS[s.status].label)}</span>` : "");
  const sceneTrend = (s) => (TREND[s.trend] ? `<span>${esc(TREND[s.trend][1])}</span>` : "");
  // The Briefing: the globe flies from one development to the next, each with its words and its
  // evidence. It shows only what story.js took from the published data; nothing is written here.
  const FILM_MS = 11000;
  let filmList = [], filmAt = 0, filmTimer = 0, filmPaused = false, filmVoice = false, filmCam = null, filmLeft = FILM_MS, filmFrom = 0, filmDrift = 0;
  const canSpeak = "speechSynthesis" in window;
  let listWasOpen = false;  // the list was open, and opens again afterwards
  function startFilm() {
    endTour();
    if (!S.scenes.length || S.film) return;
    if (S.asOf) exitReplay();
    if (!$("#detail").hidden) closeDetail();
    listWasOpen = !isMobile() && listOpen();
    setDrawer("list", false); setDrawer("layers", false);
    if (isMobile()) toggleFilters(false);
    closeFly(); endAlert(); alertQ.length = 0;
    filmCam = world.pointOfView();
    filmPaused = reduceMotion;
    filmList = S.scenes.map(pinScene);  // its own copy: a refresh mustn't swap scenes under the reader
    document.body.classList.add("film");
    $("#film").hidden = false;
    $("#filmVoice").hidden = !canSpeak;
    showScene(0);
    $("#filmPause").focus({ preventScroll: true });
  }
  const drawFilmBar = () => { const bar = $("#filmBar"), had = bar.contains(document.activeElement); bar.innerHTML = filmList.map((x, k) => `<button type="button" data-film-go="${k}" aria-label="${esc(`${k + 1}: ${x.title}`)}"${k === filmAt ? ' aria-current="true"' : ""} class="${k < filmAt ? "done" : ""}"><i></i></button>`).join(""); if (had) { const b = bar.querySelector("[aria-current]"); if (b) b.focus({ preventScroll: true }); } };
  const pinScene = (s) => ({ ...s, was: sceneEvidence(s) });
  // What a scene rests on: its events and how well each is confirmed; null once one is gone.
  function sceneEvidence(s) {
    const found = s.eventIds.map((id) => S.data.events.find((e) => e.id === id));
    return found.every(Boolean) ? found.map((e) => `${e.id}:${e.status}:${e.summary}`).join("|") : null;
  }
  // New data while it plays: a scene goes if its evidence was removed, changed or is no longer fit to
  // use, or its judgment was withdrawn or reworded, the one on screen included (the next takes its
  // place). The others keep their order and words, and new scenes on events not yet told join the end.
  function reconcileFilm() {
    const holds = (s) => s.was !== null && sceneEvidence(s) === s.was && window.GSMStory.holds(S.data, s.told, Date.now()), now = filmList[filmAt];
    const at = filmList.slice(0, filmAt).filter(holds).length, n = filmList.length, before = filmList;
    filmList = filmList.filter(holds);
    if (filmList.length < n) {
      const told = new Set([...filmList, ...before.slice(0, filmAt)].flatMap((s) => s.eventIds));
      filmList.push(...S.scenes.filter((s) => !s.eventIds.some((id) => told.has(id))).slice(0, 8 - filmList.length).map(pinScene));
    }
    if (filmList[at] !== now) { announce("New data changed that story, so it was skipped"); showScene(at); return; }
    filmAt = at;
    if (filmList.length === n && filmList.every((s, k) => s === before[k])) return;
    if (!filmPaused) filmLeft = Math.max(2500, filmLeft - (performance.now() - filmFrom));
    drawFilmBar();
    runFilm();
  }
  function showScene(i) {
    if (i >= filmList.length) { endFilm(); return; }
    filmAt = Math.max(0, i);
    const s = filmList[filmAt], cited = s.eventIds.map((id) => S.data.events.find((e) => e.id === id)).filter(Boolean);
    S.film = new Set(cited.map((e) => e.id));
    const text = $("#filmText"), lost = text.contains(document.activeElement);
    text.innerHTML = `<p class="lede-k">${esc(s.kicker)}</p><h2${s.long ? ' class="long"' : ""}>${esc(s.title)}</h2><p class="film-b">${esc(s.body)}</p><p class="lede-m">${sceneStatus(s)}${sceneTrend(s)}</p>
      <ul class="film-ev">${cited.map((e) => `<li><button type="button" data-film-ev="${esc(e.id)}">${eventIcon(e)}<span>${esc(e.summary)}</span><time>${esc(agoShort(e._t))}</time></button></li>`).join("")}</ul>${cited.length > 2 ? `<button type="button" class="film-all${cited.length > 3 ? "" : " phone"}" data-film-all>Show all ${cited.length} events</button>` : ""}`;
    text.classList.remove("in"); void text.offsetWidth; text.classList.add("in");
    if (lost) $("#filmPause").focus({ preventScroll: true });  // the button in use went with the old scene
    drawFilmBar();
    const alt = clamp(s.altitude || 0.9, 0.45, 1.6) + (isMobile() ? 0.7 : 0), ms = reduceMotion ? 0 : Math.max(1600, flyMs(s.lat, s.lon, alt) * 1.5);
    world.pointOfView({ lat: s.lat - (isMobile() ? alt * 9 : alt * 5), lng: s.lon - (isMobile() ? 0 : alt * 9), altitude: alt }, ms);
    clearTimeout(filmDrift);
    // on arrival a ring spreads from each cited event, then the camera eases in until the next scene
    filmDrift = setTimeout(() => {
      if (!S.film) return;
      cited.slice(0, 6).forEach((e, k) => setTimeout(() => { if (S.film && S.film.has(e.id)) landRing(e, 3.5); }, k * 260));
      if (!filmPaused && !reduceMotion) { const p = world.pointOfView(); world.pointOfView({ ...p, altitude: p.altitude * 0.86 }, FILM_MS); }
    }, ms + 60);
    filmLeft = FILM_MS + ms;
    renderSoon();
    runFilm();
  }
  function runFilm() {
    clearTimeout(filmTimer);
    if (!S.film) return;
    if (canSpeak) speechSynthesis.cancel();
    const bar = $("#filmBar [aria-current] i");
    $("#filmPause").textContent = filmPaused ? "Play" : "Pause";
    document.body.classList.toggle("film-paused", filmPaused);
    if (bar) { bar.style.animation = "none"; void bar.offsetWidth; bar.style.animation = filmPaused ? "none" : `film-fill ${filmLeft}ms linear both`; }
    if (filmPaused) return;
    filmFrom = performance.now();
    const at = filmAt, next = () => { if (S.film && !filmPaused && filmAt === at) showScene(at + 1); };
    if (filmVoice && canSpeak) {
      const s = filmList[at], u = new SpeechSynthesisUtterance(`${s.kicker}. ${s.title}. ${s.body}`);
      let read = false, waited = false;
      u.lang = "en-US"; u.rate = 0.96;
      u.onend = () => { read = true; if (waited) next(); };
      u.onerror = u.onend;
      speechSynthesis.speak(u);
      filmTimer = setTimeout(() => { waited = true; if (read) next(); else filmTimer = setTimeout(next, 30000); }, filmLeft);
    } else filmTimer = setTimeout(next, filmLeft);
  }
  function pauseFilm() {
    if (!filmPaused) filmLeft = Math.max(2500, filmLeft - (performance.now() - filmFrom));
    filmPaused = !filmPaused;
    runFilm();
  }
  function endFilm(openId) {
    clearTimeout(filmTimer); clearTimeout(filmDrift);
    if (canSpeak) speechSynthesis.cancel();
    S.film = null;
    document.body.classList.remove("film", "film-paused");
    $("#film").hidden = true;
    if (listWasOpen) setDrawer("list", true);
    if (openId && S.data.events.some((e) => e.id === openId)) select(openId, true);
    else { if (filmCam) world.pointOfView(filmCam, reduceMotion ? 0 : 1800); renderSoon(); $("#navBrief").focus({ preventScroll: true }); }
    layout();
  }
  function filmKey(ev) {
    if (ev.key === "Escape") endFilm();
    else if (ev.key === "ArrowRight") showScene(filmAt + 1);
    else if (ev.key === "ArrowLeft") showScene(filmAt - 1);
    else if (ev.key === " " && !(ev.target.closest && ev.target.closest("button"))) { ev.preventDefault(); pauseFilm(); }
  }
  function wireOrbit() {
    const toggle = (c) => () => setDrawer(c, !document.body.classList.contains(`show-${c}`));
    $("#listBtn").addEventListener("click", toggle("list"));
    $("#layersBtn").addEventListener("click", toggle("layers"));
    $("#searchBtn").addEventListener("click", () => { setDrawer("list", true); $("#search").focus(); });
    document.querySelectorAll("[data-drawer-close]").forEach((b) => b.addEventListener("click", () => setDrawer(b.dataset.drawerClose, false)));
    $("#navBrief").addEventListener("click", startFilm);
    wireBox();
    $("#filmPause").addEventListener("click", pauseFilm);
    $("#filmEnd").addEventListener("click", () => endFilm());
    $("#filmVoice").addEventListener("click", (ev) => { filmVoice = !filmVoice; ev.currentTarget.setAttribute("aria-pressed", String(filmVoice)); ev.currentTarget.textContent = filmVoice ? "Voice on" : "Voice off"; runFilm(); });
    $("#film").addEventListener("click", (ev) => {
      const go = ev.target.closest("[data-film-go]"), e = ev.target.closest("[data-film-ev]");
      if (ev.target.closest("[data-film-all]")) {  // time to read them: the Briefing waits
        if (!filmPaused) pauseFilm();
        const list = $("#filmText .film-ev");
        list.classList.add("all"); ev.target.closest("[data-film-all]").remove();
        const next = list.querySelectorAll("button")[isMobile() ? 2 : 3]; if (next) next.focus();
      } else if (go) showScene(Number(go.dataset.filmGo)); else if (e) endFilm(e.dataset.filmEv);
    });
  }

  // ------------------------------------------------------------------ replay
  // The last 7 days played back: the map, list, counts and night shading as of a moment, moving
  // forward. An event shows at the time it happened (`time`), as we know it now, so later
  // corroboration is included; the bar says so. Carriers are left out and the needles hidden,
  // because their past readings aren't in the data, and so is the shaded territory.
  const REPLAY_MS = 450;
  const replayStep = () => ({ 6: 1, 24: 2, 72: 4 }[S.windowH] || 2) * HOUR;
  const replaySpan = () => [Date.now() - (7 * 24 - S.windowH) * HOUR, Date.now()];
  let replayTimer = 0;
  function showReplay() {
    const on = !!S.asOf, bar = $("#replayBar");
    document.body.classList.toggle("replaying", on);
    bar.hidden = !on;
    $("#replayBtn").setAttribute("aria-pressed", String(on));
    if (!on) return;
    const [from, to] = replaySpan(), range = $("#replayRange");
    range.min = "0"; range.max = String(Math.round((to - from) / HOUR)); range.value = String(Math.round((S.asOf - from) / HOUR));
    const when = `${new Date(S.asOf).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
    $("#replayWhen").textContent = when;
    range.setAttribute("aria-valuetext", when);
    $("#replayPlay").textContent = replayTimer ? "Pause" : "Play";
  }
  function replayTo(t) {
    const [from, to] = replaySpan();
    S.asOf = clamp(Math.floor(t / HOUR) * HOUR, from, to);
    // an open event closes once the moment moves out of its window; an open route, whose totals change, at once
    const open = S.selectedId && S.data.events.find((e) => e.id === S.selectedId);
    if (S.selectedFlow || (open && !passes(open))) closeDetail();
    moveSun();
    showReplay();
    renderSoon();
  }
  function pauseReplay() { clearInterval(replayTimer); replayTimer = 0; showReplay(); }
  function playReplay() {
    clearInterval(replayTimer);
    if (S.asOf >= replaySpan()[1] - replayStep()) S.asOf = replaySpan()[0];
    replayTimer = setInterval(() => {
      if (document.hidden) return;
      const next = S.asOf + replayStep();
      if (next >= replaySpan()[1]) { pauseReplay(); replayTo(replaySpan()[1]); return; }
      replayTo(next);
    }, REPLAY_MS);
    showReplay();
  }
  function startReplay(play = true) {
    if (!S.data) return;
    if (S.quick === "new") S.quick = "";  // "new" is about now
    if (S.windowH > 72) setWindow(24);  // a 7-day window has nothing to move through
    closeFly();
    if (!$("#detail").hidden) closeDetail();
    endAlert();
    alertQ.length = 0;
    $("#focusToast").hidden = true;
    replayTo(replaySpan()[0]);
    if (play && !reduceMotion) playReplay();
  }
  function exitReplay() {
    if (!S.asOf) return;
    clearInterval(replayTimer);
    replayTimer = 0;
    S.asOf = 0;
    moveSun();
    showReplay();
    renderSoon();
  }
  function leaveReplayFor(why) { exitReplay(); announce(`${why}, so the replay was closed`); }
  function wireReplay() {
    $("#replayBtn").addEventListener("click", () => (S.asOf ? exitReplay() : startReplay()));
    $("#replayPlay").addEventListener("click", () => (replayTimer ? pauseReplay() : playReplay()));
    $("#replayExit").addEventListener("click", exitReplay);
    $("#replayRange").addEventListener("input", (ev) => { const v = Number(ev.target.value); if (replayTimer) pauseReplay(); replayTo(replaySpan()[0] + v * HOUR); });
  }

  // ------------------------------------------------------------------ controls
  function legendChanged() {
    const items = document.querySelectorAll("[data-legend]");
    items.forEach((b) => b.setAttribute("aria-pressed", String(!S.off.has(b.dataset.legend))));
    S.layers = { paths: !S.off.has("paths"), supply: !S.off.has("crate"), carriers: !S.off.has("carrier") };
    if (!S.layers.paths) stopLaunches();
    if (routeBurst && S.off.has(routeBurst.money ? "coin" : "crate")) stopRouteBurst();
    $("#legendReset").hidden = !S.off.size;
    $("#legendNone").hidden = S.off.size >= items.length;
    renderSoon();
  }

  function buildStaticControls() {
    const item = (key, swatch, label) => `<li><button class="legend-item" type="button" data-legend="${key}" aria-pressed="true" title="Show or hide ${esc(label.toLowerCase())}">${swatch}<span>${esc(label)}</span></button></li>`;
    $("#legend").innerHTML = LEGEND.map(([icon, cat, label]) => item(icon, iconBadge(icon, cat, "solid", "ico-sm"), label)).join("")
      + item("paths", '<span class="line-swatch line-strike" aria-hidden="true"></span>', "Launch path");
    $("#windowSeg").innerHTML = WINDOWS.map(([label, h]) => `<button type="button" data-window="${h}" aria-pressed="${h === S.windowH}">${label}</button>`).join("");
    $("#windowSeg").style.setProperty("--seg-i", String(Math.max(0, WINDOWS.findIndex(([, x]) => x === S.windowH))));
    $("#statusList").innerHTML = Object.entries(STATUS).map(([id, s]) => `
      <li><label class="check"><input type="checkbox" data-status="${id}" checked><span class="conf-swatch conf-${s.conf}" aria-hidden="true"></span><span class="label">${esc(s.label)}</span><span class="count" data-status-count="${id}"></span></label></li>`).join("");
  }

  function setWindow(h) {
    S.windowH = h;
    document.querySelectorAll("[data-window]").forEach((x) => x.setAttribute("aria-pressed", String(Number(x.dataset.window) === h)));
    $("#windowSeg").style.setProperty("--seg-i", String(Math.max(0, WINDOWS.findIndex(([, x]) => x === h))));  // the sliding highlight
  }

  function setPanelsHidden(hidden) {
    document.body.classList.toggle("panels-hidden", hidden);
    $("#panelsToggle").setAttribute("aria-pressed", String(hidden));
    $("#panelsToggle").title = hidden ? "Show panels (H)" : "Hide panels (H)";
    $("#panelsToggleLabel").textContent = hidden ? "Show panels" : "Hide panels";
    layout();
  }
  function toggleFilters(force) {
    const panel = $("#filters");
    const open = force === undefined ? !panel.classList.contains("open") : force;
    panel.classList.toggle("open", open);
    $("#filtersToggle").setAttribute("aria-expanded", String(open));
  }

  let searchTimer, searchGlobeTimer;
  function wire() {
    setupIdleRotation(controls, $("#rotationBtn"));
    wireTension();
    wireReplay();
    wireOrbit();
    $("#quick").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-quick]");
      if (!b) return;
      S.quick = b.dataset.quick;
      $("#feedList").scrollTop = 0;
      renderSoon();
    });
    $("#helpBtn").addEventListener("click", () => $("#help").showModal());
    $("#help").addEventListener("click", (ev) => { if (ev.target === ev.currentTarget || ev.target.closest("[data-close]")) ev.currentTarget.close(); });
    $("#overviewBtn").addEventListener("click", () => {
      selectRegion("world");
      world.pointOfView({ lat: 22, lng: 28, altitude: isMobile() ? 4.2 : 1.9 }, reduceMotion ? 0 : 900);
    });
    [ ["#zoomInBtn", 0.72], ["#zoomOutBtn", 1.4] ].forEach(([id, scale]) => {
      $(id).addEventListener("click", () => {
        const pov = world.pointOfView();
        world.pointOfView({ ...pov, altitude: clamp(pov.altitude * scale, 0.12, 5.4) }, reduceMotion ? 0 : 300);
      });
    });
    // drag along the week to move through it; a plain click picks the window, as before
    let scrub = null;
    const pulse = $("#pulse"), hourAt = (ev) => { const b = pulse.firstElementChild.getBoundingClientRect(); return Date.now() - (1 - clamp((ev.clientX - b.left) / b.width, 0, 1)) * PULSE_H * HOUR; };
    pulse.addEventListener("pointerdown", (ev) => { scrub = { x: ev.clientX, on: false }; pulse.setPointerCapture(ev.pointerId); });
    pulse.addEventListener("pointermove", (ev) => {
      if (!scrub || (!scrub.on && Math.abs(ev.clientX - scrub.x) < 5) || !S.data) return;
      if (!scrub.on) { scrub.on = true; if (!S.asOf) startReplay(false); else pauseReplay(); }
      replayTo(hourAt(ev));
    });
    const scrubEnd = () => { const was = scrub && scrub.on; scrub = null; if (was) { S.scrubbed = true; setTimeout(() => { S.scrubbed = false; }, 0); } };
    pulse.addEventListener("pointerup", scrubEnd);
    pulse.addEventListener("pointercancel", scrubEnd);
    $("#pulse").addEventListener("click", (ev) => {
      if (S.scrubbed) return;
      const box = ev.currentTarget.getBoundingClientRect();
      const hoursAgo = (1 - clamp((ev.clientX - box.left) / box.width, 0, 1)) * PULSE_H;
      if (S.asOf) { pauseReplay(); replayTo(Date.now() - hoursAgo * HOUR); return; }
      const pick = WINDOWS.find(([, h]) => h >= hoursAgo) || WINDOWS[WINDOWS.length - 1];
      setWindow(pick[1]);
      renderSoon();
    });
    $("#windowSeg").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-window]");
      if (!b) return;
      if (S.asOf && Number(b.dataset.window) > 72) exitReplay();
      setWindow(Number(b.dataset.window));
      if (S.asOf) replayTo(S.asOf); else renderSoon();
    });
    $("#filters").addEventListener("change", (ev) => {
      const t = ev.target;
      if (t.dataset.status) t.checked ? S.statusOn.add(t.dataset.status) : S.statusOn.delete(t.dataset.status);
      renderSoon();
    });
    $("#legend").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-legend]");
      if (!b) return;
      const key = b.dataset.legend;
      S.off.has(key) ? S.off.delete(key) : S.off.add(key);
      legendChanged();
    });
    // "Hide everything" then tapping one entry shows only that kind.
    $("#legendReset").addEventListener("click", () => { S.off.clear(); legendChanged(); });
    $("#legendNone").addEventListener("click", () => {
      document.querySelectorAll("[data-legend]").forEach((b) => S.off.add(b.dataset.legend));
      legendChanged();
    });
    $("#regionFocus").addEventListener("click", (ev) => {
      if (ev.target.closest("[data-region]")) { if (S.country) leaveCountry(); else selectRegion("world"); }
    });
    $("#filters").addEventListener("click", (ev) => {
      const region = ev.target.closest("[data-region]");
      if (region) { selectRegion(region.dataset.region); return; }
      const hull = ev.target.closest("[data-hull]");
      if (hull) { selectCarrier(hull.dataset.hull, true); return; }
      const flow = ev.target.closest("[data-flow]");
      if (flow) { selectFlow(flow.dataset.flow, !!flow.dataset.pledge); if (isMobile()) toggleFilters(false); return; }
      const fly = ev.target.closest("[data-fly]");
      if (!fly) return;
      const t = S.theaters.find((x) => x.id === fly.dataset.fly);
      if (t) selectRegion(t.id);
    });
    $("#sourcesToggle").addEventListener("click", () => {
      const list = $("#sourcesList");
      list.hidden = !list.hidden;
      $("#sourcesToggle").setAttribute("aria-expanded", String(!list.hidden));
    });
    $("#feedList").addEventListener("pointerover", (ev) => {
      if (ev.pointerType !== "mouse") return;
      const b = ev.target.closest(".item[data-id]");
      if (b && b.dataset.id !== hotId) hotEvent(b.dataset.id);
    });
    $("#feedList").addEventListener("pointerleave", () => hotEvent(null));
    // Keep reader-opened analysis sections open through filtering and live refreshes.
    $("#feedList").addEventListener("toggle", (ev) => {
      const section = ev.target.dataset && ev.target.dataset.briefSection;
      if (section && $("#feedList").contains(ev.target)) {
        if (ev.target.open) S.briefOpen.add(section); else S.briefOpen.delete(section);
      }
    }, true);
    $("#feedList").addEventListener("click", (ev) => {
      const jump = ev.target.closest("[data-jump]");
      if (jump) { jumpTo(jump.dataset.jump, jump.dataset.jumpId); return; }
      if (ev.target.closest("[data-more]")) { S.feedLimit += FEED_PAGE; render(); return; }
      const brief = ev.target.closest("[data-brief]");
      if (brief) { openBrief(brief.dataset.brief ? { iso: brief.dataset.brief } : { world: true }); return; }
      const b = ev.target.closest("[data-id]");
      if (b) { S.lastFocus = b.dataset.id; select(b.dataset.id, true); return; }
      const fly = ev.target.closest("[data-fly]");
      const t = fly && S.theaters.find((x) => x.id === fly.dataset.fly);
      if (t) selectRegion(t.id);
    });
    const sortBtn = $("#sortToggle");
    const showSort = () => { sortBtn.textContent = S.feedSort === "important" ? "Latest first" : "Serious first"; };
    try { if (localStorage.getItem("gsm_sort") === "latest") S.feedSort = "latest"; } catch (_) { /* storage blocked */ }
    showSort();
    sortBtn.addEventListener("click", () => {
      S.feedSort = S.feedSort === "important" ? "latest" : "important";
      try { localStorage.setItem("gsm_sort", S.feedSort); } catch (_) { /* storage blocked */ }
      showSort();
      $("#feedList").scrollTop = 0;
      renderSoon();
    });
    $("#search").addEventListener("focus", () => { if (isMobile()) setSheet(2); });
    $("#search").addEventListener("input", (ev) => {
      clearTimeout(searchTimer);
      clearTimeout(searchGlobeTimer);
      searchTimer = setTimeout(() => { S.query = ev.target.value; renderListsSoon(); }, 120);
      searchGlobeTimer = setTimeout(renderSoon, 450);
    });
    // Enter goes to the first place the search names
    $("#search").addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      const j = jumpTargets(ev.target.value)[0];
      if (j) { ev.preventDefault(); jumpTo(j.kind, j.id); }
    });
    $("#filtersToggle").addEventListener("click", () => toggleFilters());
    document.addEventListener("pointerdown", (ev) => {
      if (isMobile() && $("#filters").classList.contains("open") &&
          !$("#filters").contains(ev.target) && !$("#filtersToggle").contains(ev.target)) toggleFilters(false);
    });
    $("#panelsToggle").addEventListener("click", () => setPanelsHidden(!document.body.classList.contains("panels-hidden")));
    wireSheet();
    document.addEventListener("keydown", (ev) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
      if (S.film) { filmKey(ev); return; }
      if ($("#help").open) return;  // the browser closes it on Escape
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); if (!$("#detail").hidden) closeDetail(); setDrawer("list", true); $("#search").focus(); return; }
      if (ev.key === "Escape") {
        closeFly();
        if (!$("#detail").hidden) closeDetail();
        else if (tour) finishTour();
        else if ($("#filters").classList.contains("open")) toggleFilters(false);
        else if (S.asOf) exitReplay();
        else if (listOpen()) closeList();
        else if (document.body.classList.contains("show-layers")) setDrawer("layers", false);
        else if (S.country) leaveCountry();
        else if (selectedRegion()) selectRegion("world");
      }
      if (typing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      const step = { j: 1, k: -1, ArrowRight: 1, ArrowLeft: -1 }[ev.key];
      if (step && !S.asOf && !(ev.target.closest && ev.target.closest("[role=group], input"))) { if (tour) stepTour(step); else if (!$("#detail").hidden || ev.key.length === 1) stepEvent(step); }
      if (ev.key === "b") startFilm();
      if (ev.key === "e") { if (listOpen()) closeList(); else setDrawer("list", true); }
      if (ev.key === "r") $("#replayBtn").click();
      if (ev.key === "?") $("#help").showModal();
      if (ev.key === "/") { ev.preventDefault(); if (!$("#detail").hidden) closeDetail(); setDrawer("list", true); $("#search").focus(); }
      if ((ev.key === "h" || ev.key === "H") && !isMobile()) setPanelsHidden(!document.body.classList.contains("panels-hidden"));
    });
  }

  // ------------------------------------------------------------------ boot
  const markSeen = () => { try { localStorage.setItem("gsm_lastSeen", String(Date.now())); } catch (_) { /* ignore */ } };
  window.addEventListener("pagehide", markSeen);
  setInterval(markSeen, 10 * 60e3);
  window.__appReady = true;  // the early preview in index.html stands down
  try {
    buildStaticControls();
    renderTheaters();
    wire();
    if (isMobile()) setSheet(0, true);
    layout();
    load();
  } catch (err) {
    fatal(err);
  }
  const syncAnimationVisibility = () => {
    if (document.hidden) world.pauseAnimation();
    else world.resumeAnimation();
  };
  document.addEventListener("visibilitychange", syncAnimationVisibility);
  if (document.hidden) world.pauseAnimation();
  if (!DEMO) {
    setInterval(checkForUpdate, 60e3);
    document.addEventListener("visibilitychange", () => { if (document.hidden) reloadIfIdle(); else checkForUpdate(); });
  }
  setInterval(() => {
    updateFreshness();
    if (!S.asOf) document.querySelectorAll("#feedList time").forEach((t) => { t.textContent = agoShort(Date.parse(t.dateTime)); });
  }, 30e3);
})();
