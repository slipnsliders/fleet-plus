// Fleet+ runner against a fake Kress (id.kress.com + fleet.kress.com) — sign-in, check, apply, restore, conflict, refresh.
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const C = createRequire(import.meta.url)(join(here, '..', 'extension', 'core.js'));
const TZ = 'America/Boise';
process.env.TZ = TZ;

// ---------- fake Kress ----------
const K = { email: 'super@example.com', password: 'pw-123', access: null, refresh: null, logins: 0, refreshes: 0, puts: [], expiresIn: 3600, xsrf: 'xsrf-abc', badXsrf: 0 };
const U = 70941; const L = 11; const M = 5;
const baseSchedule = { exclude_nights: false, temperature_threshold_low: 0, slots: [
  // Every night 9pm–3am, mower u1 on zones 1+2; Wednesday also 3am–5am
  ...[0, 1, 2, 3, 4, 5, 6].map((d) => ({ enabled: true, product_item: 'u1', day: d, starts_at: 21 * 3600, duration: 6 * 3600, zones: [1, 2], zones_type: 'mowing', operations: [1], zones_ordered: false, border_cut: false })),
] };
let schedule = JSON.parse(JSON.stringify(baseSchedule));
const ring = (lat, lng, d = 0.0004) => [{ points: [[lat - d, lng - d], [lat - d, lng + d], [lat + d, lng + d], [lat + d, lng - d]], children: [] }];
const mapDetail = () => ({ data: { map: { id: M, name: 'Front Nine', active: true }, metadata: { height: 50 }, schedule,
  layers: { boundaries: [{ id: 1, name: 'Course', contours: ring(43.7, -111.1, 0.003), zones: [{ id: 1, name: '05 Rough', contours: ring(43.7, -111.1) }, { id: 2, name: '07 Rough', contours: ring(43.701, -111.1) }] }], exclusions: [], markers: [] } } });
const mowerItem = { uuid: 'u1', serial_number: 'S1', owner_id: U, location_id: L, preferences: { name: 'Hole 5', timezone: TZ }, product: { code: 'KR236S' } };

function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach((c) => { const i = c.indexOf('='); if (i > 0) o[c.slice(0, i).trim()] = c.slice(i + 1).trim(); }); return o; }
const json = (res, code, body, headers = {}) => { res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, headers)); res.end(JSON.stringify(body)); };
const server = http.createServer(async (req, res) => {
  let body = ''; for await (const ch of req) body += ch;
  const url = req.url.split('?')[0];
  if (req.method === 'POST' && url === '/oauth/token') {
    const b = JSON.parse(body || '{}');
    if (b.client_id !== '931d4bc4-3192-405a-be78-98e43486dc59') return json(res, 401, { error: 'invalid_client' });
    if (b.grant_type === 'password') { if (b.username !== K.email || b.password !== K.password) return json(res, 400, { error: 'invalid_grant', error_description: 'The user credentials were incorrect.' }); K.logins++; }
    else if (b.grant_type === 'refresh_token') { if (b.refresh_token !== K.refresh) return json(res, 400, { error: 'invalid_request', error_description: 'The refresh token is invalid.' }); K.refreshes++; }
    else return json(res, 400, { error: 'unsupported_grant_type' });
    K.access = 'acc-' + Math.random().toString(36).slice(2); K.refresh = 'ref-' + Math.random().toString(36).slice(2);
    return json(res, 200, { token_type: 'Bearer', expires_in: K.expiresIn, access_token: K.access, refresh_token: K.refresh });
  }
  if (url === '/home') { res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': [`XSRF-TOKEN=${encodeURIComponent(K.xsrf)}; path=/`, 'fleet_session=s1; path=/; httponly'] }); return res.end('<html></html>'); }
  if (!url.startsWith('/api/')) { res.writeHead(404); return res.end(); }
  if (cookies(req).token !== K.access || !K.access) return json(res, 401, { message: 'Unauthenticated.' });
  const p = url.slice(4);
  if (p === '/actor') return json(res, 200, { data: { id: U, name: 'Benton' } });
  if (p === '/dealer/product-items') return json(res, 403, { message: 'Forbidden' });
  if (p === `/users/${U}/locations`) return json(res, 200, { data: [{ location: { id: L, name: 'Pinecrest' }, permission: 'owner' }] });
  if (p === `/users/${U}/locations/${L}/items`) return json(res, 200, { data: { product_items: [mowerItem] } });
  if (p === `/users/${U}/locations/${L}/product-items/u1`) return json(res, 200, { data: { product_item: mowerItem, online: true, counters: { blade_work_time: 3600 * 40, mower_work_time: 3600 * 500 }, status: { state: JSON.stringify({ dat: { ls: 7, le: 0, bt: { p: 80 } } }) }, position: { timestamp: new Date().toISOString(), position: [43.7, -111.1] } } });
  if (p === `/users/${U}/locations/${L}/maps`) return json(res, 200, { data: [{ map: { id: M, name: 'Front Nine', active: true }, product_items_allocated: ['u1'] }] });
  if (p === `/users/${U}/locations/${L}/maps/${M}` && req.method === 'GET') return json(res, 200, mapDetail());
  if (p === `/users/${U}/locations/${L}/maps/${M}/schedule` && req.method === 'PUT') {
    if (req.headers['x-xsrf-token'] !== K.xsrf || cookies(req)['XSRF-TOKEN'] !== encodeURIComponent(K.xsrf)) { K.badXsrf++; return json(res, 419, { message: 'CSRF token mismatch.' }); }
    schedule = JSON.parse(body); K.puts.push(schedule); return json(res, 200, { data: schedule });
  }
  return json(res, 404, { message: 'Not found ' + p });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------- run the runner as a child process (async, so the fake server keeps answering) ----------
import { spawn } from 'node:child_process';
const dir = mkdtempSync(join(tmpdir(), 'fpr-')); mkdirSync(join(dir, 'state'));
const run = (mode, env = {}) => new Promise((resolve) => {
  const ch = spawn(process.execPath, [join(here, '..', 'runner', 'runner.mjs'), mode, '--dir', dir], {
    env: Object.assign({}, process.env, { KRESS_EMAIL: K.email, KRESS_PASSWORD: K.password, FLEETPLUS_ID_URL: base, FLEETPLUS_FLEET_URL: base, TZ: 'UTC' }, env) });
  let out = ''; ch.stdout.on('data', (d) => { out += d; }); ch.stderr.on('data', (d) => { out += d; });
  ch.on('close', (code) => resolve({ code, out, engine: JSON.parse(readFileSync(join(dir, 'state', 'engine.json'), 'utf8')) }));
});
const setOrders = (orders, extra = {}) => writeFileSync(join(dir, 'state', 'orders.json'), JSON.stringify(Object.assign({ orders }, extra)));
const fail = (r) => { console.error(r.out); };

try {
  // 1) check: signs in, sees the fleet, gets a write token, picks the mowers' time zone, encrypts the token cache
  let r = await run('check');
  if (r.code !== 0) fail(r);
  assert.equal(r.code, 0); assert.equal(r.engine.lastRun.ok, true); assert.equal(r.engine.lastRun.tz, TZ);
  assert.ok(r.engine.lastRun.steps.find((s) => s.name === 'Write token').ok);
  assert.equal(K.logins, 1);
  const enc = readFileSync(join(dir, 'state', 'token.enc'), 'utf8');
  assert.ok(!enc.includes(K.refresh) && !enc.includes(K.access), 'token cache is encrypted');
  console.log('runner check ok');

  // 2) cached token is reused (no new login)
  r = await run('check'); assert.equal(r.code, 0); assert.equal(K.logins, 1);
  console.log('runner token reuse ok');

  // 3) an order tonight 11pm–1am (course time) → plan shows it, run sends it
  const now = new Date();
  const ord = Object.assign(C.parseOrder('park all mowers tonight 11pm-1am for irrigation', now, { names: ['Hole 5'] }), { id: 'o1', apply: true, created: now.toISOString() });
  assert.ok(ord.understood, 'order parsed');
  setOrders([ord]);
  r = await run('plan'); assert.equal(r.code, 0); assert.equal(K.puts.length, 0, 'plan sends nothing');
  assert.match(r.out, /would apply Front Nine/);
  r = await run('run'); if (r.code !== 0) fail(r);
  assert.equal(r.code, 0); assert.equal(K.puts.length, 1, 'one schedule write');
  const tonight = new Date(ord.start).getDay();
  const s = K.puts[0].slots.filter((x) => x.day === tonight).sort((a, b) => a.starts_at - b.starts_at);
  assert.equal(s[0].starts_at, 21 * 3600); assert.equal(s[0].duration, 2 * 3600, 'tonight now stops at 11pm (course time)');
  assert.ok(r.engine.maps[`${U}|${L}|${M}`], 'runner remembers what it changed');
  assert.ok(r.engine.events[0].text.includes('Sent order changes to Front Nine'));
  console.log('runner apply ok');

  // 4) nothing new → no write
  r = await run('run'); assert.equal(r.code, 0); assert.equal(K.puts.length, 1);
  console.log('runner idempotent ok');

  // 5) order cancelled → schedule put back exactly
  setOrders([Object.assign({}, ord, { cancelled: true })]);
  r = await run('run'); assert.equal(r.code, 0); assert.equal(K.puts.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(K.puts[1].slots)), JSON.parse(JSON.stringify(baseSchedule.slots)));
  assert.deepEqual(r.engine.maps, {});
  assert.ok(r.engine.events[0].text.includes('Restored schedule on Front Nine'));
  console.log('runner restore ok');

  // 6) someone edits the schedule in Kress while an order is applied → conflict, no overwrite
  setOrders([ord]); r = await run('run'); assert.equal(K.puts.length, 3);
  schedule = JSON.parse(JSON.stringify(schedule)); schedule.slots[0].duration = 3600; // human edit
  setOrders([Object.assign({}, ord, { cancelled: true })]);
  r = await run('run'); assert.equal(r.code, 2); assert.equal(K.puts.length, 3, 'no overwrite on conflict');
  assert.match(r.engine.lastRun.steps.at(-1).detail, /changed in the Kress app/);
  console.log('runner conflict ok');

  // 6b) "Overwrite with Fleet+ version" from the extension → runner restores despite the conflict, once
  const KEY = `${U}|${L}|${M}`;
  setOrders([Object.assign({}, ord, { cancelled: true })], { force: [{ key: KEY, at: new Date().toISOString() }] });
  r = await run('run'); assert.equal(r.code, 0, r.out); assert.equal(K.puts.length, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(K.puts[3].slots)), JSON.parse(JSON.stringify(baseSchedule.slots)));
  assert.deepEqual(r.engine.maps, {}); assert.ok(r.engine.forceDone[KEY]);
  r = await run('run'); assert.equal(K.puts.length, 4, 'force is used once');
  console.log('runner force ok');

  // 6c) "Keep the Kress version": runner forgets the map and never restores it
  setOrders([ord]); r = await run('run'); assert.equal(K.puts.length, 5);
  schedule = JSON.parse(JSON.stringify(schedule)); schedule.slots[1].duration = 1800;
  setOrders([Object.assign({}, ord, { cancelled: true })], { force: [{ key: KEY, at: new Date(Date.now() + 1000).toISOString(), forget: true }] });
  r = await run('run'); assert.equal(r.code, 0, r.out); assert.equal(K.puts.length, 5); assert.deepEqual(r.engine.maps, {});
  console.log('runner forget ok');

  // 6d) handover from a device that had already edited a schedule
  schedule = JSON.parse(JSON.stringify(baseSchedule)); const edited = JSON.parse(JSON.stringify(baseSchedule)); edited.slots[0].duration = 7200; schedule = edited;
  writeFileSync(join(dir, 'state', 'handoff.json'), JSON.stringify({ by: 'Benton', maps: { [KEY]: { baseline: baseSchedule, lastWritten: edited, conflict: null, orderIds: ['old'], mapName: 'Front Nine' } } }));
  setOrders([]);
  r = await run('run'); assert.equal(r.code, 0, r.out); assert.equal(K.puts.length, 6, 'runner restores what the device changed');
  assert.deepEqual(JSON.parse(JSON.stringify(K.puts[5].slots)), JSON.parse(JSON.stringify(baseSchedule.slots)));
  assert.ok(!existsSync(join(dir, 'state', 'handoff.json')), 'handoff consumed');
  assert.ok(r.engine.lastRun.steps.some((x) => x.name === 'Handover'));
  console.log('runner handover ok');

  // 7) paused from Fleet+ → nothing sent
  setOrders([ord], { paused: true }); r = await run('run'); assert.equal(r.code, 0); assert.equal(K.puts.length, 6);
  console.log('runner pause ok');

  // 8) expired access token → refresh grant (not a new password login)
  K.expiresIn = 60; K.access = null; // server forgets the old access token
  writeFileSync(join(dir, 'state', 'token.enc'), readFileSync(join(dir, 'state', 'token.enc'), 'utf8')); // unchanged cache (exp in the future, so force expiry below)
  r = await run('check', { FLEETPLUS_FORCE_REFRESH: '1' }); assert.equal(r.code, 0); assert.equal(K.refreshes, 1); assert.equal(K.logins, 1);
  console.log('runner refresh ok');

  // 8b) server drops the access token mid-life → runner re-signs-in and carries on
  K.access = 'revoked'; r = await run('check'); assert.equal(r.code, 0, r.out); assert.equal(K.refreshes, 2);
  console.log('runner token retry ok');

  // 9) wrong password → clear message, exit 1
  r = await run('check', { KRESS_PASSWORD: 'nope' }); assert.equal(r.code, 1);
  assert.match(r.engine.lastRun.steps[0].detail, /credentials were incorrect/);
  console.log('runner bad password ok');

  // 10) stuck history recorded when a mower is in error
  console.log('runner all ok');
} finally { server.close(); }
