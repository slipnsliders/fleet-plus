// ==UserScript==
// @name         Fleet+ for Kress Fleet
// @namespace    slipnsliders.fleetplus
// @version      0.2.0
// @description  Plain-English mowing orders for Kress Fleet: park mowers for irrigation, events, aerification; edits the map schedule and puts it back when the window ends. Updates itself.
// @match        https://fleet.kress.com/*
// @run-at       document-idle
// @inject-into  page
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/Fleet-Plus.user.js
// @downloadURL  https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/Fleet-Plus.user.js
// ==/UserScript==
(function (G) {
  'use strict';
  const VERSION = '0.2.0';
  const DAY = 86400000;
  const LOOKAHEAD_DAYS = 6; // weekly slots: only touch a slot's next occurrence
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  const CATEGORIES = [
    ['irrigation', /irrigat|\bwater(ing)?\b|sprinkler|syring|hand ?water|wetting agent/],
    ['aerification', /aerif|aerat|aerify|\bcor(e|ing)\b|\btin(e|ing)\b|drill ?and ?fill|deep ?tine/],
    ['topdressing', /topdress|top ?dress|\bsand(ing)?\b/],
    ['spray', /spray|fungicide|herbicide|insecticide|\bpgr\b|chemical|application|\bfert/],
    ['event', /event|tournament|outing|wedding|member.?guest|shotgun|party|fundrais|clinic|demo day|photo ?shoot/],
    ['frost', /frost/],
    ['weather', /\brain\b|storm|lightning|snow|wind|too wet|saturated/],
    ['construction', /construct|repair|\bdig|trench|install|contractor|maint(enance)?\b|service/],
    ['verticut', /verti ?cut|verticut|groom|scalp|dethatch/],
  ];
  const DEFAULT_WINDOW = { irrigation: { s: 22 * 60, e: 6 * 60, note: 'Assumed overnight irrigation window 10pm–6am.' } };

  // ---------- time helpers ----------
  const pad = (n) => String(n).padStart(2, '0');
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds());
  const atMinutes = (day, min) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min);
  const DAYNAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function fmtTime(d) {
    let h = d.getHours(); const m = d.getMinutes();
    const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
    return m ? `${h}:${pad(m)}${ap}` : `${h}${ap}`;
  }
  const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  function fmtWindow(s, e) {
    const sameDay = startOfDay(s).getTime() === startOfDay(e).getTime();
    const full = s.getHours() === 0 && s.getMinutes() === 0 && e.getHours() === 0 && e.getMinutes() === 0;
    if (full) {
      const last = addDays(e, -1);
      return startOfDay(last).getTime() === startOfDay(s).getTime() ? `${fmtDay(s)} (all day)` : `${fmtDay(s)} – ${fmtDay(last)} (all day)`;
    }
    return sameDay ? `${fmtDay(s)} ${fmtTime(s)}–${fmtTime(e)}` : `${fmtDay(s)} ${fmtTime(s)} → ${fmtDay(e)} ${fmtTime(e)}`;
  }
  const minToClock = (min) => (min >= 1440 ? 'midnight' : fmtTime(new Date(2000, 0, 1, 0, min)));
  const fmtSlot = (s) => `${DAYNAMES[s.day] || '?'} ${minToClock(s.startMin)}–${minToClock(s.startMin + s.durMin)}${s.zones.length ? ' z' + s.zones.join('/') : ''}`;

  function toMinutes(h, m, ap) {
    h = Number(h); m = Number(m || 0);
    if (ap === 'am') { if (h === 12) h = 0; } else if (ap === 'pm') { if (h !== 12) h += 12; }
    return h * 60 + m;
  }

  // ---------- parser ----------
  function findTimeRange(t) {
    t = t.replace(/\bnoon\b/g, '12pm').replace(/\bmidnight\b/g, '12am');
    const TR = /(?:from|between)?\s*\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|–|to|and|until|till|thru|through)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\b/;
    const m = t.match(TR);
    if (m) {
      const norm = (x) => (x ? (x[0] === 'a' ? 'am' : 'pm') : null);
      let ap1 = norm(m[3]); let ap2 = norm(m[6]);
      if (!ap1 && !ap2) {
        ap1 = Number(m[1]) <= 11 ? 'am' : 'pm';
        ap2 = Number(m[4]) < Number(m[1]) ? 'pm' : ap1;
      } else if (!ap1) {
        ap1 = ap2;
        if (toMinutes(m[1], m[2], ap1) > toMinutes(m[4], m[5], ap2)) ap1 = ap2 === 'pm' ? 'am' : 'pm';
      } else if (!ap2) {
        ap2 = ap1;
        if (toMinutes(m[4], m[5], ap2) <= toMinutes(m[1], m[2], ap1)) ap2 = ap1 === 'am' ? 'pm' : 'am';
      }
      let e = toMinutes(m[4], m[5], ap2);
      if (e === 0) e = 1440; // "to midnight"
      return { s: toMinutes(m[1], m[2], ap1), e, text: m[0].trim() };
    }
    const until = t.match(/\b(?:until|till|til|through)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
    if (until) return { s: null, e: toMinutes(until[1], until[2], until[3]), text: until[0] };
    const after = t.match(/\b(?:after|from|starting(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
    const forHrs = t.match(/\bfor\s+(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
    const at = t.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
    const start = after || at;
    if (start) {
      const s = toMinutes(start[1], start[2], start[3]);
      const e = forHrs ? s + Math.round(Number(forHrs[1]) * 60) : 24 * 60;
      return { s, e, text: start[0] };
    }
    return null;
  }

  function findDate(t, now) {
    const today = startOfDay(now);
    let m;
    if (/\btomorrow night\b/.test(t)) return { day: addDays(today, 1), night: true };
    if (/\btonight\b|\bthis evening\b|\bovernight\b/.test(t)) return { day: today, night: true };
    if (/\b(tomorrow|tmrw|tmw)\b/.test(t)) return { day: addDays(today, 1) };
    if (/\btoday\b|\bthis morning\b|\bthis afternoon\b|\bright now\b/.test(t)) return { day: today };
    if ((m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) {
      let y = m[3] ? Number(m[3]) : now.getFullYear(); if (y < 100) y += 2000;
      let d = new Date(y, Number(m[1]) - 1, Number(m[2]));
      if (!m[3] && d < addDays(today, -1)) d = new Date(y + 1, Number(m[1]) - 1, Number(m[2]));
      return { day: d };
    }
    const monRe = new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`);
    if ((m = t.match(monRe))) {
      let d = new Date(now.getFullYear(), MONTHS.indexOf(m[1]), Number(m[2]));
      if (d < addDays(today, -1)) d = new Date(now.getFullYear() + 1, MONTHS.indexOf(m[1]), Number(m[2]));
      return { day: d };
    }
    for (let i = 0; i < 7; i++) {
      const w = WEEKDAYS[i];
      const re = new RegExp(`\\b(next\\s+)?(${w}|${w.slice(0, 3)}|${w.slice(0, 4)})\\b(\\s+night)?`);
      if ((m = t.match(re))) {
        let diff = (i - now.getDay() + 7) % 7;
        if (m[1] && diff === 0) diff = 7;
        return { day: addDays(today, diff), night: !!m[3] };
      }
    }
    return null;
  }

  function findDuration(t) {
    let m;
    if (/\bfor\s+(?:a|one|1)\s+day\b|\ball day\b|\bfor the day\b|\bentire day\b|\bwhole day\b/.test(t)) return { days: 1 };
    if ((m = t.match(/\bfor\s+(\d+|two|three|four|five)\s+days?\b/))) return { days: { two: 2, three: 3, four: 4, five: 5 }[m[1]] || Number(m[1]) };
    if (/\b(this|the)\s+weekend\b/.test(t)) return { weekend: true };
    return null;
  }

  const findCategory = (t) => { for (const [name, re] of CATEGORIES) if (re.test(t)) return name; return null; };

  function findReason(raw) {
    const m = raw.match(/\b(?:for|because(?: of)?|due to|since|b\/c|bc)\s+(.+)$/i);
    if (!m) return null;
    const r = m[1]
      .replace(/\b(tonight|tomorrow|today|this morning|all day|for (a|one|\d+) days?)\b/gi, '')
      .replace(/\b(from|between)?\s*\d{1,2}(:\d{2})?\s*(am|pm)?\s*(-|–|to|and)\s*\d{1,2}(:\d{2})?\s*(am|pm)?/gi, '')
      .replace(/\s{2,}/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '');
    if (!r || /^(a|one|\d+)\s+(day|days|hours?|hrs?)$/i.test(r)) return null;
    return r;
  }
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /**
   * Parse a plain-English order.
   * ctx: { names:[mower names], models:[codes], owners:[{id,name}], zones:[{name, ids:[n]}] }
   */
  function parseOrder(raw, now = new Date(), ctx = {}) {
    const t = ' ' + raw.toLowerCase().replace(/[’']/g, '') + ' ';
    const notes = [];
    const action = /\b(resume|un-?park|back on|turn (back )?on|cancel (the )?(hold|park)|release|go back to normal)\b/.test(t) ? 'resume' : 'park';
    const category = findCategory(t);
    const reason = findReason(raw) || category;

    const targets = { all: false, names: [], models: [], zones: [], zoneNames: [], owners: [] };
    for (const n of ctx.names || []) {
      if (n && n.length > 1 && new RegExp(`\\b${reEsc(n.toLowerCase())}\\b`).test(t)) targets.names.push(n);
    }
    for (const mh of t.match(/\bkr\s?-?\d{3}s?\b/g) || []) {
      let code = mh.replace(/[\s-]/g, '').toUpperCase();
      if (code.endsWith('S') && (ctx.models || []).includes(code.slice(0, -1)) && !(ctx.models || []).includes(code)) code = code.slice(0, -1);
      targets.models.push(code);
    }
    const zm = t.match(/\bzones?\s+((?:\d+\s*(?:,|and|&|\+)?\s*)+)/);
    if (zm) targets.zones = (zm[1].match(/\d+/g) || []).map(Number);
    for (const z of ctx.zones || []) {
      if (!z.name || z.name.length < 3 || /^\d+$/.test(z.name)) continue;
      if (new RegExp(`\\b${reEsc(z.name.toLowerCase())}\\b`).test(t)) { targets.zoneNames.push(z.name); targets.zones.push(...z.ids); }
    }
    targets.zones = [...new Set(targets.zones)];
    for (const o of ctx.owners || []) {
      if (o.name && o.name.length > 2 && t.includes(o.name.toLowerCase())) targets.owners.push(o.id);
    }
    if (!targets.names.length && !targets.models.length && !targets.owners.length) targets.all = true;

    const tr = findTimeRange(t); const dt = findDate(t, now); const dur = findDuration(t);
    let start; let end; let day = dt ? dt.day : startOfDay(now);
    if (dur && dur.weekend) {
      const sat = addDays(startOfDay(now), (6 - now.getDay() + 7) % 7);
      start = sat; end = addDays(sat, 2);
    } else if (tr) {
      let sMin = tr.s; const eMin = tr.e;
      if (sMin == null) sMin = dt ? 0 : now.getHours() * 60 + now.getMinutes();
      if (dt && dt.night && sMin < 12 * 60 && eMin <= 12 * 60) day = addDays(day, 1); // "tonight 3-6am"
      start = atMinutes(day, sMin);
      end = eMin > sMin ? atMinutes(day, eMin) : atMinutes(addDays(day, 1), eMin);
      if (!dt && end <= now) { start = addDays(start, 1); end = addDays(end, 1); notes.push('That time already passed today, so I used tomorrow.'); }
      if (dur && dur.days > 1) end = addDays(end, dur.days - 1);
    } else if (category && DEFAULT_WINDOW[category] && !dur) {
      const w = DEFAULT_WINDOW[category];
      start = atMinutes(day, w.s);
      end = w.e > w.s ? atMinutes(day, w.e) : atMinutes(addDays(day, 1), w.e);
      if (!dt && end <= now) { start = addDays(start, 1); end = addDays(end, 1); }
      notes.push(w.note + ' Edit if that is wrong.');
    } else {
      start = day; end = addDays(day, dur ? dur.days || 1 : 1);
      if (!dt && !dur) notes.push('No day or time given, so I assumed all day today.');
    }
    if (action === 'resume') notes.push('Resume cancels active and upcoming park orders for these mowers and puts their schedules back.');
    return { raw: raw.trim(), action, category, reason: reason || null, targets, start: start.toISOString(), end: end.toISOString(), notes, understood: !!(dt || tr || dur || category) };
  }

  // ---------- mowers ----------
  // Positec family codes; Kress RTK may differ, so the UI shows these as hints next to raw codes.
  const STATUS_HINT = { 0: 'idle', 1: 'home', 2: 'start sequence', 3: 'leaving home', 5: 'searching home', 7: 'mowing', 8: 'lifted', 9: 'trapped', 10: 'blade blocked', 12: 'remote control', 30: 'going home', 32: 'border cut', 34: 'paused' };
  const ERROR_HINT = { 1: 'trapped', 2: 'lifted', 5: 'rain delay', 8: 'blade motor blocked', 9: 'wheel motor blocked', 10: 'trapped timeout', 11: 'upside down', 12: 'battery low', 14: 'charge error', 15: 'timeout finding home', 16: 'locked', 17: 'battery temp' };

  /** Normalized slot: { day 0-6 (Sun=0), startMin, durMin, zones, enabled, productItem } */
  const fromMapSlot = (s) => ({ day: s.day, startMin: Math.round(s.starts_at / 60), durMin: Math.round(s.duration / 60), zones: s.zones || [], enabled: s.enabled !== false, productItem: s.product_item });
  // Device copy of the schedule (dealer view). Assumes d uses the same Sun=0 numbering and t is minutes of duration.
  const fromDeviceSlot = (s) => ({ day: s.d, startMin: s.s, durMin: s.t, zones: (s.cfg && s.cfg.cut && s.cfg.cut.z) || [], enabled: s.e !== 0 });

  function parseState(raw) {
    const st = raw && raw.status && raw.status.state;
    if (!st) return null;
    try { return typeof st === 'string' ? JSON.parse(st) : st; } catch (e) { return null; }
  }

  function normalizeMower(raw, extra = {}) {
    const p = raw.product_item || raw;
    const st = parseState(raw);
    const cfg = (st && st.cfg) || {}; const dat = (st && st.dat) || {};
    const bt = dat.bt || {}; const s = dat.st || {};
    const g = dat.modules && dat.modules['4G'] && dat.modules['4G'].gps && dat.modules['4G'].gps.coo;
    return Object.assign({
      uuid: p.uuid, serial: p.serial_number, name: (p.preferences && p.preferences.name) || p.serial_number,
      model: p.product && p.product.code, owner: p.owner_id, location: p.location_id,
      online: !!raw.online, lastSeen: dat.tm || (raw.status && raw.status.timestamp) || null,
      battery: bt.p, charging: !!bt.c, cycles: bt.nr, statusCode: dat.ls, errorCode: dat.le,
      bladeHrs: s.b != null ? Math.round(s.b / 60) : null, workHrs: s.wt != null ? Math.round(s.wt / 60) : null,
      distanceKm: s.d != null ? Math.round(s.d / 1000) : null, fw: dat.fw,
      gps: Array.isArray(g) && g.length >= 2 ? g : null,
      schedPaused: cfg.sc ? !!cfg.sc.paused : null,
      slots: ((cfg.sc && cfg.sc.slots) || []).map(fromDeviceSlot),
      slotSource: 'device',
      zones: ((cfg.rtk && cfg.rtk.zs) || []).map((z) => ({ id: z.id, name: null, heightMm: z.cfg && z.cfg.modules && z.cfg.modules.EA && z.cfg.modules.EA.h })),
      map: null,
    }, extra);
  }

  // ---------- planning ----------
  /** Concrete occurrences of a weekly slot that overlap [ws, we). */
  function occurrences(slot, ws, we) {
    const out = [];
    for (let d = addDays(startOfDay(ws), -1); d < we; d = addDays(d, 1)) {
      if (d.getDay() !== slot.day) continue;
      const a = atMinutes(d, slot.startMin); const b = new Date(a.getTime() + slot.durMin * 60000);
      if (b > ws && a < we) out.push({ a, b });
    }
    return out;
  }

  function matchMowers(order, mowers) {
    const tg = order.targets;
    return mowers.filter((m) => {
      if (order.scopeOwner && String(m.owner) !== String(order.scopeOwner)) return false;
      if (tg.all) return true;
      return tg.names.includes(m.name) || tg.models.includes(m.model) || tg.owners.includes(m.owner);
    });
  }

  function planOrder(order, mowers) {
    const ws = new Date(order.start); const we = new Date(order.end);
    const rows = matchMowers(order, mowers).map((m) => {
      const conflicts = [];
      for (const sl of m.slots) {
        if (!sl.enabled) continue;
        if (order.targets.zones.length && sl.zones.length && !sl.zones.some((z) => order.targets.zones.includes(z))) continue;
        for (const o of occurrences(sl, ws, we)) {
          const ov = Math.round((Math.min(o.b, we) - Math.max(o.a, ws)) / 60000);
          conflicts.push({ slot: sl, from: o.a, to: o.b, overlapMin: ov });
        }
      }
      return { mower: m, conflicts, minutesBlocked: conflicts.reduce((a, c) => a + c.overlapMin, 0) };
    });
    return { mowers: rows.length, affected: rows.filter((r) => r.conflicts.length).length, minutesBlocked: rows.reduce((a, r) => a + r.minutesBlocked, 0), rows };
  }

  /**
   * Carve park windows out of a map schedule. Returns a new schedule object; baseline is untouched.
   * windows: [{ start:Date, end:Date, uuids:[productItem], zones:[zoneId] }]
   */
  function carveSchedule(baseline, windows) {
    let slots = (baseline.slots || []).map((s) => Object.assign({}, s));
    for (const w of windows) {
      const next = [];
      for (const s of slots) {
        if (s.enabled === false || (w.uuids && !w.uuids.includes(s.product_item))) { next.push(s); continue; }
        const occ = occurrences(fromMapSlot(s), w.start, w.end)[0];
        if (!occ) { next.push(s); continue; }
        let hitZones = s.zones || []; let keepZones = [];
        if (w.zones && w.zones.length && hitZones.length) {
          keepZones = hitZones.filter((z) => !w.zones.includes(z));
          hitZones = hitZones.filter((z) => w.zones.includes(z));
          if (!hitZones.length) { next.push(s); continue; }
        }
        if (keepZones.length) next.push(Object.assign({}, s, { zones: keepZones }));
        const pieces = [];
        if (w.start > occ.a) pieces.push([occ.a, w.start]);
        if (w.end < occ.b) pieces.push([w.end, occ.b]);
        for (const [a, b] of pieces) {
          const dur = Math.round((b - a) / 60000) * 60;
          if (dur < 15 * 60) continue; // drop slivers under 15 min
          next.push(Object.assign({}, s, { zones: hitZones, day: a.getDay(), starts_at: Math.round((a - startOfDay(a)) / 60000) * 60, duration: dur }));
        }
      }
      slots = next;
    }
    return Object.assign({}, baseline, { slots });
  }

  function stable(sched) {
    const slots = ((sched && sched.slots) || []).map((s) => [s.product_item, s.day, s.starts_at, s.duration, (s.zones || []).slice().sort().join('/'), s.enabled !== false, s.zones_type, (s.operations || []).join('/'), !!s.border_cut, !!s.zones_ordered].join('|')).sort();
    return JSON.stringify({ n: !!(sched && sched.exclude_nights), t: sched ? sched.temperature_threshold_low : null, slots });
  }
  const sameSchedule = (a, b) => stable(a) === stable(b);
  const scheduleBody = (s) => ({ exclude_nights: !!s.exclude_nights, temperature_threshold_low: s.temperature_threshold_low == null ? null : s.temperature_threshold_low, slots: s.slots || [] });

  function orderStatus(o, now = new Date()) {
    if (o.cancelled) return 'cancelled';
    if (now < new Date(o.start)) return 'upcoming';
    if (now < new Date(o.end)) return 'active';
    return 'done';
  }
  function orderSummary(o) {
    const t = o.targets;
    const who = t.all ? 'all mowers' : [...t.names, ...t.models].join(', ') || 'selected mowers';
    const zones = t.zoneNames && t.zoneNames.length ? ` (${t.zoneNames.join(', ')})` : t.zones.length ? ` (zone ${t.zones.join(', ')})` : '';
    return `${o.action === 'resume' ? 'RESUME' : 'PARK'} ${who}${zones} · ${fmtWindow(new Date(o.start), new Date(o.end))}${o.reason ? ' · ' + o.reason : ''}`;
  }

  // ---------- Kress API ----------
  function makeApi(opts = {}) {
    const f = opts.fetch || ((...a) => fetch(...a));
    const getToken = opts.getToken || (async () => null);
    async function req(method, path, body) {
      const headers = { accept: 'application/json' };
      if (method !== 'GET') {
        headers['content-type'] = 'application/json';
        const tok = await getToken(); if (tok) headers['X-Xsrf-Token'] = tok;
      }
      const r = await f('https://fleet.kress.com/api' + path, { method, headers, credentials: 'include', body: body ? JSON.stringify(body) : undefined });
      if (!r.ok) { let msg = ''; try { msg = (await r.json()).message || ''; } catch (e) { /* no body */ } const e = new Error(`${method} ${path} → ${r.status}${msg ? ' ' + msg : ''}`); e.status = r.status; throw e; }
      if (r.status === 204) return null;
      const txt = await r.text(); return txt ? JSON.parse(txt) : null;
    }
    return { get: (p) => req('GET', p), put: (p, b) => req('PUT', p, b) };
  }

  /** Load everything this login can see. Dealer logins get plan-only data; fleet logins get map schedules. */
  async function loadFleet(api) {
    const fleet = { mode: null, actor: null, mowers: [], owners: [], maps: {}, loadedAt: null, warnings: [] };
    try { fleet.actor = (await api.get('/actor')).data; } catch (e) { throw new Error('Not signed in to Kress Fleet.'); }
    let dealerItems = null;
    try { dealerItems = (await api.get('/dealer/product-items')).data; } catch (e) { dealerItems = null; }
    if (dealerItems) {
      fleet.mode = 'dealer';
      fleet.mowers = dealerItems.map((r) => normalizeMower(r));
      try {
        let page = 1; let total = Infinity;
        while (fleet.owners.length < total && page < 20) {
          const res = await api.get(`/users?page=${page}`);
          (res.data || []).forEach((u) => fleet.owners.push({ id: u.id, name: [u.name, u.surname].filter(Boolean).join(' ') || u.email }));
          total = (res.meta && res.meta.total) || fleet.owners.length; page++;
          if (!res.data || !res.data.length) break;
        }
      } catch (e) { /* owner names are optional */ }
    } else {
      fleet.mode = 'fleet';
      const uid = fleet.actor.id;
      const locs = (await api.get(`/users/${uid}/locations`)).data || [];
      for (const L of locs) {
        const loc = L.location || L; const lid = loc.id;
        const base = `/users/${uid}/locations/${lid}`;
        let maps = []; let items = [];
        try { maps = (await api.get(base + '/maps')).data || []; } catch (e) { fleet.warnings.push(`Maps for location ${lid}: ${e.message}`); }
        try { items = ((await api.get(base + '/items')).data || {}).product_items || []; } catch (e) { fleet.warnings.push(`Mowers for location ${lid}: ${e.message}`); }
        const active = maps.filter((m) => m.map && m.map.active);
        for (const am of active) {
          try {
            const d = (await api.get(`${base}/maps/${am.map.id}`)).data;
            const zones = [];
            for (const b of (d.layers && d.layers.boundaries) || []) for (const z of b.zones || []) zones.push({ id: z.id, name: z.name || b.name });
            const key = `${uid}|${lid}|${am.map.id}`;
            fleet.maps[key] = { key, uid, lid, id: am.map.id, name: am.map.name, locationName: loc.name || `Location ${lid}`, permission: L.permission, schedule: d.schedule || { slots: [] }, zones, mowers: am.product_items_allocated || [] };
          } catch (e) { fleet.warnings.push(`Map ${am.map.name}: ${e.message}`); }
        }
        for (const p of items) {
          let live = { product_item: p };
          try { live = (await api.get(`${base}/product-items/${p.uuid}`)).data || live; } catch (e) { /* status optional */ }
          const map = Object.values(fleet.maps).find((m) => m.lid === lid && m.mowers.includes(p.uuid)) || null;
          const m = normalizeMower(live, { location: lid, owner: uid, map: map ? map.key : null });
          if (map) {
            m.slots = (map.schedule.slots || []).filter((s) => s.product_item === p.uuid).map(fromMapSlot);
            m.slotSource = 'map';
            m.zones = map.zones.map((z) => ({ id: z.id, name: z.name }));
          }
          fleet.mowers.push(m);
        }
      }
    }
    fleet.loadedAt = new Date().toISOString();
    return fleet;
  }

  // ---------- apply / restore engine ----------
  /** Park windows each map should currently carry, from saved orders. */
  function desiredWindows(orders, fleet, now = new Date()) {
    const horizon = new Date(now.getTime() + LOOKAHEAD_DAYS * DAY);
    const byMap = {};
    for (const o of orders) {
      if (!o.apply || o.cancelled || o.action !== 'park') continue;
      const s = new Date(o.start); const e = new Date(o.end);
      if (e <= now || s >= horizon) continue;
      for (const m of matchMowers(o, fleet.mowers)) {
        if (!m.map) continue;
        (byMap[m.map] = byMap[m.map] || {});
        const w = (byMap[m.map][o.id] = byMap[m.map][o.id] || { orderId: o.id, start: s, end: e, uuids: [], zones: o.targets.zones || [] });
        w.uuids.push(m.uuid);
      }
    }
    const out = {};
    for (const k in byMap) out[k] = Object.values(byMap[k]);
    return out;
  }

  /**
   * Bring every map's live schedule in line with the saved orders.
   * state.maps[key] = { baseline, lastWritten, conflict, orderIds, updated }
   * Returns a list of { key, mapName, kind: 'apply'|'restore'|'conflict'|'unchanged', before, after }.
   * dryRun: compute without writing.
   */
  async function reconcile({ api, fleet, state, now = new Date(), dryRun = false, force = false, onlyKeys = null }) {
    state.maps = state.maps || {};
    const want = desiredWindows(state.orders || [], fleet, now);
    const keys = new Set([...Object.keys(want), ...Object.keys(state.maps)]);
    const results = [];
    for (const key of keys) {
      if (onlyKeys && !onlyKeys.includes(key)) continue;
      const map = fleet.maps[key];
      const ms = state.maps[key];
      const windows = want[key] || [];
      if (!map) { if (ms) results.push({ key, mapName: ms.mapName || key, kind: 'conflict', note: 'This map is no longer active or visible. Fix its schedule in the Kress app.' }); continue; }
      const path = `/users/${map.uid}/locations/${map.lid}/maps/${map.id}`;
      let current;
      try { current = (await api.get(path)).data.schedule || { slots: [] }; } catch (e) { results.push({ key, mapName: map.name, kind: 'error', note: e.message }); continue; }

      if (ms && ms.lastWritten && !sameSchedule(current, ms.lastWritten) && !force) {
        ms.conflict = 'The schedule was changed in the Kress app after Fleet+ edited it. Fleet+ will not overwrite it.';
        results.push({ key, mapName: map.name, kind: 'conflict', note: ms.conflict, before: current });
        continue;
      }
      if (!windows.length) {
        if (!ms) continue;
        const restored = scheduleBody(ms.baseline);
        results.push({ key, mapName: map.name, kind: 'restore', before: current, after: restored });
        if (!dryRun) { await api.put(path + '/schedule', restored); delete state.maps[key]; }
        continue;
      }
      const baseline = ms ? ms.baseline : current;
      const desired = scheduleBody(carveSchedule(baseline, windows));
      const kind = sameSchedule(desired, current) ? 'unchanged' : 'apply';
      results.push({ key, mapName: map.name, kind, before: current, after: desired, orderIds: windows.map((w) => w.orderId) });
      if (!dryRun) {
        if (kind === 'apply') await api.put(path + '/schedule', desired);
        let written = desired;
        try { written = (await api.get(path)).data.schedule || desired; } catch (e) { /* keep desired */ }
        state.maps[key] = { baseline: scheduleBody(baseline), lastWritten: written, conflict: null, orderIds: windows.map((w) => w.orderId), mapName: map.name, updated: now.toISOString() };
      }
    }
    return results;
  }

  /** Human-readable diff of two map schedules, per mower. */
  function describeChange(before, after, fleet) {
    const name = (uuid) => { const m = fleet.mowers.find((x) => x.uuid === uuid); return m ? m.name : 'mower'; };
    const fmt = (s) => fmtSlot(fromMapSlot(s));
    const b = (before && before.slots || []).filter((s) => s.enabled !== false);
    const a = (after && after.slots || []).filter((s) => s.enabled !== false);
    const key = (s) => [s.product_item, s.day, s.starts_at, s.duration, (s.zones || []).join('/')].join('|');
    const bk = new Set(b.map(key)); const ak = new Set(a.map(key));
    const lines = [];
    b.filter((s) => !ak.has(key(s))).forEach((s) => lines.push(`− ${name(s.product_item)}: ${fmt(s)}`));
    a.filter((s) => !bk.has(key(s))).forEach((s) => lines.push(`+ ${name(s.product_item)}: ${fmt(s)}`));
    return lines;
  }

  const core = {
    VERSION, LOOKAHEAD_DAYS, parseOrder, planOrder, matchMowers, carveSchedule, occurrences, normalizeMower, fromMapSlot, fromDeviceSlot,
    sameSchedule, scheduleBody, orderStatus, orderSummary, fmtWindow, fmtTime, fmtSlot, minToClock, DAYNAMES,
    makeApi, loadFleet, desiredWindows, reconcile, describeChange, STATUS_HINT, ERROR_HINT,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  else G.FleetPlusCore = core;
})(typeof globalThis !== 'undefined' ? globalThis : this);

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

