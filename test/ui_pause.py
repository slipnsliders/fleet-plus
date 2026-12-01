# Scheduler: "park Range 1 for 2 hours" → mowers' own pause over a fake Kress MQTT link; cancel → pause 0; offline → schedule edit.
import json, asyncio, re, time
src=open('test/ui4.py').read(); exec(src[:src.index('DEALER=False')])
from playwright.async_api import async_playwright
SEEN={'connects':[], 'pubs':[], 'kress_puts':0}
OFFLINE=set()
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
        if t==1:
            cid,o2=s(10); user,_=s(o2); SEEN['connects'].append((cid,user)); ws.send(bytes([0x20,2,0,0 if user.startswith('fleet?x-amz-customauthorizer-signature=sig%2B1&token=tok') else 5]))
        elif t==8:
            topic,_=s(2); st['sub']=topic; ws.send(bytes([0x90,3,body[0],body[1],0]))
        elif t==3:
            topic,off=s(0); pid=body[off:off+2]; msg=json.loads(body[off+2:].decode()); SEEN['pubs'].append((topic,msg))
            ws.send(bytes([0x40,2])+bytes(pid))
            state=json.dumps({"cfg":{"sc":{"enabled":1,"paused":msg['sc']['paused']}},"dat":{"ls":1}}).encode()
            ws.send(pkt(3,0,mstr(st['sub'].encode())+list(state)))
    ws.on_message(on_msg)
async def main():
  async with async_playwright() as p:
    b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=await b.new_page(viewport={'width':1440,'height':900}); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
    await pg.route_web_socket('wss://iot.test.fleet/mqtt', broker)
    async def route(r):
      u=r.request.url; m=r.request.method
      if re.search(r'/locations/5/mqtt$',u) and m=='POST':
          await r.fulfill(json={"data":[{"endpoint":"iot.test.fleet","client_id":"cid-xyz","token":"tok","signature":"sig+1","expiration":"2099-01-01T00:00:00Z","items":{x:{"command_in":f"KR/MW/KR236/{x}/v1/commandIn","command_out":f"KR/MW/KR236/{x}/v1/commandOut"} for x in "AB"}}]}); return
      if '/schedule' in u and m=='PUT': SEEN['kress_puts']+=1; await r.fulfill(json={"data":{}}); return
      if 'open-meteo' in u: await r.fulfill(status=500,body=''); return
      if '/api/dealer/' in u: await r.fulfill(status=403,json={})
      elif u.endswith('/api/actor'): await r.fulfill(json={"data":{"id":70941,"name":"Benton","surname":"Hodges"}})
      elif re.search(r'/users/70941/locations$',u): await r.fulfill(json={"data":[{"location":{"id":5,"name":"GTC Range"},"permission":"owner"},{"location":{"id":6,"name":"GTC Course"},"permission":"owner"}]})
      elif re.search(r'/locations/(\d+)/maps$',u):
          lid=int(re.search(r'/locations/(\d+)/maps$',u).group(1)); await r.fulfill(json={"data":[{"map":{"id":k,"name":v["name"],"active":True},"product_items_allocated":v["mowers"]} for k,v in M.items() if v["lid"]==lid]})
      elif re.search(r'/locations/(\d+)/items$',u):
          lid=int(re.search(r'/locations/(\d+)/items$',u).group(1)); await r.fulfill(json={"data":{"product_items":[{"uuid":x} for k,v in M.items() if v["lid"]==lid for x in v["mowers"]]}})
      elif re.search(r'/product-items/(\w+)$',u):
          x=re.search(r'/product-items/(\w+)$',u).group(1); d=live(x); d['online']= x not in OFFLINE; await r.fulfill(json={"data":d})
      elif re.search(r'/maps/(M\d)$',u): await r.fulfill(json={"data":mapdetail(re.search(r'/maps/(M\d)$',u).group(1))})
      else: await r.fulfill(body='<html><head><meta name="csrf-token" content="t"></head><body></body></html>',content_type='text/html')
    await pg.route('**/*',route)
    await pg.goto('https://fleet.kress.com/home')
    await pg.evaluate("v=>localStorage.setItem('fleetplus.v2',JSON.stringify({autoOpen:true,tourDone:true,seenVersion:v}))", re.search(r"VERSION = '([\d.]+)'",core).group(1))
    await pg.evaluate('window.__fleetPlusOpenOnLoad=true'); await pg.add_script_tag(content=core); await pg.add_script_tag(content=ui)
    await pg.wait_for_timeout(1500)
    R="document.querySelector('#fleetplus-host').shadowRoot"
    js=lambda code: pg.evaluate(f"async()=>{{const R={R}; {code} }}")
    async def nav(v): await js(f"const b=[...R.querySelectorAll('[data-nav=\"{v}\"]')].find(x=>x.offsetParent)||R.querySelector('[data-nav=\"{v}\"]'); b.click()"); await pg.wait_for_timeout(300)
    async def order(text):
        await nav('orders')
        await js(f"const c=R.querySelector('#cmd'); c.value={json.dumps(text)}; c.dispatchEvent(new KeyboardEvent('keydown',{{key:'Enter'}}))"); await pg.wait_for_timeout(500)
        await js("R.querySelector('#save').click()"); await pg.wait_for_timeout(600)
    await order('park Range 1 and Range 2 for 2 hours for aerification')
    txt=await js("return (R.querySelector('.modal')||R).innerText")
    assert 'restart on their own' in txt, txt[:500]
    await pg.screenshot(path='test/demo/06h-desktop-pause-offer.png')
    await js("R.querySelector('#pauseGo').click()"); await pg.wait_for_timeout(2500)
    assert len(SEEN['pubs'])==2, SEEN['pubs']
    topics={t for t,_ in SEEN['pubs']}; assert topics=={'KR/MW/KR236/A/v1/commandIn','KR/MW/KR236/B/v1/commandIn'}, topics
    for t,msg in SEEN['pubs']: assert msg['sc']['paused'] in (119,120), msg; assert msg['uuid'] in ('A','B')
    assert SEEN['kress_puts']==0, 'no schedule edit'
    main=await js("return R.querySelector('.main').innerText")
    assert 'Paused Range 1, Range 2 for 2 h' in main, main[:400]
    st=await pg.evaluate("()=>JSON.parse(localStorage.getItem('fleetplus.v2'))")
    o=[x for x in st['orders'] if x.get('method')=='pause'][0]; assert set(o['pauses'].keys())=={'A','B'} and all(v['confirmed'] for v in o['pauses'].values())
    await pg.screenshot(path='test/demo/06i-desktop-paused.png')
    # cancel → paused 0
    await js(f"R.querySelector('[data-cancel=\"{o['id']}\"]').click()"); await pg.wait_for_timeout(2500)
    assert [m['sc']['paused'] for _,m in SEEN['pubs'][2:]]==[0,0], SEEN['pubs'][2:]
    main=await js("return R.querySelector('.main').innerText"); assert 'back on their schedule' in main
    # offline mower → no pause offer, falls to the schedule-edit preview
    OFFLINE.add('B'); await js("R.querySelector('#refresh').click()"); await pg.wait_for_timeout(1500)
    n=len(SEEN['pubs']); await order('park Range 1 and Range 2 for 2 hours for aerification')
    assert not await js("return !!R.querySelector('#pauseGo')"), 'no pause offer when a mower is offline'
    assert await js("return !!R.querySelector('#confirm')"), 'schedule-edit preview shown'
    assert len(SEEN['pubs'])==n
    print('pause ui errors', errs); assert not errs
    await b.close()
asyncio.run(main())
