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
async def main():
  global DEALER
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    for label,vp in [('desktop',{'width':1440,'height':900}),('phone',{'width':390,'height':844})]:
      pg=await b.new_page(viewport=vp); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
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
      await pg.route('**/*',route)
      await pg.goto('https://fleet.kress.com/home')
      await pg.evaluate("h=>localStorage.setItem('fleetplus.v2',JSON.stringify({history:h,autoOpen:true,tourDone:true}))", hist)
      await pg.evaluate('window.__fleetPlusOpenOnLoad=true'); await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui)
      await pg.wait_for_timeout(1200)
      R="document.querySelector('#fleetplus-host').shadowRoot"
      async def nav(v,name):
        await pg.evaluate(f"()=>{{const b=[...{R}.querySelectorAll('[data-nav=\"{v}\"]')].find(x=>x.offsetParent);(b||{R}.querySelector('[data-nav=\"{v}\"]')).click()}}"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'test/v3-{label}-{name}.png', full_page=False)
      await pg.screenshot(path=f'test/v3-{label}-overview.png')
      for v in ['map','issues','schedule','care']: await nav(v,v)
      # recurring order through confirm
      await nav('orders','orders')
      await pg.evaluate(f"()=>{{const r={R};r.querySelector('#cmd').value='Park the Target Greens every Tuesday 5-7am for hand watering';r.querySelector('#cmd').dispatchEvent(new KeyboardEvent('keydown',{{key:'Enter'}}));}}"); await pg.wait_for_timeout(300)
      await pg.screenshot(path=f'test/v4-{label}-recurring.png')
      await pg.evaluate(f"()=>{R}.querySelector('#savetpl').click()"); await pg.wait_for_timeout(200)
      await pg.evaluate(f"()=>{R}.querySelector('#save').click()"); await pg.wait_for_timeout(600)
      await pg.screenshot(path=f'test/v4-{label}-recurring-confirm.png')
      await pg.evaluate(f"()=>{R}.querySelector('#back').click()"); await pg.wait_for_timeout(200)
      await pg.evaluate(f"()=>{{const a={R}.querySelector('#apply');a.checked=false;a.dispatchEvent(new Event('change'));{R}.querySelector('#save').click()}}"); await pg.wait_for_timeout(400)
      await nav('schedule','schedule-with-order')
      await nav('overview','overview-wx')
      # weather suggestion → draft
      n=await pg.evaluate(f"()=>{R}.querySelectorAll('[data-plan]').length"); print(label,'weather suggestions',n)
      if n: 
        await pg.evaluate(f"()=>{R}.querySelector('[data-plan]').click()"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'test/v4-{label}-frost-draft.png')
      brief=await pg.evaluate(f"()=>{{let t='';navigator.clipboard.writeText=(x)=>{{t=x;return Promise.resolve()}};const b={R}.querySelector('[data-nav=overview]');b.click();{R}.querySelector('#brief').click();return t}}")
      print(label,'BRIEF:\n'+brief)
      if label=='desktop':
        await pg.evaluate(f"()=>{{const i={R}.querySelector('#cmdbar');i.value='skip mowing tomorrow for aerification';i.dispatchEvent(new KeyboardEvent('keydown',{{key:'Enter'}}))}}"); await pg.wait_for_timeout(300)
        await pg.screenshot(path=f'test/v4-{label}-cmdbar.png')
      await nav('issues','issues2')
      async with pg.expect_download() as dl:
        await pg.evaluate(f"()=>{R}.querySelector('#kml').click()")
      d=await dl.value; path=await d.path(); k=open(path).read(); print(label,'KML placemarks',k.count('<Placemark>'), d.suggested_filename)
      await nav('map','map')
      await pg.evaluate(f"()=>{R}.querySelector('[data-mapfocus=\"70941|5|M1\"]').click()"); await pg.wait_for_timeout(300)
      await pg.screenshot(path=f'test/v3-{label}-map-one.png')
      await pg.evaluate(f"()=>{R}.querySelector('g[data-mower]').dispatchEvent(new MouseEvent('click',{{bubbles:true}}))"); await pg.wait_for_timeout(300)
      await pg.screenshot(path=f'test/v3-{label}-drawer.png')
      print(label,'errors',errs)
    DEALER=True
    pg=await b.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    await pg.route('**/*',route)
    await pg.goto('https://fleet.kress.com/home'); await pg.evaluate('window.__fleetPlusOpenOnLoad=true'); await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui); await pg.wait_for_timeout(1200)
    R="document.querySelector('#fleetplus-host').shadowRoot"
    await pg.evaluate(f"()=>{R}.querySelector('[data-nav=customers]').click()"); await pg.wait_for_timeout(300)
    await pg.screenshot(path='test/v4-dealer-customers.png'); print('dealer errors',errs)
    await b.close()
asyncio.run(main())
