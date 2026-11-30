/* Fleet+ background: keeps confirmed orders in sync while Chrome is open.
 * Every 10 minutes: send park windows that are now due, restore schedules whose order ended.
 * Only acts on orders someone already confirmed in the panel.
 */
importScripts('core.js', 'updater.js');
const C = self.FleetPlusCore;
const KEY = 'fleetplus.v2';
const LK = 'fleetplus.lock';

async function token() {
  try {
    const c = await chrome.cookies.get({ url: 'https://fleet.kress.com', name: 'XSRF-TOKEN' });
    if (c && c.value) return decodeURIComponent(c.value);
  } catch (e) { /* fall through */ }
  try {
    const html = await (await fetch('https://fleet.kress.com/home', { credentials: 'include' })).text();
    const m = html.match(/<meta[^>]+name="csrf-token"[^>]+content="([^"]+)"/);
    return m ? m[1] : null;
  } catch (e) { return null; }
}

async function tick() {
  const st = (await chrome.storage.local.get(KEY))[KEY];
  if (!st) return;
  const work = (st.orders || []).some((o) => o.apply && !o.cancelled && new Date(o.end) > new Date(Date.now() - 864e5)) || Object.keys(st.maps || {}).length;
  if (!work) return;
  const lock = (await chrome.storage.local.get(LK))[LK];
  if (lock && Date.now() - lock < 60000) return;
  await chrome.storage.local.set({ [LK]: Date.now() });
  try {
    const api = C.makeApi({ getToken: token });
    let fleet;
    try { fleet = await C.loadFleet(api); } catch (e) { return; } // not signed in; try next tick
    if (fleet.mode !== 'fleet') return;
    const res = await C.reconcile({ api, fleet, state: st });
    const changed = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
    if (changed.length) {
      st.events = [...changed.map((r) => ({ at: new Date().toISOString(), text: `(background) ${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}` })), ...(st.events || [])].slice(0, 200);
    }
    await chrome.storage.local.set({ [KEY]: st });
    const bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
    if (bad.length) chrome.action.setBadgeText({ text: '!' }); else chrome.action.setBadgeText({ text: '' });
  } finally {
    await chrome.storage.local.remove(LK);
  }
}

chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'fleetplus') tick(); });
