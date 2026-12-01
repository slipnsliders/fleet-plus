"""Fleet+ screenshots with a made-up course (Pinecrest Golf Club). Run: python3 test/demo.py"""
import json, asyncio, re, math, datetime, random
from playwright.async_api import async_playwright
random.seed(7)
core = open('extension/core.js').read(); ui = open('extension/ui.js').read()
LAT0, LNG0 = 43.8100, -111.2400
M_LAT = 1 / 111000; M_LNG = 1 / (111000 * math.cos(math.radians(LAT0)))

def pt(x, y):  # meters east/north of the course origin → [lat, lng]
    return [LAT0 + y * M_LAT, LNG0 + x * M_LNG]

def blob(cx, cy, rx, ry, n=48, wob=0.08, rot=0):
    out = []
    for i in range(n):
        a = 2 * math.pi * i / n
        r = 1 + wob * math.sin(3 * a + cx) + wob * 0.6 * math.cos(5 * a + cy)
        x, y = rx * r * math.cos(a), ry * r * math.sin(a)
        xr, yr = x * math.cos(rot) - y * math.sin(rot), x * math.sin(rot) + y * math.cos(rot)
        out.append(pt(cx + xr, cy + yr))
    return out

def fairway(path, width, n=10):
    """Capsule-ish polygon along a polyline of (x, y) meter points."""
    left, right = [], []
    for i, (x, y) in enumerate(path):
        x2, y2 = path[min(i + 1, len(path) - 1)]; x1, y1 = path[max(i - 1, 0)]
        dx, dy = x2 - x1, y2 - y1; L = math.hypot(dx, dy) or 1
        nx, ny = -dy / L, dx / L
        w = width * (0.75 + 0.35 * math.sin(i * 1.3))
        left.append(pt(x + nx * w, y + ny * w)); right.append(pt(x - nx * w, y - ny * w))
    return left + right[::-1]

def ring(points): return {"points": points, "children": []}

MAPS = {
  'RANGE': {"name": "Practice Range", "lid": 11, "zones": [
      (1, "Range Tee", blob(0, 0, 60, 22)), (2, "Landing Area", blob(0, 170, 95, 110)), (3, "Target Greens", blob(-40, 300, 35, 28))],
      "excl": [("Target bunker", blob(-15, 290, 8, 6, 20))], "station": pt(-70, -10)},
  'FRONT': {"name": "Front Nine", "lid": 11, "zones": [
      (1, "05 Rough", fairway([(250 + i * 8, -60 + i * 26) for i in range(14)], 28)),
      (2, "05 Surround", blob(370, 330, 22, 18)),
      (3, "07 Rough", fairway([(470 + i * 4, 320 - i * 27) for i in range(14)], 30)),
      (4, "07 Approach", blob(520, -60, 24, 19)),
      (5, "Zone 5", fairway([(205 + i * 8, -40 + i * 24) for i in range(12)], 12))],
      "excl": [("Bunker 3L", blob(330, 250, 9, 6, 20)), ("Bunker 7 greenside", blob(540, -40, 10, 7, 20)), ("Pond", blob(430, 120, 25, 40, 30))], "station": pt(300, -90)},
  'BACK': {"name": "Back Nine", "lid": 11, "zones": [
      (1, "12 Rough", fairway([(-300 - i * 6, 80 + i * 25) for i in range(15)], 30)),
      (2, "12 Surround", blob(-395, 470, 23, 18)),
      (3, "15 Rough", fairway([(-520 + i * 3, 460 - i * 26) for i in range(14)], 28)),
      (4, "15 Tee", blob(-480, 90, 22, 18))],
      "excl": [("Fescue mound", blob(-360, 300, 14, 10, 20)), ("Bunker 15R", blob(-470, 130, 9, 6, 20))], "station": pt(-430, 40)},
  'CLUB': {"name": "Clubhouse Lawns", "lid": 12, "zones": [
      (1, "Event Lawn", blob(0, -200, 45, 30)), (2, "Short Game Green", blob(90, -200, 25, 20)), (3, "Entry Lawns", blob(30, -280, 70, 18))],
      "excl": [("Patio", blob(20, -195, 12, 8, 20))], "station": pt(-30, -235)},
}
def zone_center(mk, zid):
    pts = [z for z in MAPS[mk]["zones"] if z[0] == zid][0][2]
    return [sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)]

def slot(day, h, dur, zones, pi):
    return {"enabled": True, "product_item": pi, "day": day, "starts_at": int(h * 3600), "duration": int(dur * 3600), "zones": zones, "zones_type": "mowing", "operations": [1], "zones_ordered": False, "border_cut": False}

# mowers: uuid → (name, model, map, zones, online, battery, status, error, blade_used_h, cycles, work_h, schedule)
MOWERS = {
  'R1': ("Range 1", "KR238", 'RANGE', [1, 2], True, 82, 7, 0, 123, 211, 1420, [(d, 18, 10, [2]) for d in range(7)]),
  'R2': ("Range 2", "KR236", 'RANGE', [2, 3], True, 57, 0, 9, 71, 188, 1302, [(d, 19, 9, [3, 2]) for d in range(7)]),
  'F3': ("Hole 5", "KR236S", 'FRONT', [1, 2], True, 100, 1, 0, 44, 96, 640, [(d, 21, 7, [1, 2]) for d in range(7)]),
  'F7': ("Hole 7", "KR236S", 'FRONT', [3, 4], True, 91, 7, 0, 98, 120, 801, [(d, 20, 8, [3, 4]) for d in range(7)]),
  'B12': ("Hole 12", "KR236S", 'BACK', [1, 2], True, 15, 7, 0, 60, 140, 910, [(d, 21, 7, [1, 2]) for d in range(7)]),
  'B15': ("Hole 15", "KR236S", 'BACK', [3, 4], True, 100, 30, 0, 130, 160, 1003, [(d, 20, 8, [3, 4]) for d in range(7)]),
  'C1': ("Clubhouse", "KR172", 'CLUB', [1, 3], False, 64, 1, 0, 30, 70, 400, [(d, 5, 4, [1, 3]) for d in range(1, 6)]),
  'C2': ("Short Game", "KR172", 'CLUB', [2], True, 100, 1, 0, 52, 88, 520, [(d, 4, 3, [2]) for d in range(7)]),
}
NOW = datetime.datetime.now()
def iso(dt): return dt.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def live(u):
    n, model, mk, zones, online, bt, ls, le, blade, cyc, wh, _ = MOWERS[u]
    pos = zone_center(mk, zones[-1])
    if u == 'R2': pos = [zone_center('RANGE', 3)[0] + 1 * M_LAT, zone_center('RANGE', 3)[1] + 1 * M_LNG]
    if u in ('R1', 'F7', 'B12'): pos = [pos[0] + random.uniform(-20, 20) * M_LAT, pos[1] + random.uniform(-20, 20) * M_LNG]
    seen = NOW - datetime.timedelta(minutes=random.randint(1, 9)) if online else NOW - datetime.timedelta(days=3, hours=4)
    st = {"cfg": {"sc": {"slots": []}}, "dat": {"tm": iso(seen), "ls": ls, "le": le, "bt": {"p": bt, "nr": cyc, "c": 1 if ls == 1 and bt < 100 else 0}, "st": {"b": blade * 60, "wt": wh * 60, "d": wh * 1600}, "fw": "1.4.2+5 - 3.41.0+12"}}
    caps = ["maps", "mqtt", "rtk"] + (["goto"] if u in ("R1", "R2", "F3", "F7", "B12", "B15") else [])
    return {"product_item": {"uuid": u, "capabilities": caps, "serial_number": "2025%08d" % (abs(hash(u)) % 10**8), "product": {"code": model, "specifications": {"consumable_replacements": [{"consumable": "blade", "counter": "global", "value": 486000}]}}, "preferences": {"name": n, "timezone": "America/Boise"}},
            "online": online, "status": {"state": json.dumps(st)}, "counters": {"blade_work_time": blade * 3600, "mower_work_time": wh * 3600, "distance_covered": wh * 1600 * 1000},
            "position": {"timestamp": iso(seen), "position": pos}}

SCHED = {mk: {"exclude_nights": False, "temperature_threshold_low": None, "slots": [slot(d, h, dur, z, u) for u, m in MOWERS.items() if m[2] == mk for (d, h, dur, z) in m[11]]} for mk in MAPS}
def mapdetail(mk):
    m = MAPS[mk]
    return {"map": {"id": mk, "name": m["name"], "active": True}, "metadata": {"height": 45}, "schedule": SCHED[mk],
            "layers": {"boundaries": [{"id": zid, "name": nm, "contours": [ring(p)], "zones": [{"id": zid, "name": nm, "type": "mowing", "contours": [ring(p)]}]} for zid, nm, p in m["zones"]],
                       "exclusions": [{"id": i + 1, "enabled": True, "name": nm, "contours": [ring(p)]} for i, (nm, p) in enumerate(m["excl"])],
                       "markers": [{"id": 1, "type": "base_station", "record": m["station"]}]}}

# A season of stuck history with real patterns
hist = []
def ev(u, code, where, days_ago, hour, jit=2.5):
    mk = MOWERS[u][2]; c = where if isinstance(where, list) else zone_center(mk, where)
    t = (NOW - datetime.timedelta(days=days_ago)).replace(hour=hour, minute=random.randint(0, 59))
    p = [c[0] + random.uniform(-jit, jit) * M_LAT, c[1] + random.uniform(-jit, jit) * M_LNG]
    hist.append({"k": f"{u}|{iso(t)}|{code}", "t": iso(t), "u": u, "n": MOWERS[u][0], "m": f"70941|{MAPS[mk]['lid']}|{mk}", "o": 70941, "c": code, "p": p, "rec": iso(t)})
lip7 = [MAPS['FRONT']['excl'][1][1][0][0] + 3 * M_LAT, MAPS['FRONT']['excl'][1][1][0][1]]  # edge of the greenside bunker
for d, h in [(41, 5), (33, 6), (27, 5), (20, 6), (12, 5), (6, 6), (2, 5)]: ev('F7', 2 if d % 2 else 1, lip7, d, h)
for d, h in [(30, 21), (18, 22), (9, 21), (1, 20)]: ev('R2', 9, 3, d, h, 4)
for d, h in [(25, 23), (14, 2), (4, 23)]: ev('B12', 104, [zone_center('BACK', 1)[0] + 60 * M_LAT, zone_center('BACK', 1)[1] - 15 * M_LNG], d, h, 3)
for d, h in [(16, 4), (3, 5)]: ev('C2', 15, MAPS['CLUB']['station'], d, h, 2)
ev('B15', 11, 4, 22, 1); ev('F3', 12, 1, 8, 3); ev('R1', 5, 2, 10, 19, 30)
hist.sort(key=lambda e: e["t"])

today = NOW.replace(hour=0, minute=0, second=0, microsecond=0)
def nextdow(dow):  # JS getDay numbering
    d = (dow - ((today.weekday() + 1) % 7)) % 7 or 7
    return today + datetime.timedelta(days=d)
thu, sat = nextdow(4), nextdow(6)
ORDERS = [
  {"id": "o1", "raw": "Park all mowers every night 3-5am for irrigation", "action": "park", "category": "irrigation", "reason": "irrigation",
   "targets": {"all": True, "names": [], "models": [], "zones": [], "zoneNames": [], "owners": []}, "start": iso(today + datetime.timedelta(hours=3)), "end": iso(today + datetime.timedelta(hours=5)),
   "repeat": {"days": [0, 1, 2, 3, 4, 5, 6], "s": 180, "e": 300, "until": None}, "notes": [], "understood": True, "apply": True, "author": "Benton Hodges", "created": iso(NOW - datetime.timedelta(days=9)), "scopeOwner": ""},
  {"id": "o2", "raw": f"Skip mowing {thu.month}/{thu.day} for aerification", "action": "park", "category": "aerification", "reason": "aerification",
   "targets": {"all": True, "names": [], "models": [], "zones": [], "zoneNames": [], "owners": []}, "start": iso(thu), "end": iso(thu + datetime.timedelta(days=1)), "notes": [], "understood": True, "apply": True, "author": "Benton Hodges", "created": iso(NOW - datetime.timedelta(hours=20)), "scopeOwner": ""},
  {"id": "o3", "raw": "Hold the Event Lawn Saturday 7am-6pm for the member-guest", "action": "park", "category": "event", "reason": "the member-guest",
   "targets": {"all": True, "names": [], "models": [], "zones": [1], "zoneNames": ["Event Lawn"], "owners": []}, "start": iso(sat + datetime.timedelta(hours=7)), "end": iso(sat + datetime.timedelta(hours=18)), "notes": [], "understood": True, "apply": True, "author": "Eugene", "created": iso(NOW - datetime.timedelta(hours=3)), "scopeOwner": ""},
]
def dago(d): return iso(NOW - datetime.timedelta(days=d))
SPOTFIXES = [
  {"id": "f1", "map": "70941|11|RANGE", "center": zone_center('RANGE', 3), "at": dago(15), "note": "Raised cut height on target green collar", "by": "Eugene", "where": "Target Greens"},
  {"id": "f2", "map": "70941|12|CLUB", "center": MAPS['CLUB']['station'], "at": dago(2), "note": "Leveled the dock pad, cleaned contacts", "by": "Benton Hodges", "where": "base station"},
]
ISSUELOG = {}
for e in hist:
    if e["u"] == "F7": ISSUELOG[e["k"]] = {"cause": "Bunker lip", "note": "Dew + lip on 7 greenside", "by": "Eugene", "at": e["t"]}
    if e["u"] == "B12": ISSUELOG[e["k"]] = {"cause": "Wet / steep slope", "note": "", "by": "Benton Hodges", "at": e["t"]}
SERVICE = {
  "F7": [{"id": "s1", "type": "Blade change", "at": dago(19), "hrs": 762.5, "note": "Full set, part 51930", "by": "Eugene", "n": "Hole 7"},
         {"id": "s2", "type": "Wheels / tires", "at": dago(6), "hrs": 795.0, "note": "Front right wheel replaced (scuffed)", "by": "Eugene", "n": "Hole 7"}],
  "R2": [{"id": "s3", "type": "Wash / clean", "at": dago(4), "hrs": None, "note": "Range balls packed under deck", "by": "Benton Hodges", "n": "Range 2"}],
  "B12": [{"id": "s4", "type": "Firmware update", "at": dago(11), "hrs": None, "note": "Updated from Kress app", "by": "Benton Hodges", "n": "Hole 12"},
          {"id": "s5", "type": "Blade change", "at": dago(30), "hrs": 845.0, "note": "", "by": "Eugene", "n": "Hole 12"}],
}
MPOINTS = {"70941|11|FRONT": [{"id": "mp1", "name": "Maintenance shop", "p": pt(253, -52), "at": dago(3), "by": "Benton Hodges"}],
           "70941|11|BACK": [{"id": "mp2", "name": "Wash pad by 15 tee", "p": zone_center('BACK', 4), "at": dago(3), "by": "Eugene"}],
           "70941|11|RANGE": [{"id": "mp3", "name": "Range barn", "p": zone_center('RANGE', 1), "at": dago(3), "by": "Benton Hodges"}]}
STORE = {"history": hist, "mpoints": MPOINTS, "orders": ORDERS, "spotFixes": SPOTFIXES, "issueLog": ISSUELOG, "service": SERVICE, "seenVersion": "0.12.0", "tourDone": True, "author": "Benton Hodges", "templates": ["Park all mowers 3-6am tonight for irrigation", "Park the Event Lawn Saturday 7am-6pm for an event"],
         "notes": {"F7": [{"id": "n1", "text": "Greenside bunker lip on 7: lifts mowers most early mornings. Asked crew to add a no-go buffer.", "at": iso(NOW - datetime.timedelta(days=2)), "by": "Benton Hodges", "pin": True},
                         {"id": "n2", "text": "Front right wheel scuffed, check Friday.", "at": iso(NOW - datetime.timedelta(days=1)), "by": "Eugene"}]}}

def weather():
    hrs = [today + datetime.timedelta(hours=i) for i in range(72)]
    temp = [round(29 + 2 * math.sin(i) if (h.date() == (today + datetime.timedelta(days=1)).date() and 2 <= h.hour <= 7) else 38 + 10 * math.sin((h.hour - 9) / 24 * 2 * math.pi), 1) for i, h in enumerate(hrs)]
    rain = [0.14 if (h.date() == (today + datetime.timedelta(days=1)).date() and h.hour in (16, 17)) else 0.0 for h in hrs]
    return {"hourly": {"time": [h.strftime('%Y-%m-%dT%H:00') for h in hrs], "temperature_2m": temp, "precipitation": rain, "precipitation_probability": [0] * 72, "wind_gusts_10m": [14 + (h.hour % 6) for h in hrs]}}

async def route(r):
    u = r.request.url; meth = r.request.method
    if 'open-meteo' in u: return await r.fulfill(json=weather())
    if 'version.json' in u: return await r.fulfill(json={"version": "0.7.0"})
    if '/api/dealer/' in u: return await r.fulfill(status=403, json={})
    if u.endswith('/api/actor'): return await r.fulfill(json={"data": {"id": 70941, "name": "Benton", "surname": "Hodges"}})
    if re.search(r'/users/70941/locations$', u): return await r.fulfill(json={"data": [{"location": {"id": 11, "name": "Pinecrest Golf Club"}, "permission": "owner"}, {"location": {"id": 12, "name": "Pinecrest Clubhouse"}, "permission": "owner"}]})
    m = re.search(r'/locations/(\d+)/maps$', u)
    if m: return await r.fulfill(json={"data": [{"map": {"id": k, "name": v["name"], "active": True}, "product_items_allocated": [x for x, mm in MOWERS.items() if mm[2] == k]} for k, v in MAPS.items() if v["lid"] == int(m.group(1))]})
    m = re.search(r'/locations/(\d+)/items$', u)
    if m: return await r.fulfill(json={"data": {"product_items": [{"uuid": x} for x, mm in MOWERS.items() if MAPS[mm[2]]["lid"] == int(m.group(1))]}})
    m = re.search(r'/product-items/(\w+)$', u)
    if m: return await r.fulfill(json={"data": live(m.group(1))})
    m = re.search(r'/maps/(\w+)/schedule$', u)
    if m and meth == 'PUT': SCHED[m.group(1)] = json.loads(r.request.post_data); return await r.fulfill(json={"data": {}})
    m = re.search(r'/maps/(\w+)$', u)
    if m: return await r.fulfill(json={"data": mapdetail(m.group(1))})
    return await r.fulfill(body='<html><head><meta name="csrf-token" content="demo"></head><body style="margin:0;background:#cfe3ee;font-family:sans-serif"><div style="background:#b5121b;color:#fff;padding:18px 24px;font-size:20px;font-weight:700">Kress Fleet</div></body></html>', content_type='text/html')

R = "document.querySelector('#fleetplus-host').shadowRoot"
async def js(pg, code): return await pg.evaluate("()=>{const R=%s; %s}" % (R, code))

async def boot(b, vp, path='/home', openit=True, geo=None):
    pg = await b.new_page(viewport=vp, device_scale_factor=2, **({'geolocation': geo, 'permissions': ['geolocation']} if geo else {}))
    pg.on('pageerror', lambda e: print('PAGE ERROR', e))
    await pg.route('**/*', route)
    await pg.add_init_script("""
      window.webkitSpeechRecognition = class { constructor(){ this.lang='en-US'; }
        start(){ const said = window.__say || 'go mow number five rough'; const words = said.split(' '); let i = 0;
          const tick = () => { i++; const part = words.slice(0, i).join(' '); const fin = i >= words.length;
            const res = [{ 0: { transcript: part }, isFinal: fin, length: 1 }];
            this.onresult && this.onresult({ resultIndex: 0, results: res });
            if (!fin) setTimeout(tick, 60); else setTimeout(() => this.onend && this.onend(), 80); };
          setTimeout(tick, 100); }
        stop(){ this.onend && this.onend(); } }; window.SpeechRecognition = window.webkitSpeechRecognition;""")
    await pg.goto('https://fleet.kress.com' + path)
    await pg.evaluate("s=>localStorage.setItem('fleetplus.v2',JSON.stringify(s))", STORE)
    if openit: await pg.evaluate('window.__fleetPlusOpenOnLoad=true')
    await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui); await pg.wait_for_timeout(1800)
    await js(pg, "const d=R.querySelector('#dismiss'); if(d) d.click();"); await pg.wait_for_timeout(200)
    return pg

async def nav(pg, v):
    await js(pg, "const b=[...R.querySelectorAll('[data-nav=\"%s\"]')].find(x=>x.offsetParent)||R.querySelector('[data-nav=\"%s\"]'); b.click()" % (v, v)); await pg.wait_for_timeout(350)

async def main():
    out = 'test/demo'
    import os; os.makedirs(out, exist_ok=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        D = {'width': 1440, 'height': 900}; P = {'width': 390, 'height': 844}
        pg = await boot(b, D)
        await pg.screenshot(path=f'{out}/01-desktop-overview.png')
        await nav(pg, 'map'); await pg.screenshot(path=f'{out}/02-desktop-all-maps.png')
        await js(pg, "R.querySelector('[data-mapfocus=\"70941|11|FRONT\"]').click()"); await pg.wait_for_timeout(300)
        await js(pg, "const c=R.querySelector('circle[data-cluster]'); if(c) c.dispatchEvent(new MouseEvent('click',{bubbles:true}))"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'{out}/03-desktop-map-front-nine.png')
        await nav(pg, 'issues'); await pg.screenshot(path=f'{out}/04-desktop-issues-stuck-spots.png')
        await nav(pg, 'schedule'); await pg.screenshot(path=f'{out}/05-desktop-schedule.png')
        await nav(pg, 'orders')
        await js(pg, "R.querySelector('#micCmd').click()"); await pg.wait_for_timeout(250)
        await pg.screenshot(path=f'{out}/06a-desktop-scheduler-listening.png')
        await pg.wait_for_timeout(1500)
        await js(pg, "R.querySelector('.main').scrollTop=0"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/06-desktop-scheduler-mow.png')
        print('voice → box:', await js(pg, "return R.querySelector('#cmd').value"), '| preview:', await js(pg, "const d=R.querySelector('#draftCard'); return d? d.innerText.split('\\n').slice(0,6).join(' / '):'none'"))
        await js(pg, "R.querySelector('#save').click()"); await pg.wait_for_timeout(800)
        await pg.screenshot(path=f'{out}/06b-desktop-scheduler-confirm.png')
        await js(pg, "R.querySelector('#confirm').click()"); await pg.wait_for_timeout(1200)
        await js(pg, "const d=R.querySelector('#dismiss'); if(d) d.click();")
        await nav(pg, 'zones'); await pg.screenshot(path=f'{out}/06c-desktop-zone-names.png')
        await js(pg, "const i=R.querySelector('#zoneTest'); i.value='front nine roughs'; i.dispatchEvent(new Event('input'))"); await pg.wait_for_timeout(200)
        print('zone test:', await js(pg, "return R.querySelector('#zoneTestOut').innerText"))
        await nav(pg, 'orders')
        await js(pg, "const w=R.querySelector('#irrWhere'); w.value='front'; w.onchange()"); await pg.wait_for_timeout(200)
        await js(pg, "const w=R.querySelector('#irrWhen'); w.value='nightly'; w.onchange()"); await pg.wait_for_timeout(200)
        await js(pg, "R.querySelector('#irrBox').scrollIntoView(); R.querySelector('.main').scrollTop -= 110"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/06d-desktop-irrigation-lockout.png')
        await js(pg, "R.querySelector('#irrGo').click()"); await pg.wait_for_timeout(500)
        await js(pg, "R.querySelector('#draftCard').scrollIntoView()"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/06e-desktop-irrigation-preview.png')
        print('irrigation →', await js(pg, "const d=R.querySelector('#draftCard'); return d.innerText.split('\\n').slice(0,5).join(' / ')"))
        await js(pg, "const d=R.querySelector('#discard'); if(d) d.click()")
        await nav(pg, 'zones')
        await js(pg, "const a=[...R.querySelectorAll('[data-walk]')].find(x=>x.closest('tr').textContent.includes('Zone 5')); a.click()"); await pg.wait_for_timeout(400)
        await js(pg, "const t=R.querySelector('#zdesc'); t.value='left rough on five by the bridge up to the green'; t.dispatchEvent(new Event('input'))"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'{out}/06f-desktop-name-zones-walkthrough.png')
        print('walk →', await js(pg, "return R.querySelector('#zname').value + ' | ' + R.querySelector('#zalias').value + ' | ' + R.querySelector('#zwarn').innerText"))
        await js(pg, "R.querySelector('#zsave').click()"); await pg.wait_for_timeout(300)
        await js(pg, "R.querySelector('#zdone').click()"); await pg.wait_for_timeout(300)
        await nav(pg, 'orders')
        await js(pg, "const c=R.querySelector('#cmd'); c.value='mow the bridge for an hour'; c.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))"); await pg.wait_for_timeout(500)
        print('bridge order →', await js(pg, "const d=R.querySelector('#draftCard'); return d? d.innerText.split('\\n').slice(0,4).join(' / '):'none'"))
        await js(pg, "const d=R.querySelector('#discard'); if(d) d.click()")
        await js(pg, "const c=R.querySelector('#cmd'); c.value='mow the west side of 5 rough tonight 8 to 10pm'; c.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))"); await pg.wait_for_timeout(500)
        await js(pg, "R.querySelector('#draftCard').scrollIntoView(); R.querySelector('.main').scrollTop -= 90"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/06g-desktop-confirm-zones-on-map.png')
        print('west side →', await js(pg, "const d=R.querySelector('#draftCard'); return d.innerText.split('\\n').slice(0,3).join(' / ') + ' · orange ' + d.querySelectorAll('path[fill^=\"rgba(230\"]').length"))
        await js(pg, "const d=R.querySelector('#discard'); if(d) d.click()")
        await nav(pg, 'schedule'); await pg.screenshot(path=f'{out}/05b-desktop-week-with-mow.png')
        await nav(pg, 'care')
        await js(pg, "R.querySelector('[data-svcopen]').click()"); await pg.wait_for_timeout(250)
        await js(pg, "const f=R.querySelector('[data-svcform]'); f.querySelector('.svcType').value='Blade change'; f.querySelector('.svcNote').value='Full set + bolts';"); 
        await pg.screenshot(path=f'{out}/07-desktop-maintenance.png')
        await js(pg, "R.querySelector('[data-svcsave]').click()"); await pg.wait_for_timeout(300)
        await js(pg, "R.querySelector('.main').scrollTop=9999"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/07b-desktop-service-log.png')
        print('service rows:', await js(pg, "return R.querySelectorAll('h2 + .card tbody tr').length"))
        await nav(pg, 'issues')
        await js(pg, "const s=R.querySelector('#trkMap'); s.value='70941|11|FRONT'; s.onchange()"); await pg.wait_for_timeout(300)
        await js(pg, "R.querySelector('[data-trk]').click()"); await pg.wait_for_timeout(300)
        await js(pg, "R.querySelector('#trkMap').scrollIntoView(); R.querySelector('.main').scrollTop -= 90"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/04b-desktop-stuck-tracker.png')
        print('tracker:', await js(pg, "return [...R.querySelectorAll('[data-trkst]')].map(b=>b.innerText).join(' | ') + ' · pins ' + R.querySelectorAll('[data-pin]').length"))
        await js(pg, "R.querySelector('.main').scrollTop=0"); await pg.wait_for_timeout(100)
        print('fix col:', await js(pg, "return [...R.querySelectorAll('td[data-l=Fix]')].map(t=>t.innerText.replace(/\\s+/g,' ').trim()).join(' || ')"))
        await nav(pg, 'overview')
        await nav(pg, 'overview')
        await js(pg, "const r=[...R.querySelectorAll('.mrow[data-mower]')].find(x=>x.textContent.includes('Hole 7')); r.click()"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'{out}/08-desktop-mower-panel.png')
        await js(pg, "R.querySelector('#closeDrawer').click()")
        # maintenance points + send
        await nav(pg, 'map'); await js(pg, "R.querySelector('[data-mapfocus=\"70941|11|FRONT\"]').click()"); await pg.wait_for_timeout(300)
        await js(pg, "R.querySelector('#mpBox').scrollIntoView({block:'end'})"); await pg.wait_for_timeout(200)
        await pg.screenshot(path=f'{out}/19-desktop-maintenance-points.png')
        await js(pg, "R.querySelector('[data-sendpt^=\"70941|11|FRONT~mp1\"]').click()"); await pg.wait_for_timeout(400)
        await pg.screenshot(path=f'{out}/19b-desktop-send-to-point.png')
        print('send modal:', await js(pg, "return R.querySelector('.modal').innerText.split('\\n').slice(0,4).join(' / ')"))
        await js(pg, "R.querySelector('#closeModal').click()"); await pg.wait_for_timeout(200)
        await nav(pg, 'settings'); await js(pg, "R.querySelector('[data-tool=health]').click()"); await pg.wait_for_timeout(1500)
        await pg.screenshot(path=f'{out}/09-desktop-health-check.png')
        pg2 = await boot(b, D, path='/users/70941/devices', openit=False)
        await pg2.wait_for_timeout(800); await pg2.screenshot(path=f'{out}/10-desktop-card-stack-on-kress.png')
        ph = await boot(b, P)
        await ph.screenshot(path=f'{out}/11-phone-now.png')
        await nav(ph, 'issues'); await ph.screenshot(path=f'{out}/12-phone-issues.png')
        await nav(ph, 'map'); await js(ph, "R.querySelector('[data-mapfocus=\"70941|11|FRONT\"]').click()"); await ph.wait_for_timeout(300)
        await ph.screenshot(path=f'{out}/13-phone-map.png')
        await nav(ph, 'orders')
        await ph.evaluate("window.__say='mow the back nine roughs tomorrow from six to nine a.m.'")
        await js(ph, "R.querySelector('#micCmd').click()"); await ph.wait_for_timeout(300)
        await ph.screenshot(path=f'{out}/14a-phone-scheduler-listening.png')
        await ph.wait_for_timeout(2200)
        await ph.screenshot(path=f'{out}/14-phone-scheduler.png')
        print('phone voice →', await js(ph, "return R.querySelector('#cmd').value"))
        await nav(ph, 'more'); await nav(ph, 'schedule'); await ph.screenshot(path=f'{out}/15-phone-schedule.png')
        c5 = zone_center('FRONT', 1); geo = {'latitude': c5[0] + 8 * M_LAT, 'longitude': c5[1] + 30 * M_LNG, 'accuracy': 5}
        ph2 = await boot(b, P, geo=geo)
        await nav(ph2, 'map'); await js(ph2, "R.querySelector('[data-sendme]').click()"); await ph2.wait_for_timeout(1500)
        await ph2.screenshot(path=f'{out}/19c-phone-send-to-me.png')
        print('send to me:', await js(ph2, "const m=R.querySelector('.modal'); return m? m.innerText.split('\\n').slice(0,5).join(' / ') : R.querySelector('.main').innerText.slice(0,200)"))
        # click-through tour, desktop and phone
        TOUR_SHOTS = [0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12]
        for page, tag in [(pg, 'desktop'), (ph, 'phone')]:
            await js(page, "R.querySelector('#closeModal') && R.querySelector('#closeModal').click()")
            await nav(page, 'settings')
            await js(page, "R.querySelector('[data-tool=tour]').click()"); await page.wait_for_timeout(500)
            n = await js(page, "return +R.querySelector('.tcard .muted').innerText.split('/')[1]")
            for i in range(n):
                if i in TOUR_SHOTS: await page.screenshot(path=f'{out}/tour-{tag}-{i:02d}.png')
                title = await js(page, "return R.querySelector('.tcard b').innerText")
                spot = await js(page, "return !!R.querySelector('.tspot')")
                print(f'tour {tag} {i}: {title} · spotlight={spot}')
                if i < n - 1: await js(page, "R.querySelector('#tNext').click()"); await page.wait_for_timeout(450)
            await js(page, "R.querySelector('#tNext').click()"); await page.wait_for_timeout(200)
            assert not await js(page, "return !!R.querySelector('.tcard')"), 'tour closes'
        await b.close()
    print('done')
asyncio.run(main())
