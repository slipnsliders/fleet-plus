// ==UserScript==
// @name         Fleet+ for Kress Fleet
// @namespace    slipnsliders.fleetplus
// @version      0.14.0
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
  const DEFAULTS = { orders: [], maps: {}, scopeOwner: '', author: '', events: [], history: [], autoOpen: true, templates: [], alerts: true, notes: {}, features: {}, seenVersion: '', hiddenCards: {}, stackFolded: false, fabMini: false, fabPos: null, latestVer: null, latestAt: 0, problemsOnly: false, zoneAliases: {}, zoneLabels: {}, irrigation: null, issueLog: {}, spotFixes: [], service: {}, runner: null, tourDone: false, mpoints: {}, pads: {}, mapNames: {}, trips: [] };
  const feat = (k) => (S.features && k in S.features ? S.features[k] : FEATURE_DEFAULTS[k]) !== false;
  let S = Object.assign({}, DEFAULTS);
  let mapsDirty = false;
  /** Save without clobbering what the background worker wrote meanwhile. */
  async function persist() {
    const fresh = Object.assign({}, DEFAULTS, await rawLoad());
    const out = Object.assign({}, fresh, { orders: S.orders, scopeOwner: S.scopeOwner, author: S.author, autoOpen: S.autoOpen, templates: S.templates || [], alerts: S.alerts !== false, notes: S.notes || {}, features: S.features || {}, seenVersion: S.seenVersion || '', hiddenCards: S.hiddenCards || {}, stackFolded: !!S.stackFolded, fabMini: !!S.fabMini, fabPos: S.fabPos || null, latestVer: S.latestVer || null, latestAt: S.latestAt || 0, problemsOnly: !!S.problemsOnly, zoneAliases: S.zoneAliases || {}, zoneLabels: S.zoneLabels || {}, irrigation: S.irrigation || null, issueLog: S.issueLog || {}, spotFixes: S.spotFixes || [], service: S.service || {}, runner: S.runner || null, tourDone: !!S.tourDone, mpoints: S.mpoints || {}, pads: S.pads || {}, mapNames: S.mapNames || {}, trips: (S.trips || []).slice(-30) });
    out.history = C.mergeHistory(fresh.history, S.history);
    const evs = {}; [...(fresh.events || []), ...(S.events || [])].forEach((e) => { evs[e.at + e.text] = e; });
    out.events = Object.values(evs).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 200);
    if (mapsDirty) { out.maps = S.maps; mapsDirty = false; }
    S = Object.assign(S, { history: out.history, events: out.events, maps: out.maps });
    await rawSave(out);
    if (runnerOn()) { const sig = JSON.stringify(S.orders); if (sig !== lastPushedSig && !pushingOrders) { lastPushedSig = sig; pushingOrders = true; pushOrders('orders updated', { dispatch: false }).catch((e) => { runnerErr = e.message; S.runner.unsent = true; lastPushedSig = ''; }).finally(() => { pushingOrders = false; }); } }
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
  let trk = { map: '', mower: '', days: 30, status: 'all', sel: null, open: null, fixOpen: null }; // stuck tracker filters
  let padWiz = null; // { map, step: 1|2|3, center, size, rot, found, msg }
  let mpPlace = null; let mpPending = null; // maintenance point: map being placed on / spot waiting for a name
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

  // ---------- ☁ Fleet+ runner: a scheduled job in the user's private GitHub repo sends/restores orders with no browser open ----------
  const RUNNER_WF = 'fleet-plus-runner.yml';
  let lastPushedSig = ''; let pushingOrders = false;
  let updProblem = null; // set by updater.js when a new version can't take effect (e.g. Fleet+ loaded from another folder)
  let runnerEngine = null; let runnerErr = null; let runnerPulledHist = 0; let runnerWait = null;
  const runnerOn = () => !!(S.runner && S.runner.on && S.runner.repo && S.runner.token);
  const runnerLinked = () => !!(S.runner && S.runner.repo && S.runner.token);
  async function gh(path, opt = {}) {
    const r = await fetch('https://api.github.com/repos/' + S.runner.repo + path, { method: opt.method || 'GET', cache: 'no-store',
      headers: Object.assign({ Authorization: 'Bearer ' + S.runner.token, Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, opt.body ? { 'Content-Type': 'application/json' } : {}),
      body: opt.body ? JSON.stringify(opt.body) : undefined });
    if (r.status === 404 && opt.allow404) return null;
    if (!r.ok) { let m = ''; try { m = (await r.json()).message || ''; } catch (e) { /* none */ } throw new Error(`GitHub ${r.status}${m ? ': ' + m : ''}`); }
    if (r.status === 204) return {};
    return opt.raw ? r.text() : r.json();
  }
  const b64 = (t) => btoa(unescape(encodeURIComponent(t)));
  const unb64 = (t) => decodeURIComponent(escape(atob(String(t).replace(/\n/g, ''))));
  async function ghRead(file) {
    const j = await gh('/contents/state/' + file, { allow404: true }); if (!j) return null;
    const txt = j.content && j.encoding === 'base64' ? unb64(j.content) : await gh('/contents/state/' + file, { raw: true });
    try { return JSON.parse(txt); } catch (e) { return null; }
  }
  async function ghWrite(file, data, message) {
    for (let i = 0; i < 3; i++) {
      const cur = await gh('/contents/state/' + file, { allow404: true });
      try { return await gh('/contents/state/' + file, { method: 'PUT', body: { message, content: b64(JSON.stringify(data, null, 2) + '\n'), sha: cur ? cur.sha : undefined } }); } catch (e) { if (!/GitHub (409|422)/.test(e.message) || i === 2) throw e; }
    }
  }
  async function ghDispatch(mode = 'run') { const repo = await gh(''); await gh(`/actions/workflows/${RUNNER_WF}/dispatches`, { method: 'POST', body: { ref: repo.default_branch, inputs: { mode } } }); return new Date(); }
  /** Merge orders from the runner repo (other devices) with ours: union by id; a cancel wins; otherwise the newer edit wins. */
  function mergeOrders(local, remote) {
    const by = {}; const stamp = (o) => new Date(o.edited || o.created || 0).getTime();
    (remote || []).forEach((o) => { by[o.id] = o; });
    (local || []).forEach((o) => { const r = by[o.id]; if (!r) { if (!S.runner.lastPull || stamp(o) > new Date(S.runner.lastPull).getTime() - 60000 || !S.runner.synced) by[o.id] = o; return; } if (o.cancelled && !r.cancelled) by[o.id] = o; else if (!r.cancelled && stamp(o) > stamp(r)) by[o.id] = o; });
    return Object.values(by).sort((a, b) => new Date(a.created || 0) - new Date(b.created || 0));
  }
  async function pullRunner({ history = false } = {}) {
    if (!runnerLinked()) return;
    try {
      runnerEngine = await ghRead('engine.json'); runnerErr = null;
      if (runnerOn()) {
        const doc = await ghRead('orders.json');
        if (doc) { S.orders = mergeOrders(S.orders, doc.orders || []); S.runner.paused = !!doc.paused; }
        S.runner.lastPull = new Date().toISOString(); S.runner.synced = true;
      }
      if ((history || Date.now() - runnerPulledHist > 30 * 60000) && feat('history')) {
        const h = await ghRead('history.json'); if (Array.isArray(h)) S.history = C.mergeHistory(S.history || [], h); runnerPulledHist = Date.now();
      }
    } catch (e) { runnerErr = e.message; }
  }
  async function pushOrders(why, { dispatch = true } = {}) {
    const doc = { orders: S.orders, paused: !!(S.runner && S.runner.paused), force: (S.runner && S.runner.force) || [], by: S.author || '', at: new Date().toISOString() };
    await ghWrite('orders.json', doc, `Fleet+: ${why}${S.author ? ' (' + S.author + ')' : ''}`);
    S.runner.lastPull = doc.at; S.runner.unsent = false; lastPushedSig = JSON.stringify(S.orders);
    if (dispatch) { const t = await ghDispatch('run'); waitForRunner(t); }
  }
  /** After a dispatch, check the runner's result for a few minutes and show it. */
  function waitForRunner(since, mode = 'run') {
    runnerWait = { since: since.toISOString(), mode, tries: 0 }; render();
    const tick = async () => {
      if (!runnerWait) return; runnerWait.tries++;
      try { runnerEngine = await ghRead('engine.json'); } catch (e) { runnerErr = e.message; }
      const lr = runnerEngine && runnerEngine.lastRun;
      if (lr && new Date(lr.at) >= new Date(new Date(runnerWait.since).getTime() - 30000) && (mode === 'any' || lr.mode === runnerWait.mode)) {
        const res = (lr.results || []).filter((x) => x.kind === 'apply' || x.kind === 'restore');
        banner = lr.ok ? { cls: 'ok', text: `☁ Runner ${lr.mode === 'check' ? 'sign-in check passed' : res.length ? res.map((x) => `${x.kind === 'apply' ? 'sent changes to' : 'restored'} ${x.map}`).join(' · ') : 'ran: nothing to change'}` } : { cls: 'bad', text: '☁ Runner: ' + lr.steps.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`).join(' · ') };
        runnerWait = null; if (lr.ok && lr.mode === 'run') { try { fleet = await loadAll(); } catch (e) { /* keep */ } } render(); return;
      }
      if (runnerWait.tries > 16) { banner = { cls: 'warn', text: '☁ The runner hasn’t reported back yet (GitHub can take a few minutes to start it). Check ⚙ Settings → Runner later.' }; runnerWait = null; render(); return; }
      setTimeout(tick, 15000); render();
    };
    setTimeout(tick, 20000);
  }

  async function refresh({ sync = true } = {}) {
    loading = true; loadError = null; render();
    try {
      S = Object.assign({}, DEFAULTS, await rawLoad());
      fleet = await loadAll();
      if (!S.author && fleet.actor) S.author = [fleet.actor.name, fleet.actor.surname].filter(Boolean).join(' ');
      if (feat('history')) C.recordSnapshot(S, fleet);
      checkLatest(false).then(() => { if (updAvailable()) render(); });
      if (runnerLinked()) { await pullRunner(); if (runnerOn() && S.runner.unsent) { try { await pushOrders('retry unsent orders'); } catch (e) { runnerErr = e.message; } } lastPushedSig = JSON.stringify(S.orders); }
      if (sync && fleet.mode === 'fleet') await syncSchedules();
      await persist();
    } catch (e) { loadError = e.message || String(e); }
    loading = false; render(); ensureTripWatches();
    if (fleet && feat('weather')) loadWeather();
    renderStack();
    if (fleet && app.classList.contains('open')) maybeWhatsNew();
  }

  async function syncSchedules() {
    if (runnerOn()) return; // the runner sends and restores; this device only plans
    const pending = (S.orders || []).some((o) => o.apply && !o.cancelled) || Object.keys(S.maps || {}).length;
    if (!pending) return;
    try {
      const res = await withLock(() => C.reconcile({ api, fleet, state: S })); mapsDirty = true;
      const changed = res.filter((r) => r.kind === 'apply' || r.kind === 'restore');
      changed.forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const conflicts = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      if (changed.length) { banner = { cls: 'ok', text: changed.map((r) => `${r.kind === 'apply' ? 'Sent park window to' : 'Restored normal schedule on'} ${r.mapName}`).join(' · ') }; fleet = await loadAll(); }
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
  .fabs{position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483646;display:flex;flex-direction:column;gap:7px;align-items:flex-end;max-width:calc(100vw - 32px);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .kback{position:fixed;left:236px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:6;display:flex;align-items:center;gap:8px;background:#d6001c;color:#fff;border:0;border-radius:24px;padding:9px 16px 9px 10px;font:700 14px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.28);cursor:pointer}
  .kback:hover{background:#b00017}.kback img{width:22px;height:22px;border-radius:5px;background:#fff;padding:2px;box-sizing:border-box;object-fit:contain}.kback img.none{display:none}.kback .arr{font-size:16px}
  @media (max-width:819px){.kback{left:12px;bottom:calc(68px + env(safe-area-inset-bottom));padding:8px 14px 8px 9px}}
  .fcap{font-size:12px;font-weight:700;color:#fff;background:rgba(23,61,34,.85);border-radius:10px;padding:3px 9px;letter-spacing:.02em;display:flex;gap:8px;align-items:center}.fcap button{all:unset;cursor:pointer;opacity:.85;font-weight:700}.fcap button:hover{opacity:1;text-decoration:underline}
  .fchip{background:#fff;color:#1f4d2b;border:1.5px solid #1f4d2b;border-radius:22px;padding:9px 14px;font-size:14px;font-weight:700;box-shadow:0 4px 14px rgba(0,0,0,.2);cursor:pointer;white-space:nowrap;line-height:1.2}
  .fchip:hover{background:#eef4ee}.fchip.primary{background:#1f4d2b;color:#fff;font-size:15px;padding:10px 18px}.fchip.primary:hover{background:#173d22}
  .fchip.bad{background:#c0392b;border-color:#c0392b;color:#fff}.fchip.min{padding:9px 11px;color:#6b756b;border-color:#c9d0c6}
  .fchip .sub{font-weight:500;opacity:.8;margin-left:4px}
  .fabs.phonefab{right:auto;left:12px;bottom:calc(96px + env(safe-area-inset-bottom));align-items:flex-start;touch-action:none}
  .fabs.phonefab .fchip.pill{background:#1f4d2b;color:#fff;border-color:#fff;padding:8px 12px;font-size:14px;box-shadow:0 3px 10px rgba(0,0,0,.3);touch-action:none;user-select:none;-webkit-user-select:none}
  .fabs.phonefab .fchip.pill.on{background:#173d22}
  .fabs.phonefab .fmenu{display:flex;flex-direction:column;gap:6px;align-items:flex-start;background:rgba(255,255,255,.96);border-radius:16px;padding:8px;box-shadow:0 8px 28px rgba(0,0,0,.28)}
  .fabs.phonefab .fmenu .fchip{box-shadow:none}.fabs.phonefab .fmenu .fcap{background:none;color:#6b756b;font-weight:600;padding:2px 4px}
  @media (max-width:600px){.fchip{padding:9px 13px;font-size:14px}.fabs{gap:6px;right:12px}}
  .app{position:fixed;inset:0;z-index:2147483647;background:#f3f5f2;color:#1b1f1b;display:none;font-size:14px}
  .app.open{display:grid;grid-template-columns:220px 1fr;grid-template-rows:100%}
  .side{background:#173d22;color:#dfe9e0;display:flex;flex-direction:column;padding:14px 10px;gap:2px;overflow:auto;height:100%;min-height:0}
  .brand{font-size:19px;font-weight:800;color:#fff;padding:4px 10px 14px}.brand small{font-weight:400;font-size:11px;opacity:.7;margin-left:6px}
  .nav{all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;font-size:14px}
  .nav:hover{background:rgba(255,255,255,.08)}.nav.on{background:#2f6b3e;color:#fff;font-weight:700}
  .nav .ct{margin-left:auto;background:#c0392b;color:#fff;border-radius:999px;font-size:11px;padding:1px 7px;font-weight:700}
  .side .sep{font-size:11px;text-transform:uppercase;letter-spacing:.06em;opacity:.55;padding:14px 10px 4px}
  .side .foot{margin-top:auto;font-size:12px;opacity:.75;padding:10px}
  .side .foot label{display:flex;gap:6px;align-items:center;margin-top:6px;cursor:pointer}
  .main{overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;display:flex;flex-direction:column;min-width:0;min-height:0;height:100%}.content{padding-bottom:80px}
  .top{display:flex;align-items:center;gap:10px;padding:12px 20px;background:#fff;border-bottom:1px solid #e1e5df;position:sticky;top:0;z-index:2}
  .top h1{font-size:18px;margin:0;flex:1}.content{padding:18px 20px;flex:1}
  .btn{border:0;border-radius:9px;padding:9px 14px;font-size:14px;font-weight:600;cursor:pointer;background:#1f4d2b;color:#fff}
  .btn.ghost{background:#eef1ed;color:#1f4d2b}.btn.danger{background:#fde0de;color:#a3261b}.btn.sm{padding:6px 10px;font-size:13px}.btn:disabled{opacity:.45;cursor:not-allowed}
  .card{background:#fff;border:1px solid #e1e5df;border-radius:12px;padding:14px;margin-bottom:12px}
  .muted{color:#6b756b;font-size:13px}.fchip.upd{background:#2f8a46;color:#fff;border-color:#2f8a46}.banner.upd{background:#e8f5ea;border:2px solid #2f8a46;color:#173d22}.tspot{position:fixed;border-radius:10px;border:3px solid #f0b429;z-index:2147483600;pointer-events:none}.tdim{position:fixed;background:rgba(10,20,12,.5);z-index:2147483600}.tcard{position:fixed;z-index:2147483601;background:#fff;border-radius:14px;padding:14px 16px;box-shadow:0 12px 40px rgba(0,0,0,.35);font-size:15px;line-height:1.45;color:#1b1f1b}.tcard .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.zmaps{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,420px));gap:10px}.svcform{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}.svcform .svcNote{flex:1;min-width:180px}.svcform .svcHrs{width:96px}.svc{display:flex;gap:8px;align-items:flex-start;justify-content:space-between;padding:6px 0;border-bottom:1px solid #e6ebe6}.svc button{border:0;background:none;color:#9aa39a;cursor:pointer}.trkgrid{display:grid;grid-template-columns:minmax(320px,1.25fr) minmax(300px,1fr);gap:12px;align-items:start}@media(max-width:900px){.trkgrid{grid-template-columns:1fr}}.trkmap{padding:12px;border:2px solid #1f4d2b}@media(min-width:901px){.trkmap{position:sticky;top:8px}}.trkmap .svgwrap svg{min-height:300px;background:#eef6ef;border-radius:8px}.trklegend{display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:8px;font-size:14px;font-weight:600}.trklegend i{display:inline-block;width:14px;height:14px;border-radius:50%;margin-right:5px;vertical-align:-2px;border:2px solid #fff;box-shadow:0 0 0 1px #ccc}.trklist{max-height:640px;overflow:auto}.trk{padding:9px 14px;border-bottom:1px solid #e6ebe6;cursor:pointer}.trk.sel{background:#fff6e8}.trk:last-child{border-bottom:0}.trkform{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;cursor:default}.trkform input[type=text],.trkform #trkNote{flex:1;min-width:160px}.trkf select{max-width:200px}.walkgrid{display:grid;grid-template-columns:minmax(260px,1.1fr) 1fr;gap:16px;margin-top:10px}@media(max-width:820px){.walkgrid{grid-template-columns:1fr}}.irr summary{cursor:pointer;list-style:none;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.irr summary::-webkit-details-marker{display:none}.irrgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin-top:10px}.irrgrid label{display:flex;flex-direction:column;gap:3px}.irrgrid input,.irrgrid select{width:100%;box-sizing:border-box}.irrsay{margin-top:8px;padding:8px 10px;background:#eef4fb;border-radius:8px;color:#1d4f80;font-size:14px}.chip.sel{background:#1f4d2b;color:#fff;border-color:#1f4d2b}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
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
  .svgwrap{background:#e9efe6;border-radius:10px;overflow:hidden}.padmap .svgwrap svg,.padgrid .svgwrap svg{max-height:56vh;max-height:56dvh}.sendmap .svgwrap svg{max-height:38vh;max-height:38dvh}.steps{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}.steps span{padding:4px 10px;border-radius:999px;background:#eef1ec;color:#6b746b;font-size:13px}.steps span.on{background:#1d5fa8;color:#fff}.steps span.done{background:#d8ecd9;color:#1f4d2b}.okbox{background:#e8f5ea;border:1px solid #a9d4b0;color:#1f4d2b;border-radius:8px;padding:8px 10px;margin:6px 0}.padgrid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:16px}@media(max-width:820px){.padgrid{grid-template-columns:1fr}}.padsteps{margin:0 0 8px;padding-left:20px}.padsteps li{margin-bottom:8px}.corners{background:#f4f6f3;padding:8px;border-radius:6px;font-size:12px;overflow:auto}.padline{margin:6px 0;display:flex;align-items:center;gap:6px;flex-wrap:wrap}.padalt{background:#eef4fb;border:1px solid #c9dcf2;border-radius:8px;padding:8px 10px;margin:8px 0;font-size:13.5px}.svgwrap.placing svg{cursor:crosshair;outline:3px solid #1d5fa8;outline-offset:-3px;border-radius:10px}.placehint{margin-top:10px;background:#e6f0fb;border:1px solid #9cc0ea;color:#123d6b;padding:8px 12px;border-radius:8px}.mpbox{margin-top:14px;border-top:1px solid #e3e8e1;padding-top:10px}.mpform{background:#f4f8fd;border:1px solid #c9dcf2;border-radius:8px;padding:10px;margin:8px 0}.mprow{display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid #eef1ec;flex-wrap:wrap}.mpdot{width:28px;height:28px;border-radius:50%;background:#1d5fa8;display:inline-flex;align-items:center;justify-content:center;font-size:14px;flex:none}.mpdot.k{background:#1b1f1b}.infobox{background:#fff7e6;border:1px solid #f0d199;color:#5c4210;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:13.5px}.infobox a{color:#8a5a00}.svgwrap svg{display:block;width:100%;height:auto;max-height:72vh;max-height:72dvh}
  .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:12px}
  .legend{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#556;margin:8px 0}.legend span{display:flex;align-items:center;gap:5px}
  .sched{display:grid;grid-template-columns:160px repeat(7,1fr);gap:0;font-size:12px}
  .sched .h{font-weight:700;padding:6px 4px;border-bottom:1px solid #e1e5df;position:sticky;top:57px;background:#f3f5f2;z-index:1}
  .sched .n{padding:6px 4px;border-bottom:1px solid #eceeea;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .sched .c{position:relative;border-bottom:1px solid #eceeea;border-left:1px solid #eceeea;height:30px;background:repeating-linear-gradient(90deg,transparent 0 calc(25% - 1px),#f0f2ef calc(25% - 1px) 25%)}
  .sched .s{position:absolute;top:6px;bottom:6px;background:#7cc48f;border-radius:3px}.sched .p{position:absolute;top:2px;bottom:2px;background:repeating-linear-gradient(45deg,rgba(192,57,43,.55) 0 4px,rgba(192,57,43,.25) 4px 8px);border-radius:3px}
  .sched .now{position:absolute;top:0;bottom:0;width:2px;background:#c0392b}.sched .mh{grid-column:1/-1;font-weight:700;padding:10px 4px 4px;color:#1f4d2b}
  .drawer{position:fixed;top:0;right:0;bottom:0;width:min(440px,100vw);background:#fff;box-shadow:-8px 0 24px rgba(0,0,0,.2);z-index:5;overflow:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:16px;padding-bottom:calc(40px + env(safe-area-inset-bottom))}
  .kv{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin:10px 0}.kv div{background:#f3f5f2;border-radius:8px;padding:8px}.kv b{display:block;font-size:16px}
  .tabs{display:none}
  .stack{position:fixed;right:16px;bottom:70px;z-index:2147483646;display:flex;flex-direction:column;gap:8px;align-items:flex-end;max-width:min(340px,calc(100vw - 32px))}
  .scard{background:#fff;border:1px solid #e1e5df;border-left:4px solid #c0392b;border-radius:10px;padding:9px 30px 9px 12px;box-shadow:0 4px 14px rgba(0,0,0,.18);font-size:13px;position:relative;cursor:pointer;width:100%;color:#1b1f1b}
  .scard.order{border-left-color:#d98c1f}.scard b{display:block;font-size:14px}.scard .x{position:absolute;right:8px;top:6px;border:0;background:none;font-size:15px;cursor:pointer;color:#6b756b}
  .stackbar{border:0;background:#1b1f1b;color:#fff;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
  .fchip .ct{background:#c0392b;border-radius:999px;padding:1px 7px;margin-left:6px;font-size:12px}
  .modalbg{position:fixed;inset:0;background:rgba(0,0,0,.35);z-index:6;display:flex;align-items:center;justify-content:center;padding:16px}
  .modal{background:#fff;border-radius:14px;max-width:620px;width:100%;max-height:85vh;max-height:85dvh;overflow:auto;overscroll-behavior:contain;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.3)}
  .modal h3{margin:0 0 8px;font-size:18px;color:#1f4d2b}.modal li{margin:6px 0;font-size:14px}
  .chipx{display:inline-block;border-radius:999px;padding:1px 7px;font-size:11px;font-weight:700;margin:2px 4px 0 0;background:#fff1d6;color:#8a5a00}
  .chipx.r{background:#fde0de;color:#a3261b}.chipx.g{background:#eef1ed;color:#445}
  .note{background:#fff8d6;border:1px solid #f0e0a0;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:13px;display:flex;gap:8px;align-items:flex-start}
  .note span{flex:1;white-space:pre-wrap}.note button{border:0;background:none;cursor:pointer;color:#8a5a00}
  .cmdrow{display:flex;gap:8px;align-items:stretch;margin-top:8px}.cmdrow textarea{flex:1;font-size:17px;min-height:58px}
  .mic{flex:none;width:58px;border:0;border-radius:12px;background:#1f4d2b;color:#fff;font-size:22px;cursor:pointer}.mic.sm{width:40px;height:38px;font-size:17px;border-radius:9px}
  .mic.on{background:#c0392b;animation:fpPulse 1s infinite}@keyframes fpPulse{50%{opacity:.55}}
  .zchip{display:inline-block;background:#e1ecfb;color:#1d4f91;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:600;margin:2px 4px 2px 0}
  .pill.mow{background:#e1ecfb;color:#1d4f91}
  .sched .mw{position:absolute;top:2px;bottom:2px;background:rgba(59,125,216,.42);border:1px solid #3b7dd8;border-radius:3px}
  .sw{display:flex;gap:10px;align-items:flex-start;margin-top:12px;flex-wrap:nowrap;cursor:pointer}.sw input{flex:none}
  .hc{display:grid;grid-template-columns:22px 1fr;gap:6px 8px;font-size:14px;margin:8px 0}
  @media (max-width:819px){
    .mic{width:64px;font-size:26px}.cmdrow textarea{font-size:17px}
    .app.open{display:flex;flex-direction:column}.main{height:auto;flex:1 1 0;min-height:0}.side{display:none}.top{padding:10px 12px}.content{padding:12px;padding-bottom:calc(110px + env(safe-area-inset-bottom))}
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
  <div class="fabs" id="fab"><button class="fchip primary" data-fgo="overview">Fleet+</button></div>
  <div class="app" id="app">
    <button class="kback" id="kback" title="Close Fleet+ and go back to the Kress Fleet page" aria-label="Back to Kress"><img alt="" id="kbackIcon">Back to Kress</button>
    <aside class="side" id="side"></aside>
    <section class="main"><div class="top" id="top"></div><div class="content" id="content"></div></section>
    <nav class="tabs" id="tabs"></nav>
    <div id="drawerHost"></div>
    <div id="modalHost"></div>
    <div id="tourHost"></div>
  </div>`;
  const $ = (s) => root.querySelector(s);
  const app = $('#app');
  function toggle(force) {
    const open = force != null ? force : !app.classList.contains('open');
    app.classList.toggle('open', open);
    $('#fab').style.display = open ? 'none' : '';
    $('#stack').style.display = open ? 'none' : '';
    if (!open) renderStack();
    if (open && fleet) maybeWhatsNew();
    document.documentElement.style.overflow = open ? 'hidden' : '';
    if (open && !fleet && !loading) refresh();
  }
  // Back to Kress: red floating chip with the Kress site's own icon (from the page itself), or an arrow if there isn't one
  { const ic = $('#kbackIcon'); const l = document.querySelector('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
    ic.src = (l && l.href) || location.origin + '/favicon.ico';
    ic.onerror = () => { ic.classList.add('none'); ic.insertAdjacentHTML('afterend', '<span class="arr">←</span>'); ic.onerror = null; };
    $('#kback').onclick = () => toggle(false); }
  let fabOpen = false; let fabDrag = null; let fabDragged = false;
  const fabEl = $('#fab');
  fabEl.addEventListener('pointerdown', (e) => { const pill = e.target.closest('[data-fgo="menu"]'); if (!pill) return; const r = fabEl.getBoundingClientRect(); fabDrag = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, moved: false }; fabDragged = false; });
  window.addEventListener('pointermove', (e) => {
    if (!fabDrag) return; const dx = e.clientX - fabDrag.x; const dy = e.clientY - fabDrag.y;
    if (!fabDrag.moved && Math.hypot(dx, dy) < 10) return;
    fabDrag.moved = true; fabOpen = false; const w = fabEl.offsetWidth; const h = fabEl.offsetHeight;
    fabEl.style.left = Math.min(Math.max(4, fabDrag.l + dx), innerWidth - w - 4) + 'px'; fabEl.style.top = Math.min(Math.max(4, fabDrag.t + dy), innerHeight - h - 4) + 'px'; fabEl.style.bottom = 'auto'; fabEl.style.right = 'auto';
    e.preventDefault();
  }, { passive: false });
  window.addEventListener('pointerup', () => {
    if (!fabDrag) return; if (fabDrag.moved) { const r = fabEl.getBoundingClientRect(); S.fabPos = { x: r.left / innerWidth, y: r.top / innerHeight }; persist(); fabDragged = true; setTimeout(() => { fabDragged = false; }, 400); renderStack(); }
    fabDrag = null;
  });
  window.addEventListener('pointerdown', (e) => { if (fabOpen && !e.composedPath().includes(fabEl)) { fabOpen = false; renderStack(); } }, true);
  $('#fab').onclick = (e) => {
    const b = e.target.closest('[data-fgo]'); if (!b) return;
    const v = b.dataset.fgo;
    if (v === 'menu') { if (fabDragged) { fabDragged = false; return; } fabOpen = !fabOpen; renderStack(); return; }
    fabOpen = false;
    if (v === 'update') { view = 'settings'; drawer = null; toggle(true); doUpdate(); return; }
    if (v === 'min' || v === 'max') { S.fabMini = v === 'min'; persist(); renderStack(); return; }
    if (v === 'sendme') { view = 'map'; drawer = null; toggle(true); render(); if (fleet) sendToMe('', ''); else toast('Fleet+ is still loading; try again in a moment.'); return; }
    view = v === 'say' ? 'orders' : v; drawer = null; toggle(true); render();
    if (v === 'say') { const c = $('#cmd'); if (c) { c.focus(); startVoice(c); } }
  };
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
  /** Fleet+ zone names (set in the naming walkthrough) shown everywhere in place of Kress's. Kress is never renamed. */
  /** Load the fleet, move Fleet+ data over to new Kress map versions, apply zone names. */
  async function loadAll() {
    const f = await C.loadFleet(api);
    try { carryOver(f); } catch (e) { /* never block loading */ }
    Object.values(f.maps || {}).forEach((mp) => { S.mapNames = S.mapNames || {}; S.mapNames[mp.key] = mp.name; });
    return applyLabels(f);
  }
  function carryOver(f) {
    const keyOf = (k) => k.split('|').slice(0, 3).join('|');
    const stored = [...new Set([...Object.keys(S.zoneLabels || {}).map(keyOf), ...Object.keys(S.mpoints || {}), ...Object.keys(S.pads || {})])];
    const moves = C.mapCarryOver(stored, f, S.mapNames || {});
    moves.forEach(({ from, to, name }) => {
      Object.keys(S.zoneLabels || {}).filter((k) => keyOf(k) === from).forEach((k) => { S.zoneLabels[to + k.slice(from.length)] = S.zoneLabels[k]; delete S.zoneLabels[k]; });
      if (S.mpoints && S.mpoints[from]) { S.mpoints[to] = S.mpoints[from]; delete S.mpoints[from]; }
      if (S.pads && S.pads[from]) { S.pads[to] = Object.assign({}, S.pads[from], { status: S.pads[from].status === 'ready' ? 'check' : S.pads[from].status }); delete S.pads[from]; }
      logEvent(`Kress made a new version of ${name}: moved zone names, maintenance points and pad over`);
      banner = { cls: 'ok', text: `Kress made a new version of ${name}. Fleet+ moved your zone names, maintenance points and pad over to it.` };
    });
    if (moves.length) persist();
    // a pad waiting to be drawn, or carried to a new version: look for it
    Object.entries(S.pads || {}).forEach(([k, p]) => { const mp = f.maps[k]; if (!mp || p.status === 'ready') return; const hit = C.findPadZone(mp, p); if (hit && (p.status === 'check' || hit.distM != null && hit.distM <= 10)) { S.pads[k] = Object.assign({}, p, { status: 'ready', zoneId: hit.zone.id, areaM2: hit.areaM2, foundAt: new Date().toISOString() }); logEvent(`Maintenance pad found on ${mp.name}`); persist(); } });
  }
  function applyLabels(f) {
    if (!f || !f.maps) return f;
    const L = S.zoneLabels || {};
    Object.values(f.maps).forEach((mp) => (mp.zones || []).forEach((z) => { if (z.kressName == null) z.kressName = z.name; const l = L[mp.key + '|' + z.id]; z.name = l && l.name ? l.name : z.kressName; }));
    (f.mowers || []).forEach((m) => { const mp = m.map && f.maps[m.map]; if (mp && m.zones) m.zones.forEach((z) => { const mz = mp.zones.find((x) => x.id === z.id); if (mz) z.name = mz.name; }); });
    return f;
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
    ['overview', 'Overview', '◉'], ['orders', 'Scheduler', '🎤'], ['map', 'Map', '⌖'], ['issues', 'Issues', '⚠'], ['schedule', 'Week', '▦'], ['care', 'Maintenance', '🔧'], ['log', 'Log', '☰'], ['settings', 'Settings', '⚙'],
  ];
  const PHONE_TABS = [['overview', 'Now', '◉'], ['orders', 'Scheduler', '🎤'], ['issues', 'Issues', '⚠'], ['map', 'Map', '⌖'], ['more', 'More', '…']];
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
    $('#tabs').innerHTML = PHONE_TABS.map(([k, label, ic]) => `<button data-nav="${k}" class="${(view === k || (k === 'more' && ['more', 'schedule', 'care', 'log', 'customers', 'settings', 'zones', 'pads'].includes(view))) ? 'on' : ''}"><b>${ic}</b>${label}${k === 'issues' && ec ? ` (${ec})` : ''}</button>`).join('');
  }
  const TITLES = { pads: 'Maintenance pads', zones: 'Zone names', settings: 'Settings', customers: 'Customers', overview: 'Overview', map: 'Map', issues: 'Issues & stuck spots', schedule: 'Week', orders: 'Scheduler', care: 'Maintenance', log: 'Log', more: 'More' };
  function renderTop() {
    const scope = fleet && fleet.mode === 'dealer' ? (() => {
      const owners = [...new Set(fleet.mowers.map((m) => m.owner))];
      return `<select id="scope" style="max-width:220px"><option value="">All customers (${fleet.mowers.length})</option>${owners.map((id) => `<option value="${esc(id)}" ${String(id) === String(S.scopeOwner) ? 'selected' : ''}>${esc(ownerName(id))}</option>`).join('')}</select>`;
    })() : '';
    const bar = !isPhone() && fleet ? `<input id="cmdbar" placeholder="Tell the fleet… “go mow #5 rough” (press /)" style="flex:1;max-width:620px"><button class="mic sm ${listening ? 'on' : ''}" id="micBar" title="Speak a command" aria-label="Speak a command">${listening ? '■' : '🎤'}</button>` : '';
    $('#top').innerHTML = `<h1 style="flex:${bar ? '0 0 auto' : '1'};min-width:120px">${TITLES[view] || ''}</h1>${bar}<span style="flex:1"></span>${scope}<button class="btn ghost sm" id="refresh">${loading ? 'Loading…' : 'Refresh'}</button>${isPhone() ? '<button class="btn ghost sm" id="closeApp">Kress</button>' : ''}`;
  }

  function banners() {
    let h = '';
    if (banner) h += `<div class="banner ${banner.cls}">${esc(banner.text)} <a href="#" id="dismiss" style="float:right">✕</a></div>`;
    if (loadError) h += `<div class="banner bad">${esc(loadError)}</div>`;
    h += updateBanner();
    if (fleet) tripsActive().forEach((t) => { const w = tripWatch[t.id]; h += `<div class="banner">${t.kind === 'pad' ? '🟦' : '🔁'} <b>${esc(t.name)}</b> is heading to ${esc(t.label)}${t.kind === 'edge' ? ` along the edge of ${esc(t.zoneName)}` : ''}. ${w ? `Watching (${w.reports} position report${w.reports === 1 ? '' : 's'})` : 'Reconnecting…'}; Fleet+ stops it when it gets there. <a href="#" data-tripcancel="${esc(t.id)}~">stop watching</a> · <a href="#" data-tripcancel="${esc(t.id)}~home">cancel &amp; send home</a></div>`; });
    if (updProblem) h += `<div class="banner bad">⚠ Fleet+ can’t update itself: ${esc(updProblem)} <a href="https://github.com/slipnsliders/fleet-plus/blob/main/BETA.md#install" target="_blank" rel="noopener">How to fix</a></div>`;
    if (runnerOn() && runnerEngine) Object.entries(runnerEngine.maps || {}).filter(([, v]) => v.conflict).forEach(([k, v]) => {
      h += `<div class="banner bad">☁ <b>${esc(v.mapName)}</b>: ${esc(v.conflict)}<div class="row" style="margin-top:8px"><button class="btn danger sm" data-rforce="${esc(k)}">Overwrite with Fleet+ version</button><button class="btn ghost sm" data-rforget="${esc(k)}">Keep the Kress version</button></div></div>`;
    });
    if (runnerOn() && runnerEngine && runnerEngine.lastRun && !runnerWait) { const age = Date.now() - new Date(runnerEngine.lastRun.at); if (age > 3 * 3600000) h += `<div class="banner warn">☁ The runner last reported ${ago(runnerEngine.lastRun.at)}. Check its Actions page on GitHub (⚙ Settings → Runner).</div>`; }
    if (runnerWait) h += `<div class="banner">☁ Waiting for the runner to report back…</div>`;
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
    { const due = dueToSend(); if (due.length) h += `<div class="card"><b>🔧 Due for maintenance</b>${due.map((x) => `<div class="row" style="margin-top:6px;flex-wrap:wrap;gap:6px"><span class="dot k-${C.statusKind(x.m)}"></span><b>${esc(x.m.name)}</b><span class="pill ${x.due.level === 'due' ? 'bad' : 'warn'}">${esc(x.due.text)}</span><span style="flex:1"></span>${sendButtons(x.m)}</div>`).join('')}</div>`; }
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
      <div><span class="${m.errorCode ? 'pill bad' : ''}">${esc(C.statusText(m))}</span>${p ? ` <span class="pill warn">parked</span>` : ''}${m.schedPaused > 0 ? ` <span class="pill warn" title="The mower’s own pause: it restarts by itself">⏸ ${fmtMins(m.schedPaused)}</span>` : ''}<div class="muted">${ago(m.lastSeen)}</div></div>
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
      <div style="margin:10px 0"><span class="pill ${m.errorCode ? 'bad' : m.online ? 'ok' : ''}">${esc(C.statusText(m))}</span>${m.schedPaused > 0 ? ` <span class="pill warn">⏸ plan paused, ${fmtMins(m.schedPaused)} left</span>` : ''} <span class="muted">reported ${ago(m.lastSeen)}${m.gps && map ? ' · ' + esc(C.placeName(map, m.gps) || '') : ''}</span></div>
      <div class="kv"><div>Battery<b>${m.battery != null ? m.battery + '%' : '—'}</b>${m.charging ? 'charging' : ''}</div><div>Blade left<b>${m.bladeLeftHrs != null ? m.bladeLeftHrs + ' h' : '—'}</b>${m.bladePctLeft != null ? m.bladePctLeft + '% of ' + m.bladeLifeHrs + ' h' : ''}</div>
        <div>Work hours<b>${m.workHrs != null ? m.workHrs.toLocaleString() : '—'}</b></div><div>Charge cycles<b>${m.cycles != null ? m.cycles : '—'}</b></div>
        <div>Distance<b>${m.distanceKm != null ? m.distanceKm.toLocaleString() + ' km' : '—'}</b></div><div>Firmware<b style="font-size:12px">${esc(m.fw || '—')}</b></div></div>
      ${map ? `<div style="margin:6px 0">${svgMap(map, { width: 420, labels: false, clusters: C.clusterStuck((S.history || []).filter((e) => e.u === m.uuid), fleet), only: m.uuid })}</div>` : ''}
      ${map ? `<h2>🔧 Send it somewhere</h2>${(() => { const d = C.maintenanceDue(m); return d ? `<div style="margin-bottom:6px"><span class="pill ${d.level === 'due' ? 'bad' : 'warn'}">${esc(d.text)}</span></div>` : ''; })()}<div class="row" style="flex-wrap:wrap;gap:6px">${sendButtons(m)}<button class="btn ghost sm" data-sendme="${esc(map.key)}~${esc(m.uuid)}">📍 To me</button><button class="btn ghost sm" data-showmap="${esc(map.key)}">+ Maintenance point</button></div>${C.canGoTo(m) ? '' : `<div class="muted" style="margin-top:4px">No Go-To${C.goToAfterUpdate(m) ? ' yet (comes with a firmware update)' : ''}: Fleet+ sends it along the zone edge and stops it at the spot.</div>`}` : ''}
      <h2>Schedule</h2>${slots.length ? `<ul>${slots.map((s) => `<li>${C.DAYNAMES[s.day]} ${C.minToClock(s.startMin)}–${C.minToClock(s.startMin + s.durMin)}${s.zones.length ? ' · ' + esc(s.zones.map((z) => zname(m, z)).join(', ')) : ''}</li>`).join('')}</ul>` : '<div class="muted">No schedule.</div>'}
      <h2>📝 Notes</h2>${((S.notes || {})[m.uuid] || []).slice().sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || new Date(b.at) - new Date(a.at)).map((n) => `<div class="note"><span>${n.pin ? '📌 ' : ''}${esc(n.text)}<br><small class="muted">${esc(new Date(n.at).toLocaleDateString())}${n.by ? ' · ' + esc(n.by) : ''}</small></span><button data-pinnote="${esc(n.id)}" title="Pin to top">📌</button><button data-delnote="${esc(n.id)}" title="Delete">✕</button></div>`).join('') || '<div class="muted">No notes. Blade guard, wheel wear, where it likes to get stuck…</div>'}
      <div class="row" style="margin-top:6px"><input id="noteText" placeholder="Add a note" style="flex:1"><button class="btn ghost sm" data-addnote="${esc(m.uuid)}">Add</button></div>
      <h2>🔧 Maintenance log</h2>${svcForm(m)}${svcRows(m, 12)}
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
    const inv = (x, y) => [maxLat - (y - pad) / scale, minLng + (x - xo) / (kx * scale)];
    return { f, W, H, scale, mPerUnit, inv, pj: [maxLat, minLng, kx, scale, pad, xo] };
  }
  function pathOf(ring, f) {
    const step = ring.length > 600 ? Math.ceil(ring.length / 600) : 1;
    let d = ''; for (let i = 0; i < ring.length; i += step) { const [x, y] = f(ring[i]); d += (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1); }
    return d + 'Z';
  }
  function svgMap(mp, opts = {}) {
    const extra = [...(opts.clusters || []).map((c) => c.center), ...fleet.mowers.filter((m) => m.map === mp.key && m.gps).map((m) => m.gps)];
    const pr = project([mp], (opts.width || 800) <= 500 ? 40 : 44, opts.width || 800, extra); if (!pr) return '<div class="muted" style="padding:20px">No map outline.</div>';
    const { f, W, H, pj } = pr; let s = Math.max(W, H) / ((opts.width || 800) <= 500 ? 380 : 800);
    // Zoom: crop the view to these points (plus margin) and keep marks the same size on screen
    let vb = [0, 0, W, H];
    if (opts.zoomTo && opts.zoomTo.length) {
      const pts = opts.zoomTo.map(f); let x0 = Math.min(...pts.map((p) => p[0])); let x1 = Math.max(...pts.map((p) => p[0])); let y0 = Math.min(...pts.map((p) => p[1])); let y1 = Math.max(...pts.map((p) => p[1]));
      const minW = W * (opts.minZoom || 0.35); let w = Math.max(x1 - x0, minW) * 1.35; let h = Math.max(y1 - y0, minW * H / W) * 1.35;
      if (w / h > W / H) h = w * H / W; else w = h * W / H; // keep the map's shape
      if (w < W && h < H) { const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2; vb = [Math.min(Math.max(0, cx - w / 2), W - w), Math.min(Math.max(0, cy - h / 2), H - h), w, h]; s = s * (w / W); }
    }
    let g = '';
    mp.boundaries.forEach((b) => b.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}${r.holes.map((hh) => pathOf(hh, f)).join('')}" fill="#bfe3c7" stroke="#2f8a46" stroke-width="${1.2 * s}" fill-rule="evenodd"/>`; }));
    mp.zones.forEach((z) => z.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}" fill="none" stroke="#2f8a46" stroke-dasharray="${4 * s} ${3 * s}" stroke-width="${0.8 * s}"><title>${esc(z.name)}</title></path>`; }));
    const fz = opts.focusZones || (opts.focusZone != null ? [opts.focusZone] : null);
    if (fz) mp.zones.filter((z) => fz.includes(z.id)).forEach((z) => z.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}${r.holes.map((hh) => pathOf(hh, f)).join('')}" fill="rgba(230,126,34,.55)" stroke="#d35400" stroke-width="${2.5 * s}" fill-rule="evenodd"/>`; }));
    mp.exclusions.forEach((x) => x.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}" fill="#f2b8b2" stroke="#c0392b" stroke-width="${0.8 * s}"><title>No-go: ${esc(x.name || x.id)}</title></path>`; }));
    if (opts.labels !== false) mp.zones.forEach((z) => { const r = z.rings[0]; if (!r || !r.outer.length) return; let la = 0; let ln = 0; r.outer.forEach((p) => { la += p[0]; ln += p[1]; }); const [x, y] = f([la / r.outer.length, ln / r.outer.length]); g += `<text x="${x}" y="${y}" font-size="${12 * s}" text-anchor="middle" fill="#1f4d2b" opacity=".85">${esc(z.name)}</text>`; });
    mp.stations.forEach((st) => { const [x, y] = f(st.pos); g += `<rect x="${x - 7 * s}" y="${y - 7 * s}" width="${14 * s}" height="${14 * s}" rx="${3 * s}" fill="#1b1f1b"><title>Base station</title></rect><text x="${x}" y="${y + 4 * s}" font-size="${11 * s}" text-anchor="middle" fill="#ffd34d">⚡</text>`; });
    (opts.clusters || []).forEach((c, i) => { const [x, y] = f(c.center); const r = (8 + Math.sqrt(c.count) * 5) * s; const hl = clusterFocus === i; g += `<circle cx="${x}" cy="${y}" r="${r}" fill="rgba(230,126,34,${hl ? 0.75 : 0.45})" stroke="${hl ? '#1b1f1b' : '#d35400'}" stroke-width="${(hl ? 2.5 : 1.5) * s}" data-cluster="${c.idx}" style="cursor:pointer"><title>${esc(c.pattern)}</title></circle><text x="${x}" y="${y + 4 * s}" font-size="${11 * s}" text-anchor="middle" fill="#fff" font-weight="700" pointer-events="none">${c.count}</text>`; });
    // Pins: ones that overlap on screen merge into a numbered bubble (colour = worst status in it)
    const groups = [];
    (opts.pins || []).forEach((pn) => { const [x, y] = f(pn.p); const g0 = groups.find((q) => Math.hypot(q.x - x, q.y - y) < 14 * s); if (g0) { g0.items.push(pn); g0.x = (g0.x * (g0.items.length - 1) + x) / g0.items.length; g0.y = (g0.y * (g0.items.length - 1) + y) / g0.items.length; } else groups.push({ x, y, items: [pn] }); });
    const RANK = (c) => ({ '#c0392b': 3, '#e67e22': 2, '#2f8a46': 1 }[c] || 0);
    groups.sort((a, b) => a.items.some((i) => i.hl) - b.items.some((i) => i.hl)).forEach((q) => {
      const hl = q.items.some((i) => i.hl); const col = q.items.map((i) => i.color).sort((a, b) => RANK(b) - RANK(a))[0]; const n = q.items.length;
      const r = (n > 1 ? 11 + Math.min(10, Math.sqrt(n) * 3) : 9) * s * (hl ? 1.25 : 1);
      const tip = q.items.slice(0, 8).map((i) => i.title).join('\n') + (n > 8 ? `\n+${n - 8} more` : '');
      g += `<g data-pin="${esc((q.items.find((i) => i.hl) || q.items[0]).k)}" style="cursor:pointer">${hl ? `<circle cx="${x0r(q.x)}" cy="${x0r(q.y)}" r="${r + 7 * s}" fill="none" stroke="#1b1f1b" stroke-width="${2 * s}" stroke-dasharray="${4 * s} ${3 * s}"/>` : ''}<circle cx="${x0r(q.x)}" cy="${x0r(q.y)}" r="${r}" fill="${col}" stroke="#fff" stroke-width="${2.5 * s}"><title>${esc(tip)}</title></circle>${n > 1 ? `<text x="${x0r(q.x)}" y="${x0r(q.y + 4.5 * s)}" font-size="${13 * s}" text-anchor="middle" fill="#fff" font-weight="800" pointer-events="none">${n}</text>` : ''}</g>`;
    });
    if (opts.mpoints !== false) {
      const wrench = (p, title, kress, hl) => { const [x, y] = f(p); return `<g${hl ? '' : ''}><circle cx="${x}" cy="${y}" r="${(hl ? 12 : 9.5) * s}" fill="${kress ? '#1b1f1b' : '#1d5fa8'}" stroke="#fff" stroke-width="${2.2 * s}"><title>${esc(title)}</title></circle><text x="${x}" y="${y + 4 * s}" font-size="${11 * s}" text-anchor="middle" pointer-events="none">🔧</text></g>`; };
      (mp.markers || []).filter((k) => k.type === 'maintenance_point').forEach((k) => { g += wrench(k.pos, `Kress maintenance point ${k.name || k.id}`, true); });
      const pd = padFor(mp.key); const pz = pd && mp.zones.find((z) => z.id === pd.zoneId);
      if (pz) pz.rings.forEach((r) => { g += `<path d="${pathOf(r.outer, f)}" fill="rgba(29,95,168,.35)" stroke="#1d5fa8" stroke-width="${1.6 * s}"><title>Maintenance pad: ${esc(pz.name)}</title></path>`; });
      mpointsFor(mp.key).forEach((q) => { g += wrench(q.p, `Maintenance point: ${q.name}`, false, opts.hlPoint === q.id); });
    }
    if (opts.square) { g += `<path d="${pathOf(opts.square, f)}" fill="rgba(29,95,168,.45)" stroke="${opts.squareBad ? '#c0392b' : '#1d5fa8'}" stroke-width="${2.2 * s}"/>`; }
    if (opts.pending) { const [x, y] = f(opts.pending); g += `<circle cx="${x}" cy="${y}" r="${10 * s}" fill="rgba(29,95,168,.35)" stroke="#1d5fa8" stroke-width="${2 * s}" stroke-dasharray="${3 * s} ${2 * s}"/>`; }
    if (opts.me) { const [x, y] = f(opts.me.p); g += `<circle cx="${x}" cy="${y}" r="${Math.max(9 * s, Math.min(60 * s, (opts.me.acc || 0) * pr.scale / 111320))}" fill="rgba(66,133,244,.15)" stroke="rgba(66,133,244,.5)" stroke-width="${1 * s}"/><circle cx="${x}" cy="${y}" r="${7 * s}" fill="#4285f4" stroke="#fff" stroke-width="${2.5 * s}"><title>You</title></circle>`; }
    if (opts.target) { const [x, y] = f(opts.target); g += `<g pointer-events="none"><circle cx="${x}" cy="${y}" r="${11 * s}" fill="none" stroke="#d35400" stroke-width="${2.5 * s}"/><path d="M${x - 16 * s} ${y}H${x - 6 * s}M${x + 6 * s} ${y}H${x + 16 * s}M${x} ${y - 16 * s}V${y - 6 * s}M${x} ${y + 6 * s}V${y + 16 * s}" stroke="#d35400" stroke-width="${2.5 * s}"/></g>`; }
    const colors = { mowing: '#2f8a46', home: '#3b7dd8', returning: '#7a5cc7', error: '#c0392b', offline: '#9aa39a' };
    fleet.mowers.filter((m) => m.map === mp.key && m.gps && (!opts.only || m.uuid === opts.only)).forEach((m) => { const [x, y] = f(m.gps); g += `<g data-mower="${esc(m.uuid)}" style="cursor:pointer"><circle cx="${x}" cy="${y}" r="${7 * s}" fill="${colors[C.statusKind(m)]}" stroke="#fff" stroke-width="${2 * s}"><title>${esc(m.name)} — ${esc(C.statusText(m))}</title></circle><text x="${x + 10 * s}" y="${y + 4 * s}" font-size="${12 * s}" font-weight="700" fill="#1b1f1b" stroke="#fff" stroke-width="${3 * s}" paint-order="stroke">${esc(m.name)}</text></g>`; });
    return `<div class="svgwrap${opts.placing ? ' placing' : ''}"><svg viewBox="${vb.map((v) => v.toFixed(1)).join(' ')}" xmlns="http://www.w3.org/2000/svg" data-svgmap="${esc(mp.key)}" data-pj="${pj.join(',')}">${g}</svg></div>`;
  }
  const x0r = (v) => Math.round(v * 10) / 10;
  function renderMap() {
    const maps = mapsInScope();
    if (!maps.length) return '<div class="muted">No active maps.</div>';
    const clusters = C.clusterStuck(S.history, fleet).map((c, i) => Object.assign(c, { idx: i }));
    const legend = '<div class="legend"><span><i class="dot k-mowing"></i>mowing</span><span><i class="dot k-home"></i>home / charging</span><span><i class="dot k-error"></i>error</span><span><i class="dot k-offline"></i>offline</span><span><i class="dot" style="background:#e67e22"></i>stuck spot (count)</span><span><i class="dot" style="background:#f2b8b2"></i>no-go</span></div>';
    let h = `<div class="chips"><button class="chip ${!mapFocus ? 'on' : ''}" data-mapfocus="">All maps (${maps.length})</button>${maps.map((m) => `<button class="chip ${mapFocus === m.key ? 'on' : ''}" data-mapfocus="${esc(m.key)}">${esc(m.name)}</button>`).join('')}</div>${legend}`;
    if (mapFocus && fleet.maps[mapFocus]) {
      const mp = fleet.maps[mapFocus];
      const cl = clusters.filter((c) => c.map === mp.key);
      h += `<div class="card"><div class="row"><b>${esc(mp.name)}</b><span class="muted">${esc((fleet.mode === 'dealer' ? ownerName(mp.uid) + ' · ' : '') + mp.locationName)} · ${fleet.mowers.filter((m) => m.map === mp.key).length} mowers · ${mp.zones.length} zones</span></div>${mpPlace === mp.key ? '<div class="placehint">🔧 <b>Tap the map</b> where mowers should go for maintenance: the shop apron, wash pad, a hose bib by a tee…</div>' : ''}<div style="margin-top:10px">${svgMap(mp, { clusters: cl, width: 1000, placing: mpPlace === mp.key, pending: mpPending && mpPending.map === mp.key ? mpPending.p : null })}</div>
        ${renderMPoints(mp)}
        ${cl.length ? `<h2>Stuck spots here</h2><ul>${cl.map((c) => `<li><a href="#" data-cluster="${c.idx}">${esc(c.pattern)}</a> <span class="muted">last ${ago(c.last)}</span></li>`).join('')}</ul>` : ''}</div>`;
    } else {
      h += `<div class="row" style="margin:0 0 10px;gap:8px;flex-wrap:wrap"><button class="btn ghost sm" data-sendme="~">📍 Send a mower to me</button><span class="muted">Open a map to add 🔧 maintenance points.</span></div>`;
      h += `<div class="tiles">${maps.map((mp) => `<div class="card" style="margin:0"><div class="row"><b>${esc(mp.name)}</b><span class="muted">${esc(fleet.mode === 'dealer' ? ownerName(mp.uid) : mp.locationName)}</span><button class="btn ghost sm" style="margin-left:auto" data-mapfocus="${esc(mp.key)}">Open</button></div>
        <div style="margin-top:8px">${svgMap(mp, { clusters: clusters.filter((c) => c.map === mp.key), width: 500, labels: false })}</div>
        <div class="muted" style="margin-top:6px">${fleet.mowers.filter((m) => m.map === mp.key).map((m) => `<span class="dot k-${C.statusKind(m)}"></span> ${esc(m.name)}`).join(' &nbsp; ')}</div></div>`).join('')}</div>`;
    }
    return h;
  }

  // ---------- 🔧 Maintenance points + 📍 Send to me ----------
  // Fleet+ keeps its own named spots per map; Kress maintenance points mapped in the Kress app show too.
  // Sending uses Kress's Go-To (the same command the Kress portal sends). The mower picks its own route on its map,
  // over the paths Kress mapped between zones. It can't leave its map.
  function mpointsFor(key) { return ((S.mpoints || {})[key] || []).filter((q) => Array.isArray(q.p)); }
  function kressPoints(mp) { return (mp.markers || []).filter((k) => k.type === 'maintenance_point'); }
  function pointRef(mapKey, pid) {
    const mp = fleet.maps[mapKey]; if (!mp) return null;
    if (String(pid).startsWith('k:')) { const k = kressPoints(mp).find((x) => String(x.id) === String(pid).slice(2)); return k ? { map: mp, pt: k.pos, label: k.name ? `Kress point “${k.name}”` : `Kress maintenance point ${k.id}`, marker: k } : null; }
    const q = mpointsFor(mapKey).find((x) => x.id === pid); return q ? { map: mp, pt: q.p, label: q.name, point: q } : null;
  }
  function goToNote(mowers) {
    const ok = mowers.filter((m) => C.canGoTo(m));
    if (!mowers.length) return '<div class="muted">No mowers on this map.</div>';
    if (ok.length === mowers.length) return '';
    const no = mowers.filter((m) => !C.canGoTo(m));
    return `<div class="muted" style="margin:4px 0">${ok.length ? `Go-To: ${esc(ok.map((m) => m.name).join(', '))} drive straight there. ` : ''}${esc(no.map((m) => m.name).join(', '))} ${no.length > 1 ? 'have' : 'has'} no Go-To, so Fleet+ sends ${no.length > 1 ? 'them' : 'it'} along the zone edge with Kress’s Follow border and stops ${no.length > 1 ? 'them' : 'it'} at the spot nearest the point. Put points just off a zone edge (shop door, wash pad) and that lands close.</div>`;
  }
  function renderMPoints(mp) {
    const pts = mpointsFor(mp.key); const kp = kressPoints(mp); const ms = fleet.mowers.filter((m) => m.map === mp.key);
    let h = `<div class="mpbox" id="mpBox"><div class="row" style="align-items:baseline"><h2 style="margin:0;flex:1">🔧 Maintenance points</h2><button class="btn ${mpPlace === mp.key ? '' : 'ghost'} sm" data-mpadd="${esc(mp.key)}">${mpPlace === mp.key ? '✕ Stop placing' : '+ Add a point'}</button><button class="btn ghost sm" data-sendme="${esc(mp.key)}~">📍 Send a mower to me</button></div>
      <div class="padline">${(() => { const st = padStatus(mp); return `🟦 Maintenance pad: <span class="pill ${st.cls}">${esc(st.text)}</span> <button class="btn ghost sm" data-padsetup="${esc(mp.key)}">${st.k === 'ready' ? 'Redo' : st.k === 'planned' ? 'Continue setup' : 'Set up a pad'}</button> <span class="muted">for mowers without Go-To</span>`; })()}</div>
      <div class="muted" style="margin:4px 0 8px">Where a mower drives itself when it needs a person: blade change, wash, a look-over. It finds its own way on <b>${esc(mp.name)}</b> over the paths Kress mapped between zones. A mower can’t leave its own map, so put a point on each map.</div>${goToNote(ms)}`;
    if (mpPending && mpPending.map === mp.key) {
      const r = mpPending.r;
      h += `<div class="mpform">${r.ok ? `<div>📍 In <b>${esc(r.zone.name)}</b>${r.inside ? '' : ` <span class="pill warn">moved ${Math.round(r.movedM)} m</span> <span class="muted">That spot isn’t mowable (outside the zones or in a no-go), so the point sits at the nearest spot a mower can reach.</span>`}</div>
        <div class="row" style="margin-top:6px"><input id="mpName" placeholder="Name it: Shop, Wash pad, #5 tee hose bib…" value="${esc(mpPending.name || '')}" style="flex:1"><button class="btn sm" id="mpSave">Save point</button><button class="btn ghost sm" id="mpCancel">Cancel</button></div>`
        : `<div class="pill bad">Not reachable</div> ${esc(r.why)} Mowers only drive inside mapped zones. Tap closer to a zone. <button class="btn ghost sm" id="mpCancel">OK</button>`}</div>`;
    }
    const row = (pid, name, p, kress, extra) => `<div class="mprow"><span class="mpdot${kress ? ' k' : ''}">🔧</span><div style="flex:1"><b>${esc(name)}</b><div class="muted">${esc(C.placeName(mp, p) || '')}${kress ? ' · mapped in Kress' : ''}${extra || ''}</div></div><button class="btn sm" data-sendpt="${esc(mp.key)}~${esc(pid)}~">Send a mower…</button>${kress ? '' : `<button class="btn ghost sm" data-mpren="${esc(mp.key)}~${esc(pid)}" title="Rename">✎</button><button class="btn ghost sm" data-mpdel="${esc(mp.key)}~${esc(pid)}" title="Delete">✕</button>`}</div>`;
    h += kp.map((k) => row('k:' + k.id, k.name || 'Maintenance point ' + k.id, k.pos, true)).join('');
    h += pts.map((q) => row(q.id, q.name, q.p, false, q.by ? ' · ' + esc(q.by) : '')).join('');
    if (!kp.length && !pts.length && !(mpPending && mpPending.map === mp.key)) h += '<div class="muted">None yet. Tap <b>+ Add a point</b>, then tap the map.</div>';
    return h + '</div>';
  }
  function mapClick(svg, e) {
    const key = svg.dataset.svgmap; const padMode = padWiz && padWiz.step === 1 && padWiz.map === key; if (mpPlace !== key && !padMode) return;
    const [maxLat, minLng, kx, scale, pad, xo] = svg.dataset.pj.split(',').map(Number);
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    const ll = [maxLat - (q.y - pad) / scale, minLng + (q.x - xo) / (kx * scale)];
    if (padMode) { padWiz.center = ll.map((v) => Number(v.toFixed(8))); render(); return; }
    const r = C.reachablePoint(fleet.maps[key], ll);
    mpPending = { map: key, p: r.ok ? r.pt : ll, tapped: ll, r, name: mpPending && mpPending.name }; render();
    setTimeout(() => { const n = $('#mpName'); if (n) n.focus(); }, 30);
  }
  function mpSave() {
    const name = ($('#mpName').value || '').trim(); if (!name) { toast('Give the point a name'); return; }
    const k = mpPending.map; S.mpoints = S.mpoints || {};
    (S.mpoints[k] = S.mpoints[k] || []).push({ id: 'mp' + Date.now().toString(36), name, p: mpPending.p.map((v) => Number(v.toFixed(8))), at: new Date().toISOString(), by: S.author || '' });
    logEvent(`Added maintenance point “${name}” on ${fleet.maps[k].name}`);
    mpPending = null; mpPlace = null; persist(); toast('Saved ' + name); render();
  }
  // Send modal: pick a mower, see the spot, send
  function openSend(o) {
    const ranked = C.rankMowersFor(fleet, o.map.key, o.pt);
    if (!ranked.length) { banner = { cls: 'warn', text: `No mowers on ${o.map.name}.` }; render(); return; }
    o.mower = o.mower && ranked.find((x) => x.m.uuid === o.mower) ? o.mower : ranked[0].m.uuid;
    modal = { title: o.me ? '📍 Send a mower to you' : `🔧 Send to ${o.label}`, send: o, html: '' };
    modal.html = sendHtml(o); render();
  }
  function sendHtml(o) {
    const ranked = C.rankMowersFor(fleet, o.map.key, o.pt); const m = mowerByUuid(o.mower); const can = C.canGoTo(m);
    const dist = (d) => (d === Infinity ? '' : d < 1000 ? ` · ${Math.round(d)} m away` : ` · ${(d / 1000).toFixed(1)} km away`);
    const zoom = [o.pt, ...(o.me ? [o.me.p] : []), ...(m && m.gps ? [m.gps] : [])];
    const where = C.placeName(o.map, o.pt);
    const edgeSpot = m && !can ? (C.edgePlan(o.map, o.pt).target || null) : null;
    let h = `<div class="sendmap" style="margin:-4px 0 8px">${svgMap(o.map, { width: 420, labels: true, target: o.pt, me: o.me, pending: edgeSpot, zoomTo: edgeSpot ? [...zoom, edgeSpot] : zoom, minZoom: 0.12, only: m && m.uuid })}</div>`;
    if (o.me) {
      h += `<p style="margin:0 0 6px">${o.r && !o.r.inside ? `You’re outside the mowing area (cart path, rough edge or a no-go), so it stops at the nearest mowable spot: <b>${Math.round(o.r.movedM)} m from you</b> in <b>${esc(o.r.zone.name)}</b>.` : `You’re in <b>${esc(where || o.map.name)}</b>. It drives to where you’re standing.`}</p>`;
      if (o.me.acc > 15) h += `<p class="muted" style="margin:0 0 6px">Your phone’s location is only good to about ${Math.round(o.me.acc)} m right now. Step into the open and tap <a href="#" id="sendRelocate">find me again</a>.</p>`;
    }
    h += `<label class="muted">Mower</label><select id="sendMower" style="width:100%;margin:4px 0 8px">${ranked.map((x) => `<option value="${esc(x.m.uuid)}" ${x.m.uuid === o.mower ? 'selected' : ''}>${esc(x.m.name)} · ${esc(C.statusText(x.m))}${x.m.battery != null ? ' ' + x.m.battery + '%' : ''}${dist(x.distM)}${x.m.online ? '' : ' (offline)'}${C.canGoTo(x.m) ? '' : C.goToAfterUpdate(x.m) ? ' (Go-To after firmware update)' : ' (no Go-To yet)'}</option>`).join('')}</select>`;
    if (m && !m.online) h += `<div class="infobox">${esc(m.name)} is offline, so it can’t get the command.</div>`;
    else if (!can) {
      if (m.errorCode) h += `<div class="infobox">${esc(m.name)} is showing an error (${esc(C.ERROR_HINT[m.errorCode] || 'error ' + m.errorCode)}). Clear it in Kress first or it won’t move.</div>`;
      const ep = C.edgePlan(o.map, o.pt); const pd = padFor(o.map.key); const pz = pd && o.map.zones.find((z) => z.id === pd.zoneId);
      h += `<div class="muted" style="margin:4px 0">${esc(m.name)} has no Go-To${C.goToAfterUpdate(m) ? ' yet (it comes with a firmware update)' : ''}, so Fleet+ uses Kress’s own Start / Follow border and stops it when it gets there.</div>`;
      if (ep.ok) h += `<div class="padalt"><b>🔁 Along the edge</b> (no setup): ${esc(m.name)} follows the edge of <b>${esc(ep.zone.name)}</b> (Kress’s Follow border). Fleet+ watches it and stops it at the edge spot nearest ${esc(o.me ? 'you' : o.label)}${ep.fromTargetM >= 2 ? `, about ${Math.round(ep.fromTargetM)} m from ${o.me ? 'you' : 'it'}` : ''}. Worst case about ${ep.etaMin} min (one lap). Keep Fleet+ open until it stops.${ep.fromTargetM > 25 ? ` <span class="pill warn">${Math.round(ep.fromTargetM)} m away</span> A maintenance point near a zone edge works best.` : ''}<div class="row" style="margin-top:6px"><button class="btn sm" id="sendEdge">🔁 Send along the edge</button></div></div>`;
      if (pz && !o.me) h += `<div class="padalt"><b>🟦 To the maintenance pad</b>: ${esc(m.name)} starts mowing just <b>${esc(pz.name)}</b> (Kress’s Start with that zone) and Fleet+ stops it as soon as it’s on the pad.<div class="row" style="margin-top:6px"><button class="btn ghost sm" id="sendPad">🟦 Send to the pad</button></div></div>`;
      h += `<div class="muted" style="margin:4px 0"><a href="#" id="sendTry">Try Go-To anyway</a> (test only, while you can see the mower)</div>`;
    }
    if (m && !can) return h + (o.me ? '<div class="row"><button class="btn ghost" id="sendRelocate2">Find me again</button></div>' : '');
    h += `<div class="row"><button class="btn" id="sendGo" ${m && m.online && can ? '' : 'disabled'}>${o.me ? '📍 Send it to me' : '🔧 Send it'}</button>${o.me ? '<button class="btn ghost" id="sendRelocate2">Find me again</button>' : ''}</div>`;
    return h;
  }
  async function doSend(force) {
    const o = modal.send; const m = mowerByUuid(o.mower); if (!m) return;
    if (force && !confirm(`Try Go-To on ${m.name}? Kress doesn’t list it for this mower, so it may do nothing. Only try this while you can see the mower.`)) return;
    modal = null; busy = true; render();
    try {
      const r = o.marker ? await C.goToMarker(api, m, o.marker) : await C.goToMower(api, m, o.pt);
      const st = r.status != null ? (C.STATUS_TEXT[r.status] || 'status ' + r.status) : null;
      const moving = r.status != null && [2, 3, 12, 4].includes(Number(r.status));
      banner = { cls: r.error ? 'warn' : 'ok', text: `${o.me ? '📍' : '🔧'} Sent ${m.name} to ${o.me ? 'you' : o.label}. Kress took the command${st ? `; the mower reports “${st}”` : ''}${r.error ? ` with error: ${C.ERROR_HINT[r.error] || r.error}` : ''}.${moving ? '' : ' If it doesn’t start moving within a minute, it didn’t accept Go-To; tell Benton what it showed.'}` };
      logEvent(`Sent ${m.name} to ${o.me ? 'a person (send to me)' : o.label} on ${o.map.name}${force ? ' (tried without Go-To listed)' : ''}`);
      setTimeout(() => refresh(), 15000);
    } catch (e) { banner = { cls: 'bad', text: `Couldn’t send ${m.name}: ${e.message}` }; }
    busy = false; render();
  }
  function sendToMe(mapKey, uuid) {
    if (!navigator.geolocation) { toast('This browser can’t share your location.'); return; }
    toast('Finding you… (allow location if asked)');
    navigator.geolocation.getCurrentPosition((pos) => {
      const me = { p: [pos.coords.latitude, pos.coords.longitude], acc: pos.coords.accuracy };
      const m = uuid && mowerByUuid(uuid); const key = (m && m.map) || mapKey;
      let map; let r;
      if (key && fleet.maps[key]) { map = fleet.maps[key]; r = C.reachablePoint(map, me.p); }
      else { const hit = C.mapForPoint(fleet, me.p); if (hit) { map = hit.map; r = hit.r; } }
      if (!map || !r || !r.ok) {
        const near = !map && C.mapForPoint(fleet, me.p, 5000);
        banner = { cls: 'warn', text: `📍 You’re not in or next to ${map ? map.name + '’s mowing area' : 'any mapped area'}${r && r.why ? ' (' + r.why.replace(/\.$/, '') + ')' : near ? ` (closest: ${near.map.name}, ${Math.round(near.r.movedM)} m)` : ''}. Walk to the area the mower works and try again.${me.acc > 30 ? ` Your location is only good to ±${Math.round(me.acc)} m.` : ''}` };
        modal = null; render(); return;
      }
      openSend({ map, pt: r.pt, r, me, label: 'you', mower: uuid || (modal && modal.send && modal.send.mower) });
    }, (err) => { banner = { cls: 'warn', text: err.code === 1 ? '📍 Location is blocked for fleet.kress.com. Allow it in your browser’s site settings (on iPhone: Settings → Safari → Location), then try again.' : `📍 Couldn’t get your location (${err.message}).` }; render(); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 });
  }
  /** Mowers due for maintenance that have a point to go to. */
  function dueToSend() {
    return allMowers().map((m) => ({ m, due: C.maintenanceDue(m), map: m.map && fleet.maps[m.map] })).filter((x) => x.due && x.map && (mpointsFor(x.map.key).length || kressPoints(x.map).length || padFor(x.map.key)));
  }
  function sendButtons(m, cls = 'ghost sm') {
    const mp = m.map && fleet.maps[m.map]; if (!mp) return '';
    const pd = padFor(mp.key); const pz = pd && mp.zones.find((z) => z.id === pd.zoneId);
    if (pz && !C.canGoTo(m)) return `<button class="btn ${cls}" data-sendpad="${esc(mp.key)}~${esc(m.uuid)}">🟦 To the pad</button>` + [...mpointsFor(mp.key)].map((q) => `<button class="btn ${cls}" data-sendpt="${esc(mp.key)}~${esc(q.id)}~${esc(m.uuid)}">🔧 ${esc(q.name)}</button>`).join('');
    return [...kressPoints(mp).map((k) => `<button class="btn ${cls}" data-sendpt="${esc(mp.key)}~k:${esc(k.id)}~${esc(m.uuid)}">🔧 ${esc(k.name || 'Kress point ' + k.id)}</button>`), ...mpointsFor(mp.key).map((q) => `<button class="btn ${cls}" data-sendpt="${esc(mp.key)}~${esc(q.id)}~${esc(m.uuid)}">🔧 ${esc(q.name)}</button>`)].join('');
  }

  // ---------- 🟦 Maintenance pads: a small zone per map, so mowers without Go-To can be sent somewhere ----------
  function padFor(key) { const p = (S.pads || {})[key]; return p && p.status === 'ready' && p.zoneId != null ? p : null; }
  function padStatus(mp) {
    const p = (S.pads || {})[mp.key]; const ms = fleet.mowers.filter((m) => m.map === mp.key);
    const allGo = ms.length && ms.every((m) => C.canGoTo(m));
    if (p && p.status === 'ready') { const z = mp.zones.find((x) => x.id === p.zoneId); return { k: 'ready', text: `✓ Ready: ${z ? z.name : 'zone ' + p.zoneId}`, cls: 'ok' }; }
    if (p && p.center) return { k: 'planned', text: 'Planned: draw it in Kress', cls: 'warn' };
    if (allGo) return { k: 'nogo', text: 'Optional: every mower here has Go-To', cls: '' };
    return { k: 'none', text: 'Not set up', cls: '' };
  }
  function renderPads() {
    if (padWiz && fleet.maps[padWiz.map]) return renderPadWizard();
    const maps = mapsInScope();
    let h = `<div class="card"><b style="font-size:16px">🟦 Maintenance pads</b><p class="muted" style="margin:6px 0 0"><b>Optional.</b> Mowers without Go-To can already be sent to any maintenance point: Fleet+ runs them along the zone edge (Kress’s Follow border) and stops them at the nearest edge spot. A pad gets them right onto the spot: a small square zone (about 5 × 5 m) at your shop or wash pad, one per map. Fleet+ starts the mower on just that zone and stops it the moment it’s on it. You draw the pad in Kress yourself; this walks you through it.</p></div>`;
    h += maps.map((mp) => { const st = padStatus(mp); return `<div class="card row" style="flex-wrap:wrap;gap:8px"><div style="flex:1;min-width:200px"><b>${esc(mp.name)}</b> <span class="muted">${esc(mp.locationName)}</span><div style="margin-top:4px"><span class="pill ${st.cls}">${esc(st.text)}</span></div></div><button class="btn ${st.k === 'ready' ? 'ghost' : ''} sm" data-padsetup="${esc(mp.key)}">${st.k === 'ready' ? 'Redo' : st.k === 'planned' ? 'Continue' : 'Set up'}</button>${st.k === 'ready' ? `<button class="btn ghost sm" data-padclear="${esc(mp.key)}">Remove</button>` : ''}</div>`; }).join('');
    return h;
  }
  function padStart(key) {
    const p = (S.pads || {})[key] || {};
    padWiz = { map: key, step: p.center && p.status !== 'ready' ? 2 : 1, center: p.center || null, size: p.size || 5, rot: p.rot || 0 };
    view = 'pads'; drawer = null; modal = null; render();
  }
  function renderPadWizard() {
    const w = padWiz; const mp = fleet.maps[w.map]; const sq = w.center ? C.squareAt(w.center, w.size, w.rot) : null; const chk = sq ? C.padCheck(mp, sq) : null;
    const stepper = `<div class="steps">${['Pick the spot', 'Draw it in Kress', 'Find it'].map((t, i) => `<span class="${w.step === i + 1 ? 'on' : w.step > i + 1 ? 'done' : ''}">${i + 1}. ${t}</span>`).join('')}</div>`;
    let h = `<div class="card"><div class="row"><b style="font-size:16px;flex:1">🟦 Maintenance pad · ${esc(mp.name)}</b><button class="btn ghost sm" id="padExit">Close</button></div>${stepper}`;
    if (w.step === 1) {
      h += `<p style="margin:6px 0">Tap where the pad should go: by the shop door, the wash pad, a hose bib. Pick open, flat, mowable turf the mower can drive onto, <b>inside a mowing zone</b>.</p>
        <div class="padmap">${svgMap(mp, { width: 900, labels: true, placing: true, square: sq, squareBad: chk && !chk.ok, zoomTo: sq || null, minZoom: sq ? 0.22 : 0.35 })}</div>
        <div class="row" style="margin-top:8px;flex-wrap:wrap;gap:6px"><span class="muted">Size</span>${[4, 5, 6].map((n) => `<button class="chip ${w.size === n ? 'sel' : ''}" data-padsize="${n}">${n} × ${n} m</button>`).join('')}<span class="muted" style="margin-left:10px">Turn</span><button class="chip" data-padrot="-15">↺ 15°</button><button class="chip" data-padrot="15">↻ 15°</button><span class="muted">${w.rot}°</span>${w.center ? '<button class="chip" id="padWhole">🗺 Whole map</button>' : ''}</div>
        ${chk ? (chk.ok ? `<div class="okbox">✓ Fits inside <b>${esc(chk.zone.name)}</b>${chk.zone.kressName && chk.zone.kressName !== chk.zone.name ? ` (Kress calls it “${esc(chk.zone.kressName)}”)` : ''}.</div>` : `<div class="infobox">${esc(chk.why)}</div>`) : '<div class="muted" style="margin-top:6px">Tap the map to place the square.</div>'}
        <div class="row" style="margin-top:8px"><button class="btn" id="padNext" ${chk && chk.ok ? '' : 'disabled'}>Next: draw it in Kress →</button>${(() => { const small = mp.zones.filter((z) => z.rings[0] && C.areaM2(z.rings[0].outer) <= 250); return small.length ? `<span class="muted">Already have a small zone for this? <select id="padPick"><option value="">Pick it…</option>${small.map((z) => `<option value="${z.id}">${esc(z.name)} (${Math.round(C.areaM2(z.rings[0].outer))} m²)</option>`).join('')}</select></span>` : ''; })()}</div>`;
    } else if (w.step === 2) {
      const z = chk && chk.zone; const st = mp.stations[0];
      const where = [st ? `${C.bearingText(st.pos, w.center)} of the charging station` : null, z ? `inside zone “${z.kressName || z.name}”` : null].filter(Boolean).join(', ');
      const corners = sq.map((p) => p.map((v) => v.toFixed(7)).join(', '));
      const kress = `/users/${mp.uid}/locations/${mp.lid}/maps`;
      h += `<div class="padgrid"><div>${svgMap(mp, { width: 640, labels: true, square: sq, zoomTo: [...sq, ...(st ? [st.pos] : [])], minZoom: 0.06 })}
        <div class="muted" style="margin-top:6px">The blue square: ${w.size} × ${w.size} m, ${esc(where)}.</div>
        <details style="margin-top:6px"><summary class="muted">Corner coordinates (lat, lng)</summary><pre class="corners">${corners.map((c, i) => ['NW', 'NE', 'SE', 'SW'][i] + '  ' + c).join('\n')}</pre><button class="btn ghost sm" id="padCopy">📋 Copy corners</button></details></div>
        <div><ol class="padsteps">
          <li><b>Open the map in Kress.</b> Kress Fleet → <b>Maps</b> → <b>${esc(mp.name)}</b>. <a href="${esc(kress)}" data-kress="${esc(kress)}">Open Kress Maps ↗</a></li>
          <li><b>Make a new version.</b> Choose <b>Clone</b> → <b>New Version</b>. Kress only lets you edit a draft; the current map keeps running until you activate the new one.</li>
          <li><b>Split a square off the zone.</b> In the new version, select zone <b>“${esc(z ? z.kressName || z.name : '')}”</b>, choose <b>Split</b>, and click around the spot to draw a square about ${w.size} m on each side (${esc(where)}). Close the shape on the first corner.</li>
          <li><b>Name it “Maintenance pad”.</b> Kress asks for a name for the new area.</li>
          <li><b>Finish and activate.</b> Save the version, wait for Kress to finish processing, then <b>Activate</b> it. Check the schedule came across (Kress’s <b>Copy Settings</b>). Fleet+ moves your zone names and points to the new version by itself.</li>
          <li><b>Leave the pad out of mowing schedules.</b> Fleet+ only sends a mower there when you ask.</li>
        </ol><div class="muted">These follow the labels in Kress’s map editor. If a button is worded differently, the idea is the same: split a small square off the zone, name it, activate.</div>
        <div class="row" style="margin-top:10px"><button class="btn" id="padFind">I’ve done it: find the pad</button><button class="btn ghost" id="padBack">← Move it</button></div>${w.msg ? `<div class="infobox">${esc(w.msg)}</div>` : ''}</div></div>`;
    } else {
      const p = padFor(w.map); const z = p && mp.zones.find((x) => x.id === p.zoneId);
      h += `<div class="okbox" style="font-size:15px">✓ <b>Pad ready on ${esc(mp.name)}: ${esc(z ? z.name : 'zone ' + p.zoneId)}</b>${p.areaM2 ? ` (${p.areaM2} m²)` : ''}. Mowers on this map without Go-To get a <b>🟦 Send to the pad</b> button.</div>
        ${svgMap(mp, { width: 640, labels: true, zoomTo: z ? z.rings[0].outer : null, minZoom: 0.08 })}
        <div class="row" style="margin-top:8px"><button class="btn" id="padExit">Done</button>${(() => { const nx = mapsInScope().find((m2) => m2.key !== w.map && !padFor(m2.key)); return nx ? `<button class="btn ghost" data-padsetup="${esc(nx.key)}">Next map: ${esc(nx.name)} →</button>` : ''; })()}</div>`;
    }
    return h + '</div>';
  }
  async function padFind() {
    const w = padWiz; w.msg = 'Looking…'; render();
    try { fleet = await loadAll(); } catch (e) { w.msg = 'Couldn’t reload from Kress: ' + e.message; render(); return; }
    const key = Object.keys(fleet.maps).includes(w.map) ? w.map : Object.keys(S.pads || {}).find((k) => S.pads[k] && S.pads[k].center && S.pads[k].center[0] === w.center[0]) || w.map;
    w.map = key; const mp = fleet.maps[key];
    if (!mp) { w.msg = 'That map isn’t active any more. Activate the new version in Kress, then try again.'; render(); return; }
    const hit = C.findPadZone(mp, { center: w.center });
    if (!hit) { w.msg = 'No pad yet. Kress can take a few minutes to process a new version, and it has to be the active one. Try again in a minute.'; render(); return; }
    S.pads[key] = Object.assign({}, S.pads[key], { status: 'ready', zoneId: hit.zone.id, areaM2: hit.areaM2, foundAt: new Date().toISOString() });
    logEvent(`Maintenance pad ready on ${mp.name}: ${hit.zone.name}`); await persist(); w.step = 3; w.msg = null; render();
  }
  // ---------- Trips for mowers without Go-To: Kress's own Follow border / Start with a zone, then Stop when it gets there ----------
  const tripWatch = {}; // trip id → { signal, reports, last }
  async function startTrip(o, kind) {
    const m = mowerByUuid(o.mower); if (!m) return;
    let trip;
    if (kind === 'edge') {
      const ep = C.edgePlan(o.map, o.pt); if (!ep.ok) { toast(ep.why); return; }
      trip = { kind, zoneId: ep.zone.id, zoneName: ep.zone.name, target: ep.target, s: ep.s, perim: ep.perim, fromTargetM: Math.round(ep.fromTargetM), until: Date.now() + Math.max(20, ep.etaMin * 2 + 10) * 60000 };
    } else {
      const pd = padFor(o.map.key); const z = pd && o.map.zones.find((x) => x.id === pd.zoneId); if (!z) return;
      trip = { kind: 'pad', zoneId: z.id, zoneName: z.name, until: Date.now() + 30 * 60000 };
    }
    Object.assign(trip, { id: 't' + Date.now().toString(36), uuid: m.uuid, name: m.name, map: o.map.key, label: o.me ? 'you' : (o.label || trip.zoneName), want: o.pt || null, status: 'starting', at: new Date().toISOString() });
    modal = null; busy = true; render();
    try {
      const r = kind === 'edge' ? await C.followBorder(api, m, [trip.zoneId]) : await C.startZones(api, m, [trip.zoneId]);
      if (!r.acked) throw new Error('Kress didn’t confirm the command');
      trip.status = 'driving'; trip.firstStatus = r.status;
      S.trips = [...(S.trips || []), trip]; logEvent(`Sent ${m.name} to ${trip.label} (${kind === 'edge' ? 'along the edge of ' : 'pad '}${trip.zoneName})`);
      banner = { cls: 'ok', text: `${kind === 'edge' ? '🔁' : '🟦'} ${m.name} is on its way${kind === 'edge' ? ` along the edge of ${trip.zoneName}` : ` to ${trip.zoneName}`}. Fleet+ stops it when it gets there; keep Fleet+ open.` };
      await persist();
    } catch (e) { banner = { cls: 'bad', text: `Couldn’t send ${m.name}: ${e.message}` }; }
    busy = false; render(); ensureTripWatches();
  }
  function tripsActive() { return (S.trips || []).filter((t) => t.status === 'driving' && t.until > Date.now()); }
  function ensureTripWatches() {
    if (!fleet) return;
    (S.trips || []).filter((t) => t.status === 'driving' && t.until <= Date.now()).forEach((t) => { t.status = 'timeout'; });
    tripsActive().forEach((t) => {
      if (tripWatch[t.id]) return;
      const m = mowerByUuid(t.uuid); const mp = fleet.maps[t.map]; if (!m || !mp) return;
      const z = mp.zones.find((x) => x.id === t.zoneId); if (!z) return;
      const ring = z.rings.map((x) => x.outer).sort((a, b) => b.length - a.length)[0];
      const plan = { target: t.target, s: t.s, perim: t.perim };
      let prev = null; const signal = {}; const w = tripWatch[t.id] = { signal, reports: 0, last: null };
      const test = (dat) => {
        const p = C.datPos(dat); if (!p) return false; w.reports++; w.last = p;
        if (t.kind === 'pad') return C.inShape(p, z.rings);
        const cur = C.arcPos(ring, p); const hit = C.edgeArrived(plan, prev, cur); prev = cur; return hit;
      };
      C.watchMower(api, m, test, { signal, timeoutMs: t.until - Date.now() }).then(async (res) => {
        delete tripWatch[t.id];
        const tr = (S.trips || []).find((x) => x.id === t.id); if (!tr || tr.status !== 'driving') return;
        if (res.arrived) {
          let stopped = false; try { stopped = (await C.stopMower(api, m)).acked; } catch (e) { /* below */ }
          tr.status = 'arrived'; tr.stopped = stopped; tr.doneAt = new Date().toISOString();
          const off = w.last && tr.want ? Math.round(C.distM(w.last, tr.want)) : null;
          banner = { cls: stopped ? 'ok' : 'warn', text: stopped ? `✅ ${m.name} stopped${off != null ? ` about ${off} m from ${tr.label}` : ` at ${tr.label}`}. Press Home or Start in Kress when you’re done.` : `${m.name} reached ${tr.label}, but the stop wasn’t confirmed. It may carry on and head home.` };
          logEvent(`${m.name} reached ${tr.label}${stopped ? ' and stopped' : ' (stop not confirmed)'}`);
        } else { tr.status = 'timeout'; banner = { cls: 'warn', text: `Stopped watching ${m.name}: it didn’t report reaching ${tr.label} (${res.reports} position report${res.reports === 1 ? '' : 's'} seen). It carries on with what Kress told it.` }; }
        await persist(); render();
      }).catch((e) => { delete tripWatch[t.id]; banner = { cls: 'warn', text: `Couldn’t keep watching ${m.name}: ${e.message}` }; render(); });
    });
  }
  async function cancelTrip(id, home) {
    const t = (S.trips || []).find((x) => x.id === id); if (!t) return;
    const w = tripWatch[id]; if (w && w.signal.stop) w.signal.stop(); t.status = 'cancelled';
    const m = mowerByUuid(t.uuid);
    if (home && m) { try { await C.sendMowerCommand(api, m, { cmd: C.CMD.home }); banner = { cls: 'ok', text: `Sent ${m.name} home.` }; } catch (e) { banner = { cls: 'bad', text: `Couldn’t send ${m.name} home: ${e.message}` }; } }
    await persist(); render();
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
    h += renderTracker(hist);
    h += `<div class="row"><h2 style="flex:1">Stuck spots</h2><button class="btn ghost sm" id="kml">Download KML</button><label class="muted"><input type="checkbox" id="issuesAll" ${issuesAll ? 'checked' : ''}> include all errors (rain, battery…)</label></div>`;
    h += `<div class="muted" style="margin-bottom:8px">Fleet+ records each error with where it happened${first ? `, since ${first.toLocaleDateString()}` : ''} · ${hist.length} events. Errors within ~6 m on the same map are grouped. When you fix a spot (no-go area, trimmed lip, moved boundary), mark it fixed and Fleet+ tells you if it comes back.</div>`;
    if (!clusters.length) h += '<div class="card muted">No stuck spots yet.</div>';
    else h += `<div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>#</th><th>Pattern</th><th>Where</th><th>Mowers</th><th>Last</th><th>Fix</th><th></th></tr></thead><tbody>${clusters.slice(0, 40).map((c, i) => { const fx = spotFixFor(c.map, c.center); const since = fx ? c.events.filter((e) => new Date(e.t) > new Date(fx.at)).length : 0; return `<tr><td data-l="#">${i + 1}</td><td data-l="Pattern"><b>${esc(c.pattern)}</b></td><td data-l="Where">${esc(c.where)}${c.mapName ? `<div class="muted">${esc(c.mapName)}</div>` : ''}</td><td data-l="Mowers">${c.mowers.map(([n, k]) => `${esc(n)} ×${k}`).join(', ')}</td><td data-l="Last">${ago(c.last)}</td><td data-l="Fix">${fx ? `<span class="pill ${since ? 'bad' : 'ok'}">fixed ${esc(new Date(fx.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span> <span class="muted">${since ? `${since}× since: came back` : 'none since'}</span>${fx.note ? `<div class="muted">${esc(fx.note)}</div>` : ''}` : (trk.fixOpen === c.idx ? `<div class="trkform"><input id="fixNote" placeholder="What did you do? (added no-go, trimmed lip…)"><button class="btn sm" data-fixsave="${c.idx}">Save</button></div>` : `<button class="btn ghost sm" data-fixspot="${c.idx}">Mark fixed…</button>`)}</td><td>${c.map && fleet.maps[c.map] ? `<button class="btn ghost sm" data-gocluster="${c.idx}">Map</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
    return h;
  }

  // ---------- Stuck tracker: every incident, where it happened, open / cleared / fixed ----------
  const CAUSES = ['Bunker lip', 'Wet / steep slope', 'Boundary or no-go too tight', 'Debris (sticks, hose, flag)', 'Wheel slip / wear', 'Hole or divot', 'GPS / signal', 'Other'];
  function spotFixFor(map, p, after) { return (S.spotFixes || []).filter((f) => f.map === map && C.distM(f.center, p) <= 6 && (!after || new Date(f.at) > new Date(after))).sort((a, b) => new Date(b.at) - new Date(a.at))[0] || null; }
  function incidentStatus(e) {
    const lg = (S.issueLog || {})[e.k];
    if (lg && lg.fixed) return 'fixed';
    if (e.p && spotFixFor(e.m, e.p, e.t)) return 'fixed';
    const m = mowerByUuid(e.u);
    if (m && m.errorCode === e.c && (m.lastSeen || '') === e.t) return 'open';
    return 'cleared';
  }
  const ST_PILL = { open: '<span class="pill bad">open</span>', cleared: '<span class="pill warn">cleared</span>', fixed: '<span class="pill ok">fixed</span>' };
  const ST_COLOR = { open: '#c0392b', cleared: '#e67e22', fixed: '#2f8a46' };
  function renderTracker(hist) {
    const since = trk.days ? Date.now() - trk.days * DAY : 0;
    const base = hist.filter((e) => (issuesAll || C.STUCK_CODES.includes(e.c)) && (!since || new Date(e.t) >= since));
    const mapsUsed = [...new Set(base.map((e) => e.m).filter((k) => k && fleet.maps[k]))];
    const mowersUsed = [...new Map(base.map((e) => [e.u, e.n])).entries()];
    const list = base.filter((e) => (!trk.map || e.m === trk.map) && (!trk.mower || e.u === trk.mower)).map((e) => Object.assign({ st: incidentStatus(e) }, e)).filter((e) => trk.status === 'all' || e.st === trk.status).reverse();
    const counts = { open: 0, cleared: 0, fixed: 0 }; list.forEach((e) => { counts[e.st]++; });
    const mapKey = trk.map || (trk.sel && (list.find((e) => e.k === trk.sel) || {}).m) || mapsUsed[0];
    const mp = mapKey && fleet.maps[mapKey];
    const opt = (v, cur, label) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(label)}</option>`;
    let h = `<div class="row" style="margin-top:4px"><h2 style="flex:1;margin:0">📋 Stuck tracker</h2><button class="btn ghost sm" id="trkCsv">Download CSV</button></div>
      <div class="muted" style="margin:4px 0 8px">Every ${issuesAll ? 'error' : 'stuck event'} with where it happened. <b>Open</b> = the mower is still stuck · <b>cleared</b> = it moved on · <b>fixed</b> = you logged a fix. Log the cause so patterns show up.</div>
      <div class="row trkf"><select id="trkMap">${opt('', trk.map, 'All maps')}${mapsUsed.map((k) => opt(k, trk.map, fleet.maps[k].name)).join('')}</select>
        <select id="trkMower">${opt('', trk.mower, 'All mowers')}${mowersUsed.map(([u, n]) => opt(u, trk.mower, n)).join('')}</select>
        <select id="trkDays">${opt(7, trk.days, 'Last 7 days')}${opt(30, trk.days, 'Last 30 days')}${opt(90, trk.days, 'Last 90 days')}${opt(0, trk.days, 'All season')}</select>
        <span class="chips" style="margin:0">${['all', 'open', 'cleared', 'fixed'].map((k) => `<button class="chip ${trk.status === k ? 'sel' : ''}" data-trkst="${k}">${k === 'all' ? 'All ' + list.length : k + ' ' + (trk.status === 'all' || trk.status === k ? counts[k] : '')}</button>`).join('')}</span></div>`;
    if (!list.length) return h + '<div class="card muted">Nothing in this view.</div>';
    const pins = mp ? list.filter((e) => e.m === mapKey && e.p).map((e) => ({ k: e.k, p: e.p, color: ST_COLOR[e.st], hl: e.k === trk.sel, title: `${new Date(e.t).toLocaleString()} · ${e.n} · ${C.ERROR_HINT[e.c] || 'error ' + e.c}` })) : [];
    const byMapCount = {}; list.forEach((e) => { if (e.m && fleet.maps[e.m] && e.p) byMapCount[e.m] = (byMapCount[e.m] || 0) + 1; });
    const mapTabs = Object.keys(byMapCount).length > 1 ? `<div class="chips" style="margin:0 0 8px">${Object.entries(byMapCount).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<button class="chip ${k === mapKey ? 'sel' : ''}" data-trkmap="${esc(k)}">${esc(fleet.maps[k].name)} · ${n}</button>`).join('')}</div>` : '';
    const counts2 = { open: 0, cleared: 0, fixed: 0 }; pins.forEach((pn) => { counts2[{ '#c0392b': 'open', '#e67e22': 'cleared', '#2f8a46': 'fixed' }[pn.color]]++; });
    h += `<div class="trkgrid"><div class="card trkmap">${mp ? `<div class="row" style="margin-bottom:6px;align-items:baseline"><b style="font-size:17px">📍 Where it happened</b><span class="muted">${esc(mp.name)} · ${pins.length} event${pins.length === 1 ? '' : 's'}</span><span style="flex:1"></span><button class="btn ghost sm" id="trkZoom">${trk.whole ? '🔍 Zoom to events' : '🗺 Whole map'}</button></div>
        ${mapTabs}
        ${svgMap(mp, { width: 640, labels: true, pins, zoomTo: trk.whole ? null : pins.map((pn) => pn.p), minZoom: 0.3 })}
        <div class="trklegend"><span><i style="background:${ST_COLOR.open}"></i>open ${counts2.open}</span><span><i style="background:${ST_COLOR.cleared}"></i>cleared ${counts2.cleared}</span><span><i style="background:${ST_COLOR.fixed}"></i>fixed ${counts2.fixed}</span><span class="muted">Numbers = events on the same spot. Tap a pin to see it in the list.</span></div>` : '<div class="muted">No map for these events.</div>'}</div>
      <div class="card trklist" style="padding:0">${list.slice(0, 150).map((e) => { const m2 = e.m && fleet.maps[e.m]; const lg = (S.issueLog || {})[e.k] || {}; const where = (m2 && e.p && C.placeName(m2, e.p)) || 'no position';
        return `<div class="trk ${e.k === trk.sel ? 'sel' : ''}" data-trk="${esc(e.k)}"><div class="row" style="gap:6px">${ST_PILL[e.st]}<b>${esc(e.n)}</b><span class="muted" style="margin-left:auto">${esc(new Date(e.t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span></div>
          <div>${esc(C.ERROR_HINT[e.c] || 'error ' + e.c)} · <b>${esc(where)}</b>${m2 && !trk.map ? ` <span class="muted">${esc(m2.name)}</span>` : ''}</div>
          ${lg.cause || lg.note ? `<div class="muted">${lg.cause ? '🔎 ' + esc(lg.cause) : ''}${lg.note ? ' · ' + esc(lg.note) : ''}${lg.by ? ' · ' + esc(lg.by) : ''}</div>` : ''}
          ${trk.open === e.k ? `<div class="trkform"><select id="trkCause">${opt('', lg.cause || '', 'Cause…')}${CAUSES.map((c) => opt(c, lg.cause || '', c)).join('')}</select><input id="trkNote" value="${esc(lg.note || '')}" placeholder="What happened / what you did"><label class="muted"><input type="checkbox" id="trkFixed" ${lg.fixed ? 'checked' : ''}> fixed</label><button class="btn sm" data-trksave="${esc(e.k)}">Save</button></div>` : `<a href="#" class="muted" data-trklog="${esc(e.k)}">${lg.cause || lg.note ? 'edit' : '+ log cause'}</a>`}</div>`; }).join('')}${list.length > 150 ? `<div class="muted" style="padding:8px">Showing the latest 150 of ${list.length}. Download CSV for all.</div>` : ''}</div></div>`;
    return h;
  }
  function trackerCsv() {
    const rows = [['when', 'mower', 'map', 'error code', 'error', 'where', 'lat', 'lng', 'status', 'cause', 'note']];
    (S.history || []).forEach((e) => { const mp = e.m && fleet.maps[e.m]; const lg = (S.issueLog || {})[e.k] || {}; rows.push([e.t, e.n, mp ? mp.name : '', e.c, C.ERROR_HINT[e.c] || '', (mp && e.p && C.placeName(mp, e.p)) || '', e.p ? e.p[0] : '', e.p ? e.p[1] : '', incidentStatus(e), lg.cause || '', lg.note || '']); });
    return rows.map((r) => r.map((v) => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v)).join(',')).join('\n');
  }
  function downloadText(name, text, type = 'text/csv') { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); }

  // ---------- Schedule ----------
  function renderSchedule() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + i));
    const parks = S.orders.filter((o) => o.action === 'park' && !o.cancelled);
    const mows = S.orders.filter((o) => o.action === 'mow' && !o.cancelled);
    const groups = mapsInScope().map((mp) => ({ mp, mowers: allMowers().filter((m) => m.map === mp.key) })).filter((g) => g.mowers.length);
    const loose = allMowers().filter((m) => !m.map && m.slots.length);
    if (loose.length) groups.push({ mp: { name: 'Read from mower (no active map)' }, mowers: loose });
    const cellFor = (m, d) => {
      const d2 = new Date(d.getTime() + DAY); let inner = '';
      m.slots.filter((s) => s.enabled).forEach((s) => C.occurrences(s, d, d2).forEach((o) => {
        const a = Math.max(0, (o.a - d) / DAY) * 100; const b = Math.min(1, (o.b - d) / DAY) * 100;
        inner += `<div class="s" style="left:${a}%;width:${b - a}%" title="${C.fmtTime(o.a)}–${C.fmtTime(o.b)}${s.zones.length ? ' · ' + esc(s.zones.map((z) => zname(m, z)).join(', ')) : ''}"></div>`;
      }));
      mows.filter((o) => C.mowersForMow(o, [m]).length).forEach((o) => C.orderWindows(o, d, d2).forEach(({ s, e }) => {
        const a = Math.max(0, (s - d) / DAY) * 100; const b = Math.min(1, (e - d) / DAY) * 100;
        inner += `<div class="mw" style="left:${a}%;width:${b - a}%" title="${esc(C.orderSummary(o))}"></div>`;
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
      h += '<div class="legend"><span><i class="dot" style="background:#7cc48f"></i>mowing slot</span><span><i class="dot" style="background:#e08a80"></i>parked by order</span><span><i class="dot" style="background:#3b7dd8"></i>sent to mow</span></div>';
      groups.forEach((g) => { h += `<h2>${esc(g.mp.name)}</h2><div class="card">${g.mowers.map((m) => `<div style="margin-bottom:10px"><div class="row"><b>${esc(m.name)}</b><span class="muted">${esc(m.model)}</span></div><div class="sched" style="grid-template-columns:1fr"><div class="c">${cellFor(m, d)}</div></div><div class="muted" style="font-size:11px;display:flex;justify-content:space-between"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span></div></div>`).join('')}</div>`; });
      return h;
    }
    let h = '<div class="legend"><span><i class="dot" style="background:#7cc48f"></i>mowing slot</span><span><i class="dot" style="background:#e08a80"></i>parked by a Fleet+ order</span><span><i class="dot" style="background:#3b7dd8"></i>sent to mow by a Fleet+ order</span><span><i class="dot" style="background:#c0392b"></i>now</span><span class="muted">Each day runs midnight → midnight; hover a bar for times and zones.</span></div>';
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
  // ---------- Maintenance log (per mower) ----------
  const SERVICE_TYPES = ['Blade change', 'Blade clean / flip', 'Wheels / tires', 'Wash / clean', 'Battery', 'Firmware update', 'Repair', 'Inspection', 'Winterize / store', 'Other'];
  const svcList = (u) => ((S.service || {})[u] || []).slice().sort((a, b) => new Date(b.at) - new Date(a.at));
  const lastSvc = (u, type) => svcList(u).find((x) => x.type === type);
  let svcFor = null; // mower uuid whose "log service" form is open on the Maintenance page
  function svcForm(m) {
    const today = new Date(); const d = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return `<div class="svcform" data-svcform="${esc(m.uuid)}"><select class="svcType">${SERVICE_TYPES.map((t) => `<option>${esc(t)}</option>`).join('')}</select><input type="date" class="svcDate" value="${d}"><input class="svcHrs" type="number" step="0.1" value="${m.workHrs != null ? m.workHrs : ''}" placeholder="Work hrs" title="Mower work hours at service (filled from Kress)"><input class="svcNote" placeholder="Note (part #, what you saw, who did it)"><button class="btn sm" data-svcsave="${esc(m.uuid)}">Log it</button></div>`;
  }
  function svcRows(m, limit = 50) {
    const list = svcList(m.uuid).slice(0, limit);
    if (!list.length) return '<div class="muted">No service logged yet.</div>';
    return `<div class="svclist">${list.map((x) => `<div class="svc"><span><b>${esc(x.type)}</b> · ${esc(new Date(x.at).toLocaleDateString())}${x.hrs != null && x.hrs !== '' ? ` · ${esc(x.hrs)} work h` : ''}${x.note ? `<br><span class="muted">${esc(x.note)}</span>` : ''}${x.by ? ` <small class="muted">· ${esc(x.by)}</small>` : ''}</span><button data-svcdel="${esc(m.uuid)}|${esc(x.id)}" title="Delete">✕</button></div>`).join('')}</div>`;
  }
  function serviceCsv() {
    const rows = [['date', 'mower', 'model', 'serial', 'type', 'work hours', 'note', 'by']];
    Object.entries(S.service || {}).forEach(([u, list]) => { const m = mowerByUuid(u); list.forEach((x) => rows.push([x.at.slice(0, 10), m ? m.name : x.n || u, m ? m.model : '', m ? m.serial : '', x.type, x.hrs != null ? x.hrs : '', x.note || '', x.by || ''])); });
    rows.splice(1, rows.length, ...rows.slice(1).sort((a, b) => (a[0] < b[0] ? 1 : -1)));
    return rows.map((r) => r.map((v) => /[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v)).join(',')).join('\n');
  }
  function renderCare() {
    const ms = allMowers().slice().sort((a, b) => (a.bladePctLeft == null) - (b.bladePctLeft == null) || (a.bladePctLeft || 0) - (b.bladePctLeft || 0));
    const all = []; Object.entries(S.service || {}).forEach(([u, list]) => { const m = mowerByUuid(u); if (m || !S.scopeOwner) list.forEach((x) => all.push(Object.assign({ m }, x))); });
    all.sort((a, b) => new Date(b.at) - new Date(a.at));
    let h = `<div class="row" style="margin-bottom:10px"><div class="muted" style="flex:1">Sorted by blade life left (from each model's spec, e.g. 135 h). Reset blade counters in Kress after changing blades, and log it here so the history stays with the machine.</div><button class="btn ghost sm" id="svcCsv">Download service log (CSV)</button></div>
      <div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>Mower</th><th>Map</th><th>Blade left</th><th></th><th>Last blade change</th><th>Charge cycles</th><th>Work hrs</th><th>Firmware</th><th>Service</th></tr></thead><tbody>
      ${ms.map((m) => { const lb = lastSvc(m.uuid, 'Blade change'); let sinceB = lb && lb.hrs !== '' && lb.hrs != null && m.workHrs != null ? Math.round((m.workHrs - Number(lb.hrs)) * 10) / 10 : null; if (sinceB != null && sinceB < 0) sinceB = null; const n = svcList(m.uuid).length;
        return `<tr class="click" data-mower="${esc(m.uuid)}"><td data-l="Mower"><span class="dot k-${C.statusKind(m)}"></span> <b>${esc(m.name)}</b> <span class="muted">${esc(m.model)}</span></td><td data-l="Map">${esc(m.map && fleet.maps[m.map] ? fleet.maps[m.map].name : '—')}</td>
        <td data-l="Blade left"><b style="color:${m.bladePctLeft != null && m.bladePctLeft < 10 ? '#c0392b' : 'inherit'}">${m.bladeLeftHrs != null ? m.bladeLeftHrs + ' h' : '—'}</b> <span class="muted">${m.bladePctLeft != null ? m.bladePctLeft + '%' : ''}</span></td><td data-l="">${bladeBar(m)}</td>
        <td data-l="Last blade change">${lb ? `${esc(new Date(lb.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}${sinceB != null ? ` <span class="muted">· ${sinceB} h ago</span>` : ''}` : '<span class="muted">not logged</span>'}</td>
        <td data-l="Charge cycles">${m.cycles != null ? m.cycles : '—'}</td><td data-l="Work hrs">${m.workHrs != null ? m.workHrs.toLocaleString() : '—'}</td><td data-l="Firmware" class="muted">${esc(m.fw || '—')}</td>
        <td data-l="Service"><button class="btn ghost sm" data-svcopen="${esc(m.uuid)}">+ Log</button>${n ? ` <span class="muted">${n} entr${n === 1 ? 'y' : 'ies'}</span>` : ''}</td></tr>${svcFor === m.uuid ? `<tr><td colspan="9">${svcForm(m)}</td></tr>` : ''}`; }).join('')}</tbody></table></div>`;
    h += `<h2>🔧 Service log</h2>${all.length ? `<div class="card" style="padding:6px 14px"><table class="resp"><thead><tr><th>Date</th><th>Mower</th><th>Work</th><th>Hours</th><th>Note</th></tr></thead><tbody>${all.slice(0, 60).map((x) => `<tr${x.m ? ` class="click" data-mower="${esc(x.m.uuid)}"` : ''}><td data-l="Date">${esc(new Date(x.at).toLocaleDateString())}</td><td data-l="Mower"><b>${esc(x.m ? x.m.name : x.n || '?')}</b></td><td data-l="Work">${esc(x.type)}</td><td data-l="Hours">${x.hrs != null && x.hrs !== '' ? esc(x.hrs) : '—'}</td><td data-l="Note" class="muted">${esc(x.note || '')}${x.by ? ' · ' + esc(x.by) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="card muted">Nothing logged yet. Tap “+ Log” on a mower after a blade change, wheel swap, repair or wash.</div>'}`;
    return h;
  }

  // ---------- Scheduler (plain English, typed or spoken) ----------
  const EXAMPLES_BASE = ['Park all mowers 3-6am tonight for irrigation', 'Skip mowing tomorrow for aerification', 'Hold mowers Saturday 7am-2pm for the member-guest', 'Resume all mowers'];
  function zoneCenter(z) { const r = z.rings && z.rings[0] && z.rings[0].outer; if (!r || !r.length) return null; let la = 0; let ln = 0; r.forEach((p) => { la += p[0]; ln += p[1]; }); return [la / r.length, ln / r.length]; }
  function zoneList() {
    if (!fleet) return [];
    const out = [];
    mapsInScope().forEach((mp) => mp.zones.forEach((z) => out.push({ map: mp.key, mapName: mp.name, id: z.id, name: z.name, kressName: z.kressName != null ? z.kressName : z.name, conv: C.parseZoneName(z.name), aliases: (S.zoneAliases || {})[mp.key + '|' + z.id] || [], c: zoneCenter(z) })));
    return out;
  }
  const sayZone = (c) => `#${c.hole} ${c.area.toLowerCase()}${c.part ? ' ' + ({ L: 'left', R: 'right', F: 'front', B: 'back', N: 'north', S: 'south', E: 'east', W: 'west' }[c.part] || c.part) : ''}`;
  function examples() {
    const zl = zoneList(); const conv = zl.filter((z) => z.conv); const ex = [];
    if (conv.length) {
      const pick = (a) => conv.find((z) => z.conv.area === a);
      const r = pick('Rough') || conv[0];
      ex.push(`Go mow ${sayZone(r.conv).replace(/ (left|right|front|back)$/, '')}`);
      const f = pick('Fairway'); if (f) ex.push(`Mow #${f.conv.hole} fairway tonight 8-11pm`);
      ex.push(conv.some((z) => z.conv.hole >= 10) ? 'Park the back nine roughs tomorrow 6-9am for spraying' : `Park ${sayZone(r.conv)} Saturday for an event`);
    } else if (zl.length) ex.push(`Go mow the ${zl[0].name} for 2 hours`);
    return [...ex, ...EXAMPLES_BASE];
  }
  function ctx() {
    const ms = allMowers();
    return { names: [...new Set(ms.map((m) => m.name))], models: [...new Set(ms.map((m) => m.model))], owners: fleet ? fleet.owners : [], zoneList: zoneList() };
  }
  const hasSpeech = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);
  function renderOrders() {
    if (confirmState) return renderConfirm();
    const live = S.orders.filter((o) => ['active', 'upcoming'].includes(C.orderStatus(o))).sort((a, b) => new Date(a.start) - new Date(b.start));
    const tpl = S.templates || []; const ex = examples().filter((e) => !tpl.includes(e));
    let h = `<div class="card"><div class="row"><b style="font-size:16px;flex:1">Tell the fleet what to do</b><a href="#" data-nav="zones" class="muted">🏷 Zone names</a></div>
      <div class="muted">${hasSpeech() ? 'Type it, or tap 🎤 and say it' : 'Type it, or use your keyboard’s 🎤 to dictate'}: what, where, when, why. Fleet+ shows the plan before anything is sent.</div>
      <div class="cmdrow"><textarea id="cmd" rows="2" placeholder="e.g. Go mow #5 rough · Park all mowers 3-6am tonight for irrigation">${esc(draft ? draft.raw : '')}</textarea>
        <button class="mic ${listening ? 'on' : ''}" id="micCmd" title="Speak a command" aria-label="Speak a command">${listening ? '■' : '🎤'}</button></div>
      <div id="heard" class="muted" style="min-height:18px;margin-top:4px">${listening ? 'Listening… say it like “go mow number five rough”' : ''}</div>
      ${tpl.length ? `<div class="muted">Your quick orders</div><div class="chips">${tpl.map((e, i) => `<span class="chip" style="display:inline-flex;gap:6px"><span data-ex="${esc(e)}">★ ${esc(e)}</span><span data-untpl="${i}" title="Remove" style="opacity:.6">✕</span></span>`).join('')}</div>` : ''}
      <div class="chips">${ex.map((e) => `<button class="chip" data-ex="${esc(e)}">${esc(e)}</button>`).join('')}</div>
      <div class="muted">Repeats work too: “every Tuesday 5-7am for hand watering”, “mow the back nine roughs weekdays 6-9am”.</div></div>
      <div id="preview">${draft ? renderDraft(draft) : ''}</div>`;
    h += irrigationPanel();
    h += `<h2>Active & upcoming</h2>${live.length ? live.map(orderCard).join('') : '<div class="muted">No orders.</div>'}`;
    return h;
  }
  // ---------- Irrigation lockout: a form that writes the plain-English order for you ----------
  const IRR_DEFAULT = { s: '22:00', e: '05:00', when: 'tonight', days: [0, 1, 2, 3, 4], where: 'all', holes: '', why: 'irrigation', until: '' };
  const irrState = () => Object.assign({}, IRR_DEFAULT, S.irrigation || {});
  const clock12 = (v) => { const [H, M] = String(v || '0:0').split(':').map(Number); const ap = H >= 12 ? 'pm' : 'am'; const h = H % 12 || 12; return h + (M ? ':' + String(M).padStart(2, '0') : '') + ap; };
  function irrigationText(st) {
    const where = st.where === 'front' ? 'front nine' : st.where === 'back' ? 'back nine' : st.where === 'holes' && st.holes.trim() ? 'holes ' + st.holes.trim().replace(/\s*,\s*|\s+/g, ', ').replace(/#/g, '') : '';
    const DN = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const when = st.when === 'nightly' ? 'every night' : st.when === 'weeknights' ? 'weeknights' : st.when === 'days' && st.days.length ? 'every ' + st.days.slice().sort().map((d) => DN[d]).join(', ') : 'tonight';
    const until = st.when !== 'tonight' && st.until ? ' until ' + st.until.slice(5).replace('-', '/') : '';
    const why = { irrigation: 'irrigation', syringe: 'syringing', hand: 'hand watering', wetting: 'wetting agent' }[st.why] || 'irrigation';
    return `${where ? 'Keep mowers off ' + where : 'Park all mowers'} ${when} ${clock12(st.s)}-${clock12(st.e)}${until} for ${why}`;
  }
  function irrigationPanel() {
    const st = irrState();
    const live = S.orders.filter((o) => o.category === 'irrigation' && ['active', 'upcoming'].includes(C.orderStatus(o)));
    const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
    const DN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return `<details class="card irr" ${S.irrOpen === false ? '' : 'open'} id="irrBox"><summary><b style="font-size:16px">💧 Irrigation lockout</b> <span class="muted">${live.length ? live.length + ' active/upcoming' : 'keep mowers out while the water runs'}</span></summary>
      <div class="irrgrid">
        <label><span class="muted">Off from</span><input type="time" id="irrS" value="${esc(st.s)}"></label>
        <label><span class="muted">Back on at</span><input type="time" id="irrE" value="${esc(st.e)}"></label>
        <label><span class="muted">When</span><select id="irrWhen">${opt('tonight', st.when, 'Tonight only')}${opt('nightly', st.when, 'Every night')}${opt('weeknights', st.when, 'Sun–Thu nights')}${opt('days', st.when, 'Pick nights…')}</select></label>
        <label><span class="muted">Where</span><select id="irrWhere">${opt('all', st.where, 'Whole course (park all)')}${opt('front', st.where, 'Front nine')}${opt('back', st.where, 'Back nine')}${opt('holes', st.where, 'Certain holes…')}</select></label>
        <label><span class="muted">Why</span><select id="irrWhy">${opt('irrigation', st.why, 'Irrigation cycle')}${opt('syringe', st.why, 'Syringing')}${opt('hand', st.why, 'Hand watering')}${opt('wetting', st.why, 'Wetting agent')}</select></label>
        ${st.when !== 'tonight' ? `<label><span class="muted">Until (optional)</span><input type="date" id="irrUntil" value="${esc(st.until)}"></label>` : ''}
      </div>
      ${st.when === 'days' ? `<div class="chips" style="margin-top:6px">${DN.map((d, i) => `<button class="chip ${st.days.includes(i) ? 'sel' : ''}" data-irrday="${i}">${d} night</button>`).join('')}</div>` : ''}
      ${st.where === 'holes' ? `<label style="display:block;margin-top:6px"><span class="muted">Holes being watered</span><input id="irrHoles" value="${esc(st.holes)}" placeholder="e.g. 3, 5, 12" style="width:100%"></label>` : ''}
      <div class="muted" style="margin-top:8px">${st.where === 'all' ? 'Every mower stays docked.' : 'Mowers keep running on the other holes; only those zones come out of their runs.'} Fleet+ puts the schedule back when the water’s off.</div>
      <div class="irrsay">“${esc(irrigationText(st))}”</div>
      <div class="row" style="margin-top:8px"><button class="btn" id="irrGo">Preview lockout</button>${live.length ? `<span class="muted">Current: ${live.map((o) => esc(C.orderSummary(o))).join(' · ')}</span>` : ''}</div>
    </details>`;
  }
  function zoneChips(o) {
    const refs = o.targets.zoneRefs || [];
    if (!refs.length) return '';
    const byMap = {}; refs.forEach((r) => { (byMap[r.map] = byMap[r.map] || []).push(r.name); });
    const showMap = Object.keys(byMap).length > 1 || mapsInScope().length > 1;
    return `<div style="margin-top:6px">${Object.entries(byMap).map(([mk, names]) => names.map((n) => `<span class="zchip">${esc(n)}${showMap ? ' · ' + esc((fleet.maps[mk] || {}).name || '') : ''}</span>`).join('')).join('')}</div>`;
  }
  function zoneMaps(o) {
    const refs = o.targets.zoneRefs || []; if (!refs.length) return '';
    const byMap = {}; refs.forEach((r) => { (byMap[r.map] = byMap[r.map] || []).push(r.id); });
    const keys = Object.keys(byMap).filter((k) => fleet.maps[k]); if (!keys.length) return '';
    return `<div class="zconfirm"><div class="muted" style="margin:8px 0 4px">Check the orange zones on the map. Wrong zone? Change the wording, or fix the name on 🏷 Zone names.</div><div class="zmaps">${keys.map((k) => `<div><div class="muted"><b>${esc(fleet.maps[k].name)}</b> · ${byMap[k].length} zone${byMap[k].length > 1 ? 's' : ''}</div>${svgMap(fleet.maps[k], { width: 420, labels: true, focusZones: byMap[k] })}</div>`).join('')}</div></div>`;
  }
  function renderDraft(o) {
    const plan = C.planOrder(o, allMowers()); const s = new Date(o.start); const e = new Date(o.end); const t = o.targets;
    const mow = o.action === 'mow';
    const who = t.all ? 'All mowers' : [...t.names, ...t.models].join(', ');
    const zoneTxt = t.zoneLabel || (t.zoneNames && t.zoneNames.length ? t.zoneNames.join(', ') : t.zones.length ? 'zone ' + t.zones.join(', ') : '');
    const head = mow || (o.action === 'park' && zoneTxt) ? `${zoneTxt || 'Usual zones'}${t.names.length || t.models.length ? ' · ' + who : ''}` : `${who}${zoneTxt ? ' · ' + zoneTxt : ''}`;
    const pill = mow ? '<span class="pill mow">MOW</span>' : o.action === 'park' ? `<span class="pill warn">${zoneTxt ? 'KEEP OFF' : 'PARK'}</span>` : '<span class="pill ok">RESUME</span>';
    let h = `<div class="card" id="draftCard" style="border-color:#1f4d2b"><div class="row">${pill}<b style="font-size:16px">${esc(head)}</b></div>${zoneChips(o)}${zoneMaps(o)}
      <div style="margin:8px 0 4px">${esc(o.repeat ? 'Repeats ' + C.repeatText(o.repeat) + ' · next: ' + C.fmtWindow(s, e) : C.fmtWindow(s, e))}</div>
      ${!mow || o.reason ? `<div class="muted">Why: ${esc(o.reason || '— (add “for …” so the crew knows)')}</div>` : ''}
      ${o.notes.length ? `<ul>${o.notes.map((n) => `<li class="muted">${esc(n)}</li>`).join('')}</ul>` : ''}
      ${!o.understood ? `<div class="banner warn" style="margin-top:8px">${mow ? 'I didn’t find a zone or mower to send. Try “go mow #5 rough”.' : 'I didn’t find a day, time or reason. Check the window.'}</div>` : ''}`;
    if (o.action === 'park' || mow) {
      h += o.repeat ? `<h2>${mow ? 'Who goes' : 'What this blocks'} (next 7 days)</h2>` : `<div class="row" style="margin-top:8px"><label style="flex:1;min-width:150px"><span class="muted">Start</span><br><input type="datetime-local" id="ds" value="${toLocalInput(s)}" style="width:100%"></label><label style="flex:1;min-width:150px"><span class="muted">End</span><br><input type="datetime-local" id="de" value="${toLocalInput(e)}" style="width:100%"></label></div><h2>${mow ? 'Who goes' : 'What this blocks'}</h2>`;
      if (mow) {
        const zn = (m, ids) => ids.map((id) => { const z = (m.zones || []).find((x) => x.id === id); return z ? z.name : 'zone ' + id; }).join(', ');
        if (!plan.mowers) h += `<div class="muted">${(t.zoneRefs || []).length ? 'No mower is assigned to that map.' : 'Name a zone (“#5 rough”) or a mower.'}</div>`;
        else h += `<ul>${plan.rows.map((r) => `<li><b>${esc(r.mower.name)}</b> <span class="muted">(${esc(r.mower.model)})</span> → ${esc(zn(r.mower, r.mowZones))}${r.conflicts.length ? ` <span class="muted">· its other runs then are paused (${r.minutesBlocked} min)</span>` : ''}${r.mower.errorCode ? ` <span class="pill bad">${esc(C.statusText(r.mower))}</span>` : !r.mower.online ? ' <span class="pill">offline</span>' : ''}</li>`).join('')}</ul>`;
      } else if (!plan.mowers) h += '<div class="muted">No mowers match. Check names or the customer filter.</div>';
      else {
        h += `<div class="muted">${plan.mowers} mower(s) · ${plan.affected} have runs in this window · ${Math.round(plan.minutesBlocked / 6) / 10} mower-hours blocked</div><ul>`;
        plan.rows.forEach((r) => { h += r.conflicts.length ? `<li><b>${esc(r.mower.name)}</b> <span class="muted">(${esc(r.mower.model)})</span>: ${r.conflicts.map((c) => { const zs = (c.slot.zones || []).map((id) => { const z = (r.mower.zones || []).find((x) => x.id === id); return z ? z.name : 'zone ' + id; }); return `${esc(C.DAYNAMES[c.slot.day] + ' ' + C.minToClock(c.slot.startMin) + '–' + C.minToClock(c.slot.startMin + c.slot.durMin))}${zs.length ? ' · ' + esc(zs.join(', ')) : ''} (${c.overlapMin} min)`; }).join('; ')}</li>` : `<li>${esc(r.mower.name)} <span class="muted">— nothing scheduled then</span></li>`; });
        h += '</ul>';
      }
      const tooLong = e - s > C.LOOKAHEAD_DAYS * DAY;
      const off = plan.rows.map((r) => r.mower).filter((m) => C.tzGap(m, s));
      if (off.length) h += `<div class="banner warn" style="margin-top:8px">🕒 ${esc(off.map((m) => m.name).join(', '))} run${off.length === 1 ? 's' : ''} on ${esc(off[0].tz)} time, ${Math.abs(C.tzGap(off[0], s) / 60)} h ${C.tzGap(off[0], s) > 0 ? 'ahead of' : 'behind'} this computer. Times here are this computer’s, so Fleet+ won’t send this order to ${off.length === 1 ? 'that mower' : 'those mowers'}. Send it from a computer on the course’s time zone.</div>`;
      if (canApply()) h += tooLong ? `<div class="banner warn" style="margin-top:8px">Windows longer than ${C.LOOKAHEAD_DAYS} days can’t be sent automatically (schedules repeat weekly). Pause the map in Kress instead.</div>` : `<label class="row" style="margin-top:10px;flex-wrap:nowrap;align-items:flex-start"><input type="checkbox" id="apply" style="margin-top:3px;flex:none" ${o.apply !== false ? 'checked' : ''}> ${mow ? 'Send to mowers (adds a one-off run on those zones, pauses their other runs then, puts everything back after)' : 'Send to mowers (edits the map schedule, puts it back when the window ends)'}</label>`;
      else h += '<div class="muted" style="margin-top:8px">Dealer view: plan only. Sign in with the course’s Fleet login to send orders.</div>';
    }
    h += `<div class="row" style="margin-top:12px"><button class="btn" id="save" ${busy || (mow && !plan.mowers) ? 'disabled' : ''}>${o.action === 'resume' ? 'Resume' : mow ? 'Review & send' : 'Save order'}</button><button class="btn ghost" id="copy">Copy for crew</button><button class="btn ghost" id="savetpl" title="Keep this wording as a one-tap quick order">★ Quick order</button><button class="btn ghost" id="discard">Discard</button></div></div>`;
    return h;
  }

  // ---------- voice ----------
  let listening = false; let rec = null;
  let walk = null; // zone naming walkthrough: { i, desc, name, alias, nameEdited, aliasEdited }
  function stopVoice() { try { if (rec) rec.stop(); } catch (e) { /* ignore */ } }
  /** Speak into a box (Web Speech API: Chrome, Edge, Safari). Interim words show live; the plan updates as you talk. */
  function startVoice(box, onDone) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { toast(isPhone() ? 'Tap the 🎤 on your keyboard to dictate' : 'Voice needs Chrome, Edge or Safari. You can still type.'); if (box) box.focus(); return; }
    if (listening) { stopVoice(); return; }
    rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    let finalText = '';
    listening = true; paintMic();
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript; }
      const txt = (finalText + ' ' + interim).replace(/\s+/g, ' ').trim();
      if (box) box.value = txt;
      const heard = $('#heard'); if (heard) heard.textContent = '“' + txt + '”';
      if (box && box.id === 'cmd') livePreview(txt);
      if (box && box.id === 'zdesc') box.dispatchEvent(new Event('input'));
    };
    rec.onerror = (ev) => {
      listening = false; paintMic();
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') toast('Microphone blocked. Allow it for fleet.kress.com (address bar), or use your keyboard’s 🎤.');
      else if (ev.error === 'no-speech') toast('Didn’t hear anything. Tap 🎤 and try again.');
      else if (ev.error !== 'aborted') toast('Voice error: ' + ev.error);
    };
    rec.onend = () => { listening = false; paintMic(); const txt = box ? box.value.trim() : finalText.trim(); if (txt && onDone) onDone(txt); };
    try { rec.start(); } catch (e) { listening = false; paintMic(); toast('Couldn’t start the microphone.'); }
  }
  function paintMic() {
    root.querySelectorAll('#micCmd,#micBar,#micZone').forEach((b) => { b.classList.toggle('on', listening); b.textContent = listening ? '■' : '🎤'; });
    const heard = $('#heard'); if (heard && listening && !heard.textContent) heard.textContent = 'Listening… say it like “go mow number five rough”';
  }
  let previewTimer = null;
  function livePreview(txt) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      txt = (txt || '').trim();
      draft = txt ? Object.assign(C.parseOrder(txt, new Date(), ctx()), { scopeOwner: S.scopeOwner || '', apply: canApply() }) : null;
      const p = $('#preview'); if (!p) return;
      p.innerHTML = draft ? renderDraft(draft) : '';
      bind();
      if (scrollToDraft) { scrollToDraft = false; const d = $('#draftCard'); if (d) d.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    }, 220);
  }

  // ---------- 🏷 Zone names ----------
  function suggestName(name) {
    const n = ' ' + String(name).toLowerCase() + ' ';
    const hm = n.match(/(\d{1,2})/); if (!hm) return null;
    const area = Object.keys(C.AREA_WORDS).find((a) => C.AREA_WORDS[a].some((w) => n.includes(w)));
    if (!area) return null;
    const side = /\b(left|l)\b/.test(n) ? ' L' : /\b(right|r)\b/.test(n) ? ' R' : '';
    return String(Number(hm[1])).padStart(2, '0') + ' ' + area + side;
  }
  function walkStart(zl) { const i = zl.findIndex((z) => !z.conv && !(S.zoneLabels || {})[z.map + '|' + z.id]); return i < 0 ? 0 : i; }
  function walkSet(i, zl) {
    const z = zl[i]; if (!z) { walk = null; return; }
    const key = z.map + '|' + z.id; const l = (S.zoneLabels || {})[key];
    walk = { i, desc: l ? l.desc || '' : '', name: l ? l.name : (z.conv ? z.name : ''), alias: ((S.zoneAliases || {})[key] || []).join(', '), nameEdited: !!l, aliasEdited: !!l };
  }
  function renderWalk(zl) {
    const z = zl[walk.i]; const mp = fleet.maps[z.map]; const key = z.map + '|' + z.id;
    const by = fleet.mowers.filter((m) => m.map === z.map && m.slots.some((sl) => sl.zones.includes(z.id))).map((m) => m.name);
    const done = zl.filter((x) => x.conv || (S.zoneLabels || {})[x.map + '|' + x.id]).length;
    const dup = walk.name && zl.some((x) => x.map === z.map && x.id !== z.id && x.name.toLowerCase() === walk.name.trim().toLowerCase());
    return `<div class="card walk" style="border-color:#d35400"><div class="row"><b style="font-size:16px">Zone ${walk.i + 1} of ${zl.length}</b><span class="muted">${esc(z.mapName)}</span><span class="muted" style="margin-left:auto">${done}/${zl.length} named</span></div>
      <div class="walkgrid"><div>${svgMap(mp, { width: 520, labels: false, focusZone: z.id })}<div class="muted" style="text-align:center">Orange = this zone</div></div>
      <div><div class="muted">Kress calls it <b>“${esc(z.kressName)}”</b>${by.length ? ' · mowed by ' + esc(by.join(', ')) : ' · no mower scheduled on it'}</div>
        <div style="margin-top:10px"><b>What is it?</b> <span class="muted">Say it like you’d tell the crew.</span></div>
        <div class="cmdrow"><textarea id="zdesc" rows="2" placeholder="e.g. rough on 5 by the bridge up to the green">${esc(walk.desc)}</textarea><button class="mic ${listening ? 'on' : ''}" id="micZone" title="Describe it out loud" aria-label="Describe it out loud">${listening ? '■' : '🎤'}</button></div>
        <div id="heard" class="muted" style="min-height:18px"></div>
        <label style="display:block;margin-top:6px"><span class="muted">Fleet+ name</span><input id="zname" value="${esc(walk.name)}" placeholder="05 Rough" style="width:100%"></label>
        <label style="display:block;margin-top:6px"><span class="muted">Nicknames (comma-separated)</span><input id="zalias" value="${esc(walk.alias)}" placeholder="bridge" style="width:100%"></label>
        <div id="zwarn" class="muted" style="margin-top:6px">${dup ? '⚠ Another zone on this map already has that name. Add left/right (e.g. “05 Rough L”) or a landmark.' : walk.name ? `You’ll be able to say “${esc((C.parseZoneName(walk.name) ? sayZone(C.parseZoneName(walk.name)) : walk.name.toLowerCase()))}”${walk.alias ? ' or “' + esc(walk.alias.split(',')[0].trim()) + '”' : ''}.` : ''}</div>
        <div class="row" style="margin-top:10px"><button class="btn" id="zsave">Save & next</button><button class="btn ghost" id="zskip">Skip</button><button class="btn ghost" id="zprev" ${walk.i ? '' : 'disabled'}>Back</button><button class="btn ghost" id="zdone">Done</button></div>
        <div class="muted" style="margin-top:8px">Kress keeps its own name. Fleet+ shows yours on every screen and understands it in orders.</div></div></div></div>`;
  }
  function renderZones() {
    const maps = mapsInScope();
    const zl = zoneList(); const nConv = zl.filter((z) => z.conv).length;
    if (walk && !zl[walk.i]) walk = null;
    let h = walk ? renderWalk(zl) : (zl.length ? `<div class="card row" style="border-color:#d35400"><div style="flex:1;min-width:220px"><b style="font-size:15px">🗣 Name your zones in plain English</b><div class="muted">Fleet+ shows each zone on the map. You say what it is (“rough on 5 by the bridge up to the green”) and it becomes <code>05 Rough</code> with the nickname “bridge”. About 10 seconds a zone.</div></div><button class="btn" id="walkGo">▶ ${zl.some((z) => (S.zoneLabels || {})[z.map + '|' + z.id]) ? 'Continue naming' : 'Start naming'}</button></div>` : '');
    h += `<div class="card"><b style="font-size:15px">🏷 Name zones so you can say them</b>
      <p style="margin:8px 0">In Kress (Maps → your map → Detailed Settings → Areas), name each hole zone <b>two-digit hole + area</b>, with an optional side: <code>05 Rough</code> · <code>05 Rough L</code> · <code>07 Approach</code> · <code>12 Tee</code>. Two digits keep Kress’s list in hole order.</p>
      <p class="muted" style="margin:6px 0">Then say or type: “go mow #5 rough” · “mow 5 and 6 rough” · “park the back nine roughs” · “mow 5 rough left” · “park hole 12 Saturday”. Area words: Tee · Fairway · Rough · Approach · Collar · Surround · Bank · Native · Green (“fringe” = Collar, “fescue” = Native). Keep landmark names like Range Landing or Event Lawn and say them by name, or give any zone a nickname below.</p>
      <div class="row" style="margin-top:8px"><input id="zoneTest" placeholder="Try a phrase: #5 rough, front nine roughs, big lawn" style="flex:1;min-width:220px"></div><div id="zoneTestOut" class="muted" style="margin-top:6px">${nConv}/${zl.length} zones follow the convention.${(() => { const n = zl.filter((z) => !z.conv && (/^\d+$/.test(z.name.trim()) || z.name.trim().length < 3) && !z.aliases.length).length; return n ? ` ${n} have only a number for a name, so they can’t be said yet.` : ''; })()}</div></div>`;
    for (const mp of maps) {
      h += `<div class="card" style="padding:8px 14px"><div class="row" style="margin:4px 0 6px"><b>${esc(mp.name)}</b><span class="muted">${esc(mp.locationName || '')} · ${mp.zones.length} zones</span></div>
        <table class="resp"><thead><tr><th>Zone in Kress</th><th>Fleet+ reads it as</th><th>Say</th><th>Nicknames (comma-separated)</th></tr></thead><tbody>
        ${mp.zones.map((z) => { const c = C.parseZoneName(z.name); const sug = c ? null : suggestName(z.name); const key = mp.key + '|' + z.id; const lab = (S.zoneLabels || {})[key]; const wi = zl.findIndex((x) => x.map === mp.key && x.id === z.id); return `<tr><td data-l="Zone"><b>${esc(lab ? z.kressName : z.name)}</b>${lab ? ` → <b>${esc(lab.name)}</b>` : ''} <a href="#" data-walk="${wi}" title="Name this zone">✎</a></td>
          ${(() => { const bare = !c && (/^\d+$/.test(z.name.trim()) || z.name.trim().length < 3); const al = (S.zoneAliases || {})[key] || [];
            const reads = c ? `<span class="pill ok">Hole ${c.hole} · ${c.area}${c.part ? ' · ' + c.part : ''}</span>` : bare ? `<span class="pill warn">Can’t be said</span> <span class="muted">a bare number reads as a time or hole. Rename it (e.g. <code>11 Native</code>) or add a nickname.</span>` : `<span class="pill">Landmark</span>${sug ? ` <span class="muted">rename to <code>${esc(sug)}</code>?</span>` : ''}`;
            const say = c ? '“' + sayZone(c) + '”' : bare ? (al.length ? '“' + al[0] + '”' : '—') : '“' + z.name.toLowerCase() + '”';
            return `<td data-l="Reads as">${reads}</td><td data-l="Say" class="muted">${esc(say)}</td>`; })()}
          <td data-l="Nicknames"><input data-alias="${esc(key)}" value="${esc(((S.zoneAliases || {})[key] || []).join(', '))}" placeholder="e.g. big lawn" style="width:100%"></td></tr>`; }).join('')}</tbody></table></div>`;
    }
    if (!maps.length) h += '<div class="muted">No active maps.</div>';
    return h;
  }

  function renderConfirm() {
    const cs = confirmState;
    let h = `<div class="card" style="border-color:#a3261b;max-width:760px"><b style="font-size:16px">${esc(cs.title)}</b><div class="muted" style="margin:4px 0 12px">${esc(cs.subtitle)}</div>`;
    const changes = cs.preview.filter((r) => r.kind === 'apply' || r.kind === 'restore');
    if (!changes.length) h += '<div class="muted">No schedule changes needed right now.</div>';
    changes.forEach((r) => { h += `<div style="margin-bottom:10px"><b>${esc(r.mapName)}</b> <span class="pill ${r.kind === 'apply' ? 'warn' : 'ok'}">${r.kind === 'apply' ? 'edit' : 'restore'}</span><div class="diff">${esc(C.describeChange(r.before, r.after, fleet, r.key).join('\n') || '(slot order only)')}</div></div>`; });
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
      <div class="row" style="margin-top:8px;align-items:center">${updAvailable() ? `<span class="pill warn">Update available: ${esc(latestVer)}</span><button class="btn sm" id="updNow">Update now</button>` : latestVer ? `<span class="pill ok">✓ Up to date</span><span class="muted">latest is ${esc(latestVer)}</span>` : '<span class="muted">Haven’t checked for updates yet</span>'}<button class="btn ghost sm" id="updCheck">🔄 Check for updates</button></div>
      <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-tool="tour">🧭 Take the tour</button><button class="btn ghost sm" data-tool="new">✨ What's new</button><button class="btn ghost sm" data-tool="health">🩺 Health check</button><button class="btn ghost sm" data-tool="backup">💾 Back up / restore</button><button class="btn ghost sm" data-nav="zones">🏷 Zone names</button><button class="btn ghost sm" data-tool="bug">🐞 Report a problem</button><button class="btn ghost sm" data-tool="idea">💡 Suggest an idea</button><button class="btn ghost sm" data-tool="defaults">↺ All switches to default</button></div>
      <div class="muted" style="margin-top:8px">Beta: thanks for testing! Reports open a short form on GitHub (free account). Your name, customers and locations are left out.</div></div>
      <div class="card"><b style="font-size:15px">Features</b>
      ${sw('weather', '🌤 Weather & suggestions', 'Forecast on Overview with one-tap park suggestions for frost and heavy rain (Open-Meteo).')}
      ${sw('history', '📍 Record stuck spots', 'Save each error with where it happened, for the stuck-spot finder. Off: nothing new is recorded.')}
      ${sw('stack', '🗂 Card stack on Kress pages', 'Mowers in error and active park orders as cards above the Fleet+ button while you use Kress.')}
      ${sw('chips', '🏷 Warning chips', 'Blade due, silent, low battery, parked and notes on every mower row.')}
      <label class="sw"><input type="checkbox" id="autoOpen" ${S.autoOpen ? 'checked' : ''} style="margin-top:3px"><span><b>🚪 Open Fleet+ first</b><div class="muted">On Kress Fleet’s home page, open Fleet+ right away.</div></span></label>
      ${hasChrome ? `<label class="sw"><input type="checkbox" id="alerts" ${S.alerts !== false ? 'checked' : ''} style="margin-top:3px"><span><b>🔔 Desktop alerts</b><div class="muted">When a mower gets stuck or errors (checked every 10 min while Chrome is open). Allow alerts once in the Fleet+ toolbar pop-up.</div></span></label>` : ''}</div>
      ${renderRunnerCard()}
      <div class="card row"><label style="flex:1"><b>Your name on orders and notes</b><br><input id="author" value="${esc(S.author)}" style="width:100%;margin-top:6px"></label></div>`;
  }

  function renderRunnerCard() {
    const R = S.runner || {}; const lr = runnerEngine && runnerEngine.lastRun;
    const steps = lr ? `<div class="hc" style="margin-top:6px">${lr.steps.map((x) => `<span>${x.ok ? '✅' : '❌'}</span><span><b>${esc(x.name)}</b>${x.detail ? ' · ' + esc(x.detail) : ''}</span>`).join('')}</div>` : '';
    const repoUrl = R.repo ? `https://github.com/${esc(R.repo)}` : '';
    if (!runnerLinked()) return `<div class="card"><b style="font-size:15px">☁ Runner</b> <span class="pill">beta</span>
      <div class="muted" style="margin:6px 0">Keeps orders working when no browser is open: a free scheduled job in <b>your own private GitHub repo</b> sends orders to Kress and puts schedules back when they end. It also records stuck spots around the clock. Setup takes about 10 minutes: <a href="https://github.com/slipnsliders/fleet-plus/blob/main/RUNNER.md" target="_blank" rel="noopener">setup guide</a>.</div>
      <div class="row"><input id="rRepo" placeholder="your-name/fleet-plus-runner" value="${esc(R.repo || '')}" style="flex:1;min-width:200px"><input id="rToken" type="password" placeholder="GitHub token (github_pat_…)" style="flex:1;min-width:200px"><button class="btn sm" id="rConnect">Connect</button></div>
      <div class="muted" style="margin-top:6px">The token stays on this device. It is never put in backups, health checks or bug reports.</div></div>`;
    const age = lr ? ago(lr.at) : 'never';
    return `<div class="card"><div class="row"><b style="font-size:15px">☁ Runner</b> ${runnerOn() ? `<span class="pill ok">sending orders</span>` : `<span class="pill warn">connected · not sending yet</span>`} ${R.paused ? '<span class="pill warn">paused</span>' : ''}<span class="muted" style="margin-left:auto"><a href="${repoUrl}/actions" target="_blank" rel="noopener">${esc(R.repo)}</a></span></div>
      <div class="muted" style="margin-top:6px">${lr ? `Last ${lr.mode === 'check' ? 'sign-in check' : lr.mode === 'plan' ? 'dry run' : 'run'} ${age}: ${lr.ok ? 'OK' : 'problem'}${runnerEngine.lastOk ? ` · last good run ${ago(runnerEngine.lastOk)}` : ''}${lr.tz ? ` · time zone ${esc(lr.tz)}` : ''}` : 'The runner hasn’t reported yet. Start with a sign-in check.'}${runnerErr ? ` · <span style="color:#c0392b">${esc(runnerErr)}</span>` : ''}</div>
      ${steps}
      <div class="row" style="margin-top:10px"><button class="btn ghost sm" data-rrun="check">🔑 Sign-in check</button><button class="btn ghost sm" data-rrun="plan">🧪 Dry run</button>${runnerOn() ? `<button class="btn ghost sm" data-rrun="run">▶ Run now</button><button class="btn ghost sm" id="rPause">${R.paused ? '▶ Resume runner' : '⏸ Pause runner'}</button>` : `<button class="btn sm" id="rHandover" ${lr && lr.ok && lr.steps.some((x) => x.name === 'Fleet access' && x.ok) ? '' : 'disabled title="Run a sign-in check that passes first"'}>☁ Let the runner send orders</button>`}<button class="btn ghost sm" id="rRefresh">↻</button><button class="btn ghost sm" id="rDisconnect">Disconnect</button></div>
      <div class="muted" style="margin-top:8px">${runnerOn() ? 'This device plans and previews; the runner sends to Kress (within a minute or two after you confirm, and every 30 minutes otherwise). Orders are shared with every Fleet+ device connected to this runner.' : 'Until you let the runner send orders, this device keeps sending them as before.'}</div></div>`;
  }

  // ---------- Mowers' own timed pause: parks that start now need no schedule edit and nothing to restore ----------
  const fmtMins = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ' ' + (m % 60) + ' min' : ''}` : `${m} min`);
  function offerPause(o, next) {
    const pp = C.pausePlan(o, fleet, new Date());
    if (!pp.ok) return false;
    modal = { title: '⏸ Pause the mowers?', html: `<p style="margin-top:0"><b>${esc(C.orderSummary(o))}</b></p>
      <p>Fleet+ can use the mowers’ <b>own pause</b>: ${pp.mowers.length} mower${pp.mowers.length > 1 ? 's' : ''} (${esc(pp.mowers.map((m) => m.name).join(', '))}) skip their mowing plan for <b>${fmtMins(pp.minutes)}</b> and <b>restart on their own</b> at ${esc(C.fmtTime(new Date(o.end)))}. The schedule isn’t touched, so there’s nothing to put back, even if every browser is closed.</p>
      <div class="row"><button class="btn" id="pauseGo">⏸ Pause ${pp.mowers.length > 1 ? 'mowers' : 'mower'}</button><button class="btn ghost" id="pauseSched">Edit the schedule instead</button></div>
      <div class="muted" style="margin-top:8px">Pausing stops new runs from the schedule. A mower that’s out mowing right now finishes its trip or is sent home with the Home button.</div>`, pause: { o, next, pp } };
    render(); return true;
  }
  async function sendPauses(mowers, minutes) {
    const out = [];
    for (const m of mowers) { try { out.push(await C.pauseMower(api, m, minutes)); } catch (e) { out.push({ mower: m.name, uuid: m.uuid, minutes, acked: false, error: e.message }); } }
    return out;
  }
  async function doPause() {
    const { o, next, pp } = modal.pause; modal = null; busy = true; render();
    const res = await sendPauses(pp.mowers, pp.minutes);
    const failed = res.filter((r) => !r.acked);
    if (failed.length) {
      // all-or-nothing: undo the ones that took, then fall back to editing the schedule
      await sendPauses(pp.mowers.filter((m) => res.find((r) => r.uuid === m.uuid && r.acked)), 0);
      busy = false; banner = { cls: 'warn', text: `Couldn’t reach ${failed.map((r) => r.mower).join(', ')} (${failed[0].error || 'no answer'}). Using a schedule edit instead.` };
      return preview(next, { title: 'Send to mowers?', subtitle: `${C.orderSummary(o)}. Fleet+ edits these map schedules now and restores them after ${C.fmtTime(new Date(o.end))}.`, okLabel: 'Confirm & send', done: 'Order sent. Schedules will be restored when it ends.' });
    }
    const ord = next.orders.find((x) => x.id === o.id); ord.method = 'pause';
    ord.pauses = Object.fromEntries(res.map((r) => [r.uuid, { name: r.mower, minutes: r.minutes, confirmed: r.confirmed, echoed: r.echoed, at: new Date().toISOString() }]));
    S = next; await persist(); draft = null; busy = false;
    const unconf = res.filter((r) => !r.confirmed);
    banner = { cls: unconf.length ? 'warn' : 'ok', text: `⏸ Paused ${res.map((r) => r.mower).join(', ')} for ${fmtMins(pp.minutes)}. They restart on their own at ${C.fmtTime(new Date(o.end))}.${unconf.length ? ` Kress took the command, but ${unconf.map((r) => r.mower).join(', ')} hasn’t confirmed yet; check it on Overview in a minute.` : ''}` };
    logEvent(`Paused ${res.map((r) => r.mower).join(', ')} for ${fmtMins(pp.minutes)} (mowers’ own pause)${o.reason ? ' · ' + o.reason : ''}`);
    if (runnerOn()) { try { await pushOrders('pause order', { dispatch: false }); } catch (e) { S.runner.unsent = true; } }
    try { fleet = await loadAll(); } catch (e) { /* keep */ }
    render();
  }
  async function endPauses(o) {
    const ms = Object.keys(o.pauses || {}).map((u) => mowerByUuid(u)).filter(Boolean);
    const res = await sendPauses(ms, 0); return res.filter((r) => !r.acked).map((r) => r.mower);
  }

  // ---------- 🔄 Updates: tell people plainly when a new version is out, and how to get it on this device ----------
  const RAW = 'https://raw.githubusercontent.com/slipnsliders/fleet-plus/main/downloads/';
  const USERSCRIPT_URL = RAW + 'Fleet-Plus.user.js';
  let latestVer = null; let updState = null; // null | 'checking' | 'updating' | 'reload' | 'steps' | error text
  const verCmp = (a, b) => { const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number); for (let i = 0; i < 4; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
  const updAvailable = () => latestVer && verCmp(latestVer, VERSION) > 0;
  const deviceKind = () => (hasChrome && chrome.runtime && chrome.runtime.id ? 'extension' : /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'script');
  async function checkLatest(force) {
    if (!force && S.latestAt && Date.now() - S.latestAt < 3 * 3600000 && S.latestVer) { latestVer = S.latestVer; return; }
    try { const v = (await (await fetch(RAW + 'version.json?t=' + Date.now(), { cache: 'no-store' })).json()).version; if (v) { latestVer = v; S.latestVer = v; S.latestAt = Date.now(); persist(); } } catch (e) { /* offline: try later */ }
  }
  function updateSteps() {
    const k = deviceKind();
    if (k === 'ios') return '<ol style="margin:6px 0 0;padding-left:20px"><li>Safari opens the Fleet+ file (a page of code is normal).</li><li>Tap the <b>extensions icon</b> in the address bar → <b>Userscripts</b> → <b>Install</b>.</li><li>Come back here and pull down to reload Kress Fleet.</li></ol>';
    if (k === 'android') return '<ol style="margin:6px 0 0;padding-left:20px"><li>Tampermonkey opens the update page.</li><li>Tap <b>Update</b> (or <b>Install</b>).</li><li>Come back here and reload Kress Fleet.</li></ol>';
    return '<ol style="margin:6px 0 0;padding-left:20px"><li>Your userscript app opens the update page.</li><li>Click <b>Update</b> / <b>Install</b>.</li><li>Reload Kress Fleet.</li></ol>';
  }
  async function doUpdate() {
    const k = deviceKind();
    if (k === 'extension') {
      updState = 'updating'; render();
      try {
        const res = await new Promise((resolve) => chrome.runtime.sendMessage({ fpUpd: 'check' }, (r) => resolve(r || { ok: false, error: (chrome.runtime.lastError || {}).message || 'no answer' })));
        updState = res.ok ? (res.updated ? 'reload' : 'uptodate') : (res.error || 'Couldn’t update');
      } catch (e) { updState = 'reload'; } // the extension reloads itself mid-update, which can cut the reply off
      render(); return;
    }
    updState = 'steps'; render();
    window.open(USERSCRIPT_URL + '?v=' + encodeURIComponent(latestVer || Date.now()), '_blank');
  }
  function updateBanner() {
    if (updState === 'reload') return `<div class="banner ok">✅ Fleet+ updated. <button class="btn sm" id="updReload">Reload Kress Fleet to finish</button></div>`;
    if (updState === 'updating') return '<div class="banner">🔄 Updating Fleet+…</div>';
    if (updState === 'uptodate') return `<div class="banner ok">✅ You have the latest Fleet+ (${esc(VERSION)}). <a href="#" id="updDismiss">OK</a></div>`;
    if (!updAvailable() && updState !== 'steps') return typeof updState === 'string' && !['checking'].includes(updState) && updState ? `<div class="banner bad">Update problem: ${esc(updState)} <a href="https://slipnsliders.github.io/fleet-plus/beta.html#update" target="_blank" rel="noopener">How to update by hand</a></div>` : '';
    if (updState === 'steps') return `<div class="banner ok"><b>Finish the update (${esc(latestVer || 'new version')}):</b>${updateSteps()}<div class="row" style="margin-top:6px"><button class="btn sm" id="updAgain">Open the update again</button><button class="btn ghost sm" id="updReload">I installed it: reload</button></div></div>`;
    return `<div class="banner upd"><b>🔄 Update available: Fleet+ ${esc(latestVer)}</b> <span class="muted">(you have ${esc(VERSION)})</span> <button class="btn sm" id="updNow">Update now</button> <a href="https://github.com/slipnsliders/fleet-plus/blob/main/RELEASE_NOTES.md" target="_blank" rel="noopener">What’s new</a></div>`;
  }

  // ---------- kit tools: ✨ What's new · 🩺 Health check · 💾 Back up / restore ----------
  function maybeWhatsNew() {
    if (modal || tour) return;
    if (!S.tourDone) { S.seenVersion = VERSION; persist(); startTour(); return; } // first run: the tour instead of release notes
    if (S.seenVersion === VERSION) return;
    S.seenVersion = VERSION; persist();
    openWhatsNew();
  }

  // ---------- 🧭 Tour: a click-through of the real screens (desktop and phone) ----------
  let tour = null;
  const TOUR = [
    { view: 'overview', title: 'Fleet+ in about a minute', text: 'A quick walk through the screens, about ten stops. Tap <b>Next</b>, or <b>Skip</b> any time. You can replay it from ⚙ Settings.' },
    { view: 'zones', target: ['#walkGo', '.walk', '.main .card'], title: '① First: name your zones', text: 'Do this first. Each zone lights up on the map, and you say what it is: “rough on 5 by the bridge”. It becomes <b>05 Rough</b>, so later you can just say <i>“go mow #5 rough”</i>. About 10 seconds a zone, and Kress keeps its own names.', cta: ['▶ Start naming now', () => { const zl = zoneList(); walkSet(walkStart(zl), zl); }] },
    { view: 'overview', target: ['.main .card', '.main'], title: 'Overview: the whole fleet', text: 'Every mower on every map: what it’s doing, battery, errors, blades due, and today’s weather warnings. Tap a mower for its details, notes and service log.' },
    { view: 'orders', target: ['#cmd'], title: 'Scheduler: just say it', text: 'Type what you want in plain English: <i>“park all mowers 3-6am tonight for irrigation”</i>, <i>“skip mowing tomorrow for aerification”</i>, <i>“go mow #5 rough”</i>. The plan appears as you type, and nothing is sent until you confirm.' },
    { view: 'orders', target: ['#micCmd'], title: '🎤 Or talk to it', text: 'Tap the mic and speak, like you’d tell the crew. On iPhone, the keyboard’s dictation key works too.' },
    { view: 'orders', target: ['#irrBox'], title: '💧 Irrigation lockout', text: 'Pick the hours, the nights, and the whole course, a nine or certain holes. On a hole lockout, mowers keep mowing everywhere else.' },
    { view: 'orders', target: ['#cmd'], title: '⏸ Parks that start now', text: '<i>“Park Range 1 for 2 hours”</i> uses the mowers’ <b>own pause</b>. They restart by themselves, so nothing has to be put back.' },
    { view: 'map', target: ['.main svg', '.main'], title: 'Map', text: 'All your maps with mowers, base stations, no-go areas and zone names. Stuck spots show as red circles.' },
    { view: 'map', target: ['[data-sendme]', '.main'], title: '🔧 Maintenance points, 🟦 pads & 📍 send to me', text: 'Open a map and tap <b>+ Add a point</b> for the shop or wash pad. Mowers with Go-To drive straight there. For mowers without it, <b>🟦 Set up a pad</b> walks you through adding a small square zone in Kress. Any mower can also be sent to <b>you</b>.' },
    { view: 'issues', target: ['.trkmap', '#trkMap', '.main h2'], title: 'Issues & stuck tracker', text: 'Every stuck event, pinned where it happened. Log the cause, mark a spot fixed, and Fleet+ tells you if it comes back. It fills up from the day you install.' },
    { view: 'schedule', target: ['.main .card', '.main'], title: 'Week', text: 'Every mower’s week on one screen, with your orders on top: parks in amber, mows in blue.' },
    { view: 'care', target: ['[data-svcopen]', '.main .card', '.main'], title: 'Maintenance log', text: 'Blade hours left, last blade change, and a service log for each mower (blades, wheels, repairs) with a CSV.' },
    { view: 'settings', target: ['[data-tool="health"]', '.main .card'], title: 'Settings & help', text: '🩺 <b>Health check</b> if something looks off · 💾 back up / restore · 🐞 report a problem · 🧭 replay this tour. That’s it. Start by naming your zones!', cta: ['🏷 Name zones now', () => { const zl = zoneList(); walkSet(walkStart(zl), zl); view = 'zones'; }] },
  ];
  function startTour() { tour = { i: 0 }; tourGo(); }
  function endTour() { tour = null; S.tourDone = true; persist(); const h = $('#tourHost'); if (h) h.innerHTML = ''; render(); }
  function tourGo() { const st = TOUR[tour.i]; if (st.view && view !== st.view) { view = st.view; drawer = null; } modal = null; render(); }
  function renderTour() {
    const host = $('#tourHost'); if (!host) return;
    if (!tour) { host.innerHTML = ''; return; }
    const st = TOUR[tour.i]; let el = null;
    for (const sel of st.target || []) { const c = [...root.querySelectorAll(sel)].find((x) => x.getClientRects().length && x.offsetParent !== null); if (c) { el = c; break; } }
    if (el) el.scrollIntoView({ block: 'center' });
    const r = el ? el.getBoundingClientRect() : null; const vw = window.innerWidth; const vh = window.innerHeight; const pad = 6;
    let spot = '<div class="tdim" style="inset:0"></div>';
    if (r) {
      const L = Math.max(4, r.left - pad); const T = Math.max(4, r.top - pad); const W = Math.min(vw - 8, r.width + pad * 2); const H = Math.min(vh - 8, r.height + pad * 2);
      spot = `<div class="tdim" style="left:0;top:0;width:100vw;height:${T}px"></div><div class="tdim" style="left:0;top:${T + H}px;width:100vw;height:${Math.max(0, vh - T - H)}px"></div><div class="tdim" style="left:0;top:${T}px;width:${L}px;height:${H}px"></div><div class="tdim" style="left:${L + W}px;top:${T}px;width:${Math.max(0, vw - L - W)}px;height:${H}px"></div><div class="tspot" style="left:${L}px;top:${T}px;width:${W}px;height:${H}px"></div>`;
    }
    const w = Math.min(360, vw - 24);
    let left = r ? Math.min(Math.max(12, r.left), vw - w - 12) : (vw - w) / 2;
    let top; const below = r && r.bottom + 12 + 190 < vh; const above = r && r.top - 12 - 190 > 0;
    if (!r) top = Math.max(20, vh / 2 - 120); else if (below) top = r.bottom + 12; else if (above) top = r.top - 12 - 190; else { top = vh - 230; left = (vw - w) / 2; }
    if (isPhone()) { left = 12; }
    host.innerHTML = `${spot}<div class="tcard" role="dialog" aria-label="Tour" style="left:${left}px;top:${Math.max(12, top)}px;width:${w}px">
      <div class="row" style="justify-content:space-between"><b style="font-size:16px">${st.title}</b><span class="muted">${tour.i + 1} / ${TOUR.length}</span></div>
      <div style="margin:6px 0 10px">${st.text}</div>
      <div class="row">${st.cta ? `<button class="btn sm" id="tCta">${esc(st.cta[0])}</button>` : ''}<span style="flex:1"></span><button class="btn ghost sm" id="tSkip">${tour.i === TOUR.length - 1 ? 'Close' : 'Skip'}</button>${tour.i ? '<button class="btn ghost sm" id="tBack">Back</button>' : ''}${tour.i < TOUR.length - 1 ? '<button class="btn sm" id="tNext">Next</button>' : '<button class="btn sm" id="tNext">Done</button>'}</div></div>`;
    const b = (id, fn) => { const x = host.querySelector(id); if (x) x.onclick = fn; };
    b('#tNext', () => { if (tour.i >= TOUR.length - 1) return endTour(); tour.i++; tourGo(); });
    b('#tBack', () => { tour.i = Math.max(0, tour.i - 1); tourGo(); });
    b('#tSkip', endTour);
    b('#tCta', () => { const fn = st.cta[1]; tour = null; S.tourDone = true; persist(); host.innerHTML = ''; fn(); if (view !== 'zones') view = 'zones'; render(); });
  }
  window.addEventListener('resize', () => { if (tour) renderTour(); });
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
    if (runnerLinked()) { const lr = runnerEngine && runnerEngine.lastRun; add(lr ? lr.ok && Date.now() - new Date(lr.at) < 3 * 3600000 : null, lr ? `Runner (${runnerOn() ? 'sending orders' : 'connected'}) last reported ${ago(lr.at)}: ${lr.ok ? 'OK' : 'problem'}` : 'Runner connected but hasn’t reported yet'); }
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
    const data = { v: 1, at: new Date().toISOString(), from: VERSION, orders: S.orders, templates: S.templates || [], history: S.history || [], notes: S.notes || {}, features: S.features || {}, author: S.author, zoneAliases: S.zoneAliases || {}, zoneLabels: S.zoneLabels || {}, issueLog: S.issueLog || {}, spotFixes: S.spotFixes || [], service: S.service || {}, mpoints: S.mpoints || {}, pads: S.pads || {}, mapNames: S.mapNames || {} };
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
      S.zoneAliases = Object.assign({}, data.zoneAliases || {}, S.zoneAliases || {});
      S.zoneLabels = Object.assign({}, data.zoneLabels || {}, S.zoneLabels || {});
      S.issueLog = Object.assign({}, data.issueLog || {}, S.issueLog || {});
      { const have = new Set((S.spotFixes || []).map((f) => f.id)); S.spotFixes = (S.spotFixes || []).concat((data.spotFixes || []).filter((f) => !have.has(f.id))); }
      S.pads = Object.assign({}, data.pads || {}, S.pads || {}); S.mapNames = Object.assign({}, data.mapNames || {}, S.mapNames || {});
      { const mp = Object.assign({}, S.mpoints || {}); Object.entries(data.mpoints || {}).forEach(([k, list]) => { const have = new Set((mp[k] || []).map((x) => x.id)); mp[k] = (mp[k] || []).concat(list.filter((x) => !have.has(x.id))); }); S.mpoints = mp; }
      { const sv = Object.assign({}, S.service || {}); Object.entries(data.service || {}).forEach(([u, list]) => { const have = new Set((sv[u] || []).map((x) => x.id)); sv[u] = (sv[u] || []).concat(list.filter((x) => !have.has(x.id))); }); S.service = sv; }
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
    // Floating chips on Kress pages: quick ways into Fleet+, not just one button
    const parks = fleet ? activeParks().length : 0;
    const chip = (go, icon, label, cls = '', title = '', n = 0) => `<button class="fchip ${cls}" data-fgo="${go}" title="${esc(title || label)}" aria-label="${esc(title || label)}">${icon}<span class="lbl">${label ? ' ' + label : ''}</span>${n ? ` <b class="n">${n}</b>` : ''}</button>`;
    // Each chip says what it does (no icon-only buttons), nearest-the-thumb = most used
    const C2 = (go, text, cls = '', title = '') => `<button class="fchip ${cls}" data-fgo="${go}" title="${esc(title || text.replace(/<[^>]+>/g, ''))}">${text}</button>`;
    const menu = () => [...(updAvailable() ? [C2('update', `🔄 Update Fleet+ to ${esc(latestVer)}`, 'upd', 'A new Fleet+ is out')] : []), C2('schedule', '▦ This week’s mowing', '', 'Every mower’s week, with your orders'),
      C2('map', '🗺 Fleet map', '', 'All maps with mowers and stuck spots'),
      C2('orders', parks ? `📋 Orders <span class="sub">${parks} running</span>` : '📋 Park or mow…', '', parks ? `${parks} order(s) running now` : 'Make a park, mow or irrigation order'),
      C2('say', '🎤 Say an order', '', 'Speak it: “park all mowers 3-6am tonight for irrigation”'),
      ...(isPhone() ? [C2('sendme', '📍 Send a mower to me', '', 'Uses your phone’s location; the nearest mower drives to you')] : []),
      C2('issues', errs.length ? `⚠ ${errs.length} mower${errs.length > 1 ? 's' : ''} need${errs.length > 1 ? '' : 's'} help` : '✓ No mower problems', errs.length ? 'bad' : '', 'Issues and the stuck tracker'),
      C2('overview', 'Open Fleet+', 'primary', 'Everything: overview, scheduler, map, issues')];
    const phoneDock = isPhone();
    fab.classList.toggle('phonefab', phoneDock);
    if (phoneDock) {
      // Phones: one small pill that stays clear of Kress's own map buttons and bottom bar. Tap = shortcuts, drag = move it.
      const pos = S.fabPos;
      const upper = pos && pos.y < 0.5; // open the list downward when the pill sits high up
      if (pos) {
        // keep the pill itself where it was dropped; the list grows away from it
        const pillTop = Math.round(Math.min(Math.max(0.05, pos.y), 0.92) * innerHeight); const PILL_H = 38;
        fab.style.left = Math.round(Math.min(Math.max(0, pos.x), 0.9) * innerWidth) + 'px'; fab.style.right = 'auto';
        if (upper) { fab.style.top = pillTop + 'px'; fab.style.bottom = 'auto'; } else { fab.style.top = 'auto'; fab.style.bottom = Math.max(4, innerHeight - pillTop - PILL_H) + 'px'; }
      } else { fab.style.left = ''; fab.style.top = ''; fab.style.bottom = ''; fab.style.right = ''; }
      fab.classList.toggle('down', !!upper);
      const pill = `<button class="fchip pill${fabOpen ? ' on' : ''}" data-fgo="menu" title="Fleet+ shortcuts (drag to move)">Fleet+${updAvailable() ? '<span class="ct" style="background:#2f8a46" title="Update available">↑</span>' : ''}${errs.length ? `<span class="ct">${errs.length}</span>` : ''}<span class="sub">${fabOpen ? '✕' : '▴'}</span></button>`;
      const list = fabOpen ? `<div class="fmenu">${(upper ? menu() : menu()).join('')}<div class="fcap" style="align-self:flex-start">Drag the Fleet+ pill to move it</div></div>` : '';
      fab.innerHTML = upper ? pill + list : list + pill;
      const stp = $('#stack'); if (stp) stp.style.display = 'none'; // the pill's count says it; no cards over Kress's map
      return;
    }
    fab.style.left = ''; fab.style.top = ''; fab.style.bottom = ''; fab.style.right = '';
    fab.innerHTML = S.fabMini
      ? `${C2('max', '⋯ Fleet+ shortcuts', 'min', 'Show the Fleet+ shortcut buttons')}${C2('overview', `Open Fleet+${errs.length ? `<span class="ct">${errs.length}</span>` : ''}`, 'primary')}`
      : [`<div class="fcap">Fleet+ shortcuts<button data-fgo="min" title="Tuck these away (one button)">hide</button></div>`, ...menu()].join('');
    const st0p = $('#stack'); if (st0p) st0p.style.display = '';
    const st0 = $('#stack'); if (st0) st0.style.bottom = (fab.offsetHeight || 44) + 26 + 'px';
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
    return `<div class="card" style="padding:4px 0"><div class="mrow" style="grid-template-columns:1fr" data-tool="tour"><div><b>🧭 Take the tour</b><div class="muted">A one-minute walk through every screen</div></div></div></div><div class="card" style="padding:4px 0">${[['zones', '🏷 Zone names', 'Start here: name zones so you can say “go mow #5 rough”'], ['pads', '🟦 Maintenance pads', 'One small zone per map, so mowers without Go-To can be sent to the shop'], ['schedule', '▦ Week', 'Every mower’s week, with park and mow orders'], ['care', '⚙ Maintenance', 'Blades, charge cycles, firmware'], ['log', '☰ Log', 'Schedule changes and all orders'], ['settings', '⚙ Settings', 'Switches, ✨ what’s new, 🩺 health check, 💾 backup']].map(([k, a, b]) => `<div class="mrow" style="grid-template-columns:1fr" data-nav="${k}"><div><b>${a}</b><div class="muted">${b}</div></div></div>`).join('')}</div>
      ${fleet.mode === 'dealer' ? '<div class="card" style="padding:4px 0"><div class="mrow" style="grid-template-columns:1fr" data-nav="customers"><div><b>☷ Customers</b><div class="muted">Health of every customer fleet</div></div></div></div>' : ''}`;
  }

  // ---------- render + events ----------
  function render() {
    renderSide(); renderTop();
    let body = banners();
    if (!fleet && loading) body += '<div class="muted">Loading your fleet…</div>';
    else if (fleet) body += ({ pads: renderPads, zones: renderZones, settings: renderSettings, customers: renderCustomers, overview: renderOverview, map: renderMap, issues: renderIssues, schedule: renderSchedule, orders: renderOrders, care: renderCare, log: renderLog, more: renderMore }[view] || renderOverview)();
    $('#content').innerHTML = body;
    $('#drawerHost').innerHTML = renderDrawer();
    $('#modalHost').innerHTML = renderModal();
    bind();
    if (scrollToDraft) { scrollToDraft = false; const d = $('#draftCard'); if (d) d.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    renderStack();
    if (tour) requestAnimationFrame(renderTour);
  }
  function copy(text) { (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Copied'), () => prompt('Copy this:', text)); }
  function toast(msg) { const t = document.createElement('div'); t.textContent = msg; t.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#1b1f1b;color:#fff;padding:8px 14px;border-radius:8px;font-size:14px;z-index:2147483647'; root.appendChild(t); setTimeout(() => t.remove(), 1600); }
  const go = (v) => { view = v; drawer = null; render(); const c = $('.main'); if (c) c.scrollTop = 0; };

  async function preview(nextState, info) {
    busy = true; render();
    try { const sim = JSON.parse(JSON.stringify(nextState)); if (runnerOn()) { try { runnerEngine = await ghRead('engine.json'); } catch (e) { /* use last */ } sim.maps = JSON.parse(JSON.stringify((runnerEngine && runnerEngine.maps) || {})); } const res = await C.reconcile({ api, fleet, state: sim, dryRun: true }); confirmState = Object.assign({ preview: res, nextState }, info); } catch (e) { banner = { cls: 'bad', text: e.message }; }
    busy = false; view = 'orders'; render();
  }
  async function commit() {
    busy = true; render();
    if (runnerOn()) {
      try {
        S.orders = confirmState.nextState.orders; lastPushedSig = JSON.stringify(S.orders); await persist();
        await pushOrders(confirmState.done || 'order update');
        banner = { cls: 'ok', text: `${confirmState.done} · ☁ Handed to the runner. It sends this to Kress in a minute or two.` };
        logEvent('Sent to the runner: ' + (confirmState.done || 'order update'));
        confirmState = null; draft = null;
      } catch (e) { banner = { cls: 'bad', text: 'Saved here, but couldn’t reach the runner: ' + e.message + '. Fleet+ will retry on the next refresh.' }; S.runner.unsent = true; await persist(); }
      busy = false; render(); return;
    }
    try {
      S = confirmState.nextState;
      const res = await withLock(() => C.reconcile({ api, fleet, state: S })); mapsDirty = true;
      res.filter((r) => r.kind === 'apply' || r.kind === 'restore').forEach((r) => logEvent(`${r.kind === 'apply' ? 'Applied park window to' : 'Restored schedule on'} ${r.mapName}`));
      const bad = res.filter((r) => r.kind === 'conflict' || r.kind === 'error');
      banner = bad.length ? { cls: 'bad', text: bad.map((r) => `${r.mapName}: ${r.note}`).join(' · ') } : { cls: 'ok', text: confirmState.done };
      await persist(); confirmState = null; draft = null; fleet = await loadAll();
    } catch (e) { banner = { cls: 'bad', text: 'Nothing more was sent: ' + e.message }; mapsDirty = true; await persist(); }
    busy = false; render(); ensureTripWatches();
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
    on('[data-svgmap]', 'click', (el, e) => mapClick(el, e));
    on('[data-padsetup]', 'click', (el, e) => { e.preventDefault(); padStart(el.dataset.padsetup); });
    on('[data-padclear]', 'click', (el) => { if (!confirm('Stop using this maintenance pad in Fleet+? (The zone stays in Kress.)')) return; delete S.pads[el.dataset.padclear]; persist(); render(); });
    on('#padExit', 'click', () => { padWiz = null; render(); });
    on('[data-padsize]', 'click', (el) => { padWiz.size = Number(el.dataset.padsize); render(); });
    on('[data-padrot]', 'click', (el) => { padWiz.rot = ((padWiz.rot + Number(el.dataset.padrot)) % 90 + 90) % 90; render(); });
    on('#padNext', 'click', () => { const w = padWiz; S.pads = S.pads || {}; S.pads[w.map] = { status: 'planned', center: w.center, size: w.size, rot: w.rot, at: new Date().toISOString(), by: S.author || '' }; persist(); w.step = 2; w.msg = null; render(); });
    on('#padPick', 'change', (el) => { if (!el.value) return; const w = padWiz; const mp = fleet.maps[w.map]; const z = mp.zones.find((x) => String(x.id) === el.value); S.pads[w.map] = { status: 'ready', zoneId: z.id, areaM2: Math.round(C.areaM2(z.rings[0].outer)), center: null, at: new Date().toISOString(), by: S.author || '' }; logEvent(`Maintenance pad set on ${mp.name}: ${z.name}`); persist(); w.step = 3; render(); });
    on('#padWhole', 'click', () => { padWiz.center = null; render(); });
    on('#padBack', 'click', () => { padWiz.step = 1; render(); });
    on('#padFind', 'click', () => padFind());
    on('#padCopy', 'click', () => copy(C.squareAt(padWiz.center, padWiz.size, padWiz.rot).map((p) => p.join(', ')).join('\n')));
    on('#sendPad', 'click', () => startTrip(modal.send, 'pad'));
    on('#sendEdge', 'click', () => startTrip(modal.send, 'edge'));
    on('[data-tripcancel]', 'click', (el, e) => { e.preventDefault(); const [id, h] = el.dataset.tripcancel.split('~'); if (h && !confirm('Stop watching and send the mower home?')) return; cancelTrip(id, !!h); });
    on('[data-sendpad]', 'click', (el, e) => { e.stopPropagation(); const [k, uu] = el.dataset.sendpad.split('~'); const mp = fleet.maps[k]; const p = padFor(k); const z = mp && p && mp.zones.find((x) => x.id === p.zoneId); if (!z) return; drawer = null; startTrip({ map: mp, mower: uu, label: z.name, pt: null }, 'pad'); });
    on('[data-mpadd]', 'click', (el) => { mpPlace = mpPlace === el.dataset.mpadd ? null : el.dataset.mpadd; mpPending = null; render(); });
    on('#mpSave', 'click', () => mpSave());
    on('#mpName', 'input', (el) => { mpPending.name = el.value; });
    on('#mpName', 'keydown', (el, e) => { if (e.key === 'Enter') mpSave(); });
    on('#mpCancel', 'click', () => { mpPending = null; render(); });
    on('[data-mpdel]', 'click', (el) => { const [k, id] = el.dataset.mpdel.split('~'); const q = mpointsFor(k).find((x) => x.id === id); if (!q || !confirm(`Delete the maintenance point “${q.name}”?`)) return; S.mpoints[k] = S.mpoints[k].filter((x) => x.id !== id); persist(); render(); });
    on('[data-mpren]', 'click', (el) => { const [k, id] = el.dataset.mpren.split('~'); const q = mpointsFor(k).find((x) => x.id === id); if (!q) return; const n = prompt('New name for this maintenance point', q.name); if (n && n.trim()) { q.name = n.trim(); persist(); render(); } });
    on('[data-sendpt]', 'click', (el, e) => { e.stopPropagation(); const [k, pid, u] = el.dataset.sendpt.split('~'); const ref = pointRef(k, pid); if (!ref) return; drawer = null; openSend(Object.assign(ref, { mower: u || null })); });
    on('[data-sendme]', 'click', (el, e) => { e.stopPropagation(); const [k, u] = el.dataset.sendme.split('~'); sendToMe(k, u); });
    on('#sendMower', 'change', (el) => { modal.send.mower = el.value; modal.html = sendHtml(modal.send); render(); });
    on('#sendGo', 'click', () => doSend(false));
    on('#sendTry', 'click', (el, e) => { e.preventDefault(); doSend(true); });
    on('#sendRelocate', 'click', (el, e) => { e.preventDefault(); const o = modal.send; sendToMe(o.map.key, o.mower); });
    on('#sendRelocate2', 'click', () => { const o = modal.send; sendToMe(o.map.key, o.mower); });
    on('[data-mapfocus]', 'click', (el) => { mapFocus = el.dataset.mapfocus; clusterFocus = null; render(); });
    on('[data-cluster]', 'click', (el, e) => { e.preventDefault(); clusterFocus = Number(el.dataset.cluster); render(); });
    on('[data-gocluster]', 'click', (el) => { const c = C.clusterStuck((S.history || []).filter((e) => !S.scopeOwner || String(e.o) === String(S.scopeOwner)), fleet, { stuckOnly: !issuesAll })[Number(el.dataset.gocluster)]; const all = C.clusterStuck(S.history, fleet); clusterFocus = all.findIndex((x) => x.map === c.map && x.center[0] === c.center[0]); mapFocus = c.map; go('map'); });
    on('#issuesAll', 'change', (el) => { issuesAll = el.checked; render(); });
    on('[data-schedday]', 'click', (el) => { schedDay = Number(el.dataset.schedday); render(); });
    on('[data-orderfor]', 'click', (el) => { drawer = null; draft = null; view = 'orders'; render(); const c = $('#cmd'); c.value = `Park ${el.dataset.orderfor} `; c.focus(); });
    // orders
    on('[data-ex]', 'click', (el) => { const c = $('#cmd'); c.value = el.dataset.ex; livePreview(c.value); scrollToDraft = true; });
    on('#cmd', 'input', (el) => livePreview(el.value));
    on('#micCmd', 'click', () => startVoice($('#cmd'), () => { livePreview($('#cmd').value); setTimeout(() => { const d = $('#draftCard'); if (d) d.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 300); }));
    on('#micBar', 'click', () => startVoice($('#cmdbar'), (txt) => planText(txt)));
    on('[data-alias]', 'change', (el) => { S.zoneAliases = Object.assign({}, S.zoneAliases); const v = el.value.split(',').map((x) => x.trim()).filter(Boolean); if (v.length) S.zoneAliases[el.dataset.alias] = v; else delete S.zoneAliases[el.dataset.alias]; persist(); toast('Nickname saved'); });
    on('#zoneTest', 'input', (el) => { const out = $('#zoneTestOut'); const r = C.resolveZones(C.normalizeSpoken(el.value), zoneList()); out.innerHTML = !el.value.trim() ? '' : r.refs.length ? '→ ' + r.refs.map((x) => `<span class="zchip">${esc(x.name)} · ${esc((fleet.maps[x.map] || {}).name || '')}</span>`).join('') : esc(r.missing || 'No zones match that.'); });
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
    on('[data-tool]', 'click', (el) => ({ bug: reportBug, idea: () => window.open('https://github.com/slipnsliders/fleet-plus/issues/new?template=idea.md&labels=idea', '_blank'), new: openWhatsNew, tour: startTour, health: openHealth, backup: openBackup, defaults: () => { if (!confirm('Put every switch back to how Fleet+ ships?')) return; S.features = {}; S.autoOpen = true; S.alerts = true; S.stackFolded = false; S.hiddenCards = {}; persist(); render(); } })[el.dataset.tool]());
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
    const parse = () => { const txt = $('#cmd').value.trim(); if (!txt) return; draft = C.parseOrder(txt, new Date(), ctx()); draft.scopeOwner = S.scopeOwner || ''; draft.apply = canApply(); scrollToDraft = true; render(); const c = $('#cmd'); if (c && !isPhone()) { c.focus(); c.setSelectionRange(c.value.length, c.value.length); } };
    on('#parse', 'click', parse);
    on('[data-svcopen]', 'click', (el, e) => { e.stopPropagation(); svcFor = svcFor === el.dataset.svcopen ? null : el.dataset.svcopen; render(); });
    on('[data-svcsave]', 'click', (el, e) => {
      e.stopPropagation(); const u = el.dataset.svcsave; const f = el.closest('[data-svcform]'); const m = mowerByUuid(u);
      const dv = f.querySelector('.svcDate').value; const at = dv ? new Date(dv + 'T12:00:00').toISOString() : new Date().toISOString();
      const hv = f.querySelector('.svcHrs').value;
      const x = { id: 's' + Date.now().toString(36), type: f.querySelector('.svcType').value, at, hrs: hv === '' ? null : Number(hv), note: f.querySelector('.svcNote').value.trim(), by: S.author || '', n: m ? m.name : '' };
      S.service = Object.assign({}, S.service); S.service[u] = (S.service[u] || []).concat(x); svcFor = null; persist(); render();
      toast(x.type === 'Blade change' ? 'Logged. Remember to reset the blade counter in Kress.' : 'Logged');
    });
    on('[data-svcdel]', 'click', (el, e) => { e.stopPropagation(); const [u, id] = el.dataset.svcdel.split('|'); if (!confirm('Delete this service entry?')) return; S.service = Object.assign({}, S.service); S.service[u] = (S.service[u] || []).filter((x) => x.id !== id); if (!S.service[u].length) delete S.service[u]; persist(); render(); });
    on('#svcCsv', 'click', () => downloadText(`fleetplus-service-log-${new Date().toISOString().slice(0, 10)}.csv`, serviceCsv()));
    on('[data-svcform] input,[data-svcform] select', 'click', (el, e) => e.stopPropagation());
    on('#trkMap', 'change', (el) => { trk.map = el.value; trk.sel = null; render(); });
    on('[data-trkmap]', 'click', (el) => { trk.map = el.dataset.trkmap; trk.sel = null; render(); });
    on('#trkZoom', 'click', () => { trk.whole = !trk.whole; render(); });
    on('#trkMower', 'change', (el) => { trk.mower = el.value; render(); });
    on('#trkDays', 'change', (el) => { trk.days = Number(el.value); render(); });
    on('[data-trkst]', 'click', (el) => { trk.status = el.dataset.trkst; render(); });
    on('[data-trk]', 'click', (el, e) => { if (e.target.closest('.trkform,a,button,select,input')) return; trk.sel = trk.sel === el.dataset.trk ? null : el.dataset.trk; const ev = (S.history || []).find((x) => x.k === trk.sel); if (ev && ev.m && !trk.map) trk.map = ev.m; render(); });
    on('[data-pin]', 'click', (el) => { trk.sel = el.dataset.pin; render(); const r = root.querySelector('.trk.sel'); if (r) r.scrollIntoView({ block: 'nearest' }); });
    on('[data-trklog]', 'click', (el, e) => { e.preventDefault(); trk.open = el.dataset.trklog; trk.sel = el.dataset.trklog; render(); const n = $('#trkNote'); if (n) n.focus(); });
    on('[data-trksave]', 'click', (el) => { const k = el.dataset.trksave; S.issueLog = Object.assign({}, S.issueLog); const v = { cause: $('#trkCause').value, note: $('#trkNote').value.trim(), fixed: $('#trkFixed').checked, by: S.author || '', at: new Date().toISOString() }; if (v.cause || v.note || v.fixed) S.issueLog[k] = v; else delete S.issueLog[k]; trk.open = null; persist(); render(); toast('Logged'); });
    on('#trkCsv', 'click', () => downloadText(`fleetplus-stuck-tracker-${new Date().toISOString().slice(0, 10)}.csv`, trackerCsv()));
    on('[data-fixspot]', 'click', (el) => { trk.fixOpen = Number(el.dataset.fixspot); render(); const n = $('#fixNote'); if (n) n.focus(); });
    on('[data-fixsave]', 'click', (el) => { const inScope = (e) => !S.scopeOwner || String(e.o) === String(S.scopeOwner); const c = C.clusterStuck((S.history || []).filter(inScope), fleet, { stuckOnly: !issuesAll })[Number(el.dataset.fixsave)]; if (!c) return; S.spotFixes = (S.spotFixes || []).concat({ id: 'f' + Date.now().toString(36), map: c.map, center: c.center, at: new Date().toISOString(), note: ($('#fixNote').value || '').trim(), by: S.author || '', where: c.where }); trk.fixOpen = null; persist(); render(); toast('Spot marked fixed. Fleet+ will flag it if it comes back.'); });
    const zlNow = () => zoneList();
    on('#walkGo', 'click', () => { const zl = zlNow(); walkSet(walkStart(zl), zl); render(); });
    on('[data-walk]', 'click', (el, e) => { e.preventDefault(); walkSet(Number(el.dataset.walk), zlNow()); render(); const m = root.querySelector('.main'); if (m) m.scrollTop = 0; });
    on('#zdesc', 'input', (el) => {
      walk.desc = el.value; const d = C.describeZone(el.value);
      if (!walk.nameEdited) { walk.name = d.name; const n = $('#zname'); if (n) n.value = d.name; }
      if (!walk.aliasEdited) { walk.alias = d.aliases.join(', '); const a = $('#zalias'); if (a) a.value = walk.alias; }
      const w = $('#zwarn'); if (w) { const c = C.parseZoneName(walk.name); w.textContent = walk.name ? `You’ll be able to say “${c ? sayZone(c) : walk.name.toLowerCase()}”${walk.alias ? ' or “' + walk.alias.split(',')[0].trim() + '”' : ''}.` : ''; }
    });
    on('#zname', 'input', (el) => { walk.name = el.value; walk.nameEdited = !!el.value.trim(); });
    on('#zalias', 'input', (el) => { walk.alias = el.value; walk.aliasEdited = true; });
    on('#micZone', 'click', () => startVoice($('#zdesc')));
    const walkSave = () => {
      const zl = zlNow(); const z = zl[walk.i]; if (!z) return; const key = z.map + '|' + z.id;
      const nm = (walk.name || '').trim(); const al = (walk.alias || '').split(',').map((x) => x.trim()).filter(Boolean);
      S.zoneLabels = Object.assign({}, S.zoneLabels); S.zoneAliases = Object.assign({}, S.zoneAliases);
      if (nm && nm !== z.kressName) S.zoneLabels[key] = { name: nm, desc: (walk.desc || '').trim(), at: new Date().toISOString() }; else delete S.zoneLabels[key];
      if (al.length) S.zoneAliases[key] = al; else delete S.zoneAliases[key];
      applyLabels(fleet); persist();
    };
    const walkNext = (d) => { const zl = zlNow(); const i = walk.i + d; if (i >= zl.length) { walk = null; toast('That’s every zone. Try “go mow …” in the Scheduler.'); } else walkSet(Math.max(0, i), zl); render(); };
    on('#zsave', 'click', () => { walkSave(); walkNext(1); });
    on('#zskip', 'click', () => walkNext(1));
    on('#zprev', 'click', () => walkNext(-1));
    on('#zdone', 'click', () => { if ((walk.name || '').trim() || (walk.alias || '').trim()) walkSave(); walk = null; render(); });
    on('#zdesc', 'keydown', (el, e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); walkSave(); walkNext(1); } });
    const irrSet = (k, v, rerender = true) => { S.irrigation = Object.assign(irrState(), { [k]: v }); persist(); if (rerender) render(); };
    on('#irrS', 'change', (el) => irrSet('s', el.value)); on('#irrE', 'change', (el) => irrSet('e', el.value));
    on('#irrWhen', 'change', (el) => irrSet('when', el.value)); on('#irrWhere', 'change', (el) => irrSet('where', el.value));
    on('#irrWhy', 'change', (el) => irrSet('why', el.value)); on('#irrUntil', 'change', (el) => irrSet('until', el.value));
    on('#irrHoles', 'change', (el) => irrSet('holes', el.value));
    on('[data-irrday]', 'click', (el) => { const d = Number(el.dataset.irrday); const ds = irrState().days; irrSet('days', ds.includes(d) ? ds.filter((x) => x !== d) : ds.concat(d)); });
    on('#irrBox', 'toggle', (el) => { S.irrOpen = el.open; });
    on('#irrGo', 'click', () => { const h = $('#irrHoles'); if (h) S.irrigation = Object.assign(irrState(), { holes: h.value }); const txt = irrigationText(irrState()); draft = Object.assign(C.parseOrder(txt, new Date(), ctx()), { scopeOwner: S.scopeOwner || '', apply: canApply() }); scrollToDraft = true; persist(); render(); });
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
        const pausedHits = hit.filter((x) => x.method === 'pause'); for (const x of pausedHits) await endPauses(x);
        if (pausedHits.length && !hit.some((x) => x.apply && x.method !== 'pause')) { o.apply = false; o.end = new Date().toISOString(); next.orders.push(o); S = next; await persist(); draft = null; banner = { cls: 'ok', text: `Ended the pause on ${pausedHits.length} order(s). The mowers are back on their schedule.` }; render(); return; }
        o.apply = false; o.end = new Date().toISOString(); next.orders.push(o);
        if (canApply() && hit.some((x) => x.apply)) return preview(next, { title: `Resume: cancel ${hit.length} order(s) and restore schedules`, subtitle: 'These maps go back to the schedule they had before Fleet+ edited them.', okLabel: 'Restore schedules', done: 'Schedules restored.' });
        S = next; await persist(); draft = null; banner = { cls: 'ok', text: hit.length ? `Cancelled ${hit.length} order(s).` : 'Nothing was parked.' }; render(); return;
      }
      if (new Date(o.end) <= new Date(o.start)) { toast('End must be after start'); return; }
      if (new Date(o.end) - new Date(o.start) > C.LOOKAHEAD_DAYS * DAY) o.apply = false;
      next.orders.push(o);
      if (o.apply && canApply() && o.action === 'park' && offerPause(o, next)) return;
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
      if (o.method === 'pause') {
        busy = true; render(); const bad = await endPauses(o); S = next; await persist(); busy = false;
        banner = bad.length ? { cls: 'warn', text: `Order cancelled, but ${bad.join(', ')} didn’t answer. ${bad.length > 1 ? 'They' : 'It'} will restart on ${bad.length > 1 ? 'their' : 'its'} own when the pause runs out.` } : { cls: 'ok', text: 'Order cancelled. The mowers are back on their schedule.' };
        logEvent('Ended mowers’ pause: ' + C.orderSummary(o)); render(); return;
      }
      if (o.apply && canApply()) return preview(next, { title: 'Cancel order and restore schedules?', subtitle: C.orderSummary(o), okLabel: 'Cancel & restore', done: 'Order cancelled.' });
      S = next; await persist(); render();
    });
    on('[data-copy]', 'click', (el) => { const o = S.orders.find((x) => x.id === el.dataset.copy); if (o) copy(C.orderSummary(o)); });
    on('[data-force]', 'click', async (el) => {
      if (!confirm('Overwrite the schedule someone changed in the Kress app with the Fleet+ version?')) return;
      busy = true; render();
      try { S.maps[el.dataset.force].conflict = null; await withLock(() => C.reconcile({ api, fleet, state: S, force: true, onlyKeys: [el.dataset.force] })); mapsDirty = true; logEvent('Overwrote schedule after conflict'); await persist(); fleet = await loadAll(); banner = { cls: 'ok', text: 'Schedule overwritten.' }; } catch (e) { banner = { cls: 'bad', text: e.message }; }
      busy = false; render();
    });
    on('#rConnect', 'click', async () => {
      const repo = ($('#rRepo').value || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, ''); const token = ($('#rToken').value || '').trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) { toast('Enter owner/repo and a token'); return; }
      S.runner = { repo, token, on: false }; busy = true; render();
      try {
        const info = await gh(''); if (!info.private) throw new Error('That repo is public. Make it private first (it holds your orders and course data).');
        const wf = await gh(`/actions/workflows/${RUNNER_WF}`, { allow404: true }); if (!wf) throw new Error(`No ${RUNNER_WF} workflow in that repo yet (see the setup guide).`);
        await pullRunner({ history: true }); await persist();
        banner = { cls: 'ok', text: '☁ Connected. Run a sign-in check next.' };
      } catch (e) { S.runner = null; banner = { cls: 'bad', text: '☁ ' + e.message }; }
      busy = false; render();
    });
    on('[data-rrun]', 'click', async (el) => { try { const t = await ghDispatch(el.dataset.rrun); waitForRunner(t, el.dataset.rrun); toast('Runner started'); } catch (e) { banner = { cls: 'bad', text: '☁ ' + e.message }; render(); } });
    on('#rRefresh', 'click', async () => { await pullRunner({ history: true }); await persist(); render(); });
    on('#rDisconnect', 'click', async () => { if (!confirm(runnerOn() ? 'Disconnect the runner? It keeps running on GitHub until you disable its workflow; this device goes back to sending orders itself.' : 'Disconnect the runner from this device?')) return; S.runner = null; runnerEngine = null; await persist(); render(); });
    on('#rPause', 'click', async () => { S.runner.paused = !S.runner.paused; try { await pushOrders(S.runner.paused ? 'runner paused' : 'runner resumed', { dispatch: false }); toast(S.runner.paused ? 'Runner paused: it won’t change any schedules' : 'Runner resumed'); } catch (e) { banner = { cls: 'bad', text: '☁ ' + e.message }; } await persist(); render(); });
    on('#rHandover', 'click', async () => {
      if (!confirm('Let the runner send orders?\n\nFrom now on the runner sends and restores schedules. Schedules this device changed are handed over so the runner can put them back. Every Fleet+ device connected to this runner shares the same orders.')) return;
      busy = true; render();
      try {
        const doc = await ghRead('orders.json'); S.runner.on = true; S.runner.synced = false;
        S.orders = mergeOrders(S.orders, (doc && doc.orders) || []);
        if (Object.keys(S.maps || {}).length) { await ghWrite('handoff.json', { maps: S.maps, at: new Date().toISOString(), by: S.author || '' }, 'Fleet+: hand over edited schedules'); S.maps = {}; mapsDirty = true; }
        await pushOrders('runner takes over');
        logEvent('Runner took over sending orders'); banner = { cls: 'ok', text: '☁ The runner now sends orders. Checking its first run…' };
      } catch (e) { S.runner.on = false; banner = { cls: 'bad', text: '☁ ' + e.message }; }
      await persist(); busy = false; render();
    });
    on('[data-rforce]', 'click', async (el) => { if (!confirm('Overwrite the schedule someone changed in the Kress app with the Fleet+ version?')) return; S.runner.force = ((S.runner.force || []).filter((f) => f.key !== el.dataset.rforce)).concat({ key: el.dataset.rforce, at: new Date().toISOString() }); try { await pushOrders('overwrite after conflict'); } catch (e) { banner = { cls: 'bad', text: '☁ ' + e.message }; } await persist(); render(); });
    on('[data-rforget]', 'click', async (el) => { S.runner.force = ((S.runner.force || []).filter((f) => f.key !== el.dataset.rforget)).concat({ key: el.dataset.rforget, at: new Date().toISOString(), forget: true }); try { await pushOrders('keep Kress version after conflict'); } catch (e) { banner = { cls: 'bad', text: '☁ ' + e.message }; } logEvent('Kept Kress schedule after conflict (runner)'); await persist(); render(); });
    on('#pauseGo', 'click', () => doPause());
    on('#pauseSched', 'click', () => { const { o, next } = modal.pause; modal = null; preview(next, { title: 'Send to mowers?', subtitle: `${C.orderSummary(o)}. Fleet+ edits these map schedules now and restores them after ${C.fmtTime(new Date(o.end))} ${new Date(o.end).toLocaleDateString()}.`, okLabel: 'Confirm & send', done: 'Order sent. Schedules will be restored when it ends.' }); });
    on('#updNow', 'click', () => doUpdate());
    on('#updAgain', 'click', () => window.open(USERSCRIPT_URL + '?v=' + Date.now(), '_blank'));
    on('#updReload', 'click', () => location.reload());
    on('#updDismiss', 'click', (el, e) => { e.preventDefault(); updState = null; render(); });
    on('#updCheck', 'click', async () => { updState = 'checking'; render(); await checkLatest(true); updState = updAvailable() ? null : 'uptodate'; render(); });
    on('[data-forget]', 'click', async (el) => { delete S.maps[el.dataset.forget]; mapsDirty = true; logEvent('Kept Kress schedule after conflict; Fleet+ will not restore that map'); await persist(); render(); });
    on('#author', 'change', (el) => { S.author = el.value.trim(); persist(); });
    on('#export', 'click', () => copy(S.orders.filter((o) => !o.cancelled).sort((a, b) => new Date(a.start) - new Date(b.start)).map(C.orderSummary).join('\n')));
    on('#exportjson', 'click', () => copy(JSON.stringify(S, null, 2)));
  }

  if (hasChrome) { try { chrome.storage.local.get(['fpUpdProblem'], (v) => { if (v && v.fpUpdProblem) { updProblem = v.fpUpdProblem; render(); } }); } catch (e) { /* not the extension */ } }
  setTimeout(() => { if (S.latestVer) latestVer = S.latestVer; checkLatest(false).then(() => { if (updAvailable()) { renderStack(); if (app.classList.contains('open')) render(); } }); }, 1500);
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

