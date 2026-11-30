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
  assert.ok(/Range 2: 3× stuck \(wheel motor blocked ×2, trapped ×1\) at Target Greens \(GTC Range\); mostly early morning/.test(cl[0].pattern), cl[0].pattern);
  console.log('stuck ok:', cl[0].pattern, '|', cl[1].pattern);
})();
