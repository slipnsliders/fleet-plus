# Maintenance pad wizard: place, draw-in-Kress steps, find the pad, new Kress version carry-over, send a no-Go-To mower to the pad (schedule window + watch + stop).
import json, asyncio, re
src=open('test/ui4.py').read(); exec(src[:src.index('DEALER=False')])
from playwright.async_api import async_playwright
SEEN={'pubs':[]}
_live=live
def live(u):
    d=_live(u); d['product_item']['capabilities']=['maps','mqtt','rtk']+(['goto'] if u in 'AC' else []); return d
_md=mapdetail
EXTRA={}; PUTS={}; ALIAS={}; HIDDEN=set()
def mapdetail(mid):
    d=_md(ALIAS.get(mid,mid)); d['map']['id']=mid; d['map']['name']=M[mid]['name']
    for z in EXTRA.get(mid,[]): d['layers']['boundaries'][0]['zones'].append(z)
    d['layers']['markers'].append({"id":7,"type":"maintenance_point","name":"Barn","record":[43.7598,-111.1102]})
    if mid in PUTS: d['schedule']=PUTS[mid]
    return d
TRIP={'on':False,'pad':None}
def mlen(n):
    o=[]
    while True:
        d=n%128; n//=128
        if n>0: d|=128
        o.append(d)
        if n==0: return o
def mstr(b): return [len(b)>>8, len(b)&255]+list(b)
def pkt(t,flags,body): return bytes([(t<<4)|flags]+mlen(len(body))+list(body))
async def broker(ws):
    st={'sub':None}
    def on_msg(m):
        b=m if isinstance(m,(bytes,bytearray)) else m.encode('latin1')
        t=b[0]>>4; i=1; ln=0; mult=1
        while True:
            x=b[i]; i+=1; ln+=(x&127)*mult; mult*=128
            if not x&128: break
        body=b[i:i+ln]
        def s(off): l=(body[off]<<8)|body[off+1]; return body[off+2:off+2+l].decode(), off+2+l
        if t==1: ws.send(bytes([0x20,2,0,0]))
        elif t==8:
            topic,_=s(2); st['sub']=topic; ws.send(bytes([0x90,3,body[0],body[1],0]))
            if TRIP['on'] and '/B/' in topic and TRIP.get('seq'):
                for pos in TRIP['seq']:
                    ws.send(pkt(3,0,mstr(topic.encode())+list(json.dumps({"dat":{"ls":7,"modules":{"4G":{"gps":{"coo":pos}}}}}).encode())))
        elif t==3:
            topic,off=s(0); pid=body[off:off+2]; msg=json.loads(body[off+2:].decode()); SEEN['pubs'].append((topic,msg))
            ws.send(bytes([0x40,2])+bytes(pid))
            ws.send(pkt(3,0,mstr(st['sub'].encode())+list(json.dumps({"dat":{"ls":12,"le":0}}).encode())))
    ws.on_message(on_msg)
async def setup(b, vp, geo=None):
    ctx=await b.new_context(viewport=vp, geolocation=geo, permissions=['geolocation'] if geo else [], is_mobile=vp['width']<800, has_touch=vp['width']<800)
    pg=await ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    await pg.route_web_socket('wss://iot.test.fleet/mqtt', broker)
    async def route(r):
      u=r.request.url; m=r.request.method
      if re.search(r'/locations/(5|6)/mqtt$',u) and m=='POST':
          await r.fulfill(json={"data":[{"endpoint":"iot.test.fleet","client_id":"cid-xyz","token":"tok","signature":"sig+1","expiration":"2099-01-01T00:00:00Z","items":{x:{"command_in":f"KR/MW/KR236/{x}/v1/commandIn","command_out":f"KR/MW/KR236/{x}/v1/commandOut"} for x in "ABC"}}]}); return
      mm=re.search(r'/maps/(M\d)/schedule$',u)
      if mm and m=='PUT': PUTS[mm.group(1)]=json.loads(r.request.post_data); SEEN.setdefault('puts',[]).append(mm.group(1)); await r.fulfill(json={"data":{}}); return
      if 'open-meteo' in u or 'raw.githubusercontent' in u: await r.fulfill(status=500,body=''); return
      if '/api/dealer/' in u: await r.fulfill(status=403,json={})
      elif u.endswith('/api/actor'): await r.fulfill(json={"data":{"id":70941,"name":"Benton","surname":"Hodges"}})
      elif re.search(r'/users/70941/locations$',u): await r.fulfill(json={"data":[{"location":{"id":5,"name":"GTC Range"},"permission":"owner"},{"location":{"id":6,"name":"GTC Course"},"permission":"owner"}]})
      elif re.search(r'/locations/(\d+)/maps$',u):
          lid=int(re.search(r'/locations/(\d+)/maps$',u).group(1)); await r.fulfill(json={"data":[{"map":{"id":k,"name":v["name"],"active":True},"product_items_allocated":v["mowers"]} for k,v in M.items() if v["lid"]==lid and k not in HIDDEN]})
      elif re.search(r'/locations/(\d+)/items$',u):
          lid=int(re.search(r'/locations/(\d+)/items$',u).group(1)); await r.fulfill(json={"data":{"product_items":[{"uuid":x} for k,v in M.items() if v["lid"]==lid and k not in HIDDEN for x in v["mowers"]]}})
      elif re.search(r'/product-items/(\w+)$',u):
          x=re.search(r'/product-items/(\w+)$',u).group(1); await r.fulfill(json={"data":live(x)})
      elif re.search(r'/maps/(M\d)$',u): await r.fulfill(json={"data":mapdetail(re.search(r'/maps/(M\d)$',u).group(1))})
      else: await r.fulfill(body='<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="csrf-token" content="t"></head><body></body></html>',content_type='text/html')
    await pg.route('**/*',route)
    await pg.goto('https://fleet.kress.com/home')
    await pg.evaluate("v=>localStorage.setItem('fleetplus.v2',JSON.stringify({autoOpen:true,tourDone:true,seenVersion:v}))", re.search(r"VERSION = '([\d.]+)'",core).group(1))
    await pg.evaluate('window.__fleetPlusOpenOnLoad=true'); await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui)
    await pg.wait_for_timeout(1500)
    R="document.querySelector('#fleetplus-host').shadowRoot"
    js=lambda code: pg.evaluate(f"async()=>{{const R={R}; {code} }}")
    return pg, js, errs

async def tapLatLng(pg, js, lat, lng):
    xy=await js(f"const svg=[...R.querySelectorAll('.main svg[data-svgmap]')][0]; svg.scrollIntoView({{block:'center'}}); const [maxLat,minLng,kx,scale,pad,xo]=svg.dataset.pj.split(',').map(Number); const p=svg.createSVGPoint(); p.x=xo+({lng}-minLng)*kx*scale; p.y=pad+(maxLat-{lat})*scale; const q=p.matrixTransform(svg.getScreenCTM()); return [q.x,q.y]")
    await pg.mouse.click(xy[0], xy[1]); await pg.wait_for_timeout(300)
def square(c,h=0.000022):
    k=0.7225
    return [[c[0]+h,c[1]-h/k],[c[0]+h,c[1]+h/k],[c[0]-h,c[1]+h/k],[c[0]-h,c[1]-h/k]]
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg,js,errs=await setup(b,{'width':1440,'height':900})
    await js("R.querySelector('[data-nav=\"map\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('[data-mapfocus=\"70941|5|M1\"]').click()"); await pg.wait_for_timeout(300)
    txt=await js("return R.querySelector('.padline').innerText"); assert 'Not set up' in txt, txt
    await js("R.querySelector('[data-padsetup=\"70941|5|M1\"]').click()"); await pg.wait_for_timeout(300)
    assert 'Pick the spot' in await js("return R.querySelector('.steps').innerText")
    # outside zones first → bad; then inside Tee
    await tapLatLng(pg, js, 43.7600, -111.1084); assert 'outside' in await js("return R.querySelector('.infobox').innerText")
    assert await js("return R.querySelector('#padNext').disabled")
    await js("R.querySelector('#padWhole').click()"); await pg.wait_for_timeout(200)
    await tapLatLng(pg, js, 43.7603, -111.1104); ok=await js("return (R.querySelector('.okbox')||{}).innerText||''"); assert 'Fits inside Tee' in ok, ok
    await js("R.querySelector('[data-padsize=\"6\"]').click()"); await pg.wait_for_timeout(150)
    await js("R.querySelector('[data-padrot=\"15\"]').click()"); await pg.wait_for_timeout(150)
    await pg.screenshot(path='test/demo/20a-desktop-pad-place.png')
    await js("R.querySelector('#padNext').click()"); await pg.wait_for_timeout(300)
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))"); plan=st['pads']['70941|5|M1']; assert plan['status']=='planned' and plan['size']==6 and plan['rot']==15, plan
    t2=await js("return R.querySelector('.padsteps').innerText"); assert 'New Version' in t2 and 'Split' in t2 and '“Tee”' in t2 and 'Maintenance pad' in t2, t2
    assert 'of the charging station' in await js("return R.querySelector('.padgrid').innerText")
    await pg.screenshot(path='test/demo/20b-desktop-pad-kress-steps.png')
    # not drawn yet
    await js("R.querySelector('#padFind').click()"); await pg.wait_for_timeout(1800)
    assert 'No pad yet' in await js("return R.querySelector('.infobox').innerText")
    # "draw" it in Kress: new zone at the planned spot
    c=plan['center']; EXTRA['M1']=[{"id":9,"name":"Maintenance pad","type":"mowing","contours":[{"points":square(c),"children":[]}]}]
    await js("R.querySelector('#padFind').click()"); await pg.wait_for_timeout(1800)
    t3=await js("return R.querySelector('.okbox').innerText"); assert 'Pad ready on GTC Range: Maintenance pad' in t3, t3
    await pg.screenshot(path='test/demo/20c-desktop-pad-ready.png')
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))"); assert st['pads']['70941|5|M1']['zoneId']==9
    # Kress makes a new version: map id M3 "GTC Range (2)", M1 no longer active → pad + names carried over
    await js("R.querySelector('#padExit').click()"); await pg.wait_for_timeout(200)
    M['M3']=dict(M['M1'],name='GTC Range (2)'); ALIAS['M3']='M1'; EXTRA['M3']=EXTRA['M1']; HIDDEN.add('M1')
    await js("R.querySelector('#refresh').click()"); await pg.wait_for_timeout(2000)
    main=await js("return R.querySelector('.main').innerText + (R.querySelector('.banner')||{}).innerText"); 
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))"); assert '70941|5|M3' in st['pads'] and '70941|5|M1' not in st['pads'], st['pads'].keys()
    assert st['pads']['70941|5|M3']['status']=='ready', st['pads']
    # send Range 2 (no Go-To) to the pad from its panel: Start with the pad zone, watch, stop
    TRIP['on']=True; TRIP['seq']=[[43.7601,-111.1099],c]
    await js("R.querySelector('[data-nav=\"overview\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('.mrow[data-mower=\"B\"]').click()"); await pg.wait_for_timeout(300)
    assert await js("return !!R.querySelector('[data-sendpad]')"), await js("return R.querySelector('.drawer').innerText.slice(0,800)")
    n=len(SEEN['pubs']); await js("R.querySelector('[data-sendpad]').click()"); await pg.wait_for_timeout(4000)
    mine=[m for t,m in SEEN['pubs'][n:] if '/B/' in t]; assert mine and mine[0]['cmd']==1 and mine[0]['cut']=={'z':[9],'zo':0,'b':0}, mine
    assert any(m.get('cmd')==2 for m in mine), mine
    assert not SEEN.get('puts'), 'no schedule edit'
    ban=await js("return [...R.querySelectorAll('.banner')].map(b=>b.innerText).join(' | ')"); assert 'Range 2 stopped' in ban, ban
    # along the edge (no pad needed): Kress point Barn → Follow border on Tee, stop at the edge spot nearest Barn
    import math
    zr=blob(43.7600,-111.1100,0.0006*0.95); barn=(43.7598,-111.1102); k=math.cos(math.radians(43.76))
    best=None
    for i in range(len(zr)):
        a_,b_=zr[i],zr[(i+1)%len(zr)]; ax,ay,bx,by,px,py=a_[1]*k,a_[0],b_[1]*k,b_[0],barn[1]*k,barn[0]
        dx,dy=bx-ax,by-ay; t=max(0,min(1,((px-ax)*dx+(py-ay)*dy)/(dx*dx+dy*dy))); q=(ay+t*dy,(ax+t*dx)/k); d=(q[0]-py)**2+((q[1]-barn[1])*k)**2
        if best is None or d<best[0]: best=(d,q)
    tgt=list(best[1]); TRIP['seq']=[[43.7601,-111.1099],tgt]
    await js("R.querySelector('[data-nav=\"map\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('[data-mapfocus=\"70941|5|M3\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('[data-sendpt=\"70941|5|M3~k:7~\"]').click()"); await pg.wait_for_timeout(300)
    await js("const s=R.querySelector('#sendMower'); s.value='B'; s.dispatchEvent(new Event('change'))"); await pg.wait_for_timeout(300)
    mt=await js("return R.querySelector('.modal').innerText"); assert 'Along the edge' in mt and 'Tee' in mt, mt[:600]
    await pg.screenshot(path='test/demo/21a-desktop-send-along-edge.png')
    n=len(SEEN['pubs']); await js("R.querySelector('#sendEdge').click()"); await pg.wait_for_timeout(4000)
    mine=[m for t,m in SEEN['pubs'][n:] if '/B/' in t]; assert mine and mine[0]['cmd']==4 and mine[0]['cut']=={'z':[1]}, mine
    assert any(m.get('cmd')==2 for m in mine), mine
    ban=await js("return [...R.querySelectorAll('.banner')].map(b=>b.innerText).join(' | ')"); assert 'Range 2 stopped about' in ban and 'Barn' in ban, ban
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))"); assert [t['status'] for t in st['trips']]==['arrived','arrived'], st['trips']
    await pg.screenshot(path='test/demo/21b-desktop-edge-arrived.png')
    print('pad errors', errs); assert not errs
    await b.close(); print('pad ui ok')
asyncio.run(main())
