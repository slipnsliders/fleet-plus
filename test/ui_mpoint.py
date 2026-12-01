# Maintenance points + "send to me": place a point on the map, send a mower (Go-To cmd 119), Kress marker (cmd 122), phone send-to-me.
import json, asyncio, re
src=open('test/ui4.py').read(); exec(src[:src.index('DEALER=False')])
from playwright.async_api import async_playwright
SEEN={'pubs':[]}
_live=live
def live(u):
    d=_live(u); d['product_item']['capabilities']=['maps','mqtt','rtk']+(['goto'] if u in 'AC' else []); return d
_md=mapdetail
def mapdetail(mid):
    d=_md(mid)
    if mid=='M1': d['layers']['markers'].append({"id":7,"type":"maintenance_point","name":"Barn","record":[43.7598,-111.1102]})
    return d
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
      if 'open-meteo' in u or 'raw.githubusercontent' in u: await r.fulfill(status=500,body=''); return
      if '/api/dealer/' in u: await r.fulfill(status=403,json={})
      elif u.endswith('/api/actor'): await r.fulfill(json={"data":{"id":70941,"name":"Benton","surname":"Hodges"}})
      elif re.search(r'/users/70941/locations$',u): await r.fulfill(json={"data":[{"location":{"id":5,"name":"GTC Range"},"permission":"owner"},{"location":{"id":6,"name":"GTC Course"},"permission":"owner"}]})
      elif re.search(r'/locations/(\d+)/maps$',u):
          lid=int(re.search(r'/locations/(\d+)/maps$',u).group(1)); await r.fulfill(json={"data":[{"map":{"id":k,"name":v["name"],"active":True},"product_items_allocated":v["mowers"]} for k,v in M.items() if v["lid"]==lid]})
      elif re.search(r'/locations/(\d+)/items$',u):
          lid=int(re.search(r'/locations/(\d+)/items$',u).group(1)); await r.fulfill(json={"data":{"product_items":[{"uuid":x} for k,v in M.items() if v["lid"]==lid for x in v["mowers"]]}})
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
    xy=await js(f"const svg=[...R.querySelectorAll('.main svg[data-svgmap]')][0]; const [maxLat,minLng,kx,scale,pad,xo]=svg.dataset.pj.split(',').map(Number); const p=svg.createSVGPoint(); p.x=xo+({lng}-minLng)*kx*scale; p.y=pad+(maxLat-{lat})*scale; const q=p.matrixTransform(svg.getScreenCTM()); svg.scrollIntoView({{block:'center'}}); const q2=p.matrixTransform(svg.getScreenCTM()); return [q2.x,q2.y]")
    print('tap', xy, await js(f"const e=R.elementFromPoint({xy[0]},{xy[1]}); return e? e.tagName+' '+(e.closest('svg')?'in-svg':'') : 'none'"))
    await pg.mouse.click(xy[0], xy[1]); await pg.wait_for_timeout(300)
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg,js,errs=await setup(b,{'width':1440,'height':900})
    await js("R.querySelector('[data-nav=\"map\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('[data-mapfocus=\"70941|5|M1\"]').click()"); await pg.wait_for_timeout(300)
    txt=await js("return R.querySelector('#mpBox').innerText"); assert 'Barn' in txt and 'mapped in Kress' in txt, txt
    assert 'Range 2 has no Go-To' in txt, txt
    await js("R.querySelector('[data-mpadd]').click()"); await pg.wait_for_timeout(300)
    assert await js("return !!R.querySelector('.svgwrap.placing') && !!R.querySelector('.placehint')")
    # tap outside a zone (between Tee and Target Greens) → snapped
    await tapLatLng(pg, js, 43.7600, -111.1084); txt=await js("return R.querySelector('.mpform').innerText"); assert 'moved' in txt, txt
    await js("R.querySelector('#mpCancel').click()"); await pg.wait_for_timeout(200)
    # tap inside Tee → name it Shop
    await tapLatLng(pg, js, 43.7601, -111.1103); txt=await js("return R.querySelector('.mpform').innerText"); assert 'In Tee' in txt and 'moved' not in txt, txt
    await pg.screenshot(path='test/demo/19a-desktop-mpoint-place.png')
    await js("const n=R.querySelector('#mpName'); n.value='Shop'; n.dispatchEvent(new Event('input')); R.querySelector('#mpSave').click()"); await pg.wait_for_timeout(400)
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))"); pts=st['mpoints']['70941|5|M1']; assert pts[0]['name']=='Shop', pts
    assert abs(pts[0]['p'][0]-43.7601)<0.00003 and abs(pts[0]['p'][1]+111.1103)<0.00004, pts
    await pg.screenshot(path='test/demo/19b-desktop-mpoints.png')
    # send to Shop: default mower Range 1 (Go-To), cmd 119
    await js(f"R.querySelector('[data-sendpt=\"70941|5|M1~{pts[0]['id']}~\"]').click()"); await pg.wait_for_timeout(300)
    mt=await js("return R.querySelector('.modal').innerText"); assert 'Send to Shop' in mt and 'Range 1' in mt, mt[:400]
    assert await js("return R.querySelector('#sendMower').value")=='A'
    await pg.screenshot(path='test/demo/19c-desktop-send-modal.png')
    await js("R.querySelector('#sendGo').click()"); await pg.wait_for_timeout(2000)
    t,msg=SEEN['pubs'][-1]; assert t=='KR/MW/KR236/A/v1/commandIn' and msg['cmd']==119 and msg['rtk']['goto']==pts[0]['p'], (t,msg)
    main=await js("return R.querySelector('.main').innerText"); assert 'Sent Range 1 to Shop' in main and 'Driving' in main, main[:300]
    # Range 2 has no Go-To: Send disabled, try-anyway link
    await js(f"R.querySelector('[data-sendpt=\"70941|5|M1~{pts[0]['id']}~\"]').click()"); await pg.wait_for_timeout(300)
    await js("const s=R.querySelector('#sendMower'); s.value='B'; s.dispatchEvent(new Event('change'))"); await pg.wait_for_timeout(300)
    assert await js("return !R.querySelector('#sendGo') && !!R.querySelector('#sendTry') && !!R.querySelector('#sendEdge')")
    await js("R.querySelector('#closeModal').click()"); await pg.wait_for_timeout(200)
    # Kress marker → cmd 122
    await js("R.querySelector('[data-sendpt=\"70941|5|M1~k:7~\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('#sendGo').click()"); await pg.wait_for_timeout(2000)
    t,msg=SEEN['pubs'][-1]; assert msg['cmd']==122 and msg['gotom']=={'type':5,'id':7}, msg
    # drawer: send buttons
    await js("R.querySelector('[data-nav=\"overview\"]').click()"); await pg.wait_for_timeout(300)
    await js("R.querySelector('.mrow[data-mower=\"A\"]').click()"); await pg.wait_for_timeout(300)
    dt=await js("return R.querySelector('.drawer').innerText"); assert 'Send it somewhere' in dt and 'Shop' in dt and 'To me' in dt, dt[:600]
    print('desktop errors', errs); assert not errs
    # phone: pill → send a mower to me (standing just outside Tee)
    pg2,js2,errs2=await setup(b,{'width':390,'height':844},geo={'latitude':43.75985,'longitude':-111.1100,'accuracy':6})
    await js2("R.querySelector('#closeApp') && R.querySelector('#closeApp').click()"); await pg2.wait_for_timeout(300)
    await js2("R.querySelector('[data-fgo=\"menu\"]').click()"); await pg2.wait_for_timeout(300)
    assert await js2("return !!R.querySelector('[data-fgo=\"sendme\"]')")
    await js2("R.querySelector('[data-fgo=\"sendme\"]').click()"); await pg2.wait_for_timeout(1200)
    mt=await js2("return R.querySelector('.modal').innerText"); assert 'Send a mower to you' in mt, mt[:500]
    assert await js2("return R.querySelector('#sendMower').value")=='A', mt
    await pg2.screenshot(path='test/demo/19d-phone-send-to-me.png')
    n=len(SEEN['pubs']); await js2("R.querySelector('#sendGo').click()"); await pg2.wait_for_timeout(2000)
    t,msg=SEEN['pubs'][-1]; assert len(SEEN['pubs'])==n+1 and msg['cmd']==119, msg
    g=msg['rtk']['goto']; assert abs(g[0]-43.75985)<0.0002 and abs(g[1]+111.11)<0.0002, g
    # far away → explains, no modal
    await pg2.context.set_geolocation({'latitude':44.2,'longitude':-111.5,'accuracy':5})
    await js2("R.querySelector('[data-nav=\"map\"]') && R.querySelector('[data-nav=\"map\"]').click()"); await pg2.wait_for_timeout(200)
    await js2("R.querySelector('[data-sendme]').click()"); await pg2.wait_for_timeout(1200)
    main=await js2("return R.querySelector('.main').innerText"); assert 'not in or next to' in main, main[:300]
    print('phone errors', errs2); assert not errs2
    await b.close(); print('mpoint ui ok')
asyncio.run(main())
