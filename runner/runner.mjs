#!/usr/bin/env node
/**
 * Fleet+ runner — applies and restores Fleet+ orders without a browser open.
 *
 *   node runner.mjs check  [--dir <state repo>]   read-only: can we sign in and see the fleet?
 *   node runner.mjs plan   [--dir <state repo>]   read-only: what would a run change right now?
 *   node runner.mjs run    [--dir <state repo>]   record stuck history, send due orders, restore ended ones
 *
 * Env: KRESS_EMAIL, KRESS_PASSWORD (required)
 *      FLEETPLUS_TZ   course time zone, e.g. America/Boise (default: the mowers' own time zone)
 *      FLEETPLUS_DRY_RUN=1   never write to Kress (same as plan, but keeps recording history)
 *
 * State lives in <dir>/state/ (a private GitHub repo when run from Actions):
 *   orders.json   { orders: [...] }            written by the Fleet+ extension (and only read here)
 *   engine.json   { maps, events, lastRun… }   written here: what Fleet+ changed, so it can put it back
 *   history.json  [ ...error events ]          written here: stuck tracker data, merged by the extension
 *   token.enc     encrypted refresh token      written here, so the runner doesn't log in from scratch every run
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require(join(here, '..', 'extension', 'core.js'));

const ID = process.env.FLEETPLUS_ID_URL || 'https://id.kress.com'; // overridable for tests
const FLEET = process.env.FLEETPLUS_FLEET_URL || 'https://fleet.kress.com';
const APP_CLIENT_ID = '931d4bc4-3192-405a-be78-98e43486dc59'; // Kress app client (as used by pyworxcloud / Home Assistant)
const UA = `FleetPlus-runner/${C.VERSION} (+https://github.com/slipnsliders/fleet-plus)`;
const HISTORY_CAP = 5000;

// ---------------- small helpers ----------------
const args = process.argv.slice(2);
const mode = (args.find((a) => !a.startsWith('--')) || 'run').toLowerCase();
const dirArg = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : process.cwd();
const STATE = join(dirArg, 'state');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const readJson = (f, dflt) => { try { return JSON.parse(readFileSync(join(STATE, f), 'utf8')); } catch { return dflt; } };
const writeJson = (f, v) => { mkdirSync(STATE, { recursive: true }); writeFileSync(join(STATE, f), JSON.stringify(v, null, 2) + '\n'); };

// ---------------- token cache (refresh token, AES-256-GCM, key from the password) ----------------
function keyFor(secret, salt) { return crypto.scryptSync(secret, salt, 32); }
function seal(obj, secret) {
  const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFor(secret, salt), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return [salt, iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}
function unseal(txt, secret) {
  const [salt, iv, tag, data] = txt.trim().split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', keyFor(secret, salt), iv); d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
}

// ---------------- Kress sign-in ----------------
async function oauth(body) {
  const r = await fetch(`${ID}/oauth/token`, { method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(Object.assign({ client_id: APP_CLIENT_ID, scope: '*' }, body)) });
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch { /* not json */ }
  if (!r.ok || !j || !j.access_token) {
    const why = j && (j.error_description || j.message || j.error) || (/just a moment|cf-chl/i.test(txt) ? 'blocked by Cloudflare' : `HTTP ${r.status}`);
    const e = new Error(`Kress sign-in failed: ${why}`); e.status = r.status; throw e;
  }
  return { access: j.access_token, refresh: j.refresh_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
}
async function signIn(email, password) {
  const tokFile = join(STATE, 'token.enc');
  let cached = null;
  if (existsSync(tokFile)) { try { cached = unseal(readFileSync(tokFile, 'utf8'), password + '|' + email); } catch { cached = null; } }
  let t = null;
  if (cached && cached.exp > Date.now() + 10 * 60000 && process.env.FLEETPLUS_FORCE_REFRESH !== '1') t = cached;
  else if (cached && cached.refresh) { try { t = await oauth({ grant_type: 'refresh_token', refresh_token: cached.refresh }); log('signed in (refreshed token)'); } catch (e) { log('refresh failed, signing in again:', e.message); } }
  if (!t) { t = await oauth({ grant_type: 'password', username: email, password }); log('signed in (email + password)'); }
  mkdirSync(STATE, { recursive: true }); writeFileSync(tokFile, seal(t, password + '|' + email) + '\n');
  return t;
}

// ---------------- fleet.kress.com API with a tiny cookie jar ----------------
function fleetFetch(accessToken) {
  const jar = new Map([['token', accessToken]]);
  const absorb = (r) => { const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []; for (const sc of list) { const [kv] = sc.split(';'); const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); } };
  const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  const f = async (url, opt = {}) => {
    const headers = Object.assign({ 'User-Agent': UA, Cookie: cookie(), Referer: FLEET + '/home' }, opt.headers || {});
    url = String(url).replace('https://fleet.kress.com', FLEET);
    const r = await fetch(url, { method: opt.method || 'GET', headers, body: opt.body, redirect: 'manual' });
    absorb(r); return r;
  };
  const xsrf = async () => {
    if (!jar.has('XSRF-TOKEN')) { try { await f(FLEET + '/home'); } catch { /* ignore */ } }
    return jar.has('XSRF-TOKEN') ? decodeURIComponent(jar.get('XSRF-TOKEN')) : null;
  };
  return { fetch: f, xsrf };
}

const dryRunMode = () => mode === 'plan' || process.env.FLEETPLUS_DRY_RUN === '1';

// ---------------- main ----------------
async function main() {
  const email = process.env.KRESS_EMAIL; const password = process.env.KRESS_PASSWORD;
  const status = { mode, at: new Date().toISOString(), version: C.VERSION, ok: false, steps: [] };
  const step = (name, ok, detail) => { status.steps.push({ name, ok, detail }); log(ok ? '✓' : '✗', name, detail || ''); };
  const engine = readJson('engine.json', { maps: {}, events: [] });
  const finish = (code) => {
    // Fail the GitHub job (which emails the repo owner) only when a problem is new, not every run it persists.
    status.failSig = code ? status.steps.filter((x) => !x.ok && x.name !== 'Time zone').map((x) => x.name + ':' + (x.detail || '')).join('|') : '';
    if (code && engine.lastRun && engine.lastRun.failSig === status.failSig) { status.repeat = true; code = 0; }
    engine.lastRun = status; if (status.ok) engine.lastOk = status.at;
    writeJson('engine.json', engine); // every mode records its result so the extension can show it
    process.exitCode = code;
  };
  if (!email || !password) { step('settings', false, 'KRESS_EMAIL and KRESS_PASSWORD secrets are not set'); return finish(1); }

  let tok;
  try { tok = await signIn(email, password); step('Kress sign-in', true); } catch (e) { step('Kress sign-in', false, e.message); return finish(1); }

  let ff = fleetFetch(tok.access);
  let api = C.makeApi({ fetch: ff.fetch, getToken: ff.xsrf });
  let fleet;
  try { fleet = await C.loadFleet(api); } catch (e0) {
    // A cached token Kress no longer accepts: get a fresh one and try once more.
    try { process.env.FLEETPLUS_FORCE_REFRESH = '1'; tok = await signIn(email, password); ff = fleetFetch(tok.access); api = C.makeApi({ fetch: ff.fetch, getToken: ff.xsrf }); fleet = await C.loadFleet(api); } catch (e) { fleet = null; }
  }
  if (!fleet) { const e = { message: 'Not signed in to Kress Fleet.' }; {
    step('Fleet access', false, `${e.message} The Kress app sign-in worked, but fleet.kress.com did not accept it.`);
    return finish(1);
  } }
  const maps = Object.values(fleet.maps || {});
  step('Fleet access', true, `${fleet.mode} login · ${fleet.mowers.length} mower(s) · ${maps.length} map(s)`);
  status.fleet = { mode: fleet.mode, mowers: fleet.mowers.length, maps: maps.map((m) => m.name) };

  // Course time zone: the engine plans in local time, so run in the mowers' zone.
  const zones = {}; fleet.mowers.forEach((m) => { if (m.tz) zones[m.tz] = (zones[m.tz] || 0) + 1; });
  const tz = process.env.FLEETPLUS_TZ || Object.entries(zones).sort((a, b) => b[1] - a[1]).map(([z]) => z)[0];
  if (tz) process.env.TZ = tz;
  const wrongTz = fleet.mowers.filter((m) => C.tzGap(m) !== 0);
  step('Time zone', !wrongTz.length, `${tz || 'unknown'}${wrongTz.length ? ` · ${wrongTz.map((m) => m.name).join(', ')} on another zone (their maps are skipped)` : ''}`);
  status.tz = tz || null;

  // Stuck history
  const hist = readJson('history.json', []);
  const st = { history: hist };
  const added = C.recordSnapshot(st, fleet);
  writeJson('history.json', st.history.slice(-HISTORY_CAP));
  step('Stuck history', true, `${added.length} new event(s) · ${st.history.length} kept`);

  if (mode === 'check') {
    const xs = await ff.xsrf();
    step('Write token', !!xs, xs ? 'Kress gave a write (XSRF) token' : 'No XSRF token yet; writes may be refused');
    status.ok = status.steps.every((s) => s.ok || s.name === 'Time zone');
    return finish(status.ok ? 0 : 1);
  }
  if (fleet.mode !== 'fleet') { step('Orders', false, 'Orders need a fleet commander login (this is a dealer login).'); status.ok = true; return finish(0); }

  const ordersDoc = readJson('orders.json', { orders: [] });
  if (ordersDoc.paused) { step('Orders', true, 'Runner paused from Fleet+ (no changes sent)'); status.ok = true; return finish(0); }
  const orders = (ordersDoc.orders || []);
  // Schedules a Fleet+ device changed before the runner took over: adopt them so the runner can put them back.
  const ho = readJson('handoff.json', null);
  if (ho && ho.maps) {
    engine.maps = engine.maps || {}; let n = 0;
    for (const [k, v] of Object.entries(ho.maps)) if (!engine.maps[k]) { engine.maps[k] = v; n++; }
    if (!dryRunMode()) { try { unlinkSync(join(STATE, 'handoff.json')); } catch { /* gone */ } }
    step('Handover', true, `${n} edited schedule(s) taken over from ${ho.by || 'a Fleet+ device'}`);
  }
  // "Overwrite with Fleet+ version" / "Keep the Kress version" after a conflict, sent from Fleet+.
  engine.forceDone = engine.forceDone || {};
  const forced = []; const forgotten = [];
  for (const f of ordersDoc.force || []) {
    if (!f || !f.key || (engine.forceDone[f.key] && engine.forceDone[f.key] >= f.at)) continue;
    if (f.forget) { if (!dryRunMode()) { delete (engine.maps || {})[f.key]; engine.forceDone[f.key] = f.at; } forgotten.push(f.key); }
    else forced.push(f);
  }
  // Skip maps whose mowers run on another time zone.
  const badKeys = new Set(wrongTz.map((m) => m.map).filter(Boolean));
  const state = { orders, maps: engine.maps || {} };
  const dry = dryRunMode();
  const keys = badKeys.size ? [...new Set([...Object.keys(C.desiredWindows(orders, fleet, new Date())), ...Object.keys(state.maps)])].filter((k) => !badKeys.has(k)) : null;
  let res = [];
  try {
    for (const f of forced) {
      if (state.maps[f.key]) state.maps[f.key].conflict = null;
      res.push(...await C.reconcile({ api, fleet, state, dryRun: dry, force: true, onlyKeys: [f.key] }));
      if (!dry) engine.forceDone[f.key] = f.at;
    }
    const rest = (keys || [...new Set([...Object.keys(C.desiredWindows(orders, fleet, new Date())), ...Object.keys(state.maps)])]).filter((k) => !forced.some((f) => f.key === k));
    res.push(...await C.reconcile({ api, fleet, state, dryRun: dry, onlyKeys: rest }));
  } catch (e) { step('Orders', false, e.message); return finish(1); }
  const summary = res.filter((r) => r.kind !== 'unchanged').map((r) => ({ kind: r.kind, map: r.mapName, note: r.note || null, changes: r.before && r.after ? C.describeChange(r.before, r.after, fleet, r.key) : [] }));
  status.results = summary;
  const bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
  const did = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
  step(dry ? 'Plan (nothing sent)' : 'Orders', !bad.length, `${did.length ? did.map((r) => `${dry ? 'would ' : ''}${r.kind === 'apply' ? 'apply' : 'restore'} ${r.mapName}`).join('; ') : 'nothing due'}${bad.length ? ' · ' + bad.map((r) => `${r.mapName}: ${r.note}`).join('; ') : ''}`);
  if (!dry) {
    engine.maps = state.maps;
    const now = new Date().toISOString();
    engine.events = [...did.map((r) => ({ at: now, text: `(runner) ${r.kind === 'apply' ? 'Sent order changes to' : 'Restored schedule on'} ${r.mapName}`, lines: C.describeChange(r.before, r.after, fleet, r.key) })), ...bad.map((r) => ({ at: now, text: `(runner) ${r.mapName}: ${r.note}` })), ...(engine.events || [])].slice(0, 300);
  }
  status.ok = !bad.length;
  return finish(bad.length ? 2 : 0);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
