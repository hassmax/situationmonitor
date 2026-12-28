// The order events are shown in, the box, and how a one-event Briefing scene is told.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const code = fs.readFileSync('site/app.js', 'utf8'), html = fs.readFileSync('site/index.html', 'utf8');
const section = (from, to) => { const a = code.indexOf(from), b = code.indexOf(to, a); assert(a >= 0 && b > a, from); return code.slice(a, b); };
const context = { isDiplomacy: e => e.type === 'diplomacy', DAY: 864e5, onMap: () => true, S: { feedSort: 'important' }, module: {} };
vm.createContext(context);
vm.runInContext(['const toRad = (d) => (d * Math.PI) / 180;', section('  function km(', '  const hugAlt'), section('  const CONF_RANK =', '  // How much an event matters'),
  section('  const bySeverity =', '  const feedOrder ='), 'const TOUR_N = 5;', section('  const target =', '  function boxBody('), section('  const oneEvent =', '  function buildScenes('),
  'this.api = { bySeverity, sameStory, topStories, oneEvent };'].join('\n'), context);
const { bySeverity, sameStory, topStories, oneEvent } = context.api;
const at = (id, severity, status, type = 'airstrike', h = 1, more = {}) => ({ id, severity, status, type, _t: Date.now() - h * 3600e3, lat: 1, lon: 1, ...more });
const listed = bySeverity([at('minor', 1, 'corroborated', 'airstrike', 0), at('old', 3, 'corroborated', 'airstrike', 0, { possibly_old: true }), at('talks', 3, 'corroborated', 'diplomacy', 0),
  at('claim', 3, 'claimed', 'airstrike', 0), at('sure', 3, 'corroborated', 'airstrike', 20), at('newer', 3, 'corroborated', 'airstrike', 2), at('mid', 2, 'corroborated', 'airstrike', 0)]).map(e => e.id).join();
assert.equal(listed, 'newer,sure,claim,talks,mid,minor,old', 'Severity first, strictly; a possibly old story last');
assert(sameStory(at('a', 3, 'claimed'), at('b', 3, 'corroborated', 'airstrike', 30)), 'One incident reported twice is one stop');
assert(!sameStory(at('a', 3, 'claimed'), at('b', 3, 'claimed', 'airstrike', 1, { lat: 9 })) && !sameStory(at('a', 3, 'claimed'), at('b', 3, 'claimed', 'ground')));
const spread = [1, 2, 3, 4, 5, 6].map(n => at(`s${n}`, 3, 'claimed', 'airstrike', n, { lat: n * 9 }));
assert.equal(topStories([at('old', 3, 'claimed', 'airstrike', 0, { lat: 80, possibly_old: true }), spread[0], at('twin', 3, 'claimed', 'airstrike', 1.5, { lat: 9 }), ...spread.slice(1)]).map(e => e.id).join(),
  's1,s2,s3,s4,s5', 'Five different stories, without likely repeats or possibly old ones');
const cuba = (id, country, lat) => at(id, 3, 'corroborated', 'airstrike', 1, { lat, country, attacker: 'US', parties: ['CU', 'US'] });
assert(sameStory(cuba('a', 'CU', 23), cuba('b', 'US', 39)), 'The strike and its aftermath reported from Washington are one story');
assert(!sameStory(cuba('a', 'CU', 23), at('c', 3, 'corroborated', 'airstrike', 1, { lat: 39, country: 'YE', attacker: 'US', parties: ['US', 'YE'] })), 'Two countries struck are two');
const hit = (country, lat, attacker) => at(country + lat, 3, 'claimed', 'airstrike', 1, { lat, country, attacker, parties: ['US', 'IL', country] });
assert(!sameStory(hit('YE', 15, 'US'), hit('IR', 35, 'US')), 'A shared ally does not make two strikes one');
assert(!sameStory(hit('LB', 33, 'IL'), hit('IL', 33, 'LB')), 'Nor are blows traded by two sides one');
assert(!sameStory(hit('LB', 33.9, 'IL'), hit('SY', 33.5, 'IL')), 'Beirut and Damascus are two stories, however close');
assert.equal(bySeverity([at('kyiv', 3, 'corroborated', 'missile_drone', 1, { sources_count: 2 }), at('cuba', 3, 'corroborated', 'airstrike', 2, { sources_count: 8 })])[0].id, 'cuba', 'Between equals, the most widely reported first');
assert(!/GSMEmbers|embers\.js|city-lights|gsmLights/.test(code + html), 'No lights (the owner, 2026-12-28)');
for (const id of ['box', 'boxText', 'boxPrev', 'boxNext', 'boxFull', 'boxClose', 'boxTour', 'boxLine']) assert(html.includes(`id="${id}"`), id);
const scene = oneEvent({ id: 'event-1', kicker: 'Latin America · Unconfirmed', title: 'Tehran', body: 'A minister spoke.' });
assert.equal(scene.title, 'A minister spoke.');
assert.equal(scene.kicker, 'Latin America · Unconfirmed · Tehran');
// A data refresh in the middle of the Briefing, with the real story module
const story = require('../site/story.js');
const film = { S: { data: { events: [] }, scenes: [] }, window: { GSMStory: story }, shown: [], announce() {}, drawFilmBar() {}, runFilm() {}, performance: { now: () => 0 } };
vm.createContext(film);
vm.runInContext(['let filmList = [], filmAt = 0, filmPaused = true, filmLeft = 0, filmFrom = 0; const showScene = (i) => { shown.push(i); };',
  section('  const pinScene =', '  function showScene('),
  'this.start = (l, at) => { filmList = l.map(pinScene); filmAt = at; shown.length = 0; }; this.look = () => [filmList.map((s) => s.id).join(), filmAt]; this.reconcile = reconcileFilm;'].join('\n'), film);
let clock = Date.now();
film.Date = { now: () => clock };
const start = clock, iso = (h) => new Date(start - h * 3600e3).toISOString();
const ev2 = (id, h = 2) => ({ id, theater: 't', status: 'corroborated', severity: 2, summary: id, time: iso(h), lat: 1, lon: 1 });
const src = ['a', 'b', 'c', 'd'].map(id => ev2(id));
const made = (data) => story.build(data, start).map(s => ({ ...s, told: s }));
const only = (data, ids) => ids.map(id => made(data).find(s => s.id === id));
const refresh = (events, at, { from = src, ids = ['event-a', 'event-b', 'event-c'], fresh = [], analysis = null, later = null, after = 0 } = {}) => {
  clock = start; film.S.data = { events: from, analysis }; film.start(only(film.S.data, ids), at);
  clock = start + after; film.S.data = { events, analysis: later }; film.S.scenes = fresh.map(id => only({ events }, [id])[0]);
  film.reconcile(); return [...film.look(), film.shown.join()].join(' / ').replaceAll('event-', '');
};
const without = (id, change) => src.flatMap(e => (e.id !== id ? [e] : change ? [{ ...e, ...change }] : []));
assert.equal(refresh([...src].reverse(), 1), 'a,b,c / 1 / ', 'Reordered data leaves playback alone');
assert.equal(refresh(without('a'), 1), 'b,c / 0 / ', 'An earlier scene goes; the one on screen stays');
assert.equal(refresh(without('b'), 1), 'a,c / 1 / 1', 'The scene on screen lost its evidence: the next replaces it');
for (const change of [{ status: 'claimed' }, { possibly_old: true }, { unchecked: true }, { summary: 'new words' }, { theater: 'u' }, { lat: 9 }]) {
  assert.equal(refresh(without('b', change), 1), 'a,c / 1 / 1', JSON.stringify(change));
}
assert.equal(refresh(without('b'), 1, { fresh: ['event-d', 'event-a'] }), 'a,c,d / 1 / 1', 'New scenes join the end, never one already told');
const old = without('b', { time: iso(24 - 30 / 3600) });
assert.equal(refresh(old, 1, { from: old, after: 1000 }), 'a,b,c / 1 / ', 'Still inside the last 24 hours');
assert.equal(refresh(old, 1, { from: old, after: 60000 }), 'a,c / 1 / 1', 'An event that passed 24 hours goes');
// judgments, with enough other events that a grouped scene is chosen
const many = [...'abcdefgh'].map(id => ev2(id));
const analysis = (j = {}, h = 1) => ({ generated_at: iso(h), regions: [{ theater: 't', judgments: [{ headline: 'H', text: 'T', trend: 'steady', ids: ['b', 'c'], ...j }] }] });
const brief = made({ events: many, analysis: analysis() }).find(s => s.id.startsWith('brief-')).id, one = 'event-a';
const judge = (later, at = 0, events = many) => refresh(events, at, { from: many, ids: [one, brief], analysis: analysis(), later });
assert.equal(judge(analysis(), 1), `a,${brief} / 1 / `, 'A judgment still published plays on');
for (const [why, later] of Object.entries({ withdrawn: null, expired: analysis({}, 7), reworded: analysis({ text: 'U' }), 'new trend': analysis({ trend: 'de-escalating' }), 'new evidence': analysis({ ids: ['b', 'd'] }) })) {
  assert.equal(judge(later), 'a / 0 / ', why);
}
// the lead passes 24 hours and the other cited event takes over: fine, unless the old lead has moved
const pair = [ev2('b', 23.9), ev2('c', 23.95), ...[...'adefgh'].map(id => ev2(id))].map(e => (e.id === 'c' ? { ...e, time: iso(5), severity: 1 } : e));
const lead = made({ events: pair, analysis: analysis() }).find(s => s.id.startsWith('brief-'));
assert.equal(lead.id, 'brief-b');
const later = start + 3600e3, moved = pair.map(e => (e.id === 'b' ? { ...e, lat: 2 } : e));
assert.equal(story.holds({ events: pair, analysis: analysis() }, lead, later), true, 'Another event leading is the same story');
assert.equal(story.holds({ events: moved, analysis: analysis() }, lead, later), false, 'The camera would be where neither event is');
assert(html.indexOf('src="story.js') < html.indexOf('src="app.js'), 'story.js loads first');
assert(html.indexOf('orbit.css') > html.indexOf('plate.css'), 'orbit.css loads last');
console.log('orbit ok');
