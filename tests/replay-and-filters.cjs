// Replay (the map as of a past moment), the one-tap filters, and going to a place from the search.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const code = fs.readFileSync('site/app.js', 'utf8');
const section = (from, to) => { const a = code.indexOf(from), b = code.indexOf(to, a); assert(a >= 0 && b > a, from); return code.slice(a, b); };
const H = 3600000, now = Date.now();
const S = { data: null, asOf: 0, quick: '', windowH: 24, statusOn: new Set(['corroborated', 'unconfirmed']), off: new Set(), query: '',
  country: null, feedSort: 'latest', theaters: [{ id: 'indopac', name: 'Indo-Pacific' }], fleet: [{ hull: 'CVN-73', short: 'U.S.S. George Washington' }] };
const context = { S, HOUR: H, Date, inScope: () => true, legendKey: e => e.type, matches: () => true, isNew: e => !!e.fresh, byImportance: e => e,
  ISO_NUM: new Map([['TW', '158'], ['QA', '634']]), countryName: c => ({ TW: 'Taiwan', QA: 'Qatar' }[c]),
  CITIES: { a: [['Taipei', 25, 121, 1]], b: [['Taipei', 25, 121, 1], ['Port Sudan', 19.6, 37.2]] }, clamp: (x, a, b) => Math.max(a, Math.min(b, x)) };
vm.createContext(context);
vm.runInContext([section('  const quickMatch =', '  const visibleEvents'), section('  let countryNames = null;', '  const jumpHtml'),
  section('  function whenLabel(', "  // The list's own order"), section('  const replaySpan =', '  let replayTimer'),
  'this.api = { passes, jumpTargets, whenLabel, replaySpan };'].join('\n'), context);
const { passes, jumpTargets, whenLabel, replaySpan } = context.api;
const ev = (hoursAgo, o = {}) => ({ _t: now - hoursAgo * H, status: 'unconfirmed', type: 'airstrike', severity: 1, ...o });

assert(passes(ev(1)) && !passes(ev(30)), 'Live: the last 24 hours');
S.asOf = now - 48 * H;
assert(passes(ev(50)) && passes(ev(71)), 'Replay: the 24 hours up to the moment');
assert(!passes(ev(47)) && !passes(ev(1)), 'Replay never shows an event before it happened');
assert(!passes(ev(73)));
assert.equal(whenLabel(S.asOf - 2 * H, S.asOf), '1 to 3 hours before');
S.asOf = 0;
assert.equal(whenLabel(now - 2 * H, now), '1 to 3 hours ago');
assert.equal(Math.round((replaySpan()[1] - replaySpan()[0]) / H), 144, 'The first moment has a full window of data behind it');

S.quick = 'serious';
assert(passes(ev(1, { severity: 3 })) && !passes(ev(1, { severity: 2 })));
S.quick = 'confirmed';
assert(passes(ev(1, { status: 'corroborated' })) && !passes(ev(1)));
S.quick = 'new';
assert(passes(ev(1, { fresh: true })) && !passes(ev(1)));
S.quick = '';

assert.deepEqual([...jumpTargets('tai')].map(j => j.kind + ':' + j.id), ['Country:TW', 'City:Taipei'], 'Each place once');
assert.equal(jumpTargets('sudan')[0].id, 'Port Sudan', 'Any word of the name');
assert.equal(jumpTargets('washington')[0].id, 'CVN-73');
assert.equal(jumpTargets('t').length, 0, 'One letter is too little to go on');
assert(/carrierOnMap = \(c\) => !S\.asOf && /.test(code) && /controlLayers = \(\) => S\.asOf \? \[\]/.test(code), "Today's carriers and territory are never shown as the past");
for (const f of ['  function openBrief(', '  function selectCarrier(']) assert(section(f, '\n  }').includes('if (S.asOf) leaveReplayFor('), f + ' shows today, so it closes the replay');
assert(/open && !passes\(open\)\)\) closeDetail/.test(code), 'An open event closes when the replay leaves its window');
assert(/k !== "new" \|\| !S\.asOf/.test(code), 'New is not offered in a replay');
console.log('replay and filters ok');
