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
    const added = st.features && st.features.history === false ? [] : C.recordSnapshot(st, fleet);
    let changed = []; let bad = [];
    const runnerOn = !!(st.runner && st.runner.on && st.runner.repo && st.runner.token); // the runner sends/restores; this device only records
    if (fleet.mode === 'fleet' && !runnerOn) {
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
    fresh.lastTick = new Date().toISOString();
    if (fleet.mode === 'fleet' && !runnerOn) fresh.maps = st.maps;
    if (changed.length) {
      fresh.events = [...changed.map((r) => ({ at: new Date().toISOString(), text: `(background) ${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}` })), ...(fresh.events || [])].slice(0, 200);
    }
    await chrome.storage.local.set({ [KEY]: fresh });
    // Desktop alerts for errors reported in the last 45 minutes (skips old errors found on first run).
    if (fresh.alerts !== false && self.chrome.notifications) {
      const recent = added.filter((e) => Date.now() - new Date(e.t) < 45 * 60000);
      for (const e of recent.slice(0, 5)) {
        const map = e.m && fleet.maps[e.m];
        const where = map && e.p ? C.placeName(map, e.p) : null;
        try {
          chrome.notifications.create('fp-' + e.k, {
            type: 'basic', iconUrl: 'icon128.png', priority: 2,
            title: `${e.n}: ${C.ERROR_HINT[e.c] || 'error ' + e.c}`,
            message: [where, map && map.name].filter(Boolean).join(' · ') || 'Open Fleet+ for details',
          });
        } catch (err) { /* notifications blocked */ }
      }
    }
    const errNow = fleet.mowers.filter((m) => m.errorCode).length;
    chrome.action.setBadgeText({ text: bad.length ? '!' : errNow ? String(errNow) : '' });
    chrome.action.setBadgeBackgroundColor({ color: '#c0392b' });
  } finally {
    await chrome.storage.local.remove(LK);
  }
}

chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10, delayInMinutes: 1 }));
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('fleetplus', { periodInMinutes: 10, delayInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'fleetplus') tick(); });

// Alerts are an optional permission (turned on from the toolbar pop-up), so updates never need a new permission prompt.
function hookNotifications() {
  if (!chrome.notifications || hookNotifications.done) return;
  hookNotifications.done = true;
  chrome.notifications.onClicked.addListener((id) => {
    if (!id.startsWith('fp-')) return;
    chrome.tabs.create({ url: 'https://fleet.kress.com/home' });
    chrome.notifications.clear(id);
  });
}
hookNotifications();
chrome.permissions.onAdded.addListener(hookNotifications);
