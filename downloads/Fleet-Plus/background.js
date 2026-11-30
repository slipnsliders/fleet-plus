/* Fleet+ background (while Chrome is open), every 10 minutes:
 *  - records any mower errors with their position (stuck-spot history), for dealer and fleet logins
 *  - fleet logins: sends park windows that are now due and restores schedules whose order ended
 * Only acts on orders someone already confirmed in the app.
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
  const lock = (await chrome.storage.local.get(LK))[LK];
  if (lock && Date.now() - lock < 60000) return;
  await chrome.storage.local.set({ [LK]: Date.now() });
  try {
    const api = C.makeApi({ getToken: token });
    let fleet;
    try { fleet = await C.loadFleet(api); } catch (e) { return; } // not signed in; try next tick
    const st = Object.assign({ orders: [], maps: {}, history: [], events: [] }, (await chrome.storage.local.get(KEY))[KEY]);
    const added = C.recordSnapshot(st, fleet);
    let changed = []; let bad = [];
    if (fleet.mode === 'fleet') {
      const work = st.orders.some((o) => o.apply && !o.cancelled) || Object.keys(st.maps || {}).length;
      if (work) {
        const res = await C.reconcile({ api, fleet, state: st });
        changed = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
        bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      }
    }
    // Merge into the freshest copy so edits made in the app meanwhile aren't lost.
    const fresh = Object.assign({ orders: [], maps: {}, history: [], events: [] }, (await chrome.storage.local.get(KEY))[KEY]);
    fresh.history = C.mergeHistory(fresh.history, st.history);
    if (fleet.mode === 'fleet') fresh.maps = st.maps;
    if (changed.length) {
      fresh.events = [...changed.map((r) => ({ at: new Date().toISOString(), text: `(background) ${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}` })), ...(fresh.events || [])].slice(0, 200);
    }
    await chrome.storage.local.set({ [KEY]: fresh });
    const errNow = fleet.mowers.filter((m) => m.errorCode).length;
    chrome.action.setBadgeText({ text: bad.length ? '!' : errNow ? String(errNow) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#c0392b' });
    void added;
  } finally {
    await chrome.storage.local.remove(LK);
  }
}

chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10, delayInMinutes: 1 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10, delayInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'fleetplus') tick(); });
