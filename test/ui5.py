import json, asyncio, re, math, sys
from playwright.async_api import async_playwright
core=open('extension/core.js').read(); ui=open('extension/ui.js').read()
def slot(day,h,dur,z,pi): return {"enabled":True,"product_item":pi,"day":day,"starts_at":int(h*3600),"duration":int(dur*3600),"zones":z,"zones_type":"mowing","operations":[1],"zones_ordered":False,"border_cut":False}
def blob(lat,lng,r,n=40,sx=1.6):
    return [[lat+r*math.sin(2*math.pi*i/n)*(1+0.15*math.sin(5*i/n*6)), lng+r*sx*math.cos(2*math.pi*i/n)] for i in range(n)]
# Location 5: GTC Range (2 zones, 2 mowers); location 6: Hole 7 (1 zone, 1 mower)
M={
 'M1':{"name":"GTC Range","lid":5,"anchor":(43.7600,-111.1100),"zones":[(1,"Tee",(43.7600,-111.1100),0.0006),(3,"Target Greens",(43.7612,-111.1080),0.0007)],"mowers":["A","B"],"sched":[slot(d,6,14,[1],'A') for d in range(7)]+[slot(d,1,5,[3],'B') for d in range(7)]},
 'M2':{"name":"Hole 7 Fairway","lid":6,"anchor":(43.7700,-111.1200),"zones":[(1,"Fairway 7",(43.7700,-111.1200),0.0012)],"mowers":["C"],"sched":[slot(d,20,8,[1],'C') for d in range(7)]},
}
def mapdetail(mid):
    m=M[mid]; b=[]
    for zid,name,c,r in m["zones"]:
        b.append({"id":zid,"name":name,"contours":[{"points":blob(c[0],c[1],r),"children":[]}],"zones":[{"id":zid,"name":name,"type":"mowing","contours":[{"points":blob(c[0],c[1],r*0.95),"children":[]}]}]})
    c=m["zones"][0][2]
    return {"map":{"id":mid,"name":m["name"],"active":True},"metadata":{"height":60},"schedule":{"exclude_nights":False,"temperature_threshold_low":None,"slots":m["sched"]},
            "layers":{"boundaries":b,"exclusions":[{"id":1,"enabled":True,"name":"Bunker","contours":[{"points":blob(c[0]+0.0002,c[1],0.00008,16),"children":[]}]}],"markers":[{"id":1,"type":"base_station","record":[c[0]-0.0004,c[1]]}]}}
MOW={"A":("Range 1","KR238",True,90,0,7,(43.7601,-111.1099),300000),"B":("Range 2","KR236",True,64,9,0,(43.76125,-111.10795),420000),"C":("Hole 7 Bot","KR236",False,100,0,1,(43.7699,-111.1201),100000)}
def live(u):
    n,mod,on,bt,le,ls,pos,blade=MOW[u]
    st={"cfg":{"sc":{"slots":[]}},"dat":{"tm":"2026-11-30T15:05:00Z","ls":ls,"le":le,"bt":{"p":bt,"nr":140},"st":{"b":blade//60,"wt":30000,"d":400000},"fw":"1.3.28"}}
    return {"product_item":{"uuid":u,"serial_number":"SN"+u,"product":{"code":mod,"specifications":{"consumable_replacements":[{"consumable":"blade","counter":"global","value":486000}]}},"preferences":{"name":n}},
            "online":on,"status":{"state":json.dumps(st)},"counters":{"blade_work_time":blade,"mower_work_time":1800000},"position":{"timestamp":"2026-11-30T15:05:00Z","position":list(pos)}}
# seeded stuck history near Target Greens
hist=[]
for i,(h,d) in enumerate([(6,1),(7,3),(7,8),(15,9),(6,12)]):
    t=f"2026-11-{d:02d}T{h+7:02d}:10:00Z"; lat=43.76125+0.00001*i; 
    hist.append({"k":f"B|{t}|9","t":t,"u":"B","n":"Range 2","m":"70941|5|M1","o":70941,"c":9 if i!=3 else 1,"p":[lat,-111.10795],"rec":t})
hist.append({"k":"C|x|11","t":"2026-11-20T18:00:00Z","u":"C","n":"Hole 7 Bot","m":"70941|6|M2","o":70941,"c":11,"p":[43.7705,-111.1195],"rec":"2026-11-20T18:00:00Z"})
DEALER=False
async def route(r):
  u=r.request.url
  if 'open-meteo' in u:
      import datetime
      base=datetime.datetime.now().replace(minute=0,second=0,microsecond=0,hour=0)
      hrs=[base+datetime.timedelta(hours=i) for i in range(72)]
      await r.fulfill(json={"hourly":{"time":[h.strftime('%Y-%m-%dT%H:00') for h in hrs],"temperature_2m":[27 if (h-base).days==1 and 2<=h.hour<=7 else 38 for h in hrs],"precipitation":[0.0]*72,"precipitation_probability":[0]*72,"wind_gusts_10m":[12]*72}}); return
  if '/api/dealer/product-items' in u and DEALER:
      await r.fulfill(json={"data":[dict(live(x),**{"product_item":dict(live(x)["product_item"],owner_id=(70941 if x!='C' else 555),location_id=(5 if x!='C' else 6))}) for x in "ABC"]}); return
  if re.search(r'/api/users(\?page=1)?$',u) and DEALER: await r.fulfill(json={"data":[{"id":70941,"name":"Grand Teton","surname":"Club"},{"id":555,"name":"Targhee","surname":"Village"}],"meta":{"total":2}}); return
  if re.search(r'/users/555/locations/6/maps$',u): await r.fulfill(json={"data":[{"map":{"id":"M2","name":"Hole 7 Fairway","active":True},"product_items_allocated":["C"]}]}); return
  if re.search(r'/users/555/locations/6/maps/M2$',u): await r.fulfill(json={"data":mapdetail("M2")}); return
  if '/api/dealer/' in u: await r.fulfill(status=403,json={})
  elif u.endswith('/api/actor'): await r.fulfill(json={"data":{"id":70941,"name":"Benton","surname":"Hodges"}})
  elif re.search(r'/users/70941/locations$',u): await r.fulfill(json={"data":[{"location":{"id":5,"name":"GTC Range"},"permission":"owner"},{"location":{"id":6,"name":"GTC Course"},"permission":"owner"}]})
  elif re.search(r'/locations/(\d+)/maps$',u):
      lid=int(re.search(r'/locations/(\d+)/maps$',u).group(1)); await r.fulfill(json={"data":[{"map":{"id":k,"name":v["name"],"active":True},"product_items_allocated":v["mowers"]} for k,v in M.items() if v["lid"]==lid]})
  elif re.search(r'/locations/(\d+)/items$',u):
      lid=int(re.search(r'/locations/(\d+)/items$',u).group(1)); await r.fulfill(json={"data":{"product_items":[{"uuid":x} for k,v in M.items() if v["lid"]==lid for x in v["mowers"]]}})
  elif re.search(r'/product-items/(\w+)$',u): await r.fulfill(json={"data":live(re.search(r'/product-items/(\w+)$',u).group(1))})
  elif re.search(r'/maps/(M\d)$',u): await r.fulfill(json={"data":mapdetail(re.search(r'/maps/(M\d)$',u).group(1))})
  else: await r.fulfill(body='<html><body style="background:#cfe8f3"></body></html>',content_type='text/html')

R="document.querySelector('#fleetplus-host').shadowRoot"
async def boot(b, vp, path='/home', openit=True, storage=None):
    pg=await b.new_page(viewport=vp); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    await pg.route('**/*',route)
    await pg.goto('https://fleet.kress.com'+path)
    if storage is not None: await pg.evaluate("s=>localStorage.setItem('fleetplus.v2',JSON.stringify(s))", storage)
    if openit: await pg.evaluate('window.__fleetPlusOpenOnLoad=true')
    await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui); await pg.wait_for_timeout(1500)
    return pg, errs
async def js(pg, code): return await pg.evaluate("()=>{const R=%s; %s}" % (R, code))
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    vp={'width':1440,'height':900}
    pg0,_=await boot(b,vp,storage={'history':hist,'autoOpen':True})
    assert await js(pg0,"return !!R.querySelector('.tcard')"), 'first run opens the tour'
    await pg0.close()
    pg,errs=await boot(b,vp,storage={'history':hist,'autoOpen':True,'tourDone':True})
    await pg.screenshot(path='test/v5-whatsnew.png')
    print('whatsnew modal:', await js(pg,"return !!R.querySelector('.modal')"))
    await js(pg,"R.querySelector('#closeModal').click()"); await pg.wait_for_timeout(200)
    await pg.screenshot(path='test/v5-overview.png')
    await js(pg,"const c=R.querySelector('#problemsOnly');c.checked=true;c.dispatchEvent(new Event('change'))"); await pg.wait_for_timeout(200)
    print('problems-only rows:', await js(pg,"return R.querySelectorAll('.mrow').length"))
    await pg.screenshot(path='test/v5-problems.png')
    await js(pg,"const c=R.querySelector('#problemsOnly');c.checked=false;c.dispatchEvent(new Event('change'))")
    # notes
    await js(pg,"R.querySelector('[data-mower]').click()"); await pg.wait_for_timeout(200)
    await js(pg,"R.querySelector('#noteText').value='Left front wheel scuffed, check Fri';R.querySelector('[data-addnote]').click()"); await pg.wait_for_timeout(200)
    await pg.screenshot(path='test/v5-drawer-notes.png')
    await js(pg,"R.querySelector('#closeDrawer').click()"); await pg.wait_for_timeout(200)
    print('notes chip:', await js(pg,"return [...R.querySelectorAll('.chipx')].map(x=>x.textContent)"))
    # settings + health
    await js(pg,"[...R.querySelectorAll('[data-nav=settings]')].find(x=>x.offsetParent).click()"); await pg.wait_for_timeout(200)
    await pg.screenshot(path='test/v5-settings.png')
    await js(pg,"R.querySelector('[data-tool=health]').click()"); await pg.wait_for_timeout(1200)
    await pg.screenshot(path='test/v5-health.png')
    rep=await js(pg,"let t='';navigator.clipboard.writeText=(x)=>{t=x;return Promise.resolve()};R.querySelector('#copyHealth').click();return t")
    print('HEALTH REPORT:\n'+rep)
    await js(pg,"R.querySelector('#closeModal').click()")
    # backup
    await js(pg,"R.querySelector('[data-tool=backup]').click()"); await pg.wait_for_timeout(200)
    code=await js(pg,"let t='';navigator.clipboard.writeText=(x)=>{t=x;return Promise.resolve()};R.querySelector('#copyBackup').click();return t")
    print('backup code length', len(code), code[:8])
    await pg.screenshot(path='test/v5-backup.png')
    print('errors A', errs)
    # restore on a fresh device
    pg2,errs2=await boot(b,{'width':390,'height':844},storage={'seenVersion':'0.5.0'})
    await js(pg2,"[...R.querySelectorAll('[data-nav=more]')].find(x=>x.offsetParent).click()"); await pg2.wait_for_timeout(200)
    await js(pg2,"R.querySelector('[data-nav=settings]').click()"); await pg2.wait_for_timeout(200)
    await pg2.screenshot(path='test/v5-phone-settings.png')
    await js(pg2,"R.querySelector('[data-tool=backup]').click()"); await pg2.wait_for_timeout(200)
    await pg2.evaluate("([R,c])=>{const r=eval(R);r.querySelector('#restoreCode').value=c;r.querySelector('#doRestore').click()}", [R, code]); await pg2.wait_for_timeout(500)
    st=await pg2.evaluate("JSON.parse(localStorage.getItem('fleetplus.v2'))")
    print('restored: history', len(st.get('history',[])), 'notes', sum(len(v) for v in st.get('notes',{}).values()))
    await pg2.screenshot(path='test/v5-phone-restored.png')
    print('errors B', errs2)
    # card stack on a non-home Kress page, not opened
    pg3,errs3=await boot(b,vp,path='/users/70941/devices',openit=False,storage={'seenVersion':'0.5.0','history':hist})
    await pg3.wait_for_timeout(800)
    await pg3.screenshot(path='test/v5-stack.png')
    print('stack cards:', await js(pg3,"return [...R.querySelectorAll('.scard b')].map(x=>x.textContent)"), 'fab:', await js(pg3,"return R.querySelector('#fab').textContent"))
    await js(pg3,"R.querySelector('[data-hide]').click()"); await pg3.wait_for_timeout(200)
    print('after hide:', await js(pg3,"return R.querySelectorAll('.scard').length"))
    print('errors C', errs3)
    await b.close()
asyncio.run(main())
