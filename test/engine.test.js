const assert = require('assert');
const C = require('../extension/core.js');
const now = new Date(2026, 10, 30, 8, 30); // Mon Nov 30 2026
// ---- parser
const ctx = { names: ['Pepe'], models: ['KR236','KR238'], zones: [{name:'Backyard',ids:[1]},{name:'Wedding Lawn',ids:[8]},{name:'1',ids:[1]}] };
const p = (t) => C.parseOrder(t, now, ctx);
let o = p('Park all mowers 3-6am tonight for irrigation');
assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Tue, Dec 1 3am–6am');
o = p('park the Backyard and Wedding Lawn saturday 8am-2pm for a wedding');
assert.deepEqual(o.targets.zones, [1,8]); assert.equal(o.reason.includes('wedding'), true);
o = p('Skip mowing tomorrow because of aerification'); assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Tue, Dec 1 (all day)');
o = p('park mowers 9 to 5 wednesday'); assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Wed, Dec 2 9am–5pm');
o = p('park mowers 10pm-midnight tonight'); assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Mon, Nov 30 10pm → Tue, Dec 1 12am');
console.log('parser ok');

// ---- carve: Tue (day 2) 24h slot, park Tue 3-6am → 0-3 and 6-24
const slot = (day, h, dur, zones, pi='A') => ({ enabled:true, product_item:pi, day, starts_at:h*3600, duration:dur*3600, zones, zones_type:'mowing', operations:[1], zones_ordered:false, border_cut:false });
const base = { exclude_nights:false, temperature_threshold_low:null, slots:[slot(2,0,24,[1,2]), slot(3,7,9,[1]), slot(2,0,24,[5],'B')] };
o = p('Park all mowers 3-6am tonight for irrigation');
let out = C.carveSchedule(base, [{ start:new Date(o.start), end:new Date(o.end), uuids:['A'], zones:[] }]);
const s = out.slots.map(x=>[x.product_item,x.day,x.starts_at/3600,x.duration/3600,x.zones.join('/')].join(':'));
assert.deepEqual(s, ['A:2:0:3:1/2','A:2:6:18:1/2','A:3:7:9:1','B:2:0:24:5']);
// zone-only park: Wed zone 1 9am-noon, slot covers zones 1 only on Wed 7-16 → 7-9, 12-16
out = C.carveSchedule(base, [{ start:new Date(2026,11,2,9), end:new Date(2026,11,2,12), uuids:['A'], zones:[2] }]);
assert.equal(out.slots.length, 3); // Wed slot (zone 1) untouched since zone 2 not in it; Tue slot unaffected (not Wed)
out = C.carveSchedule(base, [{ start:new Date(2026,11,1,9), end:new Date(2026,11,1,12), uuids:['A'], zones:[2] }]);
const s2 = out.slots.map(x=>[x.product_item,x.day,x.starts_at/3600,x.duration/3600,x.zones.join('/')].join(':')).sort();
assert.deepEqual(s2, ['A:2:0:24:1','A:2:0:9:2','A:2:12:12:2','A:3:7:9:1','B:2:0:24:5'].sort());
// window crossing midnight: Mon 10pm → Tue 6am; Tue 0-24 slot → Tue 6-24
out = C.carveSchedule(base, [{ start:new Date(2026,10,30,22), end:new Date(2026,11,1,6), uuids:null, zones:[] }]);
assert.ok(out.slots.some(x=>x.product_item==='A'&&x.day===2&&x.starts_at===6*3600&&x.duration===18*3600));
console.log('carve ok');

// ---- reconcile with mock API
(async () => {
  let server = JSON.parse(JSON.stringify(base)); const puts = [];
  const api = { get: async (path) => ({ data: { schedule: JSON.parse(JSON.stringify(server)) } }), put: async (path, body) => { puts.push(path); server = JSON.parse(JSON.stringify(body)); return null; } };
  const key = '1|2|M';
  const fleet = { mowers:[{uuid:'A',name:'Pepe',model:'KR236',owner:1,map:key,slots:[]},{uuid:'B',name:'Bob',model:'KR238',owner:1,map:key,slots:[]}], maps:{ [key]:{key,uid:1,lid:2,id:'M',name:'Casa',mowers:['A','B']} } };
  const order = Object.assign(C.parseOrder('park Pepe 3-6am tonight for irrigation', now, {names:['Pepe','Bob']}), { id:'o1', apply:true });
  const state = { orders:[order], maps:{} };
  // dry run writes nothing
  let r = await C.reconcile({ api, fleet, state: JSON.parse(JSON.stringify(state)), now, dryRun:true });
  assert.equal(r[0].kind,'apply'); assert.equal(puts.length,0);
  // real apply
  r = await C.reconcile({ api, fleet, state, now });
  assert.equal(r[0].kind,'apply'); assert.equal(puts.length,1); assert.equal(puts[0],'/users/1/locations/2/maps/M/schedule');
  assert.equal(server.slots.length, 4);
  console.log('diff:', C.describeChange(base, server, fleet).join(' | '));
  // second run during window: unchanged, no write
  r = await C.reconcile({ api, fleet, state, now: new Date(2026,11,1,4) });
  assert.equal(r[0].kind,'unchanged'); assert.equal(puts.length,1);
  // after window: restore exact baseline
  r = await C.reconcile({ api, fleet, state, now: new Date(2026,11,1,7) });
  assert.equal(r[0].kind,'restore'); assert.ok(C.sameSchedule(server, base)); assert.deepEqual(state.maps, {});
  // conflict: apply, then someone edits in Kress, then Fleet+ must not overwrite
  const state2 = { orders:[Object.assign({}, order, {id:'o2'})], maps:{} };
  await C.reconcile({ api, fleet, state: state2, now });
  server.slots.push(slot(5,8,2,[9]));
  r = await C.reconcile({ api, fleet, state: state2, now: new Date(2026,11,1,7) });
  assert.equal(r[0].kind,'conflict'); assert.equal(puts.length,3);
  // two overlapping orders on same map: both carved from the same baseline, restore once both end
  server = JSON.parse(JSON.stringify(base));
  const a = Object.assign(C.parseOrder('park Pepe 3-6am tonight', now, {names:['Pepe','Bob']}), {id:'a',apply:true});
  const b = Object.assign(C.parseOrder('park all mowers tomorrow 1pm-3pm for spraying', now, {names:['Pepe','Bob']}), {id:'b',apply:true});
  const st3 = { orders:[a,b], maps:{} };
  await C.reconcile({ api, fleet, state: st3, now });
  const tue = server.slots.filter(x=>x.day===2&&x.product_item==='A').map(x=>[x.starts_at/3600,x.duration/3600]);
  assert.deepEqual(tue, [[0,3],[6,7],[15,9]]);
  await C.reconcile({ api, fleet, state: st3, now: new Date(2026,11,1,7) }); // a ended, b pending
  assert.deepEqual(server.slots.filter(x=>x.day===2&&x.product_item==='A').map(x=>[x.starts_at/3600,x.duration/3600]), [[0,13],[15,9]]);
  await C.reconcile({ api, fleet, state: st3, now: new Date(2026,11,1,16) });
  assert.ok(C.sameSchedule(server, base));
  // far-future order is not applied yet
  const far = Object.assign(C.parseOrder('park all mowers 12/20 for event', now, {}), {id:'f',apply:true});
  r = await C.reconcile({ api, fleet, state: { orders:[far], maps:{} }, now });
  assert.equal(r.length, 0);
  console.log('reconcile ok');
})().catch(e => { console.error(e); process.exit(1); });

// ---- stuck-spot history + clustering
(() => {
  const sq = (lat, lng, d) => [[lat, lng], [lat + d, lng], [lat + d, lng + d], [lat, lng + d]];
  const map = { key: 'K', name: 'GTC Range', zones: [{ id: 3, name: 'Target Greens', rings: [{ outer: sq(43.7, -111.1, 0.001), holes: [] }] }], exclusions: [] };
  const fleet = { maps: { K: map }, mowers: [] };
  const st = { history: [] };
  const mk = (name, code, lat, lng, h, day) => ({ uuid: name, name, map: 'K', owner: 1, errorCode: code, gps: [lat, lng], lastSeen: new Date(2026, 6, day, h, 10).toISOString() });
  // Same spot (within ~3 m), mostly early morning, plus an unrelated rain delay and a far-away trap
  fleet.mowers = [mk('Range 2', 9, 43.7005, -111.0995, 7, 1)]; C.recordSnapshot(st, fleet);
  fleet.mowers = [mk('Range 2', 9, 43.70051, -111.09951, 6, 3)]; C.recordSnapshot(st, fleet);
  C.recordSnapshot(st, fleet); // same report again → no duplicate
  fleet.mowers = [mk('Range 2', 1, 43.70052, -111.09949, 8, 5), mk('Range 1', 5, 43.7005, -111.0995, 7, 5)]; C.recordSnapshot(st, fleet);
  fleet.mowers = [mk('Range 1', 1, 43.7100, -111.0900, 15, 6)]; C.recordSnapshot(st, fleet);
  assert.equal(st.history.length, 5);
  const cl = C.clusterStuck(st.history, fleet);
  assert.equal(cl.length, 2); assert.equal(cl[0].count, 3); assert.equal(cl[0].where, 'Target Greens');
  assert.ok(/Range 2: 3× stuck \(wheel motor error ×2, trapped ×1\) at Target Greens \(GTC Range\); mostly early morning/.test(cl[0].pattern), cl[0].pattern);
  console.log('stuck ok:', cl[0].pattern, '|', cl[1].pattern);
})();

// ---- recurring orders
(async () => {
  const now = new Date(2026, 10, 30, 8, 30); // Mon
  const ctx = { names: ['Pepe', 'Bob'] };
  let o = C.parseOrder('Park mowers every Tuesday 5-7am for hand watering', now, ctx);
  assert.deepEqual(o.repeat.days, [2]); assert.equal(o.repeat.s, 300); assert.equal(o.repeat.e, 420);
  assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Tue, Dec 1 5am–7am');
  assert.equal(C.orderSummary(o), 'PARK all mowers · every Tue 5am–7am · hand watering');
  o = C.parseOrder('no mowing weekdays 6-8am for syringing until 12/18', now, ctx);
  assert.deepEqual(o.repeat.days, [1, 2, 3, 4, 5]); assert.ok(o.repeat.until);
  assert.ok(/every weekday 6am–8am until Dec 18/.test(C.orderSummary(o)), C.orderSummary(o));
  o = C.parseOrder('park Pepe on Mondays and Thursdays for spraying', now, ctx);
  assert.deepEqual(o.repeat.days, [1, 4]); assert.equal(o.repeat.s, 0); assert.equal(o.repeat.e, 1440);
  o = C.parseOrder('park everything tonight for irrigation', now, ctx); assert.ok(!o.repeat);
  o = C.parseOrder('Hold mowers Saturday 7am-2pm for the member-guest', now, ctx); assert.ok(!o.repeat);
  o = C.parseOrder('park all mowers every night 10pm-2am for irrigation', now, ctx);
  assert.equal(C.orderWindows(o, now, new Date(2026, 11, 3)).length, 3); // Mon, Tue, Wed nights
  // statuses
  const tue = C.parseOrder('Park mowers every Tuesday 5-7am', now, ctx);
  assert.equal(C.orderStatus(tue, now), 'upcoming');
  assert.equal(C.orderStatus(tue, new Date(2026, 11, 1, 6)), 'active');
  assert.equal(C.orderStatus(tue, new Date(2026, 11, 2, 6)), 'upcoming');

  // engine: weekly cycle apply → restore → re-apply next week
  const slot = (day, h, dur, zones, pi = 'A') => ({ enabled: true, product_item: pi, day, starts_at: h * 3600, duration: dur * 3600, zones, zones_type: 'mowing', operations: [1], zones_ordered: false, border_cut: false });
  const base = { exclude_nights: false, temperature_threshold_low: null, slots: [slot(2, 4, 6, [1])] }; // Tue 4-10am
  let server = JSON.parse(JSON.stringify(base)); let puts = 0;
  const api = { get: async () => ({ data: { schedule: JSON.parse(JSON.stringify(server)) } }), put: async (p, b) => { puts++; server = JSON.parse(JSON.stringify(b)); } };
  const key = '1|2|M';
  const fleet = { mowers: [{ uuid: 'A', name: 'Pepe', model: 'KR236', owner: 1, map: key, slots: [] }], maps: { [key]: { key, uid: 1, lid: 2, id: 'M', name: 'Casa', mowers: ['A'] } } };
  const st = { orders: [Object.assign(tue, { id: 'r1', apply: true })], maps: {} };
  await C.reconcile({ api, fleet, state: st, now });
  assert.deepEqual(server.slots.map((x) => [x.starts_at / 3600, x.duration / 3600]), [[4, 1], [7, 3]]);
  await C.reconcile({ api, fleet, state: st, now: new Date(2026, 11, 1, 8) }); // after Tue window, next Tue 7 days out
  assert.ok(C.sameSchedule(server, base));
  await C.reconcile({ api, fleet, state: st, now: new Date(2026, 11, 3, 9) }); // Thu: next Tue within 6 days → re-apply
  assert.deepEqual(server.slots.map((x) => [x.starts_at / 3600, x.duration / 3600]), [[4, 1], [7, 3]]);
  assert.equal(puts, 3);
  // plan shows the next occurrence's conflicts
  const plan = C.planOrder(tue, [{ uuid: 'A', name: 'Pepe', model: 'KR236', owner: 1, map: key, slots: [C.fromMapSlot(slot(2, 4, 6, [1]))] }], now);
  assert.equal(plan.minutesBlocked, 120);
  console.log('recurring ok');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- weather suggestions → parseable orders
(() => {
  const now = new Date(2026, 10, 30, 14, 0); // Mon 2pm
  const time = []; const temp = []; const rain = []; const gust = [];
  for (let i = 0; i < 72; i++) {
    const t = new Date(2026, 10, 30, 0, 0); t.setHours(i);
    const p = (n) => String(n).padStart(2, '0');
    time.push(`${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:00`);
    const h = t.getHours();
    temp.push(h >= 1 && h <= 7 && t.getDate() === 1 ? 28 : 40); // frost Tue 1am–7am
    rain.push(t.getDate() === 1 && h >= 15 && h <= 16 ? 0.15 : 0); // heavy rain Tue 3–5pm
    gust.push(t.getDate() === 1 && h === 12 ? 45 : 10);
  }
  const w = C.weatherOutlook({ time, temperature_2m: temp, precipitation: rain, wind_gusts_10m: gust }, now);
  assert.equal(w.low, 28); assert.equal(w.frostHours, 7);
  assert.deepEqual(w.suggestions.map((s) => s.kind), ['frost', 'wind', 'rain']); assert.equal(w.suggestions[2].order, 'Park all mowers 12/1 3pm-5pm for heavy rain');
  const frost = w.suggestions[0];
  assert.equal(frost.order, 'Park all mowers 12/1 1am-9am for frost');
  const o = C.parseOrder(frost.order, now, {});
  assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Tue, Dec 1 1am–9am'); assert.equal(o.reason, 'frost');
  console.log('weather ok:', w.suggestions.map((s) => s.detail).join(' | '));
})();

// ---- named zones are per map (ids repeat across maps)
(async () => {
  const now = new Date(2026, 10, 30, 8, 30);
  const mk = (uuid, map, zones) => ({ uuid, name: uuid, model: 'KR236', owner: 1, map, zones, slots: [] });
  const m1 = mk('A', 'K1', [{ id: 3, name: 'Target Greens' }, { id: 1, name: 'Tee' }]);
  const m2 = mk('C', 'K2', [{ id: 3, name: 'Fairway 7' }]);
  const o = C.parseOrder('park the Target Greens tomorrow for topdressing', now, { zones: [{ name: 'Target Greens', ids: [3] }, { name: 'Fairway 7', ids: [3] }] });
  assert.deepEqual(o.targets.zoneNames, ['Target Greens']);
  assert.deepEqual(C.matchMowers(o, [m1, m2]).map((m) => m.uuid), ['A']);
  const slot = (day, pi, z) => ({ enabled: true, product_item: pi, day, starts_at: 0, duration: 86400, zones: z, zones_type: 'mowing', operations: [1], zones_ordered: false, border_cut: false });
  const servers = { K1: { slots: [slot(2, 'A', [1, 3])] }, K2: { slots: [slot(2, 'C', [3])] } };
  const api = { get: async (p) => ({ data: { schedule: JSON.parse(JSON.stringify(servers[p.split('/').pop()])) } }), put: async (p, b) => { servers[p.split('/').slice(-2)[0]] = b; } };
  const fleet = { mowers: [m1, m2], maps: { K1: { key: 'K1', uid: 1, lid: 1, id: 'K1', name: 'Range', mowers: ['A'] }, K2: { key: 'K2', uid: 1, lid: 2, id: 'K2', name: 'Hole 7', mowers: ['C'] } } };
  const r = await C.reconcile({ api, fleet, state: { orders: [Object.assign(o, { id: 'z', apply: true })], maps: {} }, now });
  assert.deepEqual(r.map((x) => x.kind), ['apply']); // only Range map touched
  assert.deepEqual(servers.K2.slots[0].zones, [3]); assert.equal(servers.K2.slots[0].duration, 86400);
  assert.deepEqual(servers.K1.slots.map((x) => x.zones.join('/')), ['1']); // Target Greens (3) carved out for the whole day, Tee kept
  console.log('zones-per-map ok');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- slot crossing midnight reads correctly
assert.equal(C.fmtSlot({ day: 0, startMin: 1200, durMin: 480, zones: [] }), 'Sun 8pm–4am');
assert.equal(C.fmtSlot({ day: 1, startMin: 0, durMin: 1440, zones: [] }), 'Mon 12am–midnight');
console.log('midnight ok');

// ---- time-zone guard
(async () => {
  const at = new Date(2026, 11, 1, 12);
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(C.tzGap({ tz: local }, at), 0);
  assert.equal(C.tzOffsetMin('America/Boise', new Date(Date.UTC(2026, 11, 1, 12))), -420);
  assert.equal(C.tzOffsetMin('America/Boise', new Date(Date.UTC(2026, 6, 1, 12))), -360);
  const other = local === 'Asia/Tokyo' ? 'America/Boise' : 'Asia/Tokyo';
  const fleet = { mowers: [{ uuid: 'A', name: 'A', model: 'KR236', owner: 1, map: 'K', tz: other, slots: [] }], maps: { K: {} } };
  const o = Object.assign(C.parseOrder('park all mowers tomorrow 3-6am', new Date(2026, 10, 30, 8), {}), { id: 'x', apply: true });
  assert.deepEqual(C.desiredWindows([o], fleet, new Date(2026, 10, 30, 8)), {}); // mismatched clock → never sent
  fleet.mowers[0].tz = local;
  assert.equal(Object.keys(C.desiredWindows([o], fleet, new Date(2026, 10, 30, 8))).length, 1);
  console.log('tz guard ok (' + local + ')');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- zone naming convention, speech cleanup, zone phrases, mow orders
(async () => {
  // zone names
  const P = C.parseZoneName;
  assert.deepEqual(P('05 Rough'), { hole: 5, area: 'Rough', part: null });
  assert.deepEqual(P('05 Rough L'), { hole: 5, area: 'Rough', part: 'L' });
  assert.deepEqual(P('#7 Approach'), { hole: 7, area: 'Approach', part: null });
  assert.deepEqual(P('Hole 12 Tee Box'), { hole: 12, area: 'Tee', part: null });
  assert.deepEqual(P('Rough 05 Right'), { hole: 5, area: 'Rough', part: 'R' });
  assert.deepEqual(P('18-fescue'), { hole: 18, area: 'Native', part: null });
  assert.equal(P('Backyard'), null); assert.equal(P('Target Greens'), null); assert.equal(P('Range Landing'), null);
  assert.equal(C.conventionName({ hole: 5, area: 'Rough', part: 'L' }), '05 Rough L');
  // speech
  const N = C.normalizeSpoken;
  assert.equal(N('Go mow number five rough.'), 'go mow #5 rough');
  assert.equal(N('Park all mowers from three to six a.m. tonight for irrigation'), 'park all mowers from 3 to 6am tonight for irrigation');
  assert.equal(N('mow hole number twelve fairway at six thirty p.m. for two hours'), 'mow #12 fairway at 6:30pm for 2 hours');
  assert.equal(N('mow the fifth hole rough'), 'mow the hole 5 rough');
  assert.equal(N('park oh seven approach'), 'park 07 approach');
  assert.equal(N('mow the front nine roughs'), 'mow the front 9 roughs');
  // zone list across two maps; ids repeat between maps
  const Z = (map, id, name, aliases) => ({ map, mapName: map, id, name, conv: P(name), aliases: aliases || [] });
  const zl = [Z('F', 1, '05 Rough L'), Z('F', 2, '05 Rough R'), Z('F', 3, '05 Fairway'), Z('F', 4, '06 Rough'), Z('F', 5, '07 Approach'),
    Z('B', 1, '12 Rough'), Z('B', 2, '12 Fairway'), Z('B', 3, '15 Tee'), Z('R', 1, 'Range Landing'), Z('R', 2, 'Target Greens'), Z('R', 3, 'Backyard', ['big lawn'])];
  const R = (s) => C.resolveZones(N(s), zl).refs.map((r) => r.map + r.id).sort().join(',');
  assert.equal(R('go mow #5 rough'), 'F1,F2');
  assert.equal(R('mow 5 rough left'), 'F1');
  assert.equal(R('mow number five rough'), 'F1,F2');
  assert.equal(R('mow the rough on 5'), 'F1,F2');
  assert.equal(R('mow 5 and 6 rough'), 'F1,F2,F4');
  assert.equal(R('mow holes 5-6 roughs'), 'F1,F2,F4');
  assert.equal(R('mow the back nine roughs'), 'B1');
  assert.equal(R('mow the front nine'), 'F1,F2,F3,F4,F5');
  assert.equal(R('park hole 12'), 'B1,B2');
  assert.equal(R('park all the roughs'), 'B1,F1,F2,F4');
  assert.equal(R('park the target greens'), 'R2'); // landmark, not every "green"
  assert.equal(R('mow the big lawn'), 'R3'); // nickname
  assert.equal(R('park 7 approach saturday 8am-2pm'), 'F5');
  assert.ok(/No zone named like “09 Rough”/.test(C.resolveZones(N('mow #9 rough'), zl).missing));
  // parse: action, zones, default timing
  const now = new Date(2026, 10, 30, 9, 37);
  const ctx = { names: ['Range 2', 'Hole 7'], zoneList: zl };
  let o = C.parseOrder('Go mow number five rough', now, ctx);
  assert.equal(o.action, 'mow'); assert.equal(o.targets.zoneRefs.length, 2); assert.equal(o.targets.zoneLabel, '#5 Rough');
  assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Mon, Nov 30 9:30am–11:30am');
  assert.equal(C.orderSummary(o), 'MOW #5 Rough · Mon, Nov 30 9:30am–11:30am');
  o = C.parseOrder('mow #12 fairway tonight 8-11pm', now, ctx);
  assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Mon, Nov 30 8pm–11pm');
  o = C.parseOrder('mow 5 rough for 3 hours', now, ctx); assert.equal((new Date(o.end) - new Date(o.start)) / 3600000, 3);
  o = C.parseOrder('send Range 2 to mow the target greens until noon', now, ctx);
  assert.equal(o.action, 'mow'); assert.deepEqual(o.targets.names, ['Range 2']); assert.equal(C.fmtWindow(new Date(o.start), new Date(o.end)), 'Mon, Nov 30 9:37am–12pm');
  o = C.parseOrder('park Hole 7 tonight 3-6am for irrigation', now, ctx); // the mower named "Hole 7", not hole 7's zones
  assert.equal(o.action, 'park'); assert.deepEqual(o.targets.names, ['Hole 7']); assert.ok(!o.targets.zoneRefs);
  o = C.parseOrder('send all mowers home', now, ctx); assert.equal(o.action, 'park');
  o = C.parseOrder('mow the back nine roughs every Tuesday 6-9am', now, ctx); assert.equal(o.action, 'mow'); assert.deepEqual(o.repeat.days, [2]);
  // mow engine: Range map, R2 normally mows zones 2 (Target Greens) 7pm-4am; send it there now; a park wins over the mow
  const slot = (day, h, dur, zones, pi) => ({ enabled: true, product_item: pi, day, starts_at: h * 3600, duration: dur * 3600, zones, zones_type: 'mowing', operations: [1], zones_ordered: false, border_cut: false });
  const base = { exclude_nights: false, temperature_threshold_low: null, slots: [slot(1, 9, 4, [1], 'R2'), slot(1, 19, 9, [2], 'R2'), slot(1, 9, 4, [1], 'R1')] };
  let server = JSON.parse(JSON.stringify(base));
  const api = { get: async () => ({ data: { schedule: JSON.parse(JSON.stringify(server)) } }), put: async (p, b) => { server = JSON.parse(JSON.stringify(b)); } };
  const mower = (uuid) => ({ uuid, name: uuid === 'R2' ? 'Range 2' : 'Range 1', model: 'KR236', owner: 1, map: 'R', zones: [], slots: base.slots.filter((s) => s.product_item === uuid).map(C.fromMapSlot) });
  const fleet = { mowers: [mower('R1'), mower('R2')], maps: { R: { key: 'R', uid: 1, lid: 1, id: 'R', name: 'Range', mowers: ['R1', 'R2'] } } };
  const mo = Object.assign(C.parseOrder('go mow the target greens', now, ctx), { id: 'm1', apply: true });
  const plan = C.planOrder(mo, fleet.mowers, now);
  assert.equal(plan.kind, 'mow'); assert.deepEqual(plan.rows.map((r) => r.mower.uuid), ['R2']); // the mower that usually mows Target Greens
  const st = { orders: [mo], maps: {} };
  await C.reconcile({ api, fleet, state: st, now });
  const r2 = server.slots.filter((s) => s.product_item === 'R2' && s.day === 1).map((s) => [s.starts_at / 3600, s.duration / 3600, s.zones.join('/')]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(r2, [[9, 0.5, '1'], [9.5, 2, '2'], [11.5, 1.5, '1'], [19, 9, '2']]); // its 9am-1pm run paused 9:30-11:30, Target Greens added
  assert.deepEqual(server.slots.filter((s) => s.product_item === 'R1').map((s) => s.starts_at / 3600), [9]); // other mower untouched
  // a park (irrigation) overlapping the mow wins
  const pk = Object.assign(C.parseOrder('park all mowers today 10am-11am for irrigation', now, ctx), { id: 'p1', apply: true });
  st.orders.push(pk);
  await C.reconcile({ api, fleet, state: st, now });
  const r2b = server.slots.filter((s) => s.product_item === 'R2' && s.day === 1 && s.zones.join() === '2' && s.starts_at < 19 * 3600).map((s) => [s.starts_at / 3600, s.duration / 3600]);
  assert.deepEqual(r2b, [[9.5, 0.5], [11, 0.5]]);
  // after both end → exact baseline back
  await C.reconcile({ api, fleet, state: st, now: new Date(2026, 10, 30, 12) });
  assert.ok(C.sameSchedule(server, base));
  console.log('zones + speech + mow ok');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- mower named like a hole vs the hole's zone
(() => {
  const P = C.parseZoneName; const Z = (map, id, name) => ({ map, id, name, conv: P(name), aliases: [] });
  const zl = [Z('F', 1, '05 Rough'), Z('F', 2, '07 Rough'), Z('B', 1, '12 Rough')];
  const now = new Date(2026, 10, 30, 9, 0);
  let o = C.parseOrder('mow hole 5 rough', now, { names: ['Hole 5'], zoneList: zl });
  assert.deepEqual(o.targets.names, []); assert.deepEqual(o.targets.zoneRefs.map((r) => r.name), ['05 Rough']);
  o = C.parseOrder('park Hole 5 tonight 3-6am', now, { names: ['Hole 5'], zoneList: zl });
  assert.deepEqual(o.targets.names, ['Hole 5']); assert.ok(!o.targets.zoneRefs);
  console.log('hole-name ambiguity ok');
})();

// ---- "back 9 roughs" is not hole 9
(() => {
  const P = C.parseZoneName; const zl = ['09 Rough', '12 Rough', '15 Rough'].map((n, i) => ({ map: 'F', id: i, name: n, conv: P(n), aliases: [] }));
  const r = C.resolveZones(C.normalizeSpoken('mow the back nine roughs tomorrow from six to nine a.m.'), zl);
  assert.equal(r.label, 'Back nine Roughs'); assert.deepEqual(r.refs.map((x) => x.name), ['12 Rough', '15 Rough']);
  console.log('back nine ok');
})();

// ---- irrigation lockouts: hole ranges aren't times, zone parks read "KEEP OFF", overnight repeats
(() => {
  const P = C.parseZoneName; const zl = ['03 Rough', '05 Rough', '12 Rough', '15 Rough'].map((n, i) => ({ map: 'F', id: i, name: n, conv: P(n), aliases: [] }));
  const now = new Date(2026, 10, 30, 21, 0);
  let o = C.parseOrder('watering holes 1-9 tonight 11pm-3am', now, { names: [], zoneList: zl });
  assert.equal(new Date(o.start).getHours(), 23); assert.equal(new Date(o.end).getHours(), 3); assert.equal(o.category, 'irrigation');
  assert.ok(C.orderSummary(o).startsWith('KEEP OFF Front nine'));
  o = C.parseOrder('Keep mowers off holes 3, 5, 12 weeknights 10:30pm-4am for syringing', now, { names: [], zoneList: zl });
  assert.equal(o.action, 'park'); assert.deepEqual(o.repeat.days, [0, 1, 2, 3, 4]); assert.equal(o.repeat.s, 22 * 60 + 30);
  assert.deepEqual(o.targets.zoneRefs.map((r) => r.name), ['03 Rough', '05 Rough', '12 Rough']);
  assert.ok(C.orderSummary(o).includes('Sun–Thu nights'));
  console.log('irrigation lockout ok');
})();

// ---- durations aren't reasons; bare-number zone names never match times
(() => {
  const now = new Date(2026, 10, 30, 21, 0);
  assert.equal(C.parseOrder('mow the tub for an hour', now, { names: [] }).reason, null);
  assert.equal(C.parseOrder('go mow #5 rough for 3 hours for the photo shoot', now, { names: [] }).reason, 'the photo shoot');
  const zl = ['1', '2', '3', '4', '5', '6'].map((n, i) => ({ map: 'F', id: i, name: n, conv: C.parseZoneName(n), aliases: [] }));
  const o = C.parseOrder('park all mowers 3-6am tonight for irrigation', now, { names: [], zoneList: zl });
  assert.ok(!o.targets.zoneRefs); assert.ok(o.targets.all);
  console.log('reasons + numeric zones ok');
})();

// ---- describeZone: plain description → Fleet+ name + nicknames
(() => {
  const d = C.describeZone;
  assert.deepEqual([d('rough on 5 by the bridge up to green').name, d('rough on 5 by the bridge up to green').aliases], ['05 Rough', ['bridge']]);
  assert.equal(d('number seven approach left').name, '07 Approach L');
  assert.equal(d('5 by the green surround').name, '05 Surround');
  assert.equal(d('hole 3 tee box').name, '03 Tee');
  assert.deepEqual([d('event lawn by the clubhouse').name, d('event lawn by the clubhouse').aliases], ['Event Lawn', ['clubhouse']]);
  assert.equal(d('left rough on 14 near the cart path').name, '14 Rough L');
  console.log('describeZone ok');
})();

// ---- compass sides pick zones by center; single zone keeps whole zone with a note
(() => {
  const P = C.parseZoneName; const now = new Date(2026, 10, 30, 21, 0);
  const zl = [['05 Rough L', [43.01, -111.1]], ['05 Rough R', [43.0, -111.1]], ['07 Rough', [43.02, -111.2]]].map(([n, c], i) => ({ map: 'F', id: i, name: n, conv: P(n), aliases: [], c }));
  let o = C.parseOrder('mow north side of 5 rough', now, { names: [], zoneList: zl });
  assert.deepEqual(o.targets.zoneRefs.map((r) => r.name), ['05 Rough L']); assert.ok(o.targets.zoneLabel.includes('north side'));
  o = C.parseOrder('mow south side of 5 rough', now, { names: [], zoneList: zl });
  assert.deepEqual(o.targets.zoneRefs.map((r) => r.name), ['05 Rough R']);
  o = C.parseOrder('mow north side of 7 rough', now, { names: [], zoneList: zl });
  assert.deepEqual(o.targets.zoneRefs.map((r) => r.name), ['07 Rough']); assert.ok(o.notes.some((n) => /one zone/.test(n)));
  assert.equal(P('05 Rough N').part, 'N');
  console.log('compass sides ok');
})();

// ---- unscheduled zone goes to the mower already on that hole
(() => {
  const mk = 'F'; const mower = (uuid, name, zoneIds) => ({ uuid, name, model: 'KR236S', map: mk, owner: 1, zones: [{ id: 1, name: '05 Rough' }, { id: 2, name: '07 Rough' }, { id: 5, name: '05 Rough L' }], slots: [{ day: 1, startMin: 0, durMin: 60, zones: zoneIds, enabled: true }] });
  const ms = [mower('a', 'Hole 5', [1]), mower('b', 'Hole 7', [2])];
  const o = { targets: { names: [], models: [], zoneRefs: [{ map: mk, id: 5, name: '05 Rough L' }] } };
  assert.deepEqual(C.mowersForMow(o, ms).map((r) => r.mower.name), ['Hole 5']);
  console.log('same-hole mower ok');
})();

// ---- mowers' own timed pause: plan rules + MQTT command round trip against a fake broker
(async () => {
  const now = new Date(2026, 11, 1, 9, 0);
  const M = (name, online = true) => ({ uuid: 'u-' + name, name, model: 'KR172', owner: 70941, location: 11, online, map: 'F', slots: [], zones: [] });
  const fleet = { mowers: [M('Hole 5'), M('Hole 7')], maps: {} };
  let o = C.parseOrder('park all mowers now until 1pm for aerification', now, { names: ['Hole 5', 'Hole 7'] });
  let pp = C.pausePlan(o, fleet, now); assert.ok(pp.ok, pp.why); assert.equal(pp.minutes, 240); assert.equal(pp.mowers.length, 2);
  assert.equal(C.pausePlan(C.parseOrder('park all mowers tomorrow 3-6am', now, { names: [] }), fleet, now).ok, false, 'later windows use the schedule');
  assert.equal(C.pausePlan(C.parseOrder('park all mowers every tuesday 5-7am', now, { names: [] }), fleet, now).ok, false, 'repeats use the schedule');
  const fleetOff = { mowers: [M('Hole 5'), M('Hole 7', false)], maps: {} };
  pp = C.pausePlan(o, fleetOff, now); assert.equal(pp.ok, false); assert.match(pp.why, /Hole 7 is offline/);
  // pause orders are not carved into schedules
  const po = Object.assign({}, o, { apply: true, method: 'pause', id: 'p1' });
  assert.deepEqual(C.desiredWindows([po], { mowers: fleet.mowers, maps: {} }, now), {});
  assert.match(C.mqttUsername({ signature: 'ab+c/d=', token: 'tok.en' }), /^fleet\?x-amz-customauthorizer-signature=ab%2Bc%2Fd%3D&token=tok\.en&SDK=FleetPlus/);

  // fake AWS IoT broker over a fake WebSocket: checks CONNECT username, SUBSCRIBE, PUBLISH QoS1, replies with state
  const sent = [];
  class FakeWS {
    constructor(url, proto) { this.url = url; this.proto = proto; setTimeout(() => this.onopen && this.onopen(), 1); }
    send(bytes) {
      const b = new Uint8Array(bytes); const type = b[0] >> 4; sent.push(type);
      let i = 1; let len = 0; let mult = 1; let x; do { x = b[i++]; len += (x & 127) * mult; mult *= 128; } while (x & 128);
      const body = b.slice(i, i + len); const str = (off) => { const l = (body[off] << 8) | body[off + 1]; return [new TextDecoder().decode(body.slice(off + 2, off + 2 + l)), off + 2 + l]; };
      const reply = (arr) => setTimeout(() => this.onmessage({ data: new Uint8Array(arr).buffer }), 1);
      if (type === 1) { let off = 10; const [cid, o2] = str(off); const [user] = str(o2); this.cid = cid; this.user = user; reply([0x20, 2, 0, user.startsWith('fleet?x-amz-customauthorizer-signature=') ? 0 : 5]); }
      else if (type === 8) { const [topic] = str(2); this.sub = topic; reply([0x90, 3, body[0], body[1], 0]); }
      else if (type === 3) {
        const [topic, off] = str(0); const pid = [body[off], body[off + 1]]; this.pubTopic = topic; this.msg = JSON.parse(new TextDecoder().decode(body.slice(off + 2)));
        reply([0x40, 2, ...pid]);
        const state = new TextEncoder().encode(JSON.stringify(this.msg.sc ? { cfg: { sc: { enabled: 1, paused: this.msg.sc.paused - 1 } }, dat: { ls: 1 } } : { dat: { ls: 12, le: 0 } }));
        const t = new TextEncoder().encode(this.sub); const bodyOut = [t.length >> 8, t.length & 255, ...t, ...state];
        const lenB = []; let n = bodyOut.length; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; lenB.push(d); } while (n > 0);
        setTimeout(() => this.onmessage({ data: new Uint8Array([0x30, ...lenB, ...bodyOut]).buffer }), 5);
      }
    }
    close() { this.closed = true; }
  }
  let lastWS = null; class WS2 extends FakeWS { constructor(...a) { super(...a); lastWS = this; } }
  const api = { post: async (p) => { assert.equal(p, '/users/70941/locations/11/mqtt'); return { data: [{ endpoint: 'iot.example.test', client_id: 'cid-1', token: 'tok', signature: 's+g', items: { 'u-Hole 5': { command_in: 'KR/MW/KR172/u-Hole 5/v1/commandIn', command_out: 'KR/MW/KR172/u-Hole 5/v1/commandOut' } } }] }; } };
  const r = await C.pauseMower(api, M('Hole 5'), 240, { WebSocket: WS2 });
  assert.equal(lastWS.url, 'wss://iot.example.test/mqtt'); assert.deepEqual(lastWS.proto, ['mqtt']);
  assert.equal(lastWS.cid, 'cid-1'); assert.equal(lastWS.sub, 'KR/MW/KR172/u-Hole 5/v1/commandOut'); assert.equal(lastWS.pubTopic, 'KR/MW/KR172/u-Hole 5/v1/commandIn');
  assert.equal(lastWS.msg.uuid, 'u-Hole 5'); assert.deepEqual(lastWS.msg.sc, { paused: 240 }); assert.match(lastWS.msg.tm, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(r.acked, true); assert.equal(r.echoed, 239); assert.equal(r.confirmed, true);
  await assert.rejects(C.pauseMower(api, M('Hole 9'), 60, { WebSocket: WS2 }), /didn’t give a link/);
  console.log('mower pause ok');
  // Go-To: same link, Kress portal message shapes
  const g1 = await C.goToMower(api, M('Hole 5'), [43.8245678912, -111.2883071], { WebSocket: WS2 });
  assert.equal(lastWS.msg.cmd, 119); assert.deepEqual(lastWS.msg.rtk, { goto: [43.82456789, -111.2883071] }); assert.equal(lastWS.msg.uuid, 'u-Hole 5');
  assert.equal(g1.acked, true); assert.equal(g1.status, 12);
  await C.goToMarker(api, M('Hole 5'), { type: 'maintenance_point', id: 3 }, { WebSocket: WS2 });
  assert.equal(lastWS.msg.cmd, 122); assert.deepEqual(lastWS.msg.gotom, { type: 5, id: 3 });
  await assert.rejects(C.goToMower(api, M('Hole 5'), null, { WebSocket: WS2 }), /No spot/);
  console.log('go-to ok');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- "for N hours" with no time starts now (parks too)
(() => {
  const now = new Date(2026, 11, 1, 7, 20);
  let o = C.parseOrder('park all mowers now for 3 hours', now, { names: [] });
  assert.ok(o.understood); assert.equal(new Date(o.start).getTime(), now.getTime()); assert.equal((new Date(o.end) - new Date(o.start)) / 60000, 180);
  o = C.parseOrder('park Range 1 for 90 minutes for topdressing', now, { names: ['Range 1'] });
  assert.equal((new Date(o.end) - new Date(o.start)) / 60000, 90); assert.deepEqual(o.targets.names, ['Range 1']);
  assert.ok(C.pausePlan(o, { mowers: [{ uuid: 'r1', name: 'Range 1', online: true, owner: 1, location: 2 }] }, now).ok);
  console.log('park for N hours ok');
})();

// ---- maintenance points: reachability, map for a spot, mower ranking
(() => {
  // 100 m x 100 m square zone, with a no-go square in its middle; a second map far away
  const sq = (la, ln, d) => [[la, ln], [la + d, ln], [la + d, ln + d * 1.38], [la, ln + d * 1.38], [la, ln]];
  const z = { id: 1, name: '05 Rough L', rings: [{ outer: sq(43.8, -111.3, 0.0009), holes: [] }] };
  const ex = { id: 9, name: 'pond', rings: [{ outer: sq(43.8004, -111.2994, 0.0001), holes: [] }] };
  const mapA = { key: 'A', zones: [z], exclusions: [ex], boundaries: [], stations: [], markers: [] };
  const mapB = { key: 'B', zones: [{ id: 2, name: 'Range', rings: [{ outer: sq(43.9, -111.3, 0.0009), holes: [] }] }], exclusions: [], boundaries: [], stations: [], markers: [] };
  let r = C.reachablePoint(mapA, [43.8002, -111.2998]); assert.ok(r.ok && r.inside && r.movedM === 0);
  r = C.reachablePoint(mapA, [43.79995, -111.2995]); // ~5.5 m south of the zone
  assert.ok(r.ok && !r.inside); assert.ok(r.movedM > 4 && r.movedM < 15, 'moved ' + r.movedM); assert.ok(C.inShape(r.pt, z.rings));
  r = C.reachablePoint(mapA, [43.80045, -111.29935]); // inside the no-go
  assert.ok(r.ok && !r.inside); assert.ok(!C.inShape(r.pt, ex.rings));
  r = C.reachablePoint(mapA, [43.81, -111.3]); assert.equal(r.ok, false); assert.match(r.why, /m away/);
  const fl = { maps: { A: mapA, B: mapB }, mowers: [
    { uuid: 'a1', name: 'Far', map: 'A', online: true, caps: ['goto'], gps: [43.8008, -111.2988] },
    { uuid: 'a2', name: 'Near', map: 'A', online: true, caps: ['goto'], gps: [43.8001, -111.2999] },
    { uuid: 'a3', name: 'Off', map: 'A', online: false, caps: ['goto'], gps: [43.8001, -111.2999] },
    { uuid: 'a4', name: 'Old fw', map: 'A', online: true, caps: [], gps: [43.8001, -111.2999] },
    { uuid: 'b1', name: 'Range 1', map: 'B', online: true, caps: ['goto'] }] };
  assert.equal(C.mapForPoint(fl, [43.9004, -111.2995]).map.key, 'B');
  assert.equal(C.mapForPoint(fl, [43.79995, -111.2995]).map.key, 'A');
  assert.equal(C.mapForPoint(fl, [44.5, -111]), null);
  assert.deepEqual(C.rankMowersFor(fl, 'A', [43.8001, -111.2999]).map((x) => x.m.name), ['Near', 'Far', 'Old fw', 'Off']);
  assert.equal(C.goToAfterUpdate({ caps: [], capsAvail: ['goto', 'maps_marker_maintenance'] }), true); assert.equal(C.goToAfterUpdate({ caps: ['goto'], capsAvail: ['goto'] }), false);
  assert.equal(C.canGoTo(fl.mowers[3]), false); assert.equal(C.canGoTo(fl.mowers[0]), true);
  assert.equal(C.maintenanceDue({ bladeLeftHrs: 0 }).level, 'due'); assert.equal(C.maintenanceDue({ bladeLeftHrs: 6 }).level, 'soon'); assert.equal(C.maintenanceDue({ bladeLeftHrs: 60 }), null);
  console.log('maintenance points ok');
})();

// ---- maintenance pads: square, check, detect, carry-over, watch + stop
(async () => {
  const sq = (la, ln, d) => [[la, ln], [la + d, ln], [la + d, ln + d * 1.38], [la, ln + d * 1.38], [la, ln]];
  const big = { id: 1, name: '05 Rough', kressName: '1', rings: [{ outer: sq(43.8, -111.3, 0.0009), holes: [] }] };
  const map = { key: '1|2|M', name: 'Front (3)', uid: 1, lid: 2, zones: [big], exclusions: [{ id: 9, rings: [{ outer: sq(43.8004, -111.2994, 0.0001), holes: [] }] }], boundaries: [], stations: [], markers: [] };
  const s5 = C.squareAt([43.8002, -111.2998], 5, 0); assert.equal(s5.length, 4); assert.ok(Math.abs(C.areaM2(s5) - 25) < 0.2);
  assert.ok(Math.abs(C.areaM2(C.squareAt([43.8002, -111.2998], 5, 45)) - 25) < 0.2);
  let r = C.padCheck(map, s5); assert.ok(r.ok && r.zone.id === 1);
  r = C.padCheck(map, C.squareAt([43.80001, -111.2998], 6)); assert.equal(r.ok, false); assert.match(r.why, /outside the zone/);
  r = C.padCheck(map, C.squareAt([43.80045, -111.29935], 4)); assert.equal(r.ok, false); assert.match(r.why, /no-go/);
  r = C.padCheck(map, C.squareAt([43.9, -111.3], 4)); assert.match(r.why, /outside the mowing zones/);
  // detect: after the split, a small zone near the plan
  const pad = { id: 7, name: '7', kressName: 'Maintenance pad', rings: [{ outer: s5, holes: [] }] };
  const map2 = Object.assign({}, map, { zones: [big, pad] });
  let f = C.findPadZone(map2, { center: [43.8002, -111.2998] }); assert.equal(f.zone.id, 7); assert.ok(f.named && f.distM < 1);
  f = C.findPadZone(map2, null); assert.equal(f.zone.id, 7); // by name alone
  assert.equal(C.findPadZone(map, { center: [43.8002, -111.2998] }), null); // big zone is not a pad
  assert.match(C.bearingText([43.8, -111.3], [43.8001, -111.2999]), /^14 m north-east$/);
  // carry-over: new Kress version = new map id, same base name
  const fl = { maps: { '1|2|M2': { key: '1|2|M2', uid: 1, lid: 2, name: 'Front (4)' }, '1|3|X': { key: '1|3|X', uid: 1, lid: 3, name: 'Range' } } };
  assert.deepEqual(C.mapCarryOver(['1|2|M'], fl, { '1|2|M': 'Front (3)' }), [{ from: '1|2|M', to: '1|2|M2', name: 'Front (4)' }]);
  assert.deepEqual(C.mapCarryOver(['1|2|M'], fl, { '1|2|M': 'Back nine' }), []);
  assert.deepEqual(C.mapCarryOver(['1|2|M', '1|2|M2'], fl, {}), []);
  // watch: link stays open, reports positions, stops when inside
  const posts = [];
  class WatchWS {
    constructor(url) { this.url = url; setTimeout(() => this.onopen && this.onopen(), 1); }
    send(bytes) {
      const b = new Uint8Array(bytes); const type = b[0] >> 4;
      const out = (arr) => setTimeout(() => this.onmessage && this.onmessage({ data: new Uint8Array(arr).buffer }), 2);
      const pub = (obj, ms) => { const t = new TextEncoder().encode('out'); const p = new TextEncoder().encode(JSON.stringify(obj)); const body = [0, t.length, ...t, ...p]; setTimeout(() => this.onmessage && this.onmessage({ data: new Uint8Array([0x30, body.length, ...body]).buffer }), ms); };
      if (type === 1) out([0x20, 2, 0, 0]);
      else if (type === 8) { posts.push('sub'); pub({ dat: { ls: 3, modules: { '4G': { gps: { coo: [43.8008, -111.2988] } } } } }, 5); pub({ dat: { ls: 7, modules: { '4G': { gps: { coo: [43.80021, -111.29981] } } } } }, 15); }
    }
    close() { this.closed = true; }
  }
  const api = { post: async () => ({ data: [{ endpoint: 'iot.t', client_id: 'c', token: 't', signature: 's', items: { U: { command_in: 'in', command_out: 'out' } } }] }) };
  const seen = [];
  const w = await C.watchMower(api, { uuid: 'U', owner: 1, location: 2, name: 'R' }, (dat) => { const p = C.datPos(dat); seen.push(p); return p && C.inShape(p, pad.rings); }, { WebSocket: WatchWS, timeoutMs: 2000 });
  assert.equal(w.arrived, true); assert.equal(w.reports, 2); assert.equal(seen.length, 2);
  const w2 = await C.watchMower(api, { uuid: 'U', owner: 1, location: 2, name: 'R' }, () => false, { WebSocket: WatchWS, timeoutMs: 60 });
  assert.equal(w2.arrived, false);
  assert.equal(C.CMD.pause, 2);
  console.log('maintenance pads ok');
})().catch((e) => { console.error(e); process.exit(1); });

// ---- trips without Go-To: start zones / follow border messages, edge plan, arrival along the edge
(async () => {
  const sq = (la, ln, d) => [[la, ln], [la + d, ln], [la + d, ln + d * 1.38], [la, ln + d * 1.38]];
  const ring = sq(43.8, -111.3, 0.0009); // ~100 m square
  const map = { key: 'k', zones: [{ id: 4, name: 'Range Tee', rings: [{ outer: ring, holes: [] }] }], exclusions: [], boundaries: [], stations: [], markers: [] };
  const plan = C.edgePlan(map, [43.79990, -111.29950]); // 11 m south of the south edge (off the turf)
  assert.ok(plan.ok && plan.zone.id === 4); assert.ok(Math.abs(plan.perim - 400) < 5, plan.perim); assert.ok(plan.fromTargetM > 10 && plan.fromTargetM < 12, plan.fromTargetM);
  assert.ok(plan.etaMin >= 14 && plan.etaMin <= 16, plan.etaMin);
  const at = (p) => C.arcPos(plan.ring, p);
  // driving east along the south edge toward the target: not yet, then passed between two reports
  assert.equal(C.edgeArrived(plan, null, at([43.8, -111.2997])), false);
  assert.equal(C.edgeArrived(plan, at([43.8, -111.2997]), at([43.8, -111.2993])), true, 'passed the target between reports');
  assert.equal(C.edgeArrived(plan, at([43.8, -111.2985]), at([43.8, -111.2982])), false, 'already past, moving away');
  assert.equal(C.edgeArrived(plan, null, at([43.80001, -111.29951])), true, 'right at it');
  assert.equal(C.edgeArrived(plan, null, at([43.8004, -111.2994])), false, 'inside the zone, off the edge');
  // command shapes (portal: Start with cut, FollowBorder with cut.z, Stop)
  const sent = []; const api = { post: async () => ({ data: [{ endpoint: 'e', client_id: 'c', token: 't', signature: 's', items: { U: { command_in: 'in', command_out: 'out' } } }] }) };
  class W { constructor() { setTimeout(() => this.onopen(), 1); } send(b) { b = new Uint8Array(b); const ty = b[0] >> 4; const r = (a) => setTimeout(() => this.onmessage({ data: new Uint8Array(a).buffer }), 1);
    if (ty === 1) r([0x20, 2, 0, 0]); else if (ty === 8) r([0x90, 3, 0, 1, 0]); else if (ty === 3) { let i = 1; while (b[i] & 128) i++; i++; const tl = (b[i] << 8) | b[i + 1]; const body = b.slice(i + 2 + tl + 2); sent.push(JSON.parse(new TextDecoder().decode(body))); r([0x40, 2, 0, 1]); const st = new TextEncoder().encode(JSON.stringify({ dat: { ls: 4 } })); const t = new TextEncoder().encode('out'); const bo = [0, 3, ...t, ...st]; r([0x30, bo.length, ...bo]); } } close() {} }
  const M = { uuid: 'U', owner: 1, location: 2, name: 'R' };
  await C.followBorder(api, M, [4], { WebSocket: W }); await C.startZones(api, M, [4], { WebSocket: W }); await C.stopMower(api, M, { WebSocket: W });
  assert.deepEqual(sent.map((m) => [m.cmd, m.cut]), [[4, { z: [4] }], [1, { z: [4], zo: 0, b: 0 }], [2, undefined]]);
  console.log('edge trips ok');
})().catch((e) => { console.error(e); process.exit(1); });
