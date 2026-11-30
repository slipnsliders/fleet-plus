/* Fleet+ panel — v0.2.0. Needs core.js loaded first (FleetPlusCore). */
(function () {
  'use strict';
  const C = globalThis.FleetPlusCore;
  if (!C) return;
  if (window.__fleetPlus) { window.__fleetPlus.toggle(true); return; }
  if (!/(^|\.)fleet\.kress\.com$/.test(location.hostname)) {
    alert('Fleet+ only works on fleet.kress.com. Open Kress Fleet, sign in, then tap the Fleet+ bookmark again.');
    return;
  }
  const VERSION = C.VERSION;
  const DAY = 86400000;

  // ---------- storage (extension: chrome.storage.local, bookmarklet: localStorage) ----------
  const KEY = 'fleetplus.v2';
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const storage = {
    async load() {
      try {
        if (hasChrome) { const r = await chrome.storage.local.get(KEY); return r[KEY] || {}; }
        return JSON.parse(localStorage.getItem(KEY)) || {};
      } catch (e) { return {}; }
    },
    async save(v) {
      try { if (hasChrome) await chrome.storage.local.set({ [KEY]: v }); else localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* storage blocked */ }
    },
  };
  let S = { orders: [], maps: {}, scopeOwner: '', author: '', events: [] };
  const persist = () => storage.save(S);
  const logEvent = (text) => { S.events = [{ at: new Date().toISOString(), text }, ...(S.events || [])].slice(0, 200); };

  function xsrf() {
    const c = document.cookie.split('; ').find((x) => x.startsWith('XSRF-TOKEN='));
    if (c) { try { return decodeURIComponent(c.slice(11)); } catch (e) { return c.slice(11); } }
    const m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute('content') : null;
  }
  const api = C.makeApi({ getToken: async () => xsrf() });

  let fleet = null; let loading = false; let loadError = null;
  let busy = false; let banner = null; let confirmState = null; let tab = 'orders'; let draft = null; let filter = '';

  async function withLock(fn) {
    const LK = 'fleetplus.lock';
    const now = Date.now();
    try {
      const cur = hasChrome ? (await chrome.storage.local.get(LK))[LK] : Number(localStorage.getItem(LK));
      if (cur && now - cur < 60000) throw new Error('Fleet+ is already updating schedules (another tab or the background). Try again in a minute.');
      if (hasChrome) await chrome.storage.local.set({ [LK]: now }); else localStorage.setItem(LK, String(now));
      return await fn();
    } finally {
      try { if (hasChrome) await chrome.storage.local.remove(LK); else localStorage.removeItem(LK); } catch (e) { /* ignore */ }
    }
  }

  async function refresh({ sync = true } = {}) {
    loading = true; loadError = null; render();
    try {
      S = Object.assign({ orders: [], maps: {}, scopeOwner: '', author: '', events: [] }, await storage.load());
      fleet = await C.loadFleet(api);
      if (!S.author && fleet.actor) S.author = [fleet.actor.name, fleet.actor.surname].filter(Boolean).join(' ');
      if (sync && fleet.mode === 'fleet') await syncSchedules();
    } catch (e) { loadError = e.message || String(e); }
    loading = false; render();
  }

  /** Apply due orders and restore finished ones (already-confirmed orders only). */
  async function syncSchedules() {
    const pending = (S.orders || []).some((o) => o.apply && !o.cancelled) || Object.keys(S.maps || {}).length;
    if (!pending) return;
    try {
      const res = await withLock(() => C.reconcile({ api, fleet, state: S }));
      const changed = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
      changed.forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const conflicts = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      if (changed.length) { banner = { cls: 'ok', text: changed.map((r) => `${r.kind === 'apply' ? 'Sent park window to' : 'Restored normal schedule on'} ${r.mapName}`).join(' · ') }; fleet = await C.loadFleet(api); }
      if (conflicts.length) banner = { cls: 'bad', text: conflicts.map((r) => `${r.mapName}: ${r.note}`).join(' · ') };
      await persist();
    } catch (e) { banner = { cls: 'bad', text: e.message }; }
  }

  // ---------- DOM ----------
  const host = document.createElement('div'); host.id = 'fleetplus-host';
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  root.innerHTML = `<style>
    :host{all:initial}*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
    .fab{position:fixed;right:16px;bottom:16px;z-index:2147483646;background:#1f4d2b;color:#fff;border:0;border-radius:28px;padding:12px 18px;font-size:15px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}
    .panel{position:fixed;top:0;right:0;bottom:0;width:min(520px,100vw);z-index:2147483647;background:#f6f7f5;color:#1b1f1b;box-shadow:-6px 0 24px rgba(0,0,0,.25);display:flex;flex-direction:column;transform:translateX(105%);transition:transform .2s}
    .panel.open{transform:none}
    header{background:#1f4d2b;color:#fff;padding:12px 14px;display:flex;align-items:center;gap:10px}
    header h1{font-size:17px;margin:0;flex:1}header button{background:transparent;border:1px solid rgba(255,255,255,.5);color:#fff;border-radius:8px;padding:6px 10px;font-size:14px;cursor:pointer}
    nav{display:flex;background:#fff;border-bottom:1px solid #dde2dc}nav button{flex:1;border:0;background:none;padding:12px 4px;font-size:15px;color:#566;cursor:pointer;border-bottom:3px solid transparent}
    nav button.on{color:#1f4d2b;font-weight:700;border-bottom-color:#1f4d2b}
    main{flex:1;overflow:auto;padding:12px}
    .card{background:#fff;border:1px solid #e1e5df;border-radius:12px;padding:12px;margin-bottom:10px}
    .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.muted{color:#6b756b;font-size:13px}
    .pill{display:inline-block;border-radius:999px;padding:2px 8px;font-size:12px;font-weight:600;background:#eef1ed;color:#445}
    .ok{background:#dcf2e1;color:#1d6b33}.warn{background:#fff1d6;color:#8a5a00}.bad{background:#fde0de;color:#a3261b}.info{background:#e1ecfb;color:#1d4f91}
    textarea,input,select{width:100%;font-size:16px;padding:10px;border:1px solid #cfd6cd;border-radius:10px;background:#fff;color:inherit}
    textarea{min-height:70px;resize:vertical}input[type=checkbox]{width:auto;transform:scale(1.3);margin-right:8px}
    .btn{border:0;border-radius:10px;padding:10px 14px;font-size:15px;font-weight:600;cursor:pointer;background:#1f4d2b;color:#fff}
    .btn.ghost{background:#eef1ed;color:#1f4d2b}.btn.danger{background:#fde0de;color:#a3261b}.btn:disabled{opacity:.45;cursor:not-allowed}
    .chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.chip{border:1px solid #cfd6cd;background:#fff;border-radius:999px;padding:6px 10px;font-size:13px;cursor:pointer}
    .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:6px;margin-top:6px}
    .kv{background:#f3f5f2;border-radius:8px;padding:6px 8px;font-size:12px}.kv b{display:block;font-size:15px}
    h2{font-size:15px;margin:14px 0 8px}ul{margin:6px 0 0 18px;padding:0}li{margin:2px 0;font-size:13px}
    .bar{height:6px;border-radius:3px;background:#e4e8e3;overflow:hidden}.bar i{display:block;height:100%;background:#2f8a46}
    .banner{border-radius:10px;padding:10px;font-size:13px;margin-bottom:10px;border:1px solid transparent}
    .diff{font-family:ui-monospace,Menlo,monospace;font-size:12px;background:#f3f5f2;border-radius:8px;padding:8px;white-space:pre-wrap}
    label.check{display:flex;align-items:center;font-size:14px;margin-top:8px}
  </style>
  <button class="fab" id="fab">Fleet+</button>
  <div class="panel" id="panel">
    <header><h1>Fleet+ <span style="font-weight:400;font-size:12px;opacity:.8">v${VERSION}</span></h1><button id="refresh">Refresh</button><button id="close">✕</button></header>
    <nav><button data-tab="orders" class="on">Orders</button><button data-tab="board">Board</button><button data-tab="log">Log</button></nav>
    <main id="main"></main>
  </div>`;
  const $ = (s) => root.querySelector(s);
  const panel = $('#panel');
  function toggle(force) {
    const open = force != null ? force : !panel.classList.contains('open');
    panel.classList.toggle('open', open);
    if (open && !fleet && !loading) refresh();
  }
  $('#fab').onclick = () => toggle();
  $('#close').onclick = () => toggle(false);
  $('#refresh').onclick = () => refresh();
  root.querySelectorAll('nav button').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; root.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b)); render(); }; });

  const canApply = () => fleet && fleet.mode === 'fleet';
  const mowers = () => (fleet ? fleet.mowers.filter((m) => !S.scopeOwner || String(m.owner) === String(S.scopeOwner)) : []);
  const ownerName = (id) => { const o = fleet && fleet.owners.find((x) => String(x.id) === String(id)); return o ? o.name : `Customer ${id}`; };
  function ctx() {
    const ms = mowers(); const zmap = {};
    ms.forEach((m) => (m.zones || []).forEach((z) => { if (z.name) (zmap[z.name] = zmap[z.name] || new Set()).add(z.id); }));
    return { names: [...new Set(ms.map((m) => m.name))], models: [...new Set(ms.map((m) => m.model))], owners: fleet ? fleet.owners : [], zones: Object.entries(zmap).map(([name, ids]) => ({ name, ids: [...ids] })) };
  }
  const toLocalInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

  function header() {
    let h = '';
    if (banner) h += `<div class="banner ${banner.cls}">${esc(banner.text)} <a href="#" id="dismiss" style="float:right">✕</a></div>`;
    if (loading) return h + '<div class="muted">Loading fleet…</div>';
    if (loadError) return h + `<div class="banner bad">${esc(loadError)}</div>`;
    if (!fleet) return h;
    if (fleet.mode === 'dealer') {
      const owners = [...new Set(fleet.mowers.map((m) => m.owner))];
      h += `<div class="card"><label class="muted">Customer / course</label><select id="scope"><option value="">All customers (${fleet.mowers.length} mowers)</option>${owners.map((id) => `<option value="${esc(id)}" ${String(id) === String(S.scopeOwner) ? 'selected' : ''}>${esc(ownerName(id))} (${fleet.mowers.filter((m) => m.owner === id).length})</option>`).join('')}</select></div>`;
    }
    const ms = mowers();
    h += `<div class="muted" style="margin-bottom:8px">${ms.length} mowers · ${ms.filter((m) => m.online).length} online · ${fleet.mode === 'dealer' ? 'dealer view (plan only)' : 'fleet view'} · ${C.fmtTime(new Date(fleet.loadedAt))}</div>`;
    const conflicts = Object.entries(S.maps || {}).filter(([, v]) => v.conflict);
    conflicts.forEach(([k, v]) => {
      h += `<div class="banner bad"><b>${esc(v.mapName)}</b>: ${esc(v.conflict)}<div class="row" style="margin-top:8px"><button class="btn danger" data-force="${esc(k)}">Overwrite with Fleet+ version</button><button class="btn ghost" data-forget="${esc(k)}">Keep the Kress version</button></div></div>`;
    });
    return h;
  }

  // ---------- Orders ----------
  const EXAMPLES = ['Park all mowers 3-6am tonight for irrigation', 'Skip mowing tomorrow for aerification', 'Hold mowers Saturday 7am-2pm for the member-guest', 'Park zone 3 Friday for topdressing', 'Resume all mowers'];

  function renderOrders() {
    const now = new Date();
    const live = S.orders.filter((o) => ['active', 'upcoming'].includes(C.orderStatus(o, now))).sort((a, b) => new Date(a.start) - new Date(b.start));
    let h = header();
    if (confirmState) return h + renderConfirm();
    h += `<div class="card"><b>Tell the fleet what to do</b><div class="muted">Plain English: what, when, and why.</div>
      <textarea id="cmd" placeholder="e.g. Park mowers 3-6am tonight for irrigation">${esc(draft ? draft.raw : '')}</textarea>
      <div class="chips">${EXAMPLES.map((e) => `<button class="chip" data-ex="${esc(e)}">${esc(e)}</button>`).join('')}</div>
      <button class="btn" id="parse">Plan it</button></div>`;
    if (draft) h += renderDraft(draft);
    h += `<h2>Active & upcoming</h2>${live.length ? live.map(orderCard).join('') : '<div class="muted">No orders.</div>'}`;
    return h;
  }

  function renderDraft(o) {
    const plan = C.planOrder(o, mowers());
    const s = new Date(o.start); const e = new Date(o.end);
    const t = o.targets;
    const who = t.all ? 'All mowers' : [...t.names, ...t.models].join(', ');
    const zoneTxt = t.zoneNames && t.zoneNames.length ? t.zoneNames.join(', ') : t.zones.length ? 'zone ' + t.zones.join(', ') : '';
    let h = `<div class="card" style="border-color:#1f4d2b">
      <div class="row"><span class="pill ${o.action === 'park' ? 'warn' : 'ok'}">${o.action === 'park' ? 'PARK' : 'RESUME'}</span><b>${esc(who)}${zoneTxt ? ' · ' + esc(zoneTxt) : ''}</b></div>
      <div style="margin:6px 0">${esc(C.fmtWindow(s, e))}</div>
      <div class="muted">Why: ${esc(o.reason || '— (add “for …” so the crew knows)')}</div>
      ${o.notes.length ? `<ul>${o.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
      ${!o.understood ? '<div class="banner warn" style="margin-top:8px">I didn’t find a day, time or reason. Check the window.</div>' : ''}`;
    if (o.action === 'park') {
      h += `<div class="row" style="margin-top:8px"><div style="flex:1;min-width:140px"><label class="muted">Start</label><input type="datetime-local" id="ds" value="${toLocalInput(s)}"></div>
        <div style="flex:1;min-width:140px"><label class="muted">End</label><input type="datetime-local" id="de" value="${toLocalInput(e)}"></div></div>
        <h2>What this blocks</h2>`;
      if (!plan.mowers) h += '<div class="muted">No mowers match. Check names or the customer filter.</div>';
      else {
        h += `<div class="muted">${plan.mowers} mower(s) · ${plan.affected} have runs in this window · ${Math.round(plan.minutesBlocked / 6) / 10} mower-hours blocked</div><ul>`;
        plan.rows.forEach((r) => {
          h += r.conflicts.length
            ? `<li><b>${esc(r.mower.name)}</b> <span class="muted">(${esc(r.mower.model)})</span>: ${r.conflicts.map((c) => `${esc(C.fmtSlot(c.slot))} (${c.overlapMin} min)`).join('; ')}</li>`
            : `<li>${esc(r.mower.name)} <span class="muted">— nothing scheduled then</span></li>`;
        });
        h += '</ul>';
      }
      const tooLong = e - s > C.LOOKAHEAD_DAYS * DAY;
      if (canApply()) {
        h += tooLong
          ? `<div class="banner warn" style="margin-top:8px">Windows longer than ${C.LOOKAHEAD_DAYS} days can’t be sent automatically (schedules repeat weekly). Pause the map in the Kress app instead.</div>`
          : `<label class="check"><input type="checkbox" id="apply" ${o.apply !== false ? 'checked' : ''}>Send to mowers (edits the map schedule, then puts it back when the window ends)</label>`;
      } else {
        h += '<div class="muted" style="margin-top:8px">Dealer view: plan only. Sign in with the course’s Fleet login to send orders to mowers.</div>';
      }
    }
    h += `<div class="row" style="margin-top:10px"><button class="btn" id="save" ${busy ? 'disabled' : ''}>${o.action === 'resume' ? 'Resume' : 'Save order'}</button><button class="btn ghost" id="copy">Copy for crew</button><button class="btn ghost" id="discard">Discard</button></div></div>`;
    return h;
  }

  function renderConfirm() {
    const cs = confirmState;
    let h = `<div class="card" style="border-color:#a3261b"><b>${esc(cs.title)}</b><div class="muted" style="margin:4px 0 10px">${esc(cs.subtitle)}</div>`;
    const changes = cs.preview.filter((r) => r.kind === 'apply' || r.kind === 'restore');
    if (!changes.length) h += '<div class="muted">No schedule changes needed right now.</div>';
    changes.forEach((r) => {
      const lines = C.describeChange(r.before, r.after, fleet);
      h += `<div style="margin-bottom:10px"><b>${esc(r.mapName)}</b> <span class="pill ${r.kind === 'apply' ? 'warn' : 'ok'}">${r.kind === 'apply' ? 'edit' : 'restore'}</span><div class="diff">${esc(lines.join('\n') || '(slot order only)')}</div></div>`;
    });
    cs.preview.filter((r) => r.kind === 'conflict' || r.kind === 'error').forEach((r) => { h += `<div class="banner bad">${esc(r.mapName)}: ${esc(r.note)}</div>`; });
    if (cs.later) h += `<div class="banner info">${esc(cs.later)}</div>`;
    h += `<div class="row"><button class="btn" id="confirm" ${busy ? 'disabled' : ''}>${busy ? 'Sending…' : esc(cs.okLabel)}</button><button class="btn ghost" id="back" ${busy ? 'disabled' : ''}>Back</button></div></div>`;
    return h;
  }

  function orderCard(o) {
    const st = C.orderStatus(o);
    const cls = { active: 'warn', upcoming: 'info', done: '', cancelled: 'bad' }[st];
    const plan = fleet ? C.planOrder(o, fleet.mowers) : { affected: 0, mowers: 0 };
    const sent = o.apply && Object.values(S.maps || {}).some((m) => (m.orderIds || []).includes(o.id));
    const sendTag = o.apply ? (sent ? '<span class="pill ok">sent to mowers</span>' : st === 'done' || st === 'cancelled' ? '' : '<span class="pill info">will send</span>') : '<span class="pill">plan only</span>';
    return `<div class="card"><div class="row"><span class="pill ${cls}">${st}</span>${sendTag}</div><div style="margin:6px 0">${esc(C.orderSummary(o))}</div>
      <div class="muted">“${esc(o.raw)}” · ${esc(o.author || '')} · ${plan.affected}/${plan.mowers} mowers have runs in window</div>
      ${st === 'active' || st === 'upcoming' ? `<div class="row" style="margin-top:8px"><button class="btn danger" data-cancel="${esc(o.id)}">Cancel${o.apply ? ' & restore' : ''}</button><button class="btn ghost" data-copy="${esc(o.id)}">Copy</button></div>` : ''}</div>`;
  }

  // ---------- Board ----------
  function renderBoard() {
    let h = header() + `<input id="filter" placeholder="Filter by name, model, serial" value="${esc(filter)}" style="margin-bottom:10px">`;
    const now = new Date();
    const list = mowers().filter((m) => !filter || `${m.name} ${m.model} ${m.serial}`.toLowerCase().includes(filter.toLowerCase())).sort((a, b) => (b.online - a.online) || String(a.name).localeCompare(String(b.name)));
    if (fleet && !list.length) h += '<div class="muted">No mowers.</div>';
    for (const m of list) {
      const parked = S.orders.find((o) => o.action === 'park' && C.orderStatus(o, now) === 'active' && C.matchMowers(o, [m]).length);
      const seen = m.lastSeen ? new Date(m.lastSeen) : null; const age = seen ? Math.floor((now - seen) / DAY) : null;
      const map = m.map && fleet.maps[m.map];
      const zname = (id) => { const z = (m.zones || []).find((x) => x.id === id); return z && z.name ? z.name : 'z' + id; };
      const slots = m.slots.filter((s) => s.enabled);
      h += `<div class="card"><div class="row"><b style="font-size:16px">${esc(m.name)}</b><span class="muted">${esc(m.model)} · ${esc(m.serial)}</span></div>
        <div class="row" style="margin:6px 0"><span class="pill ${m.online ? 'ok' : ''}">${m.online ? 'online' : 'offline'}</span>
          ${m.statusCode != null ? `<span class="pill">${esc(m.statusCode)}${C.STATUS_HINT[m.statusCode] ? ' · ' + esc(C.STATUS_HINT[m.statusCode]) + '?' : ''}</span>` : ''}
          ${m.errorCode ? `<span class="pill bad">err ${esc(m.errorCode)}${C.ERROR_HINT[m.errorCode] ? ' · ' + esc(C.ERROR_HINT[m.errorCode]) + '?' : ''}</span>` : ''}
          ${parked ? `<span class="pill warn">parked · ${esc(parked.reason || 'order')}</span>` : ''}
          ${fleet.mode === 'dealer' && !S.scopeOwner ? `<span class="muted">${esc(ownerName(m.owner))}</span>` : ''}
          ${map ? `<span class="muted">map: ${esc(map.name)}</span>` : ''}</div>
        ${m.battery != null ? `<div class="bar"><i style="width:${Math.max(0, Math.min(100, m.battery))}%"></i></div>` : ''}
        <div class="grid">
          <div class="kv">Battery<b>${m.battery != null ? m.battery + '%' : '—'}</b>${m.charging ? 'charging' : ''}</div>
          <div class="kv">Charge cycles<b>${m.cycles != null ? m.cycles : '—'}</b></div>
          <div class="kv">Work hrs<b>${m.workHrs != null ? m.workHrs.toLocaleString() : '—'}</b></div>
          <div class="kv">Blade hrs<b>${m.bladeHrs != null ? m.bladeHrs.toLocaleString() : '—'}</b></div>
          <div class="kv">Distance<b>${m.distanceKm != null ? m.distanceKm.toLocaleString() + ' km' : '—'}</b></div>
          <div class="kv">Last seen<b>${seen ? (age === 0 ? C.fmtTime(seen) : age + 'd ago') : '—'}</b></div></div>
        <div class="muted" style="margin-top:8px">${slots.length ? 'Schedule: ' + slots.map((s) => `${C.DAYNAMES[s.day]} ${C.minToClock(s.startMin)}–${C.minToClock(s.startMin + s.durMin)}${s.zones.length ? ' · ' + s.zones.map(zname).join('/') : ''}`).map(esc).join(' | ') : 'No schedule slots.'}${m.slotSource === 'device' && slots.length ? ' <i>(read from mower; times assumed)</i>' : ''}</div>
      </div>`;
    }
    return h;
  }

  // ---------- Log ----------
  function renderLog() {
    let h = header() + `<div class="card"><label class="muted">Your name on orders</label><input id="author" value="${esc(S.author)}"></div>
      <div class="row" style="margin-bottom:10px"><button class="btn ghost" id="export">Copy orders as text</button><button class="btn ghost" id="exportjson">Copy JSON backup</button></div>`;
    const evs = S.events || [];
    if (evs.length) h += `<h2>Schedule changes</h2><div class="card">${evs.slice(0, 30).map((e) => `<div class="muted">${esc(new Date(e.at).toLocaleString())} — ${esc(e.text)}</div>`).join('')}</div>`;
    h += '<h2>All orders</h2>' + ([...S.orders].sort((a, b) => new Date(b.created) - new Date(a.created)).map(orderCard).join('') || '<div class="muted">No orders yet.</div>');
    h += `<div class="muted" style="margin-top:14px">Orders are stored on this device. Fleet+ v${VERSION}.</div>`;
    return h;
  }

  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Copied'), () => prompt('Copy this:', text)); }
  function toast(msg) { const t = document.createElement('div'); t.textContent = msg; t.style.cssText = 'position:fixed;left:50%;bottom:80px;transform:translateX(-50%);background:#1b1f1b;color:#fff;padding:8px 14px;border-radius:8px;font-size:14px;z-index:2147483647'; root.appendChild(t); setTimeout(() => t.remove(), 1600); }

  function render() {
    const main = $('#main'); if (!main) return;
    main.innerHTML = tab === 'orders' ? renderOrders() : tab === 'board' ? renderBoard() : renderLog();
    bind();
  }

  // Build a preview of what saving/cancelling would do, then ask before writing.
  async function preview(nextState, info) {
    busy = true; render();
    try {
      const sim = JSON.parse(JSON.stringify(nextState));
      const res = await C.reconcile({ api, fleet, state: sim, dryRun: true });
      confirmState = Object.assign({ preview: res, nextState }, info);
    } catch (e) { banner = { cls: 'bad', text: e.message }; }
    busy = false; render();
  }

  async function commit() {
    busy = true; render();
    try {
      S = confirmState.nextState;
      const res = await withLock(() => C.reconcile({ api, fleet, state: S }));
      res.filter((r) => r.kind === 'apply' || r.kind === 'restore').forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      banner = bad.length ? { cls: 'bad', text: bad.map((r) => `${r.mapName}: ${r.note}`).join(' · ') } : { cls: 'ok', text: confirmState.done };
      await persist();
      confirmState = null; draft = null;
      fleet = await C.loadFleet(api);
    } catch (e) { banner = { cls: 'bad', text: 'Nothing more was sent: ' + e.message }; await persist(); }
    busy = false; render();
  }

  function bind() {
    const d = $('#dismiss'); if (d) d.onclick = (e) => { e.preventDefault(); banner = null; render(); };
    const sc = $('#scope'); if (sc) sc.onchange = () => { S.scopeOwner = sc.value; persist(); render(); };
    root.querySelectorAll('[data-ex]').forEach((b) => { b.onclick = () => { $('#cmd').value = b.dataset.ex; }; });
    const parse = $('#parse');
    if (parse) parse.onclick = () => { const txt = $('#cmd').value.trim(); if (!txt) return; draft = C.parseOrder(txt, new Date(), ctx()); draft.scopeOwner = S.scopeOwner || ''; draft.apply = canApply(); render(); };
    const cmd = $('#cmd'); if (cmd) cmd.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); parse.click(); } };
    const ds = $('#ds'); const de = $('#de');
    if (ds) ds.onchange = () => { const v = new Date(ds.value); if (!isNaN(v)) { draft.start = v.toISOString(); render(); } };
    if (de) de.onchange = () => { const v = new Date(de.value); if (!isNaN(v)) { draft.end = v.toISOString(); render(); } };
    const ap = $('#apply'); if (ap) ap.onchange = () => { draft.apply = ap.checked; };
    const save = $('#save');
    if (save) save.onclick = async () => {
      const o = Object.assign({}, draft, { id: 'o' + Date.now().toString(36), created: new Date().toISOString(), author: S.author });
      const next = JSON.parse(JSON.stringify(S));
      if (o.action === 'resume') {
        const hit = next.orders.filter((x) => x.action === 'park' && ['active', 'upcoming'].includes(C.orderStatus(x)) && (o.targets.all || x.targets.all || x.targets.names.some((n) => o.targets.names.includes(n)) || x.targets.models.some((n) => o.targets.models.includes(n))));
        hit.forEach((x) => { x.cancelled = new Date().toISOString(); });
        o.apply = false; o.end = new Date().toISOString();
        next.orders.push(o);
        if (canApply() && hit.some((x) => x.apply)) return preview(next, { title: `Resume: cancel ${hit.length} order(s) and restore schedules`, subtitle: 'These maps go back to the schedule they had before Fleet+ edited them.', okLabel: 'Restore schedules', done: 'Schedules restored.' });
        S = next; await persist(); draft = null; banner = { cls: 'ok', text: hit.length ? `Cancelled ${hit.length} order(s).` : 'Nothing was parked.' }; render(); return;
      }
      if (new Date(o.end) <= new Date(o.start)) { toast('End must be after start'); return; }
      if (new Date(o.end) - new Date(o.start) > C.LOOKAHEAD_DAYS * DAY) o.apply = false;
      next.orders.push(o);
      if (o.apply && canApply()) {
        const later = new Date(o.start) - Date.now() > C.LOOKAHEAD_DAYS * DAY ? `This starts more than ${C.LOOKAHEAD_DAYS} days out, so nothing changes yet. Fleet+ sends it when the window is within ${C.LOOKAHEAD_DAYS} days (next time Fleet+ runs).` : null;
        return preview(next, { title: 'Send to mowers?', subtitle: `${C.orderSummary(o)}. Fleet+ edits these map schedules now and restores them after ${C.fmtTime(new Date(o.end))} ${new Date(o.end).toLocaleDateString()}.`, okLabel: 'Confirm & send', done: 'Order sent. Schedules will be restored when it ends.', later });
      }
      S = next; await persist(); draft = null; toast('Saved'); render();
    };
    const cp = $('#copy'); if (cp) cp.onclick = () => copy(C.orderSummary(draft));
    const dc = $('#discard'); if (dc) dc.onclick = () => { draft = null; render(); };
    const cf = $('#confirm'); if (cf) cf.onclick = () => commit();
    const bk = $('#back'); if (bk) bk.onclick = () => { confirmState = null; render(); };
    root.querySelectorAll('[data-cancel]').forEach((b) => {
      b.onclick = async () => {
        const next = JSON.parse(JSON.stringify(S)); const o = next.orders.find((x) => x.id === b.dataset.cancel); if (!o) return;
        o.cancelled = new Date().toISOString();
        if (o.apply && canApply()) return preview(next, { title: 'Cancel order and restore schedules?', subtitle: C.orderSummary(o), okLabel: 'Cancel & restore', done: 'Order cancelled.' });
        S = next; await persist(); render();
      };
    });
    root.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => { const o = S.orders.find((x) => x.id === b.dataset.copy); if (o) copy(C.orderSummary(o)); }; });
    root.querySelectorAll('[data-force]').forEach((b) => {
      b.onclick = async () => {
        if (!confirm('Overwrite the schedule someone changed in the Kress app with the Fleet+ version?')) return;
        busy = true; render();
        try { S.maps[b.dataset.force].conflict = null; await withLock(() => C.reconcile({ api, fleet, state: S, force: true, onlyKeys: [b.dataset.force] })); logEvent('Overwrote schedule after conflict'); await persist(); fleet = await C.loadFleet(api); banner = { cls: 'ok', text: 'Schedule overwritten.' }; } catch (e) { banner = { cls: 'bad', text: e.message }; }
        busy = false; render();
      };
    });
    root.querySelectorAll('[data-forget]').forEach((b) => { b.onclick = async () => { delete S.maps[b.dataset.forget]; logEvent('Kept Kress schedule after conflict; Fleet+ will not restore that map'); await persist(); render(); }; });
    const f = $('#filter'); if (f) f.oninput = () => { filter = f.value; const pos = f.selectionStart; render(); const nf = $('#filter'); nf.focus(); nf.setSelectionRange(pos, pos); };
    const au = $('#author'); if (au) au.onchange = () => { S.author = au.value.trim(); persist(); };
    const ex = $('#export'); if (ex) ex.onclick = () => copy(S.orders.filter((o) => !o.cancelled).sort((a, b) => new Date(a.start) - new Date(b.start)).map(C.orderSummary).join('\n'));
    const ej = $('#exportjson'); if (ej) ej.onclick = () => copy(JSON.stringify(S, null, 2));
  }

  window.__fleetPlus = { toggle, refresh, version: VERSION };
  render();
  if (window.__fleetPlusOpenOnLoad) toggle(true);
})();
