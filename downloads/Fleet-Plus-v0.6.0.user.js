// ==UserScript==
// @name         Fleet+ for Kress Fleet
// @namespace    slipnsliders.fleetplus
// @version      0.6.0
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
  const VERSION = '0.6.0';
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
  // Minutes from midnight → clock. Past midnight wraps (a slot 8pm + 8 h ends at 4am).
  const minToClock = (min) => (min === 1440 ? 'midnight' : fmtTime(new Date(2000, 0, 1, 0, min % 1440)));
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

  const DAY_RE = '(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)';
  const dayIdx = (w) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(w.slice(0, 3));
  /** "every Tuesday", "weekdays", "daily", "on Mondays and Thursdays" → { days:[0-6], until } */
  function findRepeat(t, now) {
    let days = null; let m;
    if (/\b(every ?day|daily|each day|nightly|every night|every morning|every evening)\b/.test(t)) days = [0, 1, 2, 3, 4, 5, 6];
    else if (/\b(weekdays|every weekday|monday ?(-|–|to|through|thru) ?friday|mon ?(-|–) ?fri)\b/.test(t)) days = [1, 2, 3, 4, 5];
    else if (/\b(weekends|every weekend)\b/.test(t)) days = [0, 6];
    else if ((m = t.match(new RegExp(`\\b(?:every|each)\\s+(${DAY_RE}[a-z]*(?:\\s*(?:,|and|&|\\/|\\+)\\s*${DAY_RE}[a-z]*)*)`)))) {
      days = (m[1].match(new RegExp(DAY_RE, 'g')) || []).map(dayIdx);
    } else {
      const plural = t.match(new RegExp(`\\b${DAY_RE}[a-z]*days\\b`, 'g'));
      if (plural) days = plural.map(dayIdx);
    }
    if (!days || !days.length) return null;
    let until = null;
    const u = t.match(new RegExp(`\\b(?:until|through|thru|till)\\s+((\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{2,4}))?|(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2}))\\b`));
    if (u) {
      let d;
      if (u[2]) { let y = u[4] ? Number(u[4]) : now.getFullYear(); if (y < 100) y += 2000; d = new Date(y, Number(u[2]) - 1, Number(u[3])); }
      else d = new Date(now.getFullYear(), MONTHS.indexOf(u[5]), Number(u[6]));
      if (d < startOfDay(now)) d = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate());
      until = addDays(d, 1).toISOString(); // through the end of that day
    }
    return { days: [...new Set(days)].sort(), until };
  }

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

    const rp = action === 'park' ? findRepeat(t, now) : null;
    if (rp) {
      const tr0 = findTimeRange(t.replace(/\b(?:until|through|thru|till)\s+(\d{1,2}\/\d{1,2}(\/\d{2,4})?)/, ''));
      const sMin = tr0 && tr0.s != null ? tr0.s : 0; const eMin = tr0 ? tr0.e : 1440;
      const repeat = { days: rp.days, s: sMin, e: eMin === 0 ? 1440 : eMin, until: rp.until };
      const first = nextOccurrence(repeat, now);
      if (!first) return { raw: raw.trim(), action, category, reason: reason || null, targets, start: now.toISOString(), end: now.toISOString(), repeat, notes: ['The repeat ends before it starts. Check the “until” date.'], understood: false };
      notes.push(`Repeats ${repeatText(repeat)}. Each time, Fleet+ parks the mowers and puts the schedule back afterward.`);
      return { raw: raw.trim(), action, category, reason: reason || null, targets, start: first.s.toISOString(), end: first.e.toISOString(), repeat, notes, understood: true };
    }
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
  // Kress Fleet's own wording, taken from its web app (Nov 2026). Gaps (no Kress text) filled in plain English.
  const ERROR_TEXT = { 1: 'Mower trapped', 2: 'Mower lifted', 3: 'Wire missing', 4: 'Mower outside boundary', 5: 'Rain delay', 6: 'Close door to cut', 7: 'Close door to go home', 8: 'Blade motor blocked', 9: 'Wheel motor error', 10: 'Trapped (timed out)', 11: 'Mower upside down', 12: 'Low battery', 13: 'Reverse wire', 14: 'Battery charging error', 15: 'Cannot find base', 16: 'Unlock your mower to start working again', 17: 'Battery temperature out of range', 19: 'Battery cover open', 20: 'Wire signal out of sync',
    100: 'Charging station docking error', 101: 'HBI error', 102: 'Firmware upgrade error', 103: 'Map error', 104: 'Excessive slope', 105: 'Destination unreachable', 106: 'Unreachable charging station', 107: 'Calibration needed', 108: 'No position', 109: 'Training start not allowed', 110: 'Camera error', 111: 'Lawn exploration required', 112: 'Lawn exploration failed', 113: 'RFID reader error', 114: 'Headlight error', 115: 'Missing charging station', 116: 'Blade height adjustment blocked', 117: 'Unsupported blade height', 118: 'Manual firmware upgrade required', 119: 'Area limit exceeded', 120: 'Charging station undocking error',
    121: 'Manual dock required', 122: 'Manual stop', 123: 'Magnetic strip outside boundary', 124: 'Weak magnetic strip signal', 125: 'Invalid charging station', 126: 'No map', 127: 'Zone transfer error', 128: 'Boundary detection failed', 129: 'Map download failed', 130: 'Map upload failed', 131: 'Map training error', 132: 'Blade disc unbalance', 133: 'Secondary wheel motor error', 134: 'Steering wheel motor error', 135: 'Request change PIN', 136: 'Zone route blocked', 137: 'Charging station route blocked', 138: 'Firmware update required', 139: 'ToF sensor error', 140: 'RTK provider mismatch', 141: 'Ultrasonic sensors blocked', 142: 'Blade motor overheat', 147: 'PIN code required', 148: 'Invalid PIN', 149: 'Charging station error', 150: 'Battery charge error', 151: 'Power board error', 152: 'Bluetooth board error', 153: 'Mowing not allowed' };
  const STATUS_TEXT = { 0: 'Action required at device', 1: 'Home', 2: 'Starting', 3: 'Leaving base', 4: 'Following border', 5: 'Searching for base', 6: 'Searching border', 7: 'Mowing', 8: 'Recovering from lift', 9: 'Recovering (trapped)', 10: 'Recovering (blade blocked)', 11: 'Debug', 12: 'Driving', 13: 'Leaving no-go area',
    30: 'Going home', 31: 'Training area', 32: 'Border cut', 33: 'Searching area', 34: 'Pause', 100: 'Training (completable)', 101: 'Processing map', 102: 'Upgrading firmware', 103: 'Moving to zone', 104: 'Going home', 105: 'Ready to train', 106: 'Downloading map', 107: 'Uploading map', 108: 'Training paused', 109: 'Training (not completable)', 110: 'Crossing border', 111: 'Exploring lawn', 112: 'Moving to recovery point', 113: 'Waiting for position', 114: 'Idle', 115: 'Locating surroundings', 116: 'Searching marker', 117: 'Transmitting positions', 118: 'Attempting lost blade recovery', 119: 'Checking blade disc balance', 120: 'Calibration in progress', 121: 'Checking camera', 122: 'Computing RTK offset', 123: 'Configuring connection', 124: 'Trimming', 125: 'Edging', 126: 'Sweeping', 127: 'Data collection', 128: 'Checking border', 129: 'Picking balls', 130: 'Going to target', 131: 'Going to marker' };
  // Short forms used in patterns ("3× wheel motor error at …"): Kress text without the leading "Mower".
  const ERROR_HINT = Object.fromEntries(Object.entries(ERROR_TEXT).map(([k, v]) => [k, v.replace(/^Mower /, '').replace(/^./, (c) => c.toLowerCase())]));
  const STATUS_HINT = STATUS_TEXT;
  // Errors that mean the mower physically got stuck somewhere (used for stuck-spot patterns).
  const STUCK_CODES = [1, 2, 4, 8, 9, 10, 11, 15, 104, 105, 106, 108, 121, 123, 128, 133, 134, 136, 137, 141];
  const MOWING_CODES = [2, 3, 4, 7, 32, 103, 110, 124, 125, 126];
  const RETURNING_CODES = [5, 30, 104];
  const statusText = (m) => {
    if (m.errorCode) return ERROR_TEXT[m.errorCode] || 'Error ' + m.errorCode;
    if (!m.online) return 'Offline';
    if (m.charging) return 'Charging';
    return STATUS_TEXT[m.statusCode] || 'Status ' + m.statusCode;
  };
  const statusKind = (m) => (m.errorCode ? 'error' : !m.online ? 'offline' : MOWING_CODES.includes(m.statusCode) ? 'mowing' : RETURNING_CODES.includes(m.statusCode) ? 'returning' : 'home');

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
    const pos = raw.position && Array.isArray(raw.position.position) ? raw.position.position : (Array.isArray(g) && g.length >= 2 && (g[0] || g[1]) ? g : null);
    const cons = (p.product && p.product.specifications && p.product.specifications.consumable_replacements) || [];
    const bladeSpec = cons.find((c) => c.consumable === 'blade');
    const bladeLifeHrs = bladeSpec && bladeSpec.value ? bladeSpec.value / 3600 : 135; // KR172 spec: 486000 s
    const counters = raw.counters || null;
    const bladeUsed = counters && counters.blade_work_time != null ? counters.blade_work_time / 3600 : (s.b != null ? s.b / 60 : null);
    return Object.assign({
      uuid: p.uuid, serial: p.serial_number, name: (p.preferences && p.preferences.name) || p.serial_number,
      tz: (p.preferences && p.preferences.timezone) || cfg.tz || null,
      model: p.product && p.product.code, owner: p.owner_id, location: p.location_id,
      online: !!raw.online, lastSeen: dat.tm || (raw.status && raw.status.timestamp) || null,
      battery: bt.p, charging: !!bt.c, cycles: bt.nr, statusCode: dat.ls, errorCode: dat.le,
      bladeHrs: bladeUsed != null ? Math.round(bladeUsed) : null, bladeLifeHrs: Math.round(bladeLifeHrs),
      bladeLeftHrs: bladeUsed != null ? Math.max(0, Math.round(bladeLifeHrs - bladeUsed)) : null,
      bladePctLeft: bladeUsed != null ? Math.max(0, Math.round((1 - bladeUsed / bladeLifeHrs) * 100)) : null,
      workHrs: counters && counters.mower_work_time != null ? Math.round(counters.mower_work_time / 3600) : (s.wt != null ? Math.round(s.wt / 60) : null),
      distanceKm: s.d != null ? Math.round(s.d / 1000) : (counters && counters.distance_covered != null ? Math.round(counters.distance_covered / 1e6) : null), fw: dat.fw,
      gps: pos, posTime: (raw.position && raw.position.timestamp) || dat.tm || null,
      schedPaused: cfg.sc ? !!cfg.sc.paused : null,
      slots: ((cfg.sc && cfg.sc.slots) || []).map(fromDeviceSlot),
      slotSource: 'device',
      zones: ((cfg.rtk && cfg.rtk.zs) || []).map((z) => ({ id: z.id, name: null, heightMm: z.cfg && z.cfg.modules && z.cfg.modules.EA && z.cfg.modules.EA.h })),
      map: null,
    }, extra);
  }

  // ---------- time zones ----------
  /** Minutes a time zone is ahead of UTC at a moment (e.g. America/Boise in winter → -420). */
  function tzOffsetMin(tz, at = new Date()) {
    try {
      const p = {}; new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).forEach((x) => { p[x.type] = x.value; });
      return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - at.getTime()) / 60000 / 15) * 15;
    } catch (e) { return null; }
  }
  /** How far a mower's clock is from this computer's, in minutes (0 = same; null = unknown zone). */
  function tzGap(m, at = new Date()) {
    if (!m || !m.tz) return 0;
    const o = tzOffsetMin(m.tz, at); if (o == null) return 0;
    return o - -at.getTimezoneOffset();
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

  /** Zone ids an order targets on this mower's own map. Named zones are matched by name (ids differ between maps). */
  function zoneIdsFor(order, m) {
    const tg = order.targets;
    if (tg.zoneNames && tg.zoneNames.length) return (m.zones || []).filter((z) => tg.zoneNames.includes(z.name)).map((z) => z.id);
    return tg.zones || [];
  }
  function matchMowers(order, mowers) {
    const tg = order.targets;
    return mowers.filter((m) => {
      if (order.scopeOwner && String(m.owner) !== String(order.scopeOwner)) return false;
      if (tg.zoneNames && tg.zoneNames.length && !zoneIdsFor(order, m).length) return false; // named zone isn't on this mower's map
      if (tg.all) return true;
      return tg.names.includes(m.name) || tg.models.includes(m.model) || tg.owners.includes(m.owner);
    });
  }

  /** Concrete windows of a repeat rule that overlap [from, to). */
  function repeatWindows(r, from, to, firstDay) {
    const out = []; const until = r.until ? new Date(r.until) : null;
    for (let d = addDays(startOfDay(from), -1); d < to; d = addDays(d, 1)) {
      if (!r.days.includes(d.getDay())) continue;
      if (firstDay && d < firstDay) continue;
      const s = atMinutes(d, r.s); const e = r.e > r.s ? atMinutes(d, r.e) : atMinutes(addDays(d, 1), r.e);
      if (until && s >= until) continue;
      if (e > from && s < to) out.push({ s, e });
    }
    return out;
  }
  function nextOccurrence(r, now) { return repeatWindows(r, now, addDays(now, 8))[0] || null; }
  /** Every park window of an order that overlaps [from, to). */
  function orderWindows(o, from, to) {
    if (o.repeat) return repeatWindows(o.repeat, from, to, startOfDay(new Date(o.start)));
    const s = new Date(o.start); const e = new Date(o.end);
    return e > from && s < to ? [{ s, e }] : [];
  }
  function repeatText(r) {
    const d = r.days.slice().sort().join(',');
    const days = d === '0,1,2,3,4,5,6' ? 'every day' : d === '1,2,3,4,5' ? 'every weekday' : d === '0,6' ? 'every weekend day' : 'every ' + r.days.map((x) => DAYNAMES[x]).join('/');
    const time = r.s === 0 && r.e === 1440 ? 'all day' : `${minToClock(r.s)}–${minToClock(r.e)}`;
    return `${days} ${time}${r.until ? ' until ' + addDays(new Date(r.until), -1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}`;
  }

  function planOrder(order, mowers, now = new Date()) {
    const wins = order.repeat ? orderWindows(order, now, addDays(now, 7)) : [{ s: new Date(order.start), e: new Date(order.end) }];
    const rows = matchMowers(order, mowers).map((m) => {
      const conflicts = []; const zs = zoneIdsFor(order, m);
      for (const w of wins) {
        const ws = w.s; const we = w.e;
        for (const sl of m.slots) {
          if (!sl.enabled) continue;
          if (zs.length && sl.zones.length && !sl.zones.some((z) => zs.includes(z))) continue;
          for (const o of occurrences(sl, ws, we)) {
            const ov = Math.round((Math.min(o.b, we) - Math.max(o.a, ws)) / 60000);
            conflicts.push({ slot: sl, from: o.a, to: o.b, overlapMin: ov });
          }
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
    if (o.repeat) {
      if (o.repeat.until && now >= new Date(o.repeat.until)) return 'done';
      return orderWindows(o, now, new Date(now.getTime() + 1)).length ? 'active' : 'upcoming';
    }
    if (now < new Date(o.start)) return 'upcoming';
    if (now < new Date(o.end)) return 'active';
    return 'done';
  }
  function orderSummary(o) {
    const t = o.targets;
    const who = t.all ? 'all mowers' : [...t.names, ...t.models].join(', ') || 'selected mowers';
    const zones = t.zoneNames && t.zoneNames.length ? ` (${t.zoneNames.join(', ')})` : t.zones.length ? ` (zone ${t.zones.join(', ')})` : '';
    const when = o.repeat ? repeatText(o.repeat) : fmtWindow(new Date(o.start), new Date(o.end));
    return `${o.action === 'resume' ? 'RESUME' : 'PARK'} ${who}${zones} · ${when}${o.reason ? ' · ' + o.reason : ''}`;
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

  /** Run async jobs a few at a time. */
  async function pool(items, n, fn) {
    const out = []; let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
    return out;
  }

  function geometryOf(d) {
    const L = d.layers || {};
    const rings = (cs) => (cs || []).map((c) => ({ outer: c.points || [], holes: (c.children || []).map((h) => h.points || []) }));
    const zones = []; const boundaries = [];
    for (const b of L.boundaries || []) {
      boundaries.push({ id: b.id, name: b.name, rings: rings(b.contours) });
      for (const z of b.zones || []) zones.push({ id: z.id, name: z.name || b.name, type: z.type, rings: rings(z.contours) });
    }
    return {
      boundaries, zones,
      exclusions: (L.exclusions || []).filter((e) => e.enabled !== false).map((e) => ({ id: e.id, name: e.name, rings: rings(e.contours) })),
      stations: (L.markers || []).filter((m) => m.type === 'base_station' && Array.isArray(m.record)).map((m) => ({ id: m.id, pos: m.record })),
    };
  }

  /**
   * Load everything this login can see: every location, its active map (geometry + schedule) and its mowers.
   * Dealer logins see all customers (read + plan only); fleet logins can also send orders.
   */
  async function loadFleet(api) {
    const fleet = { mode: null, actor: null, mowers: [], owners: [], maps: {}, loadedAt: null, warnings: [] };
    try { fleet.actor = (await api.get('/actor')).data; } catch (e) { throw new Error('Not signed in to Kress Fleet.'); }
    let dealerItems = null;
    try { dealerItems = (await api.get('/dealer/product-items')).data; } catch (e) { dealerItems = null; }
    const places = []; // [{uid, lid, name, permission}]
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
      const seen = new Set();
      for (const m of fleet.mowers) {
        const k = m.owner + '|' + m.location;
        if (m.owner == null || m.location == null || seen.has(k)) continue;
        seen.add(k); places.push({ uid: m.owner, lid: m.location, name: null });
      }
    } else {
      fleet.mode = 'fleet';
      const uid = fleet.actor.id;
      const locs = (await api.get(`/users/${uid}/locations`)).data || [];
      for (const L of locs) { const loc = L.location || L; places.push({ uid, lid: loc.id, name: loc.name || null, permission: L.permission }); }
      await pool(places, 3, async (pl) => {
        let items = [];
        try { items = ((await api.get(`/users/${pl.uid}/locations/${pl.lid}/items`)).data || {}).product_items || []; } catch (e) { fleet.warnings.push(`Mowers for location ${pl.lid}: ${e.message}`); }
        const lives = await pool(items, 4, async (p) => { try { return (await api.get(`/users/${pl.uid}/locations/${pl.lid}/product-items/${p.uuid}`)).data || { product_item: p }; } catch (e) { return { product_item: p }; } });
        lives.forEach((live) => fleet.mowers.push(normalizeMower(live, { location: pl.lid, owner: pl.uid })));
      });
    }
    // Active map for every location: geometry, zones, schedule.
    await pool(places, 3, async (pl) => {
      const base = `/users/${pl.uid}/locations/${pl.lid}`;
      let maps = [];
      try { maps = (await api.get(base + '/maps')).data || []; } catch (e) { fleet.warnings.push(`Maps for location ${pl.lid}: ${e.message}`); return; }
      for (const am of maps.filter((m) => m.map && m.map.active)) {
        try {
          const d = (await api.get(`${base}/maps/${am.map.id}`)).data;
          const key = `${pl.uid}|${pl.lid}|${am.map.id}`;
          const geo = geometryOf(d);
          fleet.maps[key] = Object.assign({ key, uid: pl.uid, lid: pl.lid, id: am.map.id, name: am.map.name, locationName: pl.name || `Location ${pl.lid}`, permission: pl.permission,
            schedule: d.schedule || { slots: [] }, mowers: am.product_items_allocated || [], heightMm: d.metadata && d.metadata.height }, geo);
        } catch (e) { fleet.warnings.push(`Map ${am.map.name}: ${e.message}`); }
      }
    });
    for (const m of fleet.mowers) {
      const map = Object.values(fleet.maps).find((x) => String(x.lid) === String(m.location) && x.mowers.includes(m.uuid));
      if (!map) continue;
      m.map = map.key;
      m.slots = (map.schedule.slots || []).filter((s) => s.product_item === m.uuid).map(fromMapSlot);
      m.slotSource = 'map';
      m.zones = map.zones.map((z) => ({ id: z.id, name: z.name }));
    }
    fleet.loadedAt = new Date().toISOString();
    return fleet;
  }

  // ---------- geometry ----------
  const R_EARTH = 6371000;
  function distM(a, b) {
    const k = Math.PI / 180; const x = (b[1] - a[1]) * k * Math.cos(((a[0] + b[0]) / 2) * k); const y = (b[0] - a[0]) * k;
    return Math.sqrt(x * x + y * y) * R_EARTH;
  }
  function inRing(pt, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][0]; const xi = ring[i][1]; const yj = ring[j][0]; const xj = ring[j][1];
      if (((yi > pt[0]) !== (yj > pt[0])) && (pt[1] < ((xj - xi) * (pt[0] - yi)) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  const inShape = (pt, rings) => rings.some((r) => inRing(pt, r.outer) && !r.holes.some((h) => inRing(pt, h)));
  function placeName(map, pt) {
    if (!map || !pt) return null;
    const z = map.zones.find((x) => inShape(pt, x.rings)); if (z) return z.name;
    const ex = map.exclusions.find((x) => inShape(pt, x.rings)); if (ex) return `${ex.name || 'no-go area ' + ex.id} (no-go area)`;
    let best = null; let bd = Infinity;
    for (const x of map.zones) for (const r of x.rings) for (let i = 0; i < r.outer.length; i += 4) { const d = distM(pt, r.outer[i]); if (d < bd) { bd = d; best = x; } }
    return best ? `edge of ${best.name}` : null;
  }

  // ---------- weather ----------
  /**
   * Summarize an Open-Meteo hourly forecast (°F, in, mph; local times) for the next 24 h and suggest park orders.
   * Frost: any hour ≤ 32°F; park until an hour after it ends (frost delay). Heavy rain: ≥ 0.10 in/h. Wind: gusts ≥ 40 mph (info).
   */
  function weatherOutlook(h, now = new Date()) {
    if (!h || !h.time || !h.time.length) return null;
    const rows = h.time.map((t, i) => ({ t: new Date(t), temp: h.temperature_2m[i], rain: (h.precipitation || [])[i] || 0, gust: (h.wind_gusts_10m || [])[i] || 0 }))
      .filter((r) => r.t >= new Date(now.getTime() - 3600000));
    const day = rows.filter((r) => r.t < new Date(now.getTime() + 24 * 3600000));
    if (!day.length) return null;
    const look = rows.filter((r) => r.t < new Date(now.getTime() + 36 * 3600000));
    const runs = (pred) => { const out = []; let cur = null; for (const r of look) { if (pred(r)) { if (!cur) { cur = { s: r.t, e: null, rows: [] }; out.push(cur); } cur.e = r.t; cur.rows.push(r); } else cur = null; } return out; };
    const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
    const clock = (d) => fmtTime(d);
    const suggestions = [];
    for (const r of runs((x) => x.temp != null && x.temp <= 32)) {
      const end = new Date(r.e.getTime() + 2 * 3600000); // last frost hour + 1 h, plus an hour to burn off
      const low = Math.round(Math.min(...r.rows.map((x) => x.temp)));
      suggestions.push({ kind: 'frost', detail: `Frost ${fmtDay(r.s)} ${clock(r.s)}–${clock(new Date(r.e.getTime() + 3600000))}, low ${low}°F`, order: `Park all mowers ${md(r.s)} ${clock(r.s)}-${clock(end)} for frost`, start: r.s, end });
    }
    for (const r of runs((x) => x.rain >= 0.1)) {
      const end = new Date(r.e.getTime() + 3600000);
      const tot = r.rows.reduce((a, x) => a + x.rain, 0);
      suggestions.push({ kind: 'rain', detail: `Heavy rain ${fmtDay(r.s)} ${clock(r.s)}–${clock(end)}, ${tot.toFixed(2)} in`, order: `Park all mowers ${md(r.s)} ${clock(r.s)}-${clock(end)} for heavy rain`, start: r.s, end });
    }
    for (const r of runs((x) => x.gust >= 40)) {
      suggestions.push({ kind: 'wind', detail: `Gusts to ${Math.round(Math.max(...r.rows.map((x) => x.gust)))} mph ${fmtDay(r.s)} ${clock(r.s)}–${clock(new Date(r.e.getTime() + 3600000))}`, order: null, start: r.s });
    }
    suggestions.sort((a, b) => a.start - b.start);
    const temps = day.map((r) => r.temp).filter((x) => x != null);
    return {
      low: Math.round(Math.min(...temps)), high: Math.round(Math.max(...temps)),
      rain: day.reduce((a, r) => a + r.rain, 0), gust: Math.round(Math.max(...day.map((r) => r.gust))),
      frostHours: day.filter((r) => r.temp != null && r.temp <= 32).length, suggestions,
    };
  }

  // ---------- stuck history ----------
  /**
   * Record current errors into state.history (one event per mower per reported error time).
   * Returns the new events.
   */
  function recordSnapshot(state, fleet, now = new Date()) {
    state.history = state.history || [];
    const have = new Set(state.history.map((e) => e.k));
    const added = [];
    for (const m of fleet.mowers) {
      if (!m.errorCode) continue;
      const t = m.lastSeen || now.toISOString();
      const k = `${m.uuid}|${t}|${m.errorCode}`;
      if (have.has(k)) continue;
      const ev = { k, t, u: m.uuid, n: m.name, m: m.map, o: m.owner, c: m.errorCode, p: m.gps ? [Number(m.gps[0]), Number(m.gps[1])] : null, rec: now.toISOString() };
      state.history.push(ev); added.push(ev); have.add(k);
    }
    if (state.history.length > 5000) state.history = state.history.slice(-5000);
    return added;
  }

  function mergeHistory(a, b) {
    const seen = new Set(); const out = [];
    for (const e of [...(a || []), ...(b || [])]) { if (!e || seen.has(e.k)) continue; seen.add(e.k); out.push(e); }
    out.sort((x, y) => new Date(x.t) - new Date(y.t));
    return out.slice(-5000);
  }

  const HOUR_BANDS = [[0, 5, 'overnight'], [5, 10, 'early morning'], [10, 14, 'midday'], [14, 18, 'afternoon'], [18, 24, 'evening']];
  /** Group stuck events that happen within radiusM of each other on the same map. */
  function clusterStuck(history, fleet, { radiusM = 6, stuckOnly = true, since = null } = {}) {
    const evs = (history || []).filter((e) => e.p && (!stuckOnly || STUCK_CODES.includes(e.c)) && (!since || new Date(e.t) >= since));
    const clusters = [];
    for (const e of evs) {
      let c = clusters.find((x) => x.map === e.m && distM(x.center, e.p) <= radiusM);
      if (!c) { c = { map: e.m, center: e.p.slice(), events: [] }; clusters.push(c); }
      c.events.push(e);
      const n = c.events.length;
      c.center = [c.center[0] + (e.p[0] - c.center[0]) / n, c.center[1] + (e.p[1] - c.center[1]) / n];
    }
    return clusters.map((c) => {
      const map = fleet && fleet.maps[c.map];
      const mowers = {}; const codes = {}; const bands = {};
      c.events.forEach((e) => {
        mowers[e.n] = (mowers[e.n] || 0) + 1; codes[e.c] = (codes[e.c] || 0) + 1;
        const h = new Date(e.t).getHours(); const b = HOUR_BANDS.find((x) => h >= x[0] && h < x[1]); bands[b[2]] = (bands[b[2]] || 0) + 1;
      });
      const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]);
      const n = c.events.length;
      const where = placeName(map, c.center) || 'unmapped spot';
      const [band, bandN] = top(bands)[0];
      const [code] = top(codes)[0];
      const who = top(mowers);
      const codesTop = top(codes);
      const what = codesTop.length === 1 ? (ERROR_HINT[code] || 'error ' + code) : `stuck (${codesTop.map(([c, k]) => `${ERROR_HINT[c] || 'error ' + c} ×${k}`).join(', ')})`;
      let pattern = `${n}× ${what} at ${where}${map ? ' (' + map.name + ')' : ''}`;
      if (who.length === 1) pattern = `${who[0][0]}: ` + pattern; else pattern += `, ${who.length} different mowers`;
      if (n >= 3 && bandN / n >= 0.6) pattern += `; mostly ${band}`;
      const times = c.events.map((e) => new Date(e.t)).sort((a, b) => a - b);
      return { map: c.map, mapName: map ? map.name : null, center: c.center, count: n, where, mowers: who, codes: top(codes), bands: top(bands), first: times[0], last: times[times.length - 1], pattern, events: c.events };
    }).sort((a, b) => b.count - a.count || b.last - a.last);
  }

  // ---------- apply / restore engine ----------
  /** Park windows each map should currently carry, from saved orders. */
  function desiredWindows(orders, fleet, now = new Date()) {
    const horizon = new Date(now.getTime() + LOOKAHEAD_DAYS * DAY);
    const byMap = {};
    for (const o of orders) {
      if (!o.apply || o.cancelled || o.action !== 'park') continue;
      for (const win of orderWindows(o, now, horizon)) {
        const wk = o.id + '@' + win.s.toISOString();
        for (const m of matchMowers(o, fleet.mowers)) {
          if (!m.map) continue;
          if (tzGap(m, win.s)) continue; // schedules run on the course's clock; never send from a computer on another one
          (byMap[m.map] = byMap[m.map] || {});
          const w = (byMap[m.map][wk] = byMap[m.map][wk] || { orderId: o.id, start: win.s, end: win.e, uuids: [], zones: zoneIdsFor(o, m) });
          w.uuids.push(m.uuid);
        }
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
      results.push({ key, mapName: map.name, kind, before: current, after: desired, orderIds: [...new Set(windows.map((w) => w.orderId))] });
      if (!dryRun) {
        if (kind === 'apply') await api.put(path + '/schedule', desired);
        let written = desired;
        try { written = (await api.get(path)).data.schedule || desired; } catch (e) { /* keep desired */ }
        state.maps[key] = { baseline: scheduleBody(baseline), lastWritten: written, conflict: null, orderIds: [...new Set(windows.map((w) => w.orderId))], mapName: map.name, updated: now.toISOString() };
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

  // Shown once after each update (✨ What's new). Newest first. Plain language, like the Club Kit.
  const WHATS_NEW = {
    '0.6.0': [
      '🗣 Mower status and errors now use <b>Kress’s own wording</b> for every code (150+ errors, 50+ statuses), so Fleet+ and Kress always agree.',
      '🕒 <b>Time-zone guard</b>: if a mower runs on a different time zone than this computer, Fleet+ still shows and plans for it but won’t send orders from here, so a park window can’t land at the wrong hours.',
      '🐞 <b>Report a problem</b> in ⚙ Settings: opens a pre-filled bug report with your health check attached (no passwords, no locations).',
    ],
    '0.5.0': [
      '⚙ <b>Settings</b> page: switch each feature on or off (weather, stuck-spot recording, card stack, warning chips, alerts), or put everything back to default.',
      '✨ <b>What’s new</b> (this card) shows once after each update. 🩺 <b>Health check</b> checks your sign-in, maps, send-readiness, background checks and version, with a report to copy.',
      '💾 <b>Back up / restore</b>: one code or file with your orders, quick orders, stuck-spot history and notes. Move them between your phone and computer.',
      '📝 <b>Mower notes</b>: open a mower and jot down what you noticed (blade guard, wheel wear…). Pin the important ones.',
      '🏷 <b>Warning chips</b> on every mower row (🪒 blade due, 📴 silent, 🔋 low battery, ⏸ parked, 📝 notes) and a <b>Problems only</b> switch on Overview.',
      '🗂 <b>Card stack</b> on Kress pages: mowers in error and active park orders sit above the Fleet+ button. ▾ folds them, ✕ hides one until something changes.',
    ],
    '0.4.0': [
      'Repeating orders (“every Tuesday 5-7am for hand watering”), the command bar (press /), quick orders, weather suggestions, crew brief, dealer Customers page, KML export, mower mini-map, desktop alerts.',
    ],
  };

  const core = {
    VERSION, WHATS_NEW, LOOKAHEAD_DAYS, orderWindows, repeatText, nextOccurrence, parseOrder, planOrder, matchMowers, carveSchedule, occurrences, normalizeMower, fromMapSlot, fromDeviceSlot,
    sameSchedule, scheduleBody, orderStatus, orderSummary, fmtWindow, fmtTime, fmtSlot, minToClock, DAYNAMES,
    makeApi, loadFleet, zoneIdsFor, tzOffsetMin, tzGap, desiredWindows, reconcile, describeChange, STATUS_HINT, ERROR_HINT, ERROR_TEXT, STATUS_TEXT, STUCK_CODES, statusText, statusKind,
    recordSnapshot, mergeHistory, clusterStuck, weatherOutlook, placeName, distM, inShape, pool,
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

  // ---------- storage ----------
  const KEY = 'fleetplus.v2';
  const hasChrome = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
  const rawLoad = async () => { try { if (hasChrome) return (await chrome.storage.local.get(KEY))[KEY] || {}; return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const rawSave = async (v) => { try { if (hasChrome) await chrome.storage.local.set({ [KEY]: v }); else localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* blocked */ } };
  const FEATURE_DEFAULTS = { weather: true, history: true, stack: true, chips: true };
  const DEFAULTS = { orders: [], maps: {}, scopeOwner: '', author: '', events: [], history: [], autoOpen: true, templates: [], alerts: true, notes: {}, features: {}, seenVersion: '', hiddenCards: {}, stackFolded: false, problemsOnly: false };
  const feat = (k) => (S.features && k in S.features ? S.features[k] : FEATURE_DEFAULTS[k]) !== false;
  let S = Object.assign({}, DEFAULTS);
  let mapsDirty = false;
  /** Save without clobbering what the background worker wrote meanwhile. */
  async function persist() {
    const fresh = Object.assign({}, DEFAULTS, await rawLoad());
    const out = Object.assign({}, fresh, { orders: S.orders, scopeOwner: S.scopeOwner, author: S.author, autoOpen: S.autoOpen, templates: S.templates || [], alerts: S.alerts !== false, notes: S.notes || {}, features: S.features || {}, seenVersion: S.seenVersion || '', hiddenCards: S.hiddenCards || {}, stackFolded: !!S.stackFolded, problemsOnly: !!S.problemsOnly });
    out.history = C.mergeHistory(fresh.history, S.history);
    const evs = {}; [...(fresh.events || []), ...(S.events || [])].forEach((e) => { evs[e.at + e.text] = e; });
    out.events = Object.values(evs).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 200);
    if (mapsDirty) { out.maps = S.maps; mapsDirty = false; }
    S = Object.assign(S, { history: out.history, events: out.events, maps: out.maps });
    await rawSave(out);
  }
  const logEvent = (text) => { S.events = [{ at: new Date().toISOString(), text }, ...(S.events || [])].slice(0, 200); };

  function xsrf() {
    const c = document.cookie.split('; ').find((x) => x.startsWith('XSRF-TOKEN='));
    if (c) { try { return decodeURIComponent(c.slice(11)); } catch (e) { return c.slice(11); } }
    const m = document.querySelector('meta[name="csrf-token"]');
    return m ? m.getAttribute('content') : null;
  }
  const api = C.makeApi({ getToken: async () => xsrf() });

  // ---------- state ----------
  let fleet = null; let loading = false; let loadError = null; let busy = false; let banner = null; let confirmState = null;
  let view = 'overview'; let draft = null; let filter = ''; let drawer = null; let mapFocus = ''; let clusterFocus = null;
  let schedDay = 0; let issuesAll = false;
  let wx = null; let wxAt = 0; let wxErr = null; let modal = null; let scrollToDraft = false;
  const isPhone = () => window.innerWidth < 820;

  async function withLock(fn) {
    const LK = 'fleetplus.lock'; const now = Date.now();
    try {
      const cur = hasChrome ? (await chrome.storage.local.get(LK))[LK] : Number(localStorage.getItem(LK));
      if (cur && now - cur < 60000) throw new Error('Fleet+ is already updating schedules (another tab or the background). Try again in a minute.');
      if (hasChrome) await chrome.storage.local.set({ [LK]: now }); else localStorage.setItem(LK, String(now));
      return await fn();
    } finally { try { if (hasChrome) await chrome.storage.local.remove(LK); else localStorage.removeItem(LK); } catch (e) { /* ignore */ } }
  }

  async function refresh({ sync = true } = {}) {
    loading = true; loadError = null; render();
    try {
      S = Object.assign({}, DEFAULTS, await rawLoad());
      fleet = await C.loadFleet(api);
      if (!S.author && fleet.actor) S.author = [fleet.actor.name, fleet.actor.surname].filter(Boolean).join(' ');
      if (feat('history')) C.recordSnapshot(S, fleet);
      if (sync && fleet.mode === 'fleet') await syncSchedules();
      await persist();
    } catch (e) { loadError = e.message || String(e); }
    loading = false; render();
    if (fleet && feat('weather')) loadWeather();
    renderStack();
    if (fleet && app.classList.contains('open')) maybeWhatsNew();
  }

  async function syncSchedules() {
    const pending = (S.orders || []).some((o) => o.apply && !o.cancelled) || Object.keys(S.maps || {}).length;
    if (!pending) return;
    try {
      const res = await withLock(() => C.reconcile({ api, fleet, state: S })); mapsDirty = true;
      const changed = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
      changed.forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const conflicts = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      if (changed.length) { banner = { cls: 'ok', text: changed.map((r) => `${r.kind === 'apply' ? 'Sent park window to' : 'Restored normal schedule on'} ${r.mapName}`).join(' · ') }; fleet = await C.loadFleet(api); }
      if (conflicts.length) banner = { cls: 'bad', text: conflicts.map((r) => `${r.mapName}: ${r.note}`).join(' · ') };
    } catch (e) { banner = { cls: 'bad', text: e.message }; }
  }

  // ---------- DOM shell ----------
  const host = document.createElement('div'); host.id = 'fleetplus-host';
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  root.innerHTML = `<style>
  :host{all:initial}*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .fab{position:fixed;right:16px;bottom:16px;z-index:2147483646;background:#1f4d2b;color:#fff;border:0;border-radius:28px;padding:12px 18px;font-size:15px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.3);cursor:pointer}
  .app{position:fixed;inset:0;z-index:2147483647;background:#f3f5f2;color:#1b1f1b;display:none;font-size:14px}
  .app.open{display:grid;grid-template-columns:220px 1fr;grid-template-rows:100%;height:100vh}
  .side{background:#173d22;color:#dfe9e0;display:flex;flex-direction:column;padding:14px 10px;gap:2px;overflow:auto;height:100vh}
  .brand{font-size:19px;font-weight:800;color:#fff;padding:4px 10px 14px}.brand small{font-weight:400;font-size:11px;opacity:.7;margin-left:6px}
  .nav{all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;font-size:14px}
  .nav:hover{background:rgba(255,255,255,.08)}.nav.on{background:#2f6b3e;color:#fff;font-weight:700}
  .nav .ct{margin-left:auto;background:#c0392b;color:#fff;border-radius:999px;font-size:11px;padding:1px 7px;font-weight:700}
  .side .sep{font-size:11px;text-transform:uppercase;letter-spacing:.06em;opacity:.55;padding:14px 10px 4px}
  .side .foot{margin-top:auto;font-size:12px;opacity:.75;padding:10px}
  .side .foot label{display:flex;gap:6px;align-items:center;margin-top:6px;cursor:pointer}
  .main{overflow:auto;display:flex;flex-direction:column;min-width:0;height:100vh}
  .top{display:flex;align-items:center;gap:10px;padding:12px 20px;background:#fff;border-bottom:1px solid #e1e5df;position:sticky;top:0;z-index:2}
  .top h1{font-size:18px;margin:0;flex:1}.content{padding:18px 20px;flex:1}
  .btn{border:0;border-radius:9px;padding:9px 14px;font-size:14px;font-weight:600;cursor:pointer;background:#1f4d2b;color:#fff}
  .btn.ghost{background:#eef1ed;color:#1f4d2b}.btn.danger{background:#fde0de;color:#a3261b}.btn.sm{padding:6px 10px;font-size:13px}.btn:disabled{opacity:.45;cursor:not-allowed}
  .card{background:#fff;border:1px solid #e1e5df;border-radius:12px;padding:14px;margin-bottom:12px}
  .muted{color:#6b756b;font-size:13px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .pill{display:inline-block;border-radius:999px;padding:2px 8px;font-size:12px;font-weight:600;background:#eef1ed;color:#445}
  .ok{background:#dcf2e1;color:#1d6b33}.warn{background:#fff1d6;color:#8a5a00}.bad{background:#fde0de;color:#a3261b}.info{background:#e1ecfb;color:#1d4f91}
  .k-mowing{background:#2f8a46}.k-home{background:#3b7dd8}.k-returning{background:#7a5cc7}.k-error{background:#c0392b}.k-offline{background:#9aa39a}
  .dot{display:inline-block;width:10px;height:10px;border-radius:50%;flex:none}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
  .kpi{background:#fff;border:1px solid #e1e5df;border-radius:12px;padding:12px 14px;cursor:default}.kpi b{display:block;font-size:26px;line-height:1.2}.kpi.click{cursor:pointer}
  .grid2{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:12px}
  table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;color:#6b756b;font-weight:600;padding:6px 8px;border-bottom:1px solid #e1e5df;white-space:nowrap}
  td{padding:8px;border-bottom:1px solid #f0f2ef;vertical-align:middle}tr.click{cursor:pointer}tr.click:hover td{background:#f7faf6}
  .bar{height:6px;border-radius:3px;background:#e4e8e3;overflow:hidden;min-width:60px}.bar i{display:block;height:100%;background:#2f8a46}.bar i.low{background:#d98c1f}.bar i.crit{background:#c0392b}
  input,select,textarea{font-size:15px;padding:9px 10px;border:1px solid #cfd6cd;border-radius:9px;background:#fff;color:inherit}
  textarea{width:100%;min-height:64px;resize:vertical}input[type=checkbox]{transform:scale(1.2)}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.chip{border:1px solid #cfd6cd;background:#fff;border-radius:999px;padding:6px 10px;font-size:13px;cursor:pointer}.chip.on{background:#1f4d2b;color:#fff;border-color:#1f4d2b}
  .banner{border-radius:10px;padding:10px 12px;font-size:13px;margin-bottom:12px}
  .diff{font-family:ui-monospace,Menlo,monospace;font-size:12px;background:#f3f5f2;border-radius:8px;padding:8px;white-space:pre-wrap}
  h2{font-size:15px;margin:18px 0 10px}ul{margin:6px 0 0 18px;padding:0}li{margin:3px 0}
  .mrow{display:grid;grid-template-columns:14px minmax(100px,1fr) minmax(170px,1.6fr) 80px minmax(120px,1.3fr);gap:10px;align-items:center;padding:8px 4px;border-top:1px solid #f0f2ef;cursor:pointer}
  .mrow:hover{background:#f7faf6}
  .svgwrap{background:#e9efe6;border-radius:10px;overflow:hidden}.svgwrap svg{display:block;width:100%;height:auto;max-height:72vh}
  .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
  .legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#556;margin:8px 0}.legend span{display:flex;align-items:center;gap:5px}
  .sched{display:grid;grid-template-columns:160px repeat(7,1fr);gap:0;font-size:12px}
  .sched .h{font-weight:700;padding:6px 4px;border-bottom:1px solid #e1e5df;position:sticky;top:57px;background:#f3f5f2;z-index:1}
  .sched .n{padding:6px 4px;border-bottom:1px solid #eceeea;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sched .c{position:relative;border-bottom:1px solid #eceeea;border-left:1px solid #eceeea;height:30px;background:repeating-linear-gradient(90deg,transparent 0 calc(25% - 1px),#f0f2ef calc(25% - 1px) 25%)}
  .sched .s{position:absolute;top:6px;bottom:6px;background:#7cc48f;border-radius:3px}.sched .p{position:absolute;top:2px;bottom:2px;background:repeating-linear-gradient(45deg,rgba(192,57,43,.55) 0 4px,rgba(192,57,43,.25) 4px 8px);border-radius:3px}
  .sched .now{position:absolute;top:0;bottom:0;width:2px;background:#c0392b}.sched .mh{grid-column:1/-1;font-weight:700;padding:10px 4px 4px;color:#1f4d2b}
  .drawer{position:fixed;top:0;right:0;bottom:0;width:min(440px,100vw);background:#fff;box-shadow:-8px 0 24px rgba(0,0,0,.2);z-index:5;overflow:auto;padding:16px}
  .kv{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin:10px 0}.kv div{background:#f3f5f2;border-radius:8px;padding:8px}.kv b{display:block;font-size:16px}
  .tabs{display:none}
  .stack{position:fixed;right:16px;bottom:70px;z-index:2147483646;display:flex;flex-direction:column;gap:8px;align-items:flex-end;max-width:min(340px,calc(100vw - 32px))}
  .scard{background:#fff;border:1px solid #e1e5df;border-left:4px solid #c0392b;border-radius:10px;padding:9px 30px 9px 12px;box-shadow:0 4px 14px rgba(0,0,0,.18);font-size:13px;position:relative;cursor:pointer;width:100%;color:#1b1f1b}
  .scard.order{border-left-color:#d98c1f}.scard b{display:block;font-size:14px}.scard .x{position:absolute;right:8px;top:6px;border:0;background:none;font-size:15px;cursor:pointer;color:#6b756b}
  .stackbar{border:0;background:#1b1f1b;color:#fff;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
  .fab .ct{background:#c0392b;border-radius:999px;padding:1px 7px;margin-left:6px;font-size:12px}
  .modalbg{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:6;display:flex;align-items:center;justify-content:center;padding:16px}
  .modal{background:#fff;border-radius:14px;max-width:620px;width:100%;max-height:85vh;overflow:auto;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.3)}
  .modal h3{margin:0 0 8px;font-size:18px;color:#1f4d2b}.modal li{margin:6px 0;font-size:14px}
  .chipx{display:inline-block;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:700;margin:2px 4px 0 0;background:#fff1d6;color:#8a5a00}
  .chipx.r{background:#fde0de;color:#a3261b}.chipx.g{background:#eef1ed;color:#445}
  .note{background:#fff8d6;border:1px solid #f0e0a0;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:13px;display:flex;gap:8px;align-items:flex-start}
  .note span{flex:1;white-space:pre-wrap}.note button{border:0;background:none;cursor:pointer;color:#8a5a00}
  .sw{display:flex;gap:10px;align-items:flex-start;margin-top:12px;flex-wrap:nowrap;cursor:pointer}.sw input{flex:none}
  .hc{display:grid;grid-template-columns:22px 1fr;gap:6px 8px;font-size:14px;margin:8px 0}
  @media (max-width:819px){
    .app.open{display:flex;flex-direction:column}.main{height:auto;flex:1}.side{display:none}.top{padding:10px 12px}.content{padding:12px;padding-bottom:84px}
    .tabs{display:flex;position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:1px solid #dde2dc;z-index:4;padding-bottom:env(safe-area-inset-bottom)}
    .tabs button{all:unset;flex:1;text-align:center;padding:9px 0 10px;font-size:12px;color:#566;cursor:pointer}.tabs button b{display:block;font-size:19px;line-height:1.1}
    .tabs button.on{color:#1f4d2b;font-weight:700}
    .grid2,.tiles{grid-template-columns:1fr}.kpis{grid-template-columns:repeat(2,1fr)}.kpi b{font-size:22px}
    .mrow{grid-template-columns:12px 1fr auto;row-gap:2px}.mrow .hide-p{display:none}
    input,select,textarea{font-size:16px}.btn{padding:11px 14px;font-size:15px}
    table.resp thead{display:none}table.resp tr{display:block;border-bottom:1px solid #e1e5df;padding:6px 0}table.resp td{display:flex;justify-content:space-between;border:0;padding:3px 4px}
    table.resp td::before{content:attr(data-l);color:#6b756b;font-size:12px;margin-right:10px}
  }
  </style>
  <div class="stack" id="stack"></div>
  <button class="fab" id="fab">Fleet+</button>
  <div class="app" id="app">
    <aside class="side" id="side"></aside>
    <section class="main"><div class="top" id="top"></div><div class="content" id="content"></div></section>
    <nav class="tabs" id="tabs"></nav>
    <div id="drawerHost"></div>
    <div id="modalHost"></div>
  </div>`;
  const $ = (s) => root.querySelector(s);
  const app = $('#app');
  function toggle(force) {
    const open = force != null ? force : !app.classList.contains('open');
    app.classList.toggle('open', open);
    $('#fab').style.display = open ? 'none' : '';
    $('#stack').style.display = open ? 'none' : '';
    if (open && fleet) maybeWhatsNew();
    document.documentElement.style.overflow = open ? 'hidden' : '';
    if (open && !fleet && !loading) refresh();
  }
  $('#fab').onclick = () => toggle(true);
  window.addEventListener('resize', () => { if (app.classList.contains('open')) render(); });
  window.addEventListener('keydown', (e) => {
    if (!app.classList.contains('open') || e.key !== '/' || e.metaKey || e.ctrlKey) return;
    const a = root.activeElement; if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
    const bar = $('#cmdbar'); if (bar) { e.preventDefault(); bar.focus(); }
  }, true);

  // ---------- helpers ----------
  const canApply = () => fleet && fleet.mode === 'fleet';
  const allMowers = () => (fleet ? fleet.mowers.filter((m) => !S.scopeOwner || String(m.owner) === String(S.scopeOwner)) : []);
  const mapsInScope = () => (fleet ? Object.values(fleet.maps).filter((m) => !S.scopeOwner || String(m.uid) === String(S.scopeOwner)) : []);
  const ownerName = (id) => { const o = fleet && fleet.owners.find((x) => String(x.id) === String(id)); return o ? o.name : `Customer ${id}`; };
  const mowerByUuid = (u) => fleet && fleet.mowers.find((m) => m.uuid === u);
  const ago = (t) => { if (!t) return '—'; const s = (Date.now() - new Date(t)) / 1000; if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' d ago'; };
  const toLocalInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  const bladeBar = (m) => m.bladePctLeft == null ? '—' : `<div class="bar"><i class="${m.bladePctLeft < 10 ? 'crit' : m.bladePctLeft < 25 ? 'low' : ''}" style="width:${m.bladePctLeft}%"></i></div>`;
  const battBar = (m) => m.battery == null ? '' : `<div class="bar" title="${m.battery}%"><i class="${m.battery < 20 ? 'crit' : m.battery < 40 ? 'low' : ''}" style="width:${m.battery}%"></i></div>`;
  const activeParks = () => S.orders.filter((o) => o.action === 'park' && C.orderStatus(o) === 'active');
  /** Does this order actually block any of this mower's slots (zone orders only touch those zones)? */
  const touches = (o, m) => { if (!C.matchMowers(o, [m]).length) return false; const zs = C.zoneIdsFor(o, m); return !zs.length || m.slots.some((s) => !s.zones.length || s.zones.some((z) => zs.includes(z))); };
  const parkedBy = (m) => activeParks().find((o) => touches(o, m));
  function todayRemaining(m) {
    const now = new Date(); const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const occ = [];
    m.slots.filter((s) => s.enabled).forEach((s) => C.occurrences(s, now, end).forEach((o) => occ.push(o)));
    occ.sort((a, b) => a.a - b.a);
    return occ.map((o) => `${C.fmtTime(o.a < now ? now : o.a)}–${C.fmtTime(o.b)}`).join(', ');
  }
  function zname(m, id) { const z = (m.zones || []).find((x) => x.id === id); return z && z.name ? z.name : 'zone ' + id; }
  const kressLink = (m) => (fleet.mode === 'fleet' ? `/users/${m.owner}/locations/${m.location}/product-items/${m.uuid}/overview` : null);

  // ---------- weather ----------
  function wxPoint() {
    const mp = mapsInScope()[0]; if (!mp) return null;
    const r = mp.boundaries[0] && mp.boundaries[0].rings[0]; if (!r || !r.outer.length) return null;
    let la = 0; let ln = 0; r.outer.forEach((p) => { la += p[0]; ln += p[1]; });
    return [la / r.outer.length, ln / r.outer.length, mp.locationName || mp.name];
  }
  async function loadWeather(force) {
    const pt = wxPoint(); if (!pt) return;
    const key = pt[0].toFixed(2) + ',' + pt[1].toFixed(2);
    if (!force && wx && wx.key === key && Date.now() - wxAt < 30 * 60000) return;
    try {
      const u = `https://api.open-meteo.com/v1/forecast?latitude=${pt[0].toFixed(3)}&longitude=${pt[1].toFixed(3)}&hourly=temperature_2m,precipitation,precipitation_probability,wind_gusts_10m&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&forecast_days=3`;
      const r = await fetch(u); if (!r.ok) throw new Error(String(r.status));
      const j = await r.json();
      wx = { key, place: pt[2], hourly: j.hourly }; wxAt = Date.now(); wxErr = null;
    } catch (e) { wxErr = 'Weather is unavailable right now.'; }
    render();
  }
  function renderWeather() {
    if (!wx) return wxErr ? `<div class="card muted">${esc(wxErr)}</div>` : '';
    const w = C.weatherOutlook(wx.hourly, new Date());
    if (!w) return '';
    return `<div class="card"><div class="row"><b>Weather</b><span class="muted">${esc(wx.place)} · next 24 h</span></div>
      <div class="row" style="margin-top:6px;gap:18px"><span>Low <b>${w.low}°F</b></span><span>High <b>${w.high}°F</b></span><span>Rain <b>${w.rain.toFixed(2)} in</b></span><span>Gusts <b>${w.gust} mph</b></span>${w.frostHours ? `<span class="pill info">frost ${w.frostHours} h</span>` : ''}</div>
      ${w.suggestions.map((sg) => `<div class="row" style="margin-top:8px"><span class="pill ${sg.kind === 'wind' ? 'warn' : 'info'}">${esc(sg.kind)}</span><span style="flex:1">${esc(sg.detail)}</span>${sg.order ? `<button class="btn ghost sm" data-plan="${esc(sg.order)}">Plan park</button>` : ''}</div>`).join('')}
      <div class="muted" style="margin-top:6px;font-size:11px">Forecast: Open-Meteo. Suggestions only; nothing is sent until you confirm an order.</div></div>`;
  }

  // ---------- crew brief ----------
  function crewBrief() {
    const ms = allMowers(); const now = new Date();
    const lines = [`Fleet+ brief — ${now.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${C.fmtTime(now)}`];
    lines.push(`Mowers: ${ms.filter((m) => m.online).length}/${ms.length} online, ${ms.filter((m) => C.statusKind(m) === 'mowing').length} mowing, ${ms.filter((m) => m.errorCode).length} in error.`);
    ms.filter((m) => m.errorCode).forEach((m) => { const mp = m.map && fleet.maps[m.map]; lines.push(`⚠ ${m.name}: ${C.statusText(m)}${mp && m.gps ? ' at ' + (C.placeName(mp, m.gps) || mp.name) : ''}`); });
    const todays = S.orders.filter((o) => o.action === 'park' && !o.cancelled && C.orderWindows(o, now, new Date(now.getTime() + 36 * 3600000)).length);
    todays.forEach((o) => lines.push('⏸ ' + C.orderSummary(o)));
    if (wx) { const w = C.weatherOutlook(wx.hourly, now); if (w) lines.push(`Weather: low ${w.low}°F, high ${w.high}°F, rain ${w.rain.toFixed(2)} in${w.frostHours ? `, frost ${w.frostHours} h` : ''}.`); }
    const due = ms.filter((m) => m.bladeLeftHrs != null && m.bladeLeftHrs <= 15);
    if (due.length) lines.push('Blades due: ' + due.map((m) => `${m.name} (${m.bladeLeftHrs} h)`).join(', '));
    return lines.join('\n');
  }

  // ---------- KML export ----------
  function downloadKml() {
    const x = (t) => String(t).replace(/[<&>]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
    const hist = (S.history || []).filter((e) => e.p && (!S.scopeOwner || String(e.o) === String(S.scopeOwner)));
    const cl = C.clusterStuck(hist, fleet);
    const pm = (name, desc, p, style) => `<Placemark><name>${x(name)}</name><description>${x(desc)}</description><styleUrl>#${style}</styleUrl><Point><coordinates>${p[1]},${p[0]},0</coordinates></Point></Placemark>`;
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Fleet+ stuck spots</name>
<Style id="spot"><IconStyle><color>ff2286e6</color><scale>1.3</scale></IconStyle></Style><Style id="err"><IconStyle><color>ff2b39c0</color><scale>0.8</scale></IconStyle></Style>
<Folder><name>Stuck spots</name>${cl.map((c) => pm(`${c.count}× ${c.where}`, c.pattern, c.center, 'spot')).join('')}</Folder>
<Folder><name>All recorded errors</name>${hist.map((e) => pm(`${e.n}: ${C.ERROR_HINT[e.c] || 'error ' + e.c}`, new Date(e.t).toLocaleString(), e.p, 'err')).join('')}</Folder></Document></kml>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }));
    a.download = `fleetplus-stuck-spots-${new Date().toISOString().slice(0, 10)}.kml`;
    root.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---------- navigation ----------
  const NAV = [
    ['overview', 'Overview', '◉'], ['map', 'Map', '⌖'], ['issues', 'Issues', '⚠'], ['schedule', 'Schedule', '▦'],
    ['orders', 'Orders', '✎'], ['care', 'Maintenance', '🔧'], ['log', 'Log', '☰'], ['settings', 'Settings', '⚙'],
  ];
  const PHONE_TABS = [['overview', 'Now', '◉'], ['orders', 'Orders', '✎'], ['issues', 'Issues', '⚠'], ['map', 'Map', '⌖'], ['more', 'More', '…']];
  function errorCount() { return allMowers().filter((m) => m.errorCode).length; }
  function navItems() { return fleet && fleet.mode === 'dealer' ? [NAV[0], ['customers', 'Customers', '☷'], ...NAV.slice(1)] : NAV; }
  function renderSide() {
    const ec = errorCount();
    const kressBase = fleet && fleet.actor ? `/users/${fleet.actor.id}` : '';
    $('#side').innerHTML = `<div class="brand">Fleet+<small>v${VERSION}</small></div>
      ${navItems().map(([k, label, ic]) => `<button class="nav ${view === k ? 'on' : ''}" data-nav="${k}"><span>${ic}</span>${label}${k === 'issues' && ec ? `<span class="ct">${ec}</span>` : ''}</button>`).join('')}
      <div class="sep">Kress pages</div>
      ${fleet && fleet.mode === 'fleet' ? `<button class="nav" data-kress="${kressBase}/maps"><span>↗</span>Edit maps</button><button class="nav" data-kress="${kressBase}/devices"><span>↗</span>Devices & firmware</button>` : '<button class="nav" data-kress="/home"><span>↗</span>Dealer home</button><button class="nav" data-kress="/users"><span>↗</span>Customers</button>'}
      <button class="nav" data-close="1"><span>✕</span>Back to Kress</button>
      <div class="foot">${fleet ? `${fleet.mode === 'dealer' ? 'Dealer view' : 'Fleet view'} · ${fleet.actor ? esc(fleet.actor.name || '') : ''}<br>Updated ${C.fmtTime(new Date(fleet.loadedAt))}` : ''}
        <label><input type="checkbox" id="autoOpen" ${S.autoOpen ? 'checked' : ''}> Open Fleet+ first</label></div>`;
    $('#tabs').innerHTML = PHONE_TABS.map(([k, label, ic]) => `<button data-nav="${k}" class="${(view === k || (k === 'more' && ['more', 'schedule', 'care', 'log', 'customers', 'settings'].includes(view))) ? 'on' : ''}"><b>${ic}</b>${label}${k === 'issues' && ec ? ` (${ec})` : ''}</button>`).join('');
  }
  const TITLES = { settings: 'Settings', customers: 'Customers', overview: 'Overview', map: 'Map', issues: 'Issues & stuck spots', schedule: 'Schedule', orders: 'Orders', care: 'Maintenance', log: 'Log', more: 'More' };
  function renderTop() {
    const scope = fleet && fleet.mode === 'dealer' ? (() => {
      const owners = [...new Set(fleet.mowers.map((m) => m.owner))];
      return `<select id="scope" style="max-width:220px"><option value="">All customers (${fleet.mowers.length})</option>${owners.map((id) => `<option value="${esc(id)}" ${String(id) === String(S.scopeOwner) ? 'selected' : ''}>${esc(ownerName(id))}</option>`).join('')}</select>`;
    })() : '';
    const bar = !isPhone() && fleet ? `<input id="cmdbar" placeholder="Tell the fleet… (press /)" style="flex:1;max-width:620px">` : '';
    $('#top').innerHTML = `<h1 style="flex:${bar ? '0 0 auto' : '1'};min-width:120px">${TITLES[view] || ''}</h1>${bar}<span style="flex:1"></span>${scope}<button class="btn ghost sm" id="refresh">${loading ? 'Loading…' : 'Refresh'}</button>${isPhone() ? '<button class="btn ghost sm" id="closeApp">Kress</button>' : ''}`;
  }

  function banners() {
    let h = '';
    if (banner) h += `<div class="banner ${banner.cls}">${esc(banner.text)} <a href="#" id="dismiss" style="float:right">✕</a></div>`;
    if (loadError) h += `<div class="banner bad">${esc(loadError)}</div>`;
    Object.entries(S.maps || {}).filter(([, v]) => v.conflict).forEach(([k, v]) => {
      h += `<div class="banner bad"><b>${esc(v.mapName)}</b>: ${esc(v.conflict)}<div class="row" style="margin-top:8px"><button class="btn danger sm" data-force="${esc(k)}">Overwrite with Fleet+ version</button><button class="btn ghost sm" data-forget="${esc(k)}">Keep the Kress version</button></div></div>`;
    });
    return h;
  }

  // ---------- Overview ----------
  function renderOverview() {
    const ms = allMowers();
    const by = (k) => ms.filter((m) => C.statusKind(m) === k).length;
    const bladesDue = ms.filter((m) => m.bladeLeftHrs != null && m.bladeLeftHrs <= 15).length;
    let h = `<div class="kpis">
      <div class="kpi">Mowers online<b>${ms.filter((m) => m.online).length}<span class="muted" style="font-size:15px"> / ${ms.length}</span></b></div>
      <div class="kpi">Mowing now<b>${by('mowing')}</b></div>
      <div class="kpi click" data-nav="issues">Errors now<b style="color:${by('error') ? '#c0392b' : 'inherit'}">${by('error')}</b></div>
      <div class="kpi click" data-nav="orders">Parked by orders<b>${ms.filter((m) => parkedBy(m)).length}</b></div>
      <div class="kpi click" data-nav="care">Blades due (≤15 h)<b>${bladesDue}</b></div></div>`;
    if (feat('weather')) h += renderWeather();
    h += `<div class="row" style="margin:-4px 0 12px"><button class="btn ghost sm" id="brief">Copy crew brief</button><span class="muted">Status, errors, today’s orders, weather and blades due, ready to text the crew.</span></div>`;
    const ap = activeParks(); const upcoming = S.orders.filter((o) => C.orderStatus(o) === 'upcoming');
    if (ap.length || upcoming.length) h += `<div class="card"><b>Orders</b>${[...ap, ...upcoming].slice(0, 4).map((o) => `<div class="muted" style="margin-top:4px"><span class="pill ${C.orderStatus(o) === 'active' ? 'warn' : 'info'}">${C.orderStatus(o)}</span> ${esc(C.orderSummary(o))}</div>`).join('')}</div>`;
    const maps = mapsInScope();
    const shown = S.problemsOnly ? ms.filter((m) => problems(m).length) : ms;
    h += `<div class="row" style="margin-bottom:10px"><label class="row muted"><input type="checkbox" id="problemsOnly" ${S.problemsOnly ? 'checked' : ''}> Problems only</label><span class="muted">(errors, silent, low battery, blades due, parked)</span></div>`;
    const groups = maps.map((mp) => ({ title: mp.name, sub: (fleet.mode === 'dealer' ? ownerName(mp.uid) + ' · ' : '') + mp.locationName, mowers: shown.filter((m) => m.map === mp.key), key: mp.key }));
    const loose = shown.filter((m) => !m.map);
    if (loose.length) groups.push({ title: 'No active map', sub: '', mowers: loose });
    h += `<div class="grid2">${groups.filter((g) => g.mowers.length).map((g) => `<div class="card"><div class="row"><b style="font-size:15px">${esc(g.title)}</b><span class="muted">${esc(g.sub)}</span>${g.key ? `<button class="btn ghost sm" style="margin-left:auto" data-showmap="${esc(g.key)}">Map</button>` : ''}</div>
      ${g.mowers.sort((a, b) => (b.errorCode ? 1 : 0) - (a.errorCode ? 1 : 0) || String(a.name).localeCompare(b.name)).map(mowerRow).join('')}</div>`).join('')}</div>`;
    if (S.problemsOnly && !groups.some((g) => g.mowers.length)) h += '<div class="card muted">No problems right now. 🎉</div>';
    if (!ms.length && fleet) h += '<div class="muted">No mowers.</div>';
    return h;
  }
  /** Warning chips, Club Kit style: what needs attention on this mower. */
  function problems(m) {
    const out = [];
    if (m.errorCode) out.push(['r', '⚠ ' + (C.ERROR_HINT[m.errorCode] || 'error ' + m.errorCode)]);
    const silent = !m.online && m.lastSeen ? Math.floor((Date.now() - new Date(m.lastSeen)) / DAY) : 0;
    if (silent >= 2) out.push(['g', `📴 ${silent} d silent`]);
    if (m.online && m.battery != null && m.battery < 20 && !m.charging) out.push(['r', `🔋 ${m.battery}%`]);
    if (m.bladeLeftHrs != null && m.bladeLeftHrs <= 15) out.push([m.bladeLeftHrs <= 5 ? 'r' : '', `🪒 ${m.bladeLeftHrs} h blade`]);
    if (parkedBy(m)) out.push(['', '⏸ parked']);
    return out;
  }
  function chips(m) {
    if (!feat('chips')) return '';
    const n = ((S.notes || {})[m.uuid] || []).length;
    const list = problems(m).filter(([, t]) => !t.startsWith('⚠')); // the error already shows as the status
    if (n) list.push(['g', `📝 ${n}`]);
    return list.map(([c, t]) => `<span class="chipx ${c}">${esc(t)}</span>`).join('');
  }
  function mowerRow(m) {
    const k = C.statusKind(m); const p = parkedBy(m); const rem = todayRemaining(m);
    return `<div class="mrow" data-mower="${esc(m.uuid)}"><span class="dot k-${k}"></span>
      <div><b>${esc(m.name)}</b><div class="muted">${esc(m.model)}</div><div>${chips(m)}</div></div>
      <div><span class="${m.errorCode ? 'pill bad' : ''}">${esc(C.statusText(m))}</span>${p ? ` <span class="pill warn">parked</span>` : ''}<div class="muted">${ago(m.lastSeen)}</div></div>
      <div class="hide-p">${battBar(m)}<div class="muted">${m.battery != null ? m.battery + '%' : ''}</div></div>
      <div class="muted hide-p">${rem ? 'Today: ' + esc(rem) : 'Nothing left today'}</div></div>`;
  }

  // ---------- Mower drawer ----------
  function renderDrawer() {
    const m = drawer && mowerByUuid(drawer);
    if (!m) return '';
    const map = m.map && fleet.maps[m.map];
    const hist = (S.history || []).filter((e) => e.u === m.uuid).slice(-12).reverse();
    const link = kressLink(m);
    const slots = m.slots.filter((s) => s.enabled);
    return `<div class="drawer"><div class="row"><span class="dot k-${C.statusKind(m)}"></span><b style="font-size:18px">${esc(m.name)}</b><button class="btn ghost sm" style="margin-left:auto" id="closeDrawer">Close</button></div>
      <div class="muted">${esc(m.model)} · ${esc(m.serial)}${map ? ' · ' + esc(map.name) : ''}</div>
      <div style="margin:10px 0"><span class="pill ${m.errorCode ? 'bad' : m.online ? 'ok' : ''}">${esc(C.statusText(m))}</span> <span class="muted">reported ${ago(m.lastSeen)}${m.gps && map ? ' · ' + esc(C.placeName(map, m.gps) || '') : ''}</span></div>
      <div class="kv"><div>Battery<b>${m.battery != null ? m.battery + '%' : '—'}</b>${m.charging ? 'charging' : ''}</div><div>Blade left<b>${m.bladeLeftHrs != null ? m.bladeLeftHrs + ' h' : '—'}</b>${m.bladePctLeft != null ? m.bladePctLeft + '% of ' + m.bladeLifeHrs + ' h' : ''}</div>
        <div>Work hours<b>${m.workHrs != null ? m.workHrs.toLocaleString() : '—'}</b></div><div>Charge cycles<b>${m.cycles != null ? m.cycles : '—'}</b></div>
        <div>Distance<b>${m.distanceKm != null ? m.distanceKm.toLocaleString() + ' km' : '—'}</b></div><div>Firmware<b style="font-size:12px">${esc(m.fw || '—')}</b></div></div>
      ${map ? `<div style="margin:6px 0">${svgMap(map, { width: 420, labels: false, clusters: C.clusterStuck((S.history || []).filter((e) => e.u === m.uuid), fleet), only: m.uuid })}</div>` : ''}
      <h2>Schedule</h2>${slots.length ? `<ul>${slots.map((s) => `<li>${C.DAYNAMES[s.day]} ${C.minToClock(s.startMin)}–${C.minToClock(s.startMin + s.durMin)}${s.zones.length ? ' · ' + esc(s.zones.map((z) => zname(m, z)).join(', ')) : ''}</li>`).join('')}</ul>` : '<div class="muted">No schedule.</div>'}
      <h2>📝 Notes</h2>${((S.notes || {})[m.uuid] || []).slice().sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || new Date(b.at) - new Date(a.at)).map((n) => `<div class="note"><span>${n.pin ? '📌 ' : ''}${esc(n.text)}<br><small class="muted">${esc(new Date(n.at).toLocaleDateString())}${n.by ? ' · ' + esc(n.by) : ''}</small></span><button data-pinnote="${esc(n.id)}" title="Pin to top">📌</button><button data-delnote="${esc(n.id)}" title="Delete">✕</button></div>`).join('') || '<div class="muted">No notes. Blade guard, wheel wear, where it likes to get stuck…</div>'}
      <div class="row" style="margin-top:6px"><input id="noteText" placeholder="Add a note" style="flex:1"><button class="btn ghost sm" data-addnote="${esc(m.uuid)}">Add</button></div>
      <h2>Error history (Fleet+)</h2>${hist.length ? `<ul>${hist.map((e) => `<li>${esc(new Date(e.t).toLocaleString())} — ${esc(C.ERROR_HINT[e.c] || 'error ' + e.c)}${e.p && map ? ' at ' + esc(C.placeName(map, e.p) || '') : ''}</li>`).join('')}</ul>` : '<div class="muted">None recorded yet.</div>'}
      <div class="row" style="margin-top:14px"><button class="btn" data-orderfor="${esc(m.name)}">Park this mower…</button>${m.map ? `<button class="btn ghost" data-showmap="${esc(m.map)}">Show on map</button>` : ''}${link ? `<a class="btn ghost" style="text-decoration:none" href="${esc(link)}">Open in Kress</a>` : ''}</div></div>`;
  }

  // ---------- Map ----------
  function project(maps, pad = 12, width = 800, extra = []) {
    const pts = extra.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [Number(p[0]), Number(p[1])]);
    maps.forEach((mp) => [...mp.boundaries, ...mp.exclusions].forEach((b) => b.rings.forEach((r) => r.outer.forEach((p) => pts.push(p)))));
    if (!pts.length) return null;
    let minLat = Infinity; let maxLat = -Infinity; let minLng = Infinity; let maxLng = -Infinity;
    pts.forEach(([la, ln]) => { if (la < minLat) minLat = la; if (la > maxLat) maxLat = la; if (ln < minLng) minLng = ln; if (ln > maxLng) maxLng = ln; });
    const kx = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
    const w = (maxLng - minLng) * kx || 1e-6; const hgt = (maxLat - minLat) || 1e-6;
    const scale = (width - pad * 2) / Math.max(w, hgt * 0.75);
    const H = hgt * scale + pad * 2; const W = width;
    const xo = (W - w * scale) / 2;
    const f = (p) => [xo + (p[1] - minLng) * kx * scale, pad + (maxLat - p[0]) * scale];
    const mPerUnit = (distPx) => distPx / scale / (Math.PI / 180) * 6371000 / 1; // not exact; used only for label sizing
    return { f, W, H, scale, mPerUnit };
  }
  function pathOf(ring, f) {
    const step = ring.length > 600 ? Math.ceil(ring.length / 600) : 1;
    let d = ''; for (let i = 0; i < ring.length; i += step) { const [x, y] = f(ring[i]); d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); }
    return d + 'Z';
  }
  function svgMap(mp, opts = {}) {
    const extra = [...(opts.clusters || []).map((c) => c.center), ...fleet.mowers.filter((m) => m.map === mp.key && m.gps).map((m) => m.gps)];
    const pr = project([mp], (opts.width || 800) <= 500 ? 40 : 44, opts.width || 800, extra); if (!pr) return '<div class="muted" style="padding:20px">No map outline.</div>';
    const { f, W, H } = pr; const s = Math.max(W, H) / ((opts.width || 800) <= 500 ? 380 : 800);
    let g = '';
    mp.boundaries.forEach((b) => b.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}${r.holes.map((hh) => pathOf(hh, f)).join('')}" fill="#bfe3c7" stroke="#2f8a46" stroke-width="${1.2 * s}" fill-rule="evenodd"/>`; }));
    mp.zones.forEach((z) => z.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}" fill="none" stroke="#2f8a46" stroke-dasharray="${4 * s} ${3 * s}" stroke-width="${0.8 * s}"><title>${esc(z.name)}</title></path>`; }));
    mp.exclusions.forEach((x) => x.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}" fill="#f2b8b2" stroke="#c0392b" stroke-width="${0.8 * s}"><title>No-go: ${esc(x.name || x.id)}</title></path>`; }));
    if (opts.labels !== false) mp.zones.forEach((z) => { const r = z.rings[0]; if (!r || !r.outer.length) return; let la = 0; let ln = 0; r.outer.forEach((p) => { la += p[0]; ln += p[1]; }); const [x, y] = f([la / r.outer.length, ln / r.outer.length]); g += `<text x="${x}" y="${y}" font-size="${12 * s}" text-anchor="middle" fill="#1f4d2b" opacity=".85">${esc(z.name)}</text>`; });
    mp.stations.forEach((st) => { const [x, y] = f(st.pos); g += `<rect x="${x - 7 * s}" y="${y - 7 * s}" width="${14 * s}" height="${14 * s}" rx="${3 * s}" fill="#1b1f1b"><title>Base station</title></rect><text x="${x}" y="${y + 4 * s}" font-size="${11 * s}" text-anchor="middle" fill="#ffd34d">⚡</text>`; });
    (opts.clusters || []).forEach((c, i) => { const [x, y] = f(c.center); const r = (8 + Math.sqrt(c.count) * 5) * s; const hl = clusterFocus === i; g += `<circle cx="${x}" cy="${y}" r="${r}" fill="rgba(230,126,34,${hl ? 0.75 : 0.45})" stroke="${hl ? '#1b1f1b' : '#d35400'}" stroke-width="${(hl ? 2.5 : 1.5) * s}" data-cluster="${c.idx}" style="cursor:pointer"><title>${esc(c.pattern)}</title></circle><text x="${x}" y="${y + 4 * s}" font-size="${11 * s}" text-anchor="middle" fill="#fff" font-weight="700" pointer-events="none">${c.count}</text>`; });
    const colors = { mowing: '#2f8a46', home: '#3b7dd8', returning: '#7a5cc7', error: '#c0392b', offline: '#9aa39a' };
    fleet.mowers.filter((m) => m.map === mp.key && m.gps && (!opts.only || m.uuid === opts.only)).forEach((m) => { const [x, y] = f(m.gps); g += `<g data-mower="${esc(m.uuid)}" style="cursor:pointer"><circle cx="${x}" cy="${y}" r="${7 * s}" fill="${colors[C.statusKind(m)]}" stroke="#fff" stroke-width="${2 * s}"><title>${esc(m.name)} — ${esc(C.statusText(m))}</title></circle><text x="${x + 10 * s}" y="${y + 4 * s}" font-size="${12 * s}" font-weight="700" fill="#1b1f1b" stroke="#fff" stroke-width="${3 * s}" paint-order="stroke">${esc(m.name)}</text></g>`; });
    return `<div class="svgwrap"><svg viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" xmlns="http://www.w3.org/2000/svg">${g}</svg></div>`;
  }
  function renderMap() {
    const maps = mapsInScope();
    if (!maps.length) return '<div class="muted">No active maps.</div>';
    const clusters = C.clusterStuck(S.history, fleet).map((c, i) => Object.assign(c, { idx: i }));
    const legend = '<div class="legend"><span><i class="dot k-mowing"></i>mowing</span><span><i class="dot k-home"></i>home / charging</span><span><i class="dot k-error"></i>error</span><span><i class="dot k-offline"></i>offline</span><span><i class="dot" style="background:#e67e22"></i>stuck spot (count)</span><span><i class="dot" style="background:#f2b8b2"></i>no-go</span></div>';
    let h = `<div class="chips"><button class="chip ${!mapFocus ? 'on' : ''}" data-mapfocus="">All maps (${maps.length})</button>${maps.map((m) => `<button class="chip ${mapFocus === m.key ? 'on' : ''}" data-mapfocus="${esc(m.key)}">${esc(m.name)}</button>`).join('')}</div>${legend}`;
    if (mapFocus && fleet.maps[mapFocus]) {
      const mp = fleet.maps[mapFocus];
      const cl = clusters.filter((c) => c.map === mp.key);
      h += `<div class="card"><div class="row"><b>${esc(mp.name)}</b><span class="muted">${esc((fleet.mode === 'dealer' ? ownerName(mp.uid) + ' · ' : '') + mp.locationName)} · ${fleet.mowers.filter((m) => m.map === mp.key).length} mowers · ${mp.zones.length} zones</span></div><div style="margin-top:10px">${svgMap(mp, { clusters: cl, width: 1000 })}</div>
        ${cl.length ? `<h2>Stuck spots here</h2><ul>${cl.map((c) => `<li><a href="#" data-cluster="${c.idx}">${esc(c.pattern)}</a> <span class="muted">last ${ago(c.last)}</span></li>`).join('')}</ul>` : ''}</div>`;
    } else {
      h += `<div class="tiles">${maps.map((mp) => `<div class="card" style="margin:0"><div class="row"><b>${esc(mp.name)}</b><span class="muted">${esc(fleet.mode === 'dealer' ? ownerName(mp.uid) : mp.locationName)}</span><button class="btn ghost sm" style="margin-left:auto" data-mapfocus="${esc(mp.key)}">Open</button></div>
        <div style="margin-top:8px">${svgMap(mp, { clusters: clusters.filter((c) => c.map === mp.key), width: 500, labels: false })}</div>
        <div class="muted" style="margin-top:6px">${fleet.mowers.filter((m) => m.map === mp.key).map((m) => `<span class="dot k-${C.statusKind(m)}"></span> ${esc(m.name)}`).join(' &nbsp; ')}</div></div>`).join('')}</div>`;
    }
    return h;
  }

  // ---------- Issues ----------
  function renderIssues() {
    const ms = allMowers();
    const now = ms.filter((m) => m.errorCode);
    const inScope = (e) => !S.scopeOwner || String(e.o) === String(S.scopeOwner);
    const hist = (S.history || []).filter(inScope);
    const clusters = C.clusterStuck(hist, fleet, { stuckOnly: !issuesAll }).map((c, i) => Object.assign(c, { idx: i }));
    const first = hist.length ? new Date(hist[0].rec || hist[0].t) : null;
    let h = `<h2 style="margin-top:0">Right now</h2>`;
    h += now.length ? `<div class="card" style="padding:4px 14px">${now.map(mowerRow).join('')}</div>` : '<div class="card muted">No mowers in error.</div>';
    const quiet = ms.filter((m) => !m.online && m.lastSeen && Date.now() - new Date(m.lastSeen) > 2 * DAY);
    if (quiet.length) h += `<details class="card"><summary><b>Not reporting for 2+ days (${quiet.length})</b> <span class="muted">offline, out of signal, or stored for winter</span></summary><div style="margin-top:8px">${quiet.sort((a, b) => new Date(a.lastSeen) - new Date(b.lastSeen)).map(mowerRow).join('')}</div></details>`;
    h += `<div class="row"><h2 style="flex:1">Stuck spots</h2><button class="btn ghost sm" id="kml">Download KML</button><label class="muted"><input type="checkbox" id="issuesAll" ${issuesAll ? 'checked' : ''}> include all errors (rain, battery…)</label></div>`;
    h += `<div class="muted" style="margin-bottom:8px">Fleet+ records each error with where it happened${first ? `, since ${first.toLocaleDateString()}` : ''} · ${hist.length} events. Errors within ~6 m on the same map are grouped. Patterns get clearer over the season.</div>`;
    if (!clusters.length) h += '<div class="card muted">No stuck spots yet.</div>';
    else h += `<div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>#</th><th>Pattern</th><th>Where</th><th>Mowers</th><th>Last</th><th></th></tr></thead><tbody>${clusters.slice(0, 40).map((c, i) => `<tr><td data-l="#">${i + 1}</td><td data-l="Pattern"><b>${esc(c.pattern)}</b></td><td data-l="Where">${esc(c.where)}${c.mapName ? `<div class="muted">${esc(c.mapName)}</div>` : ''}</td><td data-l="Mowers">${c.mowers.map(([n, k]) => `${esc(n)} ×${k}`).join(', ')}</td><td data-l="Last">${ago(c.last)}</td><td>${c.map && fleet.maps[c.map] ? `<button class="btn ghost sm" data-gocluster="${c.idx}">Map</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
    const recent = hist.slice(-25).reverse();
    if (recent.length) h += `<h2>Recent errors</h2><div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>When</th><th>Mower</th><th>Error</th><th>Where</th></tr></thead><tbody>${recent.map((e) => { const mp = e.m && fleet.maps[e.m]; return `<tr><td data-l="When">${esc(new Date(e.t).toLocaleString())}</td><td data-l="Mower">${esc(e.n)}</td><td data-l="Error">${esc(C.ERROR_HINT[e.c] || 'error ' + e.c)}</td><td data-l="Where">${esc((mp && e.p && C.placeName(mp, e.p)) || '—')}${mp ? ` <span class="muted">${esc(mp.name)}</span>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
    return h;
  }

  // ---------- Schedule ----------
  function renderSchedule() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
    const parks = S.orders.filter((o) => o.action === 'park' && !o.cancelled);
    const groups = mapsInScope().map((mp) => ({ mp, mowers: allMowers().filter((m) => m.map === mp.key) })).filter((g) => g.mowers.length);
    const loose = allMowers().filter((m) => !m.map && m.slots.length);
    if (loose.length) groups.push({ mp: { name: 'Read from mower (no active map)' }, mowers: loose });
    const cellFor = (m, d) => {
      const d2 = new Date(d.getTime() + DAY); let inner = '';
      m.slots.filter((s) => s.enabled).forEach((s) => C.occurrences(s, d, d2).forEach((o) => {
        const a = Math.max(0, (o.a - d) / DAY) * 100; const b = Math.min(1, (o.b - d) / DAY) * 100;
        inner += `<div class="s" style="left:${a}%;width:${b - a}%" title="${C.fmtTime(o.a)}–${C.fmtTime(o.b)}${s.zones.length ? ' · ' + esc(s.zones.map((z) => zname(m, z)).join(', ')) : ''}"></div>`;
      }));
      parks.filter((o) => touches(o, m)).forEach((o) => C.orderWindows(o, d, d2).forEach(({ s, e }) => {
        const a = Math.max(0, (s - d) / DAY) * 100; const b = Math.min(1, (e - d) / DAY) * 100;
        inner += `<div class="p" style="left:${a}%;width:${b - a}%" title="${esc(C.orderSummary(o))}"></div>`;
      }));
      if (d.getTime() === today.getTime()) inner += `<div class="now" style="left:${((Date.now() - d) / DAY) * 100}%"></div>`;
      return inner;
    };
    if (isPhone()) {
      const d = days[schedDay];
      let h = `<div class="chips">${days.map((x, i) => `<button class="chip ${i === schedDay ? 'on' : ''}" data-schedday="${i}">${i === 0 ? 'Today' : C.DAYNAMES[x.getDay()] + ' ' + x.getDate()}</button>`).join('')}</div>`;
      h += '<div class="legend"><span><i class="dot" style="background:#7cc48f"></i>mowing slot</span><span><i class="dot" style="background:#e08a80"></i>parked by order</span></div>';
      groups.forEach((g) => { h += `<h2>${esc(g.mp.name)}</h2><div class="card">${g.mowers.map((m) => `<div style="margin-bottom:10px"><div class="row"><b>${esc(m.name)}</b><span class="muted">${esc(m.model)}</span></div><div class="sched" style="grid-template-columns:1fr"><div class="c">${cellFor(m, d)}</div></div><div class="muted" style="font-size:11px;display:flex;justify-content:space-between"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span></div></div>`).join('')}</div>`; });
      return h;
    }
    let h = '<div class="legend"><span><i class="dot" style="background:#7cc48f"></i>mowing slot</span><span><i class="dot" style="background:#e08a80"></i>parked by a Fleet+ order</span><span><i class="dot" style="background:#c0392b"></i>now</span><span class="muted">Each day runs midnight → midnight; hover a bar for times and zones.</span></div>';
    h += `<div class="card" style="padding:8px 12px"><div class="sched"><div class="h">Mower</div>${days.map((d, i) => `<div class="h">${i === 0 ? 'Today' : C.DAYNAMES[d.getDay()]} ${d.getMonth() + 1}/${d.getDate()}</div>`).join('')}`;
    groups.forEach((g) => {
      h += `<div class="mh">${esc(g.mp.name)}${g.mp.uid && fleet.mode === 'dealer' ? ` <span class="muted">${esc(ownerName(g.mp.uid))}</span>` : ''}</div>`;
      g.mowers.forEach((m) => { h += `<div class="n" data-mower="${esc(m.uuid)}" style="cursor:pointer"><span class="dot k-${C.statusKind(m)}"></span> ${esc(m.name)}</div>${days.map((d) => `<div class="c">${cellFor(m, d)}</div>`).join('')}`; });
    });
    h += '</div></div>';
    if (!groups.length) h += '<div class="muted">No schedules.</div>';
    return h;
  }

  // ---------- Maintenance ----------
  function renderCare() {
    const ms = allMowers().slice().sort((a, b) => (a.bladePctLeft == null) - (b.bladePctLeft == null) || (a.bladePctLeft || 0) - (b.bladePctLeft || 0));
    return `<div class="muted" style="margin-bottom:10px">Sorted by blade life left. Blade life comes from each model's spec (e.g. 135 h). Reset blade counters in Kress after changing blades.</div>
      <div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>Mower</th><th>Map</th><th>Blade left</th><th></th><th>Blade hrs</th><th>Charge cycles</th><th>Work hrs</th><th>Distance</th><th>Firmware</th><th>Last seen</th></tr></thead><tbody>
      ${ms.map((m) => `<tr class="click" data-mower="${esc(m.uuid)}"><td data-l="Mower"><span class="dot k-${C.statusKind(m)}"></span> <b>${esc(m.name)}</b> <span class="muted">${esc(m.model)}</span></td><td data-l="Map">${esc(m.map && fleet.maps[m.map] ? fleet.maps[m.map].name : '—')}</td>
        <td data-l="Blade left"><b style="color:${m.bladePctLeft != null && m.bladePctLeft < 10 ? '#c0392b' : 'inherit'}">${m.bladeLeftHrs != null ? m.bladeLeftHrs + ' h' : '—'}</b> <span class="muted">${m.bladePctLeft != null ? m.bladePctLeft + '%' : ''}</span></td><td data-l="">${bladeBar(m)}</td>
        <td data-l="Blade hrs">${m.bladeHrs != null ? m.bladeHrs : '—'}</td><td data-l="Charge cycles">${m.cycles != null ? m.cycles : '—'}</td><td data-l="Work hrs">${m.workHrs != null ? m.workHrs.toLocaleString() : '—'}</td>
        <td data-l="Distance">${m.distanceKm != null ? m.distanceKm.toLocaleString() + ' km' : '—'}</td><td data-l="Firmware" class="muted">${esc(m.fw || '—')}</td><td data-l="Last seen">${ago(m.lastSeen)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  // ---------- Orders ----------
  const EXAMPLES = ['Park all mowers 3-6am tonight for irrigation', 'Skip mowing tomorrow for aerification', 'Hold mowers Saturday 7am-2pm for the member-guest', 'Park zone 3 Friday for topdressing', 'Resume all mowers'];
  function ctx() {
    const ms = allMowers(); const zmap = {};
    ms.forEach((m) => (m.zones || []).forEach((z) => { if (z.name) (zmap[z.name] = zmap[z.name] || new Set()).add(z.id); }));
    return { names: [...new Set(ms.map((m) => m.name))], models: [...new Set(ms.map((m) => m.model))], owners: fleet ? fleet.owners : [], zones: Object.entries(zmap).map(([name, ids]) => ({ name, ids: [...ids] })) };
  }
  function renderOrders() {
    if (confirmState) return renderConfirm();
    const live = S.orders.filter((o) => ['active', 'upcoming'].includes(C.orderStatus(o))).sort((a, b) => new Date(a.start) - new Date(b.start));
    let h = `<div class="card"><b>Tell the fleet what to do</b><div class="muted">Plain English: what, when, and why.</div>
      <textarea id="cmd" placeholder="e.g. Park mowers 3-6am tonight for irrigation">${esc(draft ? draft.raw : '')}</textarea>
      ${(S.templates || []).length ? `<div class="muted" style="margin-top:6px">Your quick orders</div><div class="chips">${S.templates.map((e, i) => `<span class="chip" style="display:inline-flex;gap:6px"><span data-ex="${esc(e)}">★ ${esc(e)}</span><span data-untpl="${i}" title="Remove" style="opacity:.6">✕</span></span>`).join('')}</div>` : ''}
      <div class="chips">${EXAMPLES.filter((e) => !(S.templates || []).includes(e)).map((e) => `<button class="chip" data-ex="${esc(e)}">${esc(e)}</button>`).join('')}</div>
      <div class="muted" style="margin-bottom:8px">Repeats work too: “every Tuesday 5-7am for hand watering”, “weekdays 6-8am until 12/18”.</div>
      <button class="btn" id="parse">Plan it</button></div>`;
    if (draft) h += renderDraft(draft);
    h += `<h2>Active & upcoming</h2>${live.length ? live.map(orderCard).join('') : '<div class="muted">No orders.</div>'}`;
    return h;
  }
  function renderDraft(o) {
    const plan = C.planOrder(o, allMowers()); const s = new Date(o.start); const e = new Date(o.end); const t = o.targets;
    const who = t.all ? 'All mowers' : [...t.names, ...t.models].join(', ');
    const zoneTxt = t.zoneNames && t.zoneNames.length ? t.zoneNames.join(', ') : t.zones.length ? 'zone ' + t.zones.join(', ') : '';
    let h = `<div class="card" id="draftCard" style="border-color:#1f4d2b"><div class="row"><span class="pill ${o.action === 'park' ? 'warn' : 'ok'}">${o.action === 'park' ? 'PARK' : 'RESUME'}</span><b>${esc(who)}${zoneTxt ? ' · ' + esc(zoneTxt) : ''}</b></div>
      <div style="margin:6px 0">${esc(o.repeat ? 'Repeats ' + C.repeatText(o.repeat) + ' · next: ' + C.fmtWindow(s, e) : C.fmtWindow(s, e))}</div><div class="muted">Why: ${esc(o.reason || '— (add “for …” so the crew knows)')}</div>
      ${o.notes.length ? `<ul>${o.notes.map((n) => `<li class="muted">${esc(n)}</li>`).join('')}</ul>` : ''}
      ${!o.understood ? '<div class="banner warn" style="margin-top:8px">I didn’t find a day, time or reason. Check the window.</div>' : ''}`;
    if (o.action === 'park') {
      h += o.repeat ? '<h2>What this blocks (next 7 days)</h2>' : `<div class="row" style="margin-top:8px"><label style="flex:1;min-width:150px"><span class="muted">Start</span><br><input type="datetime-local" id="ds" value="${toLocalInput(s)}" style="width:100%"></label><label style="flex:1;min-width:150px"><span class="muted">End</span><br><input type="datetime-local" id="de" value="${toLocalInput(e)}" style="width:100%"></label></div><h2>What this blocks</h2>`;
      if (!plan.mowers) h += '<div class="muted">No mowers match. Check names or the customer filter.</div>';
      else {
        h += `<div class="muted">${plan.mowers} mower(s) · ${plan.affected} have runs in this window · ${Math.round(plan.minutesBlocked / 6) / 10} mower-hours blocked</div><ul>`;
        plan.rows.forEach((r) => { h += r.conflicts.length ? `<li><b>${esc(r.mower.name)}</b> <span class="muted">(${esc(r.mower.model)})</span>: ${r.conflicts.map((c) => `${esc(C.fmtSlot(c.slot))} (${c.overlapMin} min)`).join('; ')}</li>` : `<li>${esc(r.mower.name)} <span class="muted">— nothing scheduled then</span></li>`; });
        h += '</ul>';
      }
      const tooLong = e - s > C.LOOKAHEAD_DAYS * DAY;
      const off = plan.rows.map((r) => r.mower).filter((m) => C.tzGap(m, s));
      if (off.length) h += `<div class="banner warn" style="margin-top:8px">🕒 ${esc(off.map((m) => m.name).join(', '))} run${off.length === 1 ? 's' : ''} on ${esc(off[0].tz)} time, ${Math.abs(C.tzGap(off[0], s) / 60)} h ${C.tzGap(off[0], s) > 0 ? 'ahead of' : 'behind'} this computer. Times here are this computer’s, so Fleet+ won’t send this order to ${off.length === 1 ? 'that mower' : 'those mowers'}. Send it from a computer on the course’s time zone.</div>`;
      if (canApply()) h += tooLong ? `<div class="banner warn" style="margin-top:8px">Windows longer than ${C.LOOKAHEAD_DAYS} days can’t be sent automatically (schedules repeat weekly). Pause the map in Kress instead.</div>` : `<label class="row" style="margin-top:10px"><input type="checkbox" id="apply" ${o.apply !== false ? 'checked' : ''}> Send to mowers (edits the map schedule, puts it back when the window ends)</label>`;
      else h += '<div class="muted" style="margin-top:8px">Dealer view: plan only. Sign in with the course’s Fleet login to send orders.</div>';
    }
    h += `<div class="row" style="margin-top:12px"><button class="btn" id="save" ${busy ? 'disabled' : ''}>${o.action === 'resume' ? 'Resume' : 'Save order'}</button><button class="btn ghost" id="copy">Copy for crew</button><button class="btn ghost" id="savetpl" title="Keep this wording as a one-tap quick order">★ Quick order</button><button class="btn ghost" id="discard">Discard</button></div></div>`;
    return h;
  }
  function renderConfirm() {
    const cs = confirmState;
    let h = `<div class="card" style="border-color:#a3261b;max-width:760px"><b style="font-size:16px">${esc(cs.title)}</b><div class="muted" style="margin:4px 0 12px">${esc(cs.subtitle)}</div>`;
    const changes = cs.preview.filter((r) => r.kind === 'apply' || r.kind === 'restore');
    if (!changes.length) h += '<div class="muted">No schedule changes needed right now.</div>';
    changes.forEach((r) => { h += `<div style="margin-bottom:10px"><b>${esc(r.mapName)}</b> <span class="pill ${r.kind === 'apply' ? 'warn' : 'ok'}">${r.kind === 'apply' ? 'edit' : 'restore'}</span><div class="diff">${esc(C.describeChange(r.before, r.after, fleet).join('\n') || '(slot order only)')}</div></div>`; });
    cs.preview.filter((r) => r.kind === 'conflict' || r.kind === 'error').forEach((r) => { h += `<div class="banner bad">${esc(r.mapName)}: ${esc(r.note)}</div>`; });
    if (cs.later) h += `<div class="banner info">${esc(cs.later)}</div>`;
    return h + `<div class="row"><button class="btn" id="confirm" ${busy ? 'disabled' : ''}>${busy ? 'Sending…' : esc(cs.okLabel)}</button><button class="btn ghost" id="back" ${busy ? 'disabled' : ''}>Back</button></div></div>`;
  }
  function orderCard(o) {
    const st = C.orderStatus(o); const cls = { active: 'warn', upcoming: 'info', done: '', cancelled: 'bad' }[st];
    const plan = fleet ? C.planOrder(o, fleet.mowers) : { affected: 0, mowers: 0 };
    const sent = o.apply && Object.values(S.maps || {}).some((m) => (m.orderIds || []).includes(o.id));
    const tag = o.apply ? (sent ? '<span class="pill ok">sent to mowers</span>' : st === 'done' || st === 'cancelled' ? '' : '<span class="pill info">will send</span>') : '<span class="pill">plan only</span>';
    return `<div class="card"><div class="row"><span class="pill ${cls}">${st}</span>${tag}</div><div style="margin:6px 0">${esc(C.orderSummary(o))}</div>
      <div class="muted">“${esc(o.raw)}” · ${esc(o.author || '')} · ${plan.affected}/${plan.mowers} mowers have runs in window</div>
      ${st === 'active' || st === 'upcoming' ? `<div class="row" style="margin-top:8px"><button class="btn danger sm" data-cancel="${esc(o.id)}">Cancel${o.apply ? ' & restore' : ''}</button><button class="btn ghost sm" data-copy="${esc(o.id)}">Copy</button></div>` : ''}</div>`;
  }

  // ---------- Log / More ----------
  function renderLog() {
    let h = `<div class="row" style="margin-bottom:10px"><button class="btn ghost sm" id="export">Copy orders as text</button><button class="btn ghost sm" data-tool="backup">💾 Back up / restore</button></div>`;
    const evs = S.events || [];
    if (evs.length) h += `<h2>Schedule changes</h2><div class="card">${evs.slice(0, 40).map((e) => `<div class="muted">${esc(new Date(e.at).toLocaleString())} — ${esc(e.text)}</div>`).join('')}</div>`;
    h += '<h2>All orders</h2>' + ([...S.orders].sort((a, b) => new Date(b.created) - new Date(a.created)).map(orderCard).join('') || '<div class="muted">No orders yet.</div>');
    return h + `<div class="muted" style="margin-top:14px">Orders and error history are stored on this device. Fleet+ v${VERSION}.</div>`;
  }
  function renderCustomers() {
    if (fleet.mode !== 'dealer') return '<div class="muted">Customers are only shown for dealer logins.</div>';
    const rows = [...new Set(fleet.mowers.map((m) => m.owner))].map((id) => {
      const ms = fleet.mowers.filter((m) => m.owner === id);
      const last = ms.map((m) => m.lastSeen).filter(Boolean).sort().pop();
      return { id, name: ownerName(id), n: ms.length, on: ms.filter((m) => m.online).length, err: ms.filter((m) => m.errorCode).length, quiet: ms.filter((m) => !m.online && m.lastSeen && Date.now() - new Date(m.lastSeen) > 7 * DAY).length, due: ms.filter((m) => m.bladeLeftHrs != null && m.bladeLeftHrs <= 15).length, last, models: [...new Set(ms.map((m) => m.model))].join(', ') };
    }).sort((a, b) => b.err - a.err || b.due - a.due || a.name.localeCompare(b.name));
    return `<div class="muted" style="margin-bottom:10px">Every customer you service, worst first. Click one to see only their fleet.</div><div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>Customer</th><th>Mowers</th><th>Online</th><th>Errors</th><th>Silent 7+ days</th><th>Blades due</th><th>Models</th><th>Last report</th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="click" data-cust="${esc(r.id)}"><td data-l="Customer"><b>${esc(r.name)}</b></td><td data-l="Mowers">${r.n}</td><td data-l="Online">${r.on}</td><td data-l="Errors">${r.err ? `<span class="pill bad">${r.err}</span>` : '0'}</td><td data-l="Silent 7+ days">${r.quiet || '0'}</td><td data-l="Blades due">${r.due ? `<span class="pill warn">${r.due}</span>` : '0'}</td><td data-l="Models" class="muted">${esc(r.models)}</td><td data-l="Last report">${ago(r.last)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function renderSettings() {
    const sw = (k, label, hint) => `<label class="sw"><input type="checkbox" data-feat="${k}" ${feat(k) ? 'checked' : ''} style="margin-top:3px"><span><b>${label}</b><div class="muted">${hint}</div></span></label>`;
    return `<div class="card"><b style="font-size:15px">🧰 Fleet+ ${VERSION}</b> <span class="muted">· ${hasChrome ? 'Chrome extension' : 'phone / bookmark edition'}</span>
      <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-tool="new">✨ What's new</button><button class="btn ghost sm" data-tool="health">🩺 Health check</button><button class="btn ghost sm" data-tool="backup">💾 Back up / restore</button><button class="btn ghost sm" data-tool="bug">🐞 Report a problem</button><button class="btn ghost sm" data-tool="idea">💡 Suggest an idea</button><button class="btn ghost sm" data-tool="defaults">↺ All switches to default</button></div>
      <div class="muted" style="margin-top:8px">Beta: thanks for testing! Reports open a short form on GitHub (free account). Your name, customers and locations are left out.</div></div>
      <div class="card"><b style="font-size:15px">Features</b>
      ${sw('weather', '🌤 Weather & suggestions', 'Forecast on Overview with one-tap park suggestions for frost and heavy rain (Open-Meteo).')}
      ${sw('history', '📍 Record stuck spots', 'Save each error with where it happened, for the stuck-spot finder. Off: nothing new is recorded.')}
      ${sw('stack', '🗂 Card stack on Kress pages', 'Mowers in error and active park orders as cards above the Fleet+ button while you use Kress.')}
      ${sw('chips', '🏷 Warning chips', 'Blade due, silent, low battery, parked and notes on every mower row.')}
      <label class="sw"><input type="checkbox" id="autoOpen" ${S.autoOpen ? 'checked' : ''} style="margin-top:3px"><span><b>🚪 Open Fleet+ first</b><div class="muted">On Kress Fleet’s home page, open Fleet+ right away.</div></span></label>
      ${hasChrome ? `<label class="sw"><input type="checkbox" id="alerts" ${S.alerts !== false ? 'checked' : ''} style="margin-top:3px"><span><b>🔔 Desktop alerts</b><div class="muted">When a mower gets stuck or errors (checked every 10 min while Chrome is open). Allow alerts once in the Fleet+ toolbar pop-up.</div></span></label>` : ''}</div>
      <div class="card row"><label style="flex:1"><b>Your name on orders and notes</b><br><input id="author" value="${esc(S.author)}" style="width:100%;margin-top:6px"></label></div>`;
  }

  // ---------- kit tools: ✨ What's new · 🩺 Health check · 💾 Back up / restore ----------
  function maybeWhatsNew() {
    if (S.seenVersion === VERSION || modal) return;
    S.seenVersion = VERSION; persist();
    openWhatsNew();
  }
  function openWhatsNew() {
    const vers = Object.keys(C.WHATS_NEW || {});
    modal = { title: `✨ What's new in Fleet+ ${VERSION}`, html: vers.slice(0, 2).map((v, i) => `${i ? `<h4 style="margin:14px 0 4px">${esc(v)}</h4>` : ''}<ul>${C.WHATS_NEW[v].map((x) => `<li>${x}</li>`).join('')}</ul>`).join('') + '<div class="muted">Reopen this any time from ⚙ Settings.</div>' };
    render();
  }
  async function openHealth() {
    modal = { title: '🩺 Health check', html: '<div class="muted">Checking…</div>' }; render();
    const rows = []; const add = (ok, text) => rows.push([ok, text]);
    add(!!fleet, fleet ? `Signed in as ${[fleet.actor && fleet.actor.name, fleet.actor && fleet.actor.surname].filter(Boolean).join(' ')} (${fleet.mode === 'dealer' ? 'dealer login: plan only' : 'Fleet login: can send orders'})` : 'Not signed in to Kress Fleet');
    if (fleet) {
      add(true, `${Object.keys(fleet.maps).length} active map(s), ${fleet.mowers.length} mower(s)${fleet.mode === 'dealer' ? `, ${new Set(fleet.mowers.map((m) => m.owner)).size} customers` : ''}`);
      fleet.warnings.forEach((w) => add(false, w));
      const noMap = fleet.mowers.filter((m) => !m.map).length; if (noMap) add(null, `${noMap} mower(s) not on an active map (their schedule is read from the mower)`);
      if (fleet.mode === 'fleet') add(!!xsrf(), xsrf() ? 'Ready to send orders (security token found)' : 'Security token missing: reload Kress Fleet before sending orders');
    }
    if (fleet) { const zs = [...new Set(fleet.mowers.filter((m) => C.tzGap(m)).map((m) => m.tz))]; add(zs.length ? null : true, zs.length ? `Some mowers run on another time zone (${zs.join(', ')}); Fleet+ shows and plans for them but won’t send orders from this computer` : 'Mowers and this computer share a time zone'); }
    let latest = null; try { latest = (await (await fetch('https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/version.json?t=' + Date.now())).json()).version; } catch (e) { /* offline */ }
    add(latest ? latest === VERSION : null, latest ? (latest === VERSION ? `Up to date (${VERSION})` : `Fleet+ ${latest} is out; you have ${VERSION}. ${hasChrome ? 'Toolbar pop-up → Update now.' : 'Your userscript app updates it.'}`) : `Version ${VERSION} (couldn’t check for updates)`);
    const st = await rawLoad();
    if (hasChrome) add(st.lastTick ? Date.now() - new Date(st.lastTick) < 30 * 60000 : null, st.lastTick ? `Background check ran ${ago(st.lastTick)}` : 'Background check hasn’t run yet (it runs every 10 minutes while Chrome is open)');
    const conflicts = Object.values(S.maps || {}).filter((v) => v.conflict).length;
    add(!conflicts, `${Object.keys(S.maps || {}).length} map(s) currently edited by Fleet+${conflicts ? `, ${conflicts} with a conflict` : ''}`);
    add(true, `${S.orders.filter((o) => ['active', 'upcoming'].includes(C.orderStatus(o))).length} active/upcoming order(s) · ${(S.history || []).length} recorded errors · notes on ${Object.keys(S.notes || {}).length} mower(s)`);
    add(feat('weather') ? !wxErr : null, feat('weather') ? (wx ? 'Weather loaded' : wxErr || 'Weather not loaded yet') : 'Weather is switched off');
    add(true, `Storage used: ${Math.round(JSON.stringify(st).length / 1024)} KB`);
    const report = `Fleet+ health check — ${new Date().toLocaleString()}\n` + rows.map(([ok, t]) => `${ok === true ? '✅' : ok === false ? '❌' : '➖'} ${t}`).join('\n');
    const publicReport = `Fleet+ ${VERSION} · ${hasChrome ? 'Chrome extension' : 'phone/bookmark'} · ${navigator.userAgent.replace(/\(.*?\)/, '').trim().slice(0, 80)}\n` + rows.map(([ok, t]) => `${ok === true ? '✅' : ok === false ? '❌' : '➖'} ${t.replace(/^Signed in as [^(]*\(/, 'Signed in (')}`).join('\n');
    modal = { title: '🩺 Health check', html: `<div class="hc">${rows.map(([ok, t]) => `<span>${ok === true ? '✅' : ok === false ? '❌' : '➖'}</span><span>${esc(t)}</span>`).join('')}</div><div class="row"><button class="btn ghost sm" id="copyHealth">📋 Copy the report</button><button class="btn ghost sm" data-tool="bug">🐞 Report a problem</button></div>`, report, publicReport };
    render();
  }
  /** Open a pre-filled GitHub bug report with the anonymized health check attached. */
  async function reportBug() {
    if (!modal || !modal.publicReport) { await openHealth(); }
    const body = `**What happened?**\n\n\n**What did you expect?**\n\n\n**Steps (which screen, what you typed):**\n1. \n\n---\n<details><summary>Health check (automatic, no names or locations)</summary>\n\n\`\`\`\n${modal.publicReport}\n\`\`\`\n</details>`;
    window.open('https://github.com/slipnsliders/fleet-plus/issues/new?labels=bug&title=' + encodeURIComponent('Bug: ') + '&body=' + encodeURIComponent(body), '_blank');
  }
  function backupCode() {
    const data = { v: 1, at: new Date().toISOString(), from: VERSION, orders: S.orders, templates: S.templates || [], history: S.history || [], notes: S.notes || {}, features: S.features || {}, author: S.author };
    return 'FP1:' + btoa(unescape(encodeURIComponent(JSON.stringify(data))));
  }
  function openBackup() {
    modal = { title: '💾 Back up / restore', html: `<p class="muted" style="margin-top:0">One code with your orders, quick orders, stuck-spot history, notes and switches. Use it to move Fleet+ between your phone and computer, or after a reinstall. Restoring <b>adds</b> to what's here; nothing is deleted.</p>
      <div class="row"><button class="btn sm" id="copyBackup">📋 Copy backup code</button><button class="btn ghost sm" id="fileBackup">⬇ Save as a file</button></div>
      <h4 style="margin:16px 0 6px">Restore</h4><textarea id="restoreCode" placeholder="Paste a backup code (starts with FP1:)"></textarea>
      <div class="row" style="margin-top:8px"><button class="btn sm" id="doRestore">Restore from code</button><label class="btn ghost sm" style="cursor:pointer">📂 Restore from file<input type="file" id="restoreFile" accept=".txt,.json" style="display:none"></label></div>` };
    render();
  }
  async function restoreFrom(code) {
    try {
      code = String(code || '').trim();
      const data = JSON.parse(decodeURIComponent(escape(atob(code.replace(/^FP1:/, '')))));
      if (!data || data.v !== 1) throw new Error('not a Fleet+ backup');
      const byId = {}; [...S.orders, ...(data.orders || [])].forEach((o) => { if (!byId[o.id] || (o.cancelled && !byId[o.id].cancelled)) byId[o.id] = o; });
      S.orders = Object.values(byId);
      S.templates = [...new Set([...(S.templates || []), ...(data.templates || [])])].slice(0, 20);
      S.history = C.mergeHistory(S.history, data.history);
      S.notes = S.notes || {};
      Object.entries(data.notes || {}).forEach(([u, list]) => { const have = new Set((S.notes[u] || []).map((n) => n.id)); S.notes[u] = [...(S.notes[u] || []), ...list.filter((n) => !have.has(n.id))]; });
      await persist();
      modal = null; banner = { cls: 'ok', text: `Restored: ${(data.orders || []).length} orders, ${(data.history || []).length} errors, notes on ${Object.keys(data.notes || {}).length} mower(s). Orders that send to mowers will sync next time Fleet+ refreshes.` };
      render();
    } catch (e) { toast('That code didn’t work: ' + e.message); }
  }
  function renderModal() {
    if (!modal) return '';
    return `<div class="modalbg" id="modalBg"><div class="modal"><div class="row"><h3 style="flex:1">${esc(modal.title)}</h3><button class="btn ghost sm" id="closeModal">Close</button></div>${modal.html}</div></div>`;
  }

  // ---------- card stack on Kress pages (like the Club Kit's Hill / tournament cards) ----------
  function renderStack() {
    const el = $('#stack'); if (!el) return;
    const fab = $('#fab');
    const errs = fleet ? allMowers().filter((m) => m.errorCode) : [];
    fab.innerHTML = 'Fleet+' + (errs.length ? `<span class="ct">${errs.length}</span>` : '');
    if (!fleet || !feat('stack') || app.classList.contains('open')) { el.innerHTML = ''; return; }
    const cards = [];
    errs.forEach((m) => { const mp = m.map && fleet.maps[m.map]; cards.push({ key: `e|${m.uuid}|${m.errorCode}|${m.lastSeen}`, cls: '', mower: m.uuid, title: `${m.name}: ${C.ERROR_HINT[m.errorCode] || 'error ' + m.errorCode}`, sub: [mp && m.gps ? C.placeName(mp, m.gps) : null, ago(m.lastSeen)].filter(Boolean).join(' · ') }); });
    activeParks().forEach((o) => cards.push({ key: `o|${o.id}`, cls: 'order', title: '⏸ ' + C.orderSummary(o).replace(/^PARK /, 'Parked: '), sub: o.reason ? 'for ' + o.reason : '' }));
    const visible = cards.filter((c) => !(S.hiddenCards || {})[c.key]);
    if (!visible.length) { el.innerHTML = ''; return; }
    el.innerHTML = S.stackFolded
      ? `<button class="stackbar" id="unfold">▴ ${visible.length} Fleet+ card${visible.length > 1 ? 's' : ''}</button>`
      : `<button class="stackbar" id="fold">▾ fold</button>` + visible.slice(0, 4).map((c) => `<div class="scard ${c.cls}" data-scard="${esc(c.mower || '')}"><button class="x" data-hide="${esc(c.key)}" title="Hide until something changes">✕</button><b>${esc(c.title)}</b><span class="muted">${esc(c.sub)}</span></div>`).join('');
    el.querySelectorAll('[data-hide]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); S.hiddenCards = Object.assign({}, S.hiddenCards, { [b.dataset.hide]: Date.now() }); persist(); renderStack(); }; });
    el.querySelectorAll('[data-scard]').forEach((c) => { c.onclick = () => { if (c.dataset.scard) drawer = c.dataset.scard; view = c.dataset.scard ? view : 'orders'; toggle(true); render(); }; });
    const f = $('#fold'); if (f) f.onclick = () => { S.stackFolded = true; persist(); renderStack(); };
    const u = $('#unfold'); if (u) u.onclick = () => { S.stackFolded = false; persist(); renderStack(); };
  }

  function settingsCard() {
    return `<div class="card"><b>Settings</b><label class="row" style="margin-top:8px"><input type="checkbox" id="autoOpen" ${S.autoOpen ? 'checked' : ''}> Open Fleet+ first when I visit Kress Fleet</label>
      ${hasChrome ? `<label class="row" style="margin-top:8px"><input type="checkbox" id="alerts" ${S.alerts !== false ? 'checked' : ''}> Desktop alert when a mower gets stuck or errors (checks every 10 min while Chrome is open; first allow alerts in the Fleet+ toolbar pop-up)</label>` : ''}</div>`;
  }
  function renderMore() {
    return `<div class="card" style="padding:4px 0">${[['schedule', '▦ Schedule', 'Every mower’s week, with park orders'], ['care', '⚙ Maintenance', 'Blades, charge cycles, firmware'], ['log', '☰ Log', 'Schedule changes and all orders'], ['settings', '⚙ Settings', 'Switches, ✨ what’s new, 🩺 health check, 💾 backup']].map(([k, a, b]) => `<div class="mrow" style="grid-template-columns:1fr" data-nav="${k}"><div><b>${a}</b><div class="muted">${b}</div></div></div>`).join('')}</div>
      ${fleet.mode === 'dealer' ? '<div class="card" style="padding:4px 0"><div class="mrow" style="grid-template-columns:1fr" data-nav="customers"><div><b>☷ Customers</b><div class="muted">Health of every customer fleet</div></div></div></div>' : ''}`;
  }

  // ---------- render + events ----------
  function render() {
    renderSide(); renderTop();
    let body = banners();
    if (!fleet && loading) body += '<div class="muted">Loading your fleet…</div>';
    else if (fleet) body += ({ settings: renderSettings, customers: renderCustomers, overview: renderOverview, map: renderMap, issues: renderIssues, schedule: renderSchedule, orders: renderOrders, care: renderCare, log: renderLog, more: renderMore }[view] || renderOverview)();
    $('#content').innerHTML = body;
    $('#drawerHost').innerHTML = renderDrawer();
    $('#modalHost').innerHTML = renderModal();
    bind();
    if (scrollToDraft) { scrollToDraft = false; const d = $('#draftCard'); if (d) d.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    renderStack();
  }
  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Copied'), () => prompt('Copy this:', text)); }
  function toast(msg) { const t = document.createElement('div'); t.textContent = msg; t.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#1b1f1b;color:#fff;padding:8px 14px;border-radius:8px;font-size:14px;z-index:2147483647'; root.appendChild(t); setTimeout(() => t.remove(), 1600); }
  const go = (v) => { view = v; drawer = null; render(); const c = $('.main'); if (c) c.scrollTop = 0; };

  async function preview(nextState, info) {
    busy = true; render();
    try { const sim = JSON.parse(JSON.stringify(nextState)); const res = await C.reconcile({ api, fleet, state: sim, dryRun: true }); confirmState = Object.assign({ preview: res, nextState }, info); } catch (e) { banner = { cls: 'bad', text: e.message }; }
    busy = false; view = 'orders'; render();
  }
  async function commit() {
    busy = true; render();
    try {
      S = confirmState.nextState;
      const res = await withLock(() => C.reconcile({ api, fleet, state: S })); mapsDirty = true;
      res.filter((r) => r.kind === 'apply' || r.kind === 'restore').forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      banner = bad.length ? { cls: 'bad', text: bad.map((r) => `${r.mapName}: ${r.note}`).join(' · ') } : { cls: 'ok', text: confirmState.done };
      await persist(); confirmState = null; draft = null; fleet = await C.loadFleet(api);
    } catch (e) { banner = { cls: 'bad', text: 'Nothing more was sent: ' + e.message }; mapsDirty = true; await persist(); }
    busy = false; render();
  }

  function bind() {
    const on = (sel, ev, fn) => root.querySelectorAll(sel).forEach((el) => { el['on' + ev] = (e) => fn(el, e); });
    on('[data-nav]', 'click', (el) => go(el.dataset.nav));
    on('[data-kress]', 'click', (el) => { toggle(false); location.href = el.dataset.kress; });
    on('[data-close]', 'click', () => toggle(false));
    on('#closeApp', 'click', () => toggle(false));
    on('#refresh', 'click', () => refresh());
    on('#dismiss', 'click', (el, e) => { e.preventDefault(); banner = null; render(); });
    on('#autoOpen', 'change', (el) => { S.autoOpen = el.checked; persist(); });
    on('#scope', 'change', (el) => { S.scopeOwner = el.value; mapFocus = ''; persist(); render(); loadWeather(); });
    on('[data-mower]', 'click', (el, e) => { e.stopPropagation(); drawer = el.dataset.mower; render(); });
    on('#closeDrawer', 'click', () => { drawer = null; render(); });
    on('[data-showmap]', 'click', (el) => { mapFocus = el.dataset.showmap; clusterFocus = null; go('map'); });
    on('[data-mapfocus]', 'click', (el) => { mapFocus = el.dataset.mapfocus; clusterFocus = null; render(); });
    on('[data-cluster]', 'click', (el, e) => { e.preventDefault(); clusterFocus = Number(el.dataset.cluster); render(); });
    on('[data-gocluster]', 'click', (el) => { const c = C.clusterStuck(S.history, fleet, { stuckOnly: !issuesAll })[Number(el.dataset.gocluster)]; const all = C.clusterStuck(S.history, fleet); clusterFocus = all.findIndex((x) => x.map === c.map && x.center[0] === c.center[0]); mapFocus = c.map; go('map'); });
    on('#issuesAll', 'change', (el) => { issuesAll = el.checked; render(); });
    on('[data-schedday]', 'click', (el) => { schedDay = Number(el.dataset.schedday); render(); });
    on('[data-orderfor]', 'click', (el) => { drawer = null; draft = null; view = 'orders'; render(); const c = $('#cmd'); c.value = `Park ${el.dataset.orderfor} `; c.focus(); });
    // orders
    on('[data-ex]', 'click', (el) => { $('#cmd').value = el.dataset.ex; });
    on('[data-untpl]', 'click', (el) => { S.templates.splice(Number(el.dataset.untpl), 1); persist(); render(); });
    on('#savetpl', 'click', () => { S.templates = [...new Set([draft.raw, ...(S.templates || [])])].slice(0, 12); persist(); toast('Saved as a quick order'); render(); });
    const planText = (txt) => { if (!txt) return; draft = C.parseOrder(txt, new Date(), ctx()); draft.scopeOwner = S.scopeOwner || ''; draft.apply = canApply(); confirmState = null; scrollToDraft = true; go('orders'); };
    on('[data-plan]', 'click', (el) => planText(el.dataset.plan));
    on('#cmdbar', 'keydown', (el, e) => { if (e.key === 'Enter') { e.preventDefault(); planText(el.value.trim()); } if (e.key === 'Escape') el.blur(); });
    on('#brief', 'click', () => copy(crewBrief()));
    on('#kml', 'click', () => downloadKml());
    on('[data-cust]', 'click', (el) => { S.scopeOwner = el.dataset.cust; mapFocus = ''; persist(); go('overview'); });
    on('#alerts', 'change', (el) => { S.alerts = el.checked; persist(); });
    on('[data-feat]', 'change', (el) => { S.features = Object.assign({}, S.features, { [el.dataset.feat]: el.checked }); persist(); if (el.dataset.feat === 'weather' && el.checked) loadWeather(true); render(); });
    on('[data-tool]', 'click', (el) => ({ bug: reportBug, idea: () => window.open('https://github.com/slipnsliders/fleet-plus/issues/new?template=idea.md&labels=idea', '_blank'), new: openWhatsNew, health: openHealth, backup: openBackup, defaults: () => { if (!confirm('Put every switch back to how Fleet+ ships?')) return; S.features = {}; S.autoOpen = true; S.alerts = true; S.stackFolded = false; S.hiddenCards = {}; persist(); render(); } })[el.dataset.tool]());
    on('#closeModal', 'click', () => { modal = null; render(); });
    on('#modalBg', 'click', (el, e) => { if (e.target === el) { modal = null; render(); } });
    on('#copyHealth', 'click', () => copy(modal.report));
    on('#copyBackup', 'click', () => copy(backupCode()));
    on('#fileBackup', 'click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([backupCode()], { type: 'text/plain' })); a.download = `fleetplus-backup-${new Date().toISOString().slice(0, 10)}.txt`; root.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); });
    on('#doRestore', 'click', () => restoreFrom($('#restoreCode').value));
    on('#restoreFile', 'change', (el) => { const f = el.files && el.files[0]; if (f) f.text().then(restoreFrom); });
    on('#problemsOnly', 'change', (el) => { S.problemsOnly = el.checked; persist(); render(); });
    on('[data-addnote]', 'click', (el) => { const t = $('#noteText').value.trim(); if (!t) return; S.notes = S.notes || {}; (S.notes[el.dataset.addnote] = S.notes[el.dataset.addnote] || []).push({ id: 'n' + Date.now().toString(36), text: t, at: new Date().toISOString(), by: S.author || '' }); persist(); render(); });
    on('#noteText', 'keydown', (el, e) => { if (e.key === 'Enter') { e.preventDefault(); const b = root.querySelector('[data-addnote]'); if (b) b.click(); } });
    on('[data-delnote]', 'click', (el) => { if (!confirm('Delete this note?')) return; Object.keys(S.notes || {}).forEach((u) => { S.notes[u] = S.notes[u].filter((n) => n.id !== el.dataset.delnote); if (!S.notes[u].length) delete S.notes[u]; }); persist(); render(); });
    on('[data-pinnote]', 'click', (el) => { Object.values(S.notes || {}).forEach((list) => list.forEach((n) => { if (n.id === el.dataset.pinnote) n.pin = !n.pin; })); persist(); render(); });
    const parse = () => { const txt = $('#cmd').value.trim(); if (!txt) return; draft = C.parseOrder(txt, new Date(), ctx()); draft.scopeOwner = S.scopeOwner || ''; draft.apply = canApply(); scrollToDraft = true; render(); };
    on('#parse', 'click', parse);
    on('#cmd', 'keydown', (el, e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); parse(); } });
    on('#ds', 'change', (el) => { const v = new Date(el.value); if (!isNaN(v)) { draft.start = v.toISOString(); render(); } });
    on('#de', 'change', (el) => { const v = new Date(el.value); if (!isNaN(v)) { draft.end = v.toISOString(); render(); } });
    on('#apply', 'change', (el) => { draft.apply = el.checked; });
    on('#save', 'click', async () => {
      const o = Object.assign({}, draft, { id: 'o' + Date.now().toString(36), created: new Date().toISOString(), author: S.author });
      const next = JSON.parse(JSON.stringify(S));
      if (o.action === 'resume') {
        const hit = next.orders.filter((x) => x.action === 'park' && ['active', 'upcoming'].includes(C.orderStatus(x)) && (o.targets.all || x.targets.all || x.targets.names.some((n) => o.targets.names.includes(n)) || x.targets.models.some((n) => o.targets.models.includes(n))));
        hit.forEach((x) => { x.cancelled = new Date().toISOString(); });
        o.apply = false; o.end = new Date().toISOString(); next.orders.push(o);
        if (canApply() && hit.some((x) => x.apply)) return preview(next, { title: `Resume: cancel ${hit.length} order(s) and restore schedules`, subtitle: 'These maps go back to the schedule they had before Fleet+ edited them.', okLabel: 'Restore schedules', done: 'Schedules restored.' });
        S = next; await persist(); draft = null; banner = { cls: 'ok', text: hit.length ? `Cancelled ${hit.length} order(s).` : 'Nothing was parked.' }; render(); return;
      }
      if (new Date(o.end) <= new Date(o.start)) { toast('End must be after start'); return; }
      if (new Date(o.end) - new Date(o.start) > C.LOOKAHEAD_DAYS * DAY) o.apply = false;
      next.orders.push(o);
      if (o.apply && canApply()) {
        const later = new Date(o.start) - Date.now() > C.LOOKAHEAD_DAYS * DAY ? `This starts more than ${C.LOOKAHEAD_DAYS} days out, so nothing changes yet. Fleet+ sends it when the window is within ${C.LOOKAHEAD_DAYS} days.` : null;
        return preview(next, { title: 'Send to mowers?', subtitle: o.repeat ? `${C.orderSummary(o)}. Fleet+ edits the schedule before each window and puts it back after each one, until you cancel.` : `${C.orderSummary(o)}. Fleet+ edits these map schedules now and restores them after ${C.fmtTime(new Date(o.end))} ${new Date(o.end).toLocaleDateString()}.`, okLabel: 'Confirm & send', done: 'Order sent. Schedules will be restored when it ends.', later });
      }
      S = next; await persist(); draft = null; toast('Saved'); render();
    });
    on('#copy', 'click', () => copy(C.orderSummary(draft)));
    on('#discard', 'click', () => { draft = null; render(); });
    on('#confirm', 'click', () => commit());
    on('#back', 'click', () => { confirmState = null; render(); });
    on('[data-cancel]', 'click', async (el) => {
      const next = JSON.parse(JSON.stringify(S)); const o = next.orders.find((x) => x.id === el.dataset.cancel); if (!o) return;
      o.cancelled = new Date().toISOString();
      if (o.apply && canApply()) return preview(next, { title: 'Cancel order and restore schedules?', subtitle: C.orderSummary(o), okLabel: 'Cancel & restore', done: 'Order cancelled.' });
      S = next; await persist(); render();
    });
    on('[data-copy]', 'click', (el) => { const o = S.orders.find((x) => x.id === el.dataset.copy); if (o) copy(C.orderSummary(o)); });
    on('[data-force]', 'click', async (el) => {
      if (!confirm('Overwrite the schedule someone changed in the Kress app with the Fleet+ version?')) return;
      busy = true; render();
      try { S.maps[el.dataset.force].conflict = null; await withLock(() => C.reconcile({ api, fleet, state: S, force: true, onlyKeys: [el.dataset.force] })); mapsDirty = true; logEvent('Overwrote schedule after conflict'); await persist(); fleet = await C.loadFleet(api); banner = { cls: 'ok', text: 'Schedule overwritten.' }; } catch (e) { banner = { cls: 'bad', text: e.message }; }
      busy = false; render();
    });
    on('[data-forget]', 'click', async (el) => { delete S.maps[el.dataset.forget]; mapsDirty = true; logEvent('Kept Kress schedule after conflict; Fleet+ will not restore that map'); await persist(); render(); });
    on('#author', 'change', (el) => { S.author = el.value.trim(); persist(); });
    on('#export', 'click', () => copy(S.orders.filter((o) => !o.cancelled).sort((a, b) => new Date(a.start) - new Date(b.start)).map(C.orderSummary).join('\n')));
    on('#exportjson', 'click', () => copy(JSON.stringify(S, null, 2)));
  }

  window.__fleetPlus = { toggle, refresh, version: VERSION };
  render();
  rawLoad().then((s) => {
    S = Object.assign({}, DEFAULTS, s);
    // Open on the Kress home/map page (not deep pages people navigated to on purpose).
    const home = /^\/(home|users\/\d+\/locations)\/?$/.test(location.pathname);
    if (window.__fleetPlusOpenOnLoad || (S.autoOpen && home)) toggle(true);
    else if (feat('stack')) refresh(); // quietly, so the card stack and error count show on Kress pages
  });
})();

