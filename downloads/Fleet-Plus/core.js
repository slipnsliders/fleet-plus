/* Fleet+ core — v0.7.0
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
  const VERSION = '0.14.0';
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
      .replace(/^(an?|one|half an?|\d+(\.\d+)?)\s+(hours?|hrs?|h|minutes?|mins?)\b/i, '')
      .replace(/\b(from|between)?\s*\d{1,2}(:\d{2})?\s*(am|pm)?\s*(-|–|to|and)\s*\d{1,2}(:\d{2})?\s*(am|pm)?/gi, '')
      .replace(/\s{2,}/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '').replace(/^(for|because(?: of)?|due to)\s+/i, '');
    if (!r || /^(an?|one|\d+)\s+(day|days|hours?|hrs?|minutes?|mins?)$/i.test(r)) return null;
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
    else if (/\b(school nights|weeknights|week nights|every weeknight)\b/.test(t)) days = [0, 1, 2, 3, 4]; // Sun–Thu nights (before a workday)
    else if (/\b(weekend nights|fri(day)? and sat(urday)? nights)\b/.test(t)) days = [5, 6];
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

  // ---------- zones: naming convention ("05 Rough", "07 Approach L") + spoken/typed phrases ----------
  const AREA_WORDS = {
    Tee: ['tee boxes', 'tee box', 'teeboxes', 'teebox', 'tee decks', 'tee deck', 'tees', 'tee'],
    Fairway: ['fairways', 'fairway', 'fwys', 'fwy', 'fw'],
    Rough: ['roughs', 'rough'],
    Approach: ['approaches', 'approach', 'aprons', 'apron'],
    Collar: ['collars', 'collar', 'fringes', 'fringe'],
    Surround: ['green surrounds', 'green surround', 'greens surrounds', 'greens surround', 'surrounds', 'surround', 'greenside'],
    Bank: ['banks', 'bank', 'slopes', 'slope', 'mounds', 'mound'],
    Native: ['natives', 'native', 'fescues', 'fescue'],
    Green: ['greens', 'green'],
  };
  const AREA_LOOKUP = {}; Object.entries(AREA_WORDS).forEach(([a, ws]) => ws.forEach((w) => { AREA_LOOKUP[w] = a; }));
  const AREA_ALT = Object.keys(AREA_LOOKUP).sort((a, b) => b.length - a.length).map((w) => w.replace(/ /g, '\\s+')).join('|');
  const areaOf = (w) => AREA_LOOKUP[String(w).toLowerCase().replace(/\s+/g, ' ')] || null;
  const PARTS = { l: 'L', left: 'L', r: 'R', right: 'R', front: 'F', back: 'B', north: 'N', south: 'S', east: 'E', west: 'W', a: 'A', b: 'B', c: 'C', d: 'D' };

  /** Read a Kress zone name in the Fleet+ convention: "05 Rough", "05 Rough L", "#7 Approach", "Hole 12 Tee", "Rough 05". Else null (a landmark name). */
  function parseZoneName(name) {
    const n = ' ' + String(name || '').toLowerCase().replace(/[_.]+/g, ' ').replace(/(\d)-(?=[a-z])/g, '$1 ').replace(/\s+/g, ' ').trim() + ' ';
    const part = '(?: (l|r|left|right|front|back|north|south|east|west|n|s|e|w|a|b|c|d|\\d))?';
    let m = n.match(new RegExp(`^ (?:#|hole |h|no |number )?0*(\\d{1,2}) (${AREA_ALT})${part} $`));
    let hole; let area; let p;
    if (m) { hole = Number(m[1]); area = areaOf(m[2]); p = m[3]; }
    else if ((m = n.match(new RegExp(`^ (${AREA_ALT}) (?:#|hole |h)?0*(\\d{1,2})${part} $`)))) { area = areaOf(m[1]); hole = Number(m[2]); p = m[3]; }
    if (!area || !(hole >= 1 && hole <= 36)) return null;
    return { hole, area, part: p ? (PARTS[p] || p.toUpperCase()) : null };
  }
  const conventionName = (c) => `${String(c.hole).padStart(2, '0')} ${c.area}${c.part ? ' ' + c.part : ''}`;

  const NUMW = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50 };
  const ORDW = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18 };
  /**
   * Clean up dictated or casual text so the parser reads it the same as typed text:
   * "go mow number five rough from three to six a.m." → "go mow #5 rough from 3 to 6am".
   */
  function normalizeSpoken(s) {
    let t = ' ' + String(s || '').toLowerCase().replace(/[’']/g, "'") + ' ';
    t = t.replace(/\ba\.?\s?m\.?(?=[\s,!?]|$)/g, 'am').replace(/\bp\.?\s?m\.?(?=[\s,!?]|$)/g, 'pm');
    t = t.replace(/\bo'?clock\b/g, ' ');
    t = t.replace(/\b(twenty|thirty|forty|fifty)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g, (m, a, b) => String(NUMW[a] + NUMW[b]));
    t = t.replace(/\boh (one|two|three|four|five|six|seven|eight|nine|\d)\b/g, (m, a) => '0' + (NUMW[a] != null ? NUMW[a] : a));
    t = t.replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)\b/g, (m) => String(NUMW[m]));
    t = t.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth)( hole)?\b/g, (m, a, h) => (h ? 'hole ' + ORDW[a] : String(ORDW[a])));
    t = t.replace(/\b(\d{1,2})(?:st|nd|rd|th) hole\b/g, 'hole $1');
    t = t.replace(/\bhole (?:number|no\.?|#) ?(\d{1,2})\b/g, '#$1').replace(/\b(?:number|no\.) ?(\d{1,2})\b/g, '#$1');
    t = t.replace(/\b(\d{1,2}) (15|30|45) ?(am|pm)\b/g, '$1:$2$3').replace(/\b(\d{1,2}) (am|pm)\b/g, '$1$2');
    t = t.replace(/\bhalf an hour\b/g, '30 minutes').replace(/\ban hour\b/g, '1 hour');
    return t.replace(/[.!?]+(\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  }

  /**
   * Find the zones a phrase means, across all maps.
   * zoneList: [{ map, mapName, id, name, conv:{hole,area,part}|null, aliases:[...] }]
   * Understands "#5 rough", "5 rough", "hole 5", "rough on 5", "5 and 6 rough", "holes 1-3 rough", "front nine roughs", "all tees", "left", landmark names and nicknames.
   */
  /**
   * Turn a plain description into a Fleet+ zone name + nicknames.
   * "rough on 5 by the bridge up to the green" → { name: '05 Rough', aliases: ['bridge'] }
   * "range landing area" → { name: 'Range Landing Area', aliases: [] }
   */
  const PREPS = 'by|near|next to|behind|beside|along|past|around|up to|down to|to|from|between|at|under|over|towards?|off|in front of|left of|right of|across from|across';
  function describeZone(text) {
    let t = ' ' + normalizeSpoken(String(text || '')) + ' ';
    const out = { name: '', aliases: [], conv: null, desc: String(text || '').trim() };
    if (!t.trim()) return out;
    // prepositional phrases name landmarks ("by the bridge", "up to the green")
    const landmarks = [];
    const reP = new RegExp(`\\b(?:${PREPS})\\s+(?:the\\s+|a\\s+)?([a-z][a-z' ]*?)(?=\\s+(?:${PREPS}|and|on|with)\\b|\\s*$)`, 'g');
    let m;
    const kept = t.replace(reP, (all, what) => { landmarks.push(what.trim()); return ' '; });
    const side = /\bleft\b/.test(kept) ? 'L' : /\bright\b/.test(kept) ? 'R' : (kept.match(/\b(north|south|east|west)(?:ern)?\b/) || [])[1] ? { north: 'N', south: 'S', east: 'E', west: 'W' }[kept.match(/\b(north|south|east|west)(?:ern)?\b/)[1]] : null;
    const am = kept.match(new RegExp(`\\b(${AREA_ALT})\\b`));
    let area = am ? areaOf(am[1]) : null;
    let hole = null;
    if ((m = kept.match(/#0*(\d{1,2})\b/)) || (m = kept.match(/\bhole\s+#?0*(\d{1,2})\b/)) || (m = kept.match(new RegExp(`\\b0*(\\d{1,2})\\s+(?:${AREA_ALT})\\b`))) || (m = kept.match(new RegExp(`\\b(?:${AREA_ALT})\\s+(?:on|of|at)\\s+(?:hole\\s+|#)?0*(\\d{1,2})\\b`))) || (m = kept.match(/\bon\s+(?:hole\s+|#)?0*(\d{1,2})\b/))) hole = Number(m[1]);
    if (!hole && (m = kept.match(/^\s*(?:[a-z]+\s+)*?0*(\d{1,2})\s*$/)) ) hole = Number(m[1]); // a lone number: "5 by the green surround"
    if (!area && hole) { // "5 by the green surround": take the area from a landmark phrase
      for (const lm of landmarks) { const a = lm.match(new RegExp(`\\b(${AREA_ALT})\\b`)); if (a) { area = areaOf(a[1]); break; } }
    }
    const isArea = (w) => new RegExp(`^(?:${AREA_ALT})$`).test(w);
    out.aliases = [...new Set(landmarks.map((w) => w.replace(/\b(hole|#)\s*\d+\b/g, '').replace(/\s{2,}/g, ' ').trim())
      .filter((w) => w.length >= 3 && !isArea(w) && !/^\d+$/.test(w) && !/^(the|it|there|here|end|middle|top|bottom)$/.test(w)))].slice(0, 3);
    if (hole && hole <= 36 && area) {
      out.conv = { hole, area, part: side };
      out.name = conventionName(out.conv);
    } else {
      const words = (kept.trim() || landmarks[0] || t.trim()).split(/\s+/).filter((w) => !/^(the|a|an)$/.test(w)).slice(0, 4);
      out.name = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      out.aliases = out.aliases.filter((a) => a !== t.trim());
    }
    return out;
  }

  function resolveZones(text, zoneList) {
    const out = { refs: [], label: null, missing: null };
    if (!zoneList || !zoneList.length) return out;
    let t = ' ' + text + ' ';
    const hits = [];
    // 1) Landmark names and nicknames (longest first), removed from the text so their words aren't read twice
    const named = [];
    zoneList.forEach((z) => [z.name, ...(z.aliases || [])].forEach((nm) => { if (nm && nm.length >= 3 && !/^\d+$/.test(nm) && (!z.conv || nm !== z.name)) named.push({ z, nn: normalizeSpoken(nm) }); }));
    named.sort((a, b) => b.nn.length - a.nn.length);
    for (const { z, nn } of named) {
      const re = new RegExp(`\\b${reEsc(nn)}\\b`, 'g');
      if (re.test(t)) { hits.push(z); t = t.replace(re, ' '); }
    }
    // 2) Convention zones: holes × areas × side
    const holes = new Set(); const areas = new Set(); let m;
    const addRange = (a, b) => { a = Number(a); b = Number(b); if (a > b) [a, b] = [b, a]; if (b - a > 36) return; for (let i = a; i <= b; i++) holes.add(i); };
    if (/\bfront (nine|9|side)\b/.test(t)) addRange(1, 9);
    if (/\bback (nine|9|side)\b/.test(t)) addRange(10, 18);
    t = t.replace(/\b(front|back) (nine|9|side)\b/g, ' '); // so "back 9 roughs" isn't also read as hole 9
    const reRange = /\bholes? #?(\d{1,2}) ?(?:-|–|to|through|thru) ?#?(\d{1,2})\b/g;
    while ((m = reRange.exec(t))) addRange(m[1], m[2]);
    const reList = /\bholes? ((?:#?\d{1,2}(?:\s*(?:,|and|&|\+)\s*)?)+)/g;
    while ((m = reList.exec(t))) (m[1].match(/\d{1,2}/g) || []).forEach((x) => holes.add(Number(x)));
    for (const x of t.matchAll(/#0*(\d{1,2})\b/g)) holes.add(Number(x[1]));
    const reBare = new RegExp(`(?:^|[\\s,])((?:#?0*\\d{1,2}(?:\\s*(?:,|and|&|\\+)\\s*)?)+)\\s+(?:'s\\s+)?(${AREA_ALT})\\b`, 'g');
    while ((m = reBare.exec(t))) (m[1].match(/\d{1,2}/g) || []).forEach((x) => holes.add(Number(x)));
    const reOn = new RegExp(`\\b(${AREA_ALT}) (?:on|at|of) (?:hole |#)?0*(\\d{1,2})\\b`, 'g');
    while ((m = reOn.exec(t))) holes.add(Number(m[2]));
    for (const x of t.matchAll(new RegExp(`\\b(${AREA_ALT})\\b`, 'g'))) areas.add(areaOf(x[1]));
    let side = null; if (/\bleft\b/.test(t)) side = 'L'; else if (/\bright\b/.test(t)) side = 'R';
    const conv = zoneList.filter((z) => z.conv);
    if (holes.size || areas.size) {
      const found = conv.filter((z) => (!holes.size || holes.has(z.conv.hole)) && (!areas.size || areas.has(z.conv.area)) && (!side || !z.conv.part || z.conv.part === side));
      found.forEach((z) => hits.push(z));
      const hs = [...holes].sort((a, b) => a - b);
      const holeTxt = !hs.length ? '' : hs.length === 9 && hs[0] === 1 && hs[8] === 9 ? 'front nine ' : hs.length === 9 && hs[0] === 10 && hs[8] === 18 ? 'back nine ' : hs.map((h) => '#' + h).join(', ') + ' ';
      const areaTxt = [...areas].map((a) => (holes.size === 1 ? a : a + 's')).join(' & ');
      const holeOnly = !areaTxt && hs.length && !/nine/.test(holeTxt) ? (hs.length === 1 ? 'hole ' + hs[0] : 'holes ' + hs.join(', ')) : holeTxt;
      out.label = (areaTxt ? holeTxt + areaTxt : holeOnly).trim() + (side ? ' ' + side : '');
      out.label = out.label.charAt(0).toUpperCase() + out.label.slice(1);
      if (!found.length && (holes.size || conv.length)) out.missing = conv.length ? `No zone named like “${hs.length ? String(hs[0]).padStart(2, '0') + ' ' : ''}${[...areas][0] || 'Rough'}” on your maps. See ⚙ Settings → 🏷 Zone names.` : 'Your zones aren’t named by hole yet (like “05 Rough”), so Fleet+ can’t find hole numbers. See ⚙ Settings → 🏷 Zone names.';
    }
    const seen = new Set();
    let uniq = hits.filter((z) => { const k = z.map + '|' + z.id; if (seen.has(k)) return false; seen.add(k); return true; });
    // 3) Compass sides: "north side of 5 rough" keeps the zone(s) on that side of each hole/area group (needs zone centers, z.c = [lat, lng])
    const dm = t.match(/\b(north|south|east|west)(?:ern)?\b/);
    if (dm && uniq.length) {
      const dir = dm[1]; const groups = {};
      uniq.forEach((z) => { const g = z.map + '|' + (z.conv ? z.conv.hole + z.conv.area : 'x'); (groups[g] = groups[g] || []).push(z); });
      const key = { north: (z) => -z.c[0], south: (z) => z.c[0], east: (z) => -z.c[1], west: (z) => z.c[1] }[dir];
      const keep = []; const single = [];
      Object.values(groups).forEach((g) => {
        const withC = g.filter((z) => Array.isArray(z.c));
        if (withC.length < 2) { keep.push(...g); single.push(...g.map((z) => z.name)); return; }
        withC.sort((a, b) => key(a) - key(b)); keep.push(...withC.slice(0, Math.ceil(withC.length / 2)));
      });
      uniq = keep;
      if (single.length) out.note = `${[...new Set(single)].join(', ')} ${single.length > 1 ? 'are each one zone' : 'is one zone'} in Kress, so Fleet+ sends mowers to the whole zone, not just the ${dir} side. To split it, draw two zones in Kress (Edit maps) and name them like “05 Rough N” / “05 Rough S”.`;
      if (out.label) out.label += ` (${dir} side)`;
    }
    out.refs = uniq.map((z) => ({ map: z.map, id: z.id, name: z.name }));
    if (out.refs.length && !out.label) out.label = [...new Set(out.refs.map((r) => r.name))].join(', ');
    return out;
  }

  /**
   * Parse a plain-English order.
   * ctx: { names:[mower names], models:[codes], owners:[{id,name}], zones:[{name, ids:[n]}] }
   */
  function parseOrder(raw, now = new Date(), ctx = {}) {
    const t = ' ' + normalizeSpoken(raw).replace(/'/g, '') + ' ';
    const notes = [];
    let action = 'park';
    if (/\b(resume|un-?park|back on|turn (back )?on|cancel (the )?(hold|park)|release|go back to normal)\b/.test(t)) action = 'resume';
    else if (!/\b(park|parked|hold|stop|pause|skip|keep (?:\w+ )?off|stay off|no mowing|dont mow|do not mow|block|lock ?out|home|dock|docked|return|back to base)\b/.test(t) && /\b(mow|mowing|cut|start|send|go)\b/.test(t)) action = 'mow';
    const category = findCategory(t);
    const reason = findReason(raw) || category;

    const targets = { all: false, names: [], models: [], zones: [], zoneNames: [], owners: [] };
    let tz = t; // text for zone parsing, without mower names ("Hole 7" the mower vs hole 7 the zone)
    for (const n of (ctx.names || []).slice().sort((a, b) => String(b).length - String(a).length)) {
      if (!n || n.length < 2) continue;
      const nn = reEsc(normalizeSpoken(n).replace(/'/g, ''));
      const re = new RegExp(`\\b${nn}\\b`, 'g');
      // "mow hole 5 rough" means the zone even when a mower is named "Hole 5": a name followed by an area word is a zone phrase
      if (new RegExp(`\\b${nn}\\s+(?:${AREA_ALT})\\b`).test(tz)) continue;
      if (re.test(tz)) { targets.names.push(n); tz = tz.replace(re, ' '); }
    }
    for (const mh of t.match(/\bkr\s?-?\d{3}s?\b/g) || []) {
      let code = mh.replace(/[\s-]/g, '').toUpperCase();
      if (code.endsWith('S') && (ctx.models || []).includes(code.slice(0, -1)) && !(ctx.models || []).includes(code)) code = code.slice(0, -1);
      targets.models.push(code);
    }
    const zm = t.match(/\bzones?\s+((?:\d+\s*(?:,|and|&|\+)?\s*)+)/);
    if (zm) targets.zones = (zm[1].match(/\d+/g) || []).map(Number);
    if (ctx.zoneList && ctx.zoneList.length && !zm) {
      const zr = resolveZones(tz.replace(/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/g, ' ').replace(/\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/g, ' '), ctx.zoneList);
      if (zr.refs.length) { targets.zoneRefs = zr.refs; targets.zoneNames = [...new Set(zr.refs.map((r) => r.name))]; targets.zoneLabel = zr.label; }
      else if (zr.missing) notes.push(zr.missing);
      if (zr.note) notes.push(zr.note);
    }
    for (const z of ctx.zoneList ? [] : ctx.zones || []) {
      if (!z.name || z.name.length < 3 || /^\d+$/.test(z.name)) continue;
      if (new RegExp(`\\b${reEsc(z.name.toLowerCase())}\\b`).test(t)) { targets.zoneNames.push(z.name); targets.zones.push(...z.ids); }
    }
    targets.zones = [...new Set(targets.zones)];
    for (const o of ctx.owners || []) {
      if (o.name && o.name.length > 2 && t.includes(o.name.toLowerCase())) targets.owners.push(o.id);
    }
    if (!targets.names.length && !targets.models.length && !targets.owners.length) targets.all = true;

    if (action === 'mow' && !(targets.zoneRefs && targets.zoneRefs.length) && !targets.names.length && !targets.models.length) notes.push('Which zone? Try “go mow #5 rough” or name a mower.');
    // text for time parsing: hole numbers removed so "holes 1-9 tonight 11pm-3am" isn't read as 1am–9am
    const tt = t.replace(/\bholes? #?\d{1,2} ?(?:-|–|to|through|thru) ?#?\d{1,2}\b/g, ' ')
      .replace(/\bholes? (?:#?\d{1,2}(?:\s*(?:,|and|&|\+)\s*)?)+/g, ' ')
      .replace(/#\d{1,2}\b/g, ' ')
      .replace(/\b(front|back) (nine|9)\b/g, ' ')
      .replace(new RegExp(`\\b\\d{1,2}(?:\\s*(?:,|and|&)\\s*\\d{1,2})*\\s+(?:${AREA_ALT})\\b`, 'g'), ' ');
    const rp = action !== 'resume' ? findRepeat(t, now) : null;
    if (rp) {
      const tr0 = findTimeRange(tt.replace(/\b(?:until|through|thru|till)\s+(\d{1,2}\/\d{1,2}(\/\d{2,4})?)/, ''));
      const sMin = tr0 && tr0.s != null ? tr0.s : 0; const eMin = tr0 ? tr0.e : 1440;
      const repeat = { days: rp.days, s: sMin, e: eMin === 0 ? 1440 : eMin, until: rp.until };
      const first = nextOccurrence(repeat, now);
      if (!first) return { raw: raw.trim(), action, category, reason: reason || null, targets, start: now.toISOString(), end: now.toISOString(), repeat, notes: ['The repeat ends before it starts. Check the “until” date.'], understood: false };
      notes.push(`Repeats ${repeatText(repeat)}. Each time, Fleet+ ${action === 'mow' ? 'sends the mowers there' : targets.zoneRefs && targets.zoneRefs.length ? 'takes those zones out of the mowers’ runs' : 'parks the mowers'} and puts the schedule back afterward.`);
      return { raw: raw.trim(), action, category, reason: reason || null, targets, start: first.s.toISOString(), end: first.e.toISOString(), repeat, notes, understood: true };
    }
    const tr = findTimeRange(tt); const dt = findDate(t, now); const dur = findDuration(tt);
    let start; let end; let day = dt ? dt.day : startOfDay(now);
    const forLen = t.match(/\bfor (\d+(?:\.\d+)?) ?(hours?|hrs?|h|minutes?|mins?)\b/);
    if (action === 'mow' && !tr && !dur && (!dt || /\b(now|right now|today)\b/.test(t))) {
      // "go mow #5 rough" → now (to the quarter hour) for 2 hours, or "for 3 hours"
      const q = new Date(now); q.setMinutes(Math.floor(q.getMinutes() / 15) * 15, 0, 0);
      const len = forLen ? Math.round(Number(forLen[1]) * (/^m/.test(forLen[2]) ? 1 : 60)) : 120;
      start = q; end = new Date(q.getTime() + len * 60000);
      if (!forLen) notes.push('No time given, so I set now for 2 hours. Say “for 3 hours” or “until noon” to change it.');
      return { raw: raw.trim(), action, category, reason: reason || null, targets, start: start.toISOString(), end: end.toISOString(), notes, understood: !!(targets.zoneRefs && targets.zoneRefs.length) || !!targets.names.length };
    }
    if (!tr && forLen && !(dur && dur.weekend) && (!dt || /\b(now|right now|today)\b/.test(t))) {
      // "park Range 1 for 2 hours", "park all mowers now for 3 hours" → starts now
      const q = new Date(now); q.setSeconds(0, 0);
      start = q; end = new Date(q.getTime() + Math.round(Number(forLen[1]) * (/^m/.test(forLen[2]) ? 1 : 60)) * 60000);
    } else if (dur && dur.weekend) {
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
    return { raw: raw.trim(), action, category, reason: reason || null, targets, start: start.toISOString(), end: end.toISOString(), notes, understood: !!(dt || tr || dur || forLen || category || (targets.zoneRefs && targets.zoneRefs.length)) };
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
      schedPaused: cfg.sc && cfg.sc.paused != null ? Number(cfg.sc.paused) : null, schedEnabled: cfg.sc && cfg.sc.enabled != null ? !!cfg.sc.enabled : null,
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
      caps: Array.isArray(p.capabilities) ? p.capabilities.slice() : [],
      capsAvail: Array.isArray(p.capabilities_available) ? p.capabilities_available.slice() : [], // unlocked by a firmware update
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
    if (tg.zoneRefs && tg.zoneRefs.length) return tg.zoneRefs.filter((r) => r.map === m.map).map((r) => r.id);
    if (tg.zoneNames && tg.zoneNames.length) return (m.zones || []).filter((z) => tg.zoneNames.includes(z.name)).map((z) => z.id);
    return tg.zones || [];
  }
  function matchMowers(order, mowers) {
    const tg = order.targets;
    return mowers.filter((m) => {
      if (order.scopeOwner && String(m.owner) !== String(order.scopeOwner)) return false;
      if (((tg.zoneRefs && tg.zoneRefs.length) || (tg.zoneNames && tg.zoneNames.length)) && !zoneIdsFor(order, m).length) return false; // that zone isn't on this mower's map
      if (tg.all) return true;
      return tg.names.includes(m.name) || tg.models.includes(m.model) || tg.owners.includes(m.owner);
    });
  }

  /**
   * Mow orders: which mower goes where. On each map with a target zone, the mowers you named, else the mowers
   * that normally mow those zones, else every mower on that map. A named mower with no zone mows its usual zones.
   */
  function mowersForMow(order, mowers) {
    const tg = order.targets; const refs = tg.zoneRefs || [];
    const inScope = (m) => !order.scopeOwner || String(m.owner) === String(order.scopeOwner);
    const named = (m) => tg.names.includes(m.name) || tg.models.includes(m.model);
    const out = [];
    if (!refs.length) {
      mowers.filter((m) => inScope(m) && named(m) && m.map).forEach((m) => {
        const zs = [...new Set(m.slots.flatMap((s) => s.zones))];
        out.push({ mower: m, zones: zs.length ? zs : (m.zones || []).map((z) => z.id) });
      });
      return out;
    }
    for (const mk of [...new Set(refs.map((r) => r.map))]) {
      const ids = refs.filter((r) => r.map === mk).map((r) => r.id);
      let c = mowers.filter((m) => m.map === mk && inScope(m));
      if (tg.names.length || tg.models.length) c = c.filter(named);
      else {
        const usual = c.filter((m) => m.slots.some((s) => s.zones.some((z) => ids.includes(z))));
        if (usual.length) c = usual;
        else { // nobody mows that zone yet: prefer the mower(s) already working the same hole ("05 Rough L" → whoever mows "05 Rough")
          const holes = new Set(refs.filter((r) => r.map === mk).map((r) => (parseZoneName(r.name) || {}).hole).filter(Boolean));
          const sameHole = holes.size ? c.filter((m) => m.slots.some((s) => s.zones.some((z) => { const zz = (m.zones || []).find((x) => x.id === z); const pc = zz && parseZoneName(zz.name || ''); return pc && holes.has(pc.hole); }))) : [];
          if (sameHole.length) c = sameHole;
        }
      }
      c.forEach((m) => out.push({ mower: m, zones: ids }));
    }
    return out;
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
    const night = r.e < r.s; // window runs past midnight
    const days = d === '0,1,2,3,4,5,6' ? (night ? 'every night' : 'every day') : d === '1,2,3,4,5' ? 'every weekday' : night && d === '0,1,2,3,4' ? 'Sun–Thu nights' : night && d === '5,6' ? 'Fri & Sat nights' : d === '0,6' ? 'every weekend day' : 'every ' + r.days.map((x) => DAYNAMES[x]).join('/') + (night ? ' night' : '');
    const time = r.s === 0 && r.e === 1440 ? 'all day' : `${minToClock(r.s)}–${minToClock(r.e)}`;
    return `${days} ${time}${r.until ? ' until ' + addDays(new Date(r.until), -1).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}`;
  }

  function planOrder(order, mowers, now = new Date()) {
    const wins = order.repeat ? orderWindows(order, now, addDays(now, 7)) : [{ s: new Date(order.start), e: new Date(order.end) }];
    if (order.action === 'mow') {
      const rows = mowersForMow(order, mowers).map(({ mower: m, zones }) => {
        const conflicts = [];
        for (const w of wins) for (const sl of m.slots) { if (!sl.enabled) continue; for (const o of occurrences(sl, w.s, w.e)) conflicts.push({ slot: sl, from: o.a, to: o.b, overlapMin: Math.round((Math.min(o.b, w.e) - Math.max(o.a, w.s)) / 60000) }); }
        return { mower: m, mowZones: zones, conflicts, minutesBlocked: conflicts.reduce((a, c) => a + c.overlapMin, 0), mowMinutes: wins.reduce((a, w) => a + Math.round((w.e - w.s) / 60000), 0) };
      });
      return { kind: 'mow', mowers: rows.length, affected: rows.length, minutesBlocked: rows.reduce((a, r) => a + r.minutesBlocked, 0), rows };
    }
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
    // Mow windows first, then parks: a park (irrigation, event…) always wins over a mow request.
    const ordered = windows.filter((w) => w.kind === 'mow').concat(windows.filter((w) => w.kind !== 'mow'));
    for (const w of ordered) {
      if (w.kind === 'mow') {
        // Pause whatever these mowers would otherwise do in the window, then add a one-off slot on the target zones.
        slots = carveSchedule({ slots }, [{ start: w.start, end: w.end, uuids: w.uuids, zones: [] }]).slots;
        const tpl = (baseline.slots || []).find((s) => w.uuids.includes(s.product_item)) || (baseline.slots || [])[0] || {};
        for (const u of w.uuids) {
          for (let a = new Date(w.start); a < w.end;) {
            const mid = addDays(startOfDay(a), 1); const b = w.end < mid ? w.end : mid; // split at midnight
            const dur = Math.round((b - a) / 60000) * 60;
            if (dur >= 15 * 60) slots.push({ enabled: true, product_item: u, day: a.getDay(), starts_at: Math.round((a - startOfDay(a)) / 60000) * 60, duration: dur, zones: (w.zones || []).slice(), zones_type: tpl.zones_type || 'mowing', operations: tpl.operations || [1], zones_ordered: !!tpl.zones_ordered, border_cut: false });
            a = b;
          }
        }
        continue;
      }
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
    const zoneTxt = t.zoneLabel || (t.zoneNames && t.zoneNames.length ? t.zoneNames.join(', ') : t.zones.length ? 'zone ' + t.zones.join(', ') : '');
    const when = o.repeat ? repeatText(o.repeat) : fmtWindow(new Date(o.start), new Date(o.end));
    if (o.action === 'mow') return `MOW ${zoneTxt || 'usual zones'}${t.names.length || t.models.length ? ' with ' + [...t.names, ...t.models].join(', ') : ''} · ${when}${o.reason ? ' · ' + o.reason : ''}`;
    if (o.action !== 'resume' && zoneTxt) return `KEEP OFF ${zoneTxt}${t.all ? '' : ' (' + who + ')'} · ${when}${o.reason ? ' · ' + o.reason : ''}`;
    const zones = zoneTxt ? ` (${zoneTxt})` : '';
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
    return { get: (p) => req('GET', p), put: (p, b) => req('PUT', p, b), post: (p, b) => req('POST', p, b || {}) };
  }

  // ---------- Mower commands over Kress's own MQTT link (what the Kress Fleet portal uses) ----------
  // POST /users/{u}/locations/{l}/mqtt → [{ endpoint, client_id, token, signature, expiration, items: { uuid: { command_in, command_out } } }]
  // AWS IoT custom authorizer: username "fleet?x-amz-customauthorizer-signature=<url-encoded sig>&token=<token>".
  // Newer Kress mowers (protocol 1) take { id, uuid, tm, ...command }. Mowing-plan pause: { sc: { paused: minutes } }.
  const MAX_PAUSE_MIN = 1440; // 24 h per command (the longest timer seen on these mowers); longer parks use the schedule
  function mqttUsername(cfg) {
    const sig = String(cfg.signature || ''); const enc = sig.includes('%') ? sig : encodeURIComponent(sig);
    return `fleet?x-amz-customauthorizer-signature=${enc}&token=${cfg.token}&SDK=FleetPlus&Version=${VERSION}`;
  }
  const mqStr = (t) => { const b = new TextEncoder().encode(t); return [b.length >> 8, b.length & 255, ...b]; };
  const mqLen = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return o; };
  const mqPacket = (type, flags, body) => new Uint8Array([(type << 4) | flags, ...mqLen(body.length), ...body]);
  /** Connect, subscribe to the mower's replies, publish one command (QoS 1), and wait for the mower to report back. */
  function mqttCommand(cfg, topics, message, opts = {}) {
    const WS = opts.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!WS) return Promise.reject(new Error('This browser can’t open a link to the mowers.'));
    const waitMs = opts.waitMs || 12000;
    return new Promise((resolve, reject) => {
      let ws; let buf = new Uint8Array(0); let acked = false; let done = false; let timer = null;
      const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); try { ws.send(new Uint8Array([0xe0, 0])); ws.close(); } catch (e) { /* closed */ } err ? reject(err) : resolve(val); };
      timer = setTimeout(() => (acked ? finish(null, { acked: true, reply: null }) : finish(new Error('The mower link didn’t answer in time.'))), waitMs);
      try { ws = new WS(`wss://${cfg.endpoint}/mqtt`, ['mqtt']); } catch (e) { return finish(e); }
      ws.binaryType = 'arraybuffer';
      ws.onerror = () => finish(new Error('Couldn’t open the link to the mowers.'));
      ws.onclose = () => finish(acked ? null : new Error('The mower link closed before the command was confirmed.'), { acked, reply: null });
      ws.onopen = () => ws.send(mqPacket(1, 0, [...mqStr('MQTT'), 4, 0x82, 0, 60, ...mqStr(cfg.client_id), ...mqStr(mqttUsername(cfg))]));
      ws.onmessage = (ev) => {
        const add = new Uint8Array(ev.data); const nb = new Uint8Array(buf.length + add.length); nb.set(buf); nb.set(add, buf.length); buf = nb;
        for (;;) {
          if (buf.length < 2) return;
          let mult = 1; let len = 0; let i = 1; let b;
          do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
          if (buf.length < i + len) return;
          const type = buf[0] >> 4; const qos = (buf[0] >> 1) & 3; const body = buf.slice(i, i + len); buf = buf.slice(i + len);
          if (type === 2) { // CONNACK
            if (body[1] !== 0) return finish(new Error(`Kress refused the mower link (code ${body[1]}).`));
            ws.send(mqPacket(8, 2, [0, 1, ...mqStr(topics.command_out), 0]));
          } else if (type === 9) { // SUBACK → send the command
            const payload = new TextEncoder().encode(JSON.stringify(message));
            ws.send(mqPacket(3, 2, [...mqStr(topics.command_in), 0, 2, ...payload]));
          } else if (type === 4) { acked = true; } // PUBACK
          else if (type === 3) { // PUBLISH from the mower
            const tl = (body[0] << 8) | body[1]; let off = 2 + tl; if (qos) { ws.send(new Uint8Array([0x40, 2, body[off], body[off + 1]])); off += 2; }
            let msg = null; try { msg = JSON.parse(new TextDecoder().decode(body.slice(off))); } catch (e) { /* not json */ }
            if (msg && acked && (!opts.accept || opts.accept(msg))) return finish(null, { acked: true, reply: msg });
          }
        }
      };
    });
  }
  let msgSeq = 1024 + Math.floor(Math.random() * 5000);
  /** Pause a mower's mowing plan for `minutes` (0 ends a pause). The mower counts it down and resumes on its own. */
  async function pauseMower(api, mower, minutes, opts = {}) {
    const cfgs = await api.post(`/users/${mower.owner}/locations/${mower.location}/mqtt`);
    const list = Array.isArray(cfgs) ? cfgs : (cfgs && cfgs.data) || [];
    const cfg = list.find((c) => c.items && c.items[mower.uuid]);
    if (!cfg) throw new Error(`Kress didn’t give a link for ${mower.name}.`);
    const mins = Math.max(0, Math.min(MAX_PAUSE_MIN, Math.round(minutes)));
    msgSeq = msgSeq >= 65535 ? 1024 : msgSeq + 1;
    const message = { id: msgSeq, uuid: mower.uuid, tm: new Date().toISOString().slice(0, 19) + 'Z', sc: { paused: mins } };
    const r = await mqttCommand(cfg, cfg.items[mower.uuid], message, Object.assign({ accept: (m) => m && m.cfg && m.cfg.sc && m.cfg.sc.paused != null }, opts));
    const echoed = r.reply && r.reply.cfg && r.reply.cfg.sc ? Number(r.reply.cfg.sc.paused) : null;
    // The mower reports the minutes left; allow a minute or two for the round trip.
    const confirmed = echoed != null && (mins === 0 ? echoed === 0 : echoed > 0 && Math.abs(echoed - mins) <= 3);
    return { mower: mower.name, uuid: mower.uuid, minutes: mins, acked: r.acked, echoed, confirmed };
  }
  // ---------- Go-To: send a mower to a spot (maintenance point, "send to me") ----------
  // Kress portal: { cmd: 119 (GoTo), rtk: { goto: [lat, lng] } } and { cmd: 122 (GoToMarker), gotom: { type, id } }.
  // The portal only offers these on mowers whose Kress capabilities include "goto"; the mower plans its own route on its map.
  // Portal enum UT: Ping 0, Start 1, Stop 2, Home 3, FollowBorder 4, Lock 5, Unlock 6, PauseOverBorder 8, SafeGoHome 9, StartOnce 10,
  // BorderCut 101, Resume 102, TransmitPositions 109, GoTo 119, GoToMarker 122.
  const CMD = { start: 1, pause: 2, home: 3, followBorder: 4, goTo: 119, goToMarker: 122 };
  const MARKER_TYPE = { base_station: 1, recovery_point: 2, magnetic_strip: 3, ball_drop_point: 4, maintenance_point: 5 };
  const canGoTo = (m) => !!(m && Array.isArray(m.caps) && m.caps.includes('goto'));
  /** Kress lists Go-To as coming with a firmware update for this mower. */
  const goToAfterUpdate = (m) => !!(m && !canGoTo(m) && Array.isArray(m.capsAvail) && m.capsAvail.includes('goto'));
  async function mowerLink(api, mower) {
    const cfgs = await api.post(`/users/${mower.owner}/locations/${mower.location}/mqtt`);
    const list = Array.isArray(cfgs) ? cfgs : (cfgs && cfgs.data) || [];
    const cfg = list.find((c) => c.items && c.items[mower.uuid]);
    if (!cfg) throw new Error(`Kress didn’t give a link for ${mower.name}.`);
    return cfg;
  }
  /** Send one command to a mower and wait for its next status report. */
  async function sendMowerCommand(api, mower, body, opts = {}) {
    const cfg = await mowerLink(api, mower);
    msgSeq = msgSeq >= 65535 ? 1024 : msgSeq + 1;
    const message = Object.assign({ id: msgSeq, uuid: mower.uuid, tm: new Date().toISOString().slice(0, 19) + 'Z' }, body);
    const r = await mqttCommand(cfg, cfg.items[mower.uuid], message, Object.assign({ accept: (m) => m && m.dat }, opts));
    const dat = r.reply && r.reply.dat;
    return { mower: mower.name, uuid: mower.uuid, acked: r.acked, status: dat ? dat.ls : null, error: dat ? dat.le : null };
  }
  /** Send a mower to [lat, lng] (it must be inside its map's mowing area). */
  function goToMower(api, mower, pt, opts = {}) {
    if (!Array.isArray(pt) || pt.length < 2 || !isFinite(pt[0]) || !isFinite(pt[1])) return Promise.reject(new Error('No spot to send it to.'));
    return sendMowerCommand(api, mower, { cmd: CMD.goTo, rtk: { goto: [Number(Number(pt[0]).toFixed(8)), Number(Number(pt[1]).toFixed(8))] } }, opts);
  }
  /** Send a mower to a marker Kress has on the map (a maintenance point mapped in the Kress app). */
  function goToMarker(api, mower, marker, opts = {}) {
    const type = typeof marker.type === 'number' ? marker.type : MARKER_TYPE[marker.type];
    if (!type || marker.id == null) return Promise.reject(new Error('Unknown map marker.'));
    return sendMowerCommand(api, mower, { cmd: CMD.goToMarker, gotom: { type, id: Number(marker.id) } }, opts);
  }

  /** Can this park be done with the mowers' own timed pause (no schedule edit, nothing to restore)? */
  function pausePlan(order, fleet, now = new Date()) {
    if (!order || order.action !== 'park' || order.repeat) return { ok: false, why: 'Only one-off parks can use the mowers’ own pause.' };
    if (order.targets && order.targets.zoneRefs && order.targets.zoneRefs.length) return { ok: false, why: 'Keeping mowers off certain zones needs a schedule edit.' };
    const start = new Date(order.start); const end = new Date(order.end);
    if (start - now > 10 * 60000) return { ok: false, why: 'It starts later, so Fleet+ edits the schedule ahead of time.' };
    const minutes = Math.ceil((end - Math.max(now.getTime(), start.getTime())) / 60000);
    if (minutes <= 0) return { ok: false, why: 'That window is already over.' };
    if (minutes > MAX_PAUSE_MIN) return { ok: false, why: 'Longer than 24 hours, so Fleet+ edits the schedule.' };
    const ms = matchMowers(order, fleet.mowers);
    if (!ms.length) return { ok: false, why: 'No mowers match.' };
    const off = ms.filter((m) => !m.online);
    if (off.length) return { ok: false, why: `${off.map((m) => m.name).join(', ')} ${off.length > 1 ? 'are' : 'is'} offline, so Fleet+ edits the schedule instead.`, mowers: ms };
    return { ok: true, minutes, mowers: ms };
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
      markers: (L.markers || []).filter((m) => m.type !== 'base_station' && Array.isArray(m.record)).map((m) => ({ id: m.id, type: m.type, name: m.name || null, pos: m.record })),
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

  // ---------- reachability: mowers only drive inside their map's mowing zones ----------
  /** Closest point to p on segment a–b (lat/lng, fine at golf-course scale). */
  function nearestOnSeg(p, a, b) {
    const k = Math.cos(p[0] * Math.PI / 180); const ax = a[1] * k; const ay = a[0]; const bx = b[1] * k; const by = b[0]; const px = p[1] * k; const py = p[0];
    const dx = bx - ax; const dy = by - ay; const L = dx * dx + dy * dy; let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    return [ay + t * dy, (ax + t * dx) / k];
  }
  const centroidOf = (ring) => { let a = 0; let b = 0; ring.forEach((q) => { a += q[0]; b += q[1]; }); return [a / ring.length, b / ring.length]; };
  /** Step `m` metres from p toward q. */
  function stepToward(p, q, m) { const d = distM(p, q); if (!d) return p; const t = Math.min(1, m / d); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
  const inNoGo = (map, pt) => map.exclusions.some((x) => inShape(pt, x.rings));
  /**
   * Where a mower on this map can actually get to near `pt`.
   * → { ok, pt, zone, movedM, inside } — inside = the spot itself is mowable; otherwise pt is the nearest mowable spot (a couple of metres in from the edge).
   */
  function reachablePoint(map, pt, maxMoveM = 150) {
    if (!map || !pt) return { ok: false, why: 'No map.' };
    const zIn = map.zones.find((z) => inShape(pt, z.rings));
    if (zIn && !inNoGo(map, pt)) return { ok: true, pt, zone: zIn, movedM: 0, inside: true };
    let best = null; let bd = Infinity;
    for (const z of map.zones) for (const r of z.rings) {
      const ring = r.outer; if (ring.length < 3) continue;
      const step = ring.length > 2000 ? 3 : 1;
      for (let i = 0; i < ring.length; i += step) { const a = ring[i]; const b = ring[(i + step) % ring.length]; const q = nearestOnSeg(pt, a, b); const d = distM(pt, q); if (d < bd) { bd = d; best = { q, z, r }; } }
    }
    if (!best || bd > maxMoveM) return { ok: false, why: best ? `The nearest mowing area is ${Math.round(bd)} m away.` : 'This map has no mowing zones.', movedM: best ? bd : null };
    // Nudge in from the edge until the point is inside the zone and out of no-go areas
    const c = centroidOf(best.r.outer); let q = best.q;
    for (let m = 1.5; m <= 12; m += 1.5) { const t = stepToward(best.q, c, m); if (inShape(t, best.z.rings) && !inNoGo(map, t)) { q = t; break; } }
    if (!inShape(q, best.z.rings) || inNoGo(map, q)) return { ok: false, why: 'Couldn’t find a mowable spot near there.' };
    return { ok: true, pt: q, zone: best.z, movedM: distM(pt, q), inside: false };
  }
  /** Which active map covers this spot (or comes closest)? */
  function mapForPoint(fleet, pt, maxMoveM = 150) {
    let best = null;
    for (const mp of Object.values(fleet.maps || {})) { const r = reachablePoint(mp, pt, maxMoveM); if (r.ok && (!best || r.movedM < best.r.movedM)) best = { map: mp, r }; }
    return best;
  }
  /** Mowers that can be sent to pt on this map, best first: online, Go-To capable, not mid-error, closest. */
  function rankMowersFor(fleet, mapKey, pt) {
    return (fleet.mowers || []).filter((m) => m.map === mapKey).map((m) => ({ m, d: m.gps ? distM(m.gps, pt) : Infinity }))
      .sort((a, b) => (b.m.online - a.m.online) || (canGoTo(b.m) - canGoTo(a.m)) || (!!a.m.errorCode - !!b.m.errorCode) || (a.d - b.d)).map((x) => Object.assign({ distM: x.d }, x));
  }
  // ---------- maintenance pads: a small zone mowers can be sent to on firmware without Go-To ----------
  const M_PER_DEG = 111320;
  /** Polygon area in m² (shoelace on a local flat projection). */
  function areaM2(ring) {
    if (!ring || ring.length < 3) return 0; const k = Math.cos(ring[0][0] * Math.PI / 180); let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][1] * k * M_PER_DEG) * (ring[i][0] * M_PER_DEG) - (ring[i][1] * k * M_PER_DEG) * (ring[j][0] * M_PER_DEG);
    return Math.abs(a / 2);
  }
  /** Corners of a `size` m square centred on c, turned `rot` degrees clockwise from north (NW, NE, SE, SW at rot 0). */
  function squareAt(c, size, rot = 0) {
    const h = size / 2; const r = rot * Math.PI / 180; const k = Math.cos(c[0] * Math.PI / 180);
    return [[-h, h], [h, h], [h, -h], [-h, -h]].map(([x, y]) => { const e = x * Math.cos(r) + y * Math.sin(r); const n = -x * Math.sin(r) + y * Math.cos(r); return [Number((c[0] + n / M_PER_DEG).toFixed(8)), Number((c[1] + e / (M_PER_DEG * k)).toFixed(8))]; });
  }
  /** Can this square be carved out of one mowing zone? → { ok, zone, why } */
  function padCheck(map, sq) {
    const pts = [...sq, sq.reduce((a, p) => [a[0] + p[0] / sq.length, a[1] + p[1] / sq.length], [0, 0])];
    const z = map.zones.find((x) => pts.every((p) => inShape(p, x.rings)));
    if (!z) return { ok: false, why: map.zones.some((x) => pts.some((p) => inShape(p, x.rings))) ? 'Part of the square is outside the zone. Move it a little further in.' : 'That’s outside the mowing zones. A pad has to sit inside a zone so the mower can drive to it.' };
    if (pts.some((p) => inNoGo(map, p))) return { ok: false, why: 'It overlaps a no-go area.' };
    return { ok: true, zone: z };
  }
  const PAD_NAME = /maint|service|\bpad\b|shop|wash/i;
  /** Find the pad zone on a map: a small zone near the planned spot, or one named like a pad. */
  function findPadZone(map, plan) {
    const cand = map.zones.map((z) => { const r = z.rings[0] && z.rings[0].outer; if (!r || r.length < 3) return null; const a = areaM2(r); return { z, a, c: centroidOf(r) }; }).filter((x) => x && x.a > 0 && x.a <= 250);
    let best = null;
    for (const x of cand) {
      const d = plan && plan.center ? distM(x.c, plan.center) : Infinity; const named = PAD_NAME.test(x.z.kressName || x.z.name || '');
      const score = (d <= 10 ? 10 - d : 0) + (named ? 8 : 0);
      if (score > 0 && (!best || score > best.score)) best = { zone: x.z, areaM2: Math.round(x.a), distM: d === Infinity ? null : Math.round(d * 10) / 10, named, score };
    }
    return best;
  }
  /** Compass bearing in words from a to b, with distance ("14 m north-east"). */
  function bearingText(a, b) {
    const d = distM(a, b); const k = Math.cos(a[0] * Math.PI / 180); const ang = (Math.atan2((b[1] - a[1]) * k, b[0] - a[0]) * 180 / Math.PI + 360) % 360;
    const dirs = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
    return `${Math.round(d)} m ${dirs[Math.round(ang / 45) % 8]}`;
  }
  /** Start mowing these zones now (the portal's Start with zones; no schedule change): { cmd: 1, cut: { z, zo, b } }. */
  function startZones(api, mower, zones, opts = {}) { return sendMowerCommand(api, mower, { cmd: CMD.start, cut: { z: zones.map(Number), zo: 0, b: 0 } }, opts); }
  /** Drive to a zone and trace its edge (the portal's Follow border): { cmd: 4, cut: { z } }. */
  function followBorder(api, mower, zones, opts = {}) { return sendMowerCommand(api, mower, { cmd: CMD.followBorder, cut: { z: zones.map(Number) } }, opts); }
  /** Where a point sits along a ring: { s: metres along the edge, d: metres from the edge, q: nearest edge point, perim }. */
  function arcPos(ring, p) {
    let s = 0; let best = null;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]; const b = ring[(i + 1) % ring.length]; const seg = distM(a, b);
      const q = nearestOnSeg(p, a, b); const d = distM(p, q);
      if (!best || d < best.d) best = { s: s + distM(a, q), d, q };
      s += seg;
    }
    return Object.assign(best || { s: 0, d: Infinity, q: p }, { perim: s });
  }
  /**
   * Plan a trip along a zone's edge to the edge spot nearest `pt` (works on mowers without Go-To).
   * → { zone, ring, target (edge spot), s, perim, fromTargetM (how far the stop is from pt), etaMin (worst case, one lap) }
   */
  function edgePlan(map, pt) {
    const r = reachablePoint(map, pt, 400); if (!r.ok) return { ok: false, why: r.why };
    const z = r.zone; const ring = z.rings.map((x) => x.outer).sort((a, b) => b.length - a.length)[0];
    const a = arcPos(ring, pt);
    return { ok: true, zone: z, ring, target: a.q, s: a.s, perim: a.perim, fromTargetM: distM(pt, a.q), etaMin: Math.ceil(a.perim / 0.45 / 60) };
  }
  /**
   * Has a mower following the edge reached (or just passed) the target? prev/cur are arcPos results for two reports.
   * Near: within `near` m of the target spot. Passed: both reports on the edge and the target lies between them along the shorter way round.
   */
  function edgeArrived(plan, prev, cur, near = 5) {
    if (!cur || cur.d > 8) return false;
    if (distM(cur.q, plan.target) <= near) return true;
    if (!prev || prev.d > 8) return false;
    const P = plan.perim; const fwd = ((cur.s - prev.s) % P + P) % P; const step = Math.min(fwd, P - fwd);
    if (step > P / 3) return false; // a jump across the zone, not travel along the edge
    const t1 = ((plan.s - prev.s) % P + P) % P;
    return fwd <= P - fwd ? t1 <= fwd : (P - t1) % P <= P - fwd;
  }
  /** Stop a mower where it is (the Kress app's Pause button). */
  function stopMower(api, mower, opts = {}) { return sendMowerCommand(api, mower, { cmd: CMD.pause }, opts); }
  /**
   * Keep a link open to a mower and call onStatus(dat) for each report; stop when it returns true, the time runs out, or stop() is called.
   * Resolves { arrived, reports, last }.
   */
  async function watchMower(api, mower, onStatus, opts = {}) {
    const cfg = await mowerLink(api, mower); const topics = cfg.items[mower.uuid];
    const WS = opts.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    if (!WS) throw new Error('This browser can’t open a link to the mowers.');
    return new Promise((resolve) => {
      let ws; let buf = new Uint8Array(0); let done = false; let reports = 0; let last = null; let ping = null;
      const finish = (arrived) => { if (done) return; done = true; clearTimeout(timer); clearInterval(ping); try { ws.send(new Uint8Array([0xe0, 0])); ws.close(); } catch (e) { /* closed */ } resolve({ arrived, reports, last }); };
      const timer = setTimeout(() => finish(false), opts.timeoutMs || 20 * 60000);
      if (opts.signal) opts.signal.stop = () => finish(false);
      try { ws = new WS(`wss://${cfg.endpoint}/mqtt`, ['mqtt']); } catch (e) { return finish(false); }
      ws.binaryType = 'arraybuffer';
      ws.onerror = () => finish(false); ws.onclose = () => finish(false);
      ws.onopen = () => { ws.send(mqPacket(1, 0, [...mqStr('MQTT'), 4, 0x82, 0, 60, ...mqStr(cfg.client_id), ...mqStr(mqttUsername(cfg))])); ping = setInterval(() => { try { ws.send(new Uint8Array([0xc0, 0])); } catch (e) { /* closed */ } }, 30000); };
      ws.onmessage = async (ev) => {
        const add = new Uint8Array(ev.data); const nb = new Uint8Array(buf.length + add.length); nb.set(buf); nb.set(add, buf.length); buf = nb;
        for (;;) {
          if (buf.length < 2) return;
          let mult = 1; let len = 0; let i = 1; let b;
          do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
          if (buf.length < i + len) return;
          const type = buf[0] >> 4; const qos = (buf[0] >> 1) & 3; const body = buf.slice(i, i + len); buf = buf.slice(i + len);
          if (type === 2) { if (body[1] !== 0) return finish(false); ws.send(mqPacket(8, 2, [0, 1, ...mqStr(topics.command_out), 0])); }
          else if (type === 3) {
            const tl = (body[0] << 8) | body[1]; let off = 2 + tl; if (qos) { ws.send(new Uint8Array([0x40, 2, body[off], body[off + 1]])); off += 2; }
            let msg = null; try { msg = JSON.parse(new TextDecoder().decode(body.slice(off))); } catch (e) { /* not json */ }
            if (msg && msg.dat) { reports++; last = msg.dat; try { if (await onStatus(msg.dat)) return finish(true); } catch (e) { /* keep watching */ } }
          }
        }
      };
    });
  }
  /** Where a status report says the mower is ([lat, lng] or null). */
  function datPos(dat) { const g = dat && dat.modules && dat.modules['4G'] && dat.modules['4G'].gps && dat.modules['4G'].gps.coo; return Array.isArray(g) && g.length >= 2 && (g[0] || g[1]) ? [Number(g[0]), Number(g[1])] : null; }
  /**
   * Fleet+ remembers names, points and pads per map id. Kress gives a new map version a new id:
   * find stored keys for maps no longer active on the same location whose zones line up with an active map, and move them over.
   * → [{ from, to, name }]
   */
  const baseMapName = (n) => String(n || '').replace(/\s*\(\d+\)\s*$/, '').trim().toLowerCase();
  function mapCarryOver(stored, fleet, names = {}) {
    const out = []; const active = Object.values(fleet.maps || {});
    const known = new Set(active.map((m) => m.key));
    const oldKeys = [...new Set(stored.filter((k) => k && !known.has(k)))];
    for (const ok of oldKeys) {
      const [u, l] = ok.split('|'); const cands = active.filter((m) => String(m.uid) === u && String(m.lid) === l && !stored.includes(m.key) && (!names[ok] || baseMapName(names[ok]) === baseMapName(m.name)));
      if (cands.length === 1) out.push({ from: ok, to: cands[0].key, name: cands[0].name });
    }
    return out;
  }

  /** Mowers due for a blade change (or close to it). */
  function maintenanceDue(m, warnHrs = 10) {
    if (!m || m.bladeLeftHrs == null) return null;
    if (m.bladeLeftHrs <= 0) return { level: 'due', text: 'Blade life used up' };
    if (m.bladeLeftHrs <= warnHrs) return { level: 'soon', text: `Blade change in ~${m.bladeLeftHrs} h` };
    return null;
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
      if (!o.apply || o.cancelled || (o.action !== 'park' && o.action !== 'mow')) continue;
      if (o.method === 'pause') continue; // done with the mowers' own timed pause: nothing in the schedule to edit or restore
      if (o.action === 'mow') {
        for (const win of orderWindows(o, now, horizon)) {
          for (const { mower: m, zones } of mowersForMow(o, fleet.mowers)) {
            if (!m.map || !zones.length || tzGap(m, win.s)) continue;
            (byMap[m.map] = byMap[m.map] || {})[o.id + '@' + win.s.toISOString() + '|' + m.uuid] = { kind: 'mow', orderId: o.id, start: win.s, end: win.e, uuids: [m.uuid], zones };
          }
        }
        continue;
      }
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
  function describeChange(before, after, fleet, mapKey) {
    const name = (uuid) => { const m = fleet.mowers.find((x) => x.uuid === uuid); return m ? m.name : 'mower'; };
    const map = mapKey && fleet.maps && fleet.maps[mapKey];
    const zn = (id) => { const z = map && (map.zones || []).find((x) => x.id === id); return z ? z.name : 'zone ' + id; };
    const fmt = (s) => { const n = fromMapSlot(s); return `${DAYNAMES[n.day] || '?'} ${minToClock(n.startMin)}–${minToClock(n.startMin + n.durMin)}${n.zones.length ? ' · ' + n.zones.map(zn).join(', ') : ''}`; };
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
    '0.14.0': [
      '🔁 <b>Send mowers without Go-To, no setup.</b> For KR236/236S and older firmware, the send window now offers <b>Send along the edge</b>: Fleet+ uses Kress’s own Follow border on the zone next to your maintenance point (or you), watches the mower’s position, and presses Stop when it reaches the edge spot nearest the point. No pad, no schedule change. Keep Fleet+ open until it stops; there’s a “cancel &amp; send home” link while it drives.',
      '🟦 Maintenance pads are now optional and quicker: Send to the pad uses Kress’s Start with just the pad zone instead of a schedule edit.',
    ],
    '0.13.0': [
      '🟦 <b>Maintenance pads</b> for mowers without Go-To (KR236/236S and older firmware). A wizard walks you through each map: tap where the pad goes, then follow the steps to split a small square off that zone in Kress, name it “Maintenance pad”, and activate. Fleet+ finds it by itself. Then <b>🟦 Send to the pad</b> gives the mower a 30-minute window on just the pad, watches it arrive, and stops it there. Find it under Map → open a map, or More → Maintenance pads.',
      '🔁 When Kress makes a new version of a map, Fleet+ now moves your zone names, maintenance points and pad over to it.',
      '📍 Send to me works on mowers without Go-To too (roughly): it sends the mower to the zone you’re in and stops it within about 10 m of you.',
    ],
    '0.12.1': ['⬆ Mowers whose next Kress firmware brings Go-To now say so (“Go-To comes with a firmware update”), so you know to update them before using maintenance points and send-to-me.'],
    '0.12.0': [
      '🔧 <b>Maintenance points.</b> On the Map, open a map and tap <b>+ Add a point</b>, then tap where mowers should go for a blade change or a wash (shop apron, wash pad, hose bib). Fleet+ checks a mower can actually reach it and moves it to the nearest mowable spot if not. Points you mapped in the Kress app show too.',
      '📍 <b>Send a mower to me.</b> Uses your phone’s location: Fleet+ picks the closest mower on that map and sends it to where you’re standing (or the nearest spot it can reach). On Kress pages it’s in the phone pill’s shortcuts.',
      '🚜 Sending uses Kress’s own Go-To, the same command the Kress portal sends. The mower finds its own way across its map. Kress only switches Go-To on for mowers with newer firmware; until then Fleet+ says so and Send lights up by itself when Kress adds it. Mowers due a blade change show on Overview with one-tap Send buttons.',
    ],
    '0.11.4': [
      '🔄 <b>Updating is now obvious.</b> When a new Fleet+ is out you’ll see a green “Update available” bar with an <b>Update now</b> button (and ↑ on the phone pill). On a computer it updates in place; on a phone it opens the update and shows exactly which buttons to tap. ⚙ Settings shows your version, the latest one, and 🔄 Check for updates.',
    ],
    '0.11.3': [
      '↕ Fixed: on iPhone you couldn’t scroll to the very bottom of Fleet+ screens. The bottom was hidden behind Safari’s toolbar.',
    ],
    '0.11.2': [
      '📱 On phones, Fleet+ is now <b>one small pill</b> at the bottom left that stays clear of Kress’s own map buttons and schedule bar. Tap it for the shortcuts; <b>press and drag</b> it anywhere else, and it stays there. No more error cards over the Kress map (the pill shows the count).',
    ],
    '0.11.1': [
      '🟢 Fleet+ shortcuts on Kress pages now say what each one does, and there’s a red <b>Back to Kress</b> button on every Fleet+ screen.',
    ],
    '0.11.0': [
      '🧭 <b>Take the tour</b>: a one-minute click-through of every screen, on phone and computer. It opens the first time you use Fleet+; replay it from ⚙ Settings (phone: More).',
      '🏷 <b>Name your zones first</b>: the tour starts there, and on a phone <b>Zone names</b> is now at the top of More.',
      '🟢 <b>Fleet+ shortcuts on every Kress page</b> (bottom right), each saying what it does: “⚠ 1 mower needs help”, “🎤 Say an order”, “📋 Park or mow…”, “🗺 Fleet map”, “▦ This week’s mowing”, “Open Fleet+”. Tap <b>hide</b> to tuck them into one button.',
      '🔴 <b>Back to Kress</b>: a red button at the bottom left of every Fleet+ screen takes you straight back to the Kress page you were on.',
      '📍 <b>Stuck tracker map</b> is now first on Issues: bigger, zoomed to where it happened, numbered pins, and a tab for each map.',
      '↕ Fixed: on phones (and the Issues page on computers) you couldn’t scroll to the bottom of some screens.',
    ],
    '0.10.0': [
      '⏸ <b>Parks that start now use the mowers’ own pause.</b> “Park Range 1 for 2 hours for aerification”: Fleet+ tells each mower to pause its mowing plan, and the mower <b>restarts on its own</b> when the time is up. The schedule isn’t touched, so nothing needs putting back, even if every browser is closed. Offline mowers and later windows still use a schedule edit.',
      '⏸ Mowers show <b>“plan paused, 1 h 40 min left”</b> (including pauses set in the Kress app). Cancelling a pause order or saying “resume all mowers” ends the pause right away.',
      '🕐 “park … for 2 hours” and “now for 3 hours” now start now (they used to mean all day).',
      '⚠ If Fleet+ can’t update itself, it now says so on screen instead of only in the toolbar pop-up.',
    ],
    '0.9.0': [
      '☁ <b>Runner (beta)</b>: orders keep working with no browser open. A free scheduled job in <b>your own private GitHub repo</b> sends orders to Kress, puts schedules back when they end, and records stuck spots around the clock. Set it up from ⚙ Settings → Runner (about 10 minutes).',
      '🔄 With the runner on, every Fleet+ device connected to it (office computer, phone) shares the same orders.',
    ],
    '0.8.0': [
      '🗣 <b>Name your zones in plain English</b>: ⚙ Settings → 🏷 Zone names → ▶ Start naming. Each zone lights up on the map. Say what it is (“rough on 5 by the bridge up to the green”) and it becomes <code>05 Rough</code> with the nickname “bridge”. Kress keeps its own names.',
      '🧭 <b>Sides of a hole</b>: “mow the north side of 5 rough” picks the zone(s) on that side. Every mow or keep-off preview now shows the zones in orange on the map, so you can check them before you send.',
      '📋 <b>Stuck tracker</b> on Issues: every stuck event pinned where it happened, open / cleared / fixed, the cause logged, and a CSV. <b>Mark a spot fixed</b> and Fleet+ tells you if it comes back.',
      '🔧 <b>Maintenance log</b> for each mower: blade changes, wheels, washes, repairs, firmware, with hours. On the Maintenance page and in the mower panel, with a CSV.',
    ],
    '0.7.0': [
      '🎤 <b>Say it</b>: tap the mic in the <b>Scheduler</b> (or next to the command bar) and speak, e.g. “go mow number five rough” or “park all mowers from three to six a.m. tonight for irrigation”. The plan fills in as you talk; nothing is sent until you confirm.',
      '🚜 <b>Mow orders</b>: “go mow #5 rough”, “mow 12 fairway tonight 8-11pm”, “send Range 2 to the target greens until noon”. Fleet+ adds a one-off run on those zones, pauses that mower’s other runs then, and puts everything back after. Parks (irrigation, events) always win over mows.',
      '🏷 <b>Zone names</b>: name hole zones like <code>05 Rough</code>, <code>05 Rough L</code>, <code>07 Approach</code>, and say “#5 rough”, “5 and 6 rough”, “front nine roughs”, “hole 12”. A new page checks every zone name and lets you add spoken nicknames.',
      '💧 <b>Irrigation lockout</b> panel in the Scheduler: pick the hours, the nights (tonight, every night, Sun–Thu), and the whole course, front/back nine or certain holes. On a hole lockout, mowers keep running on the other holes.',
      '✨ The Scheduler previews as you type, and the old Schedule page is now <b>Week</b> (with mow orders in blue).',
    ],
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
    makeApi, pauseMower, pausePlan, mqttCommand, mqttUsername, MAX_PAUSE_MIN, loadFleet, zoneIdsFor, mowersForMow, parseZoneName, conventionName, normalizeSpoken, resolveZones, describeZone, AREA_WORDS, tzOffsetMin, tzGap, desiredWindows, reconcile, describeChange, STATUS_HINT, ERROR_HINT, ERROR_TEXT, STATUS_TEXT, STUCK_CODES, statusText, statusKind,
    recordSnapshot, mergeHistory, clusterStuck, weatherOutlook, placeName, distM, inShape, pool,
    CMD, MARKER_TYPE, canGoTo, goToAfterUpdate, sendMowerCommand, goToMower, goToMarker, reachablePoint, mapForPoint, rankMowersFor, maintenanceDue, areaM2, squareAt, padCheck, findPadZone, bearingText, stopMower, startZones, followBorder, arcPos, edgePlan, edgeArrived, watchMower, datPos, mapCarryOver,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  else G.FleetPlusCore = core;
})(typeof globalThis !== 'undefined' ? globalThis : this);
