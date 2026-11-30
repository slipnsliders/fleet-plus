/* Fleet+ core — v0.2.0
 * Pure logic + Kress API engine. No DOM. Loaded by:
 *   - the extension content script (before ui.js)
 *   - the extension background worker (importScripts)
 *   - the phone bookmarklet (concatenated with ui.js)
 *   - Node tests (module.exports)
 *
 * Schedule facts (mapped from fleet.kress.com, Nov 2026):
 *   Map schedule: GET /api/users/{u}/locations/{l}/maps/{m}  -> data.schedule
 *                 PUT /api/users/{u}/locations/{l}/maps/{m}/schedule  body = schedule object
 *   schedule = { exclude_nights, temperature_threshold_low, slots: [
 *     { enabled, product_item, day (0=Sun..6=Sat), starts_at (sec), duration (sec),
 *       zones:[zoneId], zones_type, operations, zones_ordered, border_cut } ] }
 *   Writes need header X-Xsrf-Token (XSRF-TOKEN cookie, or <meta name="csrf-token">).
 */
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
